import assert from 'node:assert/strict';
import { exportJWK, generateKeyPair, type JWK } from 'npm:jose@5.10.0';
import { PlaidApiError } from '../_shared/plaid.ts';
import { createPlaidKeyLookup } from './verificationKeys.ts';

const { publicKey } = await generateKeyPair('ES256');
const publicJwk = await exportJWK(publicKey);
const key = (kid: string): JWK => ({ ...publicJwk, kid });

Deno.test('misses are rate-limited per environment, cached keys and in-flight duplicates still work', async () => {
  let now = 0;
  const calls: string[] = [];
  const heldFirst = Promise.withResolvers<JWK>();
  const heldSecond = Promise.withResolvers<JWK>();
  const lookup = createPlaidKeyLookup((keyId, environment) => {
    calls.push(`${environment}:${keyId}`);
    if (environment === 'production' && keyId === 'first') return heldFirst.promise;
    if (environment === 'production' && keyId === 'second') return heldSecond.promise;
    return Promise.resolve(key(keyId));
  }, () => now);

  const warm = await lookup('warm', 'production');
  const first = lookup('first', 'production');
  const repeated = lookup('first', 'production');
  const second = lookup('second', 'production');
  await assert.rejects(lookup('third', 'production'), /lookup limit/);
  assert.strictEqual(await lookup('warm', 'production'), warm);
  assert.ok(await lookup('first', 'sandbox'), 'production in-flight lookups do not block Sandbox');
  heldFirst.resolve(key('first'));
  heldSecond.resolve(key('second'));
  assert.strictEqual(await first, await repeated);
  assert.ok(await second);
  assert.ok(await lookup('third', 'production'), 'a concurrent rejection did not debit the fourth lookup');

  await assert.rejects(lookup('fourth', 'production'), /lookup limit/);
  assert.strictEqual(await lookup('warm', 'production'), warm);
  now += 4900;
  await assert.rejects(lookup('fourth', 'production'), /lookup limit/);
  assert.deepEqual(calls, [
    'production:warm',
    'production:first',
    'production:second',
    'sandbox:first',
    'production:third',
  ]);
  now += 100;
  assert.ok(await lookup('fourth', 'production'));
  await assert.rejects(lookup('fifth', 'production'), /lookup limit/);
});

Deno.test('only definitive key input rejections are cached briefly, with independent environments', async () => {
  let now = 0;
  const calls: string[] = [];
  const lookup = createPlaidKeyLookup((keyId, environment) => {
    calls.push(`${environment}:${keyId}`);
    if (environment === 'production' && now < 15_000) {
      return Promise.reject(
        new PlaidApiError(400, {
          error_type: 'INVALID_INPUT',
          error_code: 'INVALID_FIELD',
          request_id: 'fixture-request',
        }),
      );
    }
    return Promise.resolve(key(keyId));
  }, () => now);

  assert.equal(await lookup('rotating', 'production'), null);
  assert.ok(await lookup('rotating', 'sandbox'));
  now = 14_999;
  assert.equal(await lookup('rotating', 'production'), null);
  assert.deepEqual(calls, ['production:rotating', 'sandbox:rotating']);
  now += 1;
  assert.ok(await lookup('rotating', 'production'), 'a brief rejection cannot permanently block a real key');
  assert.deepEqual(calls, ['production:rotating', 'sandbox:rotating', 'production:rotating']);
});

Deno.test('provider outages, rate limits and malformed keys never populate the rejection cache', async () => {
  const responses = [
    new Error('fixture transport error'),
    new PlaidApiError(429, { error_code: 'RATE_LIMIT_EXCEEDED' }),
    key('different-key'),
    key('wanted-key'),
  ];
  const lookup = createPlaidKeyLookup(() => {
    const response = responses.shift();
    assert.ok(response);
    return response instanceof Error ? Promise.reject(response) : Promise.resolve(response);
  }, () => 0);
  await assert.rejects(lookup('wanted-key', 'production'), /fixture transport error/);
  await assert.rejects(lookup('wanted-key', 'production'), { status: 429 });
  await assert.rejects(lookup('wanted-key', 'production'), /unusable verification key/);
  assert.ok(await lookup('wanted-key', 'production'));
  assert.equal(responses.length, 0);
});

Deno.test('the bounded successful cache retains recently used keys and eventually refreshes them', async () => {
  let now = 0;
  const fetched: string[] = [];
  const lookup = createPlaidKeyLookup((keyId) => {
    fetched.push(keyId);
    return Promise.resolve(key(keyId));
  }, () => now);

  const first = await lookup('fixture-0', 'production');
  for (let index = 1; index < 16; index += 1) {
    now += 5000;
    await lookup(`fixture-${index}`, 'production');
  }
  assert.strictEqual(await lookup('fixture-0', 'production'), first);
  await lookup('fixture-new', 'production');
  assert.strictEqual(await lookup('fixture-0', 'production'), first);
  assert.equal(fetched.length, 17);

  await lookup('fixture-1', 'production');
  assert.equal(fetched.at(-1), 'fixture-1');
  now = 60 * 60 * 1000;
  await lookup('fixture-0', 'production');
  assert.equal(fetched.at(-1), 'fixture-0');
  assert.equal(fetched.length, 19);
});

Deno.test('an expired key cannot enter the successful cache and an invalid expiry stays retryable', async () => {
  let now = 0;
  const expirations = [1_700_000_000, 'invalid', null];
  const lookup = createPlaidKeyLookup(kid =>
    Promise.resolve({ ...key(kid), expired_at: expirations.shift() }), () => now);
  assert.equal(await lookup('fixture', 'production'), null);
  assert.equal(await lookup('fixture', 'production'), null);
  assert.equal(expirations.length, 2);
  now = 15_000;
  await assert.rejects(lookup('fixture', 'production'), /unusable verification key/);
  const active = await lookup('fixture', 'production');
  assert.ok(active);
  assert.strictEqual(await lookup('fixture', 'production'), active);
  assert.equal(expirations.length, 0);
});
