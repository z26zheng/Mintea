import { centsToCsvAmount, toCsv } from './csv';
import { parseDelimitedCsvFile, type CsvAmountFormat } from './csvImport';
import { csvDecimal, csvNumberFormat } from './csvNumbers';
import { isValidIsoDate, type IsoDate } from './dates';
import { manualAccountContribution, parseManualAccountAmount } from './manualAccounts';

export const MAX_BALANCE_HISTORY_IMPORT = 500;

export type BalanceSnapshot = { date: IsoDate; balanceCents: number; currency?: string | null; exactBalanceCents?: string };
type DenominatedSnapshot = { date: IsoDate; balanceCents: number; currency: string };
export type BalanceHistoryChange = DenominatedSnapshot & { expectedBalanceCents: number | null; expectedCurrency: string | null };

export function isHistoricalBalanceDate(date: string, today: IsoDate): boolean {
  return isValidIsoDate(date) && date >= '1900-01-01' && date < today;
}

export function balanceHistoryCsv(snapshots: readonly BalanceSnapshot[], isAsset: boolean): string {
  const rows = snapshots.map(({ date, balanceCents, exactBalanceCents, currency }) => {
    if (!isValidIsoDate(date) || (currency != null && !/^[A-Z]{3}$/.test(currency)) ||
        (exactBalanceCents === undefined ? !Number.isSafeInteger(balanceCents) : !/^-?\d+$/.test(exactBalanceCents))) {
      throw new Error('Could not verify a recorded balance for export.');
    }
    const cents = BigInt(exactBalanceCents ?? balanceCents);
    return { date, balance: centsToCsvAmount(isAsset ? cents : -cents), currency };
  });
  return toCsv(rows, [
    { header: 'Date', value: (row) => row.date },
    { header: 'Balance', value: (row) => row.balance },
    { header: 'Currency', value: (row) => row.currency },
  ]);
}

export function readBalanceHistoryCsv(
  source: string,
  account: { currency: string; is_asset: boolean },
  today: IsoDate,
  format?: CsvAmountFormat,
): DenominatedSnapshot[] {
  const result = previewBalanceHistoryCsv(source, account, today, format);
  if (result.choice) throw new Error('CSV record ' + result.choice.line + ' · Choose a number format for the balance.');
  return result.snapshots;
}

export function previewBalanceHistoryCsv(
  source: string,
  account: { currency: string; is_asset: boolean },
  today: IsoDate,
  format?: CsvAmountFormat,
) {
  const { grid, lines } = parseDelimitedCsvFile(source);
  const [head, ...rows] = grid;
  const columns = head?.map((cell) => cell.trim().toLowerCase()) ?? [];
  const [dateIndex, balanceIndex, currencyIndex] = ['date', 'balance', 'currency']
    .map((name) => columns.indexOf(name)) as [number, number, number];
  if (columns.length !== 3 || [dateIndex, balanceIndex, currencyIndex].includes(-1)) {
    throw new Error('Use the three CSV headers Date, Balance, and Currency.');
  }
  if (rows.length === 0 || rows.length > MAX_BALANCE_HISTORY_IMPORT) {
    throw new Error('Include between 1 and 500 snapshots in the CSV.');
  }

  const { choice, detected } = csvNumberFormat(rows.map((row, index) => ({
    field: 'balance', raw: row[balanceIndex] ?? '', line: lines[index + 1] ?? index + 2,
  })));
  if (choice && !format) return { choice, snapshots: null };

  const seen = new Set<IsoDate>();
  const snapshots = rows.map((row, index) => {
    const message = (problem: string) => new Error('CSV record ' + (lines[index + 1] ?? index + 2) + ' · ' + problem);
    const date = row[dateIndex]?.trim() ?? '';
    if (row.length !== 3 || !isHistoricalBalanceDate(date, today)) {
      throw message('Enter a date before today as YYYY-MM-DD.');
    }
    if (row[currencyIndex]?.trim().toUpperCase() !== account.currency) {
      throw message('Use ' + account.currency + ', the selected account currency.');
    }
    const amount = parseManualAccountAmount(csvDecimal(row[balanceIndex] ?? '', format ?? detected) ?? '');
    if (amount === null) throw message('Enter a balance with up to two decimal places.');
    if (seen.has(date)) throw message('Include only one balance per date.');
    seen.add(date);
    return { date, balanceCents: manualAccountContribution(amount, account.is_asset), currency: account.currency };
  }).sort((a, b) => b.date.localeCompare(a.date));
  return { choice: null, snapshots };
}

export function prepareBalanceHistoryChanges(
  incoming: readonly DenominatedSnapshot[],
  current: readonly BalanceSnapshot[],
): BalanceHistoryChange[] {
  const byDate = new Map(current.map((row) => [row.date, row]));
  return incoming.map((row) => {
    const previous = byDate.get(row.date);
    return { ...row, expectedBalanceCents: previous?.balanceCents ?? null, expectedCurrency: previous?.currency ?? null };
  });
}
