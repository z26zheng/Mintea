import type { MinteaClient } from './client';
import { unwrap } from './client';
import type { NetWorthPointRow } from '../types/database';
import type { DateRange, IsoDate } from '../domain/dates';
import type { NetWorthPoint } from '../domain/netWorth';
import type { FinancialView } from '../domain/familyView';

/**
 * Daily assets/liabilities/net across the range. The heavy lifting — carrying
 * each account's last known balance forward across days it wasn't observed —
 * happens in the `net_worth_series` SQL function.
 */
export async function fetchNetWorthSeries(
  client: MinteaClient,
  range: DateRange,
  view: FinancialView = 'my',
): Promise<NetWorthPoint[]> {
  const rows: NetWorthPointRow[] = unwrap(
    await client.rpc('net_worth_series', {
      p_start: range.start,
      p_end: range.end,
      p_view: view,
    }),
  );

  return rows.map((row) => ({
    date: row.day,
    assetsCents: row.assets_cents,
    liabilitiesCents: row.liabilities_cents,
    netCents: row.net_cents,
  }));
}

/**
 * Oldest balance snapshot on record, used to floor the "All" range so the
 * series doesn't generate empty rows back to the default five-year limit.
 */
export async function fetchEarliestBalanceDate(
  client: MinteaClient,
  view: FinancialView = 'my',
): Promise<IsoDate | null> {
  let query = client
    .from('account_balances')
    .select('date')
    .order('date', { ascending: true })
    .limit(1);
  if (view === 'family') {
    const accounts = await client
      .from('accounts')
      .select('id')
      .eq('visibility', 'family')
      .is('deleted_at', null);
    if (accounts.error) throw new Error(accounts.error.message);
    const ids = (accounts.data ?? []).map((account) => account.id);
    if (ids.length === 0) return null;
    query = query.in('account_id', ids);
  }
  const { data, error } = await query.maybeSingle();

  if (error) throw new Error(error.message);

  return data?.date ?? null;
}
