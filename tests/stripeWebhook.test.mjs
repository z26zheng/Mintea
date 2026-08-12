import assert from 'node:assert/strict';
import test from 'node:test';

import {
  parseStripeEvent,
  verifyStripeWebhookSignature,
} from '../supabase/functions/_shared/stripe.ts';

const userId = '41000000-0000-4000-8000-000000000001';

test('Stripe parser normalizes a subscription event and keeps Mintea metadata', () => {
  const event = parseStripeEvent({
    id: 'evt_subscription',
    type: 'customer.subscription.updated',
    created: 1893456005,
    data: {
      object: {
        id: 'sub_123',
        customer: 'cus_123',
        status: 'active',
        current_period_start: 1893456000,
        current_period_end: 1896134400,
        cancel_at_period_end: true,
        metadata: { mintea_user_id: userId },
        items: {
          data: [{ price: { id: 'price_monthly' } }],
        },
      },
    },
  });

  assert.deepEqual(event, {
    id: 'evt_subscription',
    type: 'customer.subscription.updated',
    app_user_id: userId,
    provider_customer_id: 'cus_123',
    provider_subscription_id: 'sub_123',
    product_id: 'price_monthly',
    stripe_status: 'active',
    period_start: '2030-01-01T00:00:00.000Z',
    period_end: '2030-02-01T00:00:00.000Z',
    cancel_at_period_end: true,
    event_at: '2030-01-01T00:00:05.000Z',
  });
});

test('Stripe parser uses an existing subscription identity for invoice events', () => {
  const event = parseStripeEvent({
    id: 'evt_invoice',
    type: 'invoice.payment_failed',
    created: 1893456005,
    data: {
      object: {
        id: 'in_123',
        customer: 'cus_123',
        subscription: 'sub_123',
        lines: {
          data: [{ period: { start: 1893456000, end: 1896134400 } }],
        },
      },
    },
  });

  assert.equal(event?.provider_subscription_id, 'sub_123');
  assert.equal(event?.stripe_status, 'past_due');
  assert.equal(event?.period_end, '2030-02-01T00:00:00.000Z');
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

test('Stripe signature verification binds the exact raw body and timestamp', async () => {
  const rawBody = '{"id":"evt_1"}';
  const secret = 'local-only-stripe-secret';
  const timestamp = Math.floor(Date.now() / 1000);
  const signature = await signatureFor(rawBody, timestamp, secret);

  assert.equal(
    await verifyStripeWebhookSignature(
      rawBody,
      `t=${timestamp},v1=${signature}`,
      secret,
      timestamp * 1000,
    ),
    true,
  );
  assert.equal(
    await verifyStripeWebhookSignature(
      `${rawBody} `,
      `t=${timestamp},v1=${signature}`,
      secret,
      timestamp * 1000,
    ),
    false,
  );
  assert.equal(
    await verifyStripeWebhookSignature(
      rawBody,
      `t=${timestamp - 301},v1=${signature}`,
      secret,
      timestamp * 1000,
    ),
    false,
  );
});
