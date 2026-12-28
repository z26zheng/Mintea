import assert from 'node:assert/strict';

const upstream = Deno.env.get('SUPABASE_URL');
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const request = new Request(input, options);
  const url = new URL(request.url);
  if (url.origin === upstream) return realFetch(request);
  assert.equal(url.origin, 'https://api.revenuecat.com');
  assert.ok(url.pathname.startsWith('/v2/projects/'));
  assert.equal(request.method, 'GET');
  const result = await realFetch(upstream + '/fixture/revenuecat' + url.pathname + url.search, {
    method: request.method, headers: request.headers, signal: request.signal,
  });
  return new Response(result.body, { status: result.status, headers: result.headers });
};

const routes = new Map();
const serve = Deno.serve;
let name = 'connect-billing-held';
Object.defineProperty(Deno, 'serve', { value: (handler) => routes.set(name, handler) });
const { connectBillingHandler } = await import('../supabase/functions/connect-billing/index.ts');
routes.set('connect-billing', connectBillingHandler(true));
name = 'connect-billing-webhook';
await import('../supabase/functions/connect-billing-webhook/index.ts');

serve({ hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log(`Fixture worker port ${port}`) }, (request) => {
  const route = routes.get(new URL(request.url).pathname.split('/').at(-1));
  return route ? route(request) : new Response(null, { status: 404 });
});
