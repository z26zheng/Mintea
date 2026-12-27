import type { BalanceSnapshot } from './balanceHistory';
import type { AccountRow } from '../types/database';
import type { FinancialChartPoint, FinancialMetric } from './financialCharts';

type BalanceChangeEndpoint = Omit<FinancialChartPoint, 'valueCents'> & { valueCents: number | null };

export type BalanceChangePeriod = {
  metric: Exclude<FinancialMetric, 'cashFlow'>;
  first: BalanceChangeEndpoint;
  last: BalanceChangeEndpoint;
  currency: string;
};

export type BalanceChangeScope = BalanceChangePeriod & {
  viewerId: string;
  householdId: string;
};

type Snapshot = { date: string; cents: number };
type UnverifiedSnapshot = { date: string; currency: string | null };

export type AccountBalanceChange = {
  id: string;
  name: string;
  hidden: boolean;
  asset: boolean;
  start: Snapshot | null;
  end: Snapshot | null;
  unverifiedStart: UnverifiedSnapshot | null;
  unverifiedEnd: UnverifiedSnapshot | null;
  changeCents: number | null;
};

export type BalanceChangeSummary = {
  comparable: AccountBalanceChange[];
  newBalances: AccountBalanceChange[];
  missing: AccountBalanceChange[];
  unverified: AccountBalanceChange[];
  changeCents: number;
  newBalanceCents: number;
};

function check(condition: unknown): asserts condition {
  if (!condition) throw new Error('The account details no longer match this chart. Refresh the balances and try again.');
}

function exact(value: number) {
  if (!Number.isSafeInteger(value)) throw new RangeError('These account amounts are too large to compare accurately.');
  return value;
}

function validDate(date: unknown): date is string {
  if (typeof date !== 'string' || date.startsWith('0000-') || !/^\d{4}-\d\d-\d\d$/.test(date)) return false;
  const stamp = Date.parse(date + 'T00:00:00Z');
  return Number.isFinite(stamp) && new Date(stamp).toISOString().slice(0, 10) === date;
}

// Navigation carries dates only. Resolve against the newly loaded history so
// a corrected snapshot or a missing opening balance stays visible.
export function balanceHistoryComparison(snapshots: readonly BalanceSnapshot[], from: unknown, to: unknown) {
  if (!validDate(from) || !validDate(to) || from >= to) return null;
  return [from, to].map((asOf) => {
    let source: BalanceSnapshot | null = null;
    for (const row of snapshots) {
      if (row.date <= asOf && (!source || row.date > source.date)) source = row;
    }
    return { asOf, source };
  });
}

export type ReadingComparison = {
  readings: NonNullable<ReturnType<typeof balanceHistoryComparison>>;
  change: { kind: 'missing' | 'carried' | 'outOfRange' | 'unverifiedCurrency' | 'differentCurrency' } | { kind: 'recorded'; cents: number };
};

/** A liability is displayed as an amount owed. Its sign differs from its contribution to net worth. */
export function compareRecordedBalances(
  snapshots: readonly BalanceSnapshot[], from: unknown, to: unknown, today: string, isAsset: boolean,
  requireCurrency = false,
): ReadingComparison | null {
  const readings = balanceHistoryComparison(snapshots, from, to);
  if (!readings || !validDate(today) || readings[1]!.asOf > today) return null;
  const start = readings[0]!.source;
  const end = readings[1]!.source;
  if (!start || !end) return { readings, change: { kind: 'missing' } };
  if (requireCurrency && (!start.currency || !end.currency)) return { readings, change: { kind: 'unverifiedCurrency' } };
  if (start.currency && end.currency && start.currency !== end.currency) return { readings, change: { kind: 'differentCurrency' } };
  if (!Number.isSafeInteger(start.balanceCents) || !Number.isSafeInteger(end.balanceCents)) {
    return { readings, change: { kind: 'outOfRange' } };
  }
  // A single observation carried to both dates tells us nothing about movement.
  if (start.date === end.date) return { readings, change: { kind: 'carried' } };
  const cents = (end.balanceCents - start.balanceCents) * (isAsset ? 1 : -1) || 0;
  return { readings, change: Number.isSafeInteger(cents) ? { kind: 'recorded', cents } : { kind: 'outOfRange' } };
}

/** Newest recorded snapshots first. Older readings remain visible on their own
 * dates when an intervening reading cannot join this currency series. */
export function recordedBalanceChartSeries(snapshots: readonly BalanceSnapshot[], currency: string, isAsset: boolean) {
  const result: FinancialChartPoint[] = [];
  for (const row of snapshots) {
    if (row.currency !== currency.toUpperCase()) {
      const newer = result.at(-1);
      if (newer) newer.breakBefore = true;
      continue;
    }
    result.push({ date: row.date, valueCents: row.balanceCents * (isAsset ? 1 : -1),
      coverage: { eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: row.date } });
    if (result.length >= 90) break;
  }
  return result.reverse();
}

function snapshot(date: unknown, value: unknown, currency: unknown, asOf: string, selected: string, reverse: boolean) {
  if (date === null && value === null && (currency === undefined || currency === null)) {
    return { balance: null, unverified: null };
  }
  check(validDate(date) && date <= asOf);
  if (value === null) {
    check(currency === null || (typeof currency === 'string' && /^[A-Z]{3}$/.test(currency) && currency !== selected));
    return { balance: null, unverified: { date, currency } };
  }
  check(typeof value === 'number' && (currency === undefined || currency === selected));
  return { balance: { date, cents: exact(reverse ? -value : value) || 0 }, unverified: null };
}

function verifyEndpoint(rows: AccountBalanceChange[], key: 'start' | 'end', point: BalanceChangeEndpoint) {
  const coverage = point.coverage;
  check(coverage && coverage.eligibleAccounts === rows.length);
  let total = 0n;
  let covered = 0;
  let recorded = 0;
  let unverified = 0;
  let latest = '';
  for (const row of rows) {
    if (key === 'start' ? row.unverifiedStart : row.unverifiedEnd) unverified += 1;
    const balance = row[key];
    if (!balance) continue;
    total += BigInt(balance.cents);
    covered += 1;
    if (balance.date === point.date) recorded += 1;
    if (balance.date > latest) latest = balance.date;
  }
  check(covered === coverage.coveredAccounts && recorded === coverage.recordedAccounts &&
    unverified === (coverage.unverifiedAccounts ?? 0) &&
    (latest || null) === coverage.lastRecordedDate);
  check(covered === 0 ? point.valueCents === null
    : point.valueCents !== null && total === BigInt(exact(point.valueCents)));
}

/**
 * Check the identity, date, coverage and signed cents behind each endpoint.
 * A missing opening snapshot is a change of coverage, never a zero balance.
 */
export function reconcileBalanceChanges(
  evidence: unknown, accounts: readonly AccountRow[], scope: BalanceChangeScope,
): BalanceChangeSummary {
  const { first, last, metric, currency, viewerId, householdId } = scope;
  check(validDate(first.date) && validDate(last.date) && first.date < last.date);
  check(Array.isArray(evidence) && viewerId && householdId && /^[A-Z]{3}$/.test(currency));
  const eligible = accounts.filter((a) =>
    a.household_id === householdId && a.deleted_at === null && !a.merged_into_account_id && a.include_in_net_worth &&
    (a.visibility === 'family' || a.owner_user_id === viewerId) && a.currency.toUpperCase() === currency &&
    (metric === 'netWorth' || (metric === 'assets' && a.is_asset) || (metric === 'liabilities' && !a.is_asset) ||
      (metric === 'cash' && a.is_asset && a.type === 'depository')));
  const byId = new Map(eligible.map((account) => [account.id, account]));
  check(byId.size === eligible.length && byId.size === evidence.length);
  const rows: AccountBalanceChange[] = [];
  for (const record of evidence) {
    check(record && typeof record.accountId === 'string' && typeof record.revision === 'string');
    const account = byId.get(record.accountId);
    check(account && record.revision === account.updated_at);
    byId.delete(account.id);
    const { balance: start, unverified: unverifiedStart } = snapshot(record.startDate, record.startCents,
      record.startCurrency, first.date, currency, metric === 'liabilities');
    const { balance: end, unverified: unverifiedEnd } = snapshot(record.endDate, record.endCents,
      record.endCurrency, last.date, currency, metric === 'liabilities');
    const startSource = start ?? unverifiedStart;
    const endSource = end ?? unverifiedEnd;
    if (startSource) check(endSource && endSource.date >= startSource.date);
    // A shared source must have the same value or the same unverified currency.
    if (endSource && endSource.date <= first.date) {
      check(startSource?.date === endSource.date && start?.cents === end?.cents &&
        unverifiedStart?.currency === unverifiedEnd?.currency);
    }
    const changeCents = start && end ? exact(end.cents - start.cents) : null;
    rows.push({
      id: account.id, name: account.name, hidden: account.is_hidden, asset: account.is_asset,
      start, end, unverifiedStart, unverifiedEnd, changeCents,
    });
  }
  verifyEndpoint(rows, 'start', first);
  verifyEndpoint(rows, 'end', last);
  const nameOrder = (a: AccountBalanceChange, b: AccountBalanceChange) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id);
  const comparable = rows.filter(({ start, end }) => start && end).sort((a, b) =>
    Math.abs(b.changeCents!) - Math.abs(a.changeCents!) || nameOrder(a, b));
  const newBalances = rows.filter(({ start, end, unverifiedStart }) => !start && end && !unverifiedStart).sort((a, b) =>
    Math.abs(b.end!.cents) - Math.abs(a.end!.cents) || nameOrder(a, b));
  const missing = rows.filter(({ end, unverifiedStart, unverifiedEnd }) => !end && !unverifiedStart && !unverifiedEnd).sort(nameOrder);
  const unverified = rows.filter(({ unverifiedStart, unverifiedEnd }) => unverifiedStart || unverifiedEnd).sort(nameOrder);
  const changeCents = exact(Number(comparable.reduce((sum, row) => sum + BigInt(row.changeCents!), 0n)));
  const newBalanceCents = exact(Number(newBalances.reduce((sum, row) => sum + BigInt(row.end!.cents), 0n)));
  return { comparable, newBalances, missing, unverified, changeCents, newBalanceCents };
}
