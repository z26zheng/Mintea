import type { AccountRow } from '../types/database';
import type { ReferenceRateSet } from '../db/referenceRates';

/** Covers an ordinary weekend and the adjacent bank holidays. Always show
 * the actual publication date. Beyond four calendar days keep totals apart. */
export const MAX_REFERENCE_AGE_DAYS = 4;

// Intersection of the ECB basket with the currencies supported by both
// manual entry and the corresponding database validation.
export const NET_WORTH_CURRENCIES = Object.freeze(
  'AUD BRL CAD CHF CNY CZK DKK EUR GBP HKD ILS INR MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR'.split(' '),
);

type Balance = Pick<AccountRow, 'id' | 'household_id' | 'owner_user_id' | 'visibility' | 'currency' | 'include_in_net_worth' | 'is_hidden'
  | 'current_balance_cents' | 'deleted_at' | 'merged_into_account_id'>;

type NativeTotal = {
  currency: string;
  accounts: number;
  hidden: number;
  cents: number;
};
export type NetWorthBreakdown = {
  kind: 'ready';
  included: number;
  hidden: number;
  excluded: number;
  totals: NativeTotal[];
} | { kind: 'unavailable' | 'limit' | 'empty' };

export function worthByCurrency(accounts: readonly Balance[], householdId: string, viewerId: string): NetWorthBreakdown {
  const grouped = new Map<string, { cents: bigint; accounts: number; hidden: number }>();
  const ids = new Set<string>();
  let hidden = 0;
  let excluded = 0;
  for (const account of accounts) {
    if (account.deleted_at === undefined) return { kind: 'unavailable' };
    if (account.deleted_at !== null || account.merged_into_account_id != null) continue;
    if (!householdId || account.household_id !== householdId || !viewerId || !account.id || ids.has(account.id) ||
        (account.visibility !== 'family' && (account.visibility !== 'private' || account.owner_user_id !== viewerId)) ||
        typeof account.is_hidden !== 'boolean' || typeof account.include_in_net_worth !== 'boolean') {
      return { kind: 'unavailable' };
    }
    ids.add(account.id);
    if (!account.include_in_net_worth) { excluded++; continue; }
    const currency = typeof account.currency === 'string' ? account.currency.trim().toUpperCase() : '';
    if (!/^[A-Z]{3}$/.test(currency)) return { kind: 'unavailable' };
    if (!Number.isSafeInteger(account.current_balance_cents)) return { kind: 'limit' };
    const group = grouped.get(currency) ?? { cents: 0n, accounts: 0, hidden: 0 };
    group.cents += BigInt(account.current_balance_cents);
    group.accounts++;
    // As in summarizeNetWorth, hidden affects the list, not inclusion.
    if (account.is_hidden) { group.hidden++; hidden++; }
    grouped.set(currency, group);
  }
  if (!grouped.size) return { kind: 'empty' };
  const totals: NativeTotal[] = [];
  for (const [currency, group] of grouped) {
    const cents = Number(group.cents);
    if (!Number.isSafeInteger(cents)) return { kind: 'limit' };
    totals.push({ currency, accounts: group.accounts, hidden: group.hidden, cents });
  }
  totals.sort((a, b) => a.currency.localeCompare(b.currency));
  return { kind: 'ready', included: ids.size - excluded, excluded, hidden, totals };
}

export type NetWorthEstimate =
  | { kind: 'estimated'; currency: string; cents: number; roundingCents: number; publishedOn: string;
      ageDays: number; contributions: (NativeTotal & { convertedCents: number })[] }
  | { kind: 'unsupported' | 'missing'; currencies: string[] }
  | { kind: 'stale'; publishedOn: string }
  | { kind: 'unavailable' | 'limit' | 'empty' };

function utcDate(day: string, earliest = '1999-01-04') {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || day < earliest) return NaN;
  const value = Date.parse(day + 'T00:00:00Z');
  return Number.isFinite(value) && new Date(value).toISOString().slice(0, 10) === day ? value : NaN;
}

function exactRate(value: string | undefined) {
  if (typeof value !== 'string' || !/^\d{1,12}(?:\.\d{1,16})?$/.test(value) || !/[1-9]/.test(value)) return null;
  const [whole, fraction = ''] = value.split('.');
  return BigInt(whole! + fraction.padEnd(16, '0'));
}

function roundCents(numerator: bigint, denominator: bigint) {
  const magnitude = numerator < 0n ? -numerator : numerator;
  const amount = (magnitude + denominator / 2n) / denominator;
  return numerator < 0n ? -amount : amount;
}

/** One publication for the entire view. Compute N × quote(target) / quote(N)
 * directly in integer hundredths. Round the combined fraction just once,
 * half away from zero. The separate rounding line reconciles displayed rows. */
export function estimateNetWorth(
  breakdown: NetWorthBreakdown,
  displayCurrency: string,
  asOf: string,
  publication: ReferenceRateSet | null,
): NetWorthEstimate {
  if (breakdown.kind !== 'ready') return { kind: breakdown.kind };
  const codes = [...new Set([displayCurrency, ...breakdown.totals.map((row) => row.currency)])];
  const unsupported = codes.filter((code) => !NET_WORTH_CURRENCIES.includes(code));
  if (unsupported.length) return { kind: 'unsupported', currencies: unsupported };
  if (!publication) return { kind: 'missing', currencies: codes };
  const { publishedOn, rates } = publication;
  const day = utcDate(publishedOn);
  const ageDays = (utcDate(asOf) - day) / 86_400_000;
  if (publication.source !== 'ecb' || publication.baseCurrency !== 'EUR' || rates?.EUR !== '1' ||
      !Number.isInteger(ageDays) || ageDays < 0 || [0, 6].includes(new Date(day).getUTCDay())) return { kind: 'unavailable' };
  if (ageDays > MAX_REFERENCE_AGE_DAYS) return { kind: 'stale', publishedOn };
  const missing = codes.filter((code) => !Object.prototype.hasOwnProperty.call(rates, code) || exactRate(rates[code]) === null);
  if (missing.length) return { kind: 'missing', currencies: missing };

  const target = exactRate(rates[displayCurrency])!;
  const contributions = [];
  let numerator = 0n;
  let denominator = 1n;
  let displayed = 0n;
  for (const row of breakdown.totals) {
    if (!Number.isSafeInteger(row.cents)) return { kind: 'limit' };
    const source = exactRate(rates[row.currency])!;
    const part = BigInt(row.cents) * target;
    numerator = numerator * source + part * denominator;
    denominator *= source;
    const rounded = roundCents(part, source);
    const convertedCents = Number(rounded);
    if (!Number.isSafeInteger(convertedCents)) return { kind: 'limit' };
    displayed += rounded;
    contributions.push({ ...row, convertedCents });
  }
  const total = roundCents(numerator, denominator);
  const cents = Number(total);
  if (!Number.isSafeInteger(cents)) return { kind: 'limit' };
  return { kind: 'estimated', currency: displayCurrency, publishedOn, ageDays, cents,
    roundingCents: Number(total - displayed), contributions };
}

export const HISTORICAL_WORTH_DAYS = 90;

export function historicalWorthFirstDate(asOf: string) {
  return new Date(utcDate(asOf) - (HISTORICAL_WORTH_DAYS - 1) * 86_400_000).toISOString().slice(0, 10);
}

export type HistoricalWorthScope = { viewerId: string; householdId: string; asOf: string; start: string; end: string };
type HistoricalObservation = { date: string; cents: number };
type HistoricalEntry = {
  account: AccountRow;
  opening: HistoricalObservation | null;
  closing: HistoricalObservation | null;
  unverifiedDates: string[];
};
type EstimatedWorth = Extract<NetWorthEstimate, { kind: 'estimated' }>;
type WorthFailure = Exclude<NetWorthEstimate, EstimatedWorth>;
export type HistoricalWorth =
  | { kind: 'ready'; opening: EstimatedWorth; closing: EstimatedWorth; entries: HistoricalEntry[]; newAccounts: number;
      changeCents: number; balanceChangeCents: number; rateChangeCents: number; newBalanceCents: number; roundingCents: number }
  | { kind: 'unverified-currency'; count: number }
  | { kind: 'missing-closing'; count: number }
  | { kind: 'missing-opening' }
  | { kind: 'limit' }
  | { kind: 'endpoint-unavailable'; date: string; estimate: WorthFailure };

export function isHistoricalWorthRange(asOf: string, start: string, end: string) {
  return [asOf, start, end].every((date) => Number.isFinite(utcDate(date))) &&
    start >= historicalWorthFirstDate(asOf) && start < end && end <= asOf;
}

function readHistoricalObservation(date: unknown, cents: unknown, asOf: string): HistoricalObservation | null {
  if (date === null && cents === null) return null;
  if (typeof date !== 'string' || !Number.isFinite(utcDate(date, '0001-01-01')) || date > asOf ||
      typeof cents !== 'string' || !/^-?(?:0|[1-9]\d{0,18})$/.test(cents)) {
    throw new Error('Couldn’t verify the recorded balance dates and amounts.');
  }
  const value = Number(cents);
  if (!Number.isSafeInteger(value)) throw new RangeError('A recorded balance is outside the supported range.');
  return { date, cents: value };
}

export function readHistoricalWorthEntries(rows: unknown, accounts: readonly AccountRow[], scope: HistoricalWorthScope): HistoricalEntry[] {
  const invalid = new Error('The visible accounts changed. Refresh Accounts and compare again.');
  if (!isHistoricalWorthRange(scope.asOf, scope.start, scope.end) || !Array.isArray(rows)) throw invalid;
  const included = accounts.filter((account) => account.deleted_at === null && !account.merged_into_account_id && account.include_in_net_worth);
  const remaining = new Map(included.map((account) => [account.id, account]));
  if (remaining.size !== included.length || remaining.size !== rows.length) throw invalid;

  return rows.map((row) => {
    if (!row || typeof row !== 'object' || typeof row.accountId !== 'string') throw invalid;
    const account = remaining.get(row.accountId);
    if (!account || account.household_id !== scope.householdId ||
      (account.visibility !== 'family' && (account.visibility !== 'private' || account.owner_user_id !== scope.viewerId)) ||
      account.updated_at !== row.revision || account.currency.trim().toUpperCase() !== row.currency) throw invalid;
    remaining.delete(row.accountId);

    // Keep missing coverage distinct from a balance with unknown currency.
    // An earlier server response lacking currency evidence must also pause the comparison.
    const unverifiedDates: string[] = [];
    for (const [date, currency, asOf] of [
      [row.startDate, row.startCurrency, scope.start], [row.endDate, row.endCurrency, scope.end],
    ]) {
      if (date === null) {
        if (currency != null) throw invalid;
      } else if (currency !== row.currency) {
        if (typeof date !== 'string' || !Number.isFinite(utcDate(date, '0001-01-01')) || date > asOf) throw invalid;
        if (!unverifiedDates.includes(date)) unverifiedDates.push(date);
      }
    }
    if (unverifiedDates.length) return { account, opening: null, closing: null, unverifiedDates };

    const opening = readHistoricalObservation(row.startDate, row.startCents, scope.start);
    const closing = readHistoricalObservation(row.endDate, row.endCents, scope.end);
    if ((opening && (!closing || closing.date < opening.date || (closing.date === opening.date && closing.cents !== opening.cents))) ||
        (closing && closing.date <= scope.start && closing.date !== opening?.date)) throw invalid;
    return { account, opening, closing, unverifiedDates };
  });
}

type ExactAmount = { numerator: bigint; denominator: bigint };

function sumPart(sum: ExactAmount, numerator: bigint, denominator: bigint) {
  return { numerator: sum.numerator * denominator + numerator * sum.denominator, denominator: sum.denominator * denominator };
}

/** Value balance changes at opening rates, then revalue closing balances of
 * comparable accounts. First recorded balances are valued at closing rates. */
export function compareHistoricalWorth(
  entries: readonly HistoricalEntry[], display: string, scope: HistoricalWorthScope,
  openingRates: ReferenceRateSet | null, closingRates: ReferenceRateSet | null,
): HistoricalWorth {
  const unverified = entries.filter(({ unverifiedDates }) => unverifiedDates.length > 0).length;
  if (unverified) return { kind: 'unverified-currency', count: unverified };
  const absent = entries.filter(({ closing }) => !closing).length;
  if (absent) return { kind: 'missing-closing', count: absent };
  const previous = entries.flatMap(({ account, opening }) => opening ? [{ ...account, current_balance_cents: opening.cents }] : []);
  if (!previous.length) return { kind: 'missing-opening' };
  const next = entries.map(({ account, closing }) => ({ ...account, current_balance_cents: closing!.cents }));
  const opening = estimateNetWorth(worthByCurrency(previous, scope.householdId, scope.viewerId), display, scope.start, openingRates);
  if (opening.kind !== 'estimated') return { kind: 'endpoint-unavailable', date: scope.start, estimate: opening };
  const closing = estimateNetWorth(worthByCurrency(next, scope.householdId, scope.viewerId), display, scope.end, closingRates);
  if (closing.kind !== 'estimated') return { kind: 'endpoint-unavailable', date: scope.end, estimate: closing };

  const additions = new Map<string, bigint>();
  let newAccounts = 0;
  for (const entry of entries) {
    if (entry.opening) continue;
    const code = entry.account.currency.trim().toUpperCase();
    additions.set(code, (additions.get(code) ?? 0n) + BigInt(entry.closing!.cents));
    newAccounts++;
  }
  const previousTotals = new Map(opening.contributions.map(({ currency, cents }) => [currency, BigInt(cents)]));
  const startTarget = exactRate(openingRates!.rates[display])!;
  const endTarget = exactRate(closingRates!.rates[display])!;
  let balanceChange: ExactAmount = { numerator: 0n, denominator: 1n };
  let rateChange = balanceChange;
  let newBalance = balanceChange;
  for (const { currency, cents } of closing.contributions) {
    const endSource = exactRate(closingRates!.rates[currency])!;
    const firstRecorded = additions.get(currency) ?? 0n;
    newBalance = sumPart(newBalance, firstRecorded * endTarget, endSource);
    const start = previousTotals.get(currency);
    if (start === undefined) continue;
    const end = BigInt(cents) - firstRecorded;
    const startSource = exactRate(openingRates!.rates[currency])!;
    balanceChange = sumPart(balanceChange, (end - start) * startTarget, startSource);
    rateChange = sumPart(rateChange,
      end * (endTarget * startSource - startTarget * endSource), endSource * startSource);
  }
  const change = BigInt(closing.cents) - BigInt(opening.cents);
  const balance = roundCents(balanceChange.numerator, balanceChange.denominator);
  const rates = roundCents(rateChange.numerator, rateChange.denominator);
  const added = roundCents(newBalance.numerator, newBalance.denominator);
  const values = [change, balance, rates, added, change - balance - rates - added].map(Number);
  if (!values.every(Number.isSafeInteger)) return { kind: 'limit' };
  const [changeCents, balanceChangeCents, rateChangeCents, newBalanceCents, roundingCents] = values as [number, number, number, number, number];
  return { kind: 'ready', opening, closing, entries: [...entries], newAccounts, changeCents,
    balanceChangeCents, rateChangeCents, newBalanceCents, roundingCents };
}
