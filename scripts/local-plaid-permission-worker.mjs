// This fixture runs the real webhook and owner refresh handlers in one
// loopback-only Deno process. Plaid traffic terminates at the local fixture.
import assert from 'node:assert/strict';

const upstream = Deno.env.get('SUPABASE_URL');
assert.match(upstream, /^http:\/\/127\.0\.0\.1:\d+$/);
const provider = new Set(['/webhook_verification_key/get', '/item/get', '/accounts/get', '/transactions/sync']);
const realFetch = globalThis.fetch;
globalThis.fetch = async (input, options) => {
  const req = new Request(input, options);
  const url = new URL(req.url);
  if (url.origin === upstream) return realFetch(req);
  if (url.origin === 'https://production.plaid.com') assert.equal(url.pathname, '/item/remove');
  else {
    assert.equal(url.origin, 'https://sandbox.plaid.com');
    assert.ok(provider.has(url.pathname));
  }
  const result = await realFetch(upstream + '/fixture' + url.pathname, {
    method: req.method, headers: req.headers, body: await req.text(), signal: req.signal,
  });
  return new Response(result.body, { status: result.status, headers: result.headers });
};

const serve = Deno.serve;
const routes = new Map();
const capture = name => Object.defineProperty(Deno, 'serve', {
  value: handler => routes.set('/functions/v1/' + name, handler),
});
capture('plaid-webhook');
await import('../supabase/functions/plaid-webhook/index.ts');
capture('plaid-sync');
await import('../supabase/functions/plaid-sync/index.ts');
capture('plaid-link-token');
await import('../supabase/functions/plaid-link-token/index.ts');
capture('plaid-exchange');
await import('../supabase/functions/plaid-exchange/index.ts');
capture('plaid-remove');
await import('../supabase/functions/plaid-remove/index.ts');
capture('simplefin-connect');
await import('../supabase/functions/simplefin-connect/index.ts');
serve({ hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log(`Fixture worker port ${port}`) },
  req => routes.get(new URL(req.url).pathname)?.(req) ?? new Response(null, { status: 404 }));
