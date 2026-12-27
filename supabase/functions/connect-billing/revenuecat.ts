import { timingSafeEqual } from 'node:crypto';
import { type Cadence, type Env, isUuid, prices, productIds, record, type Store, type StoreTermEvidence, type VerifiedEvent } from './verified.ts';

// The SDK identifies a store customer, never a household entitlement.
// https://www.revenuecat.com/docs/api-v2/customer/resources
// https://www.revenuecat.com/docs/api-v2/subscription-transactions
const stores = { apple: 'app_store', google: 'play_store' } as const;
const encoder = new TextEncoder();
const invalid = () => new Error('Could not verify the store record.');
const storeId = (id: unknown): id is string => typeof id === 'string' && /^sub[A-Za-z0-9_-]{1,240}$/.test(id);
const ms = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value) &&
  value > 0 && value < 8_640_000_000_000_000;
const date = (value: number) => new Date(value).toISOString();
type Notice = { source: Store; subject: string; refund: boolean; reversal?: boolean;
  transactionId: string | null; occurredAt?: number };
type Product = { cadence: Cadence; id: string };
type Config = { source: Store; project: string; app: string; token: string; products: Product[] };

function configured(get: Env, source: Store): Config | null {
  const project = get('MINTEA_RC_PROJECT');
  const app = get('MINTEA_RC_' + source.toUpperCase() + '_APP');
  const token = get('MINTEA_RC_READ_KEY');
  const products = (['monthly', 'annual'] as const).map(cadence => ({
    cadence, id: get('MINTEA_RC_' + source.toUpperCase() + '_' + cadence.toUpperCase() + '_PRODUCT') ?? '',
  }));
  if (!project || !/^proj[A-Za-z0-9_-]+$/.test(project) || !app || !/^app[A-Za-z0-9_-]+$/.test(app) ||
      !token || !/^sk_[A-Za-z0-9_-]{16,}$/.test(token) || products[0].id === products[1].id ||
      products.some(({ id }) => !/^prod[A-Za-z0-9_-]+$/.test(id))) return null;
  return { source, project, app, token, products };
}

function webhookSecret(get: Env) {
  const value = get('MINTEA_RC_WEBHOOK_SECRET');
  if (!value || !/^[\x21-\x7e]{32,256}$/.test(value) ||
    [get('MINTEA_RC_READ_KEY'), get('SUPABASE_SERVICE_ROLE_KEY'), get('SUPABASE_ANON_KEY'),
      get('MINTEA_STRIPE_SECRET_KEY'), get('MINTEA_STRIPE_WEBHOOK_SECRET')].includes(value)) return null;
  return value;
}

export function acceptsNotice(get: Env, header: string | null) {
  const key = webhookSecret(get);
  if (!key || !header) return false;
  const expected = encoder.encode('Bearer ' + key);
  const received = encoder.encode(header);
  return expected.length === received.length && timingSafeEqual(received, expected);
}

// Notifications only prompt a fresh server read. A forged customer ID,
// delayed renewal, SDK result or family transfer cannot create coverage.
export function storeNotice(get: Env, input: unknown): Notice | null {
  const event = record(record(input)?.event);
  if (!event || event.environment !== 'PRODUCTION' || event.is_family_share === true ||
      event.app_user_id !== event.original_app_user_id || !isUuid(event.app_user_id) ||
      typeof event.id !== 'string' || !event.id || event.type === 'TEST' || event.type === 'TRANSFER') return null;
  const source = event.store === 'APP_STORE' ? 'apple' : event.store === 'PLAY_STORE' ? 'google' : null;
  const config = source && configured(get, source);
  if (!config || !source || event.app_id !== config.app ||
      !config.products.some(product => event.product_id === productIds[source][product.cadence])) return null;
  const refund = event.type === 'CANCELLATION' && event.cancel_reason === 'CUSTOMER_SUPPORT';
  return { source, subject: event.app_user_id, refund,
    transactionId: typeof event.transaction_id === 'string' ? event.transaction_id : null,
    ...(source === 'apple' && event.type === 'REFUND_REVERSED' ? { reversal: true } : {}),
    ...((refund || event.type === 'REFUND_REVERSED') && ms(event.event_timestamp_ms) ? { occurredAt: event.event_timestamp_ms } : {}),
  };
}

async function storeCharge(id: string) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(id));
  return Array.from(new Uint8Array(digest), byte => byte.toString(16).padStart(2, '0')).join('');
}

export type StoreVerifier = {
  available: (source: Store) => boolean;
  verify: (subject: string, source: Store, notice?: Notice) => Promise<VerifiedEvent | null>;
};

export function storeVerifier(get: Env, transport: typeof fetch = fetch, now: () => number = Date.now): StoreVerifier {
  async function list(config: Config, path: string, signal: AbortSignal) {
    // Never follow a URL supplied by a webhook or a pagination response.
    const url = 'https://api.revenuecat.com/v2/projects/' + config.project + '/' + path;
    const response = await transport(url, {
      method: 'GET', signal, redirect: 'error', headers: { Authorization: 'Bearer ' + config.token, Accept: 'application/json' },
    });
    if (!response.ok) { await response.body?.cancel(); throw invalid(); }
    const result = record(await response.json());
    if (!result || result.object !== 'list' || !Array.isArray(result.items) || result.items.length > 100) throw invalid();
    // V2 represents the last page by either omitting next_page or returning null.
    return { rows: result.items.map(record), complete: result.next_page == null };
  }

  return {
    available(source) { return Boolean(configured(get, source) && webhookSecret(get)); },
    async verify(subject, source, notice) {
      const config = configured(get, source);
      if (!config || !isUuid(subject) || (notice && (notice.subject !== subject || notice.source !== source))) throw invalid();
      const verified = now();
      const signal = AbortSignal.timeout(8000);
      const collection = await list(config, 'customers/' + subject + '/subscriptions?environment=production&limit=100', signal);
      if (!collection.complete) throw invalid();
      const matches = collection.rows.flatMap(row => {
        if (!row || row.object !== 'subscription' || row.environment !== 'production' || row.store !== stores[source] ||
            row.customer_id !== subject || row.original_customer_id !== subject || row.ownership !== 'purchased') return [];
        const product = config.products.find(p => p.id === row.product_id);
        return product ? [{ row, product }] : [];
      });
      // The pilot has one subscription group. Multiple apparent current
      // subscriptions require reconciliation before any new grant.
      if (matches.filter(({ row }) => row.gives_access === true).length > 1) throw invalid();
      const selected = matches.sort((a, b) => Number(b.row.gives_access === true) - Number(a.row.gives_access === true) ||
        Number(b.row.starts_at) - Number(a.row.starts_at))[0];
      if (!selected) return null;
      const { row, product: { cadence } } = selected;
      const { starts_at: started, current_period_starts_at: period, id: subscription,
        store_subscription_identifier: transactionId } = row;
      if (!storeId(subscription) || !ms(started) || started > verified || !ms(period) || period < started ||
        period > verified || typeof transactionId !== 'string' || !transactionId ||
        typeof row.gives_access !== 'boolean' || typeof row.pending_payment !== 'boolean') throw invalid();

      const signalAt = notice?.occurredAt;
      const exactNotice = notice?.transactionId === transactionId;
      const refunded = notice?.refund && exactNotice;
      const reversed = source === 'apple' && notice?.reversal && exactNotice;
      if (notice?.reversal && (!reversed || !ms(signalAt) || signalAt > verified || row.gives_access !== true)) throw invalid();
      const storeTerm: StoreTermEvidence = { app: config.app, transaction: await storeCharge(transactionId) };
      if (ms(signalAt) && signalAt <= verified && (refunded || reversed)) {
        storeTerm.signal = reversed ? 'reversal' : 'refund';
        storeTerm.signalAt = signalAt;
      }
      const snapshot = (status: VerifiedEvent['status'], paidThrough: string | null, graceThrough: string | null = null): VerifiedEvent => ({
        source, subject, checkoutId: null, cadence, status, paidThrough, graceThrough,
        // The store identifier is the latest transaction, not the RevenueCat lineage.
        lineage: subscription, eventId: 'rc:' + crypto.randomUUID(),
        purchasedAt: date(started), verifiedAt: date(verified),
        ...(paidThrough === null ? {} : { storePeriodStart: date(period) }),
        storeTerm,
      });
      if (row.gives_access === false) {
        if (row.status === 'expired') {
          // A later expiry cannot close an earlier approval, pause or retry.
          // A historical switch may be ignored only after the ledger proves
          // that this exact checkout already retired that store lineage.
          const expired = snapshot(refunded ? 'refunded' : 'lapsed', null);
          const prior: string[] = [];
          for (const { row: other } of matches) {
            if (other.gives_access !== false || other.status !== 'expired' || other.pending_payment !== false) {
              return expired;
            }
            if (other.auto_renewal_status === 'will_not_renew') continue;
            if (other.auto_renewal_status !== 'will_change_product' || !storeId(other.id) || other.id === subscription ||
                !ms(other.current_period_ends_at) || other.current_period_ends_at > started) return expired;
            prior.push(other.id);
          }
          return prior.length ? { ...expired, checkRetiredLineages: prior } : { ...expired, providerClosed: true };
        }
        if (row.status === 'incomplete' && row.pending_payment) return snapshot('pending', null);
        if (row.status === 'paused' || row.status === 'in_billing_retry' ||
          row.status === 'incomplete') return snapshot('lapsed', null);
        throw invalid();
      }
      if (refunded) throw invalid(); // Retry after RevenueCat's state has settled.
      // Billing country is optional and nullable in V2. The separately
      // approved US-only catalog still requires the exact store, product,
      // original purchasing customer, and captured USD transaction below.
      if ((row.country != null && row.country !== 'US') ||
        !['active', 'in_grace_period'].includes(String(row.status))) throw invalid();
      const transactions = await list(config,
        'subscriptions/' + subscription + '/transactions?sort=purchased_at&direction=desc&limit=10', signal);
      // Subscription and transaction reads may straddle a renewal. Don't
      // accept a stale match or pick one of two conflicting copies by order.
      const current = transactions.rows.filter(t => t?.id === transactionId);
      const latest = current[0];
      if (current.length !== 1 || latest?.object !== 'subscription_transaction' ||
          transactions.rows.some(t => t !== latest &&
            (t?.object !== 'subscription_transaction' || !ms(t.purchased_at) || t.purchased_at >= period))) throw invalid();
      const paid = record(latest?.revenue_in_local_currency);
      if (latest.product_store_identifier !== productIds[source][cadence] || latest.purchased_at !== period ||
          !paid || paid.currency !== 'USD' || paid.gross !== prices[cadence] / 100 ||
          !ms(latest.expiration_date) || latest.expiration_date <= period ||
          latest.expiration_date - period < (cadence === 'monthly' ? 27 : 364) * 86_400_000 ||
          latest.expiration_date - period > (cadence === 'monthly' ? 33 : 368) * 86_400_000) throw invalid();
      const expiry = latest.expiration_date;
      const pending = record(row.pending_changes);
      const pendingProduct = record(pending?.product);
      if (row.status === 'active' && row.auto_renewal_status === 'will_change_product' && pendingProduct &&
          pendingProduct.app_id === config.app && pendingProduct.type === 'subscription' &&
          (pending?.current_period_starts_at == null || pending.current_period_starts_at === expiry)) {
        const next = config.products.find(candidate => candidate.id === pendingProduct.id && candidate.cadence !== cadence &&
          productIds[source][candidate.cadence] === pendingProduct.store_identifier);
        if (next) storeTerm.nextCadence = next.cadence;
      }
      // The database additionally requires the predecessor's previously verified
      // scheduled product change. Current adjacency alone cannot reassign access.
      const predecessors = matches.filter(candidate => candidate.product.cadence !== cadence &&
        storeId(candidate.row.id) && candidate.row.id !== subscription &&
        ms(candidate.row.starts_at) && candidate.row.starts_at < started &&
        candidate.row.status === 'expired' && candidate.row.gives_access === false &&
        candidate.row.pending_payment === false && candidate.row.current_period_ends_at === started &&
        (candidate.row.auto_renewal_status === 'will_change_product' || candidate.row.auto_renewal_status === 'will_not_renew'));
      if (predecessors.length === 1) storeTerm.predecessor = predecessors[0].row.id as string;
      if (row.status === 'in_grace_period') {
        // The transaction's effective expiry is optional. An explicit
        // grace state can instead carry its end in the live subscription.
        const grace = latest.effective_expiration_date ?? row.current_period_ends_at;
        if (!ms(grace) || grace < expiry || grace <= verified || grace > expiry + 90 * 86_400_000 ||
          (row.current_period_ends_at !== expiry && row.current_period_ends_at !== grace)) throw invalid();
        return snapshot('past_due', date(expiry), date(grace));
      }
      if (row.pending_payment || expiry !== row.current_period_ends_at || expiry <= verified ||
        (latest.effective_expiration_date != null &&
          (!ms(latest.effective_expiration_date) || latest.effective_expiration_date < expiry))) throw invalid();
      switch (row.auto_renewal_status) {
        case 'will_renew':
        case 'has_already_renewed':
        case 'will_change_product':
          return snapshot('active', date(expiry));
        case 'will_not_renew':
        case 'will_pause':
        case 'requires_price_increase_consent':
          return snapshot('cancelling', date(expiry));
        default:
          throw invalid();
      }
    },
  };
}
