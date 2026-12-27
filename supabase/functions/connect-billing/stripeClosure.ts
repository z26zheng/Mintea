import Stripe from 'npm:stripe@23.4.0';

import { type Binding, checkoutBinding, stripeId, subscriptionIdentity, uuid } from './stripeEvidence.ts';

/** An exact provider reference from a confirmed withdrawal, never a client-supplied selector. */
export type StripeClosureInput = Binding & {
  sessionId?: string | null;
  subscriptionId?: string | null;
  customerId?: string | null;
};

export type StripeClosureResult = { kind: 'confirmed'; target: 'checkout' | 'subscription' } | { kind: 'review' };

export interface StripeClosureAdapter {
  close(input: StripeClosureInput): Promise<StripeClosureResult>;
}

type CheckoutProof = {
  id: string;
  status: 'open' | 'complete' | 'expired';
  subscription: string | null;
  customer: string | null;
  created: number;
  expires: number;
};
type SubscriptionProof = {
  id: string;
  customer: string;
  purchased: number;
  status: Stripe.Subscription.Status;
};

const review = { kind: 'review' } as const;
const checkoutClosed = { kind: 'confirmed', target: 'checkout' } as const;
const subscriptionClosed = { kind: 'confirmed', target: 'subscription' } as const;

function matches(actual: Binding | null, expected: Binding) {
  return actual?.subject === expected.subject && actual.checkoutId === expected.checkoutId &&
    actual.cadence === expected.cadence;
}

function checkedCheckout(
  session: Stripe.Checkout.Session,
  id: string,
  input: StripeClosureInput,
): CheckoutProof | null {
  if (
    session.id !== id || !matches(checkoutBinding(session), input) || session.recovered_from !== null ||
    !Number.isSafeInteger(session.created) || !Number.isSafeInteger(session.expires_at) ||
    session.created <= 0 || session.expires_at <= session.created
  ) return null;
  const status: unknown = session.status;
  const customer = stripeId(session.customer, 'cus_');
  const subscription = stripeId(session.subscription, 'sub_');
  if (
    (session.customer !== null && !customer) || (input.customerId != null && customer !== input.customerId) ||
    (input.subscriptionId != null && subscription !== input.subscriptionId)
  ) return null;
  if (status === 'complete') {
    if (!subscription || !customer) return null;
  } else if (status === 'open' || status === 'expired') {
    if (session.subscription !== null) return null;
  } else return null;
  return { id, status, customer, subscription, created: session.created, expires: session.expires_at };
}

function checkedSubscription(
  value: Stripe.Subscription,
  id: string,
  input: StripeClosureInput,
): SubscriptionProof | null {
  const verified = subscriptionIdentity(value);
  if (
    value.id !== id || !verified || !matches(verified.binding, input) ||
    (input.customerId != null && verified.customer !== input.customerId)
  ) return null;
  // Withdrawal remains available even if the subscription's current Price changes.
  return { id, customer: verified.customer, purchased: value.start_date, status: value.status };
}

function boundPurchase(checkout: CheckoutProof, subscription: SubscriptionProof) {
  return checkout.status === 'complete' && checkout.subscription === subscription.id &&
    checkout.customer === subscription.customer && subscription.purchased >= checkout.created &&
    subscription.purchased < checkout.expires;
}

const closed = (status: Stripe.Subscription.Status) => status === 'canceled' || status === 'incomplete_expired';
const cancellable = new Set<Stripe.Subscription.Status>([
  'active',
  'trialing',
  'past_due',
  'unpaid',
  'paused',
  'incomplete',
]);

export function stripeClosureAdapter(
  get: (name: string) => string | undefined,
  deps: { client?: Stripe } = {},
): StripeClosureAdapter | null {
  const secret = get('MINTEA_STRIPE_SECRET_KEY');
  if (!secret || !/^(?:sk|rk)_live_[A-Za-z0-9_]+$/.test(secret)) return null;
  const client = deps.client ?? new Stripe(secret, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 10_000,
    maxNetworkRetries: 0,
  });

  async function readCheckout(id: string, input: StripeClosureInput) {
    return checkedCheckout(await client.checkout.sessions.retrieve(id), id, input);
  }

  async function readSubscription(id: string, input: StripeClosureInput) {
    return checkedSubscription(await client.subscriptions.retrieve(id), id, input);
  }

  async function originalCheckout(id: string, input: StripeClosureInput) {
    if (input.sessionId) return readCheckout(input.sessionId, input);
    const listed = await client.checkout.sessions.list({ subscription: id, limit: 2 });
    if (listed.has_more !== false || listed.data.length !== 1) return null;
    const sessionId = stripeId(listed.data[0], 'cs_live_');
    return sessionId ? readCheckout(sessionId, input) : null;
  }

  async function closeSubscription(id: string, input: StripeClosureInput, knownCheckout?: CheckoutProof) {
    const original = await readSubscription(id, input);
    if (!original) return review;
    const checkout = knownCheckout ?? await originalCheckout(id, input);
    if (!checkout || !boundPurchase(checkout, original)) return review;
    const { id: sessionId, created, expires } = checkout;
    const { customer, purchased } = original;

    async function verifiedAgain() {
      const [currentCheckout, current] = await Promise.all([
        readCheckout(sessionId, input),
        readSubscription(id, input),
      ]);
      if (
        !current || !currentCheckout || !boundPurchase(currentCheckout, current) ||
        current.customer !== customer || current.purchased !== purchased ||
        currentCheckout.created !== created || currentCheckout.expires !== expires
      ) return null;
      return current;
    }

    const current = await verifiedAgain();
    if (!current) return review;
    if (closed(current.status)) return subscriptionClosed;
    if (closed(original.status) || !cancellable.has(current.status)) return review;
    try {
      await client.subscriptions.cancel(id, { invoice_now: false, prorate: false });
    } catch {
      // Stripe may have saved the cancellation before the response was lost.
    }
    const after = await verifiedAgain();
    return after && closed(after.status) ? subscriptionClosed : review;
  }

  async function closeCheckout(sessionId: string, input: StripeClosureInput): Promise<StripeClosureResult> {
    const original = await readCheckout(sessionId, input);
    if (!original) return review;
    if (original.subscription) return closeSubscription(original.subscription, input, original);
    const { status, created, customer } = original;

    async function verifiedAgain() {
      const current = await readCheckout(sessionId, input);
      if (!current || current.created !== created) return null;
      if (
        current.customer !== customer &&
        !(status === 'open' && customer === null && current.status === 'complete')
      ) return null;
      return current;
    }

    const current = await verifiedAgain();
    if (!current) return review;
    if (current.status === 'expired') return checkoutClosed;
    if (status !== 'open') return review;
    if (current.subscription) return closeSubscription(current.subscription, input, current);
    try {
      await client.checkout.sessions.expire(sessionId, {}, { idempotencyKey: `mintea-withdrawal:${input.checkoutId}` });
    } catch {
      // A payment can finish during expiry; any resulting subscription must
      // still match the exact authorized checkout and its provider customer.
    }
    const after = await verifiedAgain();
    if (!after) return review;
    if (after.status === 'expired') return checkoutClosed;
    return after.subscription ? closeSubscription(after.subscription, input, after) : review;
  }

  return {
    async close(input) {
      if (
        !uuid.test(input.subject) || !uuid.test(input.checkoutId) ||
        (input.cadence !== 'monthly' && input.cadence !== 'annual') ||
        (input.sessionId != null && !stripeId(input.sessionId, 'cs_live_')) ||
        (input.subscriptionId != null && !stripeId(input.subscriptionId, 'sub_')) ||
        (input.customerId != null && !stripeId(input.customerId, 'cus_'))
      ) return review;
      try {
        if (input.subscriptionId) return await closeSubscription(input.subscriptionId, input);
        if (input.sessionId) return await closeCheckout(input.sessionId, input);
      } catch {
        // "Missing", unavailable and inconsistent provider records require review.
      }
      return review;
    },
  };
}
