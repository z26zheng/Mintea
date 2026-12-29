// This worker is copied beside an immutable checkout of the billing handlers.
// Deno only permits loopback networking. The Stripe SDK is injected below.
import Stripe from 'npm:stripe@23.4.0';
import { handler, HttpError, json } from '../supabase/functions/_shared/http.ts';
import { requireCaller, requireCallerSession, serviceClient } from '../supabase/functions/_shared/supabase.ts';
import { billingAction } from '../supabase/functions/connect-billing/actions.ts';
import { billingDatabase, settleStripe, unavailable } from '../supabase/functions/connect-billing/repository.ts';
import { storeVerifier } from '../supabase/functions/connect-billing/revenuecat.ts';
import { stripeAdapter } from '../supabase/functions/connect-billing/stripe.ts';

const signingSecret = 'whsec_local_fixture';
const portalConfig = 'bpc_local_fixture';
const paymentConfig = 'pmc_local_fixture';
const env = {
  MINTEA_CONNECT_COST_MODEL: 'a'.repeat(64),
  MINTEA_CONNECT_STRIPE_SALES: 'true',
  MINTEA_PLAID_PAID_CONNECT_ENABLED: 'true',
  MINTEA_STRIPE_SECRET_KEY: 'sk_live_local_fixture',
  MINTEA_STRIPE_WEBHOOK_SECRET: signingSecret,
  MINTEA_STRIPE_MONTHLY_PRICE: 'price_local_month',
  MINTEA_STRIPE_ANNUAL_PRICE: 'price_local_year',
  MINTEA_STRIPE_PORTAL_CONFIGURATION: portalConfig,
};
const get = name => env[name];
const price = (id, amount, interval) => ({
  id, type: 'recurring', livemode: true, active: true, billing_scheme: 'per_unit', currency: 'usd',
  tax_behavior: 'exclusive',
  unit_amount: amount, recurring: { interval, interval_count: 1, usage_type: 'licensed', trial_period_days: null },
});
const prices = new Map([
  [env.MINTEA_STRIPE_MONTHLY_PRICE, price(env.MINTEA_STRIPE_MONTHLY_PRICE, 499, 'month')],
  [env.MINTEA_STRIPE_ANNUAL_PRICE, price(env.MINTEA_STRIPE_ANNUAL_PRICE, 4999, 'year')],
]);
const checkoutAttempts = [];
const portalRequests = [];
const sessions = new Map();
const terms = new Map();
const idempotency = new Map();
let loseNextCreate = false;
let busyWindow = false;
let allowPortalBankDebit = false;
let eventSequence = 0;
const tax = { enabled: true, status: 'complete' };
const taxCents = 42;
const us = { address: { country: 'US' } };
const foreignBilling = { address: { country: 'CA' } };
const fake = {
  webhooks: Stripe.webhooks,
  prices: { retrieve: id => prices.get(id) },
  paymentMethodConfigurations: { retrieve: id => ({
    id, object: 'payment_method_configuration', livemode: true, active: true, application: null, parent: null,
    card: { available: true, display_preference: { value: 'on' } },
    us_bank_account: { available: allowPortalBankDebit, display_preference: { value: allowPortalBankDebit ? 'on' : 'off' } },
  }) },
  billingPortal: {
    configurations: { retrieve: id => ({
      id, livemode: true, active: true, login_page: { enabled: false },
      features: { subscription_update: { enabled: false }, invoice_history: { enabled: true },
        payment_method_update: { enabled: true, payment_method_configuration: paymentConfig },
        subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' } },
    }) },
    sessions: { create: input => {
      portalRequests.push(input);
      return { customer: input.customer, configuration: input.configuration, livemode: true, flow: input.flow_data,
        return_url: input.return_url, url: 'https://billing.stripe.com/p/session/local_fixture' };
    } },
  },
  checkout: { sessions: {
    create(input, options) {
      const key = options.idempotencyKey;
      checkoutAttempts.push({ key, cancelUrl: input.cancel_url, successUrl: input.success_url });
      if (idempotency.has(key)) return sessions.get(idempotency.get(key));
      const id = 'cs_live_local_' + (sessions.size + 1);
      const sku = prices.get(input.line_items[0].price);
      const session = {
        id, metadata: input.metadata, livemode: true, mode: 'subscription', status: 'open', subscription: null,
        client_reference_id: input.client_reference_id, expires_at: input.expires_at, created: Math.floor(Date.now() / 1000),
        url: `https://checkout.stripe.com/c/pay/${id}#local_fixture`, recovered_from: null,
        amount_subtotal: sku.unit_amount, amount_total: sku.unit_amount + taxCents, currency: 'usd',
        total_details: { amount_discount: 0, amount_tax: taxCents, amount_shipping: 0 },
        automatic_tax: tax, customer_details: foreignBilling, collected_information: { shipping_details: us },
        line_items: { data: [{ price: sku, quantity: 1 }], has_more: false },
      };
      sessions.set(id, session);
      idempotency.set(key, id);
      if (loseNextCreate) {
        loseNextCreate = false;
        throw new Error('Fictional transport lost the provider response after saving Checkout.');
      }
      return session;
    },
    list: ({ subscription, created, starting_after, limit }) => {
      const rows = [...sessions.values()].filter(item => subscription
        ? item.subscription === subscription
        : created && item.created >= created.gte && item.created < created.lt);
      if (busyWindow && created) {
        rows.unshift(...Array.from({ length: 100 }, (_, i) => ({
          id: 'cs_live_unrelated_' + i, mode: 'payment', livemode: true, created: created.gte,
        })));
      }
      const start = starting_after ? rows.findIndex(item => item.id === starting_after) + 1 : 0;
      if (starting_after && !start) throw new Error('Unexpected test cursor');
      return { data: rows.slice(start, start + limit), has_more: rows.length > start + limit };
    },
    retrieve: id => sessions.get(id),
  } },
  subscriptions: { retrieve: id => terms.get(id).subscription },
  invoices: {
    retrieve: id => [...terms.values()].find(term => term.invoice.id === id).invoice,
    list: ({ subscription }) => ({ data: [terms.get(subscription).invoice], has_more: false }),
  },
  invoicePayments: { list: ({ invoice, payment }) => ({
    data: [...terms.values()].filter(term => invoice ? term.invoice.id === invoice : term.intent.id === payment?.payment_intent)
      .map(term => term.payment), has_more: false,
  }) },
  paymentIntents: { retrieve: id => [...terms.values()].find(term => term.intent.id === id).intent },
  refunds: {
    list: ({ charge }) => ({
      data: [...terms.values()].find(term => term.charge.id === charge)?.refunds ?? [], has_more: false,
    }),
    retrieve: id => [...terms.values()].flatMap(term => term.refunds).find(refund => refund.id === id),
  },
  disputes: { list: () => ({ data: [], has_more: false }) },
  charges: { retrieve: id => [...terms.values()].find(term => term.charge.id === id).charge },
};

function completeCheckout(session) {
  if (session.status !== 'open') throw new Error('The fictional checkout is not open');
  const suffix = session.id.slice('cs_live_'.length);
  const customer = 'cus_' + suffix;
  const subscriptionId = 'sub_' + suffix;
  const invoiceId = 'in_' + suffix;
  const intentId = 'pi_' + suffix;
  const chargeId = 'ch_' + suffix;
  const itemId = 'si_' + suffix;
  const sku = session.line_items.data[0].price;
  const cents = sku.unit_amount;
  const total = cents + taxCents;
  const start = Math.floor(Date.now() / 1000);
  const end = start + (sku.recurring.interval === 'month' ? 30 : 365) * 86_400;
  Object.assign(session, { status: 'complete', subscription: subscriptionId, customer, payment_status: 'paid' });
  terms.set(subscriptionId, {
    subscription: {
      id: subscriptionId, livemode: true, test_clock: null, customer, status: 'active', start_date: start,
      cancel_at_period_end: false, cancel_at: null, collection_method: 'charge_automatically',
      automatic_tax: tax, currency: 'usd', trial_start: null, discounts: [], pause_collection: null,
      schedule: null, latest_invoice: invoiceId, metadata: { ...session.metadata },
      items: { has_more: false, data: [{ id: itemId, quantity: 1, price: sku, discounts: [],
        current_period_start: start, current_period_end: end }] },
    },
    invoice: {
      id: invoiceId, livemode: true, status: 'paid', test_clock: null, collection_method: 'charge_automatically',
      billing_reason: 'subscription_create', currency: 'usd', automatic_tax: tax,
      parent: { type: 'subscription_details', subscription_details: { subscription: subscriptionId } },
      customer, customer_address: foreignBilling.address, customer_shipping: us, shipping_cost: null,
      subtotal: cents, total_excluding_tax: cents, total_taxes: [{ amount: taxCents, tax_behavior: 'exclusive' }], total,
      amount_paid: total, amount_due: total, amount_remaining: 0, discounts: [], total_discount_amounts: [],
      lines: { has_more: false, data: [{ currency: 'usd', quantity: 1, pricing: { price_details: { price: sku.id } },
        parent: { type: 'subscription_item_details', subscription_item_details: {
          subscription: subscriptionId, subscription_item: itemId, proration: false,
        } }, period: { start, end } }] },
    },
    payment: { livemode: true, invoice: invoiceId, status: 'paid', currency: 'usd', amount_paid: total,
      payment: { type: 'payment_intent', payment_intent: intentId } },
    intent: { id: intentId, livemode: true, status: 'succeeded', currency: 'usd', amount_received: total,
      customer, latest_charge: chargeId },
    charge: { id: chargeId, livemode: true, status: 'succeeded', currency: 'usd', paid: true, captured: true,
      amount_captured: total, refunded: false, amount_refunded: 0, disputed: false,
      payment_intent: intentId, customer, payment_method_details: { type: 'card' } },
    refunds: [],
  });
}

function recordRefund(term, amount, status) {
  const { charge } = term;
  const refund = { id: 're_local_' + charge.id + '_' + (term.refunds.length + 1), object: 'refund', charge: charge.id,
    payment_intent: charge.payment_intent, customer: charge.customer, currency: 'usd', amount, status };
  term.refunds.push(refund);
  charge.amount_refunded = amount;
  charge.refunded = amount === charge.amount_captured;
  return refund;
}

async function notice(type, id) {
  const raw = JSON.stringify({ id: 'evt_local_' + ++eventSequence, object: 'event',
    type, livemode: true, data: { object: { id } } }, null, 2);
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
    payload: raw, secret: signingSecret, cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  return { raw, signature };
}

const serve = handler(async req => {
  const path = new URL(req.url).pathname;
  const stripe = stripeAdapter(get, { client: fake });
  if (!stripe) throw new Error('Fictional Stripe fixture could not configure the adapter');
  if (path === '/fixture') {
    if (req.headers.get('X-Fixture-Control') !== Deno.env.get('STRIPE_FIXTURE_CONTROL')) throw new HttpError(403, 'Fixture control unavailable');
    const { kind, enabled, sessionId, taxBehavior } = await req.json();
    if (kind === 'lose_next') { loseNextCreate = true; return json({ ok: true }); }
    if (kind === 'busy_window') { busyWindow = true; return json({ ok: true }); }
    if (kind === 'sales') { env.MINTEA_CONNECT_STRIPE_SALES = String(enabled); return json({ ok: true }); }
    if (kind === 'portal_bank_debit') { allowPortalBankDebit = enabled === true; return json({ ok: true }); }
    if (kind === 'price_tax' && ['exclusive', 'inclusive'].includes(taxBehavior)) {
      prices.get(env.MINTEA_STRIPE_MONTHLY_PRICE).tax_behavior = taxBehavior;
      return json({ ok: true });
    }
    if (kind === 'stats') return json({ checkoutAttempts, portalRequests, sessions: [...sessions.keys()] });
    const session = sessions.get(sessionId);
    if (!session) throw new HttpError(404, 'Fictional Checkout is missing');
    if (kind === 'expire') {
      session.status = 'expired';
      return json(await notice('checkout.session.expired', session.id));
    }
    if (kind === 'paid') {
      completeCheckout(session);
      return json(await notice('checkout.session.completed', session.id));
    }
    const term = terms.get(session.subscription);
    if (kind === 'refund_pending') {
      const refund = recordRefund(term, 100, 'pending');
      return json(await notice('refund.created', refund.id));
    }
    if (kind === 'refund_failed') {
      const refund = term.refunds.find(refund => refund.status === 'pending');
      if (!refund) throw new HttpError(409, 'The fictional refund is not pending');
      refund.status = 'failed';
      return json(await notice('refund.failed', refund.id));
    }
    if (kind === 'refund') {
      recordRefund(term, term.charge.amount_captured, 'succeeded');
      return json(await notice('charge.refunded', term.charge.id));
    }
    if (kind === 'lapse') {
      term.subscription.status = 'canceled';
      return json(await notice('customer.subscription.deleted', term.subscription.id));
    }
    throw new HttpError(400, 'Unexpected fixture action');
  }
  if (path === '/webhook') {
    try {
      const evidence = await stripe.webhook(await req.text(), req.headers.get('stripe-signature') ?? '');
      await settleStripe(billingDatabase(serviceClient()), evidence);
      return json({ received: true });
    } catch (error) {
      if (error instanceof Error && error.message === 'Stripe webhook signature is invalid.') {
        throw new HttpError(401, 'Invalid notification.');
      }
      throw unavailable();
    }
  }
  if (path !== '/billing' && path !== '/billing-held') throw new HttpError(404, 'Unknown fixture route.');
  const caller = await requireCaller(req);
  const session = await requireCallerSession(req, caller);
  try {
    return await billingAction(req, {
      scope: { p_user_id: caller.userId, p_household_id: caller.householdId, ...session },
      db: billingDatabase(caller.admin), get, stripe, stores: storeVerifier(get), salesOpen: path === '/billing',
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    throw unavailable();
  }
});

Deno.serve({ hostname: '127.0.0.1', port: 0, onListen: ({ port }) => console.log(`Stripe fixture port ${port}`) }, serve);
