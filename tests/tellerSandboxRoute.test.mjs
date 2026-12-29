import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { createTellerSandboxRoute } from '../scripts/bank-feed/teller-sandbox-route.ts';

const origin = 'https://mintea-fixture.example';
const endpoint = origin + '/sandbox/account-check';
const keys = generateKeyPairSync('ed25519');
const otherKey = generateKeyPairSync('ed25519').privateKey;
const review = {
  ownerId: 'fixture_owner', sessionId: 'fixture_session', reviewId: 'fixture_review',
  accountId: 'acc_fixture_server', institutionId: 'fixture_institution', environment: 'sandbox',
};
const callback = {
  accessToken: 'fictional.sandbox-token',
  user: { id: 'fixture_provider_user' },
  enrollment: { id: 'fixture_provider_enrollment', institution: { id: 'body_institution' } },
  accountId: 'body_chosen_account',
};
const metadata = {
  id: review.accountId, institution: { id: review.institutionId }, enrollment_id: callback.enrollment.id,
  currency: 'USD', type: 'depository', subtype: 'checking', status: 'open',
  links: { transactions: 'https://ignored.example/transactions' },
};

function signedCallback(nonce, payload = callback, key = keys.privateKey) {
  const message = [nonce, payload.accessToken, payload.user.id, payload.enrollment.id, payload.environment ?? 'sandbox'].join('.');
  const signature = sign(null, createHash('sha256').update(message).digest(), key);
  // The fixture's wire format is deliberately distinct from a provider format.
  return { ...payload, signatures: ['fixture-hex:' + signature.toString('hex')] };
}

function fixture(context, { resolve, onConsume, onMetadata } = {}) {
  let current = { ...review, expiresAt: Date.now() + 600_000 };
  const saved = new Map();
  const counts = { inserted: 0, consumed: 0, decoded: 0, metadata: 0 };
  const configuration = {
    endpoint, signingKey: keys.publicKey,
    store: {
      async insert(challenge) {
        assert.equal(saved.has(challenge.nonce), false);
        counts.inserted++;
        saved.set(challenge.nonce, challenge);
      },
      async consume({ ownerId, sessionId, nonce }) {
        const challenge = saved.get(nonce);
        if (!challenge || challenge.ownerId !== ownerId || challenge.sessionId !== sessionId || challenge.expiresAt <= Date.now()) return null;
        counts.consumed++;
        saved.delete(nonce);
        await onConsume?.();
        return challenge;
      },
    },
    async resolveReview({ headers }) {
      if (headers.get('cookie') !== 'fixture=authenticated') return null;
      return resolve ? resolve(current) : current;
    },
    decodeSignatures(wire) {
      counts.decoded++;
      return wire.map((value) => {
        if (typeof value !== 'string' || !/^fixture-hex:[0-9a-f]{128}$/.test(value)) throw new Error('Malformed fixture signature');
        return Buffer.from(value.slice('fixture-hex:'.length), 'hex');
      });
    },
  };
  context.mock.method(globalThis, 'fetch', async (url, init) => {
    counts.metadata++;
    assert.equal(url === 'https://api.teller.io/accounts/' + review.accountId, true);
    assert.equal(init.headers.Authorization === 'Basic ' + Buffer.from(callback.accessToken + ':').toString('base64'), true);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.body, undefined);
    return onMetadata ? onMetadata() : Response.json(metadata);
  });

  const handle = createTellerSandboxRoute(configuration);
  const request = (value, options = {}) => {
    const headers = { origin, 'content-type': 'application/json', cookie: 'fixture=authenticated', ...options.headers };
    return handle(new Request(options.url ?? endpoint, {
      method: options.method ?? 'POST',
      headers,
      body: options.body ?? (value === undefined ? undefined : JSON.stringify(value)),
      ...(options.body instanceof ReadableStream ? { duplex: 'half' } : {}),
    }));
  };
  const begin = async () => {
    const result = await request({ action: 'begin' });
    assert.equal(result.status, 200);
    assert.equal(result.headers.get('cache-control'), 'no-store');
    const challenge = await result.json();
    assert.deepEqual(Object.keys(challenge), ['nonce']);
    assert.equal(/^[A-Za-z0-9_-]{43}$/.test(challenge.nonce), true);
    return challenge.nonce;
  };
  const complete = (nonce, payload = signedCallback(nonce), options) => request({ action: 'complete', nonce, callback: payload }, options);
  return { begin, complete, request, configuration, counts, updateReview: (next) => {
    current = next === null ? null : { ...review, expiresAt: Date.now() + 600_000, ...next };
  } };
}

async function expect(response, status, body) {
  assert.equal(response.status, status);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.equal(response.headers.get('referrer-policy'), 'no-referrer');
  assert.equal(response.headers.get('access-control-allow-origin'), null);
  assert.equal(response.headers.get('location'), null);
  assert.deepEqual(await response.json(), body);
}

test('same-origin authenticated requests verify a signed callback once and return only a boolean', async (context) => {
  const { begin, complete, counts } = fixture(context);
  const nonce = await begin();
  assert.deepEqual(counts, { inserted: 1, consumed: 0, decoded: 0, metadata: 0 });
  const results = await Promise.all([complete(nonce), complete(nonce)]);
  results.sort((a, b) => a.status - b.status);
  await expect(results[0], 200, { verified: true });
  await expect(results[1], 403, { verified: false });
  await expect(await complete(nonce), 403, { verified: false });
  assert.equal(counts.consumed, 1);
  assert.equal(counts.metadata, 1);
});

test('the route rejects other origins, endpoints, methods, forged selectors and unauthorized sessions', async (context) => {
  const { request, configuration, counts } = fixture(context);
  const begin = { action: 'begin' };
  for (const options of [
    { headers: { origin: 'https://other.example' } },
    { headers: { origin: 'null' } },
    { headers: { origin: '' } },
    { headers: { 'sec-fetch-site': 'same-site' } },
    { headers: { cookie: '' } },
    { url: endpoint + '?review=fixture_review' },
    { url: origin + '/different-path' },
    { url: 'https://other.example/sandbox/account-check' },
  ]) await expect(await request(begin, options), 403, { error: 'not_authorized' });
  const wrongMethod = await request(undefined, { method: 'GET' });
  assert.equal(wrongMethod.headers.get('allow'), 'POST');
  await expect(wrongMethod, 405, { error: 'method_not_allowed' });
  for (const selection of [{ ownerId: review.ownerId }, { sessionId: review.sessionId }, { accountId: review.accountId }]) {
    await expect(await request({ ...begin, ...selection }), 400, { error: 'invalid_request' });
  }
  assert.throws(() => createTellerSandboxRoute({ ...configuration, decodeSignatures: undefined }), /Configure a trusted/);
  assert.throws(() => createTellerSandboxRoute({ ...configuration, endpoint: 'http://insecure.example/check' }), /Configure a trusted/);
  assert.deepEqual(counts, { inserted: 0, consumed: 0, decoded: 0, metadata: 0 });
});

test('only bounded UTF-8 JSON reaches the explicit signature decoder', async (context) => {
  const { request, begin, complete, counts } = fixture(context);
  for (const headers of [{ 'content-type': 'text/plain' }, { 'content-type': 'application/json; charset=latin1' },
    { 'content-encoding': 'gzip' }]) {
    await expect(await request({ action: 'begin' }, { headers }), 415, { error: 'invalid_request' });
  }
  for (const body of ['{', '[]', Uint8Array.of(0xc0, 0x80)]) {
    await expect(await request(undefined, { body }), 400, { error: 'invalid_request' });
  }
  await expect(await request({ action: 'begin' }, { headers: { 'content-length': '32769' } }), 413, { error: 'invalid_request' });
  const streamed = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(16_384));
      controller.enqueue(new Uint8Array(16_385));
    },
  });
  await expect(await request(undefined, { body: streamed, headers: { 'content-length': '1' } }), 413, { error: 'invalid_request' });
  const nonce = await begin();
  await expect(await complete(nonce, { ...callback, signatures: Array(17).fill('oversized') }), 400, { error: 'invalid_request' });
  assert.equal(counts.decoded, 0);
  await expect(await complete(nonce, { ...callback, signatures: ['not a fixture signature'] }), 400, { error: 'invalid_request' });
  assert.equal(counts.decoded, 1);
  assert.equal(counts.consumed, 0);
  assert.equal(counts.metadata, 0);
});

test('the body deadline cancels a stalled request without issuing a challenge', async (context) => {
  const { request, counts } = fixture(context);
  const deadline = new AbortController();
  const started = Promise.withResolvers();
  context.mock.method(AbortSignal, 'timeout', (ms) => {
    assert.equal(ms, 5_000);
    started.resolve();
    return deadline.signal;
  });
  let cancelled = false;
  const body = new ReadableStream({ cancel() { cancelled = true; } });
  const pending = request(undefined, { body });
  await started.promise;
  deadline.abort();
  await expect(await pending, 400, { error: 'invalid_request' });
  assert.equal(cancelled, true);
  assert.equal(counts.inserted, 0);
});

test('a signed challenge is bound to the current review, owner and session and expires', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00Z') });
  const { begin, complete, counts, updateReview } = fixture(context);
  const nonce = await begin();
  const signed = signedCallback(nonce);
  for (const payload of [
    { ...signed, accessToken: 'changed.fixture-token' },
    signedCallback(nonce, callback, otherKey),
    signedCallback(nonce, { ...callback, environment: 'development' }),
  ]) await expect(await complete(nonce, payload), 403, { verified: false });
  for (const changed of [
    { ownerId: 'another_owner' }, { sessionId: 'another_session' }, { accountId: 'another_account' },
    { institutionId: 'another_institution' }, { reviewId: 'new_review' },
  ]) {
    updateReview(changed);
    await expect(await complete(nonce), 403, { verified: false });
  }
  for (const unavailable of [null, { environment: 'development' }, { expiresAt: Date.now() }]) {
    updateReview(unavailable);
    await expect(await complete(nonce), 403, { error: 'not_authorized' });
  }
  updateReview({});
  context.mock.timers.tick(300_000);
  await expect(await complete(nonce), 403, { verified: false });
  assert.equal(counts.consumed, 0);
  assert.equal(counts.metadata, 0);
});

test('revocation while consuming or reading metadata cannot return a successful account check', async (context) => {
  let revoke;
  let point = 'consume';
  const { begin, complete, counts, updateReview } = fixture(context, {
    onConsume: () => { if (point === 'consume') revoke(); },
    onMetadata: () => {
      revoke();
      return Response.json(metadata);
    },
  });
  revoke = () => updateReview(null);
  await expect(await complete(await begin()), 403, { verified: false });
  assert.equal(counts.metadata, 0);
  updateReview({});
  point = 'metadata';
  await expect(await complete(await begin()), 403, { verified: false });
  assert.equal(counts.metadata, 1);
});

test('a renewed session cannot extend a challenge past its original authorization expiry', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2026-01-01T00:00:00Z') });
  const { begin, complete, counts, updateReview } = fixture(context);
  updateReview({ expiresAt: Date.now() + 1_000 });
  const nonce = await begin();
  context.mock.timers.tick(1_000);
  updateReview({});
  await expect(await complete(nonce), 403, { verified: false });
  assert.equal(counts.metadata, 0);
});

test('provider redirects and diagnostics never reach the response', async (context) => {
  const responses = [
    () => Response.redirect('https://elsewhere.example/'),
    () => { throw new Error('Fixture diagnostic ' + callback.accessToken); },
  ];
  const { begin, complete, counts } = fixture(context, { onMetadata: () => responses.shift()() });
  for (let i = 0; i < 2; i++) await expect(await complete(await begin()), 403, { verified: false });
  assert.equal(counts.metadata, 2);
});
