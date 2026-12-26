import assert from 'node:assert/strict';
import { Webhook } from 'npm:standardwebhooks@1.1.1';
import { createEmailFeedbackHandler } from './handler.ts';

const secret = 'whsec_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA=';
const id = 'msg_synthetic_test';
const providerId = '56761188-7520-42d8-8898-ff6fc54ce618';
const address = 'Subscriber+Alerts@Example.test';
const signer = new Webhook(secret);

function example(type: string, overrides: Record<string, unknown> = {}) {
  return {
    type,
    created_at: '2026-11-22T23:41:12.126Z',
    data: {
      created_at: '2026-11-22T23:41:11.894Z',
      email_id: providerId,
      message_id: '<synthetic@example.test>',
      from: 'Example <product@example.test>',
      to: [address],
      subject: 'Synthetic ignore-only content',
      ...(type === 'email.bounced' ? {
        bounce: { type: 'Permanent', subType: 'Suppressed', message: 'Synthetic bounce details' },
      } : {}),
      ...overrides,
    },
  };
}

function signedRequest(body: string, {
  date = new Date(), replacement, headers,
}: { date?: Date; replacement?: string; headers?: Record<string, string> } = {}) {
  const requestHeaders = new Headers({
    'content-type': 'application/json; charset=utf-8',
    'svix-id': id,
    'svix-timestamp': String(Math.floor(date.getTime() / 1000)),
    'svix-signature': signer.sign(id, date, body),
  });
  for (const [name, value] of Object.entries(headers ?? {})) requestHeaders.set(name, value);
  return new Request('https://example.test/functions/v1/notification-email-feedback', {
    method: 'POST', body: replacement ?? body, headers: requestHeaders,
  });
}

function fixture() {
  const calls: unknown[] = [];
  const handler = createEmailFeedbackHandler({
    getSigningSecret: () => secret,
    record: (value) => {
      calls.push(value);
      return Promise.resolve('acknowledged');
    },
  });
  return { handler, calls };
}

Deno.test('verified permanent bounces and complaints record only the correlated fields', async () => {
  const { handler, calls } = fixture();
  const original = JSON.stringify(example('email.bounced'), null, 3) + '\n';
  const bounced = await handler(signedRequest(original));
  assert.equal(bounced.status, 200);
  assert.equal(await bounced.text(), '');
  assert.equal(bounced.headers.get('Cache-Control'), 'no-store');
  assert.equal((await handler(signedRequest(JSON.stringify(example('email.complained'))))).status, 200);
  assert.deepEqual(calls, [
    { providerId, email: address.toLowerCase(), reason: 'hard-bounce' },
    { providerId, email: address.toLowerCase(), reason: 'complaint' },
  ]);
});

Deno.test('transient, temporary, unsupported and multiple-recipient events have no effects', async () => {
  const { handler, calls } = fixture();
  const events = [
    example('email.bounced', { bounce: { type: 'Temporary' } }),
    example('email.bounced', { bounce: { type: 'Transient' } }),
    example('email.bounced', { bounce: { type: 'Undetermined' } }),
    example('email.delivery_delayed'), example('email.delivered'), example('email.failed'),
    example('email.suppressed'), example('suppression.added'),
    example('email.complained', { to: [address, 'another@example.test'] }),
  ];

  for (const event of events) assert.equal((await handler(signedRequest(JSON.stringify(event)))).status, 200);
  assert.deepEqual(calls, []);
});

Deno.test('valid signatures cannot make malformed feedback eligible', async () => {
  const { handler, calls } = fixture();
  const examples = [
    example('email.bounced', { bounce: {} }),
    example('email.complained', { to: [] }),
    example('email.complained', { to: address }),
    example('email.complained', { to: [null] }),
    example('email.complained', { to: ['Display Name <person@example.test>'] }),
    example('email.complained', { to: ['person@example.test\nCC: another@example.test'] }),
    example('email.complained', { to: ['a..b@example.test'] }),
    example('email.complained', { to: ['person@-example.test'] }),
    example('email.complained', { email_id: 'log-only' }),
    { type: 'email.complained', data: null },
  ];

  for (const event of examples) assert.equal((await handler(signedRequest(JSON.stringify(event)))).status, 400);
  assert.deepEqual(calls, []);
});

Deno.test('missing config and malformed or unverifiable requests never reach storage', async () => {
  const { handler, calls } = fixture();
  const original = JSON.stringify(example('email.complained'));
  const noConfig = createEmailFeedbackHandler({ getSigningSecret: () => undefined, record: () => {
    throw new Error('Storage must not be called');
  } });
  assert.equal((await noConfig(signedRequest(original))).status, 503);

  const invalidConfig = createEmailFeedbackHandler({ getSigningSecret: () => 'not-a-secret', record: () => {
    throw new Error('Storage must not be called');
  } });
  assert.equal((await invalidConfig(signedRequest(original))).status, 503);
  const method = await handler(new Request('https://example.test'));
  assert.equal(method.status, 405);
  assert.equal(method.headers.get('allow'), 'POST');
  assert.equal((await handler(signedRequest(original, { headers: { 'content-type': 'text/plain' } }))).status, 415);
  assert.equal((await handler(signedRequest(original, { headers: { 'svix-id': '' } }))).status, 401);
  assert.equal((await handler(signedRequest(original, { headers: { 'svix-timestamp': '101foo' } }))).status, 401);
  assert.equal((await handler(signedRequest(original, { headers: { 'svix-id': 'msg_other' } }))).status, 401);
  assert.equal((await handler(signedRequest(original, { replacement: original + '\n' }))).status, 401);
  assert.equal((await handler(signedRequest(original, { date: new Date(Date.now() - 600_000) }))).status, 401);
  assert.equal((await handler(signedRequest(original, { date: new Date(Date.now() + 600_000) }))).status, 401);
  assert.equal((await handler(signedRequest(original, { headers: { 'Content-Length': '70000' } }))).status, 413);
  assert.equal((await handler(signedRequest(original, { replacement: 'x'.repeat(65_537) }))).status, 413);
  assert.deepEqual(calls, []);
});

Deno.test('a temporary storage failure or early callback receives an empty retry response', async () => {
  const body = JSON.stringify(example('email.complained'));
  for (const record of [
    () => Promise.resolve('retry' as const),
    () => Promise.reject(new Error(`Storage could not write ${address}`)),
  ]) {
    const handler = createEmailFeedbackHandler({ getSigningSecret: () => secret, record });
    const result = await handler(signedRequest(body));
    assert.equal(result.status, 503);
    assert.equal(await result.text(), '');
  }
});
