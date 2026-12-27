import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { exportJWK, generateKeyPair, SignJWT } from 'npm:jose@5.10.0';
import { handlePlaidLinkWebhook, type LinkWebhookFields } from './linkConfirmation.ts';
import { createPlaidWebhookVerifier } from './verification.ts';

const completion = {
  webhook_type: 'LINK',
  webhook_code: 'SESSION_FINISHED',
  status: 'success',
  environment: 'production',
  link_session_id: 'fixture-session',
  link_token: 'link-production-Fixture',
  public_tokens: ['public-production-Fixture'],
  public_token: 'deprecated-fixture',
  item_id: 'irrelevant-fixture',
  metadata: 'é',
};
const encode = (event: LinkWebhookFields) => new TextEncoder().encode(`\ufeff ${JSON.stringify(event)}\r\n`).buffer;
const rawBody = encode(completion);
const hash = (value: string) => createHash('sha256').update(value).digest('hex');
const fingerprints = {
  p_link_fingerprint: hash(completion.link_token),
  p_public_fingerprint: hash(completion.public_tokens[0]),
};

Deno.test('only an exact signed production completion sends the two fingerprints', async () => {
  const { privateKey, publicKey } = await generateKeyPair('ES256');
  const key = await exportJWK(publicKey);
  const jwt = await new SignJWT({
    request_body_sha256: createHash('sha256').update(new Uint8Array(rawBody)).digest('hex'),
  })
    .setProtectedHeader({ alg: 'ES256', kid: 'fixture-key' }).setIssuedAt().sign(privateKey);
  const keyLookups: unknown[][] = [];
  const verify = createPlaidWebhookVerifier((keyId, environment) => {
    keyLookups.push([keyId, environment]);
    return Promise.resolve(key);
  });
  const writes: unknown[] = [];
  const confirm = (args: unknown) => {
    writes.push(args);
    return Promise.resolve({ data: true, error: null });
  };

  const first = await handlePlaidLinkWebhook(completion, rawBody, jwt, verify, confirm);
  assert.equal(first.status, 200);
  assert.deepEqual(await first.json(), { received: true });
  assert.deepEqual(writes, [fingerprints]);
  assert.deepEqual(keyLookups, [['fixture-key', 'production']]);

  const normalized = new TextEncoder().encode(JSON.stringify(completion)).buffer;
  const mismatch = await handlePlaidLinkWebhook(completion, normalized, jwt, verify, confirm);
  assert.equal(mismatch.status, 401);
  assert.deepEqual(await mismatch.json(), { error: 'Invalid signature' });
  assert.deepEqual(writes, [fingerprints]);
  assert.deepEqual(keyLookups, [['fixture-key', 'production']], 'a changed body cannot cause an unknown-key lookup');
});

Deno.test('invalid signatures cannot confirm, and stale or malformed assertions never fetch a verification key', async () => {
  const { privateKey } = await generateKeyPair('ES256');
  const { publicKey: wrongPublicKey } = await generateKeyPair('ES256');
  const wrongKey = await exportJWK(wrongPublicKey);
  const digest = createHash('sha256').update(new Uint8Array(rawBody)).digest('hex');
  const signed = (issuedAt: number) =>
    new SignJWT({ request_body_sha256: digest })
      .setProtectedHeader({ alg: 'ES256', kid: 'fixture-key' }).setIssuedAt(issuedAt).sign(privateKey);
  const now = Math.floor(Date.now() / 1000);
  const verify = createPlaidWebhookVerifier(() => Promise.resolve(wrongKey));
  let lookups = 0;
  const rejectLookups = createPlaidWebhookVerifier(() => {
    lookups += 1;
    return Promise.resolve(wrongKey);
  });
  const confirm = () => assert.fail('invalid signatures must not confirm a Link');

  for (
    const [token, verifier] of [
      [await signed(now), verify],
      [await signed(now - 600), rejectLookups],
      [await signed(now + 600), rejectLookups],
      ['not-a-jwt', rejectLookups],
    ] as const
  ) {
    const response = await handlePlaidLinkWebhook(completion, rawBody, token, verifier, confirm);
    assert.equal(response.status, 401);
    assert.deepEqual(await response.json(), { error: 'Invalid signature' });
  }
  assert.equal(lookups, 0);
});

Deno.test('unrecognized, Sandbox, failed and malformed Link events are ignored before verification or RPC', async () => {
  for (
    const event of [
      { ...completion, webhook_type: 'ITEM' },
      { ...completion, webhook_code: 'EVENTS' },
      { ...completion, status: 'exited' },
      { ...completion, environment: 'sandbox' },
      { ...completion, environment: undefined },
      { ...completion, link_session_id: '' },
      { ...completion, link_token: 'link-sandbox-fixture' },
      { ...completion, link_token: 'link-production-' },
      { ...completion, public_tokens: ['public-sandbox-fixture'] },
      { ...completion, public_tokens: ['public-production-a', 'public-production-b'] },
      { ...completion, public_tokens: [] },
      { ...completion, public_tokens: [null] },
      { ...completion, public_tokens: undefined },
    ]
  ) {
    const response = await handlePlaidLinkWebhook(
      event,
      encode(event),
      'unused',
      () => assert.fail('irrelevant events must not verify'),
      () => assert.fail('irrelevant events must not confirm'),
    );
    assert.equal(response.status, 200);
    assert.deepEqual(await response.json(), { ignored: true });
  }
});

Deno.test('verification precedes each confirmation, and a retry makes the same digests-only RPC', async () => {
  const calls: unknown[] = [];
  const verify = () => {
    calls.push('verify');
    return Promise.resolve(true);
  };
  let attempts = 0;
  const confirm = (args: unknown) => {
    calls.push(args);
    return Promise.resolve(
      ++attempts === 1 ? { data: null, error: { message: 'private database details' } } : { data: true, error: null },
    );
  };
  const failed = await handlePlaidLinkWebhook(completion, rawBody, 'accepted', verify, confirm);
  assert.equal(failed.status, 503);
  assert.deepEqual(await failed.json(), { error: 'Link confirmation temporarily unavailable' });
  const repeated = await handlePlaidLinkWebhook(completion, rawBody, 'accepted', verify, confirm);
  assert.equal(repeated.status, 200);
  assert.deepEqual(await repeated.json(), { received: true });
  assert.deepEqual(calls, ['verify', fingerprints, 'verify', fingerprints]);
});

Deno.test('unknown or conflicting confirmation is acknowledged and missing RPC results are retryable', async () => {
  const verify = () => Promise.resolve(true);
  const ignored = await handlePlaidLinkWebhook(
    completion,
    rawBody,
    'accepted',
    verify,
    () => Promise.resolve({ data: false, error: null }),
  );
  assert.equal(ignored.status, 200);
  assert.deepEqual(await ignored.json(), { received: true });
  for (
    const confirm of [
      () => Promise.resolve({ data: null, error: null }),
      () => Promise.reject(new Error('private database details')),
    ]
  ) {
    const unavailable = await handlePlaidLinkWebhook(completion, rawBody, 'accepted', verify, confirm);
    assert.equal(unavailable.status, 503);
    assert.deepEqual(await unavailable.json(), { error: 'Link confirmation temporarily unavailable' });
  }
});
