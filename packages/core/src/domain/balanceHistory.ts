import { parseCsv } from './csvImport';
import { isValidIsoDate, type IsoDate } from './dates';
import { manualAccountContribution, parseManualAccountAmount } from './manualAccounts';

export const MAX_BALANCE_HISTORY_IMPORT = 500;

export type BalanceSnapshot = { date: IsoDate; balanceCents: number; currency?: string | null; exactBalanceCents?: string };
export type BalanceHistoryChange = BalanceSnapshot & { expectedBalanceCents: number | null };

export function isHistoricalBalanceDate(date: string, today: IsoDate): boolean {
  return isValidIsoDate(date) && date >= '1900-01-01' && date < today;
}

export function readBalanceHistoryCsv(
  source: string,
  account: { currency: string; is_asset: boolean },
  today: IsoDate,
): BalanceSnapshot[] {
  const [head, ...rows] = parseCsv(source);
  const columns = head?.map((cell) => cell.trim().toLowerCase()) ?? [];
  const [dateIndex, balanceIndex, currencyIndex] = ['date', 'balance', 'currency']
    .map((name) => columns.indexOf(name)) as [number, number, number];
  if (columns.length !== 3 || [dateIndex, balanceIndex, currencyIndex].includes(-1)) {
    throw new Error('Use the three CSV headers Date, Balance, and Currency.');
  }
  if (rows.length === 0 || rows.length > MAX_BALANCE_HISTORY_IMPORT) {
    throw new Error('Include between 1 and 500 snapshots in the CSV.');
  }

  const seen = new Set<IsoDate>();
  return rows.map((row, index) => {
    const message = (problem: string) => new Error('CSV record ' + (index + 2) + ' · ' + problem);
    const date = row[dateIndex]?.trim() ?? '';
    if (row.length !== 3 || !isHistoricalBalanceDate(date, today)) {
      throw message('Enter a date before today as YYYY-MM-DD.');
    }
    if (row[currencyIndex]?.trim().toUpperCase() !== account.currency) {
      throw message('Use ' + account.currency + ', the selected account currency.');
    }
    const amount = parseManualAccountAmount(row[balanceIndex] ?? '');
    if (amount === null) throw message('Enter a balance with up to two decimal places.');
    if (seen.has(date)) throw message('Include only one balance per date.');
    seen.add(date);
    return { date, balanceCents: manualAccountContribution(amount, account.is_asset) };
  }).sort((a, b) => b.date.localeCompare(a.date));
}

export function prepareBalanceHistoryChanges(
  incoming: readonly BalanceSnapshot[],
  current: readonly BalanceSnapshot[],
): BalanceHistoryChange[] {
  const byDate = new Map(current.map((row) => [row.date, row.balanceCents]));
  return incoming.map((row) => ({ ...row, expectedBalanceCents: byDate.get(row.date) ?? null }));
}
