import { isCashFlowDate, isPlanningAmount, planningMonthEnd, projectCashFlow, type CashFlowAssumptions } from './planning';
import type { BillEvent, RecurringBill, VisibleBill } from './recurring';
import type { TransactionRow } from '../types/database';

export type ForecastHorizon = 30 | 60 | 90;

export const CASH_BALANCE_MAX_AGE_DAYS = 5;
export const CASH_HISTORY_DAYS = 120;
export const EVERYDAY_SPENDING_DAYS = 60;
const DAY_MS = 86_400_000;

export type CashActivity = {
  id: string;
  /** Allocations have distinct IDs but belong to one posted payment. */
  parentId?: string;
  accountId: string;
  currency: string;
  date: string;
  amountCents: number;
  payee: string;
  income: boolean;
  /** A positive entry classified as an expense, such as a refund. */
  expenseCredit: boolean;
  paycheck: boolean;
  pending?: boolean;
};

export type ForecastTransferEntry = Pick<TransactionRow,
  'id' | 'household_id' | 'account_id' | 'amount_cents' | 'currency' | 'date' | 'created_at' |
  'transfer_pair_id' | 'deleted_at' | 'parent_id' | 'is_pending' | 'is_hidden' | 'has_splits'>;

function isPostedForecastTransfer(row: ForecastTransferEntry) {
  return Boolean(row.transfer_pair_id && !row.deleted_at && !row.parent_id &&
    !row.is_pending && !row.is_hidden && !row.has_splits &&
    Number.isSafeInteger(row.amount_cents) && isCashFlowDate(row.date));
}

export function partialStatementCandidates(events: readonly BillEvent[], rows: readonly ForecastTransferEntry[], today: string, end: string) {
  const settled = new Set(events.flatMap(({ paymentId }) => paymentId ? [paymentId] : []));
  return events.flatMap((event) => {
    const { bill, amountCents, date, status, override } = event;
    const plan = bill.plan;
    if (!plan?.card_account_id || !plan.statement_date || status !== 'expected' || date < today || date > end) return [];
    const revision = Date.parse(plan.updated_at);
    return rows.flatMap((debit) => isPostedForecastTransfer(debit) && !settled.has(debit.id) &&
      debit.household_id === plan.household_id && debit.account_id === plan.account_id &&
      debit.currency.trim().toUpperCase() === bill.currency && debit.amount_cents < 0 && -debit.amount_cents < amountCents &&
      debit.date >= plan.statement_date! && debit.date <= today && Date.parse(debit.created_at) > revision &&
      !override?.ignored_payment_ids.includes(debit.id) ? [{ event, debit }] : []);
  });
}

/** Return reviewable statements without guessing which overlapping plan a transfer belongs to. */
export function reviewPartialStatementPayments(
  candidates: readonly ReturnType<typeof partialStatementCandidates>[number][],
  credits: readonly ForecastTransferEntry[],
  today: string,
) {
  const byId = new Map(credits.map((credit) => [credit.id, credit]));
  const owners = new Map<string, BillEvent>();
  const ambiguous = new Set<string>();
  for (const { event, debit } of candidates) {
    const plan = event.bill.plan;
    const credit = byId.get(debit.transfer_pair_id ?? '');
    if (!plan?.statement_date || !credit || !isPostedForecastTransfer(credit) ||
        credit.transfer_pair_id !== debit.id || credit.household_id !== debit.household_id ||
        credit.account_id !== plan.card_account_id || credit.amount_cents !== -debit.amount_cents ||
        credit.currency.trim().toUpperCase() !== event.bill.currency ||
        credit.date < plan.statement_date || credit.date > today) continue;
    if (owners.has(debit.id) && owners.get(debit.id) !== event) ambiguous.add(debit.id);
    owners.set(debit.id, event);
  }
  return [...new Set([...owners].flatMap(([id, event]) => ambiguous.has(id) ? [] : [event]))];
}

export type ForecastBillOccurrence = { billId: string; date: string; nominalDate: string };

export type ForecastEvent = {
  id: string;
  date: string;
  name: string;
  amountCents: number;
  kind: 'paycheck' | 'tracked-bill' | 'estimated-bill' | 'debt-extra' | 'cash-cushion';
  paycheckSource?: 'entered';
  paycheckEvidence?: Pick<CashActivity, 'id' | 'date' | 'amountCents'>[];
  billOccurrence?: ForecastBillOccurrence;
};

export type EnteredPaycheck = { date: string; amountCents: number };
export type PaycheckEstimate = Pick<ForecastEvent, 'id' | 'date' | 'name' | 'amountCents'>;
export type ForecastPaycheckChange = { id: string } & (
  | { deposit: EnteredPaycheck; estimate?: PaycheckEstimate }
  | { deposit: null; estimate: PaycheckEstimate }
);
export type ForecastCushion = { date: string; amountCents: number };
export type EnteredPaycheckScope = {
  today: string;
  end: string;
  currency: string;
  accountIds: ReadonlySet<string>;
  activity: readonly CashActivity[];
};

export function enteredPaycheckIssue({ date, amountCents }: EnteredPaycheck, scope: EnteredPaycheckScope) {
  if (!isPlanningAmount(amountCents) || amountCents <= 0) return 'amount';
  // By payday the deposit may already be part of starting cash.
  if (!isCashFlowDate(date) || date <= scope.today || date > scope.end) return 'date';
  const early = shiftForecastDate(date, -2);
  const alreadyPosted = scope.activity.some((row) => scope.accountIds.has(row.accountId) && row.currency === scope.currency &&
    !row.pending && !row.expenseCredit && row.date >= early && row.date <= scope.today &&
    Number.isSafeInteger(row.amountCents) && row.amountCents > 0 &&
    (row.amountCents === amountCents || (row.paycheck && Math.abs(row.amountCents - amountCents) <= Math.round(amountCents * 0.1))));
  return alreadyPosted ? 'posted' : null;
}

export type ForecastDay = {
  date: string;
  openingCents: number;
  balanceCents: number;
  everydayCents: number;
  scenarioCents: number;
  events: ForecastEvent[];
};

export function shiftForecastDate(date: string, days: number) {
  return new Date(Date.parse(date + 'T00:00:00Z') + days * DAY_MS).toISOString().slice(0, 10);
}

export function forecastDaysBetween(earlier: string, later: string) {
  return (Date.parse(later + 'T00:00:00Z') - Date.parse(earlier + 'T00:00:00Z')) / DAY_MS;
}

export function isRecentCashObservation(date: string, today: string) {
  const age = forecastDaysBetween(date, today);
  return age >= 0 && age < CASH_BALANCE_MAX_AGE_DAYS;
}

function shiftMonth(date: string, offset: number, day: number) {
  const year = Number(date.slice(0, 4));
  const targetMonth = Number(date.slice(5, 7)) - 1 + offset;
  const lastDay = new Date(Date.UTC(year, targetMonth + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, targetMonth, Math.min(day, lastDay))).toISOString().slice(0, 10);
}

function median(values: number[]) {
  const sorted = [...values].sort((a, b) => a - b);
  const middle = Math.floor(sorted.length / 2);
  return sorted.length % 2 ? sorted[middle]! : sorted[middle - 1]! + Math.round((sorted[middle]! - sorted[middle - 1]!) / 2);
}

function normalizeName(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function payrollKey(name: string) {
  return normalizeName(name).replace(/\b\d{4,}\b/g, '').replace(/[^\p{L}\p{N}]+/gu, ' ').trim();
}

function hasNamedPayrollPayer(payer: string) {
  const generic = /^(ach|check|cheque|credit|dep|deposit|direct|eft|electronic|income|payment|pay|paycheck|payroll|pmt|ppd|salary|transfer|unidentified|unknown|wages?)$/;
  return payer.split(' ').some((word) => word.length > 1 && /\p{L}/u.test(word) && !generic.test(word));
}

export function isPaycheckCategory(name: string) {
  return /^(paychecks?|payroll|salary|wages)$/i.test(name.trim());
}

type PaycheckPattern = {
  label: string;
  amountCents: number;
  evidence: CashActivity[];
  advance: (cycles: number) => string;
};

function sameAnchorInNextMonth(first: string, next: string) {
  const anchor = Math.max(Number(first.slice(8)), Number(next.slice(8)));
  return shiftMonth(first, 1, anchor) === next && shiftMonth(next, -1, anchor) === first;
}

function matchPaycheckPattern(rows: CashActivity[]): PaycheckPattern | null {
  const ordered = [...rows].sort((a, b) => a.date.localeCompare(b.date));
  const last = ordered.at(-1);
  if (!last) return null;

  const match = (count: number, advance: PaycheckPattern['advance'], tolerance: number) => {
    const sample = ordered.slice(-count);
    if (sample.length < count) return null;
    if (new Set(sample.map(({ date }) => date)).size !== count) return null;
    if (sample.some(({ date }, index) => Math.abs(forecastDaysBetween(advance(index - count + 1), date)) > tolerance)) return null;
    const amounts = sample.map(({ amountCents }) => amountCents);
    const amountCents = median(amounts);
    if (amounts.some((amount) => Math.abs(amount - amountCents) > Math.max(1, Math.round(amountCents * 0.10)))) return null;
    return { label: last.payee || 'Paycheck', amountCents, evidence: sample, advance };
  };

  // Tight tolerance accounts for a deposit moving for a bank holiday.
  for (const days of [7, 14]) {
    const advance = (cycles: number) => shiftForecastDate(last.date, cycles * days);
    let pattern = match(4, advance, 1);
    if (!pattern) continue;
    const [first, second, third, fourth] = pattern.evidence;
    // February can make two deposits on fixed monthly dates look biweekly.
    if (days === 14 && sameAnchorInNextMonth(first!.date, third!.date) &&
        sameAnchorInNextMonth(second!.date, fourth!.date)) {
      pattern = match(5, advance, 1);
      if (!pattern) return null;
    }
    // An early or late deposit in the last cycle should not shift all future dates.
    const count = pattern.evidence.length;
    const offset = median(pattern.evidence.map(({ date }, index) => forecastDaysBetween(advance(index - count + 1), date)));
    return offset ? match(count, (cycles) => shiftForecastDate(last.date, cycles * days + offset), 1) ?? pattern : pattern;
  }

  const recent = ordered.slice(-3);
  const days = recent.map(({ date }) => Number(date.slice(8)));
  const monthEnds = recent.map(({ date }) => shiftForecastDate(date, 1).slice(0, 7) !== date.slice(0, 7));
  const fixedDay = days[monthEnds.indexOf(false)];
  const fitsFixedDay = fixedDay !== undefined && recent.every(({ date }) => shiftMonth(date, 0, fixedDay) === date);
  const anchorDay = fitsFixedDay ? fixedDay : monthEnds.filter(Boolean).length >= 2 ? 31 : median(days);
  return match(3, (cycles) => shiftMonth(last.date, cycles, anchorDay), 2);
}

function paycheckPatterns(history: CashActivity[], today: string) {
  const streams = new Map<string, CashActivity[]>();
  const seen = new Set<string>();
  for (const row of history) {
    if (!row.paycheck || !row.income || row.pending || row.date > today || row.date < shiftForecastDate(today, -CASH_HISTORY_DAYS) ||
        !Number.isSafeInteger(row.amountCents) || row.amountCents <= 0 || seen.has(row.id)) continue;
    const payer = payrollKey(row.payee);
    // Blank descriptions and standalone reference numbers cannot identify a payer.
    if (!payer) continue;
    seen.add(row.id);
    const key = JSON.stringify([row.accountId, row.currency, payer]);
    const stream = streams.get(key);
    if (stream) stream.push(row);
    else streams.set(key, [row]);
  }

  const patterns: { key: string; pattern: PaycheckPattern }[] = [];
  for (const [key, rows] of streams) {
    const pattern = matchPaycheckPattern(rows);
    if (pattern) patterns.push({ key, pattern });
  }
  return patterns;
}

/** Project only established payroll streams with a due date in the future. */
export function forecastPaychecks(history: CashActivity[], today: string, end: string): ForecastEvent[] {
  const events: ForecastEvent[] = [];
  for (const { key, pattern } of paycheckPatterns(history, today)) {
    const latest = pattern.evidence.at(-1)!;
    const payee = payrollKey(latest.payee);
    const tolerance = Math.max(1, Math.round(pattern.amountCents * 0.1));
    const corroboratingDates = payee ? history.filter((row) => row.date > latest.date && row.date <= today &&
      row.accountId === latest.accountId && row.currency === latest.currency && !row.pending && !row.expenseCredit &&
      Number.isSafeInteger(row.amountCents) && row.amountCents > 0 &&
      Math.abs(row.amountCents - pattern.amountCents) <= tolerance && payrollKey(row.payee) === payee)
      .map(({ date }) => date) : [];
    let cycle = 1;
    let date = pattern.advance(cycle);
    // A recent match can cover its own payday, but cannot bridge a missed cycle.
    while (corroboratingDates.some((recorded) => Math.abs(forecastDaysBetween(date, recorded)) <= 2)) {
      date = pattern.advance(++cycle);
    }
    if (date < today) continue;
    const paycheckEvidence = pattern.evidence.map(({ id, date, amountCents }) => ({ id, date, amountCents })).reverse();
    for (; isCashFlowDate(date) && date <= end; date = pattern.advance(++cycle)) {
      events.push({
        id: `paycheck:${key}:${date}`, date, name: pattern.label,
        amountCents: pattern.amountCents, kind: 'paycheck', paycheckEvidence,
      });
    }
  }
  return events;
}

/** An entered deposit fills a gap in payroll estimates for this cash scope. */
export function forecastPaychecksWithEntry(inferred: readonly ForecastEvent[], entered: EnteredPaycheck | null,
  scope: EnteredPaycheckScope): ForecastEvent[] {
  if (inferred.length || !entered || enteredPaycheckIssue(entered, scope)) {
    return inferred.filter(({ date }) => date >= scope.today && date <= scope.end);
  }
  return [{ ...entered, id: 'entered-paycheck', kind: 'paycheck', paycheckSource: 'entered', name: 'Paycheck' }];
}

export function forecastPaycheckChangeIssue(change: ForecastPaycheckChange, changes: readonly ForecastPaycheckChange[],
  inferred: readonly ForecastEvent[], scope: EnteredPaycheckScope) {
  const { deposit, estimate } = change;
  if (estimate && !inferred.some(({ id, date, amountCents }) =>
    id === estimate.id && date === estimate.date && amountCents === estimate.amountCents)) return 'stale';
  const others = changes.filter(({ id }) => id !== change.id);
  if (estimate && others.some((other) => other.estimate?.id === estimate.id)) return 'estimate';
  if (!deposit) return null;
  const issue = enteredPaycheckIssue(deposit, scope);
  if (issue) return issue;
  const similar = ({ date, amountCents }: EnteredPaycheck) =>
    Math.abs(forecastDaysBetween(date, deposit.date)) <= 2 &&
    Math.abs(amountCents - deposit.amountCents) <= Math.max(1, Math.round(amountCents * 0.1));
  if (inferred.some((event) => event.id !== estimate?.id && similar(event))) return 'estimate';
  if (others.some((other) => other.deposit && other.deposit.date > scope.today && similar(other.deposit))) return 'entered';
  return null;
}

/** Apply reviewed assumptions against the full supported horizon before clipping to the selected range. */
export function reviewForecastPaychecks(inferred: readonly ForecastEvent[], changes: readonly ForecastPaycheckChange[],
  scope: EnteredPaycheckScope, end: string) {
  const removed = new Set<string>();
  const entered: ForecastEvent[] = [];
  const issues = new Map<string, NonNullable<ReturnType<typeof forecastPaycheckChangeIssue>>>();
  for (const change of changes) {
    const { deposit, estimate } = change;
    // If an earlier replacement date has arrived or its deposit already posted,
    // keep the original occurrence omitted while it still matches the reviewed one.
    const adjusted = estimate && deposit && (deposit.date <= scope.today || enteredPaycheckIssue(deposit, scope) === 'posted')
      ? { ...change, deposit: null, estimate } : change;
    const issue = forecastPaycheckChangeIssue(adjusted, changes, inferred, scope);
    if (issue) {
      issues.set(change.id, issue);
      continue;
    }
    if (estimate) removed.add(estimate.id);
    if (adjusted.deposit) entered.push({
      ...adjusted.deposit, id: `entered-paycheck:${change.id}`, name: 'Paycheck', kind: 'paycheck', paycheckSource: 'entered',
    });
  }
  const events = [...inferred.filter(({ id }) => !removed.has(id)), ...entered]
    .filter(({ date }) => date >= scope.today && date <= end);
  return { events, issues, omitted: removed };
}

export function reviewMissedPaychecks(history: CashActivity[], today: string, visibleAccountIds: ReadonlySet<string>) {
  const visible = history.filter(({ accountId }) => visibleAccountIds.has(accountId));
  const patterns = paycheckPatterns(visible, today);
  const identifiedPaychecks = new Map(patterns.flatMap(({ pattern }) => {
    const payer = payrollKey(pattern.label);
    return hasNamedPayrollPayer(payer) ? pattern.evidence.map(({ id }) => [id, payer] as const) : [];
  }));
  return patterns.flatMap(({ pattern }) => {
    const date = pattern.advance(1);
    const lateBy = forecastDaysBetween(date, today);
    if (lateBy < 4 || lateBy > 10 || today >= pattern.advance(2)) return [];
    const newest = pattern.evidence.at(-1)!;
    const payer = payrollKey(newest.payee);
    const hasNamedPayer = hasNamedPayrollPayer(payer);
    const earliest = shiftForecastDate(date, -2);
    const tolerance = Math.max(1, Math.round(pattern.amountCents * 0.1));
    const mightBeDeposit = visible.some((row) => {
      if (row.accountId !== newest.accountId || row.currency !== newest.currency || row.expenseCredit ||
          row.date < earliest || row.date > today || !(row.amountCents > 0)) return false;
      const depositPayer = payrollKey(row.payee);
      // Ignore only a posted credit used as evidence of a distinct, named payroll stream.
      if (hasNamedPayer && depositPayer !== payer && !row.pending && row.paycheck && row.income &&
          identifiedPaychecks.get(row.id) === depositPayer) return false;
      return depositPayer === payer || row.paycheck || Math.abs(row.amountCents - pattern.amountCents) <= tolerance;
    });
    if (mightBeDeposit) return [];
    return [{
      id: `${newest.id}:${date}`,
      name: pattern.label,
      date,
      amountCents: pattern.amountCents,
      currency: newest.currency,
      accountId: newest.accountId,
      evidence: [...pattern.evidence].reverse(),
    }];
  }).sort((a, b) => b.date.localeCompare(a.date) || a.name.localeCompare(b.name));
}

export type MissedPaycheck = ReturnType<typeof reviewMissedPaychecks>[number];

/**
 * Available bank cash can include pending credits or overdraft capacity. Use
 * the lower observation and preserve a recorded overdraft as a shortfall.
 */
export function forecastAvailableCash(recorded: number, available: number | null): number | null {
  if (!Number.isSafeInteger(recorded) || (available !== null && !Number.isSafeInteger(available))) return null;
  return available === null ? recorded : Math.min(recorded, available);
}

export function collectForecastBills({
  events, tracked, detected, overdueEstimates = [], currency, cashIds, detectedCashIds, today, end, includeDetected, replacedEstimates, account,
}: {
  events: BillEvent[];
  tracked: VisibleBill[];
  detected: RecurringBill[];
  overdueEstimates?: readonly RecurringBill[];
  currency: string;
  cashIds: ReadonlySet<string>;
  detectedCashIds: ReadonlySet<string>;
  today: string;
  end: string;
  includeDetected: boolean;
  replacedEstimates?: ReadonlyMap<BillEvent, boolean>;
  account?: { id: string; availableCashIds: ReadonlySet<string> };
}) {
  const inScope = (bill: RecurringBill) => !account || bill.accountId === account.id;
  const eligible = (bill: RecurringBill) =>
    bill.currency.toUpperCase() === currency && (!bill.accountId || cashIds.has(bill.accountId));
  const cashPlans = tracked.filter(eligible);
  const trackedCash = cashPlans.filter((bill) => inScope(bill) && bill.plan?.state === 'tracked');
  const recentBillStart = shiftForecastDate(today, -30);
  const canUseEstimate = (bill: RecurringBill) => eligible(bill) && detectedCashIds.has(bill.accountId);
  const suggestions = events.filter(({ bill, date, status }) => !bill.plan &&
    bill.nextDate >= today && date >= today && status === 'expected' && canUseEstimate(bill));
  const knownSuggestions = new Set(suggestions);
  const coveredDetectedIds = new Set(includeDetected
    ? suggestions.filter(({ date, bill }) => date >= today && inScope(bill)).map(({ bill }) => bill.id) : []);
  if (!account && replacedEstimates) {
    for (const [{ date, bill }, tracked] of replacedEstimates) {
      if (tracked && date >= today && canUseEstimate(bill)) coveredDetectedIds.add(bill.id);
    }
  }
  const lateEstimatedDates = includeDetected ? [...new Set(overdueEstimates.filter((bill) =>
    inScope(bill) && canUseEstimate(bill)).map(({ nextDate }) => nextDate))].sort() : [];
  const modeled: ForecastEvent[] = [];
  const ignored = new Set<string>();
  const ambiguousPaymentDates = new Set<string>();
  const unmapped = new Map<string, {
    id: string; name: string; date: string; amountCents: number; accountName: string | null;
    billOccurrence: ForecastBillOccurrence;
    reason: 'unassigned' | 'outside-cash';
  }>();
  for (const event of events) {
    const { bill } = event;
    if (event.status !== 'expected' || event.date > end || bill.currency.toUpperCase() !== currency) continue;
    if (event.hasPossibleMatch && inScope(bill) && eligible(bill) &&
        bill.plan?.state === 'tracked' && (bill.cadence === 'once' || event.date >= recentBillStart)) {
      ambiguousPaymentDates.add(event.date);
    }
    if (event.date < today) continue;
    const billOccurrence = { billId: bill.id, date: event.date, nominalDate: event.nominalDate };
    if (!inScope(bill) || !eligible(bill)) {
      // A payment assigned to another known cash account is simply outside
      // this selection. Keep the next occurrence of each other excluded plan
      // so both the pooled and single-account views can link to its date.
      if (account && !inScope(bill) && account.availableCashIds.has(bill.accountId)) continue;
      if (bill.plan && inScope(bill)) ignored.add(bill.id);
      if (bill.plan && Number.isSafeInteger(event.amountCents) && event.amountCents > 0) {
        const previous = unmapped.get(bill.id);
        if (!previous || event.date < previous.date) {
          unmapped.set(bill.id, {
            id: bill.id, name: bill.name, date: event.date, amountCents: event.amountCents,
            billOccurrence,
            reason: bill.accountId ? 'outside-cash' : 'unassigned',
            accountName: bill.accountId ? bill.accountName || null : null,
          });
        }
      }
      continue;
    }
    if (!bill.plan && (!includeDetected || !knownSuggestions.has(event))) continue;
    if (!Number.isSafeInteger(event.amountCents) || event.amountCents <= 0) continue;
    modeled.push({
      id: `bill:${bill.id}:${event.nominalDate}`, date: event.date, name: bill.name,
      amountCents: -event.amountCents, kind: bill.plan ? 'tracked-bill' : 'estimated-bill',
      billOccurrence,
    });
  }

  // Expenses already represented by a schedule do not also feed the
  // average-spending line. In the pooled model this includes detected evidence
  // for an unlinked plan's replacement.
  const coveredPayments = new Set<string>();
  for (const bill of [
    ...trackedCash,
    ...detected.filter((bill) => coveredDetectedIds.has(bill.id)),
  ]) {
    for (const payment of bill.payments) coveredPayments.add(payment.id);
  }
  return {
    events: modeled, coveredPayments, excludedTrackedCount: ignored.size,
    ambiguousBillDates: includeDetected ? [...new Set(suggestions.filter((event) =>
      event.hasPossibleScheduleOverlap && inScope(event.bill) && event.date <= end)
      .map(({ date }) => date))].sort() : [],
    ambiguousPaymentDates: [...ambiguousPaymentDates].sort(),
    lateEstimatedDates,
    unmappedBills: [...unmapped.values()].sort((a, b) => a.date.localeCompare(b.date) || a.name.localeCompare(b.name)),
  };
}

/** A reduction must have enough daily spending in the full affected month to reduce. */
export function dailyScenarioSpendingIssue(
  projection: NonNullable<ReturnType<typeof projectCashFlow>>, spendingChangeCents: number, everydayCents: number, lastDay: string,
) {
  if (spendingChangeCents >= 0) return null;
  const dates = projection.points.filter(({ date }) => date <= lastDay);
  if (!dates.length) return null;
  if (everydayCents === 0) return 'spending-unavailable';
  return dates.some(({ date }) => everydayCents * Number(planningMonthEnd(date).slice(-2)) < -spendingChangeCents)
    ? 'spending-exceeds' : null;
}

/** Average recorded debits only when each cash account has evidence as far back as the window start. */
export function estimateEverydayOutflow(
  history: CashActivity[],
  coveredPayments: ReadonlySet<string>,
  today: string,
  accountHistoryStart?: ReadonlyMap<string, string | null>,
) {
  const start = shiftForecastDate(today, -EVERYDAY_SPENDING_DAYS);
  const accounts = accountHistoryStart ?? new Map(history.map(({ accountId }) => [accountId, null]));
  const uncovered = new Set([...accounts].flatMap(([id, recordedSince]) => recordedSince &&
    isCashFlowDate(recordedSince) && recordedSince <= start ? [] : [id]));
  const buckets = new Set<number>();
  const seen = new Set<string>();
  let total = 0n;
  let observedDebit = false;
  for (const row of history) {
    if (row.pending || row.date >= today || !isCashFlowDate(row.date) || !accounts.has(row.accountId) ||
        seen.has(row.id) || !Number.isSafeInteger(row.amountCents)) continue;
    seen.add(row.id);
    if (row.date <= start) uncovered.delete(row.accountId);
    if (row.date < start) continue;
    buckets.add(Math.floor(forecastDaysBetween(start, row.date) / 15));
    if (row.amountCents < 0 && !row.income && !coveredPayments.has(row.parentId ?? row.id)) {
      observedDebit = true;
      total -= BigInt(row.amountCents);
    }
  }
  const average = Number((total + BigInt(EVERYDAY_SPENDING_DAYS / 2)) / BigInt(EVERYDAY_SPENDING_DAYS));
  return !uncovered.size && observedDebit && buckets.size >= 3 && Number.isSafeInteger(average) ? average : null;
}

export function projectDailyCash({
  today, horizon, startingCents, everydayCents, events, scenario, cushion,
}: {
  today: string;
  horizon: ForecastHorizon;
  startingCents: number;
  everydayCents: number;
  events: ForecastEvent[];
  scenario?: CashFlowAssumptions | null;
  cushion?: ForecastCushion;
}) {
  if (!isCashFlowDate(today) || ![30, 60, 90].includes(horizon) || !Number.isSafeInteger(startingCents) ||
      !Number.isSafeInteger(everydayCents) || everydayCents < 0) return null;
  const byDay = new Map<string, ForecastEvent[]>();
  const seen = new Map<string, ForecastEvent>();
  const lastDay = shiftForecastDate(today, horizon - 1);
  if (!isCashFlowDate(lastDay)) return null;
  if (cushion && (!isCashFlowDate(cushion.date) || cushion.date < today || cushion.date > lastDay
    || !Number.isSafeInteger(cushion.amountCents) || cushion.amountCents <= 0)) return null;
  const scheduledEvents: ForecastEvent[] = cushion
    ? [...events, { ...cushion, id: 'cash-cushion', name: 'Cash cushion', kind: 'cash-cushion' }]
    : events;
  for (const event of scheduledEvents) {
    if (event.date < today || event.date > lastDay || !isCashFlowDate(event.date)) continue;
    if (event.date === today && event.paycheckSource === 'entered') continue;
    if (!Number.isSafeInteger(event.amountCents)) return null;
    const prior = seen.get(event.id);
    if (prior && (prior.date !== event.date || prior.amountCents !== event.amountCents)) return null;
    if (prior) continue;
    seen.set(event.id, event);
    const day = byDay.get(event.date);
    if (day) day.push(event);
    else byDay.set(event.date, [event]);
  }

  const projection = scenario ? projectCashFlow(today, scenario) : null;
  if (scenario && !projection) return null;
  if (scenario && projection && dailyScenarioSpendingIssue(projection, scenario.spendingChangeCents, everydayCents, lastDay)) return null;
  const adjustments = new Map(projection?.points.map(({ date, netCents }) => [date, netCents - projection.baselineMonthlyCents]));

  let balance = BigInt(startingCents);
  let lowest: ForecastDay | null = null;
  let firstShortfall: ForecastDay | null = null;
  const days: ForecastDay[] = [];
  for (let index = 0; index < horizon; index += 1) {
    const date = shiftForecastDate(today, index);
    const changes = byDay.get(date) ?? [];
    const scenarioCents = adjustments.get(date) ?? 0;
    const dailySpending = index === 0 ? 0 : everydayCents;
    if (!Number.isSafeInteger(scenarioCents)) return null;
    const scheduled = changes.reduce((total, event) => total + BigInt(event.amountCents), 0n);
    const openingCents = Number(balance);
    balance += scheduled + BigInt(scenarioCents) - BigInt(dailySpending);
    const balanceCents = Number(balance);
    if (!Number.isSafeInteger(balanceCents)) return null;
    const day = { date, openingCents, balanceCents, everydayCents: dailySpending, scenarioCents, events: changes };
    days.push(day);
    if (!lowest || balanceCents < lowest.balanceCents) lowest = day;
    if (!firstShortfall && balanceCents < 0) firstShortfall = day;
  }

  return { days, lowest: lowest!, firstShortfall, openingOverdraftCents: Math.max(0, -startingCents), endingCents: Number(balance) };
}

/** Keep the suggested cushion distinct from today's balance and from an actual payment. */
export function summarizeForecastShortfall(forecast: NonNullable<ReturnType<typeof projectDailyCash>>) {
  const { firstShortfall, days, lowest } = forecast;
  if (!firstShortfall) return null;
  const date = firstShortfall.date;
  return {
    date,
    firstGapCents: -firstShortfall.balanceCents,
    recoveryDate: days.find((day) => day.date > date && day.balanceCents >= 0)?.date ?? null,
    cushionCents: -lowest.balanceCents,
  };
}

/** Find the first estimated or entered payday in the current projection. Its closing cash
 * already includes the deposits, so only earlier closing balances count. */
export function summarizeBeforePayday(days: readonly ForecastDay[]) {
  let lowest: ForecastDay | null = null;
  let firstShortfall: ForecastDay | null = null;
  for (const [index, day] of days.entries()) {
    if (!isCashFlowDate(day.date) || !Number.isSafeInteger(day.balanceCents) ||
        (index > 0 && forecastDaysBetween(days[index - 1]!.date, day.date) !== 1)) return null;

    const deposits = day.events.filter((event) => event.kind === 'paycheck' && event.date === day.date &&
      Number.isSafeInteger(event.amountCents) && event.amountCents > 0 &&
      (event.paycheckSource === 'entered' || event.paycheckEvidence?.length));
    if (deposits.length) {
      const depositCents = Number(deposits.reduce((sum, deposit) => sum + BigInt(deposit.amountCents), 0n));
      if (!Number.isSafeInteger(depositCents)) return null;
      return {
        payday: day, deposits, depositCents, lowest, firstShortfall,
        hasPaydayOutflow: day.everydayCents > 0 || day.scenarioCents < 0 || day.events.some(({ amountCents }) => amountCents < 0),
      };
    }

    if (!lowest || day.balanceCents < lowest.balanceCents) lowest = day;
    if (!firstShortfall && day.balanceCents < 0) firstShortfall = day;
  }
  return null;
}

type ClosingCash = Pick<ForecastDay, 'date' | 'balanceCents'>;
type CashFloorPoint = ClosingCash & { marginCents: number };

function summarizeCashFloor(days: readonly ClosingCash[], minimumCents: number) {
  let lowest: CashFloorPoint | undefined;
  const below: CashFloorPoint[] = [];
  for (const day of days) {
    if (!Number.isSafeInteger(day.balanceCents)) return null;
    const marginCents = Number(BigInt(day.balanceCents) - BigInt(minimumCents));
    if (!Number.isSafeInteger(marginCents)) return null;
    const point = { ...day, marginCents };
    if (!lowest || point.balanceCents < lowest.balanceCents) lowest = point;
    if (marginCents < 0) below.push(point);
  }
  return lowest ? { lowest, firstBelow: below[0], below } : null;
}

/** Apply one additional purchase to an already reviewed end-of-day projection. */
export function compareForecastPurchase(days: readonly ForecastDay[], {
  date, amountCents, minimumCents,
}: { date: string; amountCents: number; minimumCents: number }) {
  if (!isCashFlowDate(date) || !Number.isSafeInteger(amountCents) || amountCents <= 0 ||
      !Number.isSafeInteger(minimumCents)) return null;
  const purchaseDay = days.find((day) => day.date === date);
  if (!purchaseDay) return null;
  // A missing or repeated date could make a later purchase appear to fit.
  if (days.some((day, index) => !isCashFlowDate(day.date) ||
      (index > 0 && forecastDaysBetween(days[index - 1]!.date, day.date) !== 1))) return null;

  const closing = days.map(({ date: day, balanceCents }) => ({ date: day, balanceCents }));
  const before = summarizeCashFloor(closing, minimumCents);
  if (!before) return null;
  const cost = BigInt(amountCents);
  const after = summarizeCashFloor(closing.map((day) => day.date < date
    ? day : { ...day, balanceCents: Number(BigInt(day.balanceCents) - cost) }), minimumCents);
  if (!after) return null;

  // A one-off cost reduces every later closing balance. A paycheck alone
  // doesn't make the date work if a bill would push a later day below the floor.
  // Only compare alternatives when the original projection meets the minimum.
  let roomOnDateCents: number | null = null;
  let firstLaterDate: string | null = null;
  if (!before.firstBelow) {
    let lastInsufficient = -1;
    for (const [index, day] of closing.entries()) {
      if (day.date < date) continue;
      const margin = day.balanceCents - minimumCents; // already checked by summarizeCashFloor
      roomOnDateCents = Math.min(roomOnDateCents ?? margin, margin);
      if (margin < amountCents) lastInsufficient = index;
    }
    if (lastInsufficient >= 0) firstLaterDate = closing[lastInsufficient + 1]?.date ?? null;
  }
  return {
    before, after, purchaseDay, roomOnDateCents, firstLaterDate,
    closingAfterPurchaseCents: Number(BigInt(purchaseDay.balanceCents) - cost),
    lowestDifferenceCents: after.lowest.balanceCents - before.lowest.balanceCents,
  };
}
