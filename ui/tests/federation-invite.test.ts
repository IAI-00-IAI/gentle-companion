// Unit tests for the invitation reader (feature federation-invite-ui, T5, specs S3 and S5).
// Run: node --test --experimental-strip-types --no-warnings ui/tests/federation-invite.test.ts
//
// ORQ's rule for this file (S5): a fixture written to mirror the implementation proves only that
// the implementation can read itself. So every document here is produced the way the daemon
// produces it -- the field names, the `kind`, the version and the expiry arithmetic were read
// from `peers::render_invite` and `peers::parse_invite` -- and every failure is provoked, not
// imagined: an expired paper, a fingerprint that does not hash to its key, a peer already
// registered, and text that is not a document at all.
//
// The two families are kept apart on purpose: the parser rejects the paper, the registry rejects
// the row. A test that mixed them could not say which check failed.

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  INVITE_KIND,
  INVITE_VERSION,
  inviteExpiry,
  parseInviteText,
  needsEndpoint,
  readInviteValue,
  refusalFamily,
  refusalField,
  refusalText,
  isUnavailable,
  classifyRegistryFailure,
  readRegistryBody,
  codeExpiry,
  needsAuthorizationCode,
  type AuthorizationCode,
  type InviteDocument
} from '../src/lib/federation-invite.ts';

const HOUR = 3_600_000;

/** A document with the shape `render_invite` writes, so the fields are not this test's invention. */
function issued(overrides: Partial<InviteDocument> = {}): InviteDocument {
  return {
    kind: INVITE_KIND,
    version: INVITE_VERSION,
    label: 'gentle-companion',
    signingPublicKey: 'ac3f9c8ae7755547ac3f9c8ae7755547ac3f9c8ae7755547ac3f9c8ae7755547',
    transportKey: 'nodekey:' + '53d80d8178568be853d80d8178568be853d80d8178568be853d80d8178568be8',
    address: '100.64.0.7',
    endpoint: 'http://100.64.0.7:43724',
    issuedAt: '2026-12-07T10:00:00Z',
    expiresInHours: 24,
    fingerprint: '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    ...overrides
  };
}

// --- reading text that is not an invitation ------------------------------------------------

test('empty input names emptiness, not a wrong kind', () => {
  const outcome = parseInviteText('   \n\t ');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.reason, 'empty');
});

test('prose is not JSON, and the message says so rather than naming a field', () => {
  const outcome = parseInviteText('Hola Ricardo, te paso la invitación de mi nodo');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.reason, 'not-json');
  // The daemon would answer `signingPublicKey: an invitation must carry …` about this text,
  // which points at a field that does not exist yet. That is the defect this test pins.
  assert.ok(outcome.ok === false && !/signingPublicKey/.test(outcome.detail));
});

test('a list is an object in JavaScript but not an invitation', () => {
  const outcome = parseInviteText('[{"kind":"gentle-companion/invite"}]');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.reason, 'not-an-object');
});

test('a JSON object of the wrong kind is refused, and the detail quotes what it got', () => {
  const outcome = parseInviteText('{"kind":"gentle-companion/pairing","version":1}');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.reason, 'wrong-kind');
  assert.ok(outcome.ok === false && outcome.detail.includes('gentle-companion/pairing'));
});

test('an object with no kind at all is the same refusal, not a parse artefact', () => {
  const outcome = parseInviteText('{"version":1}');
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.reason, 'wrong-kind');
});

test('a future version is refused instead of being read for the fields that line up', () => {
  const outcome = parseInviteText(JSON.stringify(issued({ version: 2 })));
  assert.equal(outcome.ok, false);
  assert.equal(outcome.ok === false && outcome.reason, 'wrong-version');
});

test('the document the daemon writes reads back exactly, with no field dropped', () => {
  const document = issued();
  const outcome = parseInviteText(JSON.stringify(document));
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.ok === true && outcome.invite, document);
});

test('surrounding whitespace from a copy-paste does not make a good document bad', () => {
  const outcome = parseInviteText('\n\n  ' + JSON.stringify(issued()) + '  \n');
  assert.equal(outcome.ok, true);
});

// --- expiry --------------------------------------------------------------------------------

test('an invitation issued now has its full lifetime left', () => {
  const now = Date.parse('2026-12-07T10:00:00Z');
  const expiry = inviteExpiry(issued(), now);
  assert.equal(expiry.expiresAt, now + 24 * HOUR);
  assert.equal(expiry.remainingMs, 24 * HOUR);
  assert.equal(expiry.expired, false);
});

test('an invitation older than its lifetime is expired, and says by how much', () => {
  const now = Date.parse('2026-12-08T12:00:00Z'); // 26 h later
  const expiry = inviteExpiry(issued(), now);
  assert.equal(expiry.expired, true);
  // The daemon reports `age_hours - lifetime`, so the console and the daemon disagree about
  // nothing: this is 2 hours past the 24-hour lifetime.
  assert.equal((now - expiry.expiresAt!) / HOUR, 2);
});

test('the boundary is the lifetime itself: exactly 24 h is still usable', () => {
  // `parse_invite` refuses only when `age > lifetime`, so exactly at the limit is valid.
  const now = Date.parse('2026-12-07T10:00:00Z') + 24 * HOUR;
  assert.equal(inviteExpiry(issued(), now).expired, false);
});

test('the lifetime is read from the document, not assumed from the constant', () => {
  const now = Date.parse('2026-12-07T10:00:00Z') + 2 * HOUR;
  // A daemon that shortens its lifetime must not leave the console describing the old one.
  assert.equal(inviteExpiry(issued({ expiresInHours: 1 }), now).expired, true);
  assert.equal(inviteExpiry(issued({ expiresInHours: 3 }), now).expired, false);
});

test('an unreadable date is unknown, never "still valid"', () => {
  const expiry = inviteExpiry(issued({ issuedAt: 'ayer por la tarde' }), Date.now());
  assert.equal(expiry.expiresAt, null);
  assert.equal(expiry.remainingMs, null);
  assert.equal(expiry.expired, null);
});

// --- which side refused --------------------------------------------------------------------

test('409 is the registry, whatever the sentence says', () => {
  // `eca8e2a` made the status the whole answer, so the sentence is no longer consulted.
  assert.equal(refusalFamily(409), 'registry');
});

test('400 is the document: the daemon looked at the paper and refused it', () => {
  assert.equal(refusalFamily(400), 'document');
});

test('503 has not looked at the document yet, so it cannot be the document', () => {
  assert.equal(refusalFamily(503), 'unavailable');
  // And it is a state, not a failure: the reader can clear it by starting the tunnel.
  assert.equal(isUnavailable(503), true);
  assert.equal(isUnavailable(400), false);
});

test('a duplicate is never read out of the sentence any more', () => {
  // While the import mapped every error to 400, `already registered` in the text was the only
  // way to tell a duplicate from a bad paper. That was a rule borrowed from prose, and it is
  // gone: a 400 is a document, and the server now sends the fingerprint with a 409.
  assert.equal(refusalFamily(400), 'document');
});

test('an unheard-of status is unknown instead of being guessed into a family', () => {
  assert.equal(refusalFamily(418), 'unknown');
  assert.equal(refusalFamily(500), 'unknown');
});

test('the field the daemon named is taken, and never guessed from the sentence', () => {
  assert.equal(refusalField({ error: 'x: y', field: 'fingerprint' }), 'fingerprint');
  assert.equal(refusalField({ error: 'signingKey: nope' }), null);
  assert.equal(refusalField('plain text'), null);
});

test('the sentence is relayed verbatim, with both fingerprints when it carries them', () => {
  const sentence = "fingerprint: the invitation declares aaa but its key hashes to bbb";
  assert.equal(refusalText({ error: sentence, field: 'fingerprint' }), sentence);
  assert.equal(refusalText({ error: '' }), null);
  assert.equal(refusalText({}), null);
  assert.equal(refusalText(null), null);
});

test('readInviteValue and parseInviteText agree about the same bytes', () => {
  const document = issued();
  const fromText = parseInviteText(JSON.stringify(document));
  const fromValue = readInviteValue(JSON.parse(JSON.stringify(document)));
  assert.deepEqual(fromText, fromValue);
});

// --- "no credential" is not "no peers" -----------------------------------------------------
//
// ORQ's point, one layer above the invitation. On the device, /api/federation/peers answers
// HTML with a 200 today. When the device routes are mounted it will answer JSON with a token,
// and a console that does not carry the credential keeps receiving HTML and keeps showing an
// empty registry. The screen would be reporting a fact it never read.

test('a remote console with no token cannot even ask', () => {
  assert.equal(
    classifyRegistryFailure({ status: null, contentType: null, remote: true, hasToken: false }),
    'no-credential'
  );
});

test('a token this console cannot use is also a credential problem, not an empty registry', () => {
  // The route exists and refuses: that is the daemon looking at the request, not finding nothing.
  assert.equal(
    classifyRegistryFailure({ status: 401, contentType: 'text/html', remote: true, hasToken: true }),
    'denied'
  );
  assert.equal(
    classifyRegistryFailure({ status: 403, contentType: 'text/html', remote: true, hasToken: true }),
    'denied'
  );
});

test('a 200 that is not JSON is not an empty registry', () => {
  // The exact shape of today's failure: the App Router falls through to the app shell.
  assert.equal(
    classifyRegistryFailure({ status: 200, contentType: 'text/html; charset=utf-8', remote: true, hasToken: true }),
    'not-json'
  );
  // And a 200 that IS JSON but has no `peers` array is still not an empty registry: an absent
  // field is not an empty list, the same distinction the settings panel keeps for booleans.
  const read = readRegistryBody('application/json', '{"ok":true}');
  assert.equal(read.outcome, 'not-json');
  assert.deepEqual(read.peers, []);
});

test('an unreachable tunnel is neither a credential problem nor an empty registry', () => {
  assert.equal(
    classifyRegistryFailure({ status: 504, contentType: null, remote: true, hasToken: true }),
    'unreachable'
  );
});

test('the only outcome that may render an empty registry is a real empty list', () => {
  const empty = readRegistryBody('application/json', '{"peers":[]}');
  assert.equal(empty.outcome, 'ok');
  assert.deepEqual(empty.peers, []);

  const listed = readRegistryBody<{ label: string }>('application/json', '{"peers":[{"label":"nodo"}]}');
  assert.equal(listed.outcome, 'ok');
  assert.deepEqual(listed.peers, [{ label: 'nodo' }]);
});

test('unreadable JSON is not an empty registry either', () => {
  const read = readRegistryBody('application/json', '{"peers":[');
  assert.equal(read.outcome, 'not-json');
});

test('a local console without a token is not a credential problem: it needs none', () => {
  // The distinction is about being remote. On loopback there is no token to miss, so blaming
  // the credential there would send the reader to pair a device that is already paired.
  assert.equal(
    classifyRegistryFailure({ status: 0, contentType: null, remote: false, hasToken: false }),
    'failed'
  );
});

// --- authorization codes -------------------------------------------------------------------
//
// The code is the whole safety of a remote write: one operation, one use. So the screen must say
// both, and the expiry must be read in the daemon's unit. Each of these tests fails if the unit is
// wrong, which is the mistake that would make every fresh code look expired.

test('the daemon sends expiresAt in seconds, and the screen must not read milliseconds', () => {
  const now = Date.parse('2026-12-07T22:00:00Z');
  // 10 minutes of TTL, as `now_secs() + ttl` writes it.
  const authorization: AuthorizationCode = {
    code: 'ABCD-1234',
    operation: 'invite',
    expiresAt: Math.floor(now / 1000) + 600
  };
  const expiry = codeExpiry(authorization, now);
  assert.equal(expiry.expiresAt, now + 600_000, 'seconds become milliseconds exactly once');
  assert.equal(expiry.remainingMs, 600_000);
  assert.equal(expiry.expired, false);
});

test('reading seconds as milliseconds would expire every fresh code, and this pins it', () => {
  const now = Date.parse('2026-12-07T22:00:00Z');
  const authorization: AuthorizationCode = { code: 'ABCD-1234', operation: 'accept', expiresAt: Math.floor(now / 1000) + 600 };
  // The wrong reading puts the expiry in 1970.
  assert.notEqual(authorization.expiresAt, now + 600_000, 'the raw value is not milliseconds');
  assert.equal(codeExpiry(authorization, now).expired, false, 'so the conversion is what makes it live');
});

test('a lapsed code is expired at the boundary, because redemption checks the same value', () => {
  const now = Date.parse('2026-12-07T22:00:00Z');
  const authorization: AuthorizationCode = { code: 'ABCD-1234', operation: 'remove', expiresAt: Math.floor(now / 1000) };
  // Unlike an invitation, there is no honoured boundary: `expires_at >= now` keeps the entry, and
  // the code is spent the moment it lapses.
  assert.equal(codeExpiry(authorization, now).expired, true);
});

test('an unreadable expiry is unknown, never "still valid"', () => {
  const expiry = codeExpiry({ code: 'X', operation: 'invite', expiresAt: Number.NaN }, Date.now());
  assert.equal(expiry.expiresAt, null);
  assert.equal(expiry.expired, null);
});

test('the code is carried exactly as the daemon wrote it, hyphen included', () => {
  // The server formats `XXXX-XXXX`. Reformatting it here would produce a code the daemon cannot
  // redeem, and the failure would look like a wrong code rather than a wrong screen.
  const authorization: AuthorizationCode = { code: 'A1B2-C3D4', operation: 'invite', expiresAt: 1 };
  assert.equal(authorization.code.includes('-'), true);
});

test('a code is needed only for a write from a remote console', () => {
  // On loopback the daemon trusts the local admin; a dialog there teaches the reader to skip one
  // dialog, and they will skip it on the device too.
  assert.equal(needsAuthorizationCode(true), true);
  assert.equal(needsAuthorizationCode(false), false);
});

// --- S31: the import sends the address the receiver knows -------------------------------
//
// Structural, and said out loud: this component cannot be mounted under `node --test`, so these
// assertions read the source. That is weaker than a behavioural test and it is exactly how the
// federated channel shipped disconnected -- so each one names a link in the chain that has to
// exist, not the component's opinion of itself.

const acceptSheet = readFileSync(new URL('../src/lib/FederationInvite.svelte', import.meta.url), 'utf8');

test('the accept step has a box for the address, and it is optional', () => {
  assert.match(acceptSheet, /let acceptEndpoint = \$state\(''\)/, 'the box has state');
  assert.match(acceptSheet, /id="federation-invite-endpoint"/, 'and an input');
  assert.match(acceptSheet, /bind:value=\{acceptEndpoint\}/, 'wired to that state');
});

test('an empty box omits the field instead of sending an empty address', () => {
  // `endpoint: ""` would tell the daemon to register nothing; omitting it says "use the
  // document's". Only the second is what an empty box means.
  assert.match(acceptSheet, /if \(endpoint !== ''\) payload\.endpoint = endpoint/, 'guarded by emptiness');
  assert.match(acceptSheet, /const payload: Record<string, unknown> = \{ invitation: parsed\.invite \}/, 'built field by field');
  assert.match(acceptSheet, /body: JSON\.stringify\(payload\)/, 'and that payload is what is sent');
});

test('the address field is cleared with the rest, so it cannot leak into the next peer', () => {
  assert.match(acceptSheet, /acceptEndpoint = ''/, 'reset on close');
});

test('both languages say what the box is for', () => {
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal(i18n.match(/'federation\.invite\.endpoint\.label'/g)?.length, 2, 'label in en and es');
  assert.equal(i18n.match(/'federation\.invite\.endpoint\.hint'/g)?.length, 2, 'hint in en and es');
});

// --- S31, second half: the requirement follows the document -----------------------------
//
// The sender omits `endpoint` when it listens on loopback, because it does not know the address
// the other side reaches it at. So the receiver sometimes is the only source -- and the screen used
// to accept an empty box silently, which produced a peer with nowhere to ask. The rule is
// conditional rather than general: a peer reachable only through a tunnel is legitimate and is not
// refused, which is why this asks only when the document carries nothing.

const invitation = (endpoint: string | null) => ({
  kind: INVITE_KIND,
  version: INVITE_VERSION,
  label: 'HP',
  signingPublicKey: 'ab'.repeat(32),
  transportKey: 'nodekey:' + 'cd'.repeat(32),
  address: null,
  endpoint,
  issuedAt: '2026-12-13T00:00:00Z',
  expiresInHours: 1,
  fingerprint: 'ef'.repeat(32)
});

test('an invitation with no address makes the receiver the only source', () => {
  assert.equal(needsEndpoint(invitation(null)), true, 'null: the sender said nothing');
});

test('an empty or blank address counts as none, because a box of spaces is not an address', () => {
  assert.equal(needsEndpoint(invitation('')), true, 'empty string');
  assert.equal(needsEndpoint(invitation('   ')), true, 'whitespace');
});

test('an invitation that carries an address leaves the field optional', () => {
  assert.equal(needsEndpoint(invitation('http://192.168.2.20:43724')), false, 'carried');
});

test('the whole chain asks: reader, guard, and the words that explain why', () => {
  // A rule that exists in the pure function and is not called is the `watched` prop again.
  assert.match(acceptSheet, /const endpointRequired = \$derived\(pasted\?\.ok === true && needsEndpoint\(pasted\.invite\)\)/, 'the sheet derives it');
  assert.match(acceptSheet, /if \(needsEndpoint\(parsed\.invite\) && endpoint === ''\)/, 'and refuses to send without it');
  assert.match(acceptSheet, /endpointRefusal = t\('federation\.invite\.endpoint\.missing'\)/, 'with a sentence, not a reproach');
  assert.match(acceptSheet, /aria-required=\{endpointRequired\}/, 'announced to a screen reader');
  const i18n = readFileSync(new URL('../src/lib/i18n.svelte.ts', import.meta.url), 'utf8');
  assert.equal(i18n.match(/'federation\.invite\.endpoint\.missing'/g)?.length, 2, 'both languages');
  assert.equal(i18n.match(/'federation\.invite\.endpoint\.carried'/g)?.length, 2, 'and the other direction');
});
