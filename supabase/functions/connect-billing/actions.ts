import { HttpError, json, readJson } from '../_shared/http.ts';
import { permitsPaidPlaidEnrollment } from '../_shared/plaidEnrollment.ts';
import type { StripeAdapter } from './stripe.ts';
import type { StoreVerifier } from './revenuecat.ts';
import { type BillingDatabase, persistEvent, settleStripe, unavailable } from './repository.ts';
import { type Cadence, type Env, isUuid, prices, record, type Source, type VerifiedEvent } from './verified.ts';

type Scope = { p_user_id: string; p_household_id: string; p_session_id: string; p_aal: string };
type Service = { scope: Scope; db: BillingDatabase; get: Env; stripe: StripeAdapter | null; stores: StoreVerifier; salesOpen?: boolean };
type Plan = {
  status: VerifiedEvent['status'] | 'free' | 'checkout_pending';
  checkout_available: boolean;
  is_billing_owner: boolean;
  purchase_source: Source | null;
  cadence: Cadence | null;
  coverage_ends_at: string | null;
  provider_open: boolean;
};
type Owner = { billing_subject: string; source_reference: string | null };
type Checkout = { billing_subject: string; checkout_id: string; expires_at: string };
type Pending = Checkout & { stripe_session: string | null; can_resume: boolean; source: Source; cadence: Cadence };
type Restore = { billing_subject: string; restore_id: string; expires_at: string };
type Quota = { status: string; resets_at: string };

function privateReply(body: Record<string, unknown>, status = 200) {
  const res = json(body, status);
  res.headers.set('Cache-Control', 'private, no-store');
  return res;
}
const conflict = () => new HttpError(409, 'Check the current plan before continuing.');
const canonicalTime = (value: string) => new Date(value).toISOString();
const pendingStatus = (plan: Plan) => plan.status === 'checkout_pending' || plan.status === 'pending';

// Coalesce storefront reads across households in one worker. Never use
// this short display cache as approval to start or resume a purchase.
const storefronts = new WeakMap<StripeAdapter, { until: number; valid: Promise<boolean> }>();
function verifiedDisplayPrice(stripe: StripeAdapter) {
  const cached = storefronts.get(stripe);
  if (cached && cached.until > Date.now()) return cached.valid;
  const valid = stripe.verifyPrices().catch(() => false);
  storefronts.set(stripe, { until: Date.now() + 60_000, valid });
  return valid;
}

export async function billingAction(req: Request, service: Service): Promise<Response> {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST.');
  const { scope, db, get, stripe, stores, salesOpen = false } = service;
  const input = record(await readJson(req));
  const action = input?.action;
  const source = input?.source;
  const cadence = input?.cadence;
  const fields = ['action', 'householdId', 'source',
    ...(action === 'checkout' ? ['cadence', 'confirmed'] : []),
    ...(action === 'confirm' ? ['restoreId'] : []),
    ...(action === 'resume' ? ['confirmed'] : [])];
  if (!input || input.householdId !== scope.p_household_id || Object.keys(input).some(key => !fields.includes(key)) ||
      (source !== 'stripe' && source !== 'apple' && source !== 'google') ||
      (action !== 'status' && action !== 'checkout' && action !== 'resume' && action !== 'confirm' &&
        action !== 'manage' && action !== 'restore') ||
      (input.restoreId !== undefined && (!isUuid(input.restoreId) || source === 'stripe')) ||
      (action === 'checkout' && (input.confirmed !== true || (cadence !== 'monthly' && cadence !== 'annual'))) ||
      (action === 'resume' && (input.confirmed !== true || source !== 'stripe'))) {
    throw new HttpError(400, 'Review the plan for this household.');
  }
  if (!salesOpen && (action === 'checkout' || action === 'resume')) {
    return privateReply({ error: 'New Connect purchases are paused. You can still manage or restore an existing subscription.' }, 503);
  }
  const ownerArgs = { ...scope, p_source: source };
  const read = async () => {
    const result = await db.one<Plan>('read_connect_billing', scope);
    if (!result) throw unavailable();
    return result;
  };
  const pending = () => db.one<Pending>('read_connect_pending_checkout', scope);
  const owner = () => db.one<Owner>('read_connect_billing_owner', ownerArgs);
  const providerReady = source === 'stripe' ? Boolean(stripe) : stores.available(source);
  const model = salesOpen ? get('MINTEA_CONNECT_COST_MODEL') : undefined;
  const sales = async () => {
    return Boolean(salesOpen && providerReady && get('MINTEA_CONNECT_' + source.toUpperCase() + '_SALES') === 'true' &&
      permitsPaidPlaidEnrollment('production', get) && model && /^[0-9a-f]{64}$/.test(model) &&
      await db.check('connect_sales_funded', { ...scope, p_model: model }));
  };

  async function display(plan: Plan) {
    const waiting = pendingStatus(plan);
    const open = waiting ? await pending() : null;
    const payer = waiting ? !!open : plan.is_billing_owner;
    const origin = payer ? (open?.source ?? plan.purchase_source) : null;
    const same = payer && source === origin;
    const eligible = !waiting && plan.checkout_available && await sales();
    const native = source !== 'stripe';
    const readAccount = waiting ? native && same : eligible || same || (native && !plan.coverage_ends_at);
    const account = providerReady && readAccount ? await owner() : null;
    const canRestore = native && account !== null && (waiting
      ? open?.billing_subject === account.billing_subject
      : !plan.coverage_ends_at || same);
    const canManage = Boolean(!waiting && plan.provider_open && same && (native || account?.source_reference));
    const available = Boolean(eligible && account && (native || (stripe && await verifiedDisplayPrice(stripe))));
    const quota = plan.coverage_ends_at ? await db.one<Quota>('read_connect_balance_quota', scope) : null;
    // Never disclose a payment customer, checkout ID, bank, payer identity
    // or store source to other household members.
    return privateReply({
      status: plan.status, available, isBillingOwner: payer, source: origin,
      term: payer ? (open?.cadence ?? (waiting ? null : plan.cadence)) : null,
      endsAt: plan.coverage_ends_at && canonicalTime(plan.coverage_ends_at),
      canRestore, canManage,
      canResume: Boolean(source === 'stripe' && same && open?.can_resume && await sales() &&
        (open.stripe_session || Date.parse(open.expires_at) > Date.now() + 31 * 60_000)),
      ...(available && native && account ? { subject: account.billing_subject } : {}),
      ...(available ? { prices: { ...prices, currency: 'USD' } } : {}),
      // Store cadence describes paid coverage. The store shows the next charge.
      ...(origin === 'stripe' && plan.status === 'active' && plan.coverage_ends_at && plan.cadence
        ? { renewalAmountCents: prices[plan.cadence] } : {}),
      ...(quota ? { balanceStatus: quota.status === 'available' || quota.status === 'used' || quota.status === 'in_progress'
        ? quota.status : 'unavailable', balanceResetAt: canonicalTime(quota.resets_at) } : {}),
    });
  }

  const plan = await read();
  if (action === 'status') return display(plan);
  // Opening the native subscriptions screen needs no RevenueCat request.
  // Keep cancellation reachable during a verifier outage or a sales pause.
  if (action === 'manage' && source !== 'stripe') {
    if (!plan.is_billing_owner || !plan.provider_open || pendingStatus(plan) || plan.purchase_source !== source) throw conflict();
    return privateReply({ source });
  }
  if (!providerReady) throw conflict();
  const waitingToRestore = action === 'restore' && pendingStatus(plan);
  const restoreCheckout = waitingToRestore ? await pending() : null;
  if (action === 'restore' && (source === 'stripe' || (waitingToRestore
    ? restoreCheckout?.source !== source
    : plan.coverage_ends_at && (!plan.is_billing_owner || plan.purchase_source !== source)))) throw conflict();
  if (!await db.check('reserve_connect_billing_request', { ...scope, p_action: action })) {
    throw new HttpError(429, 'Wait a moment, then check the plan status.');
  }

  if (action === 'checkout' || action === 'resume') {
    if (!await sales()) throw conflict();
    const previous = action === 'resume' ? await pending() : null;
    if (action === 'resume' && (!previous?.can_resume || previous.source !== 'stripe')) throw conflict();
    if (action === 'checkout' && (!plan.checkout_available || (stripe && source === 'stripe' && !await stripe.verifyPrices()))) {
      throw conflict();
    }
    const term = previous?.cadence ?? cadence;
    if (term !== 'monthly' && term !== 'annual') throw conflict();
    const grant = previous ?? await db.one<Checkout>('begin_connect_checkout', { ...ownerArgs, p_cadence: term, p_model: model });
    if (!grant || !isUuid(grant.billing_subject) || !isUuid(grant.checkout_id)) throw conflict();
    // The idempotency key for a lost initial hosted response is this same
    // checkout ID. Never create a replacement while a payment is uncertain.
    const binding = { subject: grant.billing_subject, checkoutId: grant.checkout_id, cadence: term } as const;
    let destination: string | undefined;
    if (source === 'stripe') {
      if (!stripe) throw conflict();
      if (previous?.stripe_session) {
        destination = await stripe.resume({ ...binding, sessionId: previous.stripe_session });
      } else {
        const hosted = await stripe.checkout({ ...binding, expiresAt: grant.expires_at });
        if (!await db.check('record_connect_stripe_session', {
          p_billing_subject: grant.billing_subject, p_checkout_id: grant.checkout_id, p_stripe_session: hosted.id, p_expired: false,
        })) throw conflict();
        destination = hosted.url;
      }
    }
    const live = await pending();
    if (!live?.can_resume || live.checkout_id !== grant.checkout_id || live.billing_subject !== grant.billing_subject ||
        live.source !== source || live.cadence !== term || !await sales()) throw conflict();
    return privateReply({ expiresAt: canonicalTime(grant.expires_at),
      ...(destination ? { url: destination } : { subject: grant.billing_subject }) });
  }

  const account = await owner();
  if (!account || !isUuid(account.billing_subject)) throw conflict();
  const subject = account.billing_subject;
  if (action === 'manage') {
    if (!plan.is_billing_owner || !plan.provider_open || pendingStatus(plan) || plan.purchase_source !== source) throw conflict();
    if (source !== 'stripe' || !stripe || !account.source_reference) throw conflict();
    const url = await stripe.manage({ subject, subscriptionId: account.source_reference });
    const live = await owner();
    if (live?.billing_subject !== subject || live.source_reference !== account.source_reference) throw conflict();
    return privateReply({ url });
  }
  if (action === 'restore') {
    if (restoreCheckout && restoreCheckout.billing_subject !== subject) throw conflict();
    const restore = await db.one<Restore>('begin_connect_restore', ownerArgs);
    if (!restore || restore.billing_subject !== subject || !isUuid(restore.restore_id)) throw conflict();
    return privateReply({ subject, restoreId: restore.restore_id, expiresAt: canonicalTime(restore.expires_at) });
  }
  const open = pendingStatus(plan) ? await pending() : null;
  if (open && open.source !== source) throw conflict();
  if (source === 'stripe') {
    if (!stripe) throw conflict();
    if (open?.stripe_session) {
      await settleStripe(db, await stripe.inspect({ subject, checkoutId: open.checkout_id, sessionId: open.stripe_session }));
    } else if (open) {
      const recovered = await stripe.recover({
        subject, checkoutId: open.checkout_id, cadence: open.cadence, expiresAt: open.expires_at,
      });
      if (recovered) {
        if (recovered.outcome.kind === 'ignored') {
          if (!await db.check('record_connect_stripe_session', {
            p_billing_subject: subject, p_checkout_id: open.checkout_id, p_stripe_session: recovered.sessionId, p_expired: false,
          })) throw unavailable();
        } else await settleStripe(db, recovered.outcome);
      }
    } else if (account.source_reference) {
      const outcome = await stripe.reconcile({ subject, subscriptionId: account.source_reference });
      if (outcome.kind === 'ignored') throw unavailable();
      await settleStripe(db, outcome);
    }
  } else {
    const event = await stores.verify(subject, source);
    if (!event && plan.provider_open && !open && plan.purchase_source === source) throw unavailable();
    if (event) {
      if (event.subject !== subject || event.source !== source) throw conflict();
      await persistEvent(db, event, isUuid(input.restoreId) ? input.restoreId : undefined);
    }
  }
  return display(await read());
}
