/**
 * Refreshes the caller's bank connections. Transaction and balance outcomes
 * are accounted for independently so completed work stays visible if another
 * stage or connection fails.
 */
import { handler, HttpError, json, readJson } from '../_shared/http.ts';
import { requireCaller } from '../_shared/supabase.ts';
import { parsePlaidEnvironment } from '../_shared/plaidEnvironment.ts';
import { plaid, PlaidApiError } from '../_shared/plaid.ts';
import { plaidAutomationSignal } from '../_shared/plaidAutomation.ts';
import { isPermanentPlaidCoverageError, readPlaidConsent, readPlaidItemErrorCode } from '../_shared/plaidConsent.ts';
import { finishPlaidSetup } from '../_shared/plaidSetup.ts';
import { readDatabasePages } from '../_shared/readDatabasePages.ts';
import { claimManualRefresh, type RefreshDeferral } from '../_shared/manualPlaidRefresh.ts';
import {
  balanceRefreshCooldownSeconds,
  currentConnectionFailure,
  recordItemError,
  refreshRealtimeBalancesIfDue,
  syncCachedBalancesWithCoverage,
  syncFailureInfo,
  syncTransactions,
  type SyncResult,
} from '../_shared/sync.ts';

type Body = { itemId?: string; transactionsOnly?: boolean; afterReconnect?: boolean };
type ReconnectItem = Parameters<typeof readPlaidConsent>[0];

Deno.serve(
  handler(async (req) => {
    // Finish work even if a browser drops its response. New provider requests
    // stop before the reservation could expire on any hosted worker.
    const syncSignal = AbortSignal.timeout(395_000);
    const caller = await requireCaller(req);
    const { itemId, transactionsOnly, afterReconnect } = await readJson<Body | null>(req) ?? {};
    if (afterReconnect === true && !itemId) throw new HttpError(400, 'Choose the reconnected bank.');

    const loadItems = async (cursor: string | null, size: number) => {
      let query = caller.admin.from('plaid_items').select(
        'id, plaid_item_id, status, error_code, updated_at, transactions_cursor, last_balance_refreshed_at, plaid_environment, setup_pending, plaid_item_secrets(access_token)',
      ).eq('household_id', caller.householdId).eq('owner_user_id', caller.userId)
        .is('disconnect_requested_at', null).order('id').limit(size);
      if (itemId) query = query.eq('id', itemId);
      if (cursor) query = query.gt('id', cursor);
      const { data, error } = await query;
      if (error || !data) throw new HttpError(503, 'Could not load bank connections. Try refreshing again.');
      return data;
    };
    const items = itemId ? await loadItems(null, 1) : await readDatabasePages(loadItems);
    if (itemId && !items.length) throw new HttpError(404, 'This bank connection is no longer available.');

    const totals: SyncResult = {
      added: 0,
      modified: 0,
      removed: 0,
      accountsImported: 0,
      accountsUpdated: 0,
      balanceObservations: [],
      balanceRefreshes: 0,
      balanceRefreshesSkipped: 0,
      cachedBalanceFallback: false,
      balanceRefreshCooldownSeconds,
      connectionsAttempted: items.length,
      transactionsSynced: 0,
      transactionsFailed: 0,
      balanceRefreshesFailed: 0,
      balanceRefreshesWithoutData: 0,
      balanceRefreshesPartial: 0,
      pendingHistory: 0,
      supersededSyncs: 0,
      reconnectRequired: 0,
      activityReviewsRequired: 0,
    };
    const refreshDeferrals: RefreshDeferral[] = [];
    let reconnectVerified = false;
    let pendingSetup = 0;
    let unsupportedConnections = 0;
    let unsupportedBalanceConnections = 0;
    let pausedConnections = 0;

    for (const item of items) {
      const observation: SyncResult['balanceObservations'][number] = { itemId: item.id as string, outcome: 'unchanged' };
      totals.balanceObservations.push(observation);
      if (item.status === 'revoked' && afterReconnect !== true) {
        totals.transactionsFailed += 1;
        totals.reconnectRequired += 1;
        continue;
      }
      const secret = Array.isArray(item.plaid_item_secrets)
        ? item.plaid_item_secrets[0]
        : item.plaid_item_secrets;
      const accessToken = (secret as { access_token?: string } | null)?.access_token;
      if (!accessToken) {
        totals.transactionsFailed += 1;
        totals.reconnectRequired += 1;
        continue;
      }

      const lock = await claimManualRefresh(caller, observation.itemId, afterReconnect === true, syncSignal);
      if (!lock) {
        totals.transactionsFailed += 1;
        continue;
      }
      if ('deferral' in lock) {
        refreshDeferrals.push(lock.deferral);
        totals.connectionsAttempted -= 1;
        continue;
      }
      let succeeded = false;
      try {
        let context: Parameters<typeof syncTransactions>[1] & {
          lastBalanceRefreshedAt: string | null;
        };
        const recoveringSetup = item.setup_pending === true;
        let finishingSetup = false;
        let dispatchSignal: AbortSignal | undefined;
        try {
          context = {
            id: item.id as string,
            householdId: caller.householdId,
            accessToken,
            cursor: item.transactions_cursor as string | null,
            lastBalanceRefreshedAt: item.last_balance_refreshed_at as string | null,
            plaidEnvironment: parsePlaidEnvironment(item.plaid_environment),
          };
          if (afterReconnect === true) {
            const startedAt = new Date().toISOString();
            let verification: { item: ReconnectItem };
            try {
              verification = await plaid<{ item: ReconnectItem }>('/item/get', { access_token: accessToken },
                context.plaidEnvironment, AbortSignal.any([syncSignal, AbortSignal.timeout(10000)]));
              const itemError = readPlaidItemErrorCode(verification.item, item.plaid_item_id as string);
              if (itemError) throw new PlaidApiError(200, { error_code: itemError });
            } catch (failure) {
              if (failure instanceof PlaidApiError && isPermanentPlaidCoverageError(failure.code)) {
                const saved = await recordItemError(caller.admin, context, failure, {
                  startedAt, ownerId: caller.userId, revision: item.updated_at,
                });
                throw currentConnectionFailure(failure, saved);
              }
              throw failure;
            }
            const consent = readPlaidConsent(verification.item, item.plaid_item_id as string);
            if (!consent) {
              totals.transactionsFailed += 1;
              continue;
            }
            // Consent can be repaired before the account snapshot is usable.
            const setupError = item.error_code === 'SETUP_ACCOUNTS_UNSUPPORTED' ? item.error_code : 'INITIAL_SETUP_PENDING';
            const { data: repaired, error: recoveryError } = await caller.admin.from('plaid_items')
              .update({ status: recoveringSetup ? 'error' : 'good', error_code: recoveringSetup ? setupError : null,
                error_message: null, balance_health_started_at: null, ...consent })
              .eq('id', context.id).eq('household_id', caller.householdId).eq('owner_user_id', caller.userId)
              .eq('updated_at', item.updated_at).is('disconnect_requested_at', null).select('id').maybeSingle();
            if (recoveryError || !repaired) throw new HttpError(503, 'Could not verify the reconnected bank. Try again.');
            reconnectVerified = true;
            // The transaction commit still rejects a concurrent revocation or
            // disconnect, even if it happened after Plaid verified the Item.
          }
          const automationSignal = await plaidAutomationSignal(caller.admin, caller.householdId, context, syncSignal);
          if (automationSignal === null) {
            pausedConnections += 1;
            continue;
          }
          dispatchSignal = automationSignal;
          if (recoveringSetup) {
            finishingSetup = true;
            const setup = await finishPlaidSetup(caller.admin, { ...context, ownerId: caller.userId }, dispatchSignal);
            finishingSetup = false;
            totals.accountsImported += setup.accounts_imported;
            if (setup.setup_pending) {
              pendingSetup += 1;
              continue;
            }
          }
          const transactions = await syncTransactions(caller.admin, context, dispatchSignal);
          succeeded = (transactions.applied || transactions.superseded) && !transactions.historyPending && !transactions.reviewRequired;
          totals.added += transactions.added;
          totals.modified += transactions.modified;
          totals.removed += transactions.removed;
          totals.accountsImported += transactions.accountsImported;
          totals.pendingHistory += Number(transactions.historyPending);
          totals.supersededSyncs += Number(transactions.superseded);
          totals.transactionsSynced += Number(transactions.applied);
          if (transactions.reviewRequired) {
            totals.activityReviewsRequired += 1;
            continue;
          }
          if (!transactions.applied && transactions.historyPending) continue;
        } catch (failure) {
          const issue = syncFailureInfo(failure);
          if (issue.code === 'PRODUCT_NOT_READY') {
            if (finishingSetup) pendingSetup += 1;
            else totals.pendingHistory += 1;
          } else {
            totals.transactionsFailed += 1;
            totals.reconnectRequired += Number(issue.reconnect);
            if (isPermanentPlaidCoverageError(issue.code)) {
              unsupportedConnections += 1;
              if (issue.stage === 'account-discovery') {
                unsupportedBalanceConnections += 1;
                observation.outcome = 'unsupported';
              }
            }
            console.warn('Bank transaction refresh was deferred', issue);
          }
          // An unsuccessful transaction sync has no usable fresh provider data.
          continue;
        }

        if (transactionsOnly === true || afterReconnect === true || recoveringSetup) continue;
        try {
          // Reserve live Production balances for a future action with explicit
          // consent. Ordinary refreshes use the cached observation path.
          if (context.plaidEnvironment === 'production') {
            totals.cachedBalanceFallback = true;
            const cached = await syncCachedBalancesWithCoverage(caller.admin, context, dispatchSignal);
            if (!cached?.applied) continue;
            totals.accountsUpdated += cached.accounts_updated;
            if (cached.accounts_expected != null && cached.accounts_updated < cached.accounts_expected) {
              succeeded = false;
              totals.balanceRefreshesWithoutData += Number(cached.accounts_updated === 0);
              totals.balanceRefreshesPartial += Number(cached.accounts_updated > 0);
              observation.outcome = 'incomplete';
            }
            if (cached.cached_unsupported === true) {
              unsupportedConnections += 1;
              unsupportedBalanceConnections += 1;
              observation.outcome = 'unsupported';
            } else if (cached.cached_unsupported === false && cached.accounts_updated > 0 &&
                cached.accounts_updated === cached.accounts_expected) {
              observation.outcome = 'complete';
            }
            continue;
          }
          const balances = await refreshRealtimeBalancesIfDue(caller.admin, context, new Date(), dispatchSignal);
          totals.accountsUpdated += balances.accountsUpdated;
          totals.balanceRefreshes += Number(balances.refreshed);
          totals.balanceRefreshesSkipped += Number(balances.skipped);
          totals.balanceRefreshesWithoutData += Number(balances.missingObservation === true);
          totals.balanceRefreshesPartial += Number(balances.partialObservation === true);
          if (balances.missingObservation || balances.partialObservation) {
            succeeded = false;
            observation.outcome = 'incomplete';
          } else if (balances.refreshed && balances.accountsUpdated > 0) observation.outcome = 'complete';
        } catch (failure) {
          const issue = syncFailureInfo(failure);
          succeeded = false;
          totals.balanceRefreshesFailed += 1;
          totals.reconnectRequired += Number(issue.reconnect);
          observation.outcome = 'incomplete';
          if (isPermanentPlaidCoverageError(issue.code)) {
            unsupportedConnections += 1;
            unsupportedBalanceConnections += 1;
            observation.outcome = 'unsupported';
          }
          console.warn('Bank balance refresh was deferred', issue);
        }
      } finally {
        await lock.finish(succeeded);
      }
    }

    // Preserve the failure contract for older clients while returning counts
    // to clients that can render a partial result.
    const errors = [
      ...(totals.transactionsFailed ? ['Some bank transactions could not refresh.'] : []),
      ...(totals.balanceRefreshesFailed ? ['Some bank balances could not refresh.'] : []),
      ...(pausedConnections ? ['Refresh is paused for some bank connections.'] : []),
      ...(!totals.connectionsAttempted && refreshDeferrals.length ? ['A bank refresh is already running or only just finished.'] : []),
    ];
    const allFailed = !refreshDeferrals.length && totals.transactionsFailed > 0 && totals.transactionsFailed === totals.connectionsAttempted;
    const response = json({
      ...totals,
      ...(afterReconnect === true ? { reconnectVerified } : {}),
      ...(refreshDeferrals.length ? { refreshDeferrals } : {}),
      ...(pendingSetup ? { pendingSetup } : {}),
      ...(pausedConnections ? { pausedConnections } : {}),
      ...(unsupportedConnections ? { unsupportedConnections } : {}),
      ...(unsupportedBalanceConnections ? { unsupportedBalanceConnections } : {}),
      ...(errors.length ? { errors } : {}),
      ...(allFailed ? { error: 'Could not refresh bank transactions. Try again from Accounts.' } : {}),
    }, allFailed ? 502 : 200);
    response.headers.set('Cache-Control', 'private, no-store');
    return response;
  }),
);
