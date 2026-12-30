/**
 * Plaid transaction and balance sync primitives.
 *
 * Webhooks and ordinary Production refreshes use cached balances. The live
 * helper is used by Sandbox refreshes. Its Production path is reserved for a
 * future request that explicitly authorizes the live call and requires a
 * monthly reservation before dispatch.
 */
import {
  isAssetAccount,
  mapAccountType,
  plaid,
  PlaidApiError,
  toCents,
  type PlaidAccount,
  type TransactionsSyncResponse,
} from './plaid.ts';
import {
  plaidAccountOptions, PlaidAutomationPaused, type PlaidDispatch, plaidPermissionDispatch, scopedPlaidAccounts,
} from './plaidAutomation.ts';
import { collectPlaidTransactionDelta } from './plaidTransactionDelta.ts';
import { hasPaymentCardNumber } from './paymentCardNumber.mjs';
import { plaidAccountLabels } from './plaidLabels.ts';
import { plaidTransactionCurrency } from './plaidTransactionCurrency.ts';
import { isPermanentPlaidCoverageError } from './plaidConsent.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';
import type { SupabaseClient } from './supabase.ts';
import { buildCategoryLookup, ledgerCategoryEvidence, resolveCategoryId } from './categoryMap.ts';
import { readDatabasePages } from './readDatabasePages.ts';
import {
  BALANCE_REFRESH_COOLDOWN_SECONDS,
  balanceRefreshWindow,
  cachedBalanceSyncDue,
} from './balanceThrottle.ts';

export type TransactionSyncResult = {
  applied: boolean;
  added: number;
  modified: number;
  removed: number;
  accountsImported: number;
  historyPending: boolean;
  superseded: boolean;
  reviewRequired: boolean;
};

export type SyncResult = Pick<TransactionSyncResult, 'added' | 'modified' | 'removed' | 'accountsImported'> & {
  accountsUpdated: number;
  balanceObservations: { itemId: string; outcome: 'unchanged' | 'complete' | 'incomplete' | 'unsupported' }[];
  balanceRefreshes: number;
  balanceRefreshesSkipped: number;
  cachedBalanceFallback: boolean;
  balanceRefreshCooldownSeconds: number;
  connectionsAttempted: number;
  transactionsSynced: number;
  transactionsFailed: number;
  balanceRefreshesFailed: number;
  balanceRefreshesWithoutData: number;
  balanceRefreshesPartial: number;
  pendingHistory: number;
  supersededSyncs: number;
  reconnectRequired: number;
  activityReviewsRequired: number;
};

export type BalanceRefreshResult = {
  accountsUpdated: number;
  refreshed: boolean;
  skipped: boolean;
  cachedOnly?: boolean;
  missingObservation?: boolean;
  partialObservation?: boolean;
};

const PAGE_SIZE = 500;
const PRODUCTION_BALANCE_CLAIM_TIMEOUT_MS = 3_000;

class TransactionSyncError extends Error {
  constructor(readonly stage: 'dispatch' | 'accounts' | 'categories' | 'account-discovery' | 'currency' | 'commit', readonly code?: string) {
    super(stage);
  }
}

export async function syncTransactions(
  admin: SupabaseClient,
  item: {
    id: string;
    householdId: string;
    accessToken: string;
    cursor: string | null;
    plaidEnvironment: PlaidEnvironment;
  },
  signal?: AbortSignal,
): Promise<TransactionSyncResult> {
  // The Item can wait behind other banks in a refresh. Check it again
  // immediately before dispatch and bind any negative result to this read.
  const { data: current, error: lookupError } = await admin.from('plaid_items')
    .select('updated_at,transactions_cursor,balance_health_started_at,balance_refresh_claimed_at')
    .eq('id', item.id).eq('household_id', item.householdId)
    .eq('setup_pending', false).is('disconnect_requested_at', null).neq('status', 'revoked').maybeSingle();
  if (lookupError || !current) throw new TransactionSyncError('dispatch', lookupError?.code ?? 'MTS02');
  if (current.transactions_cursor !== item.cursor) {
    return { applied: false, added: 0, modified: 0, removed: 0, accountsImported: 0,
      historyPending: false, superseded: true, reviewRequired: false };
  }
  const startedAt = new Date().toISOString();
  try {
    let revision: string | null | undefined;
    const delta = await collectPlaidTransactionDelta(
      async (cursor) => {
        const dispatch = await plaidPermissionDispatch(admin, item, { kind: 'transactions' }, signal);
        if (revision !== undefined && dispatch.revision !== revision) throw new PlaidAutomationPaused();
        revision = dispatch.revision;
        const page = await plaid<TransactionsSyncResponse>('/transactions/sync', {
          access_token: item.accessToken,
          ...(cursor ? { cursor } : {}),
          count: PAGE_SIZE,
        }, item.plaidEnvironment, dispatch.signal);
        // This cursor is Item-wide. Retain the provider's cursor but discard
        // withdrawn changes before discovery, currency checks or categorization.
        // ID-only removals are resolved against the ledger under the Item lock.
        return { ...page, added: scopedPlaidAccounts(page.added, dispatch),
          modified: scopedPlaidAccounts(page.modified, dispatch) };
      },
      item.cursor,
      (error) => error instanceof PlaidApiError && error.code === 'TRANSACTIONS_SYNC_MUTATION_DURING_PAGINATION',
    );

    if (delta.historyPending && delta.cursor === item.cursor &&
        delta.changes.length === 0 && delta.removed.length === 0) {
      return {
        applied: false,
        added: 0,
        modified: 0,
        removed: 0,
        accountsImported: 0,
        historyPending: true,
        superseded: false,
        reviewRequired: false,
      };
    }

    const referencedAccounts = new Set(delta.changes.map(({ transaction }) => transaction.account_id));
    let discoveredAccounts: PlaidAccount[] = [];
    let categories = buildCategoryLookup([]);
    const accountCurrencies = new Map<string, string>();

    if (delta.changes.length > 0) {
      const [accounts, categoryRows] = await Promise.all([
        readDatabasePages(async (cursor, size) => {
          let query = admin.from('accounts').select('id,plaid_account_id,currency')
            .eq('plaid_item_id', item.id).eq('household_id', item.householdId).order('id').limit(size);
          if (cursor) query = query.gt('id', cursor);
          const { data, error } = await query;
          if (error || !data) throw new TransactionSyncError('accounts', error?.code);
          return data;
        }),
        readDatabasePages(async (cursor, size) => {
          let query = admin.from('categories').select('id,name,system_key')
            .eq('household_id', item.householdId).order('id').limit(size);
          if (cursor) query = query.gt('id', cursor);
          const { data, error } = await query;
          if (error || !data) throw new TransactionSyncError('categories', error?.code);
          return data;
        }),
      ]);

      // Removed accounts still have a provider ID and must never be recreated.
      const known = new Set(accounts.map(({ plaid_account_id }) => plaid_account_id));
      for (const { plaid_account_id, currency } of accounts) {
        if (plaid_account_id && currency) accountCurrencies.set(plaid_account_id, currency);
      }
      const missing = [...referencedAccounts].filter((id) => !known.has(id));
      if (missing.length > 0) {
        // This reads authorized accounts and cached balances. It never calls
        // Plaid's billable real-time Balance endpoint.
        let available: PlaidAccount[];
        try {
          const dispatch = await plaidPermissionDispatch(admin, item, { kind: 'setup' }, signal);
          if (dispatch.revision !== revision) throw new PlaidAutomationPaused();
          available = await loadBalancesFromPlaid(item, '/accounts/get', dispatch);
        } catch (failure) {
          if (!(failure instanceof PlaidApiError) || !isPermanentPlaidCoverageError(failure.code)) throw failure;
          // /transactions/sync succeeded. A rejection during discovery
          // cannot establish that the whole transaction feed is unsupported.
          // This rejection supersedes the older cached request only. The
          // revision also protects any newer observation issued since dispatch.
          const priorCached = current.balance_health_started_at !== current.balance_refresh_claimed_at
            ? current.balance_health_started_at : null;
          const saved = await recordItemError(admin, item, failure, {
            cursor: item.cursor, startedAt, revision: current.updated_at, balance: 'discovery', priorCached,
          });
          throw new TransactionSyncError('account-discovery', saved ? failure.code : undefined);
        }
        const missingIds = new Set(missing);
        discoveredAccounts = available.filter(({ account_id }) => missingIds.has(account_id));
        const discovered = new Set(discoveredAccounts.map(({ account_id }) => account_id));
        if (missing.some((id) => !discovered.has(id))) throw new TransactionSyncError('account-discovery');
        for (const account of discoveredAccounts) {
          const currency = plaidTransactionCurrency(account.balances.iso_currency_code, account.balances.unofficial_currency_code, null);
          const balance = observedCents(account.balances.current);
          if (!currency || balance === null) throw new TransactionSyncError('account-discovery');
          accountCurrencies.set(account.account_id, currency);
        }
      }

      categories = buildCategoryLookup(categoryRows);
    }

    const changes = delta.changes.map(({ operation, transaction }) => {
      const currency = plaidTransactionCurrency(transaction.iso_currency_code, transaction.unofficial_currency_code,
        accountCurrencies.get(transaction.account_id));
      if (!currency) throw new TransactionSyncError('currency');
      // An automatic bank page cannot be corrected like a statement file.
      // Withhold only suspect labels before matching, not the actual posting.
      // Never create one shared merchant for all withheld descriptions.
      const merchant = transaction.merchant_name || transaction.name;
      const withholdMerchant = hasPaymentCardNumber(merchant);
      const original = hasPaymentCardNumber(transaction.name) ? null : transaction.name;
      return {
        operation,
        plaid_transaction_id: transaction.transaction_id,
        pending_transaction_id: transaction.pending_transaction_id,
        plaid_account_id: transaction.account_id,
        date: transaction.date,
        authorized_date: transaction.authorized_date,
        // Plaid: positive = money out. Mintea: negative = money out.
        amount_cents: -toCents(transaction.amount),
        currency,
        // A null original cannot match a cleanup rule. The ledger supplies
        // a display label only after the rule and merchant checks.
        original_description: original,
        merchant_name: withholdMerchant ? null : merchant,
        merchant_logo: withholdMerchant || (transaction.logo_url && hasPaymentCardNumber(transaction.logo_url))
          ? null : transaction.logo_url,
        bank_category_id: resolveCategoryId(transaction.personal_finance_category, categories),
        is_pending: transaction.pending,
        plaid_category: ledgerCategoryEvidence(transaction.personal_finance_category),
      };
    });

    const { data, error } = await admin.rpc('apply_scoped_plaid_transaction_sync', {
      p_permission_revision: revision,
      p_item_id: item.id,
      p_household_id: item.householdId,
      p_start_cursor: item.cursor,
      p_next_cursor: delta.cursor,
      p_started_at: startedAt,
      p_accounts: discoveredAccounts.map((account) => ({
        plaid_account_id: account.account_id,
        ...plaidAccountLabels(account),
        type: mapAccountType(account.type),
        currency: accountCurrencies.get(account.account_id),
        current_balance_cents: (isAssetAccount(account.type) ? 1 : -1) * toCents(account.balances.current),
        available_balance_cents: account.balances.available === null ? null : toCents(account.balances.available),
        limit_cents: account.balances.limit === null ? null : toCents(account.balances.limit),
        is_asset: isAssetAccount(account.type),
      })),
      p_changes: changes,
      p_removed: delta.removed,
      p_initial_history_complete: delta.initialHistoryComplete,
    }).single<{
      applied: boolean;
      added: number;
      modified: number;
      removed: number;
      accounts_imported: number;
      review_required: boolean;
    }>();

    if (error || !data) throw new TransactionSyncError('commit', error?.code);
    return {
      applied: data.applied,
      added: data.added,
      modified: data.modified,
      removed: data.removed,
      accountsImported: data.accounts_imported,
      historyPending: data.applied && delta.historyPending,
      superseded: !data.applied && !data.review_required,
      reviewRequired: data.review_required,
    };
  } catch (error) {
    const saved = await recordItemError(admin, item, error, { cursor: item.cursor, startedAt, revision: current.updated_at });
    throw currentConnectionFailure(error, saved);
  }
}

/**
 * Writes cached Plaid balances after a transaction sync.
 *
 * `/accounts/get` is free and does not trigger a real-time institution
 * extraction. It preserves automatic daily balance snapshots without coupling
 * webhooks to the billable Balance product.
 */
export async function syncCachedBalances(
  admin: SupabaseClient,
  item: BalanceItem,
  now: Date = new Date(),
  signal?: AbortSignal,
): Promise<number> {
  return (await observeCachedBalances(admin, item, now, false, signal))?.accounts_updated ?? 0;
}

export function syncCachedBalancesWithCoverage(admin: SupabaseClient, item: BalanceItem, signal?: AbortSignal) {
  return observeCachedBalances(admin, item, new Date(), true, signal);
}

async function observeCachedBalances(
  admin: SupabaseClient, item: BalanceItem, now: Date, includeCoverage: boolean, signal?: AbortSignal,
): Promise<BalanceCommit | null> {
  if (!cachedBalanceSyncDue(item.lastBalanceRefreshedAt, now)) return null;
  const startedAt = await beginBalanceObservation(admin, item, false);
  if (!startedAt) return null;
  try {
    const dispatch = await plaidPermissionDispatch(admin, item, { kind: 'balance', observedAt: startedAt }, signal);
    const accounts = await loadBalancesFromPlaid(item, '/accounts/get', dispatch);
    return await persistBalances(admin, item, accounts, startedAt, includeCoverage ? 'cached-coverage' : 'cached');
  } catch (error) {
    const saved = await recordItemError(admin, item, error, { startedAt, balance: 'cached' });
    throw currentConnectionFailure(error, saved);
  }
}

type BalanceItem = {
  id: string;
  householdId: string;
  accessToken: string;
  lastBalanceRefreshedAt: string | null;
  plaidEnvironment: PlaidEnvironment;
};

type BalanceCommit = {
  applied: boolean;
  accounts_updated: number;
  accounts_expected?: number | null;
  cached_unsupported?: boolean | null;
};

class BalanceSyncError extends Error {
  constructor(readonly stage: 'balance-claim' | 'balance-commit', readonly code?: string) {
    super(stage);
  }
}

/** Only a claimed observation may trigger a paid provider request. */
export async function refreshRealtimeBalancesIfDue(
  admin: SupabaseClient,
  item: BalanceItem,
  now: Date = new Date(),
  signal?: AbortSignal,
): Promise<BalanceRefreshResult> {
  if (!balanceRefreshWindow(item.lastBalanceRefreshedAt, now).due) {
    return { accountsUpdated: 0, refreshed: false, skipped: true };
  }

  let startedAt: string | null;
  let dispatchBefore: number | undefined;
  if (item.plaidEnvironment === 'production') {
    const claim = await claimProductionBalance(admin, item);
    if (claim.cachedOnly) {
      const accountsUpdated = await syncCachedBalances(admin, item, now, signal);
      return { accountsUpdated, refreshed: false, skipped: false, cachedOnly: true };
    }
    startedAt = claim.startedAt;
    dispatchBefore = claim.dispatchBefore;
  } else {
    startedAt = await beginBalanceObservation(admin, item, true);
  }
  if (!startedAt) return { accountsUpdated: 0, refreshed: false, skipped: true };

  try {
    const dispatch = await plaidPermissionDispatch(admin, item, { kind: 'balance', observedAt: startedAt }, signal);
    const accounts = await loadBalancesFromPlaid(item, '/accounts/balance/get', dispatch, dispatchBefore);
    const result = await persistBalances(admin, item, accounts, startedAt, 'realtime');
    if (item.plaidEnvironment === 'production' && !result.applied) {
      throw new BalanceSyncError('balance-commit');
    }
    const incomplete = result.applied && result.accounts_expected != null && result.accounts_updated < result.accounts_expected;
    // A disconnect can reject a paid response. Only the applied receipt
    // counts toward resolving an earlier incomplete balance observation.
    return { accountsUpdated: result.applied ? result.accounts_updated : 0, refreshed: result.applied, skipped: false,
      missingObservation: incomplete && result.accounts_updated === 0,
      partialObservation: incomplete && result.accounts_updated > 0 };
  } catch (error) {
    // Save against the exact paid claim before releasing it. A webhook
    // may have advanced the transaction cursor while Plaid was responding.
    const saved = await recordItemError(admin, item, error, { startedAt, balance: 'realtime' });

    // Only an explicit provider rejection confirms the request did not
    // complete. A timeout, lost response, or database failure keeps the claim.
    if (error instanceof PlaidApiError && error.status >= 400 && error.status < 500 && error.code) {
      const { error: releaseError } = await admin.rpc('release_plaid_balance_claim', {
        p_item_id: item.id, p_household_id: item.householdId, p_started_at: startedAt,
      });
      if (releaseError) console.warn('Could not release rejected balance claim', { code: releaseError.code });
    }

    throw currentConnectionFailure(error, saved);
  }
}

export const balanceRefreshCooldownSeconds = BALANCE_REFRESH_COOLDOWN_SECONDS;

async function claimProductionBalance(admin: SupabaseClient, item: BalanceItem) {
  const requestedAt = performance.now();
  const signal = AbortSignal.timeout(PRODUCTION_BALANCE_CLAIM_TIMEOUT_MS);
  const { data, error } = await admin.rpc('claim_plaid_production_balance', {
    p_item_id: item.id, p_household_id: item.householdId,
  }).abortSignal(signal).single<{ started_at: string | null; expires_at: string | null; cached_only: boolean }>();
  if (error) console.warn('Could not verify permission for real-time balance refresh', { code: error.code });
  // A delayed reply can reflect a committed debit. Do not dispatch or release
  // that claim after the deadline, even if the response reports permission.
  if (!signal.aborted && !error && data?.cached_only === false) {
    const { started_at, expires_at } = data;
    if (started_at === null && expires_at === null) return { startedAt: null, cachedOnly: false };
    if (typeof started_at === 'string' && typeof expires_at === 'string') {
      // A second permission read can outlast the paid reservation. Carry
      // its original upper bound through to the transport's dispatch check.
      const lifetime = Date.parse(expires_at) - Date.parse(started_at);
      const dispatchBefore = Math.min(requestedAt + lifetime, performance.now() + Date.parse(expires_at) - Date.now());
      if (lifetime > 0 && lifetime <= 30_000 && performance.now() < dispatchBefore) {
        return { startedAt: started_at, cachedOnly: false, dispatchBefore };
      }
    }
  }
  return { startedAt: null, cachedOnly: true };
}

async function beginBalanceObservation(admin: SupabaseClient, item: BalanceItem, realtime: boolean) {
  const { data, error } = await admin.rpc('begin_plaid_balance_observation', {
    p_item_id: item.id, p_household_id: item.householdId, p_realtime: realtime,
  });
  if (error) throw new BalanceSyncError('balance-claim', error.code);
  return data as string | null;
}

async function loadBalancesFromPlaid(
  item: { accessToken: string; plaidEnvironment: PlaidEnvironment },
  endpoint: '/accounts/get' | '/accounts/balance/get',
  dispatch: PlaidDispatch,
  dispatchBefore?: number,
): Promise<PlaidAccount[]> {
  const { accounts } = await plaid<{ accounts: PlaidAccount[] }>(
    endpoint,
    { access_token: item.accessToken, ...plaidAccountOptions(dispatch) },
    item.plaidEnvironment, dispatch.signal, dispatchBefore,
  );

  return scopedPlaidAccounts(accounts, dispatch);
}

function observedCents(amount: number | null | undefined): number | null {
  if (typeof amount !== 'number') return null;
  const cents = toCents(amount);
  return Number.isSafeInteger(cents) ? cents : null;
}

/** Retry a transient database failure with the same provider response. */
async function persistBalances(
  admin: SupabaseClient,
  item: BalanceItem,
  accounts: PlaidAccount[],
  startedAt: string,
  kind: 'realtime' | 'cached' | 'cached-coverage',
): Promise<BalanceCommit> {
  const args = {
    p_item_id: item.id,
    p_household_id: item.householdId,
    p_started_at: startedAt,
    p_accounts: accounts.map((account) => {
      const limit = observedCents(account.balances.limit);
      return {
        plaid_account_id: account.account_id,
        currency: account.balances.iso_currency_code ?? account.balances.unofficial_currency_code,
        current_cents: observedCents(account.balances.current),
        available_cents: observedCents(account.balances.available),
        limit_cents: limit !== null && limit >= 0 ? limit : null,
      };
    }),
  };
  const commit = () => {
    if (kind === 'cached') {
      return admin.rpc('apply_plaid_balance_observation', { ...args, p_realtime: false }).single<BalanceCommit>();
    }
    const rpc = kind === 'realtime' ? 'apply_plaid_realtime_balance_observation' : 'apply_plaid_cached_balance_observation';
    return admin.rpc(rpc, args).single<BalanceCommit>();
  };
  let result = await commit();
  if (result.error && (result.status === 0 || result.status >= 500 || ['40001', '40P01'].includes(result.error.code))) {
    result = await commit();
  }
  if (result.error || !result.data) throw new BalanceSyncError('balance-commit', result.error?.code);
  return result.data;
}

/** Provider health errors are the only failures that change connection health. */
export async function recordItemError(
  admin: SupabaseClient,
  item: { id: string; householdId: string },
  error: unknown,
  guard: {
    cursor?: string | null; startedAt: string; balance?: 'cached' | 'realtime' | 'discovery';
    revision?: string; ownerId?: string; setupPending?: boolean; priorCached?: string | null;
  },
): Promise<boolean> {
  if (!(error instanceof PlaidApiError)) return false;
  const code = error.code;
  const status = code === 'ITEM_LOGIN_REQUIRED' || code === 'INVALID_CREDENTIALS' || code === 'ITEM_LOCKED'
    ? 'login_required'
    : code === 'ITEM_NOT_FOUND' || code === 'ACCESS_NOT_GRANTED' || code === 'USER_PERMISSION_REVOKED'
      ? 'revoked'
      : isPermanentPlaidCoverageError(code) ? 'error' : null;
  if (!status) return false;

  // A balance denial belongs to the rejecting endpoint. A transaction
  // delta or consent repair must not be able to clear that observation.
  const observation = guard.balance === 'cached' || guard.balance === 'realtime';
  const priorCached = guard.balance === 'discovery' ? guard.priorCached : null;
  const update = status === 'error' && guard.balance
    ? guard.balance === 'realtime' ? { realtime_balance_error_code: code } : { cached_balance_error_code: code }
    : { status, error_code: status === 'error' && guard.setupPending ? 'SETUP_ACCOUNTS_UNSUPPORTED' : code, error_message: null };
  let query = admin
    .from('plaid_items')
    .update(observation || priorCached ? { ...update, balance_health_started_at: null } : update)
    .eq('id', item.id)
    .eq('household_id', item.householdId)
    .is('disconnect_requested_at', null)
    .neq('status', 'revoked');
  if (!observation) {
    query = guard.revision !== undefined
      ? query.eq('updated_at', guard.revision)
      : query.lte('updated_at', guard.startedAt);
  }
  if (priorCached) query = query.eq('balance_health_started_at', priorCached);
  if (guard.ownerId !== undefined) query = query.eq('owner_user_id', guard.ownerId);
  if (guard.setupPending !== undefined) query = query.eq('setup_pending', guard.setupPending);
  if (observation) {
    query = query.eq('balance_observation_started_at', guard.startedAt)
      .eq('balance_health_started_at', guard.startedAt).eq('setup_pending', false);
    if (guard.balance === 'realtime') query = query.eq('balance_refresh_claimed_at', guard.startedAt);
  }
  if (guard.cursor !== undefined) {
    query = guard.cursor === null
      ? query.is('transactions_cursor', null)
      : query.eq('transactions_cursor', guard.cursor);
  }

  try {
    const { data, error: saveError } = await query.select('id').maybeSingle();
    if (saveError) console.warn('Could not update connection health', { code: saveError.code });
    return !saveError && data?.id === item.id;
  } catch {
    console.warn('Could not update connection health');
    return false;
  }
}

/** Do not present a permanent outage after a newer response or a failed health write. */
export function currentConnectionFailure(error: unknown, saved: boolean) {
  return !saved && error instanceof PlaidApiError && isPermanentPlaidCoverageError(error.code)
    ? new Error('The bank response could not be confirmed against the current connection.')
    : error;
}

export function syncFailureInfo(error: unknown) {
  if (error instanceof PlaidAutomationPaused) return { code: 'MPC01', stage: 'dispatch', reconnect: false };
  if (error instanceof PlaidApiError) {
    const code = error.code;
    return {
      code: code && /^[A-Z0-9_]{1,60}$/.test(code) ? code : 'PLAID_REQUEST_FAILED',
      stage: 'provider',
      reconnect: code === 'ITEM_LOGIN_REQUIRED' || code === 'ITEM_NOT_FOUND' || code === 'ACCESS_NOT_GRANTED' ||
        code === 'USER_PERMISSION_REVOKED' || code === 'INVALID_CREDENTIALS' || code === 'ITEM_LOCKED',
    };
  }
  if (error instanceof TransactionSyncError || error instanceof BalanceSyncError) {
    return {
      code: error.code && /^[A-Z0-9_]{1,60}$/.test(error.code) ? error.code : undefined,
      stage: error.stage,
      reconnect: error.code === 'MTS01',
    };
  }
  return { stage: 'sync', reconnect: false };
}
