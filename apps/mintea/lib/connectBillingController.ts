import type { ConnectSession } from './connectSession';
import type { ConnectBillingView, ConnectTerm, ConnectOffer } from './connectBillingView';
import type { StorePurchaseResult } from './connectStoreTypes';

type Source = NonNullable<ConnectBillingView['source']>;
type Action = NonNullable<ConnectBillingView['action']>;
type Data = Record<string, unknown>;
type BrowserAction = 'checkout' | 'manage';
type RefreshMode = 'passive' | 'explicit' | 'statusOnly';
type BillingPlatform = {
  source: Source;
  configured: boolean;
  verify: (subject: string, current: () => boolean) => Promise<boolean>;
  buy: (subject: string, term: ConnectTerm, current: () => boolean) => Promise<StorePurchaseResult>;
  restore: (subject: string, current: () => boolean) => Promise<void>;
  manage: (current: () => boolean) => Promise<void>;
  open: (url: string) => void;
};
const amounts = { monthly: 499, annual: 4999 };
const offer: ConnectOffer = {
  monthly: { id: 'connect-monthly', amountCents: amounts.monthly, currency: 'USD' },
  annual: { id: 'connect-annual', amountCents: amounts.annual, currency: 'USD' },
};
const id = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);
function object(value: unknown): Data {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid plan response.');
  return value as Data;
}
function future(value: unknown): value is string {
  return typeof value === 'string' && Date.parse(value) > Date.now() && new Date(value).toISOString() === value;
}
function billingSource(value: unknown): Source | undefined {
  return value === 'stripe' || value === 'apple' || value === 'google' ? value : undefined;
}

// Hosted links contain short-lived capabilities. They never enter state,
// navigation params, the query cache, diagnostics, or cross-platform builds.
export function hostedDestination(value: unknown, action: BrowserAction): string {
  const invalid = () => new Error('Could not verify the hosted billing destination.');
  if (typeof value !== 'string' || value.length > 8192 || /[\x00-\x20\\]/.test(value)) throw invalid();
  const url = new URL(value);
  const valid = action === 'checkout'
    ? url.origin === 'https://checkout.stripe.com' && /^\/c\/pay\/cs_live_[A-Za-z0-9_]+$/.test(url.pathname)
    : url.origin === 'https://billing.stripe.com' && /^\/p\/session\/[A-Za-z0-9_-]+$/.test(url.pathname);
  if (!valid || url.username || url.password || url.href !== value) throw invalid();
  return url.href;
}

function paidView(data: Data, owner: boolean, term?: ConnectTerm): ConnectBillingView {
  if (!future(data.endsAt)) throw new Error('Verify the end of coverage.');
  const state = data.status === 'past_due' ? { kind: 'grace' as const, term, accessEndsAt: data.endsAt }
    : { kind: data.status === 'active' ? 'active' as const : 'cancelled' as const, term, periodEndsAt: data.endsAt };
  const view: ConnectBillingView = { state, isBillingOwner: owner, source: owner ? billingSource(data.source) : undefined };
  if (owner && term && data.renewalAmountCents === amounts[term]) view.renewalAmountCents = data.renewalAmountCents;
  if (future(data.balanceResetAt)) {
    view.balanceResetAt = data.balanceResetAt;
    if (data.balanceStatus === 'used') view.remainingBalanceChecks = 0;
    else if (data.balanceStatus === 'available') view.remainingBalanceChecks = 1;
    else view.balanceStatus = data.balanceStatus === 'in_progress' ? 'in_progress' : 'unavailable';
  }
  return view;
}

export function connectBillingController(session: ConnectSession, platform: BillingPlatform) {
  const { source } = platform;
  const web = source === 'stripe';
  const listeners = new Set<() => void>();
  let version = 0;
  let active = false;
  let running = false;
  let refreshQueued = false;
  let verifiedOfferSubject: string | undefined;
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let view: ConnectBillingView = { state: { kind: 'loading' } };

  function publish(next: ConnectBillingView) {
    if (!active) return;
    clearTimeout(expiry);
    view = next;
    const state = next.state;
    const horizon = ['active', 'cancelled', 'grace'].includes(state.kind)
      ? Math.min(Date.parse('periodEndsAt' in state ? state.periodEndsAt : 'accessEndsAt' in state ? state.accessEndsAt : ''),
        next.balanceResetAt ? Date.parse(next.balanceResetAt) : Infinity) : Infinity;
    if (!next.action && !next.stale && Number.isFinite(horizon)) {
      expiry = setTimeout(() => {
        if (active && view === next) void perform('refresh');
      }, Math.min(Math.max(50, horizon - Date.now() + 50), 2_147_000_000));
    }
    for (const fn of listeners) fn();
  }

  function showFailure(previous: ConnectBillingView, action: Action) {
    verifiedOfferSubject = undefined;
    const waiting = action === 'checkout' || action === 'resume' || previous.state.kind === 'pending';
    const fallback: ConnectBillingView = {
      state: waiting ? { kind: 'pending' } : { kind: 'unavailable' },
      feedback: { kind: 'error', message: waiting
        ? 'Check the plan before starting another purchase. Free features stay available.'
        : 'Couldn’t confirm the plan. You can still use Mintea Free.' },
      refresh: () => { if (view === fallback) void perform('refresh'); },
    };
    publish(fallback);
  }

  async function renderStatus(data: Data, live: () => boolean, feedback?: ConnectBillingView['feedback'],
    statusOnly = false) {
    const owner = data.isBillingOwner === true;
    const origin = owner ? billingSource(data.source) : undefined;
    const term = data.term === 'annual' || data.term === 'monthly' ? data.term : undefined;
    let next: ConnectBillingView;
    let nextOfferSubject: string | undefined;
    const act = (action: Action, cadence?: ConnectTerm, subject?: string) => {
      if (view === next && !running && session.visible()) void perform(action, cadence, subject);
    };
    if (data.status === 'pending' || data.status === 'checkout_pending') {
      next = { state: { kind: 'pending', term }, source: origin, isBillingOwner: owner };
      if (web && origin === source && data.canResume === true) next.resume = () => act('resume');
    } else if (data.status === 'active' || data.status === 'cancelling' || data.status === 'past_due') {
      if (owner && !term) throw new Error('Missing plan term.');
      next = paidView(data, owner, owner ? term : undefined);
      if (origin === source && data.canManage === true) next.manage = () => act('manage');
    } else if (data.status === 'free' || data.status === 'lapsed' || data.status === 'refunded' || data.status === 'revoked') {
      const available = data.available === true;
      const subject = id(data.subject) ? data.subject : undefined;
      let verified = false;
      if (available && platform.configured) {
        try {
          const price = object(data.prices);
          verified = price.currency === 'USD' && price.monthly === amounts.monthly && price.annual === amounts.annual &&
            (web || (subject !== undefined && (statusOnly ? subject === verifiedOfferSubject
              : await platform.verify(subject, () => live() && session.visible()))));
        } catch {
          // Catalog verification controls checkout. The server authorizes recovery separately.
        }
      }
      if (available && !verified) {
        feedback ??= { kind: 'error', message: 'Couldn’t verify current Connect prices.' };
      }
      if (verified) {
        nextOfferSubject = subject;
        next = { state: { kind: 'available', offer }, source,
          checkout: sku => {
            const term = sku === offer.monthly.id ? 'monthly' : sku === offer.annual.id ? 'annual' : undefined;
            if (term) act('checkout', term, subject);
          },
        };
      } else if (data.status === 'free') {
        const canRestore = !web && platform.configured && data.canRestore === true;
        next = { state: { kind: available ? 'unavailable' : canRestore ? 'free' : 'off' }, source };
      } else {
        next = { state: { kind: 'ended', reason: data.status }, isBillingOwner: owner, source: origin ?? source };
        if (origin === source && data.canManage === true) next.manage = () => act('manage');
      }
    } else throw new Error('Unknown plan.');
    if (!live()) return;
    verifiedOfferSubject = nextOfferSubject;
    if (!web && data.canRestore === true && platform.configured && next.source === source &&
        (owner || data.status === 'free' || next.state.kind === 'available')) {
      next.restore = () => act('restore');
    }
    next.refresh = () => {
      if (view === next && !running && session.visible()) void perform('refresh', undefined, undefined, 'explicit');
    };
    next.feedback = feedback ?? (statusOnly && next.state.kind === view.state.kind ? view.feedback : undefined);
    publish(next);
  }

  async function perform(action: Action, term?: ConnectTerm, expectedSubject?: string,
    refreshMode: RefreshMode = 'passive') {
    if (running || !active || !session.current()) return;
    const operation = ++version;
    const live = () => active && operation === version && session.current();
    const consent = () => live() && session.visible();
    const previous = view;
    const request = async (name: string, extra: Data = {}, guard?: () => boolean) =>
      object(await session.send('connect-billing', { action: name, source, ...extra }, guard));
    running = true;
    const statusOnly = refreshMode === 'statusOnly';
    if (previous.state.kind !== 'loading') publish({ ...previous, action, feedback: statusOnly ? previous.feedback : undefined });
    try {
      let data: Data;
      let note: ConnectBillingView['feedback'];
      if (action === 'checkout' || action === 'resume') {
        const grant = await request(action, { confirmed: true, ...(term ? { cadence: term } : {}) }, consent);
        const allowed = () => consent() && future(grant.expiresAt);
        if (!allowed()) throw new Error('Checkout expired.');
        if (web) {
          platform.open(hostedDestination(grant.url, 'checkout'));
          // The redirect can be canceled or restored by the browser.
          data = await request('status');
        } else {
          if (!term || !id(grant.subject) || grant.subject !== expectedSubject || action === 'resume') throw new Error('Checkout changed.');
          const result = await platform.buy(grant.subject, term, allowed);
          if (!live()) return;
          data = await request('confirm');
          if (result === 'cancelled' && data.status === 'checkout_pending') note = { kind: 'info',
            message: 'The store closed. Check the payment status before another purchase.' };
        }
      } else if (action === 'restore') {
        if (web) throw new Error('Restore is only available in the original store.');
        const grant = await request('restore', {}, consent);
        const allowed = () => consent() && future(grant.expiresAt);
        if (!id(grant.restoreId) || !id(grant.subject) || !allowed()) throw new Error('Restore expired.');
        await platform.restore(grant.subject, allowed);
        if (!live()) return;
        data = await request('confirm', { restoreId: grant.restoreId });
        if (data.status === 'free') note = { kind: 'info', message: 'No verified purchase was found for this household.' };
      } else if (action === 'manage') {
        const target = await request('manage', {}, consent);
        if (!consent()) throw new Error('Billing session changed.');
        if (web) platform.open(hostedDestination(target.url, 'manage'));
        else if (target.source === source) await platform.manage(consent);
        else throw new Error('Check the original store.');
        if (!live()) return;
        data = await request('status');
      } else {
        data = await request('status');
        const pending = data.status === 'checkout_pending' || data.status === 'pending';
        if ((refreshMode === 'explicit' || (refreshMode === 'passive' && pending)) &&
          data.isBillingOwner === true && data.source === source && live() && session.visible()) {
          // A missing notification may leave a renewal or cancellation stale.
          // Passive refreshes of paid plans stay local to Mintea.
          try { data = await request('confirm', {}, consent); }
          catch {
            note = { kind: 'error', message: 'Couldn’t reach your billing provider. Check again in a moment or review your subscription with the provider.' };
            data = { ...data, renewalAmountCents: undefined };
          }
        }
      }
      if (live()) await renderStatus(data, live, note, statusOnly);
    } catch {
      if (live()) {
        if (statusOnly && previous.state.kind !== 'loading') publish(previous);
        else showFailure(previous, action);
      }
    } finally {
      if (operation === version) {
        running = false;
        // A foreground event can race this result. Read the ledger again without repeating provider work.
        if (refreshQueued) {
          refreshQueued = false;
          if (session.visible()) void perform('refresh', undefined, undefined, 'statusOnly');
        }
      }
    }
  }

  return {
    read: () => view,
    refresh() {
      if (!active || !session.visible()) return;
      if (running) refreshQueued = true;
      else void perform('refresh');
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      if (!active) { active = true; void perform('refresh'); }
      return () => {
        listeners.delete(listener);
        if (!listeners.size) {
          active = false;
          running = false;
          refreshQueued = false;
          verifiedOfferSubject = undefined;
          version++;
          clearTimeout(expiry);
        }
      };
    },
  };
}
