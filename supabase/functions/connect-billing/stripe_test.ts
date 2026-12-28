import assert from 'node:assert/strict';
import Stripe from 'npm:stripe@23.4.0';

import { stripeAdapter, type StripeOutcome } from './stripe.ts';

const subject = 'a1111111-aaaa-4aaa-aaaa-aaaaaaaaaaaa';
const checkoutId = 'b2222222-bbbb-4bbb-bbbb-bbbbbbbbbbbb';
const otherSubject = 'c3333333-cccc-4ccc-cccc-cccccccccccc';
const returnUrl = 'https://mintea-ai.app/settings?section=profile&task=household-plan';
const signingSecret = 'whsec_offline_fixture';
const sessionId = 'cs_live_fixture';
const subscriptionId = 'sub_fixture';
const customerId = 'cus_fixture';
const itemId = 'si_fixture';
const chargeId = 'ch_fixture';
const paymentId = 'pi_fixture';
const portalId = 'bpc_fixture';
const paymentConfigId = 'pmc_fixture';
const invoiceId = 'in_fixture';
const settings: Record<string, string> = {
  MINTEA_STRIPE_SECRET_KEY: 'sk_live_offline_fixture',
  MINTEA_STRIPE_WEBHOOK_SECRET: signingSecret,
  MINTEA_STRIPE_MONTHLY_PRICE: 'price_monthly_fixture',
  MINTEA_STRIPE_ANNUAL_PRICE: 'price_annual_fixture',
  MINTEA_STRIPE_PORTAL_CONFIGURATION: portalId,
};
const second = (value: string) => Date.parse(value) / 1000;
const day = 86_400_000;
const start = second('2027-01-01T00:00:00Z');
const now = second('2027-01-10T15:30:00Z');
const expiration = '2027-01-10T16:30:00Z';
const metadata = {
  mintea_connect: 'us_499_4999',
  mintea_subject: subject,
  mintea_checkout: checkoutId,
  mintea_cadence: 'monthly',
};

function fixture(cadence: 'monthly' | 'annual' = 'monthly', { taxAmount = 0, billingCountry = 'US' } = {}) {
  const priceId = cadence === 'monthly' ? settings.MINTEA_STRIPE_MONTHLY_PRICE : settings.MINTEA_STRIPE_ANNUAL_PRICE;
  const paidThrough = cadence === 'monthly' ? '2027-02-01T00:00:00.000Z' : '2028-01-01T00:00:00.000Z';
  const periodEnd = second(paidThrough);
  const cents = cadence === 'monthly' ? 499 : 4999;
  const total = cents + taxAmount;
  const price = (id: string, amount: number, interval: string) => ({
    id,
    type: 'recurring',
    livemode: true,
    active: true,
    billing_scheme: 'per_unit',
    currency: 'usd',
    unit_amount: amount,
    tax_behavior: 'exclusive' as Stripe.Price['tax_behavior'],
    recurring: { interval, interval_count: 1, usage_type: 'licensed', trial_period_days: null as number | null },
  });
  const prices: Record<string, ReturnType<typeof price>> = {
    price_monthly_fixture: price('price_monthly_fixture', 499, 'month'),
    price_annual_fixture: price('price_annual_fixture', 4999, 'year'),
  };
  const portal = {
    id: portalId,
    livemode: true,
    active: true,
    login_page: { enabled: false },
    features: {
      invoice_history: { enabled: true },
      payment_method_update: { enabled: true, payment_method_configuration: paymentConfigId as string | null },
      subscription_update: { enabled: false },
      subscription_cancel: { enabled: true, mode: 'at_period_end', proration_behavior: 'none' },
    },
  };
  const paymentConfig = {
    id: paymentConfigId, object: 'payment_method_configuration', livemode: true, active: true, application: null, parent: null,
    card: { available: true, display_preference: { value: 'on' } },
    us_bank_account: { available: false, display_preference: { value: 'off' } },
  };
  const checkout = {
    id: sessionId,
    livemode: true,
    mode: 'subscription',
    status: 'complete',
    created: start - 100,
    expires_at: start + 3_500,
    client_reference_id: checkoutId,
    subscription: subscriptionId as string | null,
    customer: customerId,
    recovered_from: null,
    metadata: { ...metadata, mintea_cadence: cadence },
    payment_status: 'paid',
    currency: 'usd',
    amount_subtotal: cents,
    amount_total: total,
    total_details: { amount_discount: 0, amount_tax: taxAmount, amount_shipping: 0 },
    customer_details: { address: { country: billingCountry } },
    collected_information: { shipping_details: { address: { country: 'US' } } },
    automatic_tax: { enabled: true, status: 'complete' },
    url: `https://checkout.stripe.com/c/pay/${sessionId}#fixture`,
  };
  const subscription = {
    id: subscriptionId,
    livemode: true,
    test_clock: null,
    customer: customerId,
    status: 'active',
    start_date: start,
    cancel_at_period_end: false,
    cancel_at: null as number | null,
    collection_method: 'charge_automatically',
    automatic_tax: { enabled: true },
    currency: 'usd',
    trial_start: null,
    discounts: [] as string[],
    pause_collection: null,
    schedule: null,
    latest_invoice: invoiceId,
    metadata: { ...checkout.metadata },
    items: {
      has_more: false,
      data: [{
        id: itemId,
        quantity: 1,
        price: prices[priceId],
        discounts: [] as string[],
        current_period_start: start,
        current_period_end: periodEnd,
      }],
    },
  };
  const invoice = {
    id: invoiceId,
    livemode: true,
    status: 'paid',
    test_clock: null,
    collection_method: 'charge_automatically',
    billing_reason: 'subscription_create',
    currency: 'usd',
    automatic_tax: { enabled: true, status: 'complete' },
    parent: { type: 'subscription_details', subscription_details: { subscription: subscriptionId } },
    customer: customerId,
    customer_address: { country: billingCountry },
    customer_shipping: { address: { country: 'US' } },
    shipping_cost: null,
    subtotal: cents,
    total_excluding_tax: cents,
    total_taxes: taxAmount ? [{ amount: taxAmount, tax_behavior: 'exclusive' }] : [],
    total,
    amount_paid: total,
    amount_due: total,
    amount_remaining: 0,
    discounts: [] as string[],
    total_discount_amounts: [] as Array<{ amount: number }>,
    lines: {
      has_more: false,
      data: [{
        currency: 'usd',
        quantity: 1,
        pricing: { price_details: { price: priceId } },
        parent: {
          type: 'subscription_item_details',
          subscription_item_details: { subscription: subscriptionId, subscription_item: itemId, proration: false },
        },
        period: { start, end: periodEnd },
      }],
    },
  };
  const payment = {
    livemode: true,
    invoice: invoiceId,
    status: 'paid',
    currency: 'usd',
    amount_paid: total,
    payment: { type: 'payment_intent', payment_intent: paymentId },
  };
  const intent = {
    id: paymentId,
    livemode: true,
    status: 'succeeded',
    currency: 'usd',
    amount_received: total,
    customer: customerId,
    latest_charge: chargeId,
  };
  const charge = {
    id: chargeId,
    livemode: true,
    status: 'succeeded',
    currency: 'usd',
    paid: true,
    captured: true,
    amount_captured: total,
    refunded: false,
    amount_refunded: 0,
    disputed: false,
    payment_intent: paymentId,
    customer: customerId,
    payment_method_details: { type: 'card' },
  };
  const refund = { id: 're_fixture', object: 'refund', charge: chargeId, payment_intent: paymentId,
    customer: customerId, currency: 'usd', amount: 100, status: 'pending' };
  let refundRows: typeof refund[] = [];
  let moreRefunds = false;
  const dispute = { id: 'dp_fixture', charge: chargeId, payment_intent: paymentId, livemode: true, status: 'needs_response' };
  let disputeRows: typeof dispute[] = [];
  let moreDisputes = false;
  let wrongPortalFlow = false;
  const calls: Array<readonly unknown[]> = [];
  let time = now * 1000;
  let lastInvoice = invoice;
  let sessionList = { has_more: false, data: [checkout] };
  const continuation = new Map<string, typeof sessionList>();
  const client = {
    webhooks: Stripe.webhooks,
    prices: {
      retrieve: (id: string) => {
        calls.push(['price', id]);
        return Promise.resolve(prices[id]);
      },
    },
    paymentMethodConfigurations: {
      retrieve: (id: string) => {
        calls.push(['portal payment config', id]);
        return Promise.resolve(paymentConfig);
      },
    },
    billingPortal: {
      configurations: {
        retrieve: (id: string) => {
          calls.push(['portal config', id]);
          return Promise.resolve(portal);
        },
      },
      sessions: {
        create: (input: Stripe.BillingPortal.SessionCreateParams) => {
          calls.push(['portal create', input]);
          return Promise.resolve({
            id: 'bps_fixture',
            livemode: true,
            customer: input.customer,
            configuration: input.configuration,
            return_url: input.return_url,
            flow: wrongPortalFlow ? null : input.flow_data,
            url: 'https://billing.stripe.com/p/session/live_fixture',
          });
        },
      },
    },
    checkout: {
      sessions: {
        list: (input: Stripe.Checkout.SessionListParams) => {
          calls.push(['checkout list', input]);
          return Promise.resolve(input.starting_after ? continuation.get(input.starting_after) ?? sessionList : sessionList);
        },
        retrieve: (id: string) => {
          calls.push(['checkout read', id]);
          return Promise.resolve(checkout);
        },
        create: (input: Stripe.Checkout.SessionCreateParams, options: Stripe.RequestOptions) => {
          calls.push(['checkout create', input, options]);
          return Promise.resolve({
            ...checkout,
            status: 'open',
            client_reference_id: input.client_reference_id,
            metadata: input.metadata,
            expires_at: input.expires_at,
          });
        },
      },
    },
    subscriptions: {
      retrieve: (id: string) => {
        calls.push(['subscription read', id]);
        return Promise.resolve(subscription);
      },
    },
    invoices: {
      retrieve: (id: string) => {
        calls.push(['invoice read', id]);
        return Promise.resolve(id === invoiceId ? invoice : lastInvoice);
      },
      list: (input: Stripe.InvoiceListParams) => {
        calls.push(['invoice list', input]);
        return Promise.resolve({ data: [invoice] });
      },
    },
    invoicePayments: {
      list: (input: Stripe.InvoicePaymentListParams) => {
        calls.push(['invoice payments', input]);
        return Promise.resolve({ data: [payment], has_more: false });
      },
    },
    paymentIntents: {
      retrieve: (id: string) => {
        calls.push(['intent read', id]);
        return Promise.resolve(intent);
      },
    },
    charges: {
      retrieve: (id: string) => {
        calls.push(['charge read', id]);
        return Promise.resolve(charge);
      },
    },
    refunds: {
      list: (query: Stripe.RefundListParams) => {
        calls.push(['refund list', query]);
        return Promise.resolve({ data: refundRows, has_more: moreRefunds });
      },
      retrieve: (id: string) => {
        calls.push(['refund read', id]);
        return Promise.resolve(refundRows.find(row => row.id === id));
      },
    },
    disputes: {
      list: (query: Stripe.DisputeListParams) => {
        calls.push(['dispute list', query]);
        return Promise.resolve({ data: disputeRows, has_more: moreDisputes });
      },
      retrieve: (id: string) => Promise.resolve({ ...dispute, id }),
    },
  };
  const adapter = stripeAdapter((key) => settings[key], {
    client: client as unknown as Stripe,
    now: () => new Date(time),
  });
  assert.ok(adapter);
  return {
    adapter,
    prices,
    portal,
    paymentConfig,
    omitPortalFlow: () => { wrongPortalFlow = true; },
    checkout,
    subscription,
    invoice,
    payment,
    intent,
    charge,
    refund,
    refunds: (rows: typeof refund[], hasMore = false) => {
      refundRows = rows;
      moreRefunds = hasMore;
    },
    dispute,
    disputes: (rows: typeof dispute[], hasMore = false) => {
      disputeRows = rows;
      moreDisputes = hasMore;
    },
    calls,
    paidThrough,
    time: (value: number) => {
      time = value;
    },
    setLatest(invoice: typeof lastInvoice) {
      lastInvoice = invoice;
      subscription.latest_invoice = invoice.id;
    },
    setSessionList(data: typeof sessionList.data, hasMore = false) {
      sessionList = { data, has_more: hasMore };
    },
    nextPage(after: string, data: typeof sessionList.data, hasMore = false) {
      continuation.set(after, { data, has_more: hasMore });
    },
    inspect: () => adapter.inspect({ subject, checkoutId, sessionId }),
    reconcile: () => adapter.reconcile({ subject, subscriptionId }),
  };
}

function event(outcome: StripeOutcome) {
  assert.equal(outcome.kind, 'event');
  return outcome.event;
}

async function signed(type: string, object: object, live = true, timestamp = now, extra = {}) {
  const raw = JSON.stringify(
    { id: 'evt_fixture', object: 'event', livemode: live, data: { object }, type, ...extra },
    null,
    2,
  );
  const signature = await Stripe.webhooks.generateTestHeaderStringAsync({
    payload: raw,
    secret: signingSecret,
    timestamp,
    cryptoProvider: Stripe.createSubtleCryptoProvider(),
  });
  return { raw, signature };
}

Deno.test('incomplete or sandbox configuration fails closed before taking a Stripe client', () => {
  for (
    const override of [
      { MINTEA_STRIPE_SECRET_KEY: 'sk_test_fixture' },
      { MINTEA_STRIPE_WEBHOOK_SECRET: '' },
      { MINTEA_STRIPE_ANNUAL_PRICE: settings.MINTEA_STRIPE_MONTHLY_PRICE },
      { MINTEA_STRIPE_PORTAL_CONFIGURATION: '' },
    ]
  ) {
    const values: Record<string, string | undefined> = { ...settings, ...override };
    assert.equal(stripeAdapter((key) => values[key]), null);
  }
});

Deno.test('Checkout verifies both live prices and sends one fixed USD term, without promotions or a trial', async () => {
  const view = fixture();
  const checkout = await view.adapter.checkout({ subject, checkoutId, expiresAt: expiration, cadence: 'annual' });
  assert.equal(checkout.id, sessionId);
  assert.equal(checkout.url, view.checkout.url);
  const [, body, options] = view.calls.find(([name]) => name === 'checkout create')!;
  const parameters = body as Stripe.Checkout.SessionCreateParams;
  assert.deepEqual(parameters.line_items, [{
    price: 'price_annual_fixture',
    quantity: 1,
    adjustable_quantity: { enabled: false },
  }]);
  assert.deepEqual(parameters.allowed_payment_method_types, ['card']);
  assert.equal(parameters.success_url, returnUrl);
  assert.equal(parameters.cancel_url, returnUrl);
  assert.equal(parameters.allow_promotion_codes, false);
  assert.deepEqual(parameters.adaptive_pricing, { enabled: false });
  assert.deepEqual(parameters.automatic_tax, { enabled: true });
  assert.equal(parameters.billing_address_collection, 'required');
  assert.deepEqual(parameters.shipping_address_collection, { allowed_countries: ['US'] });
  assert.deepEqual(parameters.subscription_data, { metadata: { ...metadata, mintea_cadence: 'annual' } });
  assert.deepEqual(options, { idempotencyKey: `mintea-connect:${checkoutId}` });
  assert.doesNotMatch(JSON.stringify(parameters), /trial|customer_email|phone_number|discounts/);
});

Deno.test('mismatched Stripe SKUs, unsafe portal settings, expiration, and URL origins block checkout', async () => {
  for (
    const mutate of [
      (v: ReturnType<typeof fixture>) => {
        v.prices.price_monthly_fixture.unit_amount = 500;
      },
      (v: ReturnType<typeof fixture>) => {
        v.prices.price_annual_fixture.currency = 'cad';
      },
      (v: ReturnType<typeof fixture>) => {
        v.prices.price_annual_fixture.recurring.trial_period_days = 7;
      },
      (v: ReturnType<typeof fixture>) => {
        v.prices.price_annual_fixture.livemode = false;
      },
      ...(['inclusive', 'unspecified', null] as const).map(taxBehavior => (v: ReturnType<typeof fixture>) => {
        v.prices.price_annual_fixture.tax_behavior = taxBehavior;
      }),
      (v: ReturnType<typeof fixture>) => {
        v.portal.features.subscription_update.enabled = true;
      },
      (v: ReturnType<typeof fixture>) => {
        v.portal.features.invoice_history.enabled = false;
      },
      (v: ReturnType<typeof fixture>) => {
        v.portal.features.payment_method_update.enabled = false;
      },
    ]
  ) {
    const view = fixture();
    mutate(view);
    await assert.rejects(
      view.adapter.checkout({ subject, checkoutId, expiresAt: expiration, cadence: 'monthly' }),
      /not available/,
    );
    assert.ok(!view.calls.some(([name]) => name === 'checkout create'));
  }
  const invalid = fixture();
  await assert.rejects(
    invalid.adapter.checkout({ subject, checkoutId, expiresAt: '2027-01-10T15:45:00Z', cadence: 'monthly' }),
    /could not be verified/,
  );
  assert.deepEqual(invalid.calls, []);
  invalid.checkout.url = `https://checkout.stripe.com.untrusted.test/c/pay/${sessionId}`;
  await assert.rejects(
    invalid.adapter.checkout({ subject, checkoutId, expiresAt: expiration, cadence: 'monthly' }),
    /hosted billing URL/,
  );
});

Deno.test('portal requires the bound customer and safe config and keeps archived subscriptions manageable', async () => {
  const view = fixture();
  view.prices.price_monthly_fixture.active = false;
  view.portal.features.invoice_history.enabled = false;
  view.portal.features.payment_method_update.enabled = false;
  assert.equal(await view.adapter.verifyPrices(), false);
  assert.equal(
    await view.adapter.manage({ subject, subscriptionId }),
    'https://billing.stripe.com/p/session/live_fixture',
  );
  assert.deepEqual(view.calls.find(([name]) => name === 'portal create'), ['portal create', {
    customer: customerId,
    configuration: portalId,
    return_url: returnUrl,
  }]);
  await assert.rejects(view.adapter.manage({ subject: otherSubject, subscriptionId }), /could not be verified/);
  view.portal.features.subscription_cancel.mode = 'immediately';
  await assert.rejects(view.adapter.manage({ subject, subscriptionId }), /management is unavailable/);
  assert.equal(view.calls.filter(([name]) => name === 'portal create').length, 1);
});

Deno.test('new sales require an explicit live card-only portal configuration', async () => {
  for (const mutate of [
    (v: ReturnType<typeof fixture>) => { v.portal.features.payment_method_update.payment_method_configuration = null; },
    (v: ReturnType<typeof fixture>) => { v.paymentConfig.id = 'pmc_other'; },
    (v: ReturnType<typeof fixture>) => { v.paymentConfig.livemode = false; },
    (v: ReturnType<typeof fixture>) => { v.paymentConfig.active = false; },
    (v: ReturnType<typeof fixture>) => { v.paymentConfig.card.available = false; },
    (v: ReturnType<typeof fixture>) => { v.paymentConfig.us_bank_account.display_preference.value = 'on'; },
  ]) {
    const view = fixture();
    mutate(view);
    assert.equal(await view.adapter.verifyPrices(), false);
    await assert.rejects(view.adapter.checkout({ subject, checkoutId, expiresAt: expiration, cadence: 'monthly' }),
      /not available/);
    assert.ok(!view.calls.some(([name]) => name === 'checkout create'));
  }
});

Deno.test('an unsafe portal payment configuration preserves the exact cancellation flow', async () => {
  const view = fixture();
  view.paymentConfig.us_bank_account.available = true;
  view.paymentConfig.us_bank_account.display_preference.value = 'on';
  assert.equal(await view.adapter.manage({ subject, subscriptionId }), 'https://billing.stripe.com/p/session/live_fixture');
  assert.deepEqual(view.calls.find(([name]) => name === 'portal payment config'), ['portal payment config', paymentConfigId]);
  assert.deepEqual(view.calls.find(([name]) => name === 'portal create'), ['portal create', {
    customer: customerId,
    configuration: portalId,
    return_url: returnUrl,
    flow_data: {
      type: 'subscription_cancel',
      subscription_cancel: { subscription: subscriptionId },
      after_completion: { type: 'redirect', redirect: { return_url: returnUrl } },
    },
  }]);
  view.portal.features.payment_method_update.enabled = false;
  view.portal.features.subscription_update.enabled = true;
  await view.adapter.manage({ subject, subscriptionId });
  const [, lastPortal] = view.calls.filter(([name]) => name === 'portal create').at(-1)!;
  assert.equal((lastPortal as Stripe.BillingPortal.SessionCreateParams).flow_data?.type, 'subscription_cancel');
  view.omitPortalFlow();
  await assert.rejects(view.adapter.manage({ subject, subscriptionId }), /did not confirm the billing portal/);
});

Deno.test('renewal price drift cannot extend paid coverage or prevent the bound payer from managing cancellation', async () => {
  const view = fixture();
  assert.equal(event(await view.reconcile()).status, 'active');
  const item = view.subscription.items.data[0];
  item.price = { ...item.price, id: 'price_replacement_fixture', unit_amount: 1299 };
  item.quantity = 2;
  assert.deepEqual(await view.reconcile(), { kind: 'ignored' });
  assert.equal(
    await view.adapter.manage({ subject, subscriptionId }),
    'https://billing.stripe.com/p/session/live_fixture',
  );
  const cancelled = await signed('customer.subscription.deleted', { id: subscriptionId });
  view.subscription.status = 'canceled';
  const ended = event(await view.adapter.webhook(cancelled.raw, cancelled.signature));
  assert.equal(ended.status, 'lapsed');
  assert.equal(ended.paidThrough, null);
  assert.equal(ended.providerClosed, true);
  view.checkout.customer = 'cus_different_customer';
  await assert.rejects(view.adapter.manage({ subject, subscriptionId }), /management is unavailable/);
});

Deno.test('a lost create response can recover one exact open or expired Stripe session without creating another', async () => {
  const view = fixture();
  const expiresAt = new Date(view.checkout.expires_at * 1000).toISOString();
  const input = { subject, checkoutId, cadence: 'monthly', expiresAt } as const;
  view.checkout.status = 'open';
  view.checkout.subscription = null;
  view.time((view.checkout.expires_at - 20 * 60) * 1000);
  assert.deepEqual(await view.adapter.recover(input), { sessionId, outcome: { kind: 'ignored' } });
  assert.deepEqual(view.calls.slice(0, 2), [
    ['checkout list', { created: { gte: view.checkout.created, lt: view.checkout.expires_at }, limit: 100 }],
    ['checkout read', sessionId],
  ]);
  view.checkout.status = 'expired';
  view.time(view.checkout.expires_at * 1000 + day);
  assert.deepEqual(await view.adapter.recover(input), {
    sessionId,
    outcome: { kind: 'expired', subject, checkoutId, sessionId },
  });
  assert.ok(view.calls.every(([name]) => name === 'checkout list' || name === 'checkout read'));
});

Deno.test('recovery never infers non-creation from absent, mismatched, duplicate, or truncated session results', async () => {
  const view = fixture();
  const expiresAt = new Date(view.checkout.expires_at * 1000).toISOString();
  const input = { subject, checkoutId, cadence: 'monthly', expiresAt } as const;
  for (
    const [rows, hasMore] of [
      [[], false],
      [[{ ...view.checkout, metadata: { ...view.checkout.metadata, mintea_subject: otherSubject } }], false],
      [[view.checkout, { ...view.checkout, id: 'cs_live_other_fixture' }], false],
      [[view.checkout], true],
      [[{ ...view.checkout, expires_at: view.checkout.expires_at + 1 }], false],
    ] as const
  ) {
    view.setSessionList([...rows], hasMore);
    assert.equal(await view.adapter.recover(input), null);
  }
  assert.ok(view.calls.every(([name]) => name === 'checkout list'));
});

Deno.test('recovery finds a paid session after a busy first page and verifies uniqueness through the last page', async () => {
  const view = fixture();
  const expiresAt = new Date(view.checkout.expires_at * 1000).toISOString();
  const input = { subject, checkoutId, cadence: 'monthly', expiresAt } as const;
  const unrelated = (index: number) => ({
    ...view.checkout, id: 'cs_live_unrelated_' + index, client_reference_id: otherSubject,
  });
  view.setSessionList(Array.from({ length: 100 }, (_, i) => unrelated(i)), true);
  view.nextPage('cs_live_unrelated_99', [view.checkout], true);
  view.nextPage(sessionId, [unrelated(100)]);
  const result = await view.adapter.recover(input);
  assert.ok(result);
  assert.equal(event(result.outcome).paidThrough, view.paidThrough);
  const filter = { created: { gte: view.checkout.created, lt: view.checkout.expires_at }, limit: 100 };
  assert.deepEqual(view.calls.slice(0, 4), [
    ['checkout list', filter],
    ['checkout list', { ...filter, starting_after: 'cs_live_unrelated_99' }],
    ['checkout list', { ...filter, starting_after: sessionId }],
    ['checkout read', sessionId],
  ]);
  assert.ok(!view.calls.some(([name]) => name === 'checkout create'));
});

Deno.test('a second match, broken cursor, empty continuation or excessive pages keeps recovery unresolved', async () => {
  const view = fixture();
  const expiresAt = new Date(view.checkout.expires_at * 1000).toISOString();
  const input = { subject, checkoutId, cadence: 'monthly', expiresAt } as const;
  view.setSessionList([view.checkout], true);
  for (const rows of [[{ ...view.checkout, id: 'cs_live_duplicate' }], [view.checkout], []]) {
    view.nextPage(sessionId, rows);
    assert.equal(await view.adapter.recover(input), null);
  }
  view.calls.length = 0;
  let after = sessionId;
  for (let i = 0; i < 12; i++) {
    const id = 'cs_live_other_' + i;
    view.nextPage(after, [{ ...view.checkout, id, client_reference_id: otherSubject }], true);
    after = id;
  }
  assert.equal(await view.adapter.recover(input), null);
  assert.ok(view.calls.length > 1 && view.calls.length <= 10);
  assert.ok(view.calls.every(([name]) => name === 'checkout list'));
});

Deno.test('recovery validates the original payment from the re-read session before granting the verified term', async () => {
  const view = fixture();
  const expiresAt = new Date(view.checkout.expires_at * 1000).toISOString();
  const input = { subject, checkoutId, cadence: 'monthly', expiresAt } as const;
  const result = await view.adapter.recover(input);
  assert.ok(result);
  assert.equal(event(result.outcome).paidThrough, view.paidThrough);
  // The list result can be stale. An exact fetch with a different binding must not be accepted.
  view.setSessionList([structuredClone(view.checkout)]);
  view.checkout.metadata.mintea_subject = otherSubject;
  assert.equal(await view.adapter.recover(input), null);
});

Deno.test('paid coverage requires one matching captured card charge and uses the actual paid term', async () => {
  for (const cadence of ['monthly', 'annual'] as const) {
    const view = fixture(cadence);
    const verified = event(await view.inspect());
    assert.equal(verified.source, 'stripe');
    assert.equal(verified.subject, subject);
    assert.equal(verified.checkoutId, checkoutId);
    assert.equal(verified.lineage, subscriptionId);
    assert.equal(verified.cadence, cadence);
    assert.equal(verified.status, 'active');
    assert.equal(verified.purchasedAt, '2027-01-01T00:00:00.000Z');
    assert.equal(verified.paidThrough, view.paidThrough);
    assert.deepEqual(event(await view.reconcile()), verified);
    view.subscription.cancel_at_period_end = true;
    const cancellation = event(await view.reconcile());
    assert.equal(cancellation.status, 'cancelling');
    assert.equal(cancellation.providerClosed, undefined);
    assert.equal(cancellation.paidThrough, view.paidThrough);
    assert.notEqual(cancellation.eventId, verified.eventId);
    assert.match(cancellation.eventId, /^stripe:v1:[0-9a-f]{64}$/);
  }
});

Deno.test('exclusive tax and US shipping verify for a payer with a foreign billing address', async () => {
  for (const cadence of ['monthly', 'annual'] as const) {
    const view = fixture(cadence, { taxAmount: 42, billingCountry: 'CA' });
    const checkout = await signed('checkout.session.completed', { id: sessionId });
    assert.equal(event(await view.adapter.webhook(checkout.raw, checkout.signature)).paidThrough, view.paidThrough);

    const start = second(view.paidThrough);
    const nextEnd = cadence === 'monthly' ? '2027-03-01T00:00:00.000Z' : '2029-01-01T00:00:00.000Z';
    const end = second(nextEnd);
    const observedAt = start + 3600;
    view.time(observedAt * 1000);
    view.subscription.items.data[0].current_period_start = start;
    view.subscription.items.data[0].current_period_end = end;
    const invoice = structuredClone(view.invoice);
    invoice.id = 'in_renewal_fixture';
    invoice.billing_reason = 'subscription_cycle';
    invoice.lines.data[0].period = { start, end };
    view.setLatest(invoice);
    view.payment.invoice = invoice.id;
    view.payment.payment.payment_intent = view.intent.id = 'pi_renewal_fixture';
    view.intent.latest_charge = view.charge.id = 'ch_renewal_fixture';
    view.charge.payment_intent = view.intent.id;
    const renewal = await signed('invoice.paid', { id: invoice.id }, true, observedAt);
    assert.equal(event(await view.adapter.webhook(renewal.raw, renewal.signature)).paidThrough, nextEnd);
  }
});

Deno.test('Stripe payments must match the exclusive tax and confirmed charge totals', async () => {
  for (const mutate of [
    (v: ReturnType<typeof fixture>) => { v.checkout.amount_total -= 1; },
    (v: ReturnType<typeof fixture>) => { v.checkout.total_details.amount_shipping = 1; },
    (v: ReturnType<typeof fixture>) => { v.invoice.total_excluding_tax -= 1; },
    (v: ReturnType<typeof fixture>) => { v.invoice.total_taxes[0].tax_behavior = 'inclusive'; },
    (v: ReturnType<typeof fixture>) => { v.invoice.total_taxes[0].amount -= 1; },
    (v: ReturnType<typeof fixture>) => { v.invoice.total_taxes = []; },
    (v: ReturnType<typeof fixture>) => { v.charge.amount_captured -= 1; },
  ]) {
    const view = fixture('monthly', { taxAmount: 42 });
    mutate(view);
    const result = await view.inspect();
    if (result.kind === 'event') assert.equal(result.event.paidThrough, null);
    else assert.equal(result.kind, 'ignored');
  }
});

Deno.test('only cancellation or an expired incomplete subscription proves Stripe cannot bill again', async () => {
  for (
    const [status, closed] of [
      ['canceled', true],
      ['incomplete_expired', true],
      ['unpaid', undefined],
      ['paused', undefined],
      ['active', undefined],
    ] as const
  ) {
    const view = fixture();
    view.subscription.status = status;
    // A successful refund by itself does not close an active subscription.
    view.charge.amount_refunded = 100;
    view.refunds([{ ...view.refund, status: 'succeeded' }]);
    const result = event(await view.reconcile());
    assert.equal(result.providerClosed, closed);
  }
});

Deno.test('wrong subjects, paid outside the US, and fake or unpaid periods never grant paid access', async () => {
  const view = fixture();
  assert.equal((await view.adapter.inspect({ subject: otherSubject, checkoutId, sessionId })).kind, 'ignored');
  assert.equal((await view.adapter.reconcile({ subject: otherSubject, subscriptionId })).kind, 'ignored');
  for (
    const mutate of [
      (v: ReturnType<typeof fixture>) => {
        v.checkout.livemode = false;
      },
      (v: ReturnType<typeof fixture>) => {
        v.invoice.customer_shipping.address.country = 'CA';
      },
      (v: ReturnType<typeof fixture>) => {
        v.checkout.collected_information.shipping_details.address.country = 'CA';
      },
      (v: ReturnType<typeof fixture>) => {
        v.checkout.payment_status = 'unpaid';
      },
      (v: ReturnType<typeof fixture>) => {
        v.subscription.items.data[0].quantity = 2;
      },
      (v: ReturnType<typeof fixture>) => {
        v.invoice.lines.data[0].parent.subscription_item_details.proration = true;
      },
      (v: ReturnType<typeof fixture>) => {
        v.invoice.discounts.push('coupon_fixture');
      },
      (v: ReturnType<typeof fixture>) => {
        v.payment.payment.type = 'payment_record';
      },
      (v: ReturnType<typeof fixture>) => {
        v.intent.amount_received = 0;
      },
      (v: ReturnType<typeof fixture>) => {
        v.charge.captured = false;
      },
      (v: ReturnType<typeof fixture>) => {
        v.charge.livemode = false;
      },
    ]
  ) {
    const ineligible = fixture();
    mutate(ineligible);
    const result = await ineligible.inspect();
    if (result.kind === 'event') {
      assert.equal(result.event.paidThrough, null);
      assert.equal(result.event.graceThrough, null);
    } else assert.equal(result.kind, 'ignored');
  }
});

Deno.test('past-due coverage never exceeds the preceding proven payment and expires at the verified boundary', async () => {
  const view = fixture();
  view.subscription.status = 'past_due';
  view.subscription.items.data[0].current_period_start = second('2027-02-01T00:00:00Z');
  view.subscription.items.data[0].current_period_end = second('2027-03-01T00:00:00Z');
  view.setLatest({ ...view.invoice, id: 'in_renewal_fixture', status: 'open', amount_paid: 0 });
  const renewal = event(await view.reconcile());
  assert.equal(renewal.status, 'past_due');
  assert.equal(renewal.paidThrough, view.paidThrough);
  assert.equal(renewal.graceThrough, view.paidThrough);
  view.time(Date.parse(view.paidThrough) + day);
  const ended = event(await view.reconcile());
  assert.equal(ended.status, 'lapsed');
  assert.equal(ended.paidThrough, null);
});

Deno.test('the provider must confirm checkout expiration without an attached subscription', async () => {
  const view = fixture();
  view.checkout.status = 'expired';
  assert.equal((await view.inspect()).kind, 'ignored');
  view.checkout.subscription = null;
  assert.deepEqual(await view.inspect(), { kind: 'expired', subject, checkoutId, sessionId });
  assert.equal((await view.adapter.inspect({ subject: otherSubject, checkoutId, sessionId })).kind, 'ignored');
});

Deno.test('SDK raw-body signature validation rejects tampering, stale timestamps, and sandbox scopes before reads', async () => {
  const view = fixture();
  const input = await signed('checkout.session.completed', { id: sessionId });
  await assert.rejects(view.adapter.webhook(input.raw + ' ', input.signature), /signature is invalid/);
  for (const offset of [-301, 301]) {
    const old = await signed('checkout.session.completed', { id: sessionId }, true, now + offset);
    await assert.rejects(view.adapter.webhook(old.raw, old.signature), /signature is invalid/);
  }
  const sandbox = await signed('checkout.session.completed', { id: sessionId }, false);
  const connected = await signed('checkout.session.completed', { id: sessionId }, true, now, { account: 'acct_other' });
  assert.equal((await view.adapter.webhook(sandbox.raw, sandbox.signature)).kind, 'ignored');
  assert.equal((await view.adapter.webhook(connected.raw, connected.signature)).kind, 'ignored');
  assert.deepEqual(view.calls, []);
  assert.equal(event(await view.adapter.webhook(input.raw, input.signature)).status, 'active');
});

Deno.test('pending and failed Stripe refunds keep coverage and late events reconcile the exact current charge', async () => {
  const view = fixture();
  const original = event(await view.reconcile());
  const received = await signed('refund.created', { id: view.refund.id, status: 'pending' });
  for (const status of ['pending', 'requires_action', 'failed', 'canceled']) {
    // The aggregate can differ from the successful Refund records.
    view.charge.amount_refunded = view.charge.amount_captured;
    view.charge.refunded = true;
    view.refunds([{ ...view.refund, status }]);
    const latest = await signed(status === 'failed' ? 'refund.failed' : 'refund.updated', { id: view.refund.id, status });
    for (const notice of [latest, received]) {
      assert.deepEqual(event(await view.adapter.webhook(notice.raw, notice.signature)), original);
    }
  }
  assert.ok(view.calls.some(([name, id]) => name === 'refund read' && id === view.refund.id));
  assert.deepEqual(view.calls.find(([name]) => name === 'refund list'), ['refund list', { charge: chargeId, limit: 100 }]);
});

Deno.test('a confirmed partial or full refund cuts off its paid term despite older provider events', async () => {
  for (const full of [false, true]) {
    const view = fixture();
    const original = event(await view.reconcile());
    const earlier = await signed('invoice.paid', { id: invoiceId }, true, now, { created: start });
    const pending = await signed('refund.created', { id: view.refund.id, status: 'pending' });
    const amount = full ? view.charge.amount_captured : view.refund.amount;
    view.refunds([{ ...view.refund, amount, status: 'succeeded' }]);
    const update = await signed('refund.updated', { id: view.refund.id, status: 'succeeded' });
    const charge = await signed('charge.refunded', { id: chargeId });
    const refunded = event(await view.adapter.webhook(update.raw, update.signature));
    assert.equal(refunded.status, 'refunded');
    assert.equal(refunded.paidThrough, null);
    assert.equal(refunded.providerClosed, undefined);
    assert.deepEqual(refunded.stripeTerm, original.stripeTerm);
    for (const notice of [pending, earlier, update, charge]) {
      assert.deepEqual(event(await view.adapter.webhook(notice.raw, notice.signature)), refunded);
    }
  }
});

Deno.test('incomplete or mismatched refund reads need a retry and cannot supply terminal evidence', async () => {
  const view = fixture();
  const succeeded = { ...view.refund, status: 'succeeded' };
  for (const refund of [
    { ...succeeded, charge: 'ch_other' },
    { ...succeeded, payment_intent: 'pi_other' },
    { ...succeeded, customer: 'cus_other' },
    { ...succeeded, currency: 'eur' },
    { ...succeeded, amount: 0 },
    { ...succeeded, amount: view.charge.amount_captured + 1 },
    { ...succeeded, status: 'unknown' },
  ]) {
    view.refunds([refund]);
    await assert.rejects(view.reconcile(), /Could not verify Stripe refunds/);
  }
  view.refunds([succeeded, succeeded]);
  await assert.rejects(view.reconcile(), /Could not verify Stripe refunds/);
  view.refunds([succeeded], true);
  await assert.rejects(view.reconcile(), /Could not verify Stripe refunds/);
});

Deno.test('an older paid event rechecks a current dispute without granting stale access', async () => {
  const view = fixture();
  const earlier = await signed('invoice.paid', { id: invoiceId }, true, now, { created: start });
  const later = await signed('charge.dispute.created', { id: 'dp_fixture' });
  view.charge.disputed = true;
  const current = event(await view.adapter.webhook(later.raw, later.signature));
  assert.equal(current.status, 'revoked');
  assert.equal(current.paidThrough, null);
  assert.deepEqual(event(await view.adapter.webhook(earlier.raw, earlier.signature)), current);
});

Deno.test('only an exact won dispute restores the captured Stripe term', async () => {
  const view = fixture();
  const original = event(await view.reconcile());
  assert.ok(original.stripeTerm);
  assert.equal(original.stripeTerm.disputeWon, false);
  assert.match(original.stripeTerm.charge, /^[a-f0-9]{64}$/);

  view.charge.disputed = true;
  view.disputes([view.dispute]);
  const revoked = event(await view.reconcile());
  assert.equal(revoked.status, 'revoked');
  assert.deepEqual(revoked.stripeTerm, original.stripeTerm);

  view.disputes([{ ...view.dispute, status: 'won', charge: 'ch_different' }]);
  assert.equal(event(await view.reconcile()).status, 'revoked');
  view.disputes([{ ...view.dispute, status: 'won' }], true);
  assert.equal(event(await view.reconcile()).status, 'revoked');

  view.disputes([{ ...view.dispute, status: 'won' }]);
  const restored = event(await view.reconcile());
  assert.equal(restored.status, 'active');
  assert.deepEqual(restored.stripeTerm, { ...original.stripeTerm, disputeWon: true });
  assert.deepEqual(view.calls.find(([name]) => name === 'dispute list'), ['dispute list', { charge: chargeId, limit: 2 }]);

  view.charge.disputed = false;
  assert.deepEqual(event(await view.reconcile()).stripeTerm, restored.stripeTerm);
  view.refunds([{ ...view.refund, status: 'succeeded' }]);
  const refunded = event(await view.reconcile());
  assert.equal(refunded.status, 'refunded');
  assert.deepEqual(refunded.stripeTerm, original.stripeTerm);
});
