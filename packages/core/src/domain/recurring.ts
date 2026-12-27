import type { IsoDate } from './dates';
import type { AccountRow, BillOccurrenceRow, BillPlanRow, CardStatementPayment, CategoryGroupRow, CategoryRow, MerchantRow, ReviewedBillPaymentMatch, SubscriptionRateReview, TransactionRow } from '../types/database';

export type RecurringHistoryRow = Pick<TransactionRow,
  | 'id' | 'date' | 'account_id' | 'merchant_id' | 'category_id'
  | 'description' | 'original_description' | 'amount_cents' | 'currency'
  | 'is_hidden' | 'is_pending' | 'deleted_at' | 'parent_id' | 'has_splits'
  | 'transfer_pair_id' | 'updated_at'
> & Partial<Pick<TransactionRow, 'plaid_category'>>;

type BillAccount = Pick<AccountRow, 'id' | 'name'> & Partial<Pick<AccountRow,
  'is_hidden' | 'deleted_at' | 'merged_into_account_id' | 'visibility' | 'owner_user_id' | 'household_id' | 'currency'>>;

type RecurringReferenceData = {
  accounts: BillAccount[];
  categories: Pick<CategoryRow, 'id' | 'name' | 'icon' | 'group_id'>[];
  groups: Pick<CategoryGroupRow, 'id' | 'type'>[];
  merchants: Pick<MerchantRow, 'id' | 'name'>[];
};

const CADENCE = {
  weekly: { days: 7, tolerance: 1, minimum: 4 },
  biweekly: { days: 14, tolerance: 2, minimum: 4 },
  monthly: { months: 1, tolerance: 4, minimum: 3 },
  quarterly: { months: 3, tolerance: 5, minimum: 3 },
  annual: { months: 12, tolerance: 7, minimum: 3 },
} as const;

type DetectedCadence = keyof typeof CADENCE;
export type BillCadence = DetectedCadence | 'once';

export function isCalendarBillCadence(cadence: BillCadence): boolean {
  return cadence !== 'once' && 'months' in CADENCE[cadence];
}

const CADENCES = Object.keys(CADENCE) as DetectedCadence[];
const DAY_MS = 86_400_000;
const MAX_EVIDENCE = 60;
export const OVERDUE_ESTIMATE_DAYS = 14;
const TRACKED_PAST_DUE_DAYS = 90;
/** This bound limits comparisons and excludes very frequent payees without distinctive patterns. */
const MAX_PAYEE_ROWS = 180;

export type BillPayment = {
  id: string;
  date: IsoDate;
  amountCents: number;
};

export type RecurringBill = {
  id: string;
  name: string;
  payeeKey?: string;
  accountId: string;
  accountName: string;
  categoryName: string | null;
  categoryIcon: string | null;
  currency: string;
  cadence: BillCadence;
  /** Newest payment first. */
  payments: BillPayment[];
  estimatedAmountCents: number;
  nextDate: IsoDate;
  monthAnchorDay?: number;
  amountChange: { previousCents: number; latestCents: number } | null;
};

export type RecurringOccurrence<Bill extends RecurringBill = RecurringBill> = {
  bill: Bill;
  date: IsoDate;
  amountCents: number;
  paymentId?: string;
};

type EligiblePayment = BillPayment & { row: RecurringHistoryRow; calendarDay: number; currency: string };
type Pattern = { cadence: DetectedCadence; evidence: EligiblePayment[]; dayOffset: number };

function iso(date: Date): IsoDate {
  return date.toISOString().slice(0, 10);
}

function dayNumber(date: IsoDate): number {
  return Date.parse(date + 'T00:00:00Z') / DAY_MS;
}

export function addBillDays(date: IsoDate, days: number): IsoDate {
  return iso(new Date((dayNumber(date) + days) * DAY_MS));
}

export function addBillMonths(date: IsoDate, months: number, anchorDay = Number(date.slice(8))): IsoDate {
  const year = Number(date.slice(0, 4));
  const month = Number(date.slice(5, 7)) - 1 + months;
  const lastDay = new Date(Date.UTC(year, month + 1, 0)).getUTCDate();
  return iso(new Date(Date.UTC(year, month, Math.min(anchorDay, lastDay))));
}

function cycleDate(date: IsoDate, cadence: DetectedCadence, cycles: number, anchorDay?: number): IsoDate {
  const interval = CADENCE[cadence];
  return 'days' in interval
    ? addBillDays(date, cycles * interval.days)
    : addBillMonths(date, cycles * interval.months, anchorDay);
}

function median(values: number[]): number {
  const sorted = [...values].sort((a, b) => a - b);
  const index = Math.floor(sorted.length / 2);
  return sorted.length % 2
    ? sorted[index]!
    : Math.round((sorted[index - 1]! + sorted[index]!) / 2);
}

function closeAmount(amount: number, reference: number): boolean {
  const tolerance = Math.max(Math.min(150, Math.round(reference * 0.2)), Math.round(reference * 0.15));
  return Math.abs(amount - reference) <= tolerance;
}

export function isActiveBillAccount(account: BillAccount): boolean {
  return !account.is_hidden && !account.deleted_at && !account.merged_into_account_id;
}

function findPattern(
  seed: EligiblePayment,
  cadence: DetectedCadence,
  byDay: Map<number, EligiblePayment[]>,
): Pattern {
  const evidence = [seed];
  const { tolerance } = CADENCE[cadence];
  let dayOffset = 0;
  for (let cycle = 1; cycle < MAX_EVIDENCE; cycle += 1) {
    const due = dayNumber(cycleDate(seed.date, cadence, -cycle));
    let best: { payment: EligiblePayment; days: number; cents: number } | undefined;
    let tied = false;
    for (let offset = -tolerance; offset <= tolerance; offset += 1) {
      for (const payment of byDay.get(due + offset) ?? []) {
        if (!closeAmount(payment.amountCents, seed.amountCents)) continue;
        const days = Math.abs(offset);
        const cents = Math.abs(payment.amountCents - seed.amountCents);
        if (!best || cents < best.cents || (cents === best.cents && days < best.days)) {
          best = { payment, days, cents };
          tied = false;
        } else if (cents === best.cents && days === best.days) tied = true;
      }
    }

    if (!best || tied) break;
    dayOffset += best.days;
    evidence.push(best.payment);
  }
  return { cadence, evidence, dayOffset };
}

function nextOccurrence(evidence: BillPayment[], cadence: DetectedCadence) {
  const latest = evidence[0]!;
  if ('days' in CADENCE[cadence]) return { nextDate: cycleDate(latest.date, cadence, 1) };
  const recent = evidence.slice(0, 6);
  const days = recent.map((payment) => Number(payment.date.slice(8)));
  const atMonthEnd = recent.map(({ date }) =>
    addBillDays(date, 1).slice(0, 7) !== date.slice(0, 7),
  );
  // Short months can make a fixed billing day look like month end. Prefer
  // the fixed day when a longer month reveals it and every observation fits.
  const fixedDay = days[atMonthEnd.indexOf(false)];
  const fitsFixedDay = fixedDay !== undefined && recent.every(({ date }) => addBillMonths(date, 0, fixedDay) === date);
  const monthAnchorDay = fitsFixedDay ? fixedDay
    : atMonthEnd.filter(Boolean).length > days.length / 2 ? 31 : median(days);
  return { nextDate: cycleDate(latest.date, cadence, 1, monthAnchorDay), monthAnchorDay };
}

export function normalizePayee(value: string): string {
  return value.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

const GENERIC_PAYEE_WORDS = new Set(
  'ach atm debit card online mobile pos check cash purchase withdrawal payment transfer loan transaction deposit automatic electronic scheduled bill pay credit bank fee service interest unknown unavailable merchant name recurring'.split(' '),
);

export function genericPayee(value: string): boolean {
  return value.split(/[\s*#./-]+/).every((word) =>
    !word || GENERIC_PAYEE_WORDS.has(word) || /^\d+$/.test(word),
  );
}

function isProviderTransfer(category: RecurringHistoryRow['plaid_category']) {
  return typeof category === 'object' && category !== null && !Array.isArray(category) &&
    (category.primary === 'TRANSFER_IN' || category.primary === 'TRANSFER_OUT' ||
      category.detailed === 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT');
}

export function detectRecurringBills(
  rows: RecurringHistoryRow[],
  reference: RecurringReferenceData,
  today: IsoDate,
  { retainOverdue = false }: { retainOverdue?: boolean } = {},
): RecurringBill[] {
  const accounts = new Map(reference.accounts.filter(isActiveBillAccount).map((account) => [account.id, account]));
  const merchants = new Map(reference.merchants.map((merchant) => [merchant.id, merchant.name]));
  const categories = new Map(reference.categories.map((category) => [category.id, category]));
  const types = new Map(reference.groups.map((group) => [group.id, group.type]));
  const payees = new Map<string, EligiblePayment[]>();
  const seen = new Set<string>();

  for (const row of rows) {
    const account = accounts.get(row.account_id);
    const category = row.category_id ? categories.get(row.category_id) : undefined;
    const categoryType = category ? types.get(category.group_id) : undefined;
    const calendarDay = dayNumber(row.date);
    const currency = row.currency.trim().toUpperCase();
    if (
      !account || row.deleted_at || row.is_hidden ||
      row.is_pending || row.parent_id || row.has_splits || row.transfer_pair_id || isProviderTransfer(row.plaid_category) ||
      row.amount_cents >= 0 || !Number.isSafeInteger(row.amount_cents) || row.date > today ||
      !/^[A-Z]{3}$/.test(currency) || !Number.isFinite(calendarDay) ||
      (row.category_id && categoryType !== 'expense') || seen.has(row.id)
    ) continue;

    const name = row.merchant_id ? merchants.get(row.merchant_id) : undefined;
    const label = normalizePayee(name || row.original_description?.trim() || row.description);
    if (!/\p{L}/u.test(label) || genericPayee(label)) continue;
    const payee = row.merchant_id || label;
    const key = JSON.stringify([row.account_id, currency, payee]);
    const payment = { id: row.id, date: row.date, amountCents: -row.amount_cents, row, calendarDay, currency };
    seen.add(row.id);
    const existing = payees.get(key);
    if (existing) existing.push(payment);
    else payees.set(key, [payment]);
  }

  const bills: RecurringBill[] = [];
  for (const group of payees.values()) {
    if (group.length < 3 || group.length > MAX_PAYEE_ROWS) continue;
    const payments = [...group].sort((a, b) =>
      b.date.localeCompare(a.date) || a.id.localeCompare(b.id),
    );
    const byDay = new Map<number, EligiblePayment[]>();
    for (const payment of payments) {
      const day = byDay.get(payment.calendarDay);
      if (day) day.push(payment);
      else byDay.set(payment.calendarDay, [payment]);
    }
    const seeds = payments.filter((seed) => !byDay.get(seed.calendarDay)?.some((payment) =>
      payment.id !== seed.id && payment.amountCents === seed.amountCents,
    ));
    const candidates = seeds.flatMap((seed) => CADENCES.flatMap((cadence) => {
      // Retain one extra cycle so a recent price change can extend a previously
      // stable pattern even though the new amount could not seed it.
      const limit = cycleDate(seed.date, cadence, 2);
      if (addBillDays(limit, retainOverdue ? OVERDUE_ESTIMATE_DAYS : CADENCE[cadence].tolerance) < today) return [];
      const pattern = findPattern(seed, cadence, byDay);
      if (pattern.evidence.length < CADENCE[cadence].minimum) return [];
      const oldest = pattern.evidence.at(-1)!;
      const competingCount = payments.filter((payment) =>
        payment.date >= oldest.date && payment.date <= seed.date &&
        closeAmount(payment.amountCents, seed.amountCents),
      ).length - pattern.evidence.length;
      if (competingCount > Math.floor(pattern.evidence.length / 2)) return [];
      return [pattern];
    }));

    candidates.sort((a, b) =>
      b.evidence.length - a.evidence.length ||
      a.dayOffset - b.dayOffset ||
      b.evidence[0]!.date.localeCompare(a.evidence[0]!.date),
    );

    const used = new Set<string>();
    const established = new Set(candidates.flatMap(({ evidence }) => evidence.map(({ id }) => id)));
    for (const { cadence, evidence } of candidates) {
      if (evidence.some(({ id }) => used.has(id))) continue;
      const { nextDate: expected } = nextOccurrence(evidence, cadence);
      const expectedDay = dayNumber(expected);
      const baseline = median(evidence.slice(0, 3).map(({ amountCents }) => amountCents));
      const replacements = payments.filter((candidate) =>
        candidate.date > evidence[0]!.date &&
        Math.abs(candidate.calendarDay - expectedDay) <= CADENCE[cadence].tolerance &&
        !established.has(candidate.id) && !used.has(candidate.id) &&
        candidate.amountCents >= baseline / 2 &&
        candidate.amountCents <= baseline * 2,
      );

      // A uniquely timed charge may represent a price change. Multiple plausible
      // charges are ambiguous and are left out rather than overriding history.
      if (replacements.length === 1) {
        // A price change can extend an already full stream. Keep the newest
        // charges within the saved schedule's evidence limit.
        if (evidence.length === MAX_EVIDENCE) evidence.pop();
        evidence.unshift(replacements[0]!);
      }
      const schedule = nextOccurrence(evidence, cadence);
      if (addBillDays(schedule.nextDate, retainOverdue ? OVERDUE_ESTIMATE_DAYS : CADENCE[cadence].tolerance) < today) continue;
      for (const { id } of evidence) used.add(id);

      const { row, amountCents, currency } = evidence[0]!;
      const account = accounts.get(row.account_id)!;
      const category = row.category_id ? categories.get(row.category_id) : undefined;
      const previousCents = median(evidence.slice(1, 4).map((payment) => payment.amountCents));
      const changeThreshold = Math.max(50, Math.round(previousCents * 0.08));
      bills.push({
        id: evidence.at(-1)!.id,
        name: (row.merchant_id && merchants.get(row.merchant_id)) || row.description,
        payeeKey: row.merchant_id || normalizePayee(row.original_description?.trim() || row.description),
        accountId: account.id,
        accountName: account.name,
        categoryName: category?.name ?? null,
        categoryIcon: category?.icon ?? null,
        currency,
        cadence,
        payments: evidence.map(({ id, date, amountCents }) => ({ id, date, amountCents })),
        estimatedAmountCents: amountCents,
        ...schedule,
        amountChange: Math.abs(amountCents - previousCents) >= changeThreshold
          ? { latestCents: amountCents, previousCents }
          : null,
      });
    }
  }

  return bills.sort((a, b) => a.nextDate.localeCompare(b.nextDate) || a.name.localeCompare(b.name));
}

/** Recover recently expired patterns without changing the live detector's choices. */
export function detectOverdueEstimates(
  rows: RecurringHistoryRow[], reference: RecurringReferenceData, today: IsoDate, detected: readonly RecurringBill[],
) {
  const used = new Set(detected.flatMap(({ payments }) => payments.map(({ id }) => id)));
  const unclaimed = rows.filter(({ id }) => !used.has(id));
  return detectRecurringBills(unclaimed, reference, today, { retainOverdue: true }).filter(({ nextDate }) => nextDate < today);
}

/** Actual matched payments and estimated dates in a bounded calendar window. */
export function recurringOccurrences<Bill extends RecurringBill>(
  bills: Bill[],
  range: { start: IsoDate; end: IsoDate },
  includePosted = false,
): RecurringOccurrence<Bill>[] {
  const events: RecurringOccurrence<Bill>[] = [];
  for (const bill of bills) {
    if (includePosted) {
      for (const payment of bill.payments) {
        if (payment.date >= range.start && payment.date <= range.end) {
          events.push({ bill, date: payment.date, amountCents: payment.amountCents, paymentId: payment.id });
        }
      }
    }

    let date = bill.nextDate;
    for (let cycle = 1; date <= range.end; cycle += 1) {
      if (date >= range.start) events.push({ bill, date, amountCents: bill.estimatedAmountCents });
      if (bill.cadence === 'once') break;
      date = cycleDate(bill.nextDate, bill.cadence, cycle, bill.monthAnchorDay);
    }
  }
  return events.sort((a, b) => a.date.localeCompare(b.date) || a.bill.name.localeCompare(b.bill.name));
}

export type RecurringTotal = {
  currency: string;
  amountCents: number;
  /** Included in amountCents until the reader can distinguish the schedules. */
  possibleOverlapCents?: number;
};

export function recurringTotals(occurrences: readonly {
  bill: { currency: string };
  amountCents: number;
  hasPossibleScheduleOverlap?: boolean;
}[]): RecurringTotal[] {
  const totals = new Map<string, RecurringTotal>();
  for (const { bill: { currency }, amountCents, hasPossibleScheduleOverlap } of occurrences) {
    const total: RecurringTotal = totals.get(currency) ?? { currency, amountCents: 0 };
    total.amountCents += amountCents;
    if (hasPossibleScheduleOverlap) {
      total.possibleOverlapCents = (total.possibleOverlapCents ?? 0) + amountCents;
    }
    totals.set(currency, total);
  }
  return [...totals.values()].sort((a, b) => a.currency.localeCompare(b.currency));
}

type PostedSubscriptionCharge = BillPayment & { payee: string; nominalDate: IsoDate };

export type VisibleBill = RecurringBill & {
  plan: BillPlanRow | null;
  nextTrackedDue?: IsoDate;
  scheduledStartBeyondWindow?: IsoDate;
  postedSubscriptionCharges?: PostedSubscriptionCharge[];
  possibleChargesAfterCancellation?: { payments: BillPayment[]; count: number };
  possiblePriceChange?: BillPayment & { nominalDate: IsoDate; dueDate: IsoDate };
  possibleUnusualCharge?: BillPayment & { scheduledAmountCents: number };
};

export function canRecordBillCancellation({ plan, accountName }: Pick<VisibleBill, 'plan' | 'accountName'>) {
  return Boolean(plan?.classification === 'subscription' && plan.state === 'tracked' && !plan.card_account_id
    && !plan.cancellation_effective_date && (!plan.account_id || accountName));
}

export const SUBSCRIPTION_REVIEW_DAYS = 14;
const CANCELLATION_REVIEW_LIMIT = 12;
const ANNUAL_PAYMENTS: Record<BillCadence, number> = {
  once: 0, weekly: 52, biweekly: 26, monthly: 12, quarterly: 4, annual: 1,
};

export function annualizedSubscriptionCents(bill: Pick<RecurringBill, 'cadence' | 'estimatedAmountCents'>): number {
  return bill.estimatedAmountCents * ANNUAL_PAYMENTS[bill.cadence];
}

export function estimatedAnnualSubscriptionCost({ plan, cadence, estimatedAmountCents }:
  Pick<VisibleBill, 'plan' | 'cadence' | 'estimatedAmountCents'>) {
  const charges = ANNUAL_PAYMENTS[cadence];
  if (plan?.classification !== 'subscription' || plan.state !== 'tracked' || plan.cancellation_effective_date ||
      !charges || !Number.isSafeInteger(estimatedAmountCents) || estimatedAmountCents <= 0) return null;
  return { charges, amountCents: BigInt(estimatedAmountCents) * BigInt(charges) };
}

export function annualSubscriptionTotals(bills: VisibleBill[]) {
  const totals = new Map<string, number>();
  for (const bill of bills) {
    if (bill.plan?.classification !== 'subscription' || bill.plan.state !== 'tracked'
        || bill.plan.cancellation_effective_date) continue;
    totals.set(bill.currency, (totals.get(bill.currency) ?? 0) + annualizedSubscriptionCents(bill));
  }
  return [...totals].sort(([a], [b]) => a.localeCompare(b)).map(([currency, amountCents]) => ({ currency, amountCents }));
}

export function renewalReviewDue(bill: VisibleBill, today: IsoDate): boolean {
  return Boolean(bill.plan?.classification === 'subscription' && bill.plan.state === 'tracked'
    && bill.plan.review_renewal && bill.nextTrackedDue && bill.nextTrackedDue >= today
    && (!bill.plan.cancellation_effective_date || bill.nextTrackedDue < bill.plan.cancellation_effective_date)
    && bill.nextTrackedDue <= addBillDays(today, SUBSCRIPTION_REVIEW_DAYS)
    && bill.nextTrackedDue !== bill.plan.reviewed_renewal_date);
}
export type BillEvent = RecurringOccurrence<VisibleBill> & {
  status: 'expected' | 'posted' | 'paid' | 'skipped';
  nominalDate: IsoDate;
  override?: BillOccurrenceRow;
  reviewedPaymentMatch?: ReviewedBillPaymentMatch;
  reviewableDetectedPayment?: BillPayment;
  hasAmbiguousDetectedPayments?: boolean;
  hasPossibleMatch?: boolean;
  /** A nearby debit merits review without settling the occurrence. */
  hasPossibleUnusualCharge?: boolean;
  hasPossibleScheduleOverlap?: boolean;
  possiblePayments?: BillPayment[];
};

function isReviewedBillPaymentAccount(plan: BillPlanRow, account?: BillAccount) {
  return account && account.id === plan.account_id && !plan.card_account_id && isActiveBillAccount(account) &&
    account.visibility === 'private' && account.owner_user_id === plan.user_id && account.household_id === plan.household_id &&
    account.currency?.trim().toUpperCase() === plan.currency;
}

/** The occurrence constraint leaves this many slots for rejected payments. */
export const BILL_IGNORED_PAYMENT_LIMIT = 20;

/** A single inferred payment still needs an explicit way to confirm it. */
export function canReviewBillPaymentMatch(event: BillEvent, account?: BillAccount): boolean {
  const plan = event.bill.plan;
  if (!plan || plan.state !== 'tracked' || !isReviewedBillPaymentAccount(plan, account)) return false;
  if (event.reviewedPaymentMatch) return true;
  const expectedAmount = reviewedOccurrenceAmount(plan, event.nominalDate);
  if (isDetectedSubscription(plan) && event.reviewableDetectedPayment?.amountCents !== expectedAmount) return false;
  // Removal appends this payment to the list so inference cannot reattach it.
  if ((event.override?.ignored_payment_ids?.length ?? 0) >= BILL_IGNORED_PAYMENT_LIMIT) return false;
  const due = event.override?.moved_date ?? event.nominalDate;
  const cutoff = plan.cancellation_effective_date;
  if (cutoff && (event.nominalDate >= cutoff || due >= cutoff)) return false;
  if (event.status === 'expected') return true;
  return event.status === 'posted' && Boolean(event.paymentId) &&
    (!event.override || event.override.status === 'expected') &&
    event.amountCents === expectedAmount &&
    Math.abs(dayNumber(event.date) - dayNumber(due)) <= 7;
}

export type SubscriptionAmountEvidence = BillPayment & { nominalDate?: IsoDate; dueDate?: IsoDate };
export type SubscriptionPriceChange = { payment: SubscriptionAmountEvidence; possible: boolean; key: string };

/** Evidence for an explicit change to a tracked subscription's scheduled amount. */
export function subscriptionPriceChange(bill: VisibleBill): SubscriptionPriceChange | undefined {
  if (bill.plan?.state !== 'tracked' || bill.plan.classification !== 'subscription' ||
      (bill.plan.cancellation_effective_date && (!bill.nextTrackedDue || bill.nextTrackedDue >= bill.plan.cancellation_effective_date))) return undefined;
  const possible = Boolean(bill.possiblePriceChange);
  const payment = bill.possiblePriceChange ?? (!isManualSubscription(bill.plan) ? bill.payments[0] : undefined);
  if (!payment || !Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0 ||
      payment.amountCents / 2 > bill.estimatedAmountCents ||
      payment.amountCents === bill.estimatedAmountCents ||
      (!possible && bill.amountChange?.latestCents !== payment.amountCents)) return undefined;
  return { payment, possible, key: JSON.stringify([
    bill.id, bill.plan.updated_at, payment.id, payment.date, payment.amountCents, possible,
    bill.possiblePriceChange?.nominalDate, bill.possiblePriceChange?.dueDate,
  ]) };
}

export function subscriptionAmountEvidence(bill: VisibleBill, amountCents: number): SubscriptionAmountEvidence | undefined {
  const candidate = subscriptionPriceChange(bill);
  return candidate?.payment.amountCents === amountCents ? candidate.payment : undefined;
}

export const ANNUAL_RENEWAL_REVIEW_DAYS = 90;
export type SubscriptionReviewReason = 'later-charge' | 'possible-overlap' | 'unusual-charge' | 'price-change' | 'possible-payment' |
  'flagged' | 'annual-renewal' | 'check-rate' | 'rate-mismatch';

export function annualSubscriptionReviewKey(bill: VisibleBill, event: BillEvent): string {
  return JSON.stringify([bill.id, event.nominalDate, event.date, bill.plan?.updated_at]);
}

type DuplicateSchedule = {
  bill: VisibleBill; latest: PostedSubscriptionCharge; previous?: PostedSubscriptionCharge; yearlyCents: number;
};

function independentlyBilled(a: DuplicateSchedule, b: DuplicateSchedule) {
  if (a.bill.accountId === b.bill.accountId || a.latest.id === b.latest.id) return false;
  if (a.bill.cadence === b.bill.cadence) {
    if (a.latest.amountCents !== b.latest.amountCents) return false;
    if (a.bill.cadence === 'annual') return Math.abs(dayNumber(a.latest.date) - dayNumber(b.latest.date)) <= 30;
    // Recurring histories on both accounts should overlap, which rules out a simple card switch.
    return Boolean(a.previous && b.previous && a.previous.date <= b.latest.date && b.previous.date <= a.latest.date);
  }
  const [shorter, longer] = ANNUAL_PAYMENTS[a.bill.cadence] > ANNUAL_PAYMENTS[b.bill.cadence] ? [a, b] : [b, a];
  // Require two charges on the shorter schedule during the longer subscription's current cycle.
  return Boolean(shorter.previous && shorter.previous.date >= longer.latest.date &&
    Math.min(a.yearlyCents, b.yearlyCents) / Math.max(a.yearlyCents, b.yearlyCents) >= 0.75);
}

// A high debit can make one renewal uncertain without being eligible for
// the ordinary payment matcher. Preserve that distinction in the ledger.
function uncertainSubscriptionCharge(event: BillEvent) {
  return Boolean(event.hasPossibleMatch || event.hasPossibleUnusualCharge);
}

function possibleDuplicateSubscriptions(
  rows: readonly { bill: VisibleBill; next?: BillEvent; overlap: boolean }[],
  today: IsoDate,
  through: IsoDate,
) {
  const groups = new Map<string, DuplicateSchedule[]>();
  for (const { bill, next, overlap } of rows) {
    const { plan } = bill;
    const name = normalizePayee(bill.name);
    if (!plan?.account_id || !plan.user_id || !plan.household_id || plan.card_account_id || plan.cancellation_effective_date ||
        plan.cadence === 'once' || !name || genericPayee(name) || overlap ||
        !/^[A-Z]{3}$/.test(plan.currency) || !next || next.date > through || uncertainSubscriptionCharge(next) ||
        next.nominalDate < addBillDays(today, -paymentTolerance(plan.cadence))) continue;
    const [latest, previous] = bill.postedSubscriptionCharges ?? [];
    const anchorDay = plan.month_anchor_day ?? Number(plan.anchor_date.slice(8));
    if (!latest?.payee || latest.date > today || latest.nominalDate !== cycleDate(next.nominalDate, plan.cadence, -1, anchorDay)) continue;
    if (plan.cadence !== 'annual' && (!previous || previous.payee !== latest.payee || previous.id === latest.id || previous.date > latest.date ||
        previous.nominalDate !== cycleDate(latest.nominalDate, plan.cadence, -1, anchorDay))) continue;
    const yearlyCents = annualizedSubscriptionCents({ cadence: plan.cadence, estimatedAmountCents: latest.amountCents });
    if (!Number.isSafeInteger(yearlyCents) || yearlyCents <= 0) continue;
    const key = JSON.stringify([plan.household_id, plan.user_id, plan.currency, name, latest.payee]);
    const schedules = groups.get(key) ?? [];
    schedules.push({ bill, latest, previous, yearlyCents });
    groups.set(key, schedules);
  }
  return [...groups].flatMap(([key, schedules]) => {
    const matches = schedules.filter((a) => schedules.some((b) => independentlyBilled(a, b)));
    const first = matches[0];
    return first ? [{
      key, name: first.bill.name, currency: first.bill.currency,
      schedules: matches.map(({ bill, latest }) => ({ bill, latest })),
    }] : [];
  });
}

type SubscriptionRateEvidence = {
  rates: readonly SubscriptionRateReview[];
  scope: { userId: string; householdId: string };
  accounts: readonly BillAccount[];
  ledger: readonly LedgerBillPayment[];
  paymentRevisions?: ReadonlyMap<string, string> | undefined;
  plans?: readonly BillPlanRow[] | undefined;
  reviewedPaymentMatches?: readonly ReviewedBillPaymentMatch[] | undefined;
};

function matchesRateRevision(plan: BillPlanRow, rate: SubscriptionRateReview, payment: LedgerBillPayment | undefined,
  ledgerRevision: string | undefined, today: IsoDate) {
  if (!payment || !payment.id || payment.id !== rate.payment_id || payment.splitParent || payment.providerTransfer ||
      !rate.current || rate.evidence_needs_review || plan.cancellation_effective_date || plan.cadence === 'once' ||
      rate.bill_id !== plan.id || rate.plan_revision !== plan.updated_at || rate.baseline_cents !== plan.amount_cents ||
      rate.currency !== plan.currency || rate.cadence !== plan.cadence || payment.accountId !== plan.account_id ||
      !isInBillCurrency(payment, rate.currency) || payment.date !== rate.payment_date || payment.date > today ||
      !Number.isSafeInteger(payment.amountCents) || payment.amountCents <= 0 || payment.amountCents !== rate.payment_cents ||
      !rate.payment_revision || payment.updatedAt !== rate.payment_revision ||
      (ledgerRevision !== undefined && ledgerRevision !== rate.payment_revision)) return;
  const firstDay = dayNumber(rate.first_charge_on);
  const posted = dayNumber(payment.date);
  if (rate.first_charge_on < plan.anchor_date || !Number.isFinite(firstDay) || !Number.isFinite(posted) ||
      addBillDays(rate.first_charge_on, 0) !== rate.first_charge_on || addBillDays(payment.date, 0) !== payment.date ||
      Math.abs(posted - firstDay) > paymentTolerance(plan.cadence)) return;
  return payment;
}

// A bank can use one description for several merchants. Compare the payee
// used by the rate review before treating another debit as a second charge.
function matchesRatePayee(plan: BillPlanRow, debit: LedgerBillPayment, payments: ReadonlyMap<string, LedgerBillPayment>) {
  if (!plan.source_payment_id && !plan.cancellation_payee_key) {
    return !debit.normalizedName || debit.normalizedName === normalizePayee(plan.name);
  }
  if (!debit.payee || plan.cancellation_payee_key === debit.payee) return true;
  return plan.evidence_ids.some((id) => {
    const prior = payments.get(id);
    return prior && !prior.splitParent && !prior.providerTransfer && prior.accountId === debit.accountId && prior.date < debit.date &&
      isInBillCurrency(prior, plan.currency) && prior.payee === debit.payee;
  });
}

/** Index only claims whose account, reader and current revisions still agree.
 * Another rate can own a debit even when the amount differed from its quote. */
function rateDebitReader(plans: readonly BillPlanRow[], rates: readonly SubscriptionRateReview[],
  matches: readonly ReviewedBillPaymentMatch[] | undefined, payments: ReadonlyMap<string, LedgerBillPayment>,
  revisions: ReadonlyMap<string, string> | undefined, today: IsoDate) {
  const byBill = new Map(plans.map((plan) => [plan.id, plan]));
  const claimsByPayment = new Map(rates.map((rate) => [rate.payment_id, rate]));
  function alreadyClaimed(plan: BillPlanRow, other: LedgerBillPayment) {
    const sameScope = (candidate: BillPlanRow | undefined) => candidate &&
      candidate.account_id === plan.account_id && candidate.household_id === plan.household_id && candidate.user_id === plan.user_id;
    if (plans.some((candidate) => sameScope(candidate) && candidate.evidence_ids?.includes(other.id))) return true;
    if (matches?.some((match) => {
      const owner = byBill.get(match.bill_id);
      return match.bill_id !== plan.id && match.payment_id === other.id && sameScope(owner) &&
        match.plan_revision === owner?.updated_at && match.payment_revision === other.updatedAt &&
        match.payment_date === other.date && match.amount_cents === other.amountCents &&
        (revisions?.get(other.id) ?? other.updatedAt) === match.payment_revision;
    })) return true;
    const claim = claimsByPayment.get(other.id);
    const owner = claim && byBill.get(claim.bill_id);
    return claim && owner && owner.id !== plan.id && sameScope(owner) && owner.state === 'tracked' &&
      owner.classification === 'subscription' && !owner.card_account_id &&
      matchesRateRevision(owner, claim, other, revisions?.get(other.id), today) && matchesRatePayee(owner, other, payments);
  }
  return (plan: BillPlanRow, rate: SubscriptionRateReview) => {
    if (!rate.payment_id) return;
    const payment = matchesRateRevision(plan, rate, payments.get(rate.payment_id), revisions?.get(rate.payment_id), today);
    if (!payment) return;
    for (const other of payments.values()) {
      if (other.id !== payment.id && !other.splitParent && !other.providerTransfer &&
          other.accountId === payment.accountId && other.date === payment.date && other.amountCents === payment.amountCents &&
          isInBillCurrency(other, rate.currency) &&
          (other.description === undefined || payment.description === undefined || other.description === payment.description) &&
          matchesRatePayee(plan, other, payments) && !alreadyClaimed(plan, other)) return;
    }
    return payment;
  };
}

export function subscriptionReviewAgenda(
  bills: readonly VisibleBill[], events: readonly BillEvent[], today: IsoDate, completeHistory: boolean,
  reviewedAnnual: ReadonlySet<string> = new Set(),
  reviewedPrices: ReadonlySet<string> = new Set(),
  evidence?: SubscriptionRateEvidence,
) {
  const subscriptions = bills.filter(({ plan }) => plan?.classification === 'subscription' && plan.state === 'tracked');
  const byId = new Map(subscriptions.map((bill) => [bill.id, bill]));
  const expected = new Map<string, BillEvent>();
  const through = addBillMonths(today, 12);
  for (const event of events) {
    const plan = byId.get(event.bill.id)?.plan;
    if (!plan || event.status !== 'expected' || event.date < today ||
        (plan.cancellation_effective_date && (event.date >= plan.cancellation_effective_date ||
          event.nominalDate >= plan.cancellation_effective_date))) continue;
    // A moved date can coincide with another date in the same schedule.
    // Count both obligations, once per original due date.
    const key = JSON.stringify([plan.id, event.nominalDate]);
    if (!expected.has(key)) expected.set(key, event);
  }
  const future = [...expected.values()].sort((a, b) => a.date.localeCompare(b.date) || a.bill.id.localeCompare(b.bill.id));
  const upcoming = future.filter(({ date }) => date < through);
  const upcomingByBill = new Map<string, BillEvent[]>();
  for (const event of future) {
    const dates = upcomingByBill.get(event.bill.id) ?? [];
    dates.push(event);
    upcomingByBill.set(event.bill.id, dates);
  }
  const claims = new Map<string, Set<string>>();
  const sameSchedules = new Map<string, string[]>();
  const scheduleKey = (bill: VisibleBill, next: BillEvent) => JSON.stringify([
    bill.accountId, normalizePayee(bill.name), bill.currency, bill.cadence, next.date, bill.estimatedAmountCents,
  ]);
  if (completeHistory) {
    for (const bill of subscriptions) {
      const [next] = upcomingByBill.get(bill.id) ?? [];
      if (!next || next.date >= through) continue;
      if (bill.accountId) {
        const key = scheduleKey(bill, next);
        const matches = sameSchedules.get(key) ?? [];
        matches.push(bill.id);
        sameSchedules.set(key, matches);
      }
      for (const { id } of bill.payments) {
        const owners = claims.get(id) ?? new Set<string>();
        owners.add(bill.id);
        claims.set(id, owners);
      }
    }
  }
  const rates = new Map(completeHistory && evidence ? evidence.rates.map((rate) => [rate.bill_id, rate]) : []);
  const rateAccounts = new Map(rates.size ? evidence?.accounts.map((account) => [account.id, account]) : []);
  const debits = new Map(rates.size ? evidence?.ledger.map((payment) => [payment.id, payment]) : []);
  const currentRateDebit = rateDebitReader(evidence?.plans ?? bills.flatMap(({ plan }) => plan ? [plan] : []),
    evidence?.rates ?? [], evidence?.reviewedPaymentMatches, debits, evidence?.paymentRevisions, today);
  const priorities: SubscriptionReviewReason[] = [
    'later-charge', 'possible-overlap', 'unusual-charge', 'rate-mismatch', 'check-rate', 'price-change', 'possible-payment', 'flagged', 'annual-renewal',
  ];
  const annualThrough = addBillDays(today, ANNUAL_RENEWAL_REVIEW_DAYS - 1);
  const scheduledDateForSort = (bill: VisibleBill, next: BillEvent | undefined) =>
    next?.date ?? (completeHistory ? bill.scheduledStartBeyondWindow : undefined) ?? '9999-12-31';
  const rows = subscriptions.map((bill) => {
    const cancellation = bill.plan?.cancellation_effective_date;
    const dates = upcomingByBill.get(bill.id) ?? [];
    const next = dates[0];
    const reasons: SubscriptionReviewReason[] = [];
    const inWindow = next && next.date < through;
    const sharedPayment = completeHistory && inWindow
      ? bill.payments.find(({ id }) => (claims.get(id)?.size ?? 0) > 1) : undefined;
    const overlap = Boolean(sharedPayment || (completeHistory && inWindow && next &&
      (sameSchedules.get(scheduleKey(bill, next))?.length ?? 0) > 1));
    const plan = bill.plan!;
    const rate = rates.get(plan.id);
    const currentRate = rate?.current && rate.plan_revision === plan.updated_at && !cancellation &&
      plan.user_id === evidence?.scope.userId && plan.household_id === evidence?.scope.householdId &&
      plan.account_id && isReviewedBillPaymentAccount(plan, rateAccounts.get(plan.account_id)) ? rate : undefined;
    const reviewedDebit = currentRate && currentRateDebit(plan, currentRate);
    const sameDebit = (payment: BillPayment | undefined) => Boolean(payment && reviewedDebit &&
      payment.id === reviewedDebit.id && payment.date === reviewedDebit.date && payment.amountCents === reviewedDebit.amountCents);
    const candidate = completeHistory ? subscriptionPriceChange(bill) : undefined;
    const priceChange = sameDebit(candidate?.payment) ? undefined : candidate;
    const priceReviewed = Boolean(priceChange && reviewedPrices.has(priceChange.key));
    if (completeHistory) {
      if (bill.possibleChargesAfterCancellation) reasons.push('later-charge');
      if (overlap) reasons.push('possible-overlap');
      if (bill.possibleUnusualCharge) reasons.push('unusual-charge');
      if (currentRate && !currentRate.payment_id && currentRate.first_charge_on <= today) reasons.push('check-rate');
      if (currentRate?.payment_id && !currentRate.evidence_needs_review && currentRate.payment_date &&
          currentRate.payment_date <= today && currentRate.payment_cents !== null &&
          currentRate.payment_cents !== currentRate.confirmed_cents) reasons.push('rate-mismatch');
      if (priceChange && !priceReviewed) reasons.push('price-change');
      const samePriceCandidate = next?.possiblePayments?.length === 1 && (sameDebit(next.possiblePayments[0]) ||
        (candidate?.possible && next.possiblePayments[0]?.id === candidate.payment.id));
      if (next?.hasPossibleMatch && !samePriceCandidate) reasons.push('possible-payment');
      if (next && renewalReviewDue(bill, today)) reasons.push('flagged');
      if (next && bill.cadence === 'annual' && next.date <= annualThrough &&
          next.date !== bill.plan?.reviewed_renewal_date &&
          !reviewedAnnual.has(annualSubscriptionReviewKey(bill, next))) reasons.push('annual-renewal');
    }
    const unambiguousUpcoming = dates.filter((event) => event.date < through && !uncertainSubscriptionCharge(event)).length;
    return {
      bill, next, reasons, sharedPayment, overlap, unambiguousUpcoming, priceChange, priceReviewed,
      reviewedRatePayment: reviewedDebit && currentRate && reviewedDebit.amountCents === currentRate.confirmed_cents
        ? { id: reviewedDebit.id, amountCents: reviewedDebit.amountCents, date: reviewedDebit.date } : undefined,
      ended: Boolean(cancellation && cancellation <= today),
    };
  }).sort((a, b) =>
    Number(a.ended) - Number(b.ended) ||
    scheduledDateForSort(a.bill, a.next).localeCompare(scheduledDateForSort(b.bill, b.next)) ||
    a.bill.name.localeCompare(b.bill.name) || a.bill.id.localeCompare(b.bill.id));
  const review = rows.filter(({ reasons }) => reasons.length).sort((a, b) =>
    priorities.indexOf(a.reasons[0]!) - priorities.indexOf(b.reasons[0]!));
  const grouped = new Map<string, bigint | null>();
  let possiblePayments = 0;
  if (completeHistory) {
    for (const event of upcoming) {
      if (uncertainSubscriptionCharge(event)) possiblePayments++;
      const currency = event.bill.currency;
      const total = grouped.has(currency) ? grouped.get(currency)! : 0n;
      grouped.set(currency, total !== null && Number.isSafeInteger(event.amountCents) && event.amountCents >= 0
        ? total + BigInt(event.amountCents) : null);
    }
  }
  // Withhold a currency subtotal when matching evidence or nearly identical
  // schedules make that subtotal uncertain. Keep the saved schedules intact.
  const overlappingCurrencies = new Set(rows.filter(({ overlap }) => overlap).map(({ bill }) => bill.currency));
  const totals = [...grouped].sort(([a], [b]) => a.localeCompare(b)).map(([currency, total]) => ({
    currency,
    amountCents: !overlappingCurrencies.has(currency) && total !== null && Number.isSafeInteger(Number(total)) ? Number(total) : Number.NaN,
    hasOverlap: overlappingCurrencies.has(currency),
  }));
  const possibleDuplicates = completeHistory ? possibleDuplicateSubscriptions(rows, today, through) : [];
  return { rows, review, upcoming, through, totals, possiblePayments, possibleDuplicates };
}

/** Keep both partial calendar months when the 12-month window starts mid-month. */
export function subscriptionCalendarMonths(
  agenda: ReturnType<typeof subscriptionReviewAgenda>, today: IsoDate, scope: { userId: string; householdId: string },
) {
  if (agenda.through !== addBillMonths(today, 12)) return [];
  const ranges: { month: IsoDate; start: IsoDate; end: IsoDate; partial: boolean }[] = [];
  const first = today.slice(0, 7) + '-01';
  for (let index = 0; index < 13; index++) {
    const month = addBillMonths(first, index);
    if (month >= agenda.through) break;
    const next = addBillMonths(month, 1);
    const start = month < today ? today : month;
    const end = addBillDays(next < agenda.through ? next : agenda.through, -1);
    ranges.push({ month, start, end, partial: start !== month || next > agenda.through });
  }
  return agenda.totals.flatMap(({ currency, hasOverlap, amountCents }) => {
    if (hasOverlap || !Number.isSafeInteger(amountCents) || amountCents <= 0) return [];
    const months = ranges.map((range) => ({ ...range, cents: 0, charges: [] as BillEvent[], possible: 0 }));
    const byMonth = new Map(months.map((bucket) => [bucket.month, bucket]));
    let total = 0;
    for (const event of agenda.upcoming) {
      if (event.bill.currency !== currency) continue;
      const plan = event.bill.plan;
      if (plan?.user_id !== scope.userId || plan.household_id !== scope.householdId ||
          plan.state !== 'tracked' || plan.classification !== 'subscription' || plan.currency !== currency) return [];
      const bucket = byMonth.get(event.date.slice(0, 7) + '-01');
      if (!bucket || event.date < bucket.start || event.date > bucket.end || event.status !== 'expected' ||
          !Number.isSafeInteger(event.amountCents) || event.amountCents < 0) return [];
      bucket.charges.push(event);
      if (uncertainSubscriptionCharge(event)) bucket.possible++;
      bucket.cents += event.amountCents;
      total += event.amountCents;
    }
    return total === amountCents ? [{ currency, months }] : [];
  });
}

export type BillWindowDays = 7 | 14 | 30;

/** Inclusive of today. Use the effective date after any move, and keep the
 * amount and evidence tied to exactly the same unpaid occurrences. */
export function upcomingBillWindow(events: readonly BillEvent[], today: IsoDate, days: BillWindowDays = 30) {
  const end = addBillDays(today, days - 1);
  const upcoming = events.filter((event) =>
    event.status === 'expected' && event.date >= today && event.date <= end,
  );
  const trackedCount = upcoming.filter(({ bill }) => bill.plan).length;
  return { upcoming, end, trackedCount, totals: recurringTotals(upcoming) };
}

export type LedgerBillPayment = BillPayment & {
  accountId: string;
  currency: string;
  payee: string;
  normalizedName: string;
  updatedAt?: string;
  /** Same visible prefix used to tell payments apart in rate review. */
  description?: string;
  providerTransfer?: true;
  /** The posted original may settle an exact bill, never set a new price or pattern. */
  splitParent?: boolean;
};

function isInBillCurrency(payment: LedgerBillPayment, currency: string) {
  return payment.currency.trim().toUpperCase() === currency;
}

export function collectBillPayments(
  rows: RecurringHistoryRow[],
  reference: RecurringReferenceData,
  today: IsoDate,
  { includePending = false }: { includePending?: boolean } = {},
): LedgerBillPayment[] {
  const accounts = new Set(reference.accounts.filter(isActiveBillAccount).map(({ id }) => id));
  const merchants = new Map(reference.merchants.map(({ id, name }) => [id, name]));
  const categoryKinds = new Map(reference.groups.map(({ id, type }) => [id, type]));
  const categories = new Map(reference.categories.map((category) => [category.id, categoryKinds.get(category.group_id)]));
  return rows.flatMap((row) => {
    if (!accounts.has(row.account_id) || row.date > today || row.deleted_at || row.is_hidden ||
        (row.is_pending && (!includePending || row.has_splits)) || row.parent_id || row.transfer_pair_id ||
        !Number.isSafeInteger(row.amount_cents) || row.amount_cents >= 0 ||
        (row.category_id && categories.get(row.category_id) !== 'expense')) return [];
    const merchant = row.merchant_id ? merchants.get(row.merchant_id) : undefined;
    const name = normalizePayee(merchant || row.original_description?.trim() || row.description);
    if (!name || genericPayee(name)) return [];
    const providerTransfer = isProviderTransfer(row.plaid_category);
    return [{
      id: row.id,
      date: row.date,
      amountCents: -row.amount_cents,
      accountId: row.account_id,
      currency: row.currency,
      payee: row.merchant_id || name,
      normalizedName: name,
      ...(typeof row.description === 'string' ? { description: Array.from(row.description).slice(0, 240).join('') } : {}),
      ...(providerTransfer ? { providerTransfer: true as const } : {}),
      ...(row.updated_at ? { updatedAt: row.updated_at } : {}),
      ...(row.has_splits ? { splitParent: true } : {}),
    }];
  });
}

type Schedule = Pick<BillPlanRow, 'anchor_date' | 'cadence'> & Partial<Pick<BillPlanRow, 'month_anchor_day'>>;
type ScheduleRange = { start: IsoDate; end: IsoDate };

/** Every nominal due date keeps the original anchor, including leap-day bills. */
export function billScheduleDates(
  { anchor_date: anchor, cadence, month_anchor_day: monthAnchorDay }: Schedule,
  { start, end }: ScheduleRange,
): IsoDate[] {
  if (start > end || anchor > end) return [];
  if (cadence === 'once') return anchor >= start ? [anchor] : [];

  const interval = CADENCE[cadence];
  const elapsedMonths =
    (Number(start.slice(0, 4)) - Number(anchor.slice(0, 4))) * 12 +
    Number(start.slice(5, 7)) - Number(anchor.slice(5, 7));
  const elapsedCycles = 'days' in interval
    ? Math.floor((dayNumber(start) - dayNumber(anchor)) / interval.days)
    : Math.floor(elapsedMonths / interval.months);
  const result: IsoDate[] = [];
  for (let index = Math.max(0, elapsedCycles); ; index += 1) {
    const due = index === 0 ? anchor : cycleDate(anchor, cadence, index, monthAnchorDay ?? undefined);
    // Date emits a signed year after 9999, which cannot be compared as a four-digit ISO date.
    if (due.startsWith('+') || due > end) return result;
    if (due >= start) result.push(due);
  }
}

type BillScheduleMark = Pick<BillOccurrenceRow, 'nominal_date' | 'moved_date' | 'status'>;

/** Tracked occurrences keep their original schedule date even after a move. */
export function billScheduleOccurrences<Mark extends BillScheduleMark>(
  plan: Schedule, marks: readonly Mark[], range: ScheduleRange,
) {
  const stored = new Map(marks.map((mark) => [mark.nominal_date, mark]));
  const dates = new Set(billScheduleDates(plan, range));
  if (plan.cadence === 'once') dates.add(plan.anchor_date);
  for (const mark of stored.values()) {
    const date = mark.moved_date ?? mark.nominal_date;
    if (date < range.start || date > range.end) continue;
    const nominal = mark.nominal_date;
    if (mark.status !== 'expected' || billScheduleDates(plan, { start: nominal, end: nominal }).length > 0) dates.add(nominal);
  }
  return [...dates].flatMap((nominalDate) => {
    const override = stored.get(nominalDate);
    const date = override?.moved_date ?? nominalDate;
    // Keep one-time reminders reachable even when they were overdue for a year.
    return date > range.end || (date < range.start && plan.cadence !== 'once') ? [] : [{ nominalDate, date, override }];
  });
}

export type MovedBillDate = {
  plan: BillPlanRow;
  occurrence: BillOccurrenceRow & { moved_date: IsoDate };
};

/** Keep explicit moves manageable even when their calendar occurrences are omitted. */
export function movedBillDatesOutsideCalendar(
  tracked: readonly Pick<VisibleBill, 'plan'>[], overrides: readonly BillOccurrenceRow[], today: IsoDate,
): MovedBillDate[] {
  const plans = new Map(tracked.flatMap<[string, BillPlanRow]>(({ plan }) =>
    plan?.state === 'tracked' && !plan.card_account_id ? [[plan.id, plan]] : []));
  const first = addBillMonths(today, -12);
  const last = addBillMonths(today, 12);
  return overrides.flatMap((occurrence) => {
    const { bill_id, nominal_date, moved_date } = occurrence;
    const plan = plans.get(bill_id);
    if (!plan || !moved_date || moved_date === nominal_date || (moved_date >= first && moved_date <= last)) return [];
    const cutoff = plan.cancellation_effective_date;
    if (cutoff && (moved_date >= cutoff || nominal_date >= cutoff)) return [];
    if (!billScheduleDates(plan, { start: nominal_date, end: nominal_date }).length) return [];
    return [{ plan, occurrence: { ...occurrence, moved_date } }];
  }).sort((a, b) => a.occurrence.nominal_date.localeCompare(b.occurrence.nominal_date) || a.plan.name.localeCompare(b.plan.name));
}

export function matchesMovedBillDate(reviewed: MovedBillDate, current: MovedBillDate) {
  return reviewed.plan.id === current.plan.id && reviewed.plan.user_id === current.plan.user_id &&
    reviewed.plan.household_id === current.plan.household_id && reviewed.plan.updated_at === current.plan.updated_at &&
    reviewed.occurrence.nominal_date === current.occurrence.nominal_date && reviewed.occurrence.moved_date === current.occurrence.moved_date &&
    reviewed.occurrence.status === current.occurrence.status && reviewed.occurrence.updated_at === current.occurrence.updated_at;
}

/** New schedules only. Existing schedules also need their payment evidence,
 * moves, skips, price history and cancellations before displaying a cost. */
export function previewBillSchedule(
  draft: Schedule & { amount_cents: number },
  today: IsoDate,
) {
  if (draft.cadence === 'once' || !Number.isSafeInteger(draft.amount_cents) ||
      draft.amount_cents <= 0 || draft.amount_cents > 1_000_000_000_000) return null;
  for (const date of [today, draft.anchor_date]) {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || date < '1900-01-01' ||
        !Number.isFinite(dayNumber(date)) || addBillDays(date, 0) !== date) return null;
  }
  const start = draft.anchor_date > today ? draft.anchor_date : today;
  const anniversary = addBillMonths(start, 12);
  if (anniversary.startsWith('+')) return null;
  // The first charge is included. The same date next year starts a new
  // window, just as it does in subscriptionReviewAgenda.
  const end = addBillDays(anniversary, -1);
  const dates = billScheduleDates(draft, { start, end });
  return { start, end, dates, rateCents: draft.amount_cents, amountCents: draft.amount_cents * dates.length };
}

function paymentTolerance(cadence: BillCadence) {
  return cadence === 'once' ? 3 : Math.min(5, CADENCE[cadence].tolerance);
}

function isPastDueSchedule({ bill, date, nominalDate }: BillEvent, today: IsoDate, start: IsoDate) {
  const plan = bill.plan;
  const cutoff = plan?.cancellation_effective_date;
  return plan?.state === 'tracked' && date < today && (bill.cadence === 'once' || date >= start) &&
    (!cutoff || (date < cutoff && nominalDate < cutoff));
}

/** Keep the review separate from the schedule's immediate past-due status. */
export function reviewOverdueBills(
  events: BillEvent[], today: IsoDate, visibleAccountIds: ReadonlySet<string>, historyStart: IsoDate | null,
  nearbyPayments: LedgerBillPayment[] = [],
): BillEvent[] {
  if (!historyStart) return [];
  const start = addBillDays(today, -TRACKED_PAST_DUE_DAYS);
  const latest = new Map<string, BillEvent>();
  const reviewedPayments = new Set(events.flatMap(({ reviewedPaymentMatch }) => reviewedPaymentMatch ? [reviewedPaymentMatch.payment_id] : []));
  for (const event of events) {
    const { bill, date, nominalDate, status, hasPossibleMatch, override } = event;
    const accountId = bill.plan?.account_id;
    if (!isPastDueSchedule(event, today, start) || (accountId && !visibleAccountIds.has(accountId))) continue;
    if (status !== 'expected' || hasPossibleMatch || (latest.get(bill.id)?.date ?? '') > date) continue;
    const tolerance = paymentTolerance(bill.cadence);
    if (addBillDays(date, Math.max(3, tolerance)) >= today) continue;
    const earliestMatch = addBillDays(date, -tolerance);
    const latestMatch = addBillDays(date, Math.max(5, tolerance));
    const payee = normalizePayee(bill.name);
    const expectedAmount = bill.plan ? occurrenceMatchAmount(bill.plan, nominalDate) : bill.estimatedAmountCents;
    if (bill.accountId && (earliestMatch < historyStart || nearbyPayments.some((payment) =>
        payment.accountId === bill.accountId && isInBillCurrency(payment, bill.currency) &&
        !reviewedPayments.has(payment.id) && (bill.plan?.classification !== 'subscription' || !payment.providerTransfer) &&
        (!payment.splitParent || payment.amountCents === expectedAmount) &&
        !override?.ignored_payment_ids?.includes(payment.id) &&
        payment.date >= earliestMatch && payment.date <= latestMatch &&
        (bill.plan?.classification === 'subscription' ? plausibleSubscriptionCharge(payment.amountCents, expectedAmount)
          : closeAmount(payment.amountCents, bill.estimatedAmountCents)) &&
        (payment.payee === bill.payeeKey || payment.normalizedName === payee)))) continue;
    latest.set(bill.id, event);
  }
  return [...latest.values()].sort((a, b) => b.date.localeCompare(a.date) || a.bill.name.localeCompare(b.bill.name));
}

function overlap(plan: BillPlanRow, bill: RecurringBill, reviewedPlanByPayment: ReadonlyMap<string, string>,
  confirmedRenewals: ReadonlySet<string>,
) {
  if (plan.account_id !== bill.accountId || plan.currency !== bill.currency) return 0;
  const historyIds = new Set(plan.evidence_ids.filter((id) => (reviewedPlanByPayment.get(id) ?? plan.id) === plan.id));
  return bill.payments.filter(({ id }) => historyIds.has(id) || confirmedRenewals.has(id)).length;
}

function plausibleSubscriptionCharge(amount: number, expected: number): boolean {
  return amount >= expected / 2 && amount <= expected * 2;
}

function isManualSubscription(plan: BillPlanRow) {
  return plan.classification === 'subscription' && !plan.source_payment_id;
}

function isDetectedSubscription(plan: BillPlanRow) {
  return plan.classification === 'subscription' && Boolean(plan.source_payment_id);
}

function reviewedOccurrenceAmount(plan: BillPlanRow, nominalDate: IsoDate): number {
  const period = plan.classification === 'subscription'
    ? plan.subscription_price_history?.find(({ before }) => nominalDate < before) : undefined;
  return period?.amount_cents ?? plan.amount_cents;
}

function occurrenceMatchAmount(plan: BillPlanRow, nominalDate: IsoDate): number {
  return isManualSubscription(plan) ? reviewedOccurrenceAmount(plan, nominalDate) : plan.amount_cents;
}

function reviewedPaymentMatchesAmount(plan: BillPlanRow, match: ReviewedBillPaymentMatch) {
  // A detected renewal was exact when it was confirmed. Its receipt retains
  // the posted amount when the scheduled price changes.
  return isDetectedSubscription(plan)
    ? Number.isSafeInteger(match.amount_cents) && match.amount_cents > 0
    : match.amount_cents === occurrenceMatchAmount(plan, match.nominal_date);
}

type SubscriptionSpendingPayment = BillPayment & { firstChargeAtConfirmedRate?: true };
type SubscriptionSpending = { id: string; name: string; ended: boolean; amountCents: bigint; payments: SubscriptionSpendingPayment[] };
type SubscriptionCurrencySpending = { currency: string; amountCents: bigint; subscriptions: SubscriptionSpending[] };
export type SubscriptionSpendingHistory = {
  months: { month: string; currencies: SubscriptionCurrencySpending[] }[];
  incomplete: boolean;
  ambiguous: boolean;
  rateReviewsToCheck?: { billId: string; name: string }[];
};

/** Deliberately separate recorded evidence from inferred calendar matches and scheduled amounts. */
export function subscriptionSpendingHistory({ plans, overrides, reviewedPaymentMatches, rateReviews, ledger, paymentRevisions, accounts, scope, today, truncated }: {
  plans: readonly BillPlanRow[];
  overrides: readonly BillOccurrenceRow[];
  reviewedPaymentMatches?: readonly ReviewedBillPaymentMatch[] | undefined;
  rateReviews?: readonly SubscriptionRateReview[] | undefined;
  ledger: readonly LedgerBillPayment[];
  paymentRevisions?: ReadonlyMap<string, string> | undefined;
  accounts: readonly AccountRow[];
  scope: { userId: string; householdId: string };
  today: IsoDate;
  truncated: boolean;
}): SubscriptionSpendingHistory {
  const visible = new Map(accounts.filter((account) => isActiveBillAccount(account) && account.household_id === scope.householdId &&
    (account.visibility === 'family' || account.owner_user_id === scope.userId)).map((account) => [account.id, account]));
  const active = new Map(plans.filter((plan) => plan.state === 'tracked' && plan.user_id === scope.userId &&
    plan.household_id === scope.householdId && plan.account_id && visible.has(plan.account_id) && !plan.card_account_id &&
    /^[A-Z]{3}$/.test(plan.currency)).map((plan) => [plan.id, plan]));
  const marks = new Map(overrides.map((mark) => [`${mark.bill_id}/${mark.nominal_date}`, mark]));
  const ignored = new Map<string, Set<string>>();
  for (const mark of overrides) {
    const ids = ignored.get(mark.bill_id) ?? new Set<string>();
    for (const id of mark.ignored_payment_ids) ids.add(id);
    ignored.set(mark.bill_id, ids);
  }
  const payments = new Map(ledger.map((payment) => [payment.id, payment]));
  type Claim = { plan: BillPlanRow; payment: SubscriptionSpendingPayment };
  const reviewed = new Map<string, Claim | null>();
  const saved = new Map<string, Claim | null>();
  const subscriptionClaims = new Set<string>();
  let incomplete = truncated || [...active.values()].some((plan) =>
    plan.classification === 'subscription' && isReviewedBillPaymentAccount(plan, visible.get(plan.account_id!)) &&
    (!reviewedPaymentMatches || (!rateReviews && plan.cadence !== 'once' && !plan.cancellation_effective_date)));

  function include(claims: Map<string, Claim | null>, plan: BillPlanRow, payment: SubscriptionSpendingPayment) {
    const { id, date, amountCents, firstChargeAtConfirmedRate } = payment;
    if (plan.classification === 'subscription') subscriptionClaims.add(id);
    const previous = claims.get(id);
    if (previous === undefined) claims.set(id, { plan, payment: { id, date, amountCents,
      ...(firstChargeAtConfirmedRate ? { firstChargeAtConfirmedRate } : {}) } });
    else if (previous && (previous.plan.id !== plan.id || previous.payment.date !== date || previous.payment.amountCents !== amountCents)) {
      claims.set(id, null);
    }
  }

  function isPosted({ id, date, amountCents }: BillPayment) {
    const day = dayNumber(date);
    return Boolean(id) && Number.isFinite(day) && addBillDays(date, 0) === date && date <= today &&
      Number.isSafeInteger(amountCents) && amountCents > 0;
  }

  for (const match of reviewedPaymentMatches ?? []) {
    const plan = active.get(match.bill_id);
    if (!plan) continue;
    const { nominal_date: nominal, payment_id: id, payment_date: date, amount_cents: amountCents } = match;
    const payment = { id, date, amountCents };
    const mark = marks.get(`${plan.id}/${nominal}`);
    const due = mark?.moved_date ?? nominal;
    const live = payments.get(id);
    if (plan.classification === 'subscription' && live?.providerTransfer) continue;
    if (!isReviewedBillPaymentAccount(plan, visible.get(plan.account_id!)) || match.plan_revision !== plan.updated_at ||
        (mark?.updated_at ?? null) !== match.occurrence_revision || (mark && mark.status !== 'expected') ||
        mark?.ignored_payment_ids.includes(id) || !isPosted(payment) ||
        (plan.cancellation_effective_date && (nominal >= plan.cancellation_effective_date || due >= plan.cancellation_effective_date)) ||
        (isDetectedSubscription(plan) && live?.splitParent) ||
        !(Math.abs(dayNumber(date) - dayNumber(due)) <= 7) || !billScheduleDates(plan, { start: nominal, end: nominal }).length ||
        !reviewedPaymentMatchesAmount(plan, match) || (live &&
          (live.accountId !== plan.account_id || live.date !== date || live.amountCents !== amountCents || !isInBillCurrency(live, plan.currency)))) {
      if (plan.classification === 'subscription') incomplete = true;
      continue;
    }
    include(reviewed, plan, payment);
  }

  for (const plan of active.values()) {
    const ids = new Set(plan.evidence_ids);
    if (plan.source_payment_id) ids.add(plan.source_payment_id);
    for (const id of ids) {
      if (ignored.get(plan.id)?.has(id) || reviewed.has(id)) continue;
      const payment = payments.get(id);
      if (plan.classification === 'subscription' && payment?.providerTransfer) continue;
      if (!payment || payment.splitParent || payment.accountId !== plan.account_id || !isInBillCurrency(payment, plan.currency) ||
          !isPosted(payment) || (plan.cancellation_effective_date && payment.date >= plan.cancellation_effective_date)) {
        if (plan.classification === 'subscription') incomplete = true;
        continue;
      }
      include(saved, plan, payment);
    }
  }

  const rates = new Map<string, Claim | null>();
  const currentRateDebit = rateDebitReader(plans, rateReviews ?? [], reviewedPaymentMatches, payments, paymentRevisions, today);
  const rateReviewsToCheck = new Map<string, { billId: string; name: string }>();
  function checkRate(plan: BillPlanRow) {
    rateReviewsToCheck.set(plan.id, { billId: plan.id, name: plan.name });
  }
  for (const rate of rateReviews ?? []) {
    const plan = active.get(rate.bill_id);
    if (!plan || plan.classification !== 'subscription' || plan.cadence === 'once' ||
        !isReviewedBillPaymentAccount(plan, visible.get(plan.account_id!)) || !rate.comparable ||
        !Number.isSafeInteger(rate.baseline_cents) || !Number.isSafeInteger(rate.confirmed_cents) ||
        rate.confirmed_cents <= 0 || rate.confirmed_cents >= rate.baseline_cents) continue;
    const id = rate.payment_id;
    if (!id) {
      if (rate.evidence_needs_review) checkRate(plan);
      continue;
    }
    const existing = reviewed.has(id) ? reviewed.get(id) : saved.get(id);
    if (existing?.plan.id === plan.id) continue; // The debit is already counted for this subscription.
    const payment = currentRateDebit(plan, rate);
    if (incomplete || !reviewedPaymentMatches || !payment || payment.amountCents !== rate.confirmed_cents ||
        existing !== undefined || ignored.get(plan.id)?.has(id) ||
        plans.some((other) => other.id !== plan.id && other.user_id === scope.userId && other.household_id === scope.householdId &&
          other.account_id === plan.account_id && (other.source_payment_id === id || other.evidence_ids.includes(id)))) {
      checkRate(plan);
      continue;
    }
    const previous = rates.get(id);
    if (previous === null || (previous && previous.plan.id !== plan.id)) {
      if (previous) checkRate(previous.plan);
      checkRate(plan);
    }
    include(rates, plan, { ...payment, firstChargeAtConfirmedRate: true });
  }

  const grouped = new Map<string, Map<string, Map<string, SubscriptionSpending>>>();
  let ambiguous = false;
  for (const [id, claim] of [...reviewed, ...saved, ...rates]) {
    if (!claim) {
      if (subscriptionClaims.has(id)) ambiguous = true;
      continue;
    }
    const { plan, payment } = claim;
    if (plan.classification !== 'subscription') continue;
    const month = payment.date.slice(0, 7);
    const currencies = grouped.get(month) ?? new Map<string, Map<string, SubscriptionSpending>>();
    const subscriptions = currencies.get(plan.currency) ?? new Map<string, SubscriptionSpending>();
    const entry = subscriptions.get(plan.id) ?? {
      id: plan.id, name: plan.name, ended: Boolean(plan.cancellation_effective_date && plan.cancellation_effective_date <= today),
      amountCents: 0n, payments: [],
    };
    entry.payments.push(payment);
    entry.amountCents += BigInt(payment.amountCents);
    subscriptions.set(plan.id, entry);
    currencies.set(plan.currency, subscriptions);
    grouped.set(month, currencies);
  }

  const months = [...grouped.keys()].sort((a, b) => b.localeCompare(a)).map((month) => ({
    month,
    currencies: [...grouped.get(month)!].sort(([a], [b]) => a.localeCompare(b)).map(([currency, entries]) => {
      const subscriptions = [...entries.values()].sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
      for (const entry of subscriptions) entry.payments.sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
      return { currency, subscriptions, amountCents: subscriptions.reduce((sum, entry) => sum + entry.amountCents, 0n) };
    }),
  }));
  return { months, incomplete, ambiguous, ...(rateReviewsToCheck.size ? { rateReviewsToCheck: [...rateReviewsToCheck.values()] } : {}) };
}

function matchesPlanSchedule(plan: BillPlanRow, recording: RecurringBill): boolean {
  if ((plan.source_payment_id && !plan.cancellation_effective_date) || !plan.account_id ||
      plan.account_id !== recording.accountId || plan.currency !== recording.currency || plan.cadence !== recording.cadence ||
      (plan.cancellation_payee_key
        ? plan.cancellation_payee_key !== recording.payeeKey
        : normalizePayee(plan.name) !== normalizePayee(recording.name))) return false;
  const tolerance = paymentTolerance(plan.cadence);
  const nearbyDates = (date: IsoDate) =>
    billScheduleDates(plan, { start: addBillDays(date, -tolerance), end: addBillDays(date, tolerance) });
  if (nearbyDates(recording.nextDate).length !== 1) return false;
  if (plan.classification !== 'subscription') return plan.amount_cents === recording.estimatedAmountCents;
  if (plausibleSubscriptionCharge(recording.estimatedAmountCents, plan.amount_cents)) return true;

  const latest = recording.payments[0];
  if (!latest || !isManualSubscription(plan) || !plan.subscription_price_history?.length) return false;
  const [nominalDate, alternative] = nearbyDates(latest.date);
  return Boolean(nominalDate && !alternative && occurrenceMatchAmount(plan, nominalDate) === recording.estimatedAmountCents);
}

/** An unassigned schedule can replace an estimate for the same occurrence.
 * Its saved date and status still govern, and posted evidence stays separate. */
function reconcileUnlinkedBillEstimates(
  estimates: readonly BillEvent[],
  bills: readonly VisibleBill[],
  overridesByPlan: ReadonlyMap<string, BillOccurrenceRow[]>,
) {
  const groupKey = (bill: VisibleBill) => JSON.stringify([normalizePayee(bill.name), bill.currency.toUpperCase(), bill.estimatedAmountCents]);
  const groups = new Map<string, VisibleBill[]>();
  for (const bill of bills) {
    if (!bill.plan || bill.accountId || bill.plan.source_payment_id || bill.plan.card_account_id) continue;
    const key = groupKey(bill);
    const group = groups.get(key) ?? [];
    group.push(bill);
    groups.set(key, group);
  }

  const claims = new Map<BillEvent, { key: string; tracked: boolean; matchesRecurringSchedule: boolean }[]>();
  const byOccurrence = new Map<string, BillEvent[]>();
  for (const estimate of estimates) {
    if (estimate.status !== 'expected') continue;
    for (const bill of groups.get(groupKey(estimate.bill)) ?? []) {
      if (bill.cadence !== 'once' && bill.cadence !== estimate.bill.cadence) continue;
      const plan = bill.plan!;
      const tracked = plan.state === 'tracked';
      const tolerance = paymentTolerance(bill.cadence);
      const range = { start: addBillDays(estimate.date, -tolerance), end: addBillDays(estimate.date, tolerance) };
      const nominalDates = billScheduleDates(plan, range);
      const dates = new Set(nominalDates);
      for (const mark of overridesByPlan.get(bill.id) ?? []) {
        if (!mark.moved_date || mark.moved_date < range.start || mark.moved_date > range.end) continue;
        const nominal = mark.nominal_date;
        if (billScheduleDates(plan, { start: nominal, end: nominal }).length) dates.add(nominal);
      }
      for (const date of dates) {
        const key = JSON.stringify([bill.id, date]);
        const matches = byOccurrence.get(key) ?? [];
        matches.push(estimate);
        byOccurrence.set(key, matches);
        const candidates = claims.get(estimate) ?? [];
        candidates.push({
          key, tracked,
          // A moved date can explain one estimate without matching its recurring schedule.
          matchesRecurringSchedule: tracked && plan.cadence !== 'once' && !plan.cancellation_effective_date &&
            nominalDates.includes(date),
        });
        claims.set(estimate, candidates);
      }
    }
  }

  const replacements = new Map<BillEvent, boolean>();
  const ambiguous = new Set<BillEvent>();
  const matchedSuggestions = new Set<VisibleBill>();
  for (const [estimate, candidates] of claims) {
    const [candidate, alternative] = candidates;
    if (candidate && (alternative || byOccurrence.get(candidate.key)!.length > 1)) ambiguous.add(estimate);
    else if (candidate) {
      replacements.set(estimate, candidate.tracked);
      if (candidate.matchesRecurringSchedule && estimate.date === estimate.bill.nextDate) {
        matchedSuggestions.add(estimate.bill);
      }
    }
  }
  return { replacements, ambiguous, matchedSuggestions };
}

export function buildRecurringWorkspace({
  detected: availableEstimates,
  overdueEstimates: expiredEstimates = [],
  plans: availablePlans,
  overrides,
  statementPayments = [],
  reviewedPaymentMatches,
  paymentRevisions,
  ledger: availableLedger,
  accounts,
  today,
}: {
  detected: RecurringBill[];
  overdueEstimates?: RecurringBill[];
  plans: BillPlanRow[];
  overrides: BillOccurrenceRow[];
  statementPayments?: CardStatementPayment[];
  reviewedPaymentMatches?: ReviewedBillPaymentMatch[] | undefined;
  paymentRevisions?: ReadonlyMap<string, string> | undefined;
  ledger: LedgerBillPayment[];
  accounts: BillAccount[];
  today: IsoDate;
}) {
  const activeAccounts = new Map(accounts.filter(isActiveBillAccount).map((account) => [account.id, account]));
  const plans = availablePlans.filter((plan) => (!plan.account_id || activeAccounts.has(plan.account_id)) &&
    (!plan.card_account_id || (Boolean(plan.account_id) && activeAccounts.has(plan.card_account_id))));
  const range = { start: addBillMonths(today, -12), end: addBillMonths(today, 12) };
  const byPlan = new Map<string, BillOccurrenceRow[]>();
  for (const item of overrides) {
    const items = byPlan.get(item.bill_id) ?? [];
    items.push(item);
    byPlan.set(item.bill_id, items);
  }
  const schedules = new Map(plans.filter(({ state }) => state === 'tracked').map((plan) => [
    plan.id, billScheduleOccurrences(plan, byPlan.get(plan.id) ?? [], range),
  ]));
  const occurrenceKey = (billId: string, day: string) => `${billId}/${day}`;
  const reviewedByOccurrence = new Map<string, { match: ReviewedBillPaymentMatch; payee: string | undefined }>();
  const reviewedPlanByPayment = new Map<string, string>();
  const priorRenewalsByPlan = new Map<string, Map<string, { nominalDate: IsoDate; payment: LedgerBillPayment }>>();
  let reconciledPaymentMatches = reviewedPaymentMatches;
  if (reviewedPaymentMatches?.length) {
    const knownPayments = new Map(availableLedger.map((payment) => [payment.id, payment]));
    const historyStart = addBillMonths(today, -37);
    // Tracking and ledger queries can arrive in either order. Only a row
    // actually observed at a different revision invalidates a saved match here.
    reconciledPaymentMatches = reviewedPaymentMatches.filter(({ payment_id, payment_revision }) => {
      const observed = paymentRevisions?.get(payment_id);
      const projected = knownPayments.get(payment_id)?.updatedAt;
      return (observed === undefined || observed === payment_revision) &&
        (projected === undefined || projected === payment_revision);
    });
    const planById = new Map(plans.map((plan) => [plan.id, plan]));
    for (const match of reconciledPaymentMatches) {
      const plan = planById.get(match.bill_id);
      const account = plan?.account_id ? activeAccounts.get(plan.account_id) : undefined;
      if (!plan || plan.state !== 'tracked' || plan.updated_at !== match.plan_revision ||
          !isReviewedBillPaymentAccount(plan, account) || match.payment_date > today ||
          !reviewedPaymentMatchesAmount(plan, match)) continue;
      const nominalDate = match.nominal_date;
      let occurrence = schedules.get(plan.id)?.find((date) => date.nominalDate === nominalDate);
      if (!occurrence && isDetectedSubscription(plan) && billScheduleDates(plan, { start: nominalDate, end: nominalDate }).length) {
        const override = byPlan.get(plan.id)?.find((mark) => mark.nominal_date === nominalDate);
        occurrence = { nominalDate, date: override?.moved_date ?? nominalDate, override };
      }
      if (!occurrence || (occurrence.override?.updated_at ?? null) !== match.occurrence_revision ||
          (occurrence.override && occurrence.override.status !== 'expected') ||
          occurrence.override?.ignored_payment_ids.includes(match.payment_id) ||
          (plan.cancellation_effective_date && (occurrence.date >= plan.cancellation_effective_date ||
            occurrence.nominalDate >= plan.cancellation_effective_date)) ||
          !(Math.abs(dayNumber(match.payment_date) - dayNumber(occurrence.date)) <= 7)) continue;
      const live = knownPayments.get(match.payment_id);
      if (plan.classification === 'subscription' && live?.providerTransfer) continue;
      if (isDetectedSubscription(plan) && live?.splitParent) continue;
      if (live && (live.accountId !== plan.account_id || live.date !== match.payment_date || live.amountCents !== match.amount_cents ||
          !isInBillCurrency(live, plan.currency))) continue;
      const key = occurrenceKey(plan.id, occurrence.nominalDate);
      if (reviewedPlanByPayment.has(match.payment_id) || reviewedByOccurrence.has(key)) continue;
      reviewedPlanByPayment.set(match.payment_id, plan.id);
      reviewedByOccurrence.set(key, { match, payee: live?.payee });
      if (isDetectedSubscription(plan) && live && live.updatedAt === match.payment_revision && live.date >= historyStart) {
        const renewals = priorRenewalsByPlan.get(plan.id) ?? new Map();
        renewals.set(live.id, { nominalDate, payment: live });
        priorRenewalsByPlan.set(plan.id, renewals);
      }
    }
  }
  const activeLedger = availableLedger.filter(({ accountId }) => activeAccounts.has(accountId));
  // Detected estimates carry payment IDs without their provider categories.
  const providerTransferIds = new Set(activeLedger.filter(({ providerTransfer }) => providerTransfer).map(({ id }) => id));
  // A reviewed debit can identify its own schedule's payee. Only unassigned
  // debits may settle another date or be used for price review or estimates.
  const ledger = activeLedger.filter(({ id }) => !reviewedPlanByPayment.has(id));
  const historyById = new Map(activeLedger.filter((payment) => !payment.splitParent).map((payment) => [payment.id, payment]));
  const detected = [...availableEstimates, ...expiredEstimates].filter(({ accountId, payments }) =>
    activeAccounts.has(accountId) && !payments.some(({ id }) => providerTransferIds.has(id)));
  const postedStatements = new Map(statementPayments.map((payment) => [payment.bill_id, payment]));
  const detectedByPlan = new Map<string, RecurringBill>();
  const used = new Set<string>();
  for (const plan of [...plans].sort((a, b) => b.evidence_ids.length - a.evidence_ids.length)) {
    if (plan.card_account_id) continue;
    const candidates = detected.filter((bill) => !used.has(bill.id));
    const confirmedRenewals = new Set(priorRenewalsByPlan.get(plan.id)?.keys());
    const matches = candidates.flatMap((bill) => {
      const shared = overlap(plan, bill, reviewedPlanByPayment, confirmedRenewals);
      return shared ? [{ bill, shared }] : [];
    }).sort((a, b) => b.shared - a.shared);
    const manual = !matches.length ? candidates.filter((bill) => matchesPlanSchedule(plan, bill)) : [];
    const exact = manual.filter((bill) => bill.estimatedAmountCents === plan.amount_cents);
    const scheduleMatches = exact.length ? exact : manual;
    const match = matches[0] && matches[0].shared > (matches[1]?.shared ?? 0)
      ? matches[0].bill
      : scheduleMatches.length === 1 ? scheduleMatches[0] : undefined;
    if (match) {
      detectedByPlan.set(plan.id, match);
      used.add(match.id);
    }
  }

  const historyByPlan = new Map(plans.map((plan) => {
    const ids = new Set(plan.evidence_ids);
    if (plan.source_payment_id) ids.add(plan.source_payment_id);
    const evidence = [...ids].flatMap((id) => {
      const payment = historyById.get(id);
      return payment && (reviewedPlanByPayment.get(id) ?? plan.id) === plan.id &&
        (plan.classification !== 'subscription' || !payment.providerTransfer) &&
        payment.accountId === plan.account_id && isInBillCurrency(payment, plan.currency) ? [payment] : [];
    });
    return [plan.id, evidence] as const;
  }));
  const recordedPaymentOwners = new Map<string, Set<string>>();
  function recordPaymentOwner(id: string, planId: string) {
    const owners = recordedPaymentOwners.get(id) ?? new Set<string>();
    owners.add(planId);
    recordedPaymentOwners.set(id, owners);
  }
  for (const [planId, evidence] of historyByPlan) {
    for (const { id } of evidence) recordPaymentOwner(id, planId);
  }

  const tracked = plans.map<VisibleBill>((plan) => {
    const observed = detectedByPlan.get(plan.id);
    const evidence = historyByPlan.get(plan.id)!;
    const observedPayments = observed?.payments ?? evidence;
    const planOverrides = byPlan.get(plan.id) ?? [];
    const ignored = new Set(planOverrides.flatMap((item) => item.ignored_payment_ids ?? []));
    const unmodifiedFutureStart = plan.classification === 'subscription' && range.end >= today && plan.anchor_date > range.end &&
      !plan.cancellation_effective_date && !planOverrides.length && !plan.source_payment_id && !plan.evidence_ids.length && !observedPayments.length;
    return {
      plan,
      id: plan.id,
      name: plan.name,
      payeeKey: plan.cancellation_payee_key || observed?.payeeKey ||
        evidence.find(({ id }) => id === plan.source_payment_id)?.payee,
      accountId: plan.account_id ?? '',
      accountName: (plan.account_id && activeAccounts.get(plan.account_id)?.name) || '',
      categoryName: observed?.categoryName ?? null,
      categoryIcon: null,
      currency: plan.currency,
      cadence: plan.cadence,
      payments: observedPayments.filter(({ id, amountCents }) => !ignored.has(id) && !reviewedPlanByPayment.has(id) &&
        (!isManualSubscription(plan) || (!plan.subscription_price_history?.length && amountCents === plan.amount_cents))
      ).sort((a, b) => b.date.localeCompare(a.date)),
      estimatedAmountCents: plan.amount_cents,
      nextDate: plan.anchor_date,
      ...(unmodifiedFutureStart ? { scheduledStartBeyondWindow: plan.anchor_date } : {}),
      monthAnchorDay: plan.month_anchor_day ?? undefined,
      amountChange: null,
    };
  });

  const unmatchedEstimates = detected.filter((bill) => !used.has(bill.id)).map((bill) => ({
    ...bill, accountName: activeAccounts.get(bill.accountId)!.name, plan: null,
    payments: bill.payments.filter(({ id }) => !reviewedPlanByPayment.has(id)),
  }));
  const unmatchedEstimatePaymentIds = new Set(unmatchedEstimates.flatMap(({ payments }) => payments.map(({ id }) => id)));
  // Detected evidence can predate a plan's first tracked occurrence.
  const detectedPaymentOwners = new Map<string, string | null>();
  for (const [planId, detected] of detectedByPlan) {
    for (const { id } of detected.payments) {
      const owner = detectedPaymentOwners.get(id);
      detectedPaymentOwners.set(id, owner === undefined || owner === planId ? planId : null);
    }
  }
  function belongsToAnotherDetectedSchedule(id: string, planId: string) {
    const owner = detectedPaymentOwners.get(id);
    return unmatchedEstimatePaymentIds.has(id) || (owner !== undefined && owner !== planId);
  }
  const visibleTracked = tracked.filter(({ plan }) => plan?.state === 'tracked');
  const possibleMatches = new Map<BillEvent, LedgerBillPayment[]>();
  const detectedRenewalCandidates = new Map<BillEvent, LedgerBillPayment[]>();
  const excludedDetectedPrices = new Map<VisibleBill, Set<string>>();
  const priceCandidates = new Map<BillEvent, LedgerBillPayment[]>();
  const priceClaims = new Map<string, number>();
  const cancellationCandidates: { bill: VisibleBill; payment: LedgerBillPayment }[] = [];
  const cancellationClaims = new Map<string, Set<string>>();
  const unusualCandidates = new Map<BillEvent, LedgerBillPayment>();
  const unusualClaims = new Map<string, number>();
  const activeClaims = new Map<string, number>();
  const claimed = new Map<string, BillEvent[]>();
  const events: BillEvent[] = [];
  for (const bill of visibleTracked) {
    const plan = bill.plan!;
    const manualSubscription = isManualSubscription(plan);
    const newestPriceBoundary = plan.subscription_price_history?.at(-1)?.before;
    const cancellationDate = plan.cancellation_effective_date;
    const normalizedName = normalizePayee(plan.name);
    const linked = detectedByPlan.get(plan.id);
    const linkedIds = new Set(linked?.payments.map(({ id }) => id));
    const linkedPayees = new Set(historyByPlan.get(plan.id)!.map(({ payee }) => payee));
    if (plan.cancellation_payee_key) linkedPayees.add(plan.cancellation_payee_key);
    const account = activeAccounts.get(bill.accountId);
    const canReviewDetectedRenewal = isDetectedSubscription(plan) && isReviewedBillPaymentAccount(plan, account);
    const priorRenewals = [...(priorRenewalsByPlan.get(plan.id)?.values() ?? [])];
    const canReviewCharge = plan.classification === 'subscription' && account &&
      (!account.household_id || account.household_id === plan.household_id) &&
      (account.visibility !== 'private' || !account.owner_user_id || account.owner_user_id === plan.user_id);
    const samePayee = (payment: LedgerBillPayment) => linkedPayees.size > 0
      ? linkedPayees.has(payment.payee) : payment.normalizedName === normalizedName;
    const matchesAmount = (payment: LedgerBillPayment) => plan.classification === 'subscription'
      ? manualSubscription || plausibleSubscriptionCharge(payment.amountCents, plan.amount_cents)
      : linkedPayees.size > 0
        ? closeAmount(payment.amountCents, plan.amount_cents)
        : payment.amountCents === plan.amount_cents;
    const accountPayments = plan.account_id && !plan.card_account_id ? ledger.filter((payment) =>
      payment.accountId === plan.account_id && isInBillCurrency(payment, plan.currency) &&
      (plan.classification !== 'subscription' || !payment.providerTransfer),
    ) : [];
    const relatedPayments = accountPayments.filter((payment) =>
      linkedIds.has(payment.id) || ((canReviewCharge || matchesAmount(payment)) && samePayee(payment)),
    );
    const renewalPayments = canReviewDetectedRenewal ? accountPayments.filter((payment) =>
      payment.date <= today && !payment.splitParent &&
      !recordedPaymentOwners.has(payment.id) && !belongsToAnotherDetectedSchedule(payment.id, plan.id) &&
      (linkedPayees.has(payment.payee) || priorRenewals.some((prior) => prior.payment.payee === payment.payee)),
    ) : [];
    for (const { nominalDate, date, override } of schedules.get(plan.id) ?? []) {
      const expectedAmount = occurrenceMatchAmount(plan, nominalDate);
      const event: BillEvent = {
        bill, nominalDate, date, override,
        amountCents: expectedAmount, status: override?.status ?? 'expected',
      };
      if (event.status === 'skipped') {
        events.push(event);
        continue;
      }
      if (plan.card_account_id) {
        const payment = postedStatements.get(plan.id);
        if (payment && nominalDate === plan.anchor_date && payment.plan_revision === plan.updated_at &&
            payment.occurrence_revision === (override?.updated_at ?? null)) {
          event.paymentId = payment.payment_id;
          recordPaymentOwner(payment.payment_id, plan.id);
          if (event.status === 'expected') event.status = 'posted';
          bill.payments.push({ id: payment.payment_id, date: payment.payment_date, amountCents: plan.amount_cents });
        }
        events.push(event);
        continue;
      }
      const evidence = reviewedByOccurrence.get(occurrenceKey(plan.id, nominalDate));
      if (evidence) {
        const { match: reviewed, payee } = evidence;
        event.reviewedPaymentMatch = reviewed;
        event.paymentId = reviewed.payment_id;
        event.amountCents = reviewed.amount_cents;
        event.date = reviewed.payment_date;
        event.status = 'posted';
        const payment = { id: reviewed.payment_id, date: reviewed.payment_date, amountCents: reviewed.amount_cents };
        bill.payments.push(payment);
        // A confirmation can settle a date without ledger history. Only the
        // matching ledger row establishes a payee for duplicate detection.
        if (plan.classification === 'subscription' && payee) {
          (bill.postedSubscriptionCharges ??= []).push({ ...payment, payee, nominalDate });
        }
        events.push(event);
        continue;
      }
      const nearby = relatedPayments.filter((payment) =>
        !override?.ignored_payment_ids?.includes(payment.id) &&
        // Only the bank total, including any corrections, can settle the
        // occurrence. Do not infer a subscription price from split records.
        (!payment.splitParent || payment.amountCents === expectedAmount) &&
        Math.abs(dayNumber(payment.date) - dayNumber(date)) <= paymentTolerance(plan.cadence),
      );
      const matches = nearby.filter((payment) => linkedIds.has(payment.id) || matchesAmount(payment));
      const unusual = canReviewCharge && event.status === 'expected' ? nearby.filter((payment) =>
        !payment.splitParent && payment.date <= today && !belongsToAnotherDetectedSchedule(payment.id, plan.id) &&
        (linkedIds.has(payment.id) || samePayee(payment)) && payment.amountCents / 2 > expectedAmount,
      ) : [];
      if (cancellationDate && (date >= cancellationDate || nominalDate >= cancellationDate) && event.status === 'expected') {
        const laterCharges = canReviewCharge ? matches.filter((payment) => payment.date >= cancellationDate && payment.date <= today &&
          !belongsToAnotherDetectedSchedule(payment.id, plan.id) &&
          (!manualSubscription || linkedIds.has(payment.id) || plausibleSubscriptionCharge(payment.amountCents, plan.amount_cents)))
          : [];
        for (const payment of laterCharges) {
          const bills = cancellationClaims.get(payment.id) ?? new Set<string>();
          bills.add(bill.id);
          cancellationClaims.set(payment.id, bills);
          cancellationCandidates.push({ bill, payment });
        }
        for (const payment of unusual) {
          if (payment.date >= cancellationDate) unusualClaims.set(payment.id, (unusualClaims.get(payment.id) ?? 0) + 1);
        }
        continue;
      }
      events.push(event);
      if (renewalPayments.length && event.status === 'expected') {
        const reviewAmount = reviewedOccurrenceAmount(plan, nominalDate);
        const candidates = renewalPayments.filter((payment) =>
          payment.amountCents === reviewAmount && !override?.ignored_payment_ids.includes(payment.id) &&
          Math.abs(dayNumber(payment.date) - dayNumber(date)) <= 7 &&
          (linkedPayees.has(payment.payee) || priorRenewals.some((prior) => prior.nominalDate < nominalDate &&
            prior.payment.date < payment.date && prior.payment.payee === payment.payee)));
        if (candidates.length) detectedRenewalCandidates.set(event, candidates);
      }
      const historicalPrice = manualSubscription && newestPriceBoundary && nominalDate < newestPriceBoundary;
      const eligible = manualSubscription ? matches.filter((payment) =>
        (!historicalPrice || payment.normalizedName === normalizedName) &&
        (linkedIds.has(payment.id) || plausibleSubscriptionCharge(payment.amountCents, expectedAmount)),
      ) : matches;
      const settling = manualSubscription ? eligible.filter(({ amountCents }) => amountCents === expectedAmount) : eligible;
      // An extra plausible charge may belong to this schedule even when a different debit settles it.
      for (const { id } of eligible) activeClaims.set(id, (activeClaims.get(id) ?? 0) + 1);
      for (const { id } of unusual) unusualClaims.set(id, (unusualClaims.get(id) ?? 0) + 1);
      const [extreme, alternative] = unusual;
      const linkedMatch = extreme && linkedIds.has(extreme.id) && eligible.length === 1 && settling[0]?.id === extreme.id;
      if (extreme && !alternative && (!eligible.length || linkedMatch) && !historicalPrice &&
          (!cancellationDate || (cancellationDate > today && extreme.date < cancellationDate))) unusualCandidates.set(event, extreme);
      possibleMatches.set(event, settling);
      for (const { id } of settling) {
        const claims = claimed.get(id) ?? [];
        claims.push(event);
        claimed.set(id, claims);
      }
      if (event.status === 'expected' && !settling.length && eligible.length) {
        priceCandidates.set(event, eligible);
        for (const match of eligible) priceClaims.set(match.id, (priceClaims.get(match.id) ?? 0) + 1);
      }
    }
  }

  const laterPayments = new Map<VisibleBill, Map<string, BillPayment>>();
  for (const { bill, payment } of cancellationCandidates) {
    if (recordedPaymentOwners.has(payment.id) || activeClaims.has(payment.id) || cancellationClaims.get(payment.id)?.size !== 1) continue;
    const entries = laterPayments.get(bill) ?? new Map<string, BillPayment>();
    entries.set(payment.id, payment);
    laterPayments.set(bill, entries);
  }
  for (const [bill, entries] of laterPayments) {
    const payments = [...entries.values()].sort((a, b) => b.date.localeCompare(a.date) || a.id.localeCompare(b.id));
    bill.possibleChargesAfterCancellation = { payments: payments.slice(0, CANCELLATION_REVIEW_LIMIT), count: payments.length };
  }

  const detectedRenewalClaims = new Map<string, number>();
  for (const [event, candidates] of detectedRenewalCandidates) {
    const tolerance = paymentTolerance(event.bill.cadence);
    // Another schedule's charge cannot be an alternative for this renewal.
    // Within a schedule, prefer the ordinary window over an adjacent week's
    // wider review window.
    const nearby = candidates.filter(({ id, date }) => {
      const outside = Math.abs(dayNumber(date) - dayNumber(event.date)) > tolerance;
      return !claimed.get(id)?.some((claim) => claim !== event && (claim.bill.id !== event.bill.id || outside));
    });
    detectedRenewalCandidates.set(event, nearby);
    for (const { id } of nearby) detectedRenewalClaims.set(id, (detectedRenewalClaims.get(id) ?? 0) + 1);
  }

  for (const event of events) {
    let matches = possibleMatches.get(event) ?? [];
    const renewals = detectedRenewalCandidates.get(event) ?? [];
    const [renewal, alternative] = renewals;
    if (renewal) {
      const excludedPrices = excludedDetectedPrices.get(event.bill) ?? new Set<string>();
      for (const { id, amountCents } of matches) {
        if (amountCents !== renewal.amountCents) excludedPrices.add(id);
      }
      const priceBoundary = event.bill.plan?.subscription_price_history?.at(-1)?.before;
      if (priceBoundary && event.nominalDate < priceBoundary) {
        for (const { id } of renewals) excludedPrices.add(id);
      }
      excludedDetectedPrices.set(event.bill, excludedPrices);
      const competingClaim = claimed.get(renewal.id)?.some((claim) => claim !== event) ||
        cancellationClaims.has(renewal.id) || detectedRenewalClaims.get(renewal.id) !== 1;
      if (!alternative && !competingClaim) {
        const { id, date, amountCents } = renewal;
        event.reviewableDetectedPayment = { id, date, amountCents };
      }
      if (!event.reviewableDetectedPayment || !matches.some(({ id }) => id === renewal.id)) {
        if (renewals.some(({ id }) => id !== renewal.id)) event.hasAmbiguousDetectedPayments = true;
        event.hasPossibleMatch = true;
        event.possiblePayments = renewals.map(({ id, date, amountCents }) => ({ id, date, amountCents }));
        continue;
      }
      matches = [renewal];
    }
    const payment = matches[0];
    if (!payment) continue;
    if (matches.length !== 1 || claimed.get(payment.id)?.length !== 1) {
      event.hasPossibleMatch = true;
      event.possiblePayments = matches.map(({ id, date, amountCents }) => ({ id, date, amountCents }));
      continue;
    }
    event.paymentId = payment.id;
    event.amountCents = payment.amountCents;
    if (event.status === 'expected') {
      event.status = 'posted';
      event.date = payment.date;
    }
    if (event.bill.plan?.classification === 'subscription') {
      const { id, date, amountCents, payee } = payment;
      (event.bill.postedSubscriptionCharges ??= []).push({ id, date, amountCents, payee, nominalDate: event.nominalDate });
    }
    const payments = event.bill.payments;
    if (!payments.some(({ id }) => id === payment.id)) {
      payments.push({ id: payment.id, date: payment.date, amountCents: payment.amountCents });
    }
  }

  for (const [event, candidates] of priceCandidates) {
    if (detectedRenewalCandidates.get(event)?.length) continue;
    const changes = candidates.filter(({ id }) => !claimed.has(id));
    if (!changes.length) continue;
    event.hasPossibleMatch = true;
    event.possiblePayments = changes.map(({ id, date, amountCents }) => ({ id, date, amountCents }));
    const [change, alternative] = changes;
    const latestMatch = event.bill.payments.reduce((latest, { date }) => date > latest ? date : latest, '');
    const historicalPrice = event.bill.plan?.subscription_price_history?.at(-1)?.before;
    // The reviewed price-change write still expects the raw ledger currency.
    if (change && change.currency === event.bill.currency && !alternative && (!historicalPrice || event.nominalDate >= historicalPrice) &&
        priceClaims.get(change.id) === 1 && !cancellationClaims.has(change.id) && change.date > latestMatch &&
        change.date > (event.bill.possiblePriceChange?.date ?? '')) {
      const { id, date, amountCents } = change;
      event.bill.possiblePriceChange = { id, date, amountCents, nominalDate: event.nominalDate, dueDate: event.date };
    }
  }

  for (const [event, { id, date, amountCents }] of unusualCandidates) {
    const postedForBill = event.status === 'posted' && event.paymentId === id;
    const recordedOwners = recordedPaymentOwners.get(id);
    if (recordedOwners && !(postedForBill && recordedOwners.size === 1 && recordedOwners.has(event.bill.id))) continue;
    if ((activeClaims.get(id) ?? 0) > Number(postedForBill) || cancellationClaims.has(id) || unusualClaims.get(id) !== 1 ||
        event.bill.payments.some((payment) => payment.date >= date && !(postedForBill && payment.id === id))) continue;
    if (event.status === 'expected') event.hasPossibleUnusualCharge = true;
    if (date <= (event.bill.possibleUnusualCharge?.date ?? '')) continue;
    const scheduledAmountCents = occurrenceMatchAmount(event.bill.plan!, event.nominalDate);
    event.bill.possibleUnusualCharge = { id, date, amountCents, scheduledAmountCents };
  }

  for (const bill of visibleTracked) {
    bill.payments.sort((a, b) => b.date.localeCompare(a.date));
    const plan = bill.plan!;
    if (plan.classification === 'subscription' && plan.source_payment_id && plan.cadence !== 'once') {
      const linked = new Set(bill.payments.map(({ id }) => id));
      const saved = historyByPlan.get(bill.id)!.filter(({ id }) =>
        linked.has(id) && !claimed.has(id) && !priceClaims.has(id) && !cancellationClaims.has(id));
      const tolerance = paymentTolerance(plan.cadence);
      // Plans tracked from estimates start at their first future renewal. Their two preceding
      // cycles still have posted evidence when those saved charges match the new schedule.
      for (const offset of [-1, -2]) {
        const nominalDate = cycleDate(plan.anchor_date, plan.cadence, offset, plan.month_anchor_day ?? undefined);
        const [match, alternative] = saved.filter(({ date }) =>
          date < plan.anchor_date && Math.abs(dayNumber(date) - dayNumber(nominalDate)) <= tolerance);
        if (!match || alternative) continue;
        const { id, date, amountCents, payee } = match;
        (bill.postedSubscriptionCharges ??= []).push({ id, date, amountCents, payee, nominalDate });
      }
    }
    bill.postedSubscriptionCharges?.sort((a, b) => b.nominalDate.localeCompare(a.nominalDate));
    const latest = bill.payments[0];
    const priceBoundary = plan.subscription_price_history?.at(-1)?.before;
    const latestCharge = bill.postedSubscriptionCharges?.find(({ id }) => id === latest?.id);
    const excludedDetectedPrice = latest && !latestCharge && excludedDetectedPrices.get(bill)?.has(latest.id);
    // Saved seed payments and confirmed receipts describe earlier prices.
    // A payment on the date of an edit has no ordering within that day.
    const historicalDetectedPrice = latest && isDetectedSubscription(plan) &&
      (plan.evidence_ids.includes(latest.id) || reviewedPlanByPayment.has(latest.id) ||
        (priceBoundary && (latest.date <= priceBoundary || (latestCharge && latestCharge.nominalDate < priceBoundary))));
    const changeThreshold = bill.plan?.classification === 'subscription'
      ? 1 : Math.max(50, Math.round(bill.estimatedAmountCents * 0.08));
    if (latest && !isManualSubscription(plan) && !historicalDetectedPrice && !excludedDetectedPrice &&
        Math.abs(latest.amountCents - bill.estimatedAmountCents) >= changeThreshold) {
      bill.amountChange = { previousCents: bill.estimatedAmountCents, latestCents: latest.amountCents };
    }
  }

  const estimateEvents = recurringOccurrences(unmatchedEstimates, range, true)
    .filter(({ bill, paymentId }) => paymentId || bill.nextDate >= today)
    .map<BillEvent>((occurrence) => ({ ...occurrence, nominalDate: occurrence.date, status: occurrence.paymentId ? 'posted' : 'expected' }));
  const reviewStart = addBillDays(today, -OVERDUE_ESTIMATE_DAYS);
  const lateCandidates = unmatchedEstimates.filter(({ nextDate }) => nextDate < today && nextDate >= reviewStart);
  const postedIds = new Set(estimateEvents.flatMap(({ paymentId }) => paymentId ? [paymentId] : []));
  const lateClaims = new Map<string, number>();
  const lateMatches = lateCandidates.map((bill) => {
    const { cadence, nextDate, monthAnchorDay } = bill;
    const tolerance = paymentTolerance(cadence);
    const earliest = addBillDays(nextDate, -tolerance);
    // A debit may belong to a later cycle once its ordinary payment window starts.
    const nextWindowStart = cadence === 'once' ? undefined
      : addBillDays(cycleDate(nextDate, cadence, 1, monthAnchorDay), -tolerance);
    const latestPayment = bill.payments[0]?.date;
    const payee = bill.payeeKey ?? normalizePayee(bill.name);
    const matches = ledger.filter((payment) => !payment.splitParent && !payment.providerTransfer &&
      payment.accountId === bill.accountId && isInBillCurrency(payment, bill.currency) &&
      payment.date >= earliest && payment.date <= today && (!latestPayment || payment.date > latestPayment) &&
      (!nextWindowStart || payment.date < nextWindowStart) &&
      payment.payee === payee && closeAmount(payment.amountCents, bill.estimatedAmountCents) &&
      !postedIds.has(payment.id) && !claimed.has(payment.id));
    for (const { id } of matches) lateClaims.set(id, (lateClaims.get(id) ?? 0) + 1);
    return [bill, matches] as const;
  });
  const reviewEvents = lateMatches.filter(([, [match, alternative]]) => {
    return !match || alternative || lateClaims.get(match.id) !== 1;
  }).map<BillEvent>(([bill]) => ({
    bill, date: bill.nextDate, nominalDate: bill.nextDate, amountCents: bill.estimatedAmountCents, status: 'expected',
  }));
  const { replacements: replacedEstimates, ambiguous: ambiguousEstimates, matchedSuggestions } =
    reconcileUnlinkedBillEstimates([...estimateEvents, ...reviewEvents], tracked, byPlan);
  const suggestions = unmatchedEstimates.filter((bill) => bill.nextDate >= today && !matchedSuggestions.has(bill));
  for (const event of estimateEvents) {
    if (replacedEstimates.has(event)) continue;
    if (ambiguousEstimates.has(event)) event.hasPossibleScheduleOverlap = true;
    events.push(event);
  }

  events.sort((a, b) => a.date.localeCompare(b.date) || a.bill.name.localeCompare(b.bill.name));
  for (const event of events) {
    if (event.bill.plan && event.status === 'expected' && event.date >= today) {
      event.bill.nextTrackedDue ??= event.date;
    }
  }
  const { upcoming, totals } = upcomingBillWindow(events, today);
  const pastDueStart = addBillDays(today, -TRACKED_PAST_DUE_DAYS);
  const overdue = new Map<string, BillEvent>();
  for (const event of events) {
    if (event.status === 'expected' && isPastDueSchedule(event, today, pastDueStart)) {
      overdue.set(event.bill.id, event);
    }
  }

  return {
    events,
    reviewedPaymentMatches: reconciledPaymentMatches,
    upcoming,
    overdue: [...overdue.values()],
    suggestions,
    overdueEstimates: reviewEvents.filter((event) => !replacedEstimates.has(event)).map(({ bill }) => bill)
      .sort((a, b) => b.nextDate.localeCompare(a.nextDate) || a.name.localeCompare(b.name)),
    replacedEstimates,
    tracked: visibleTracked,
    hidden: tracked.filter(({ plan }) => plan?.state !== 'tracked'),
    bills: [...tracked, ...suggestions],
    visible: [...visibleTracked, ...suggestions],
    totals,
  };
}
