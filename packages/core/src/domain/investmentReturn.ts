import type { AccountRow, InvestmentCashFlowRow } from '../types/database';
import type { BalanceSnapshot } from './balanceHistory';

const DAY_MS = 86_400_000;
const BASIS_POINTS = 10_000n;
export type InvestmentBalanceSnapshot = BalanceSnapshot & { currency: string | null };

function calendarDay(value: string): number | null {
  if (!/^(?!0000)\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value ? date.getTime() / DAY_MS : null;
}

function safeCents(value: bigint) {
  const cents = Number(value);
  return Number.isSafeInteger(cents) ? cents : null;
}

export function isInvestmentReturnAccount(account: Pick<AccountRow, 'type' | 'is_asset' | 'is_hidden' | 'deleted_at' | 'merged_into_account_id' | 'currency'>) {
  return account.type === 'investment' && account.is_asset && !account.is_hidden && !account.deleted_at
    && !account.merged_into_account_id && /^[A-Z]{3}$/.test(account.currency);
}

function isNonnegativeBalance(balanceCents: number) {
  return Number.isSafeInteger(balanceCents) && balanceCents >= 0;
}

/** Only unambiguous balances on completed days can serve as endpoints. */
export function selectableInvestmentReturnBalances(snapshots: readonly InvestmentBalanceSnapshot[], today: string, currency: string) {
  if (calendarDay(today) === null || !/^[A-Z]{3}$/.test(currency)) return [];
  const seen = new Set<string>();
  const duplicates = new Set<string>();
  for (const { date } of snapshots) {
    if (seen.has(date)) duplicates.add(date);
    seen.add(date);
  }
  return snapshots.filter((row) => row.currency === currency && row.date < today && calendarDay(row.date) !== null
    && isNonnegativeBalance(row.balanceCents) && !duplicates.has(row.date))
    .sort((a, b) => b.date.localeCompare(a.date));
}

/** Open on the last recorded completed day, using a roughly monthly interval when available. */
export function defaultInvestmentReturnPeriod(snapshots: readonly InvestmentBalanceSnapshot[], today: string, currency: string) {
  const selectable = selectableInvestmentReturnBalances(snapshots, today, currency);
  if (selectable.length < 2) return null;
  // Keep incompatible currency observations as boundaries, even when they cannot be endpoints.
  const recorded = [...selectable, ...snapshots.filter((row) => row.currency !== currency && row.date < today && calendarDay(row.date) !== null)]
    .sort((a, b) => b.date.localeCompare(a.date));
  const endIndex = recorded.findIndex((row, index) => row.currency === currency && recorded[index + 1]?.currency === currency);
  if (endIndex < 0) return null;
  let first = endIndex;
  while (recorded[first + 1]?.currency === currency) first++;
  const end = recorded[endIndex]!;
  const target = calendarDay(end.date)! - 30;
  const candidates = recorded.slice(endIndex + 1, first + 1);
  const distance = (row: InvestmentBalanceSnapshot) => Math.abs(calendarDay(row.date)! - target);
  const start = candidates.reduce((closest, row) => distance(row) < distance(closest) ? row : closest);
  return start.date < end.date ? { start: start.date, end: end.date } : null;
}

/** Find an exact completed-day range shared by the two recorded histories. */
export function defaultInvestmentComparisonPeriod(
  first: readonly InvestmentBalanceSnapshot[], second: readonly InvestmentBalanceSnapshot[], today: string, currency: string,
) {
  const secondDates = new Set(selectableInvestmentReturnBalances(second, today, currency).map(({ date }) => date));
  const common = selectableInvestmentReturnBalances(first, today, currency).filter(({ date }) => secondDates.has(date));
  const otherCurrencies = [...first, ...second].filter(row => row.currency !== currency);
  return defaultInvestmentReturnPeriod([...common, ...otherCurrencies], today, currency);
}

type InvestmentFlow = Pick<InvestmentCashFlowRow, 'flow_date' | 'direction' | 'amount_cents' | 'currency'>;

type ReturnInputs = {
  opening: InvestmentBalanceSnapshot;
  closing: InvestmentBalanceSnapshot;
  observations: readonly InvestmentBalanceSnapshot[];
  today: string;
  currency: string;
  flows: readonly InvestmentFlow[];
};

type InvalidInput = { kind: 'invalid-period' | 'invalid-balance' | 'invalid-flow' | 'mixed-currency' };
type UnavailableReturn = InvalidInput | { kind: 'nonpositive-capital' | 'out-of-range' };

export type InvestmentReturn =
  | { kind: 'ready'; basisPoints: number; depositsCents: number | null; withdrawalsCents: number | null; investmentChangeCents: number | null }
  | UnavailableReturn;

export type TimeWeightedInvestmentReturn =
  | { kind: 'ready'; basisPoints: number; flowValuations: InvestmentBalanceSnapshot[] }
  | { kind: 'missing-flow-valuation'; date: string }
  | { kind: 'invalid-valuation' | 'negative-adjusted-value'; date: string }
  | UnavailableReturn;

/** Read a user-entered total return as hundredths of one percent. */
export function parseInvestmentBenchmarkReturn(value: string): number | null {
  const text = value.trim().replace(/^−/, '-').replace(/\s*%$/, '');
  if (text.length > 24) return null;
  const match = /^([+-]?)(\d*)(?:[.,](\d{0,2}))?$/.exec(text);
  if (!match || !(match[2] || match[3])) return null;
  const magnitude = BigInt(match[2] || '0') * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  const basisPoints = match[1] === '-' ? -magnitude : magnitude;
  return basisPoints >= -BASIS_POINTS ? safeCents(basisPoints) : null;
}

/** Compare displayed period returns exactly, including differences above the safe integer limit. */
export function investmentBenchmarkDifference(accountBasisPoints: number, benchmarkBasisPoints: number): bigint {
  return BigInt(accountBasisPoints) - BigInt(benchmarkBasisPoints);
}

/** The reviewed period binds both return methods to the same observed account data. */
export function investmentReturnPeriodInputs<Flow extends InvestmentFlow & { id: string }>(
  data: { snapshots: readonly InvestmentBalanceSnapshot[]; flows: readonly Flow[] } | undefined,
  period: { start: string; end: string } | null,
) {
  const [openingBalance, duplicateOpening] = data?.snapshots.filter(({ date }) => date === period?.start) ?? [];
  const [closingBalance, duplicateClosing] = data?.snapshots.filter(({ date }) => date === period?.end) ?? [];
  const opening = duplicateOpening ? undefined : openingBalance;
  const closing = duplicateClosing ? undefined : closingBalance;
  const observations = period ? (data?.snapshots ?? []).filter(({ date }) => date > period.start && date < period.end) : [];
  const flows = period ? (data?.flows ?? []).filter(({ flow_date }) => flow_date > period.start && flow_date <= period.end) : [];
  const key = opening && closing ? JSON.stringify([
    opening, closing,
    observations.map(({ date, currency, balanceCents }) => [date, currency, balanceCents]),
    flows.map(({ id, flow_date, direction, amount_cents, currency }) => [id, flow_date, direction, amount_cents, currency]),
  ]) : null;
  return { opening, closing, observations, flows, key };
}

function validateReturnInputs({ opening, closing, observations, today, currency, flows }: ReturnInputs) {
  if (!/^[A-Z]{3}$/.test(currency) || opening.currency !== currency || closing.currency !== currency ||
      observations.some((row) => row.date > opening.date && row.date < closing.date && row.currency !== currency)) {
    return { kind: 'mixed-currency' } as const;
  }
  const start = calendarDay(opening.date);
  const end = calendarDay(closing.date);
  const current = calendarDay(today);
  if (start === null || end === null || current === null || start >= end || end >= current) return { kind: 'invalid-period' } as const;
  if (!isNonnegativeBalance(opening.balanceCents) || !isNonnegativeBalance(closing.balanceCents)) return { kind: 'invalid-balance' } as const;

  let deposits = 0n;
  let withdrawals = 0n;
  const flowsByDay = new Map<number, bigint>();
  for (const row of flows) {
    const day = calendarDay(row.flow_date);
    if (day === null) return { kind: 'invalid-flow' } as const;
    if (day <= start || day > end) continue;
    if (row.currency !== currency) return { kind: 'mixed-currency' } as const;
    if (!Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 || (row.direction !== 'deposit' && row.direction !== 'withdrawal')) {
      return { kind: 'invalid-flow' } as const;
    }
    const amount = BigInt(row.amount_cents);
    if (row.direction === 'deposit') deposits += amount;
    else withdrawals += amount;
    const net = row.direction === 'deposit' ? amount : -amount;
    flowsByDay.set(day, (flowsByDay.get(day) ?? 0n) + net);
  }
  return { kind: 'ready', start, end, deposits, withdrawals, flowsByDay } as const;
}

function roundedBasisPoints(change: bigint, capital: bigint) {
  const scaled = change * BASIS_POINTS;
  const magnitude = scaled < 0n ? -scaled : scaled;
  const rounded = (magnitude + capital / 2n) / capital;
  return safeCents(scaled < 0n ? -rounded : rounded);
}

/** Modified Dietz, with flows assumed at end of day in (opening, closing].
 * Multiply numerator and denominator by the day count so cents and weights
 * stay integers until the final rounding to one basis point. */
export function estimateInvestmentReturn(input: ReturnInputs): InvestmentReturn {
  const period = validateReturnInputs(input);
  if (period.kind !== 'ready') return period;
  const { start, end, deposits, withdrawals, flowsByDay } = period;
  const days = BigInt(end - start);
  let weighted = 0n;
  for (const [day, net] of flowsByDay) weighted += net * BigInt(end - day);

  const capital = BigInt(input.opening.balanceCents) * days + weighted;
  if (capital <= 0n) return { kind: 'nonpositive-capital' };
  const change = BigInt(input.closing.balanceCents) - BigInt(input.opening.balanceCents) - (deposits - withdrawals);
  const basisPoints = roundedBasisPoints(change * days, capital);
  if (basisPoints === null) return { kind: 'out-of-range' };
  return { kind: 'ready', basisPoints, depositsCents: safeCents(deposits), withdrawalsCents: safeCents(withdrawals), investmentChangeCents: safeCents(change) };
}

/** Multiply factors in balanced groups so an old journal does not repeatedly
 * multiply an increasingly large result by one balance. */
function product(values: readonly bigint[], start = 0, end = values.length): bigint {
  if (start === end) return 1n;
  if (end - start === 1) return values[start]!;
  const midpoint = Math.floor((start + end) / 2);
  return product(values, start, midpoint) * product(values, midpoint, end);
}

/** Exact compounding under the confirmed end-of-day convention. A recorded
 * closing value includes that day's cash flows, so subtract the net flow to
 * find the pre-flow value and then carry the recorded value into the next
 * subperiod. Days without flows need no intervening price or interpolation. */
export function timeWeightedInvestmentReturn(input: ReturnInputs): TimeWeightedInvestmentReturn {
  const period = validateReturnInputs(input);
  if (period.kind !== 'ready') return period;
  const { start, end, flowsByDay } = period;
  if (input.opening.balanceCents === 0) return { kind: 'nonpositive-capital' };

  const observations = new Map<number, InvestmentBalanceSnapshot>([[end, input.closing]]);
  for (const row of input.observations) {
    if (row.date <= input.opening.date || row.date >= input.closing.date) continue;
    const day = calendarDay(row.date);
    if (day === null || !Number.isSafeInteger(row.balanceCents) || row.balanceCents < 0 || observations.has(day)) {
      return { kind: 'invalid-valuation', date: row.date };
    }
    // A recorded zero within the period establishes an interruption in capital.
    if (row.balanceCents === 0) return { kind: 'nonpositive-capital' };
    observations.set(day, row);
  }

  const flowValuations: InvestmentBalanceSnapshot[] = [];
  const numerators: bigint[] = [];
  const denominators: bigint[] = [];
  let invested = BigInt(input.opening.balanceCents);
  const boundaries = [...new Set([...flowsByDay.keys(), end])].sort((a, b) => a - b);
  for (const day of boundaries) {
    const valuation = observations.get(day);
    if (!valuation) return { kind: 'missing-flow-valuation', date: new Date(day * DAY_MS).toISOString().slice(0, 10) };
    const closing = BigInt(valuation.balanceCents);
    const beforeFlow = closing - (flowsByDay.get(day) ?? 0n);
    if (beforeFlow < 0n) return { kind: 'negative-adjusted-value', date: valuation.date };
    if (flowsByDay.has(day)) flowValuations.push(valuation);
    numerators.push(beforeFlow);
    denominators.push(invested);
    invested = closing;
  }

  if (numerators.includes(0n)) return { kind: 'ready', basisPoints: -10_000, flowValuations };
  const capital = product(denominators);
  const basisPoints = roundedBasisPoints(product(numerators) - capital, capital);
  if (basisPoints === null) return { kind: 'out-of-range' };
  return { kind: 'ready', basisPoints, flowValuations };
}
