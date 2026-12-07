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
import {
  INVITE_KIND,
  INVITE_VERSION,
  inviteExpiry,
  parseInviteText,
  readInviteValue,
  refusalFamily,
  refusalField,
  refusalText,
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
  assert.equal(refusalFamily(409, { error: 'peer abc is already registered' }), 'registry');
});

test('400 is the document: the daemon looked at the paper and refused it', () => {
  assert.equal(
    refusalFamily(400, { error: 'issuedAt: this invitation expired 3 hours ago', field: 'issuedAt' }),
    'document'
  );
  assert.equal(
    refusalFamily(400, { error: 'fingerprint: declared aaa, computed bbb', field: 'fingerprint' }),
    'document'
  );
});

test('503 has not looked at the document yet, so it cannot be the document', () => {
  assert.equal(refusalFamily(503, { error: 'an invitation needs this daemon\'s transport key' }), 'unavailable');
});

test('a duplicate answered with 400 is still the registry, because the sentence says so', () => {
  // Today the import maps every `AddError` to 400, so a duplicate arrives as 400. Reading the
  // sentence keeps the screen honest until that status is fixed; it is a fallback and is tested
  // as one.
  assert.equal(refusalFamily(400, { error: 'peer abcdef is already registered' }), 'registry');
});

test('an unheard-of status is unknown instead of being guessed into a family', () => {
  assert.equal(refusalFamily(418, { error: 'teapot' }), 'unknown');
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
