import assert from 'node:assert/strict';
import { workerRelease } from './release.ts';

type Worker = (request: Request) => Promise<Response>;

Deno.test('Connect workers preflight without credentials and reject untrusted requests before provider work', async () => {
  const originalServe = Object.getOwnPropertyDescriptor(Deno, 'serve')!;
  const originalEnv = Deno.env.get;
  const originalFetch = globalThis.fetch;
  const workers = new Map<string, Worker>();
  let currentWorker: string;
  let requests = 0;
  try {
    Object.defineProperty(Deno, 'serve', { value: (worker: Worker) => { workers.set(currentWorker, worker); } });
    Deno.env.get = () => undefined;
    globalThis.fetch = () => {
      requests += 1;
      throw new Error('Unexpected provider request');
    };

    for (const [name, load] of [
      ['connect-billing', () => import('../connect-billing/index.ts')],
      ['connect-billing-webhook', () => import('../connect-billing-webhook/index.ts')],
      ['connect-balance', () => import('../connect-balance/index.ts')],
    ] as const) {
      currentWorker = name;
      await load();
      const worker = workers.get(name);
      assert.ok(worker, name);
      const url = `https://fixture.example.test/functions/v1/${name}`;
      const preflight = await worker(new Request(url, {
        method: 'OPTIONS',
        headers: { origin: 'https://fixture.example.test', 'access-control-request-method': 'POST' },
      }));
      assert.ok(preflight.ok, name);
      assert.equal(preflight.headers.get('x-mintea-release'), workerRelease, name);
      assert.equal(preflight.headers.get('cache-control'), 'no-store', name);
      assert.match(preflight.headers.get('access-control-allow-methods') ?? '', /\bPOST\b/, name);

      const headers = { 'content-type': 'application/json' };
      const attempts: HeadersInit[] = name === 'connect-billing-webhook' ? [
        headers,
        { ...headers, authorization: 'Bearer mintea-release-probe-invalid' },
        { ...headers, 'stripe-signature': 't=0,v1=fixture' },
      ] : [headers];
      for (const attempt of attempts) {
        const rejected = await worker(new Request(url, { method: 'POST', headers: attempt, body: '{}' }));
        assert.equal(rejected.status, 401, name);
      }
    }
    assert.equal(requests, 0);
  } finally {
    Object.defineProperty(Deno, 'serve', originalServe);
    Deno.env.get = originalEnv;
    globalThis.fetch = originalFetch;
  }
});
