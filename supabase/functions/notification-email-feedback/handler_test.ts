import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { Webhook } from 'npm:standardwebhooks@1.1.1';
import { withServicePreflight } from '../_shared/servicePreflight.ts';
import { createEmailFeedbackHandler } from './handler.ts';

// The test sender and receiver share a fresh key for this run only.
const testSigningKey = () => 'whsec_' + randomBytes(32).toString('base64');
const secret = testSigningKey();
const id = 'msg_synthetic_test';
const providerId = '56761188-7520-42d8-8898-ff6fc54ce618';
const address = 'Subscriber+Alerts@Example.test';
const signer = new Webhook(secret);
const unexpectedUnsubscribe = (): never => { throw new Error('Must not unsubscribe during provider feedback'); };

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

function fixture(signingKey = secret) {
  const calls: unknown[] = [];
  const handler = createEmailFeedbackHandler({
    getSigningSecret: () => signingKey,
    unsubscribe: unexpectedUnsubscribe,
    record: (value) => {
      calls.push(value);
      return Promise.resolve('acknowledged');
    },
  });
  return { handler, calls };
}

Deno.test('a callback signed for another receiver records nothing', async () => {
  const { handler, calls } = fixture(testSigningKey());
  const result = await handler(signedRequest(JSON.stringify(example('email.bounced'))));
  assert.equal(result.status, 401);
  assert.deepEqual(calls, []);
});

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

Deno.test('verified Resend tags pass one exact delivery reference and leave untagged feedback compatible', async () => {
  const { handler, calls } = fixture();
  const reference = 'bc'.repeat(32);
  for (const type of ['email.bounced', 'email.complained']) {
    const tagged = JSON.stringify(example(type, { tags: { mintea_delivery: reference, ignored: 'private' } }));
    const tampered = tagged.replace(reference, 'ab'.repeat(32));
    assert.equal((await handler(signedRequest(tagged, { replacement: tampered }))).status, 401);
    assert.equal((await handler(signedRequest(tagged))).status, 200);
  }
  for (const tags of [null, {}, { other: reference }]) {
    assert.equal((await handler(signedRequest(JSON.stringify(example('email.complained', { tags }))))).status, 200);
  }
  assert.deepEqual(calls, [
    { providerId, email: address.toLowerCase(), reason: 'hard-bounce', reference },
    { providerId, email: address.toLowerCase(), reason: 'complaint', reference },
    ...Array.from({ length: 3 }, () => ({ providerId, email: address.toLowerCase(), reason: 'complaint' })),
  ]);
});

Deno.test('verified delivery outcomes keep only the original receipt identity and signed event time', async () => {
  const { handler, calls } = fixture();
  const reference = 'bc'.repeat(32);
  const occurredAt = '2026-11-22T23:41:12.126789Z';
  const expected = [];
  for (const [type, outcome] of [
    ['email.sent', 'sent'], ['email.delivered', 'delivered'], ['email.delivery_delayed', 'delayed'],
    ['email.failed', 'failed'], ['email.suppressed', 'suppressed'],
  ]) {
    const event = { ...example(type, { tags: { mintea_delivery: reference, ignored: 'private' } }),
      created_at: occurredAt.replace('Z', '+00:00') };
    const original = JSON.stringify(event);
    const reply = await handler(signedRequest(original));
    assert.equal(reply.status, 200);
    assert.equal(reply.headers.get('Cache-Control'), 'no-store');
    assert.equal(await reply.text(), '');
    assert.equal((await handler(signedRequest(original, { replacement: original.replace(occurredAt.slice(0, -1), '2026-11-23T12:00:00') }))).status, 401);
    expected.push({ providerId, email: address.toLowerCase(), outcome, occurredAt, reference });
  }
  assert.equal((await handler(signedRequest(JSON.stringify(example('email.failed'))))).status, 200);
  expected.push({ providerId, email: address.toLowerCase(), outcome: 'failed', occurredAt: '2026-11-22T23:41:12.126Z' });
  assert.deepEqual(calls, expected);
});

Deno.test('outcomes require an exact UTC event time and cannot downgrade a malformed tag to an untagged event', async () => {
  const { handler, calls } = fixture();
  for (const created_at of [undefined, null, 1763854872000, '0000-01-01T00:00:00Z', '2026-02-29T23:41:12Z', '2026-11-22T24:00:00Z',
    '2026-11-22T23:41:12Z\n', '2026-11-22T23:41:12', '2026-11-22T23:41:12.123456789Z']) {
    const original = JSON.stringify({ ...example('email.delivered'), created_at });
    assert.equal((await handler(signedRequest(original))).status, 400);
  }
  const malformed = JSON.stringify(example('email.delivered', { tags: { mintea_delivery: null } }));
  assert.equal((await handler(signedRequest(malformed))).status, 400);
  assert.deepEqual(calls, []);
});

Deno.test('malformed delivery tags cannot fall back to provider-ID feedback', async () => {
  const { handler, calls } = fixture();
  const reference = 'bc'.repeat(32);
  const tags = [
    ...[null, 123, ['wrong'], {}, '', reference.slice(1), reference.toUpperCase(), reference + '\n', 'z'.repeat(64)]
      .map((value) => ({ mintea_delivery: value })),
    [{ name: 'mintea_delivery', value: reference }],
    reference,
  ];
  for (const value of tags) {
    const result = await handler(signedRequest(JSON.stringify(example('email.complained', { tags: value }))));
    assert.equal(result.status, 400);
    assert.equal(await result.text(), '');
  }
  assert.deepEqual(calls, []);
});

Deno.test('transient, temporary, unsupported and multiple-recipient events have no effects', async () => {
  const { handler, calls } = fixture();
  const events = [
    example('email.bounced', { bounce: { type: 'Temporary' } }),
    example('email.bounced', { bounce: { type: 'Transient' } }),
    example('email.bounced', { bounce: { type: 'Undetermined' } }),
    example('email.opened'), example('suppression.added'),
    example('email.failed', { to: [address, 'another@example.test'] }),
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
  const noConfig = createEmailFeedbackHandler({ getSigningSecret: () => undefined, unsubscribe: unexpectedUnsubscribe, record: () => {
    throw new Error('Storage must not be called');
  } });
  assert.equal((await noConfig(signedRequest(original))).status, 503);

  const invalidConfig = createEmailFeedbackHandler({ getSigningSecret: () => 'not-a-secret', unsubscribe: unexpectedUnsubscribe, record: () => {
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
  for (const record of [
    () => Promise.resolve('retry' as const),
    () => Promise.reject(new Error(`Storage could not write ${address}`)),
  ]) {
    const handler = createEmailFeedbackHandler({ getSigningSecret: () => secret, record, unsubscribe: unexpectedUnsubscribe });
    for (const type of ['email.complained', 'email.failed']) {
      for (const tags of [undefined, { mintea_delivery: 'ab'.repeat(32) }]) {
        const body = JSON.stringify(example(type, { tags }));
        const result = await handler(signedRequest(body));
        assert.equal(result.status, 503);
        assert.equal(await result.text(), '');
      }
    }
  }
});

const token = 'ca'.repeat(32);
const optOutPath = '/notification-email-feedback/unsubscribe';
const optOutUrl = `https://example.test/functions/v1${optOutPath}?token=${token}`;
const body = 'List-Unsubscribe=One-Click';

function optOutRequest(url = optOutUrl, value: BodyInit = body, contentType?: string) {
  return new Request(url, {
    method: 'POST', body: value,
    headers: value instanceof FormData ? undefined : { 'content-type': contentType ?? 'application/x-www-form-urlencoded' },
  });
}

function optOutFixture(result: (digest: string) => Promise<boolean> = () => Promise.resolve(true), site?: string) {
  const calls: string[] = [];
  const signedFeedback: unknown[] = [];
  const handler = withServicePreflight(createEmailFeedbackHandler({
    getSigningSecret: () => secret,
    getAppUrl: () => site,
    record: (value) => { signedFeedback.push(value); return Promise.resolve('acknowledged'); },
    unsubscribe: (digest) => { calls.push(digest); return result(digest); },
  }));
  return { handler, calls, signedFeedback };
}

Deno.test('one-click opts out on exact URL-encoded or multipart POSTs without revealing whether the token matched', async () => {
  const expectedDigest = createHash('sha256').update(token, 'ascii').digest('hex');
  for (const known of [true, false]) {
    const { handler, calls, signedFeedback } = optOutFixture(() => Promise.resolve(known));
    const multipart = new FormData();
    multipart.append('List-Unsubscribe', 'One-Click');
    const responses = await Promise.all([
      handler(optOutRequest()),
      handler(optOutRequest(`https://example.test${optOutPath}?token=${token}`, multipart)),
    ]);
    for (const reply of responses) {
      assert.equal(reply.status, 200);
      assert.equal(reply.body, null);
      assert.deepEqual([...reply.headers], [['cache-control', 'no-store']]);
    }
    assert.deepEqual(calls, [expectedDigest, expectedDigest]);
    assert.deepEqual(signedFeedback, []);
  }
});

Deno.test('opening an old inbox link offers the standalone page without reading consent', async () => {
  for (const site of [undefined, 'https://accounts.example.com/']) {
    const { handler, calls, signedFeedback } = optOutFixture(undefined, site);
    for (const method of ['GET', 'HEAD']) {
      for (const path of [optOutUrl, `https://another.example.test${optOutPath}?token=${'f'.repeat(64)}`]) {
        const reply = await handler(new Request(path, { method, headers: {
          'x-forwarded-host': 'untrusted.example.com', origin: 'https://untrusted.example.com',
        } }));
        assert.equal(reply.status, 303);
        assert.equal(reply.body, null);
        assert.deepEqual([...reply.headers], [
          ['cache-control', 'no-store'],
          ['location', (site ?? 'https://mintea-ai.app/') + 'static/email/withdrawal#token=' + new URL(path).searchParams.get('token')],
          ['referrer-policy', 'no-referrer'],
          ['x-robots-tag', 'noindex, nofollow'],
        ]);
      }
    }
    for (const invalid of [optOutUrl + '&next=https://untrusted.example.com', optOutUrl.slice(0, -1), optOutUrl + '#private']) {
      const reply = await handler(new Request(invalid));
      assert.equal(reply.status, 400);
      assert.equal(reply.headers.has('location'), false);
    }
    assert.deepEqual(calls, []);
    assert.deepEqual(signedFeedback, []);
  }
});

Deno.test('a broken site address blocks the browser redirect while inbox withdrawal still works', async () => {
  const { handler, calls } = optOutFixture(undefined, 'https://accounts.example.com/?private');
  const result = await handler(new Request(optOutUrl));
  assert.equal(result.status, 503);
  assert.equal(result.headers.has('location'), false);
  assert.equal(result.body, null);
  assert.equal(calls.length, 0);
  assert.equal((await handler(optOutRequest())).status, 200);
  assert.equal(calls.length, 1);
});

Deno.test('one-click ignores other methods, lookalike paths, invalid tokens, and malformed or oversized forms', async () => {
  const { handler, calls, signedFeedback } = optOutFixture();
  for (const method of ['DELETE', 'PUT', 'OPTIONS']) {
    const reply = await handler(new Request(optOutUrl, { method }));
    assert.equal(reply.status, method === 'OPTIONS' ? 204 : 405);
    if (method !== 'OPTIONS') assert.equal(reply.headers.get('allow'), 'GET, HEAD, POST');
    assert.equal(reply.headers.get('Access-Control-Allow-Origin'), null);
  }
  for (const path of [`${optOutPath}/`, `${optOutPath}-recent`, '/unsubscribe', '/notification-email-feedback']) {
    assert.equal((await handler(optOutRequest(`https://example.test/functions/v1${path}?token=${token}`))).status, 415);
  }
  for (const query of ['', '?token=', '?token=' + token.toUpperCase(), `?token=${token}&token=${token}`,
    `?token=${token}&extra=value`, `?other=${token}`, `?token=%63${token.slice(1)}`]) {
    assert.equal((await handler(optOutRequest(`https://example.test${optOutPath}${query}`))).status, 400);
  }
  for (const invalid of ['', 'List-Unsubscribe=one-click', 'list-unsubscribe=One-Click', `${body}&user=private`, `${body}&${body}`]) {
    assert.equal((await handler(optOutRequest(optOutUrl, invalid))).status, 400);
  }
  const multipart = new FormData();
  multipart.append('List-Unsubscribe', new Blob(['One-Click']), 'marker.txt');
  assert.equal((await handler(optOutRequest(optOutUrl, multipart))).status, 400);
  assert.equal((await handler(optOutRequest(optOutUrl, body, 'multipart/form-data'))).status, 400);
  assert.equal((await handler(optOutRequest(optOutUrl, body, 'application/json'))).status, 415);
  assert.equal((await handler(optOutRequest(optOutUrl, `a`.repeat(2049)))).status, 413);
  assert.equal((await handler(new Request(optOutUrl, { method: 'POST', body, headers: {
    'content-type': 'application/x-www-form-urlencoded', 'content-length': '2049',
  } }))).status, 413);
  assert.deepEqual(calls, []);
  assert.deepEqual(signedFeedback, []);
});

Deno.test('an unavailable one-click store gets an empty retry while the signed webhook still verifies its own request', async () => {
  const { handler, calls, signedFeedback } = optOutFixture(() => Promise.reject(new Error(`private token ${token}`)));
  const reply = await handler(optOutRequest());
  assert.equal(reply.status, 503);
  assert.equal(reply.body, null);
  assert.deepEqual([...reply.headers], [['cache-control', 'no-store']]);
  assert.equal(calls.length, 1);
  const signed = JSON.stringify(example('email.complained'));
  assert.equal((await handler(signedRequest(signed, { replacement: signed + ' ' }))).status, 401);
  assert.equal((await handler(signedRequest(signed))).status, 200);
  assert.deepEqual(signedFeedback, [{ providerId, email: address.toLowerCase(), reason: 'complaint' }]);
  assert.equal(calls.length, 1);
});


Deno.test('browser withdrawal takes a bounded token only from the approved origin and returns neutral outcomes', async () => {
  const site = 'https://accounts.example.com';
  const url = 'https://database.example.com/functions/v1/notification-email-feedback/withdrawal';
  const invoke = (overrides: RequestInit = {}, target = url) => new Request(target, {
    method: 'POST', headers: { origin: site, 'content-type': 'application/x-www-form-urlencoded;charset=UTF-8' },
    body: 'token=' + token, ...overrides,
  });
  for (const known of [true, false]) {
    const { handler, calls, signedFeedback } = optOutFixture(() => Promise.resolve(known), site);
    for (const [request, status] of [
      [invoke({ method: 'GET', body: undefined }), 405],
      [invoke({ headers: { origin: site + '.test' } }), 403],
      [invoke({ headers: { 'content-type': 'application/x-www-form-urlencoded' } }), 403],
      [invoke({}, url + '?token=' + token), 400],
      [invoke({ body: 'token=' + token.slice(2) }), 400],
      [invoke({ body: 'token=' + token + '&id=private' }), 413],
      [invoke({ headers: { origin: site, 'content-type': 'application/json' } }), 415],
    ] as const) {
      const result = await handler(request);
      assert.equal(result.status, status);
      if (status === 403) assert.equal(result.headers.get('access-control-allow-origin'), null);
    }
    assert.deepEqual(calls, []);
    const result = await handler(invoke());
    assert.equal(result.status, 200);
    assert.equal(result.body, null);
    assert.equal(result.headers.get('vary'), 'Origin');
    assert.equal(result.headers.get('cache-control'), 'no-store');
    assert.equal(result.headers.get('access-control-allow-origin'), site);
    assert.equal(result.headers.get('access-control-allow-credentials'), null);
    assert.deepEqual(calls, [createHash('sha256').update(token).digest('hex')]);
    assert.deepEqual(signedFeedback, []);
  }
});
