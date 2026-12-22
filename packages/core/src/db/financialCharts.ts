import type { MinteaClient } from './client';
import { unwrap } from './client';
import { reconcileBalanceChanges, type BalanceChangeScope } from '../domain/balanceChanges';
import type { AccountRow } from '../types/database';
import { fetchEarliestBalanceDate } from './netWorth';
import type { DateRange, IsoDate } from '../domain/dates';
import {
  normalizeHistoryCurrency,
  readFinancialHistory,
  type FinancialSeriesPoint,
} from '../domain/financialCharts';

export async function fetchBalanceChanges(
  client: MinteaClient, accounts: readonly AccountRow[], scope: BalanceChangeScope,
  signal: Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0],
) {
  const rows = unwrap(await client.rpc('read_balance_change_evidence', {
    p_viewer_id: scope.viewerId, p_household_id: scope.householdId,
    p_metric: scope.metric, p_currency: scope.currency,
    p_start: scope.first.date, p_end: scope.last.date,
  }).abortSignal(signal));
  return reconcileBalanceChanges(rows, accounts, scope);
}

export async function fetchFinancialChartSeries(
  client: MinteaClient,
  range: DateRange,
  currency = 'USD',
): Promise<FinancialSeriesPoint[]> {
  const selectedCurrency = normalizeHistoryCurrency(currency);
  const rows = await readFinancialHistory(range, async ({ start, end }) => unwrap(
    await client.rpc('financial_chart_series_with_coverage', {
      p_start: start,
      p_end: end,
      p_currency: selectedCurrency,
    }),
  ));

  return rows.map((row) => ({
    date: row.day,
    assetsCents: row.assets_cents,
    liabilitiesCents: row.liabilities_cents,
    cashCents: row.cash_cents,
    netCents: row.net_cents,
    cashFlowCents: row.cash_flow_cents,
    balanceCoverage: row.balance_coverage,
  }));
}

/**
 * A lower bound for the "All" range from the first eligible balance snapshot
 * or visible posted activity. The history RPC applies transfer and split rules.
 */
export async function fetchEarliestFinancialActivityDate(
  client: MinteaClient,
  currency = 'USD',
): Promise<IsoDate | null> {
  const selectedCurrency = normalizeHistoryCurrency(currency);
  const [balanceDate, transaction] = await Promise.all([
    fetchEarliestBalanceDate(client, selectedCurrency),
    client
      .from('transactions')
      .select('date')
      .ilike('currency', selectedCurrency)
      .is('deleted_at', null)
      .eq('is_hidden', false)
      .eq('is_pending', false)
      .eq('has_splits', false)
      .is('transfer_pair_id', null)
      .order('date', { ascending: true })
      .limit(1)
      .maybeSingle(),
  ]);

  if (transaction.error) throw new Error(transaction.error.message);

  const dates = [balanceDate, transaction.data?.date].filter(
    (date): date is string => Boolean(date),
  );

  return dates.sort()[0] ?? null;
}
