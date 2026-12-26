import { isValidIsoDate } from './dates';
import { addBillDays, addBillMonths, billScheduleDates, billScheduleOccurrences, type BillCadence, type BillPayment } from './recurring';
import type { BillOccurrenceRow, BillPlanRow } from '../types/database';

export const BILL_SAVINGS_CADENCES = ['weekly', 'biweekly', 'monthly', 'quarterly', 'annual'] as const satisfies readonly Exclude<BillCadence, 'once'>[];
export const MAX_BILL_SAVINGS_CENTS = 1_000_000_000_000;
export type BillSavingsCadence = (typeof BILL_SAVINGS_CADENCES)[number];
export type BillPrice = { cents: number; cadence: BillSavingsCadence; firstChargeOn?: string; monthAnchorDay?: number | null };
export type BillIntroduction = { cents: number } & ({ months: number } | { endsBefore: string });
export type BillTransition = 'kept' | 'waived';
type BillCostComparison = {
  start: string;
  current: BillPrice;
  currentDates?: readonly string[];
  offer: BillPrice;
  introduction?: BillIntroduction;
  transition?: BillTransition;
  feeCents: number;
};

export function isBillSavingsCadence(cadence: BillCadence): cadence is BillSavingsCadence {
  return BILL_SAVINGS_CADENCES.some((entry) => entry === cadence);
}

export function canCompareBill(plan: BillPlanRow | null): plan is BillPlanRow & { cadence: BillSavingsCadence } {
  return Boolean(plan && plan.state === 'tracked' && !plan.card_account_id && !plan.cancellation_effective_date &&
    isBillSavingsCadence(plan.cadence) && /^[A-Z]{3}$/.test(plan.currency) && isBillSavingsAmount(plan.amount_cents));
}

export function isBillSavingsAmount(cents: number): boolean {
  return Number.isSafeInteger(cents) && cents >= 0 && cents <= MAX_BILL_SAVINGS_CENTS;
}

/** A charge older than one billing cycle is poor evidence of the current rate. */
export function isRecentBillComparisonCharge(
  { date, amountCents }: Pick<BillPayment, 'date' | 'amountCents'>,
  cadence: BillSavingsCadence,
  today: string,
): boolean {
  if (!isBillSavingsCadence(cadence) ||
      !isComparisonDate(today) || !isComparisonDate(date) || date > today || !isBillSavingsAmount(amountCents)) return false;
  const earliest = cadence === 'weekly' ? addBillDays(today, -7)
    : cadence === 'biweekly' ? addBillDays(today, -14)
      : addBillMonths(today, cadence === 'monthly' ? -1 : cadence === 'quarterly' ? -3 : -12);
  return date >= earliest;
}

function isComparisonDate(value: string) {
  return isValidIsoDate(value) && value >= '1900-01-01';
}

function isComparisonPrice({ cents, cadence, monthAnchorDay }: BillPrice) {
  return isBillSavingsCadence(cadence) && isBillSavingsAmount(cents) &&
    (monthAnchorDay == null || Number.isInteger(monthAnchorDay) && monthAnchorDay >= 1 && monthAnchorDay <= 31);
}

export function billIntroductionEnd(start: string, introduction: BillIntroduction): string | null {
  if (!isComparisonDate(start) || !isBillSavingsAmount(introduction.cents)) return null;
  const remainingMonths = (9999 - Number(start.slice(0, 4))) * 12 + 12 - Number(start.slice(5, 7));
  if ('months' in introduction && (!Number.isSafeInteger(introduction.months) || introduction.months < 1 || introduction.months > remainingMonths)) return null;
  const end = 'months' in introduction ? addBillMonths(start, introduction.months) : introduction.endsBefore;
  return isComparisonDate(end) && end > start ? end : null;
}

/** Last included day in the comparison year. */
export function billComparisonEnd(start: string): string | null {
  return isComparisonDate(start) && start <= '9998-12-31' ? addBillDays(addBillMonths(start, 12), -1) : null;
}

export function trackedBillComparisonDates(
  plan: Pick<BillPlanRow, 'anchor_date' | 'cadence' | 'month_anchor_day'>,
  marks: readonly Pick<BillOccurrenceRow, 'nominal_date' | 'moved_date' | 'status'>[],
  payments: { posted: ReadonlySet<string>; uncertain: ReadonlySet<string> },
  start: string,
  firstChargeOn: string,
): string[] | null {
  const end = billComparisonEnd(start);
  if (!end || !isComparisonDate(plan.anchor_date) || !isBillSavingsCadence(plan.cadence)) return null;
  const due = billScheduleOccurrences(plan, marks, { start, end })
    .filter(({ nominalDate, override }) => (!override || override.status === 'expected') && !payments.posted.has(nominalDate));
  if (due.some(({ nominalDate }) => payments.uncertain.has(nominalDate))) return null;
  const dates = due.map(({ date }) => date).sort();
  return dates[0] === firstChargeOn ? dates : null;
}

/** Compare each charge over the same start-inclusive, anniversary-exclusive year. */
export function compareBillCosts({ start, current, currentDates: trackedDates, offer, introduction, transition, feeCents }: BillCostComparison) {
  const end = billComparisonEnd(start);
  if (!end ||
      !isComparisonPrice(current) || !isComparisonPrice(offer) || !isBillSavingsAmount(feeCents)) return null;
  const currentFirst = current.firstChargeOn ?? start;
  const offerFirst = offer.firstChargeOn ?? start;
  if (!isComparisonDate(currentFirst) || currentFirst < start || currentFirst > end ||
      !isComparisonDate(offerFirst) || offerFirst < start || offerFirst > end) return null;
  if (currentFirst < offerFirst && transition !== 'kept' && transition !== 'waived') return null;
  if (trackedDates && (trackedDates[0] !== currentFirst ||
      trackedDates.some((date) => !isComparisonDate(date) || date < currentFirst || date > end))) return null;
  const introductionEnd = introduction ? billIntroductionEnd(offerFirst, introduction) : null;
  if (introduction && !introductionEnd) return null;
  const range = { start, end };
  const currentDates = trackedDates ?? billScheduleDates({ anchor_date: currentFirst, cadence: current.cadence, month_anchor_day: current.monthAnchorDay }, range);
  const offerDates = billScheduleDates({ anchor_date: offerFirst, cadence: offer.cadence, month_anchor_day: offer.monthAnchorDay }, range);
  const days = new Map<string, number>();
  function apply(date: string, change: number) {
    days.set(date, (days.get(date) ?? 0) + change);
  }
  const transitionDates = transition === 'kept' ? currentDates.filter((date) => date < offerFirst) : [];
  const transitionCharges = transitionDates.length;
  const transitionCents = transitionCharges * current.cents;
  for (const date of currentDates) apply(date, current.cents);
  // The first offer date belongs to the offer schedule. Any overlap can be entered as a fee.
  for (const date of transitionDates) apply(date, -current.cents);
  let introductoryCharges = 0;
  let offerCents = feeCents + transitionCents;
  for (const date of offerDates) {
    const discounted = introduction && introductionEnd && date < introductionEnd;
    const cents = discounted ? introduction.cents : offer.cents;
    if (discounted) introductoryCharges += 1;
    offerCents += cents;
    apply(date, -cents);
  }
  apply(offerFirst, -feeCents);

  let difference = 0;
  let fellBehind = false;
  let breakEven: string | null = null;
  for (const date of [...days.keys()].sort()) {
    difference += days.get(date)!;
    if (difference < 0) {
      fellBehind = true;
      breakEven = null;
    } else if (fellBehind && !breakEven) {
      breakEven = date;
    }
  }
  return {
    start,
    end,
    currentCents: currentDates.length * current.cents,
    currentCharges: currentDates.length,
    offerCents,
    transitionCharges,
    transitionCents,
    introductoryCharges,
    regularCharges: offerDates.length - introductoryCharges,
    introductionEnd,
    savingsCents: difference,
    breakEven: !fellBehind ? { kind: 'never-behind' } as const
      : breakEven ? { kind: 'reached', date: breakEven } as const : { kind: 'outside-window' } as const,
  };
}

/** The highest regular charge that leaves the offer no more expensive at year end. */
export function billOfferPriceTarget(terms: Omit<BillCostComparison, 'offer'> & { offer: Omit<BillPrice, 'cents'> }) {
  const estimate = compareBillCosts({ ...terms, offer: { ...terms.offer, cents: 0 } });
  if (!estimate) return null;
  const { currentCents, offerCents: fixedCosts, transitionCents, savingsCents: room, regularCharges, start, end } = estimate;
  const totals = { currentCents, fixedCosts, transitionCents, regularCharges, start, end };
  if (room < 0) return { ...totals, kind: 'fixed-costs-too-high' as const, excessCents: -room };
  if (!regularCharges) return { ...totals, kind: 'no-regular-charges' as const };
  const maximumCents = Math.floor(room / regularCharges);
  return {
    ...totals, kind: 'price' as const, maximumCents,
    matchesExactly: maximumCents * regularCharges === room,
  };
}
