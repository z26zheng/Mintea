// Run the real Edge entrypoint on an ephemeral loopback port. Only the
// fictional provider request and the disposable Supabase URL are reachable.
import assert from 'node:assert/strict';

const upstream = Deno.env.get('SUPABASE_URL');
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const request = new Request(input, options);
  const url = new URL(request.url);
  if (url.origin === upstream) return realFetch(request);
  assert.equal(url.href, 'https://production.plaid.com/accounts/balance/get');
  const result = await realFetch(`${upstream}/fixture/plaid-balance`, {
    method: request.method, headers: request.headers, body: await request.text(), signal: request.signal,
  });
  return new Response(result.body, { status: result.status, headers: result.headers });
};

const serve = Deno.serve;
Object.defineProperty(Deno, 'serve', { value: (handler) => serve({
  hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log(`Fixture worker port ${port}`),
}, handler) });
await import('../supabase/functions/connect-balance/index.ts');
