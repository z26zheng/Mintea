import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, useWindowDimensions, type TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  BILL_SAVINGS_CADENCES, addBillDays, billComparisonEnd, billIntroductionEnd, billOfferPriceTarget, billScheduleDates,
  compareBillCosts, formatBudgetAmount, formatFullDate,
  formatMoney, formatShortDate, isBillSavingsAmount, isCalendarBillCadence, isRecentBillComparisonCharge, isValidIsoDate, parseBudgetAmount,
  trackedBillComparisonDates,
  type AssistedBillQuote, type BillIntroduction, type BillOccurrenceRow, type BillPayment, type BillPlanRow, type BillSavingsCadence, type BillTransition,
} from '@mintea/core';

import { decimalFormAmount } from '../lib/formKeyboard';
import { useTheme } from '../lib/theme';
import { BudgetDialog } from './budget/BudgetDialog';
import { BILL_CANCELLATION_CHANNELS } from './BillCancellationDialog';
import { BillProviderDirectory } from './BillProviderDirectory';
import { BillPrivateRequest } from './BillPrivateRequest';
import { BillDateInput } from './BillDateInput';
import { BillSheetSummary } from './BillSheetSummary';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { Button, ErrorNotice, Field, Loading, Money } from './ui';

type Promotion = 'none' | 'months' | 'date';
type OfferBillingDay = 'first-charge' | 'month-end' | 'unknown';
type SavingsBill = {
  plan: BillPlanRow & { cadence: BillSavingsCadence };
  nextTrackedDue?: string | undefined;
  latestPayment?: BillPayment | undefined;
  reviewedRatePayment?: BillPayment | undefined;
  marks: readonly BillOccurrenceRow[];
  calendarReady: boolean;
  paymentDates: Parameters<typeof trackedBillComparisonDates>[2];
};

export type BillSavingsDraft = {
  current: string;
  currentCadence: BillSavingsCadence;
  currentFirstCharge?: string;
  offer: string;
  offerCadence: BillSavingsCadence;
  offerFirstCharge?: string;
  offerBillingDay?: { choice: OfferBillingDay; firstChargeOn: string } | undefined;
  fee: string;
  promo: Promotion;
  introductory: string;
  months: string;
  endsBefore: string;
  offerType?: 'fixed' | 'other';
  transition?: { choice: BillTransition; terms: string } | undefined;
};

const PROMOTIONS: { value: Promotion; label: string }[] = [
  { value: 'none', label: 'No promotion' },
  { value: 'months', label: 'Number of months' },
  { value: 'date', label: 'End date' },
];
const TRANSITIONS: { value: BillTransition | 'unknown'; label: string }[] = [
  { value: 'unknown', label: 'Not sure' },
  { value: 'kept', label: 'I’ll pay all scheduled charges' },
  { value: 'waived', label: 'All charges are waived' },
];
const OFFER_BILLING_DAYS: { value: OfferBillingDay; label: string }[] = [
  { value: 'first-charge', label: 'Same day as first charge' },
  { value: 'month-end', label: 'Last day of the month' },
  { value: 'unknown', label: 'Other day or not sure' },
];
const CADENCES = BILL_SAVINGS_CADENCES.map((value) => ({ value, label: BILL_CADENCE_LABELS[value] }));
const CHANNELS = BILL_CANCELLATION_CHANNELS.map(({ label }) => ({ label, value: label }));
const SUBTLE = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const HEADING = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const PANEL = 'gap-3 rounded-2xl border border-ink-200 bg-white p-3 dark:border-ink-800 dark:bg-ink-900 sm:p-4';
const MONEY_ERROR = 'Enter a nonnegative amount up to 10 billion with up to two decimals.';
const LAST_FIRST_CHARGE = '9998-12-31';
const CHARGE_DATE_ERROR = 'Enter today or a future billing date through 9998.';
const CHARGE_WINDOW_ERROR = 'Both first charges must fall within the same comparison year.';
const TRACKED_DATES_ERROR = 'Couldn’t verify the tracked charge dates. Review the schedule and any possible payments in Bills, then reopen the comparison.';
const UNSUPPORTED_OFFER = 'Ask for a quote in the bill’s currency with a fixed billing frequency, a single introductory price and end date if applicable, and all one-time fees.';
const OFFER_BILLING_DAY_REQUIRED = 'Confirm the day of later offer charges to see savings and a first-year price target.';
const TRANSITION_REQUIRED = 'Confirm what you’ll still pay on the current plan before the first offer charge to see savings and a first-year price target.';

function initialDraft({ plan }: SavingsBill, quote?: AssistedBillQuote): BillSavingsDraft {
  const draft: BillSavingsDraft = {
    current: formatBudgetAmount(plan.amount_cents), currentCadence: plan.cadence,
    offer: '', offerCadence: plan.cadence,
    fee: '', promo: 'none', introductory: '', months: '', endsBefore: '',
  };
  if (!quote) return draft;
  return { ...draft, offer: formatBudgetAmount(quote.monthly_cents), offerCadence: 'monthly', offerFirstCharge: '',
    fee: formatBudgetAmount(quote.setup_cents),
    ...(quote.intro_cents !== null && quote.intro_months > 0 ? { promo: 'months', introductory: formatBudgetAmount(quote.intro_cents),
      months: String(quote.intro_months) } : {}) };
}

function isChargeDate(date: string, today: string) {
  return isValidIsoDate(date) && date >= today && date <= LAST_FIRST_CHARGE;
}

function readAmount(text: string) {
  const cents = parseBudgetAmount(decimalFormAmount(text) ?? '');
  return cents !== null && isBillSavingsAmount(cents) ? cents : null;
}

function priceText(cents: number, currency: string, cadence: BillSavingsCadence) {
  return `${formatMoney(cents, { currency })} ${BILL_CADENCE_LABELS[cadence].toLowerCase()}`;
}

function OfferTarget({ target, currency, cadence }: {
  target: NonNullable<ReturnType<typeof billOfferPriceTarget>>;
  currency: string;
  cadence: BillSavingsCadence;
}) {
  const period = `${formatFullDate(target.start)} through ${formatFullDate(target.end)}`;
  const fixedCostItems = target.transitionCents > 0
    ? 'fees, introductory charges, and current-plan charges paid before the offer starts' : 'fees and introductory charges';
  return (
    <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1.5 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950">
      <Text accessibilityRole="header" aria-level={3} className={HEADING}>Price to ask for</Text>
      {target.kind === 'fixed-costs-too-high' ? (
        <Text className={SUBTLE}>
          The {fixedCostItems} already cost {formatMoney(target.excessCents, { currency })} more than your current plan over this year. Ask about reducing those costs.
        </Text>
      ) : target.kind === 'no-regular-charges' ? (
        <Text className={SUBTLE}>
          The first year costs {formatMoney(target.fixedCosts, { currency })} including {fixedCostItems}. Ask what the regular price will be and when you’ll first pay it.
        </Text>
      ) : (
        <>
          <Text className="text-2xl font-semibold tracking-tight tabular-nums text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">
            {priceText(target.maximumCents, currency, cadence)} or less
          </Text>
          <Text className={SUBTLE}>
            At this rate, the offer {target.matchesExactly ? 'matches' : 'stays below'} your current first-year cost of {formatMoney(target.currentCents, { currency })}.
            {' '}The estimate uses {target.regularCharges} regular {target.regularCharges === 1 ? 'charge' : 'charges'} and {formatMoney(target.fixedCosts, { currency })} in {fixedCostItems}.
            {target.matchesExactly && target.maximumCents > 0 ? ' Ask for less to save in the first year.' : ''}
            {' '}Upfront payments may still cost more.
          </Text>
        </>
      )}
      <Text className={SUBTLE}>{period} · {currency}</Text>
    </View>
  );
}

type ChoiceKeyEvent = { key: string; preventDefault(): void };

function Choices<T extends string>({ label, value, options, onChange, compact = false, selectedRef }: {
  selectedRef?: Ref<View>;
  label: string; value: T; options: readonly { value: T; label: string }[]; onChange: (next: T) => void; compact?: boolean;
}) {
  const id = useId();
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const selected = options.find((option) => option.value === value)?.label;
  function move(event: ChoiceKeyEvent, index: number) {
    let next: number;
    switch (event.key) {
      case 'ArrowUp':
      case 'ArrowLeft': next = (index + options.length - 1) % options.length; break;
      case 'ArrowDown':
      case 'ArrowRight': next = (index + 1) % options.length; break;
      case 'Home': next = 0; break;
      case 'End': next = options.length - 1; break;
      default: return;
    }
    event.preventDefault();
    onChange(options[next]!.value);
    document.getElementById(`${id}-${next}`)?.focus();
  }
  return (
    <View className="gap-1.5">
      {compact ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${label}, ${selected}`}
          accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded((open) => !open)}
          className="min-h-11 flex-row flex-wrap items-center justify-between gap-x-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
          <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">{label}</Text>
          <View className="max-w-full flex-row items-center gap-1">
            <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200">{selected}</Text>
            <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.accent} accessible={false} aria-hidden />
          </View>
        </Pressable>
      ) : <Text className="text-sm font-medium text-ink-700 dark:text-ink-200">{label}</Text>}
      {!compact || expanded ? (
        <View accessibilityRole="radiogroup" accessibilityLabel={label} className="flex-row flex-wrap gap-1.5">
          {options.map((option, index) => {
            const checked = option.value === value;
            return (
              <Pressable key={option.value} ref={checked ? selectedRef : undefined} accessibilityRole="radio" accessibilityState={{ checked }} aria-checked={checked}
                {...(Platform.OS === 'web' ? { nativeID: `${id}-${index}`, tabIndex: checked ? 0 : -1,
                  onKeyDown: (event: ChoiceKeyEvent) => move(event, index) } : {})}
                onPress={() => onChange(option.value)}
                className={`min-h-11 max-w-full justify-center rounded-xl border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${checked
                  ? 'border-mint-400 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                  : 'border-ink-200 dark:border-ink-700'}`}>
                <Text className="text-sm font-semibold text-ink-800 dark:text-ink-100">{option.label}</Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );
}

type Step = 'edit' | 'review' | 'guide';
type BillCheck = 'checking' | 'retry' | 'changed';

export function BillSavingsDialog({
  bill, draft, acceptedQuote, today, visible, issue, onRetry, onDraft, onClose, onConcierge, onTrackRate,
}: {
  bill?: SavingsBill | undefined;
  draft?: BillSavingsDraft | undefined;
  acceptedQuote?: AssistedBillQuote | undefined;
  today: string;
  visible: boolean;
  issue?: BillCheck | undefined;
  onRetry: () => void;
  onDraft: (next: BillSavingsDraft) => void;
  onClose: () => void;
  onConcierge?: () => void;
  onTrackRate?: () => void;
}) {
  const [step, setStep] = useState<Step>('edit');
  const [returnStep, setReturnStep] = useState<Exclude<Step, 'guide'>>('edit');
  const [attempted, setAttempted] = useState(false);
  const [assumptions, setAssumptions] = useState(false);
  const [cancellation, setCancellation] = useState(false);
  const [channel, setChannel] = useState<(typeof CHANNELS)[number]['value']>('Provider');
  const { width, fontScale } = useWindowDimensions();
  const stackActions = width / Math.max(1, fontScale) < 560;
  const actionRow = `gap-2 ${stackActions ? '' : 'flex-row flex-wrap'}`;
  const actionWidth = `${stackActions ? 'w-full' : 'min-w-0 flex-1'} web:motion-safe:transition-colors web:motion-safe:duration-150`;
  const focusId = useId();
  const focusHeading = useRef<Text>(null);
  const currentPriceField = useRef<TextInput>(null);
  const currentChargeField = useRef<TextInput>(null);
  const offerChargeField = useRef<TextInput>(null);
  const billingDayChoice = useRef<View>(null);
  const transitionChoice = useRef<View>(null);
  const introductoryField = useRef<TextInput>(null);
  const cutoffField = useRef<TextInput>(null);
  const offerField = useRef<TextInput>(null);
  const feeField = useRef<TextInput>(null);
  const available = bill && !issue;
  const editableDraft = available ? draft ?? initialDraft(bill, acceptedQuote) : null;
  const nextCharge = bill?.nextTrackedDue;
  const firstCharge = nextCharge && isChargeDate(nextCharge, today) ? nextCharge : '';
  // Store only entered dates. A posted payment can advance the tracked date
  // without changing the plan revision used to save comparison drafts.
  const form = editableDraft && {
    ...editableDraft,
    currentFirstCharge: editableDraft.currentFirstCharge ?? firstCharge,
    offerFirstCharge: editableDraft.offerFirstCharge ?? firstCharge,
  };
  const currency = bill?.plan.currency ?? '';
  const offerType = form?.offerType ?? 'fixed';
  const current = form ? readAmount(form.current) : null;
  const offer = form ? readAmount(form.offer) : null;
  const fee = form?.fee.trim() ? readAmount(form.fee) : 0;
  const introductory = form && form.promo !== 'none' ? readAmount(form.introductory) : null;
  const months = form && /^\d+$/.test(form.months.trim()) ? Number(form.months.trim()) : 0;
  const validCurrentCharge = !!form && isChargeDate(form.currentFirstCharge, today);
  const validOfferCharge = !!form && isChargeDate(form.offerFirstCharge, today);
  const calendarOffer = form && validOfferCharge && isCalendarBillCadence(form.offerCadence);
  const offerDayNumber = calendarOffer ? Number(form.offerFirstCharge.slice(8)) : undefined;
  // A first charge at the end of a short month can be the regular day or a clamped date.
  const shortMonthEnd = calendarOffer && offerDayNumber !== 31 && addBillDays(form.offerFirstCharge, 1).endsWith('-01');
  const billingDayReview = form?.offerBillingDay;
  // A new posted payment can advance the suggested first charge while a draft remains open.
  const offerBillingDay = !calendarOffer ? undefined : billingDayReview
    ? billingDayReview.firstChargeOn === form.offerFirstCharge ? billingDayReview.choice : 'unknown'
    : shortMonthEnd ? 'unknown' : 'first-charge';
  const offerMonthAnchorDay = offerBillingDay === 'month-end' ? 31 : undefined;
  const start = form && validCurrentCharge && validOfferCharge
    ? (form.currentFirstCharge < form.offerFirstCharge ? form.currentFirstCharge : form.offerFirstCharge)
    : null;
  const end = start ? billComparisonEnd(start) : null;
  const nextOfferCharge = end && form && offerBillingDay && offerBillingDay !== 'unknown' ? billScheduleDates({
    anchor_date: form.offerFirstCharge, cadence: form.offerCadence, month_anchor_day: offerMonthAnchorDay ?? null,
  }, { start: form.offerFirstCharge, end })[1] : undefined;
  const offerBillingRule = offerBillingDay === 'month-end' ? 'Later charges fall on the last day of each billing month.'
    : offerBillingDay === 'first-charge' ? `Later charges use day ${offerDayNumber} of each billing month, or its last day if shorter.` : undefined;
  const offerDaySummary = offerBillingRule && nextOfferCharge
    ? `${offerBillingRule} Next estimated charge ${formatFullDate(nextOfferCharge)}.` : offerBillingRule;
  const useTrackedDates = bill && form && validCurrentCharge && bill.nextTrackedDue === form.currentFirstCharge &&
    bill.plan.cadence === form.currentCadence;
  const currentDates = useTrackedDates && start && end && form.currentFirstCharge <= end && form.offerFirstCharge <= end
    ? bill.calendarReady ? trackedBillComparisonDates(bill.plan, bill.marks, bill.paymentDates, start, form.currentFirstCharge) : null
    : undefined;
  const currentChargeError = !validCurrentCharge ? CHARGE_DATE_ERROR
    : form && end && form.currentFirstCharge > end ? CHARGE_WINDOW_ERROR : undefined;
  const offerChargeError = !validOfferCharge ? CHARGE_DATE_ERROR
    : form && end && form.offerFirstCharge > end ? CHARGE_WINDOW_ERROR : undefined;
  const introduction: BillIntroduction | undefined = form?.promo === 'months' && introductory !== null
    ? { cents: introductory, months }
    : form?.promo === 'date' && introductory !== null ? { cents: introductory, endsBefore: form.endsBefore } : undefined;
  const promoEnd = introduction && validOfferCharge && form ? billIntroductionEnd(form.offerFirstCharge, introduction) : null;
  const terms = form && offerType === 'fixed' && start && end && !currentChargeError && !offerChargeError && current !== null && fee !== null &&
    currentDates !== null && offerBillingDay !== 'unknown' && (form.promo === 'none' || introduction && promoEnd)
    ? { start, current: { cents: current, cadence: form.currentCadence, firstChargeOn: form.currentFirstCharge },
      ...(currentDates ? { currentDates } : {}),
      offer: { cadence: form.offerCadence, firstChargeOn: form.offerFirstCharge,
        ...(offerMonthAnchorDay === undefined ? {} : { monthAnchorDay: offerMonthAnchorDay }) },
      feeCents: fee, ...(introduction ? { introduction } : {}) }
    : null;
  const transitionNeeded = !!terms && terms.current.firstChargeOn < terms.offer.firstChargeOn;
  const transitionKey = terms ? JSON.stringify([terms, offer, currency]) : null;
  const savedTransition = form?.transition;
  const transition = transitionNeeded && savedTransition?.terms === transitionKey ? savedTransition.choice : undefined;
  const canCheckTransition = !!form && currentDates !== null;
  useEffect(() => {
    // Keep a saved choice through temporary verification outages. Clear it as soon as
    // verified terms differ, even if the old dates later return.
    if (draft?.transition && canCheckTransition && draft.transition.terms !== transitionKey) {
      onDraft({ ...draft, transition: undefined });
      if (step === 'review') setStep('edit');
    }
  }, [draft, canCheckTransition, onDraft, step, transitionKey]);
  const confirmedTerms = terms && (!transitionNeeded || transition) ? { ...terms, ...(transition ? { transition } : {}) } : null;
  const target = step === 'guide' && confirmedTerms ? billOfferPriceTarget(confirmedTerms) : null;
  const compare = confirmedTerms && offer !== null
    ? compareBillCosts({ ...confirmedTerms, offer: { ...confirmedTerms.offer, cents: offer } }) : null;
  const reviewing = step === 'review' && compare !== null;
  const reviewedPrice = bill?.reviewedRatePayment;
  const recentReview = reviewedPrice && bill && bill.plan.cadence === form?.currentCadence &&
    isRecentBillComparisonCharge(reviewedPrice, bill.plan.cadence, today) ? reviewedPrice : undefined;
  const latestPrice = recentReview && bill?.latestPayment?.id === recentReview.id ? undefined : bill?.latestPayment;
  const useLatest = form && bill && latestPrice && bill.plan.cadence === form.currentCadence && latestPrice.amountCents !== current &&
    isRecentBillComparisonCharge(latestPrice, bill.plan.cadence, today);
  const quote = terms && form && offer !== null && fee !== null
    ? ` Could you confirm a first charge on ${formatFullDate(form.offerFirstCharge)}${introductory !== null && promoEnd
      ? `, ${priceText(introductory, currency, form.offerCadence)} for charges before ${formatFullDate(promoEnd)}, and ${priceText(offer, currency, form.offerCadence)} for charges on or after that date`
      : ` and ${priceText(offer, currency, form.offerCadence)}`}, plus ${fee ? `${formatMoney(fee, { currency })} in one-time fees` : 'no one-time fees'}?`
    : '';
  const ask = target?.kind === 'price' && form && target.maximumCents > 0
    ? ` Do you have a regular price ${target.matchesExactly ? 'below' : 'at or below'} ${priceText(target.maximumCents, currency, form.offerCadence)}?`
    : target?.kind === 'fixed-costs-too-high' ? (target.transitionCents > 0
      ? ' Could you waive or reduce the charges I’ll owe before the offer, the fees, or the introductory charges?'
      : ' Could you waive or reduce the fees or introductory charges?') : '';

  function update<K extends Exclude<keyof BillSavingsDraft, 'transition'>>(field: K, value: BillSavingsDraft[K]) {
    if (!editableDraft || editableDraft[field] === value) return;
    const resetBillingDay = field === 'offerFirstCharge' || field === 'offerCadence' || field === 'offerType';
    onDraft({ ...editableDraft, [field]: value, ...(resetBillingDay ? { offerBillingDay: undefined } : {}), transition: undefined });
  }

  function confirmTransition(choice: BillTransition | 'unknown') {
    if (editableDraft && transitionKey !== null) {
      onDraft({ ...editableDraft, transition: choice === 'unknown' ? undefined : { choice, terms: transitionKey } });
    }
  }

  function showGuide(from: Exclude<Step, 'guide'>) {
    Keyboard.dismiss();
    setCancellation(false);
    setReturnStep(from);
    setStep('guide');
  }

  function reset() {
    if (!available) return;
    setAttempted(false);
    setAssumptions(false);
    setCancellation(false);
    onDraft(initialDraft(bill, acceptedQuote));
  }

  function review() {
    if (!form || offerType !== 'fixed' || currentDates === null) return;
    setAttempted(true);
    if (compare) {
      Keyboard.dismiss();
      setStep('review');
      return;
    }
    if (current !== null && !currentChargeError && !offerChargeError && offerBillingDay === 'unknown') {
      focusChoice(billingDayChoice.current);
      return;
    }
    const firstInvalid = current === null ? currentPriceField
      : currentChargeError ? currentChargeField : offerChargeError ? offerChargeField
        : form.promo !== 'none' && introductory === null ? introductoryField
          : form.promo !== 'none' && !promoEnd ? cutoffField : offer === null ? offerField : fee === null ? feeField : null;
    if (firstInvalid) firstInvalid.current?.focus();
    else if (transitionNeeded && !transition) focusChoice(transitionChoice.current);
  }

  function focusChoice(choice: View | null) {
    if (!choice) return;
    Keyboard.dismiss();
    if (Platform.OS === 'web') choice.focus();
    else AccessibilityInfo.sendAccessibilityEvent(choice, 'focus');
  }

  const title = !available ? 'Compare prices' : step === 'guide' ? 'Prepare to negotiate' : reviewing ? 'First-year comparison' : 'Compare prices';
  const summary = available ? <BillSheetSummary name={bill.plan.name} amountCents={bill.plan.amount_cents} currency={currency}
    cadence={bill.plan.cadence} nextDue={bill.nextTrackedDue} /> : null;
  const helpAction = onConcierge ? <Button label="Bill help and requests" variant="ghost" className={actionWidth} onPress={() => {
    Keyboard.dismiss();
    onConcierge();
  }} /> : null;
  const rateAction = onTrackRate ? <Button label="Track a confirmed rate" variant="secondary" className={actionWidth} onPress={() => {
    Keyboard.dismiss();
    onTrackRate();
  }} /> : null;
  return (
    <BudgetDialog visible={visible} title={title} subtitle={reviewing ? bill?.plan.name : undefined} close={onClose} avoidAndroidKeyboard
      focusTarget={available && (step === 'guide' || reviewing) ? focusHeading : undefined}
      focusTargetId={available && (step === 'guide' || reviewing) ? focusId : undefined} focusKey={available ? step : issue}>
      {!available || !form ? (
        issue === 'checking' ? <Loading label="Checking the bill and linked account…" />
          : <ErrorNotice message={issue === 'retry' ? 'Couldn’t verify this bill. Try again to continue.' : 'This bill or its linked account changed. Close this comparison and open it from the current schedule.'}
            onRetry={issue === 'retry' ? onRetry : undefined} />
      ) : step === 'guide' ? (
        <>
          {summary}
          <View className="gap-2">
            <Text ref={focusHeading} nativeID={focusId} tabIndex={-1} accessibilityRole="header" aria-level={3} className={HEADING}>Ask about a lower price</Text>
            <Text className={SUBTLE}>Use the billing or retention channel in your provider’s official app or website. Ask for the full quote in writing.</Text>
          </View>
          {target ? <OfferTarget target={target} currency={currency} cadence={form.offerCadence} /> : (
            <Text className={SUBTLE}>{offerType === 'other' ? UNSUPPORTED_OFFER : currentDates === null ? TRACKED_DATES_ERROR
              : offerBillingDay === 'unknown' ? OFFER_BILLING_DAY_REQUIRED : transitionNeeded ? TRANSITION_REQUIRED
              : 'Complete the current price, first billing dates, and any fees or promotion to see a first-year price target.'}</Text>
          )}
          {offerType === 'fixed' && offerDaySummary ? <Text className={SUBTLE}>{offerDaySummary}</Text> : null}
          <View className={PANEL}>
            <Text accessibilityRole="header" aria-level={3} className={HEADING}>Negotiation script</Text>
            <Text selectable className={SUBTLE}>
              I’d like to keep the same service at a lower price. Could you confirm what I’ll pay on my current plan, including tax?
              {current !== null ? ` I’m comparing it at ${priceText(current, currency, form.currentCadence)} in ${currency}.` : ''}
              {ask || quote || offerType === 'other' ? '\n\n' : ''}
              {ask.trimStart()}{ask ? quote : quote.trimStart()}
              {offerType === 'other' ? 'Could you quote a fixed price and billing frequency in the currency I already pay?' : ''}
              {'\n\n'}{quote ? 'How long is the quote available?' : 'When would the price start?'}
              {offerType === 'fixed' && offerBillingDay ? (nextOfferCharge
                ? ` Would the next charge be on ${formatFullDate(nextOfferCharge)}?` : ' What day would later charges fall on?') : ''}
              {quote && promoEnd ? ' When would I first pay the regular rate?' : ' If it’s a promotion, when does it end and when would I first pay the regular rate?'}
              {transitionNeeded ? ' Which current-plan charges would I still owe before the first offer charge or on the same day?' : ''}
              {'\n\n'}Are there setup or cancellation fees, service changes or a minimum contract term? Could you send me the full terms in writing?
            </Text>
          </View>
          <BillProviderDirectory kind="negotiate" fullWidth />
          <BillPrivateRequest kind="negotiate" fullWidth />
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: cancellation }} aria-expanded={cancellation}
            onPress={() => setCancellation((open) => !open)}
            className="min-h-11 justify-center self-start rounded-xl px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
            <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{cancellation ? 'Hide cancellation questions' : 'What to ask before canceling'}</Text>
          </Pressable>
          {cancellation ? (
            <View className={PANEL}>
              <Choices label="Who bills you?" value={channel} options={CHANNELS} onChange={setChannel} />
              <Text className={SUBTLE}>{BILL_CANCELLATION_CHANNELS.find(({ label }) => label === channel)?.steps}</Text>
              <Text className={SUBTLE}>
                {bill.nextTrackedDue ? `Your next tracked charge is ${formatFullDate(bill.nextTrackedDue)}. Confirm that date and the notice deadline. ` : 'Verify the next charge and notice deadline. '}
                Ask when access ends, whether a fee or refund applies, and how to get the final bill and written confirmation.
              </Text>
              {bill.plan.classification === 'subscription' ? (
                <Text className={SUBTLE}>After the provider confirms the date, you can record it in Cancellation options for this subscription.</Text>
              ) : null}
            </View>
          ) : null}
          <View className={actionRow}>
            <Button label="Edit terms" className={actionWidth} variant="secondary" onPress={() => setStep('edit')} />
            {returnStep === 'review' && compare ? <Button label="Back to comparison" className={actionWidth} variant="ghost" onPress={() => setStep('review')} /> : null}
          </View>
          {helpAction || rateAction ? <View className={actionRow}>{rateAction}{helpAction}</View> : null}
        </>
      ) : reviewing && compare && current !== null && offer !== null && fee !== null ? (
        <>
          <View className={`gap-1.5 rounded-2xl p-4 ${compare.savingsCents > 0
            ? 'bg-mint-50 dark:bg-mint-950' : compare.savingsCents < 0
              ? 'bg-amber-50 dark:bg-amber-950' : 'bg-ink-50 dark:bg-ink-800'}`}>
            <Text ref={focusHeading} nativeID={focusId} tabIndex={-1} accessibilityRole="header" aria-level={3}
              className="text-2xl font-semibold tracking-tight tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
              {compare.savingsCents === 0 ? 'Same first-year cost'
                : `${formatMoney(Math.abs(compare.savingsCents), { currency })} ${compare.savingsCents > 0 ? 'less' : 'more'} with the offer`}
            </Text>
            <Text className={SUBTLE}>{formatFullDate(compare.start)} through {formatFullDate(compare.end)} · {currency}</Text>
            <Text className={SUBTLE}>This estimate uses the prices, billing dates, and fees you entered. Confirm the terms and any changes directly with your provider.</Text>
          </View>
          <View className="gap-3 sm:flex-row">
            <View className={`min-w-0 sm:flex-1 ${PANEL}`}>
              <Text accessibilityRole="header" aria-level={3} className={HEADING}>Current plan</Text>
              <Money currency={currency} cents={compare.currentCents} size="lg" />
              <Text className={SUBTLE}>Next charge {formatFullDate(form.currentFirstCharge)}</Text>
              <Text className={SUBTLE}>{compare.currentCharges} × {priceText(current, currency, form.currentCadence)}</Text>
            </View>
            <View className={`min-w-0 sm:flex-1 ${PANEL}`}>
              <Text accessibilityRole="header" aria-level={3} className={HEADING}>Offer</Text>
              <Money currency={currency} cents={compare.offerCents} size="lg" />
              <Text className={SUBTLE}>First charge {formatFullDate(form.offerFirstCharge)}</Text>
              {offerDaySummary ? <Text className={SUBTLE}>{offerDaySummary}</Text> : null}
              {transition === 'kept' ? (
                <Text className={SUBTLE}>Current-plan charges before the offer {formatMoney(compare.transitionCents, { currency })} · {compare.transitionCharges} × {priceText(current, currency, form.currentCadence)}</Text>
              ) : transition === 'waived' ? (
                <Text className={SUBTLE}>Current-plan charges before the offer waived · {formatMoney(0, { currency })}</Text>
              ) : null}
              {introductory !== null && promoEnd ? (
                <Text className={SUBTLE}>{compare.introductoryCharges} × {priceText(introductory, currency, form.offerCadence)} before {formatFullDate(promoEnd)}</Text>
              ) : null}
              {compare.regularCharges > 0 ? (
                <Text className={SUBTLE}>{compare.regularCharges} × {priceText(offer, currency, form.offerCadence)}{promoEnd ? ' after the promotion' : ''}</Text>
              ) : <Text className={SUBTLE}>{priceText(offer, currency, form.offerCadence)} after the promotion, outside this comparison</Text>}
              <Text className={SUBTLE}>One-time fees on the first offer charge {formatMoney(fee, { currency })}</Text>
            </View>
          </View>
          <Text className={SUBTLE}>Check whether switching adds overlapping charges, prorated amounts, refunds, or an early exit fee. Enter any extra costs you expect to pay to switch.</Text>
          <View className="gap-1">
            <Text accessibilityRole="header" aria-level={3} className={HEADING}>Break-even</Text>
            <Text className={SUBTLE}>{compare.breakEven.kind === 'reached'
              ? `The offer costs no more in total from ${formatFullDate(compare.breakEven.date)} through the end of the comparison.`
              : compare.breakEven.kind === 'never-behind' ? 'The offer costs no more at any point during this year.'
                : 'The offer is still more expensive at the end of this year.'}</Text>
          </View>
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: assumptions }} aria-expanded={assumptions}
            onPress={() => setAssumptions((open) => !open)}
            className="min-h-11 justify-center self-start rounded-xl px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
            <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{assumptions ? 'Hide assumptions' : 'Show assumptions'}</Text>
          </Pressable>
          {assumptions ? <Text className={SUBTLE}>
            The first year starts on the earlier first charge. Its anniversary is {formatFullDate(addBillDays(compare.end, 1))}, and charges on or after that date are outside the comparison. The saved current schedule includes moves and skips. Edited current terms use the entered date and frequency. Add any current-plan charge still owed on the first offer charge date to one-time fees. Include tax in your prices and review longer commitments with the provider.
          </Text> : null}
          <View className={actionRow}>
            <Button label="Edit prices" className={actionWidth} variant="secondary" onPress={() => setStep('edit')} />
            <Button label="Prepare to negotiate" className={actionWidth} variant="ghost" onPress={() => showGuide('review')} />
            {rateAction}
          </View>
        </>
      ) : (
        <>
          {summary}
          {acceptedQuote ? <View className={PANEL}>
            <Text accessibilityRole="header" aria-level={3} className={HEADING}>Compare your accepted quote</Text>
            <Text className={SUBTLE}>Enter the provider-confirmed first charge under the offer. If the offer already started, confirm the remaining promotional terms before comparing. Include any confirmed transition costs. Early exit fees apply only if you end the plan early.</Text>
          </View> : <View className="gap-2 rounded-2xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950 sm:p-4">
            <Text accessibilityRole="header" aria-level={3} className={HEADING}>Need a quote?</Text>
            <Text className={SUBTLE}>Use the negotiation script and official billing links to ask your provider for a written quote.</Text>
            <View className={actionRow}>
              <Button label="Prepare to negotiate" className={actionWidth} onPress={() => showGuide('edit')} />
              {helpAction}
            </View>
          </View>}
          <View className={PANEL}>
            <Text accessibilityRole="header" aria-level={3} className={HEADING}>Current terms</Text>
            <Text className={SUBTLE}>Compare the same service over one year starting from the earlier first charge. Include tax in each price.</Text>
            {!useTrackedDates ? <Text className={SUBTLE}>Confirm the current billing date and frequency with your biller. Entered terms project a regular schedule from that date.</Text> : null}
            <Field ref={currentPriceField} label="Current price per charge" value={form.current} onChangeText={(value) => update('current', value)}
              inputMode="decimal" keyboardType="decimal-pad" maxLength={18}
              returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => currentChargeField.current?.focus()}
              error={attempted && current === null ? MONEY_ERROR : undefined} />
            {recentReview ? <View className="items-start gap-1">
              <Text className={SUBTLE}>You reviewed a {formatMoney(recentReview.amountCents, { currency })} charge at your confirmed rate on {formatFullDate(recentReview.date)}. Changing this comparison leaves your schedule unchanged.</Text>
              {current !== recentReview.amountCents ? <Button label={`Use confirmed rate · ${formatMoney(recentReview.amountCents, { currency })}`}
                variant="ghost" onPress={() => {
                  update('current', formatBudgetAmount(recentReview.amountCents));
                  if (Platform.OS === 'web') currentPriceField.current?.focus();
                }} /> : null}
            </View> : null}
            {useLatest && latestPrice ? (
              <Button label={`Use recent matched charge · ${formatMoney(latestPrice.amountCents, { currency })} · ${formatShortDate(latestPrice.date)}`}
                variant="ghost" className="self-start" onPress={() => {
                  update('current', formatBudgetAmount(latestPrice.amountCents));
                  if (Platform.OS === 'web') currentPriceField.current?.focus();
                }} />
            ) : null}
            <Choices compact label="Current billing frequency" value={form.currentCadence} options={CADENCES} onChange={(value) => update('currentCadence', value)} />
            <BillDateInput ref={currentChargeField} label="Next charge on current plan" today={today} min={today} max={LAST_FIRST_CHARGE}
              value={form.currentFirstCharge} onChange={(value) => update('currentFirstCharge', value)}
              returnKeyType={offerType === 'fixed' ? 'next' : 'done'} submitBehavior="submit"
              onSubmitEditing={() => {
                if (offerType === 'fixed') offerChargeField.current?.focus();
                else Keyboard.dismiss();
              }}
              error={attempted ? currentChargeError : undefined} />
            {currentDates === null ? <ErrorNotice message={TRACKED_DATES_ERROR} /> : null}
          </View>
          <View className={PANEL}>
            <Text accessibilityRole="header" aria-level={3} className={HEADING}>Offer terms</Text>
            <Choices compact label="Offer type" value={offerType} options={[
              { value: 'fixed', label: `Fixed charges in ${currency}` },
              { value: 'other', label: 'Other or unsure' },
            ]} onChange={(value) => update('offerType', value)} />
            {offerType === 'other' ? <Text className={SUBTLE}>{UNSUPPORTED_OFFER}</Text> : (
              <>
                <BillDateInput ref={offerChargeField} label="First charge under offer" today={today} min={today} max={LAST_FIRST_CHARGE}
                  value={form.offerFirstCharge} onChange={(value) => update('offerFirstCharge', value)}
                  returnKeyType="next" submitBehavior="submit"
                  onSubmitEditing={() => (form.promo === 'none' ? offerField : introductoryField).current?.focus()}
                  error={attempted ? offerChargeError : undefined} />
                <Choices compact label="Offer billing frequency" value={form.offerCadence} options={CADENCES} onChange={(value) => update('offerCadence', value)} />
                {offerBillingDay ? (
                  <View className="gap-1.5">
                    <Choices label="Day of later offer charges" value={offerBillingDay} options={OFFER_BILLING_DAYS} selectedRef={billingDayChoice}
                      onChange={(choice) => {
                        if (billingDayReview?.choice !== choice || billingDayReview.firstChargeOn !== form.offerFirstCharge) {
                          update('offerBillingDay', { choice, firstChargeOn: form.offerFirstCharge });
                        }
                      }} />
                    {attempted && !offerDaySummary ? <ErrorNotice message={OFFER_BILLING_DAY_REQUIRED} /> : (
                      <Text accessibilityLiveRegion="polite" aria-live="polite" className={SUBTLE}>{offerDaySummary ?? OFFER_BILLING_DAY_REQUIRED}</Text>
                    )}
                  </View>
                ) : null}
                <Choices label="Promotion" value={form.promo} options={PROMOTIONS} onChange={(value) => update('promo', value)} />
                {form.promo !== 'none' ? (
                  <>
                    <Field ref={introductoryField} label="Introductory price per charge" value={form.introductory} onChangeText={(value) => update('introductory', value)}
                      inputMode="decimal" keyboardType="decimal-pad" maxLength={18}
                      returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => cutoffField.current?.focus()}
                      error={attempted && introductory === null ? MONEY_ERROR : undefined} />
                    {form.promo === 'months' ? (
                      <Field ref={cutoffField} label="Months at the introductory price" value={form.months} onChangeText={(value) => update('months', value)}
                        inputMode="numeric" keyboardType="number-pad" maxLength={5}
                        returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => offerField.current?.focus()}
                        error={attempted && (!months || validOfferCharge && introductory !== null && !promoEnd) ? 'Enter a whole number of months with an end date within the supported calendar.' : undefined} />
                    ) : (
                      <BillDateInput ref={cutoffField} label="First date outside the promotion" today={today} min={validOfferCharge ? addBillDays(form.offerFirstCharge, 1) : today}
                        value={form.endsBefore} onChange={(value) => update('endsBefore', value)}
                        returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => offerField.current?.focus()}
                        error={attempted && (!isValidIsoDate(form.endsBefore) || validOfferCharge && form.endsBefore <= form.offerFirstCharge)
                          ? 'Enter a date after the first offer charge.' : undefined} />
                    )}
                    <Text className={SUBTLE}>
                      {form.promo === 'months' ? 'Count months from the first offer charge. ' : ''}
                      {promoEnd ? `Charges before ${formatFullDate(promoEnd)} use the introductory price.` : 'Charges before the cutoff use the introductory price.'}
                      {' '}Charges on or after the cutoff use the regular price. Confirm the cutoff and billing dates with the provider.
                    </Text>
                  </>
                ) : null}
                <View className="gap-3 sm:flex-row">
                  <Field ref={offerField} label={form.promo === 'none' ? 'Offer price per charge' : 'Price per charge after promotion'}
                    value={form.offer} onChangeText={(value) => update('offer', value)} inputMode="decimal" keyboardType="decimal-pad"
                    returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => feeField.current?.focus()}
                    maxLength={18} className="min-w-0 sm:flex-1" error={attempted && offer === null ? MONEY_ERROR : undefined} />
                  <Field ref={feeField} label="One-time fees (optional)" value={form.fee} onChangeText={(value) => update('fee', value)}
                    inputMode="decimal" keyboardType="decimal-pad" maxLength={18} placeholder="0.00" className="min-w-0 sm:flex-1"
                    returnKeyType="done" submitBehavior="submit" onSubmitEditing={review}
                    description="Include setup fees and other costs of switching. They count on the first offer charge date."
                    error={attempted && fee === null ? MONEY_ERROR : undefined} />
                </View>
              </>
            )}
          </View>
          {transitionNeeded ? (
            <View className={PANEL}>
              <Choices label={`Current-plan charges before ${formatFullDate(form.offerFirstCharge)}`}
                value={transition ?? 'unknown'} options={TRANSITIONS} onChange={confirmTransition} selectedRef={transitionChoice} />
              <Text className={SUBTLE}>Choose what you’d pay if you switch. For mixed or unconfirmed charges, choose Not sure. Add any current-plan charge still owed on the first offer charge date to one-time fees.</Text>
              {!transition ? <Text className={SUBTLE} accessibilityLiveRegion="polite" aria-live="polite">{TRANSITION_REQUIRED}</Text> : null}
            </View>
          ) : null}
          <View className={actionRow}>
            {offerType === 'fixed' && currentDates !== null ? <Button label="Review comparison" className={actionWidth} onPress={review} /> : null}
            <Button label="Reset prices" className={actionWidth} variant="ghost" onPress={reset} />
          </View>
        </>
      )}
    </BudgetDialog>
  );
}
