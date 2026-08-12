import type { MinteaClient } from './client';
import { invokeFunction } from './client';

export type StripeCheckoutPlan = 'monthly' | 'annual';

export type StripeCheckoutResult = {
  sessionId: string;
  url: string;
  reused: boolean;
};

/** Starts an idempotent server-owned Stripe Checkout Session. */
export function createStripeCheckoutSession(
  client: MinteaClient,
  plan: StripeCheckoutPlan,
  idempotencyKey: string,
): Promise<StripeCheckoutResult> {
  return invokeFunction<StripeCheckoutResult>(client, 'stripe-checkout', {
    plan,
    idempotencyKey,
  });
}

/** Opens Stripe's hosted portal for plan changes, invoices, and cancellation. */
export function createStripeCustomerPortalSession(
  client: MinteaClient,
): Promise<{ url: string }> {
  return invokeFunction<{ url: string }>(client, 'stripe-customer-portal');
}
