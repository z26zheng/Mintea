import { queryOptions, type QueryFunctionContext } from '@tanstack/react-query';

import { fetchAccounts, fetchPlaidItems } from './accounts';
import { unwrap, type MinteaClient } from './client';
import type { ReportPeriodData } from './reports';
import { buildGroupTypeByCategoryId, isReportIncome, reportCurrencyCode, reportableTransactions } from '../domain/reports';
import type { CashActivity, ForecastTransferEntry } from '../domain/cashForecast';
import { toIsoDateInTimeZone } from '../domain/dates';
import { CASH_BALANCE_MAX_AGE_DAYS, forecastAvailableCash, isPaycheckCategory, isRecentCashObservation, shiftForecastDate } from '../domain/cashForecast';

type ForecastScope = { userId: string; householdId: string; today: string; timezone: string };

export async function fetchForecastTransferCredits(
  client: MinteaClient, householdId: string, creditIds: readonly string[], signal: QueryFunctionContext['signal'],
) {
  const credits: ForecastTransferEntry[] = [];
  for (let index = 0; index < creditIds.length; index += 100) {
    const page = await client.from('transactions')
      .select('id,household_id,account_id,amount_cents,currency,date,created_at,transfer_pair_id,deleted_at,parent_id,is_pending,is_hidden,has_splits')
      .eq('household_id', householdId).in('id', creditIds.slice(index, index + 100))
      .gt('amount_cents', 0).is('deleted_at', null).is('parent_id', null)
      .eq('is_pending', false).eq('is_hidden', false).eq('has_splits', false)
      .abortSignal(signal);
    credits.push(...unwrap(page));
  }
  return credits;
}

export function cashForecastAccountsQuery(client: MinteaClient, scope: ForecastScope, debtAccountIds: readonly string[] = []) {
  return queryOptions({
    queryKey: ['accounts', 'cash-forecast', scope.userId, scope.householdId, scope.timezone, scope.today, debtAccountIds],
    queryFn: async () => {
      const accounts = (await fetchAccounts(client)).filter((account) =>
        account.household_id === scope.householdId && (account.visibility === 'family' || account.owner_user_id === scope.userId) &&
        !account.deleted_at && !account.is_hidden && !account.merged_into_account_id);
      const candidates = accounts.filter((account) =>
        account.is_asset && account.type === 'depository' && reportCurrencyCode(account.currency));
      const debtIds = new Set(debtAccountIds);
      const debts = accounts.filter((account) => debtIds.has(account.id) && account.owner_user_id === scope.userId &&
        !account.is_asset && (account.type === 'credit' || account.type === 'loan'));
      const oldest = shiftForecastDate(scope.today, 1 - CASH_BALANCE_MAX_AGE_DAYS);
      async function readSnapshots(sources: typeof accounts) {
        const chunks: string[][] = [];
        for (let index = 0; index < sources.length; index += 50) chunks.push(sources.slice(index, index + 50).map(({ id }) => id));
        return Promise.all(chunks.map(async (ids) => {
          const response = await client.from('account_balances').select('account_id,date,balance_cents::text,balance_currency,created_at')
            .eq('household_id', scope.householdId).in('account_id', ids)
            .gte('date', oldest).lte('date', scope.today).order('date', { ascending: false })
            .overrideTypes<{
              account_id: string; date: string; balance_cents: string; balance_currency: string | null; created_at: string;
            }[], { merge: false }>();
          return unwrap(response);
        }));
      }
      const linkedCash = candidates.some((account) => account.plaid_item_id);
      const [connections, cashPages, debtPages] = await Promise.all([
        linkedCash ? fetchPlaidItems(client) : debts.some((account) => account.plaid_item_id) ? fetchPlaidItems(client).catch(() => []) : [],
        readSnapshots(candidates), readSnapshots(debts).catch(() => []),
      ]);
      const snapshots = new Map<string, (typeof cashPages)[number][number]>();
      for (const snapshot of [...cashPages, ...debtPages].flat()) {
        const latest = snapshots.get(snapshot.account_id);
        if (!latest || snapshot.date > latest.date) snapshots.set(snapshot.account_id, snapshot);
      }
      const byItem = new Map(connections.filter((item) => item.household_id === scope.householdId).map((item) => [item.id, item]));
      function hasRecentBalance(account: (typeof accounts)[number]) {
        const snapshot = snapshots.get(account.id);
        const item = account.plaid_item_id ? byItem.get(account.plaid_item_id) : undefined;
        const lastSync = item?.last_synced_at ? new Date(item.last_synced_at) : null;
        const synced = lastSync && Number.isFinite(lastSync.valueOf()) &&
          isRecentCashObservation(toIsoDateInTimeZone(lastSync, scope.timezone), scope.today);
        const bankUsable = !account.plaid_item_id || (item?.status === 'good' && synced);
        const currency = reportCurrencyCode(account.currency);
        return Boolean(bankUsable && currency && snapshot?.balance_currency === currency &&
          Number.isSafeInteger(account.current_balance_cents) && snapshot.balance_cents === String(account.current_balance_cents));
      }

      return {
        accounts,
        verifiedDebtIds: debts.filter(hasRecentBalance).map(({ id }) => id),
        cashAccounts: candidates.map((account) => {
          const snapshot = snapshots.get(account.id);
          const amount = forecastAvailableCash(account.current_balance_cents, account.available_balance_cents);
          const fresh = hasRecentBalance(account) && amount !== null;
          // Daily upserts preserve the insertion time. Item-level bank sync
          // times cannot verify which movements a particular balance includes.
          const insertedAt = Date.parse(snapshot?.created_at ?? '');
          const snapshotRecording = Number.isFinite(insertedAt) ? {
            timestamp: insertedAt,
            date: toIsoDateInTimeZone(new Date(insertedAt), scope.timezone),
          } : null;
          return {
            id: account.id,
            name: account.name,
            currency: reportCurrencyCode(account.currency)!,
            cents: fresh ? amount : null,
            source: amount === account.current_balance_cents ? 'recorded' as const : 'available' as const,
            date: snapshot?.date ?? null,
            snapshotRecording,
          };
        }),
      };
    },
  });
}


/** Attribute posted cash activity only to a current eligible account and currency. */
export function observedCashActivity(
  report: ReportPeriodData,
  scope: { householdId: string; currency: string; accountIds: ReadonlySet<string> },
): CashActivity[] {
  const groupTypes = buildGroupTypeByCategoryId(report.categories, report.groups);
  return reportableTransactions(report.transactions, groupTypes).flatMap((row) => {
    if (row.household_id !== scope.householdId || reportCurrencyCode(row.currency) !== scope.currency ||
        !scope.accountIds.has(row.account_id)) return [];
    const income = isReportIncome(row, groupTypes, false);
    return [{
      id: row.id,
      ...(row.parent_id ? { parentId: row.parent_id } : {}),
      accountId: row.account_id,
      currency: scope.currency,
      date: row.date,
      amountCents: row.amount_cents,
      payee: row.merchant?.name || row.original_description || row.description,
      income,
      expenseCredit: row.amount_cents > 0 && !isReportIncome(row, groupTypes),
      paycheck: income && !row.parent_id && isPaycheckCategory(row.category?.name ?? ''),
    }];
  });
}
