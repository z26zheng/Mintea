import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseRevenueCatEvent,
  verifyRevenueCatWebhookSignature,
} from '../supabase/functions/_shared/revenuecat.ts';

const userId = '41000000-0000-4000-8000-000000000001';

test('RevenueCat parser normalizes store fields and preserves the provider subscription identity', () => {
  const event = parseRevenueCatEvent({
    id: 'event-1',
    type: 'renewal',
    app_user_id: userId,
    product_id: 'com.mintea.app.premium.monthly',
    entitlement_ids: ['premium'],
    store: 'PLAY_STORE',
    environment: 'SANDBOX',
    original_transaction_id: 'original-1',
    original_app_user_id: 'rc-user-1',
    purchased_at_ms: 1893456000000,
    expiration_at_ms: 1896134400000,
    event_timestamp_ms: 1893456005000,
    period_type: 'NORMAL',
  });

  assert.deepEqual(event, {
    id: 'event-1',
    type: 'RENEWAL',
    app_user_id: userId,
    product_id: 'com.mintea.app.premium.monthly',
    entitlement_ids: ['premium'],
    store: 'play_store',
    environment: 'sandbox',
    provider_customer_id: 'rc-user-1',
    provider_subscription_id: 'original-1',
    period_type: 'NORMAL',
    period_start: '2030-01-01T00:00:00.000Z',
    period_end: '2030-02-01T00:00:00.000Z',
    event_at: '2030-01-01T00:00:05.000Z',
    cancel_reason: null,
    expiration_reason: null,
    ownership_type: 'unknown',
  });
});

test('RevenueCat parser preserves Apple Family Sharing ownership', () => {
  const event = parseRevenueCatEvent({
    id: 'family-event',
    type: 'RENEWAL',
    app_user_id: userId,
    product_id: 'com.mintea.app.premium.monthly',
    entitlement_ids: ['premium'],
    store: 'APP_STORE',
    environment: 'PRODUCTION',
    is_family_share: true,
  });

  assert.equal(event?.ownership_type, 'family_shared');
});

test('RevenueCat parser rejects an event that cannot be mapped to a Mintea user', () => {
  assert.equal(
    parseRevenueCatEvent({
      id: 'event-2',
      type: 'INITIAL_PURCHASE',
      app_user_id: 'not-a-uuid',
      product_id: 'com.mintea.app.premium.monthly',
      store: 'APP_STORE',
      environment: 'PRODUCTION',
    }),
    null,
  );
});

async function signatureFor(rawBody, timestamp, secret) {
  const key = await crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(secret),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign'],
  );
  const digest = await crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(`${timestamp}.${rawBody}`),
  );
  return [...new Uint8Array(digest)]
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('');
}

test('RevenueCat HMAC verification binds the signature to the exact body and timestamp', async () => {
  const rawBody = '{"event":{"id":"event-3"}}';
  const secret = 'local-only-test-secret';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signatureFor(rawBody, timestamp, secret);

  assert.equal(
    await verifyRevenueCatWebhookSignature(
      rawBody,
      `t=${timestamp},v1=${signature}`,
      secret,
      timestamp * 1000,
    ),
    true,
  );
  assert.equal(
    await verifyRevenueCatWebhookSignature(
      `${rawBody} `,
      `t=${timestamp},v1=${signature}`,
      secret,
      timestamp * 1000,
    ),
    false,
  );
  assert.equal(
    await verifyRevenueCatWebhookSignature(
      rawBody,
      `t=${timestamp - 301},v1=${signature}`,
      secret,
      timestamp * 1000,
    ),
    false,
  );
});
