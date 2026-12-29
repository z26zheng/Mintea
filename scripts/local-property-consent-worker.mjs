// Serve the real property-value handler. Deno is restricted to loopback by
// the test harness, and only this exact RentCast request gets a fixture.
import assert from 'node:assert/strict';

const upstream = Deno.env.get('SUPABASE_URL');
assert.match(upstream, /^http:\/\/127\.0\.0\.1:\d+$/);
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const request = new Request(input, options);
  const url = new URL(request.url);
  if (url.origin === upstream) return realFetch(request);
  assert.equal(url.origin, 'https://api.rentcast.io');
  assert.equal(url.pathname, '/v1/avm/value');
  assert.equal(request.method, 'GET');
  return realFetch(upstream + '/fixture' + url.pathname + url.search, {
    headers: request.headers, signal: request.signal, redirect: 'error',
  });
};

const serve = Deno.serve;
const routes = new Map();
let name = 'property-value-held';
Object.defineProperty(Deno, 'serve', { value: handler => routes.set(name, handler) });
const { propertyValueHandler } = await import('../supabase/functions/property-value/index.ts');
name = 'address-search';
await import('../supabase/functions/address-search/index.ts');

// The shared client exercises the synthetic approved mode. Requests to the
// held route exercise the actual released handler with the same test flags.
routes.set('property-value', propertyValueHandler(true));
serve({
  hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log(`Fixture worker port ${port}`),
}, request => routes.get(new URL(request.url).pathname.split('/').at(-1))?.(request) ?? new Response(null, { status: 404 }));
