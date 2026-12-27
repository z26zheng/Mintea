import assert from 'node:assert/strict';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import test from 'node:test';
import { createTellerSandboxEnrollment } from '../scripts/bank-feed/teller-enrollment.ts';
import { createTellerSandboxAccountCheck } from '../scripts/bank-feed/teller-sandbox.ts';

const trustedKey = generateKeyPairSync('ed25519');
const otherKey = generateKeyPairSync('ed25519');
const scope = { ownerId: 'local-owner', sessionId: 'local-session' };
const review = { accountId: 'acc_fixture', institutionId: 'fixture_bank' };
const accountPath = `/accounts/${review.accountId}`;
const transactionsPath = `${accountPath}/transactions`;
const callback = {
  accessToken: 'fixture.token-only', user: { id: 'provider_user', name: 'Untrusted User' },
  enrollment: { id: 'enr_fixture', institution: { id: 'untrusted_bank', name: 'Untrusted Bank' } },
  signatures: ['signature decoded by the caller'],
};
const account = {
  id: review.accountId, institution: { id: review.institutionId }, enrollment_id: 'enr_fixture',
  currency: 'USD', type: 'depository', subtype: 'checking', status: 'open',
  links: { transactions: `https://api.teller.io${transactionsPath}` },
};

function signed(nonce, payload = callback, key = trustedKey.privateKey) {
  const message = `${nonce}.${payload.accessToken}.${payload.user.id}.${payload.enrollment.id}.${payload.environment ?? 'sandbox'}`;
  return sign(null, createHash('sha256').update(message).digest(), key);
}

function fixture({ accountResult = account, beforeConsume, transportFailure } = {}) {
  const challenges = new Map();
  const requests = [];
  let consumeAttempts = 0;
  let transports = 0;
  const service = createTellerSandboxEnrollment({
    signingKey: trustedKey.publicKey,
    store: {
      async insert(challenge) {
        assert.equal(challenges.has(challenge.nonce), false);
        challenges.set(challenge.nonce, challenge);
      },
      async consume({ nonce, ownerId, sessionId }) {
        consumeAttempts++;
        await beforeConsume?.();
        const challenge = challenges.get(nonce);
        if (!challenge || challenge.ownerId !== ownerId || challenge.sessionId !== sessionId || challenge.expiresAt <= Date.now()) return null;
        challenges.delete(nonce);
        return challenge;
      },
    },
    transportForToken(token) {
      assert.equal(token, callback.accessToken);
      transports++;
      return async (url, init) => {
        assert.equal(url.origin, 'https://api.teller.io');
        assert.equal(init.method, 'GET');
        requests.push(url.pathname + url.search);
        if (transportFailure) throw new Error('Sensitive fixture diagnostic ' + token);
        assert.equal(url.pathname, accountPath);
        return Response.json(accountResult);
      };
    },
  });
  return { service, requests, countConsumes: () => consumeAttempts, countTransports: () => transports };
}

test('a documented Teller callback without an environment verifies only the reviewed Sandbox account', async () => {
  const { service, requests, countTransports } = fixture();
  const nonce = await service.begin(scope, review);
  assert.match(nonce, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(await service.begin(scope, review), nonce);
  assert.equal(await service.complete(scope, nonce, callback, [new Uint8Array(64), signed(nonce)]), true);
  assert.deepEqual(requests, [accountPath]);
  assert.equal(countTransports(), 1);
  assert.equal(await service.complete(scope, nonce, callback, [signed(nonce)]), false);
  assert.equal(countTransports(), 1);
});

test('only the trusted key and the exact Sandbox digest can authorize transport', async () => {
  const { service, countConsumes, countTransports } = fixture();
  const nonce = await service.begin(scope, review);
  const signature = signed(nonce);
  for (const changed of [
    { ...callback, accessToken: 'different.token' },
    { ...callback, user: { id: 'other_user' } },
    { ...callback, enrollment: { id: 'enr_other' } },
  ]) assert.equal(await service.complete(scope, nonce, changed, [signature]), false);

  const production = { ...callback, environment: 'production' };
  assert.equal(await service.complete(scope, nonce, production, [signed(nonce, production)]), false);
  assert.equal(await service.complete(scope, nonce, callback, [signed(nonce, production)]), false);
  for (const environment of ['development', null, undefined]) {
    assert.equal(await service.complete(scope, nonce, { ...callback, environment }, [signature]), false);
  }
  const replacedKey = { ...callback, signingKey: otherKey.publicKey, signatures: [signed(nonce, callback, otherKey.privateKey)] };
  assert.equal(await service.complete(scope, nonce, replacedKey, replacedKey.signatures), false);
  assert.equal(await service.complete(scope, nonce, callback, [new Uint8Array(63)]), false);
  const raw = `${nonce}.${callback.accessToken}.${callback.user.id}.${callback.enrollment.id}.sandbox`;
  assert.equal(await service.complete(scope, nonce, callback, [sign(null, Buffer.from(raw), trustedKey.privateKey)]), false);
  const differentNonce = await service.begin(scope, review);
  assert.equal(await service.complete(scope, differentNonce, callback, [signature]), false);
  assert.equal(countConsumes(), 0);
  assert.equal(countTransports(), 0);
  assert.equal(await service.complete(scope, nonce, { ...callback, environment: 'sandbox' }, [signature]), true);
});

test('Teller enrollment binds owner and session and expires before transport', async (context) => {
  context.mock.timers.enable({ apis: ['Date'], now: Date.parse('2024-02-29T12:00:00Z') });
  const { service, countTransports } = fixture();
  const nonce = await service.begin(scope, review);
  const signature = signed(nonce);
  assert.equal(await service.complete({ ...scope, ownerId: 'another-owner' }, nonce, callback, [signature]), false);
  assert.equal(await service.complete({ ...scope, sessionId: 'another-session' }, nonce, callback, [signature]), false);
  assert.equal(countTransports(), 0);
  assert.equal(await service.complete(scope, nonce, callback, [signature]), true);

  const expired = await service.begin(scope, review);
  context.mock.timers.tick(5 * 60 * 1000);
  assert.equal(await service.complete(scope, expired, callback, [signed(expired)]), false);
  assert.equal(countTransports(), 1);
});

test('overlapping completions consume the challenge once before either reaches transport', async () => {
  const bothWaiting = Promise.withResolvers();
  const release = Promise.withResolvers();
  let waiting = 0;
  const { service, countTransports } = fixture({ beforeConsume: async () => {
    if (++waiting === 2) bothWaiting.resolve();
    await release.promise;
  } });
  const nonce = await service.begin(scope, review);
  const signatures = [signed(nonce)];
  const attempts = [service.complete(scope, nonce, callback, signatures), service.complete(scope, nonce, callback, signatures)];
  await bothWaiting.promise;
  assert.equal(countTransports(), 0);
  release.resolve();
  assert.deepEqual((await Promise.all(attempts)).sort(), [false, true]);
  assert.equal(countTransports(), 1);
});

test('provider account mismatches or sensitive transport failures leave the challenge consumed', async () => {
  for (const options of [
    { accountResult: { ...account, id: 'acc_other' } },
    { accountResult: { ...account, institution: { id: callback.enrollment.institution.id } } },
    { accountResult: { ...account, enrollment_id: 'enr_other' } },
    { transportFailure: true },
  ]) {
    const { service, requests, countTransports } = fixture(options);
    const nonce = await service.begin(scope, review);
    const signature = signed(nonce);
    assert.equal(await service.complete(scope, nonce, callback, [signature]), false);
    assert.equal(await service.complete(scope, nonce, callback, [signature]), false);
    assert.equal(countTransports(), 1);
    assert.deepEqual(requests, [accountPath]);
  }
});

test('opt-in Sandbox HTTP transport sends credentials only for the signed reviewed account', async (context) => {
  const saved = new Map();
  const check = createTellerSandboxAccountCheck({
    signingKey: trustedKey.publicKey,
    store: {
      async insert(challenge) { saved.set(challenge.nonce, challenge); },
      async consume({ ownerId, sessionId, nonce }) {
        const challenge = saved.get(nonce);
        if (!challenge || challenge.ownerId !== ownerId || challenge.sessionId !== sessionId) return null;
        saved.delete(nonce);
        return challenge;
      },
    },
  });
  const calls = [];
  const responses = [Response.json(account), Response.redirect('https://elsewhere.example.test/'), new Error('fixture failure')];
  context.mock.method(globalThis, 'fetch', async (url, init) => {
    calls.push({ url, init });
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  });

  const nonce = await check.begin(scope, review);
  const production = { ...callback, environment: 'production' };
  assert.equal(await check.complete(scope, nonce, callback, [signed(nonce, production)]), false);
  assert.equal(await check.complete(scope, nonce, production, [signed(nonce)]), false);
  assert.equal(await check.complete({ ...scope, sessionId: 'another' }, nonce, callback, [signed(nonce)]), false);
  for (const accessToken of ['other:password', 'áccent', 'two words']) {
    const bad = { ...callback, accessToken };
    const rejected = await check.begin(scope, review);
    assert.equal(await check.complete(scope, rejected, bad, [signed(rejected, bad)]), false);
  }
  assert.equal(calls.length, 0);
  assert.equal(await check.complete(scope, nonce, callback, [signed(nonce)]), true);
  assert.equal(await check.complete(scope, nonce, callback, [signed(nonce)]), false);
  assert.equal(calls.length, 1);
  for (let i = 0; i < 2; i++) {
    const next = await check.begin(scope, review);
    assert.equal(await check.complete(scope, next, callback, [signed(next)]), false);
    assert.equal(await check.complete(scope, next, callback, [signed(next)]), false);
  }
  assert.equal(calls.length, 3);
  for (const { url, init } of calls) {
    assert.equal(url, 'https://api.teller.io' + accountPath);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.ok(init.signal instanceof AbortSignal);
    assert.deepEqual(init.headers, {
      Accept: 'application/json',
      Authorization: 'Basic ' + Buffer.from(callback.accessToken + ':').toString('base64'),
    });
    assert.equal(init.body, undefined);
  }
});
