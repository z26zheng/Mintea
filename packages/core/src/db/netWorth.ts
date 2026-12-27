import { firstBalanceDate } from './firstBalanceDate';
import type { MinteaClient } from './client';
import { unwrap } from './client';
import type { DateRange, IsoDate } from '../domain/dates';
import { normalizeHistoryCurrency, readFinancialHistory } from '../domain/financialCharts';
import type { NetWorthPoint } from '../domain/netWorth';

/** Daily signed balance totals in one currency, starting at the first snapshot. */
export async function fetchNetWorthSeries(
  client: MinteaClient,
  range: DateRange,
  currency = 'USD',
): Promise<NetWorthPoint[]> {
  const selectedCurrency = normalizeHistoryCurrency(currency);
  const rows = await readFinancialHistory(range, async ({ start, end }) => unwrap(
    await client.rpc('net_worth_series', {
      p_start: start,
      p_end: end,
      ...(selectedCurrency === 'USD' ? {} : { p_currency: selectedCurrency }),
    }),
  ), true);

  return rows.map((row) => ({
    date: row.day,
    assetsCents: row.assets_cents,
    liabilitiesCents: row.liabilities_cents,
    netCents: row.net_cents,
  }));
}

/** Oldest snapshot for a visible, net-worth-eligible account in this currency. */
export async function fetchEarliestBalanceDate(
  client: MinteaClient,
  currency = 'USD',
): Promise<IsoDate | null> {
  const selectedCurrency = normalizeHistoryCurrency(currency);
  return firstBalanceDate(client, selectedCurrency);
}
