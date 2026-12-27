// Load the real dispatch and signed feedback entries on one disposable
// loopback listener. Deno is also restricted to 127.0.0.1 by the test.
import assert from 'node:assert/strict';

const local = Deno.env.get('SUPABASE_URL');
assert.match(local, /^http:\/\/127\.0\.0\.1:\d+$/);
const pretend = 'https://disposable.example.com';
Deno.env.set('SUPABASE_URL', pretend);
const localFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const request = new Request(input, init);
  const url = new URL(request.url);
  if (url.origin === pretend && url.pathname.startsWith('/rest/v1/')) {
    return localFetch(new Request(local + url.pathname + url.search, request));
  }
  if (url.origin === pretend && request.method === 'GET' && /^\/auth\/v1\/admin\/users\/[a-f0-9-]{36}$/.test(url.pathname)) {
    return localFetch(local + '/fixture/reader/' + url.pathname.split('/').at(-1));
  }
  assert.equal(url.href, 'https://api.resend.com/emails');
  assert.equal(request.method, 'POST');
  const response = await localFetch(local + '/fixture/mail', {
    method: 'POST', body: await request.text(), signal: request.signal,
    headers: { 'Idempotency-Key': request.headers.get('Idempotency-Key') },
  });
  // The provider has the request but neither worker learns the provider ID.
  await response.arrayBuffer();
  throw new Error('Fictional provider response lost');
};

const serve = Deno.serve;
const handlers = [];
Object.defineProperty(Deno, 'serve', { value: handler => handlers.push(handler) });
await import('../supabase/functions/notification-dispatch/index.ts');
await import('../supabase/functions/notification-email-feedback/index.ts');
assert.equal(handlers.length, 2);
serve({
  hostname: '127.0.0.1', port: 0,
  onListen: ({ port }) => console.log(`Fixture worker port ${port}`),
}, request => {
  const path = new URL(request.url).pathname;
  return handlers[path.startsWith('/functions/v1/notification-email-feedback') ? 1 : 0](request);
});
