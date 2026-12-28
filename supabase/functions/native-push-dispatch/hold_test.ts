import assert from 'node:assert/strict';
import { workerRelease } from '../_shared/release.ts';

type Worker = (request: Request) => Promise<Response>;

Deno.test('the deployed push entry holds every mode before any database or provider call with legacy settings enabled', async () => {
  const serve = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
  const getEnv = Deno.env.get;
  const fetch = globalThis.fetch;
  const settings = new Map([
    ['SUPABASE_SERVICE_ROLE_KEY', 'fictional-service-key'],
    ['MINTEA_PUSH_SCHEDULER_SECRET', 'fictional-scheduler-key'],
    ['MINTEA_NATIVE_PUSH_ENABLED', 'true'],
    ['MINTEA_EXPO_PUSH_ACCESS_TOKEN', 'fictional-expo-token'],
    ['SUPABASE_URL', 'https://fixture.example.test'],
  ]);
  const envReads: string[] = [];
  let networkCalls = 0;
  let worker: Worker | undefined;
  try {
    Object.defineProperty(Deno, 'serve', { value: (handler: Worker) => { worker = handler; } });
    Deno.env.get = (name) => { envReads.push(name); return settings.get(name); };
    globalThis.fetch = () => {
      networkCalls += 1;
      throw new Error('Unexpected database or provider request');
    };
    await import('./index.ts');
    assert.ok(worker);
    envReads.length = 0;
    const url = 'https://fixture.example.test/functions/v1/native-push-dispatch';
    const options = await worker(new Request(url, { method: 'OPTIONS' }));
    assert.equal(options.status, 204);
    assert.equal(options.headers.get('x-mintea-release'), workerRelease);
    assert.deepEqual(envReads, []);

    const headers = {
      'content-type': 'application/json', authorization: 'Bearer fictional-service-key',
      'x-mintea-push-scheduler': 'fictional-scheduler-key',
    };
    const unauthorized = await worker(new Request(url, { method: 'POST', body: '{}' }));
    assert.equal(unauthorized.status, 401);
    for (const mode of ['dry-run', 'send', 'receipts']) {
      const response: Response = await worker(new Request(url, { method: 'POST', headers, body: JSON.stringify({ mode }) }));
      if (mode === 'dry-run') {
        assert.equal(response.status, 200);
        assert.deepEqual(await response.json(), { eligibleRecipients: 0, nextCursor: null, held: true });
      } else {
        assert.equal(response.status, 409);
        assert.deepEqual(await response.json(), { error: 'Native push is paused for this release' });
      }
    }
    assert.deepEqual([...new Set(envReads)].sort(), ['MINTEA_PUSH_SCHEDULER_SECRET', 'SUPABASE_SERVICE_ROLE_KEY']);
    assert.equal(networkCalls, 0);
  } finally {
    Object.defineProperty(Deno, 'serve', serve);
    Deno.env.get = getEnv;
    globalThis.fetch = fetch;
  }
});
