import Stripe from 'npm:stripe@23.4.0';

import {
  type Cadence,
  checkoutBinding,
  ignored,
  invoiceSubscription,
  metadataFor,
  type Offer,
  priceMatches,
  stripeId,
  type StripeOutcome,
  subscriptionIdentity,
  subscriptionOutcome,
  uuid,
} from './stripeEvidence.ts';

export type { StripeOutcome } from './stripeEvidence.ts';

type CheckoutInput = { subject: string; checkoutId: string; expiresAt: string; cadence: Cadence };
type SubscriptionInput = { subject: string; subscriptionId: string };
type InspectInput = { subject: string; checkoutId: string; sessionId: string };
type RecoveredCheckout = { sessionId: string; outcome: StripeOutcome };

export interface StripeAdapter {
  verifyPrices(): Promise<boolean>;
  checkout(input: CheckoutInput): Promise<{ id: string; url: string }>;
  manage(input: SubscriptionInput): Promise<string>;
  webhook(raw: string, signature: string): Promise<StripeOutcome>;
  reconcile(input: SubscriptionInput): Promise<StripeOutcome>;
  inspect(input: InspectInput): Promise<StripeOutcome>;
  resume(input: InspectInput & { cadence: Cadence }): Promise<string>;
  recover(input: CheckoutInput): Promise<RecoveredCheckout | null>;
}

const returnUrl = 'https://mintea-ai.app/settings?section=profile&task=household-plan';
const webhookToleranceSeconds = 300;
const checkoutLifetimeSeconds = 60 * 60;
const recoveryPageLimit = 5;

function hostedUrl(value: string | null, origin: string, path: string, exact = false) {
  let url: URL;
  try {
    url = new URL(value ?? '');
  } catch {
    throw new Error('Stripe did not return a hosted billing URL.');
  }
  if (
    url.origin !== origin || url.username || url.password ||
    (exact ? url.pathname !== path : !url.pathname.startsWith(path))
  ) {
    throw new Error('Stripe did not return a hosted billing URL.');
  }
  return url.href;
}

function activePortal(config: Stripe.BillingPortal.Configuration, expected: string, forSale = false) {
  const cancellation = config.features?.subscription_cancel;
  return config.id === expected && config.livemode === true && config.active === true &&
    config.login_page?.enabled === false && cancellation?.enabled === true &&
    cancellation.mode === 'at_period_end' && cancellation.proration_behavior === 'none' &&
    (!forSale || (config.features.subscription_update?.enabled === false && config.features.invoice_history?.enabled === true &&
      config.features.payment_method_update?.enabled === true));
}

export function stripeAdapter(get: (name: string) => string | undefined, deps: {
  client?: Stripe;
  now?: () => Date;
} = {}): StripeAdapter | null {
  const secret = get('MINTEA_STRIPE_SECRET_KEY');
  const signingSecret = get('MINTEA_STRIPE_WEBHOOK_SECRET');
  const monthlyId = stripeId(get('MINTEA_STRIPE_MONTHLY_PRICE'), 'price_');
  const annualId = stripeId(get('MINTEA_STRIPE_ANNUAL_PRICE'), 'price_');
  const portalId = stripeId(get('MINTEA_STRIPE_PORTAL_CONFIGURATION'), 'bpc_');
  if (
    !secret || !/^(?:sk|rk)_live_[A-Za-z0-9_]+$/.test(secret) || !signingSecret ||
    !/^whsec_[A-Za-z0-9_]+$/.test(signingSecret) || !monthlyId || !annualId || monthlyId === annualId || !portalId
  ) return null;
  const offers: Record<Cadence, Offer> = {
    monthly: { id: monthlyId, cadence: 'monthly', cents: 499, interval: 'month' },
    annual: { id: annualId, cadence: 'annual', cents: 4999, interval: 'year' },
  };
  const client = deps.client ?? new Stripe(secret, {
    httpClient: Stripe.createFetchHttpClient(),
    timeout: 10_000,
    maxNetworkRetries: 0,
  });
  const now = deps.now ?? (() => new Date());
  const provider = Stripe.createSubtleCryptoProvider();

  async function cardOnlyPortal(config: Stripe.BillingPortal.Configuration) {
    // Omission falls back to the account's default, whose payment methods can
    // change independently of this reviewed portal.
    const id = stripeId(config.features.payment_method_update?.payment_method_configuration, 'pmc_');
    if (!id) return false;
    try {
      const methods = await client.paymentMethodConfigurations.retrieve(id);
      return methods.id === id && methods.object === 'payment_method_configuration' &&
        methods.livemode === true && methods.active === true && methods.application === null && methods.parent === null &&
        methods.card?.available === true && methods.card.display_preference?.value === 'on' &&
        Object.entries(methods).every(([name, settings]) =>
          name === 'card' || !settings || typeof settings !== 'object' ||
          (!('available' in settings) && !('display_preference' in settings)) ||
          (settings.available === false && settings.display_preference?.value === 'off'));
    } catch {
      return false;
    }
  }

  async function verifyPrices() {
    try {
      const [month, year, portal] = await Promise.all([
        client.prices.retrieve(offers.monthly.id),
        client.prices.retrieve(offers.annual.id),
        client.billingPortal.configurations.retrieve(portalId!),
      ]);
      return priceMatches(month, offers.monthly, true) && priceMatches(year, offers.annual, true) &&
        activePortal(portal, portalId!, true) && await cardOnlyPortal(portal);
    } catch {
      return false;
    }
  }

  async function checkoutSession(subscriptionId: string) {
    const sessions = await client.checkout.sessions.list({ subscription: subscriptionId, limit: 2 });
    const session = sessions.data[0];
    return !sessions.has_more && sessions.data.length === 1 && session.status === 'complete' &&
        stripeId(session.subscription, 'sub_') === subscriptionId
      ? session
      : null;
  }

  async function checkoutOutcome(
    session: Stripe.Checkout.Session,
    verifiedAt: Date,
    expected?: Pick<InspectInput, 'subject' | 'checkoutId'>,
  ) {
    const binding = checkoutBinding(session);
    if (
      !binding || (expected && (binding.subject !== expected.subject || binding.checkoutId !== expected.checkoutId))
    ) return ignored;
    if (session.status === 'expired' && session.subscription === null) {
      return {
        kind: 'expired',
        subject: binding.subject,
        checkoutId: binding.checkoutId,
        sessionId: session.id,
      } as const;
    }
    const subscriptionId = stripeId(session.subscription, 'sub_');
    if (session.status !== 'complete' || !subscriptionId) return ignored;
    const subscription = await client.subscriptions.retrieve(subscriptionId);
    return subscription.id === subscriptionId
      ? subscriptionOutcome(client, subscription, session, offers, verifiedAt)
      : ignored;
  }

  async function inspectSession(
    sessionId: string,
    verifiedAt: Date,
    expected?: Pick<InspectInput, 'subject' | 'checkoutId'>,
  ) {
    const session = await client.checkout.sessions.retrieve(sessionId);
    return session.id === sessionId ? checkoutOutcome(session, verifiedAt, expected) : ignored;
  }

  async function reconcileSubscription(subscriptionId: string, verifiedAt: Date, subject?: string) {
    const subscription = await client.subscriptions.retrieve(subscriptionId);
    if (subscription.id !== subscriptionId) return ignored;
    const checkout = subscriptionIdentity(subscription);
    if (!checkout || (subject && checkout.binding.subject !== subject)) return ignored;
    const session = await checkoutSession(subscriptionId);
    return session ? subscriptionOutcome(client, subscription, session, offers, verifiedAt) : ignored;
  }

  async function invoiceOutcome(invoiceId: string, verifiedAt: Date) {
    const invoice = await client.invoices.retrieve(invoiceId);
    const lineage = invoice.id === invoiceId ? invoiceSubscription(invoice) : null;
    return lineage ? reconcileSubscription(lineage, verifiedAt) : ignored;
  }

  async function paymentOutcome(intentId: string | null, verifiedAt: Date) {
    if (!intentId) return ignored;
    const payments = await client.invoicePayments.list({
      status: 'paid',
      limit: 2,
      payment: { type: 'payment_intent', payment_intent: intentId },
    });
    const payment = payments.data[0];
    const invoiceId = !payments.has_more && payments.data.length === 1 && payment.livemode === true &&
        payment.status === 'paid' && payment.payment.type === 'payment_intent' &&
        stripeId(payment.payment.payment_intent, 'pi_') === intentId
      ? stripeId(payment.invoice, 'in_')
      : null;
    return invoiceId ? invoiceOutcome(invoiceId, verifiedAt) : ignored;
  }

  async function verifiedWebhook(raw: string, signature: string, received: Date) {
    const stamp = signature.split(',').filter((piece) => piece.startsWith('t='));
    const timestamp = stamp.length === 1 && /^t=\d+$/.test(stamp[0]) ? Number(stamp[0].slice(2)) : NaN;
    if (!Number.isSafeInteger(timestamp) || Math.abs(received.valueOf() / 1000 - timestamp) > webhookToleranceSeconds) {
      throw new Error('Stripe webhook signature is invalid.');
    }
    try {
      return await client.webhooks.constructEventAsync(
        raw,
        signature,
        signingSecret!,
        webhookToleranceSeconds,
        provider,
        received.valueOf(),
      );
    } catch {
      throw new Error('Stripe webhook signature is invalid.');
    }
  }

  return {
    verifyPrices,
    async checkout({ subject, checkoutId, expiresAt, cadence }) {
      const expires = Math.floor(Date.parse(expiresAt) / 1000);
      const remaining = expires - Math.floor(now().valueOf() / 1000);
      if (
        !uuid.test(subject) || !uuid.test(checkoutId) || (cadence !== 'monthly' && cadence !== 'annual') ||
        !Number.isSafeInteger(expires) || remaining < 30 * 60 || remaining > 24 * 60 * 60
      ) {
        throw new Error('The Mintea checkout could not be verified.');
      }
      if (!await verifyPrices()) throw new Error('Stripe checkout is not available.');
      const metadata = metadataFor({ subject, checkoutId, cadence });
      const session = await client.checkout.sessions.create({
        mode: 'subscription',
        ui_mode: 'hosted_page',
        line_items: [{ price: offers[cadence].id, quantity: 1, adjustable_quantity: { enabled: false } }],
        allowed_payment_method_types: ['card'],
        allow_promotion_codes: false,
        adaptive_pricing: { enabled: false },
        automatic_tax: { enabled: true },
        billing_address_collection: 'required',
        shipping_address_collection: { allowed_countries: ['US'] },
        client_reference_id: checkoutId,
        metadata,
        subscription_data: { metadata },
        success_url: returnUrl,
        cancel_url: returnUrl,
        expires_at: expires,
      }, { idempotencyKey: `mintea-connect:${checkoutId}` });
      const binding = checkoutBinding(session);
      if (
        !binding || binding.subject !== subject || binding.checkoutId !== checkoutId || binding.cadence !== cadence ||
        session.status !== 'open' || session.expires_at !== expires
      ) throw new Error('Stripe did not confirm the Mintea checkout.');
      return {
        id: session.id,
        url: hostedUrl(session.url, 'https://checkout.stripe.com', `/c/pay/${session.id}`, true),
      };
    },
    async manage({ subject, subscriptionId }) {
      if (!uuid.test(subject) || !stripeId(subscriptionId, 'sub_')) {
        throw new Error('The Mintea subscription could not be verified.');
      }
      const subscription = await client.subscriptions.retrieve(subscriptionId);
      const checkout = subscription.id === subscriptionId ? subscriptionIdentity(subscription) : null;
      if (!checkout || checkout.binding.subject !== subject) {
        throw new Error('The Mintea subscription could not be verified.');
      }
      const { customer } = checkout;
      const [original, config] = await Promise.all([
        checkoutSession(subscriptionId),
        client.billingPortal.configurations.retrieve(portalId),
      ]);
      const binding = original && checkoutBinding(original);
      if (
        !binding || binding.subject !== subject || binding.checkoutId !== checkout.binding.checkoutId ||
        binding.cadence !== checkout.binding.cadence || stripeId(original.customer, 'cus_') !== customer ||
        original.recovered_from !== null || subscription.start_date < original.created ||
        subscription.start_date >= original.expires_at ||
        !activePortal(config, portalId)
      ) throw new Error('Stripe billing management is unavailable.');
      // Keep the payer's exact cancellation available during configuration
      // drift without opening a portal that offers an unapproved plan or payment.
      const cancellationOnly = config.features.subscription_update?.enabled !== false ||
        (config.features.payment_method_update?.enabled !== false && !await cardOnlyPortal(config));
      const flow = cancellationOnly ? {
        type: 'subscription_cancel',
        subscription_cancel: { subscription: subscriptionId },
        after_completion: { type: 'redirect', redirect: { return_url: returnUrl } },
      } as const : undefined;
      const portal = await client.billingPortal.sessions.create({
        customer,
        configuration: portalId,
        return_url: returnUrl,
        ...(flow ? { flow_data: flow } : {}),
      });
      if (
        portal.livemode !== true || portal.customer !== customer ||
        stripeId(portal.configuration, 'bpc_') !== portalId ||
        portal.return_url !== returnUrl ||
        (cancellationOnly && (portal.flow?.type !== 'subscription_cancel' ||
          portal.flow.subscription_cancel?.subscription !== subscriptionId ||
          portal.flow.after_completion?.type !== 'redirect' ||
          portal.flow.after_completion.redirect?.return_url !== returnUrl))
      ) throw new Error('Stripe did not confirm the billing portal.');
      return hostedUrl(portal.url, 'https://billing.stripe.com', '/p/session/');
    },
    async resume({ subject, checkoutId, sessionId, cadence }) {
      if (!uuid.test(subject) || !uuid.test(checkoutId) || !stripeId(sessionId, 'cs_live_') || !await verifyPrices()) {
        throw new Error('Could not confirm the original checkout.');
      }
      const checkout = await client.checkout.sessions.retrieve(sessionId, { expand: ['line_items'] });
      const binding = checkoutBinding(checkout);
      const items = checkout.line_items;
      const item = items?.data[0];
      if (
        checkout.id !== sessionId || binding?.subject !== subject || binding.checkoutId !== checkoutId ||
        binding.cadence !== cadence || checkout.status !== 'open' || checkout.subscription !== null ||
        checkout.expires_at * 1000 <= now().valueOf() || !item || !item.price || items?.has_more ||
        items?.data.length !== 1 || item.quantity !== 1 || !priceMatches(item.price, offers[cadence], true)
      ) {
        throw new Error('The original checkout is no longer open.');
      }
      return hostedUrl(checkout.url, 'https://checkout.stripe.com', '/c/pay/' + sessionId, true);
    },
    async recover({ subject, checkoutId, expiresAt, cadence }) {
      const expires = Math.floor(Date.parse(expiresAt) / 1000);
      if (
        !uuid.test(subject) || !uuid.test(checkoutId) || !Number.isSafeInteger(expires) ||
        expires <= checkoutLifetimeSeconds || (cadence !== 'monthly' && cadence !== 'annual')
      ) return null;
      const verifiedAt = now();
      const created = { gte: expires - checkoutLifetimeSeconds, lt: expires };
      function matches(session: Stripe.Checkout.Session) {
        const binding = checkoutBinding(session);
        return binding?.subject === subject && binding?.checkoutId === checkoutId && binding?.cadence === cadence &&
          session.expires_at === expires && Number.isSafeInteger(session.created) &&
          session.created >= created.gte && session.created < created.lt &&
          session.recovered_from === null;
      }
      // Stripe does not read by idempotency key. Search only the original DB
      // issuance window, and never infer non-creation from an absent record.
      // Prove uniqueness across the whole window, even if the first page
      // already contains a match. Bound both provider work and cursor loops.
      const seen = new Set<string>();
      let after: string | undefined;
      let candidate: string | undefined;
      for (let page = 0; page < recoveryPageLimit; page++) {
        const listed = await client.checkout.sessions.list({
          created, limit: 100, ...(after ? { starting_after: after } : {}),
        }, { timeout: 2_000 });
        if (!Array.isArray(listed.data) || !listed.data.length || listed.data.length > 100) return null;
        for (const row of listed.data) {
          if (typeof row?.id !== 'string' || !stripeId(row.id, 'cs_live_') || seen.has(row.id)) return null;
          seen.add(row.id);
          after = row.id;
          if (!matches(row)) continue;
          if (candidate) return null;
          candidate = row.id;
        }
        if (listed.has_more === true) continue;
        if (listed.has_more !== false || !candidate) return null;
        const session = await client.checkout.sessions.retrieve(candidate);
        if (session.id !== candidate || !matches(session)) return null;
        return { sessionId: session.id, outcome: await checkoutOutcome(session, verifiedAt) };
      }
      return null;
    },
    inspect({ subject, checkoutId, sessionId }) {
      if (!uuid.test(subject) || !uuid.test(checkoutId) || !stripeId(sessionId, 'cs_live_')) {
        return Promise.resolve(ignored);
      }
      return inspectSession(sessionId, now(), { subject, checkoutId });
    },
    reconcile({ subject, subscriptionId }) {
      if (!uuid.test(subject) || !stripeId(subscriptionId, 'sub_')) return Promise.resolve(ignored);
      return reconcileSubscription(subscriptionId, now(), subject);
    },
    async webhook(raw, signature) {
      const verifiedAt = now();
      const event = await verifiedWebhook(raw, signature, verifiedAt);
      if (
        event.object !== 'event' || event.livemode !== true || event.account || event.context ||
        !stripeId(event.id, 'evt_')
      ) return ignored;
      const source: unknown = event.data?.object;
      switch (event.type as string) {
        case 'checkout.session.completed':
        case 'checkout.session.expired':
        case 'checkout.session.async_payment_succeeded':
        case 'checkout.session.async_payment_failed': {
          const id = stripeId(source, 'cs_live_');
          return id ? inspectSession(id, verifiedAt) : ignored;
        }
        case 'customer.subscription.created':
        case 'customer.subscription.updated':
        case 'customer.subscription.deleted':
        case 'customer.subscription.paused':
        case 'customer.subscription.resumed': {
          const id = stripeId(source, 'sub_');
          return id ? reconcileSubscription(id, verifiedAt) : ignored;
        }
        case 'invoice.paid':
        case 'invoice.payment_failed':
        case 'invoice.payment_action_required':
        case 'invoice.voided':
        case 'invoice.marked_uncollectible': {
          const id = stripeId(source, 'in_');
          return id ? invoiceOutcome(id, verifiedAt) : ignored;
        }
        case 'charge.refunded': {
          const id = stripeId(source, 'ch_');
          if (!id) return ignored;
          const charge = await client.charges.retrieve(id);
          return charge.id === id && charge.livemode === true
            ? paymentOutcome(stripeId(charge.payment_intent, 'pi_'), verifiedAt)
            : ignored;
        }
        case 'refund.created':
        case 'refund.updated':
        case 'refund.failed':
        case 'charge.refund.updated': {
          const id = stripeId(source, 're_');
          if (!id) return ignored;
          const refund = await client.refunds.retrieve(id);
          const chargeId = refund.id === id && refund.object === 'refund' ? stripeId(refund.charge, 'ch_') : null;
          if (!chargeId) return ignored;
          const charge = await client.charges.retrieve(chargeId);
          const intentId = stripeId(charge.payment_intent, 'pi_');
          return charge.id === chargeId && charge.livemode === true && intentId &&
              (refund.payment_intent == null || stripeId(refund.payment_intent, 'pi_') === intentId)
            ? paymentOutcome(intentId, verifiedAt)
            : ignored;
        }
        case 'charge.dispute.created':
        case 'charge.dispute.closed': {
          const id = stripeId(source, 'dp_');
          if (!id) return ignored;
          const dispute = await client.disputes.retrieve(id);
          return dispute.id === id && dispute.livemode === true
            ? paymentOutcome(stripeId(dispute.payment_intent, 'pi_'), verifiedAt)
            : ignored;
        }
        default:
          return ignored;
      }
    },
  };
}
