import assert from 'node:assert/strict';
import { test } from 'node:test';
import { ApiError, WorkspaceConnectionError, unreachableMessage, workspaceRequest } from '../ui/src/lib/workspace-connection.ts';

const originalFetch = globalThis.fetch;
async function withFetch(mock: typeof fetch, run: () => Promise<void>) {
  globalThis.fetch = mock;
  try { await run(); } finally { globalThis.fetch = originalFetch; }
}

test('workspace requests return JSON/204 and never cache API responses', async () => {
  await withFetch(async (_path, init) => {
    assert.equal(init?.cache, 'no-store');
    assert.ok(init?.signal);
    return Response.json({ sessions: [] });
  }, async () => { assert.deepEqual(await workspaceRequest('/api/sessions'), { sessions: [] }); });
  await withFetch(async () => new Response(null, { status: 204 }), async () => {
    assert.equal(await workspaceRequest('/api/sessions/a', { method: 'DELETE' }), undefined);
  });
});

test('file downloads return exact blob bytes and reject non-attachment proxy pages', async () => {
  await withFetch(async (_path, init) => {
    assert.equal(new Headers(init?.headers).get('authorization'), 'Bearer device-token');
    return new Response('file bytes', { headers: { 'content-type': 'application/octet-stream', 'content-disposition': 'attachment; filename="example.txt"' } });
  }, async () => {
    const blob = await workspaceRequest<Blob>('/api/sessions/a/files/id', { headers: { authorization: 'Bearer device-token' } }, 1000, 'blob');
    assert.equal(await blob.text(), 'file bytes');
  });
  await withFetch(async () => new Response('<html>portal</html>', { headers: { 'content-type': 'text/html' } }), async () => {
    await assert.rejects(workspaceRequest('/api/sessions/a/files/id', {}, 1000, 'blob'), /did not return a file download/);
  });
});

test('closed tunnel and gateway responses produce readable errors rather than proxy HTML', async () => {
  for (const status of [502, 503, 504, 520, 521, 522, 523, 524, 525, 526, 527, 530]) {
    await withFetch(async () => new Response('<html>Cloudflare secret diagnostic</html>', {
      status, headers: { 'content-type': 'text/html' }
    }), async () => {
      await assert.rejects(workspaceRequest('/api/context'), (error: unknown) => {
        assert.ok(error instanceof WorkspaceConnectionError);
        assert.match(error.message, new RegExp(`HTTP ${status}`));
        assert.match(error.message, /tunnel/);
        assert.doesNotMatch(error.message, /<html>|secret diagnostic/);
        return true;
      });
    });
  }
});

test('DNS/network failure and offline messages do not falsely assert tunnel closure', async () => {
  await withFetch(async () => { throw new TypeError('Failed to fetch'); }, async () => {
    await assert.rejects(workspaceRequest('/api/context'), /Cannot reach your workspace.*may be closed/);
  });
  assert.match(unreachableMessage(false), /device is offline/);
});

test('stale tunnel URL, captive portal and malformed JSON are actionable', async () => {
  for (const [body, type, expected] of [
    ['<html>portal</html>', 'text/html', /current Gentle Companion URL/],
    ['not json', 'application/json', /unreadable response/]
  ] as const) {
    await withFetch(async () => new Response(body, { headers: { 'content-type': type } }), async () => {
      await assert.rejects(workspaceRequest('/api/context'), expected);
    });
  }
});

test('authorization and ordinary API errors retain status without displaying HTML', async () => {
  for (const status of [401, 403, 404, 409]) {
    await withFetch(async () => new Response('Only ended sessions can be archived.', { status }), async () => {
      await assert.rejects(workspaceRequest('/api/sessions/a'), (error: unknown) => {
        assert.ok(error instanceof ApiError);
        assert.equal(error.status, status);
        assert.match(error.message, /ended sessions/);
        return true;
      });
    });
  }
  await withFetch(async () => new Response('<html>proxy access denied</html>', { status: 403 }), async () => {
    await assert.rejects(workspaceRequest('/api/sessions'), /workspace rejected this request \(HTTP 403\)/);
  });
});

test('timeouts are bounded and caller cancellation is not mislabeled as a tunnel failure', async () => {
  const slowFetch: typeof fetch = async (_path, init) => new Promise((_resolve, reject) => {
    const keepAlive = setTimeout(() => reject(new Error('test fetch should have been aborted')), 1000);
    init!.signal!.addEventListener('abort', () => {
      clearTimeout(keepAlive);
      reject(init!.signal!.reason);
    }, { once: true });
  });
  await withFetch(slowFetch, async () => {
    await assert.rejects(workspaceRequest('/api/context', {}, 5), /did not respond in time/);
    const controller = new AbortController();
    const pending = workspaceRequest('/api/context', { signal: controller.signal });
    controller.abort(new DOMException('Cancelled by caller', 'AbortError'));
    await assert.rejects(pending, { name: 'AbortError', message: 'Cancelled by caller' });
  });
});

// --- the refusal's body, not just its sentence ---------------------------------------------
//
// `ApiError` carried a status and a message: the body was read as text, flattened and truncated
// at 300 characters. So a caller that needed a FIELD the daemon named -- `parse_invite` sends
// `{"error": ..., "field": "signingPublicKey"}` -- had to read it back out of prose, and the
// console ended up reading a property (`cause.body`) that did not exist on the type.
//
// The field is data. These tests assert it arrives as data, and that `body` is not the kind of
// member that exists and is always empty.

test('a refused request carries the parsed body, so a field can be read as a field', async () => {
  await withFetch(
    async () =>
      new Response(JSON.stringify({ error: 'signingPublicKey: an invitation must carry the key', field: 'signingPublicKey' }), {
        status: 400,
        headers: { 'content-type': 'application/json' }
      }),
    async () => {
      const error = await workspaceRequest('/api/federation/invite', { method: 'POST' }).then(
        () => assert.fail('a 400 must reject'),
        (rejection: unknown) => rejection
      );
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 400);
      assert.equal(error.body?.field, 'signingPublicKey');
      // The sentence is still there, unchanged and untruncated for this length: the two travel
      // together because a reader needs the daemon's words AND the pointer to the input.
      assert.match(error.message, /an invitation must carry the key/);
    }
  );
});

test('a duplicate carries the fingerprint as a field, not only inside the sentence', async () => {
  // `925cca5` made the 409 send it as a member. Read as a field, it does not depend on wording.
  const fingerprint = 'e0e77a50'.repeat(8);
  await withFetch(
    async () =>
      new Response(JSON.stringify({ error: `peer ${fingerprint} is already registered`, fingerprint }), {
        status: 409,
        headers: { 'content-type': 'application/json' }
      }),
    async () => {
      const error = await workspaceRequest('/api/federation/invite', { method: 'POST' }).then(
        () => assert.fail('a 409 must reject'),
        (rejection: unknown) => rejection
      );
      assert.ok(error instanceof ApiError);
      assert.equal(error.status, 409);
      assert.equal(error.body?.fingerprint, fingerprint);
    }
  );
});

test('a refusal that is not JSON has no body, and does not pretend to have one', async () => {
  // `null`, not `{}`: an empty object would let a caller read `.field` and get `undefined`
  // as though the daemon had said nothing about a field, which is a different statement from
  // "this refusal was not JSON at all".
  await withFetch(
    async () => new Response('<html>portal</html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    async () => {
      const error = await workspaceRequest('/api/sessions').then(
        () => assert.fail('a 502 must reject'),
        (rejection: unknown) => rejection
      );
      // 502 is a tunnel status, so it is a connection error, not an ApiError with no body.
      assert.ok(error instanceof WorkspaceConnectionError);
    }
  );
  await withFetch(
    async () => new Response('plain text refusal', { status: 400, headers: { 'content-type': 'text/plain' } }),
    async () => {
      const error = await workspaceRequest('/api/sessions').then(
        () => assert.fail('a 400 must reject'),
        (rejection: unknown) => rejection
      );
      assert.ok(error instanceof ApiError);
      assert.equal(error.body, null, 'text that is not JSON is not a body');
      assert.match(error.message, /plain text refusal/, 'the sentence still reaches the reader');
    }
  );
});

test('a gateway status the daemon answered itself keeps its outcome and sentence', async () => {
  // 502 means "the tunnel is down" only when a proxy sent it. The reactivate endpoint answers its
  // own 502s (`spawn_failed`, `terminate_failed`) with JSON naming an outcome, and reading that body
  // is what keeps a failed spawn from reporting a tunnel that is fine -- and from taking the whole
  // console offline over one refused action.
  const body = {
    sessionId: 'abc',
    outcome: 'terminate_failed',
    message: 'The session process did not stop.',
    status: 'disconnected_live'
  };
  await withFetch(
    async () => Response.json(body, { status: 502 }),
    async () => {
      const error = await workspaceRequest('/api/sessions/abc/reactivate', { method: 'POST' }).then(
        () => assert.fail('a 502 must reject'),
        (rejection: unknown) => rejection
      );
      assert.ok(error instanceof ApiError, 'the daemon speaking is not a dead tunnel');
      assert.equal(error.status, 502);
      assert.equal(error.body?.outcome, 'terminate_failed', 'the outcome is readable as a field');
      assert.equal(error.message, 'The session process did not stop.', 'the sentence is kept verbatim');
    }
  );
  // A gateway status whose JSON names no outcome is still the tunnel failing.
  await withFetch(
    async () => Response.json({ retry: true }, { status: 503 }),
    async () => {
      await assert.rejects(workspaceRequest('/api/sessions'), (error: unknown) => {
        assert.ok(error instanceof WorkspaceConnectionError, 'no outcome means no daemon answer');
        return true;
      });
    }
  );
});
