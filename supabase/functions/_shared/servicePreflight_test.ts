import assert from 'node:assert/strict';
import { workerRelease } from './release.ts';
import { withServicePreflight } from './servicePreflight.ts';

Deno.test('service probes disclose only the revision and do not enter dispatch or feedback handlers', async () => {
  let calls = 0;
  const handle = withServicePreflight(() => {
    calls++;
    return Promise.resolve(new Response('requires authentication', { status: 401 }));
  });
  for (const name of ['native-push-dispatch', 'notification-email-feedback']) {
    const request = new Request('https://example.test/' + name, {
      method: 'OPTIONS',
      headers: { Origin: 'https://example.test', 'Access-Control-Request-Method': 'POST' },
    });
    const response = await handle(request);
    assert.equal(response.status, 204);
    assert.equal(response.headers.get('X-Mintea-Release'), workerRelease);
    assert.equal(response.headers.get('Cache-Control'), 'no-store');
    assert.equal(response.headers.get('Access-Control-Allow-Origin'), null);
    assert.equal(response.body, null);
  }
  assert.equal(calls, 0);
});

Deno.test('service preflight passes every other method and the original signed bytes to the worker', async () => {
  for (const method of ['GET', 'HEAD', 'POST', 'PUT', 'DELETE']) {
    const request = new Request('https://example.test', {
      method, body: method === 'POST' ? '{"value": 1}\n' : undefined,
    });
    const denied = new Response(null, { status: method === 'POST' ? 401 : 405 });
    const handle = withServicePreflight(async (received) => {
      assert.equal(received, request);
      if (method === 'POST') assert.equal(await received.text(), '{"value": 1}\n');
      return denied;
    });
    assert.equal(await handle(request), denied);
  }
});
