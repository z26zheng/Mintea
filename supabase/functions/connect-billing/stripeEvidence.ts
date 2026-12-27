import type Stripe from 'npm:stripe@23.4.0';
import type { StripePaymentTerm } from './verified.ts';

export type Cadence = 'monthly' | 'annual';
export type StripeOutcome =
  | { kind: 'ignored' }
  | { kind: 'expired'; subject: string; checkoutId: string; sessionId: string }
  | {
    kind: 'event';
    event: {
      source: 'stripe';
      eventId: string;
      subject: string;
      checkoutId: string;
      lineage: string;
      cadence: Cadence;
      status: 'pending' | 'active' | 'cancelling' | 'past_due' | 'lapsed' | 'refunded' | 'revoked';
      purchasedAt: string;
      verifiedAt: string;
      paidThrough: string | null;
      graceThrough: string | null;
      providerClosed?: boolean;
      stripeTerm?: StripePaymentTerm;
    };
  };

export type Offer = { id: string; cadence: Cadence; cents: number; interval: 'month' | 'year' };
export type Binding = { subject: string; checkoutId: string; cadence: Cadence };

type VerifiedEvent = Extract<StripeOutcome, { kind: 'event' }>['event'];
type Coverage = Pick<VerifiedEvent, 'status' | 'paidThrough' | 'graceThrough' | 'stripeTerm'>;

export const ignored = { kind: 'ignored' } as const;
export const uuid = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

export function stripeId(value: unknown, prefix: string): string | null {
  const id = typeof value === 'object' && value !== null && 'id' in value ? value.id : value;
  if (typeof id !== 'string' || !id.startsWith(prefix) || id.length > 128) return null;
  return /^[A-Za-z0-9_]+$/.test(id.slice(prefix.length)) ? id : null;
}

export function metadataFor(binding: Binding) {
  return {
    mintea_connect: 'us_499_4999',
    mintea_subject: binding.subject,
    mintea_checkout: binding.checkoutId,
    mintea_cadence: binding.cadence,
  };
}

export function readBinding(metadata: Stripe.Metadata | null | undefined): Binding | null {
  if (
    metadata?.mintea_connect !== 'us_499_4999' || !uuid.test(metadata.mintea_subject ?? '') ||
    !uuid.test(metadata.mintea_checkout ?? '')
  ) return null;
  const cadence = metadata.mintea_cadence;
  if (cadence !== 'monthly' && cadence !== 'annual') return null;
  return { subject: metadata.mintea_subject, checkoutId: metadata.mintea_checkout, cadence };
}

export function priceMatches(price: Stripe.Price, offer: Offer, forSale = false): boolean {
  return price.id === offer.id && price.livemode === true && (!forSale || price.active === true) &&
    price.type === 'recurring' && price.billing_scheme === 'per_unit' && price.currency === 'usd' &&
    price.tax_behavior === 'exclusive' &&
    price.unit_amount === offer.cents && price.recurring?.interval === offer.interval &&
    price.recurring.interval_count === 1 && price.recurring.usage_type === 'licensed' &&
    price.recurring.trial_period_days == null;
}

export function checkoutBinding(session: Stripe.Checkout.Session): Binding | null {
  if (session.livemode !== true || session.mode !== 'subscription' || !stripeId(session.id, 'cs_live_')) return null;
  const binding = readBinding(session.metadata);
  return binding && session.client_reference_id === binding.checkoutId ? binding : null;
}

function isoSeconds(timestamp: number): string | null {
  if (!Number.isSafeInteger(timestamp) || timestamp <= 0 || timestamp > 253_402_300_799) return null;
  return new Date(timestamp * 1000).toISOString();
}

/** The originating purchase stays bound even when Stripe changes the current item. */
export function subscriptionIdentity(subscription: Stripe.Subscription) {
  const binding = readBinding(subscription.metadata);
  const customer = stripeId(subscription.customer, 'cus_');
  return binding && customer && subscription.livemode === true && subscription.test_clock === null &&
      stripeId(subscription.id, 'sub_') && isoSeconds(subscription.start_date)
    ? { binding, customer }
    : null;
}

function subscriptionItem(subscription: Stripe.Subscription, offer: Offer) {
  const item = subscription.items?.data[0];
  if (
    !item?.price || subscription.items.has_more || subscription.items.data.length !== 1 || item.quantity !== 1 ||
    !priceMatches(item.price, offer) ||
    !isoSeconds(item.current_period_start) || !isoSeconds(item.current_period_end) ||
    item.current_period_start < subscription.start_date || item.current_period_end <= item.current_period_start
  ) return null;
  return item;
}

export function invoiceSubscription(invoice: Stripe.Invoice) {
  return invoice.livemode === true && invoice.parent?.type === 'subscription_details'
    ? stripeId(invoice.parent.subscription_details?.subscription, 'sub_')
    : null;
}

function paidInvoiceTerm(
  invoice: Stripe.Invoice,
  subscription: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
  offer: Offer,
) {
  const line = invoice.lines?.data[0];
  const lineParent = line?.parent;
  const priceDetail = line?.pricing?.price_details;
  const taxCountry = invoice.customer_shipping?.address?.country ?? invoice.customer_address?.country;
  const taxes = invoice.total_taxes ?? [];
  const taxAmount = taxes.reduce((sum, { amount }) => sum + amount, 0);
  if (
    invoiceSubscription(invoice) !== subscription.id || invoice.status !== 'paid' ||
    stripeId(invoice.customer, 'cus_') !== stripeId(subscription.customer, 'cus_') ||
    invoice.test_clock !== null || invoice.collection_method !== 'charge_automatically' ||
    (invoice.billing_reason !== 'subscription_create' && invoice.billing_reason !== 'subscription_cycle') ||
    invoice.currency !== 'usd' || invoice.automatic_tax?.enabled !== true ||
    invoice.automatic_tax.status !== 'complete' ||
    taxCountry !== 'US' || (invoice.shipping_cost?.amount_total ?? 0) !== 0 ||
    invoice.subtotal !== offer.cents || invoice.total_excluding_tax !== offer.cents ||
    taxes.some(({ amount, tax_behavior }) => tax_behavior !== 'exclusive' || !Number.isSafeInteger(amount) || amount < 0) ||
    !Number.isSafeInteger(invoice.total) || invoice.total !== offer.cents + taxAmount ||
    invoice.amount_paid !== invoice.total || invoice.amount_due !== invoice.total ||
    invoice.amount_remaining !== 0 || invoice.discounts.length ||
    invoice.total_discount_amounts?.some(({ amount }) => amount !== 0) ||
    !line || invoice.lines.has_more || invoice.lines.data.length !== 1 || line.currency !== 'usd' ||
    line.quantity !== 1 ||
    stripeId(priceDetail?.price, 'price_') !== offer.id || lineParent?.type !== 'subscription_item_details' ||
    lineParent.subscription_item_details?.subscription !== subscription.id ||
    lineParent.subscription_item_details.subscription_item !== item.id ||
    lineParent.subscription_item_details.proration ||
    !isoSeconds(line.period.start) || !isoSeconds(line.period.end) || line.period.start < subscription.start_date ||
    line.period.end <= line.period.start || line.period.end > item.current_period_end
  ) return null;
  return { start: line.period.start, end: line.period.end };
}

async function verifiedCharge(client: Stripe, invoice: Stripe.Invoice): Promise<Stripe.Charge | null> {
  const payments = await client.invoicePayments.list({ invoice: invoice.id, status: 'paid', limit: 2 });
  const payment = payments.data[0];
  if (
    !payment || payments.has_more || payments.data.length !== 1 || payment.livemode !== true ||
    stripeId(payment.invoice, 'in_') !== invoice.id || payment.status !== 'paid' || payment.currency !== 'usd' ||
    payment.amount_paid !== invoice.total || payment.payment.type !== 'payment_intent'
  ) return null;
  const intentId = stripeId(payment.payment.payment_intent, 'pi_');
  if (!intentId) return null;
  const intent = await client.paymentIntents.retrieve(intentId);
  if (
    intent.id !== intentId || intent.livemode !== true || intent.status !== 'succeeded' || intent.currency !== 'usd' ||
    intent.amount_received !== invoice.total || stripeId(intent.customer, 'cus_') !== stripeId(invoice.customer, 'cus_')
  ) return null;
  const chargeId = stripeId(intent.latest_charge, 'ch_');
  if (!chargeId) return null;
  const charge = await client.charges.retrieve(chargeId);
  if (
    charge.id !== chargeId || charge.livemode !== true || charge.status !== 'succeeded' || charge.currency !== 'usd' ||
    charge.paid !== true || charge.captured !== true || charge.amount_captured !== invoice.total ||
    stripeId(charge.payment_intent, 'pi_') !== intentId ||
    stripeId(charge.customer, 'cus_') !== stripeId(invoice.customer, 'cus_') ||
    charge.payment_method_details?.type !== 'card'
  ) return null;
  return charge;
}

async function digestHex(value: string) {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

async function hasConfirmedRefund(client: Stripe, charge: Stripe.Charge) {
  // A charge aggregate does not prove that a Refund succeeded. Re-read the
  // exact charge's refunds even when a webhook reports a different state.
  const refunds = await client.refunds.list({ charge: charge.id, limit: 100 });
  const invalid = () => new Error('Could not verify Stripe refunds for the paid term.');
  if (refunds.has_more !== false) throw invalid();
  const ids = new Set<string>();
  let succeeded = 0;
  for (const refund of refunds.data) {
    const id = stripeId(refund.id, 're_');
    if (
      !id || ids.has(id) || refund.object !== 'refund' || stripeId(refund.charge, 'ch_') !== charge.id ||
      (refund.payment_intent != null && stripeId(refund.payment_intent, 'pi_') !== stripeId(charge.payment_intent, 'pi_')) ||
      (refund.customer != null && stripeId(refund.customer, 'cus_') !== stripeId(charge.customer, 'cus_')) ||
      refund.currency !== charge.currency || !Number.isSafeInteger(refund.amount) ||
      refund.amount <= 0 || refund.amount > charge.amount_captured
    ) throw invalid();
    ids.add(id);
    if (refund.status === 'succeeded') succeeded += refund.amount;
    else if (!['pending', 'requires_action', 'failed', 'canceled'].includes(refund.status ?? '')) throw invalid();
  }
  if (succeeded > charge.amount_captured) throw invalid();
  return succeeded > 0;
}

async function disputeState(client: Stripe, charge: Stripe.Charge) {
  // The charge flag describes whether it has been disputed. Require the
  // exact Stripe dispute's current disposition to restore the same payment.
  const disputes = await client.disputes.list({ charge: charge.id, limit: 2 });
  if (disputes.has_more === false && disputes.data.length === 0 && !charge.disputed) return 'none';
  const [dispute] = disputes.data;
  return disputes.has_more === false && disputes.data.length === 1 && dispute?.livemode === true &&
    stripeId(dispute.id, 'dp_') && stripeId(dispute.charge, 'ch_') === charge.id &&
    stripeId(dispute.payment_intent, 'pi_') === stripeId(charge.payment_intent, 'pi_') &&
    dispute.status === 'won' ? 'won' : 'unresolved';
}

function withoutCoverage(status: Coverage['status']): Coverage {
  return { status, paidThrough: null, graceThrough: null };
}

async function currentCoverage(
  client: Stripe,
  subscription: Stripe.Subscription,
  item: Stripe.SubscriptionItem,
  offer: Offer,
  verifiedAt: Date,
): Promise<Coverage> {
  if (subscription.status === 'incomplete' || subscription.status === 'trialing') return withoutCoverage('pending');
  const cancelled = subscription.status === 'canceled';
  if (subscription.status !== 'active' && subscription.status !== 'past_due' && !cancelled) {
    return withoutCoverage('lapsed');
  }
  if (
    subscription.collection_method !== 'charge_automatically' || subscription.automatic_tax?.enabled !== true ||
    subscription.currency !== 'usd' || subscription.trial_start !== null || subscription.discounts.length ||
    item.discounts.length || subscription.pause_collection !== null || subscription.schedule !== null
  ) return withoutCoverage('lapsed');
  const latestId = stripeId(subscription.latest_invoice, 'in_');
  if (!latestId) return withoutCoverage('lapsed');
  const latest = await client.invoices.retrieve(latestId);
  if (latest.id !== latestId || invoiceSubscription(latest) !== subscription.id) return withoutCoverage('lapsed');

  let invoice: Stripe.Invoice = latest;
  const late = subscription.status === 'past_due' || latest.status !== 'paid';
  if (latest.status !== 'paid') {
    // Preserve only the preceding paid term when a renewal payment is open.
    const prior = await client.invoices.list({ subscription: subscription.id, status: 'paid', limit: 1 });
    if (!prior.data[0]) return withoutCoverage('past_due');
    invoice = prior.data[0];
  }
  const term = paidInvoiceTerm(invoice, subscription, item, offer);
  if (!term) return withoutCoverage('lapsed');
  const charge = await verifiedCharge(client, invoice);
  if (!charge) return withoutCoverage('lapsed');
  const stripeTerm: StripePaymentTerm = { ...term, charge: await digestHex(charge.id), disputeWon: false };
  if (await hasConfirmedRefund(client, charge)) return { ...withoutCoverage('refunded'), stripeTerm };
  const dispute = await disputeState(client, charge);
  if (dispute === 'unresolved') return { ...withoutCoverage('revoked'), stripeTerm };
  if (cancelled) return withoutCoverage('lapsed');

  stripeTerm.disputeWon = dispute === 'won';
  const expires = subscription.cancel_at !== null ? Math.min(subscription.cancel_at, term.end) : term.end;
  const paidThrough = isoSeconds(expires);
  if (!paidThrough || expires <= subscription.start_date || expires * 1000 <= verifiedAt.valueOf()) {
    return withoutCoverage('lapsed');
  }
  if (late) return { status: 'past_due', paidThrough, graceThrough: paidThrough, stripeTerm };
  if (term.end !== item.current_period_end) return withoutCoverage('lapsed');
  return {
    stripeTerm,
    status: subscription.cancel_at_period_end || subscription.cancel_at !== null ? 'cancelling' : 'active',
    paidThrough,
    graceThrough: null,
  };
}

export async function subscriptionOutcome(
  client: Stripe,
  subscription: Stripe.Subscription,
  session: Stripe.Checkout.Session,
  offers: Record<Cadence, Offer>,
  verifiedAt: Date,
): Promise<StripeOutcome> {
  const identity = subscriptionIdentity(subscription);
  const checkout = checkoutBinding(session);
  if (
    !identity || !checkout || session.status !== 'complete' ||
    stripeId(session.subscription, 'sub_') !== subscription.id ||
    stripeId(session.customer, 'cus_') !== identity.customer || session.recovered_from !== null
  ) return ignored;
  const { binding } = identity;
  const offer = offers[binding.cadence];
  if (
    checkout.subject !== binding.subject || checkout.checkoutId !== binding.checkoutId ||
    checkout.cadence !== binding.cadence ||
    subscription.start_date < session.created || subscription.start_date >= session.expires_at ||
    subscription.start_date * 1000 > verifiedAt.valueOf()
  ) return ignored;
  const purchasedAt = isoSeconds(subscription.start_date);
  if (!purchasedAt) return ignored;
  const taxAmount = session.total_details?.amount_tax;
  const eligible = session.currency === 'usd' &&
    session.amount_subtotal === offer.cents && session.total_details?.amount_discount === 0 &&
    (session.total_details?.amount_shipping ?? 0) === 0 &&
    typeof taxAmount === 'number' && Number.isSafeInteger(taxAmount) && taxAmount >= 0 &&
    Number.isSafeInteger(session.amount_total) && session.amount_total === offer.cents + taxAmount &&
    session.collected_information?.shipping_details?.address.country === 'US' &&
    session.automatic_tax?.enabled === true && session.automatic_tax.status === 'complete';
  const item = subscriptionItem(subscription, offer);
  const providerClosed = subscription.status === 'canceled' || subscription.status === 'incomplete_expired';
  const ended = providerClosed || subscription.status === 'unpaid' || subscription.status === 'paused';
  if (!eligible && session.payment_status === 'paid' && !providerClosed) return ignored;
  // An unexpected renewal price cannot extend coverage. It also cannot hide
  // a definitive end reported for the exact previously bound purchase.
  if (!item && !ended) return ignored;
  const coverage = eligible && session.payment_status === 'paid' && item
    ? await currentCoverage(client, subscription, item, offer, verifiedAt)
    : withoutCoverage(
      ended ? 'lapsed' : 'pending',
    );
  const event = {
    source: 'stripe' as const,
    ...binding,
    lineage: subscription.id,
    purchasedAt,
    verifiedAt: verifiedAt.toISOString(),
    ...coverage,
    ...(providerClosed ? { providerClosed: true } : {}),
  };
  const eventId = 'stripe:v1:' + await digestHex(JSON.stringify(event));
  return { kind: 'event', event: { ...event, eventId } };
}
