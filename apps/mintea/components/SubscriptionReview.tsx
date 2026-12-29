import { useEffect, useId, useMemo, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import {
  ANNUAL_RENEWAL_REVIEW_DAYS, SUBSCRIPTION_REVIEW_DAYS, addBillDays, estimatedAnnualSubscriptionCost,
  formatCompactDate, formatExactMoney, formatFullDate, formatMoney,
  formatMonthLabel, formatShortDate, subscriptionCalendarMonths, canRecordBillCancellation, type AccountRow, type BillEvent, type SubscriptionRateReview,
  type SubscriptionReviewReason, type SubscriptionSpendingHistory, type VisibleBill, type subscriptionReviewAgenda,
} from '@mintea/core';

import { useTheme } from '../lib/theme';
import { useInlineFocus } from '../lib/useInlineFocus';
import { BILL_CADENCE_LABELS, BillScheduleRows, canOpenBillSavings, useCompactBillRows, type BillActions, type EstimatePaymentFocus } from './RecurringBills';
import { DialogFocusReturn } from './DialogFocusReturn';
import { SubscriptionTimeline } from './SubscriptionTimeline';
import { SubscriptionSavingsDialog } from './SubscriptionSavingsDialog';
import { subscriptionSavingsOptions, type subscriptionReviewQueue, type SubscriptionSavingsScope } from './subscriptionSavingsComparison';
import { Switch } from './Switch';
import { Button, Card, DecorativeIcon, Field, IconBadge, IconButton, Money, SegmentedControl } from './ui';

type Agenda = ReturnType<typeof subscriptionReviewAgenda>;
type SubscriptionFilter = 'review' | 'active' | 'ended';
type SubscriptionSort = 'due' | 'amount' | 'annual';
export type AmbiguousRenewalTarget = Pick<BillEvent, 'date' | 'nominalDate'> & { billId: string };
export type PostedPaymentTarget = { month: string; billId: string; paymentId: string };
export type PostedPaymentFocus = PostedPaymentTarget & {
  action: RefObject<View | null>; row: RefObject<View | null>; section: RefObject<View | null>;
};
type SubscriptionChargeSource = 'priceChange' | 'latestPayment' | 'unusualCharge' | 'laterCharges' | 'sharedPayment';
export type SubscriptionChargeTarget = {
  billId: string; accountId: string; paymentId: string; source: SubscriptionChargeSource;
  filter: SubscriptionFilter; search: string; sort: SubscriptionSort;
};
export type SubscriptionChargeFocus = SubscriptionChargeTarget & {
  action: RefObject<View | null>; row: RefObject<View | null>;
};
type AmbiguousRenewalReview = { events: readonly BillEvent[]; open: (event: BillEvent) => void };
type ReviewActions = {
  onEdit: (bill: VisibleBill) => void;
  onComparePrices: (bill: VisibleBill) => void;
  onSetReview: (bill: VisibleBill, enabled: boolean) => void;
  onMarkReviewed: (bill: VisibleBill) => void;
  onUseAmount: (bill: VisibleBill, amount: number) => void;
  onRecordCancellation: (bill: VisibleBill) => void;
  onUndoCancellation: (bill: VisibleBill) => void;
  onOpenPayment: (id: string) => void;
};

const reasonLabels: Record<SubscriptionReviewReason, string> = {
  'later-charge': 'Check charges after cancellation',
  'possible-overlap': 'Check overlapping schedules',
  'unusual-charge': 'Check an unusually high charge',
  'price-change': 'Review a changed amount',
  'check-rate': 'Check the first charge at your confirmed rate',
  'rate-mismatch': 'Posted charge differs from the confirmed rate',
  'possible-payment': 'Check a possible payment',
  flagged: 'Renewal flagged for review',
  'annual-renewal': 'Annual renewal ahead',
};
const subdued = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const RENEWAL_PAGE_SIZE = 3;

function normalizeSearch(value: string) {
  return value.normalize('NFKC').toLowerCase();
}

function scheduledChargeForSort({ bill, next }: Agenda['rows'][number]) {
  if ((bill.plan?.cancellation_effective_date && !next) || !Number.isSafeInteger(bill.estimatedAmountCents)) return -1;
  return bill.estimatedAmountCents;
}

function subscriptionChargeLinks({ bill, next, overlap, sharedPayment, priceChange, reviewedRatePayment }: Agenda['rows'][number], complete: boolean) {
  const showsScheduledCharges = complete && (!bill.plan?.cancellation_effective_date || next);
  const proposed = showsScheduledCharges ? priceChange?.payment : undefined;
  const latest = bill.payments[0];
  return {
    laterCharges: complete ? bill.possibleChargesAfterCancellation : undefined,
    unusualCharge: complete ? bill.possibleUnusualCharge : undefined,
    sharedPayment: complete && overlap ? sharedPayment : undefined,
    priceChange: proposed,
    latestPayment: showsScheduledCharges && latest && latest.id !== proposed?.id &&
      latest.id !== sharedPayment?.id && latest.id !== reviewedRatePayment?.id ? latest : undefined,
  };
}

export function hasSubscriptionCharge(row: Agenda['rows'][number], { source, paymentId }: SubscriptionChargeTarget) {
  const links = subscriptionChargeLinks(row, true);
  return source === 'laterCharges' ? links.laterCharges?.payments.some(({ id }) => id === paymentId)
    : links[source]?.id === paymentId;
}

export function SubscriptionSpendingReview({ history, busy, onOpenPayment, onReviewRate, paymentReview,
  ambiguousRenewalReview, initialAmbiguousRenewal, paymentFocus, spendingTrigger, renewalTrigger }: {
  history?: SubscriptionSpendingHistory | undefined; busy: boolean; onOpenPayment: (target: PostedPaymentTarget) => void;
  onReviewRate?: ((billId: string) => void) | undefined;
  paymentReview?: BillActions['paymentReview'];
  ambiguousRenewalReview?: AmbiguousRenewalReview | undefined;
  initialAmbiguousRenewal?: AmbiguousRenewalTarget | undefined;
  paymentFocus?: PostedPaymentFocus | undefined;
  spendingTrigger?: RefObject<View | null>;
  renewalTrigger?: RefObject<View | null>;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(Boolean(initialAmbiguousRenewal || paymentFocus));
  const [selectedMonth, setSelectedMonth] = useState(paymentFocus?.month);
  const [expanded, setExpanded] = useState(paymentFocus?.billId);
  const [showReview, setShowReview] = useState(false);
  const [showAmbiguous, setShowAmbiguous] = useState(Boolean(initialAmbiguousRenewal));
  const ambiguousId = useId();
  const ambiguityFocus = useInlineFocus();
  const ambiguous = ambiguousRenewalReview?.events ?? [];
  const returnIndex = initialAmbiguousRenewal ? ambiguous.findIndex(({ bill, date, nominalDate }) =>
    bill.id === initialAmbiguousRenewal.billId && date === initialAmbiguousRenewal.date &&
    nominalDate === initialAmbiguousRenewal.nominalDate) : -1;
  const [ambiguousLimit, setAmbiguousLimit] = useState(Math.max(RENEWAL_PAGE_SIZE, returnIndex + 1));
  const pending = useMemo(() => paymentReview
    ? [...paymentReview.dates.values()].flat()
      .flatMap((event) => event.reviewableDetectedPayment && !event.reviewedPaymentMatch
        ? [{ event, payment: event.reviewableDetectedPayment }] : [])
      .sort((a, b) => b.payment.date.localeCompare(a.payment.date) || a.event.bill.name.localeCompare(b.event.bill.name))
    : [], [paymentReview]);
  if (!history) return null;
  const { months } = history;
  const reviewLabel = `${pending.length} ${pending.length === 1 ? 'payment' : 'payments'} to review`;
  const ambiguousLabel = `${ambiguous.length} ${ambiguous.length === 1 ? 'renewal' : 'renewals'} with possible matches`;
  const reviewSummary = [pending.length ? reviewLabel : '', ambiguous.length ? ambiguousLabel : ''].filter(Boolean).join(' · ');
  const index = Math.max(0, months.findIndex(({ month }) => month === selectedMonth));
  const month = months[index];
  function showMonth(next: number) {
    setSelectedMonth(months[next]?.month);
    setExpanded(undefined);
  }

  return (
    <Card className="overflow-hidden">
      <Pressable ref={(node) => {
        if (spendingTrigger) spendingTrigger.current = node;
        if (paymentFocus) paymentFocus.section.current = node;
      }} accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
        onPress={() => { setOpen(!open); setExpanded(undefined); setShowReview(false); setShowAmbiguous(false); }}
        className={`min-h-14 flex-row items-center gap-3 px-4 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 sm:px-5 ${focus}`}>
        <IconBadge name="receipt-outline" size={38} />
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">Posted subscription spending</Text>
          <Text className={subdued}>{!open && reviewSummary ? reviewSummary : 'Review verified payments by month.'}</Text>
        </View>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textMuted} />
      </Pressable>
      {open ? <View className="gap-3 border-t border-ink-100 p-4 dark:border-ink-800 sm:px-5">
        <Text className={subdued}>Totals use posted payments linked to your saved subscriptions.</Text>
        {history.incomplete ? <Text className={subdued}>Some saved payment evidence is unavailable. The totals may be incomplete.</Text> : null}
        {history.ambiguous ? <Text className={subdued}>Payments with conflicting subscription links were left out.</Text> : null}
        {history.rateReviewsToCheck?.length ? <View className="items-start gap-2">
          <Text className={subdued}>Check the saved rate and posted charge before including these first charges.</Text>
          {onReviewRate ? history.rateReviewsToCheck.map(({ billId, name }) =>
            <Button key={billId} label={`Review confirmed rate for ${name}`} variant="secondary" disabled={busy}
              onPress={() => onReviewRate(billId)} />) : null}
        </View> : null}
        {pending.length && paymentReview ? <View className="gap-2 rounded-lg border border-ink-200 p-3 dark:border-ink-700">
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: showReview }} aria-expanded={showReview}
            accessibilityLabel={reviewLabel}
            onPress={() => setShowReview(!showReview)} className={`min-h-11 justify-center rounded-lg ${focus}`}>
            <Text className="font-semibold text-mint-800 dark:text-mint-300">{reviewLabel}</Text>
          </Pressable>
          {showReview ? <>
            <Text className={subdued}>Confirm a posted payment to include it in your spending.</Text>
            {pending.map(({ event, payment }) => {
              const posted = formatFullDate(payment.date);
              const due = formatFullDate(event.override?.moved_date ?? event.nominalDate);
              const amount = formatMoney(payment.amountCents, { currency: event.bill.currency });
              return <Button key={payment.id} variant="secondary" disabled={busy}
                label={`Review ${event.bill.name} · ${amount} ${event.bill.currency} · Posted ${posted} · Due ${due}`}
                onPress={() => paymentReview.open(event)} />;
            })}
          </> : null}
        </View> : null}
        {ambiguous.length > 0 && ambiguousRenewalReview ? <View className="gap-2 rounded-lg border border-ink-200 p-3 dark:border-ink-700">
          <Pressable accessibilityRole="button" accessibilityLabel={ambiguousLabel} accessibilityState={{ expanded: showAmbiguous }}
            aria-expanded={showAmbiguous} aria-controls={showAmbiguous ? ambiguousId : undefined}
            onPress={() => setShowAmbiguous(!showAmbiguous)} className={`min-h-11 justify-center rounded-lg ${focus}`}>
            <Text className="font-semibold text-mint-800 dark:text-mint-300">{ambiguousLabel}</Text>
          </Pressable>
          {showAmbiguous ? <View nativeID={ambiguousId} className="gap-1">
            <Text className={subdued}>More than one posted payment could match each renewal below. Verified totals exclude these possible matches.</Text>
            {ambiguous.slice(0, ambiguousLimit).map((event, index) => {
              const key = `${event.bill.id}/${event.nominalDate}`;
              const due = formatFullDate(event.date);
              const original = event.date !== event.nominalDate ? ` · Originally due ${formatFullDate(event.nominalDate)}` : '';
              const label = `${event.bill.name} · Due ${due}${original}`;
              return <Pressable key={key} ref={ambiguityFocus.target<View>(key, index === returnIndex ? renewalTrigger : undefined)}
                accessibilityRole="button" accessibilityLabel={`View possible matches for ${label}`} disabled={busy}
                accessibilityState={{ disabled: busy }} onPress={() => { if (!busy) ambiguousRenewalReview.open(event); }}
                className={`min-h-11 flex-row items-center gap-2 rounded-lg px-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
                <Text className="min-w-0 flex-1 text-sm font-medium text-mint-800 dark:text-mint-300 web:[overflow-wrap:anywhere]">{label}</Text>
                <DecorativeIcon name="chevron-forward" size={16} color={colors.textMuted} />
              </Pressable>;
            })}
            {ambiguousLimit < ambiguous.length ? <Button label="Show more renewals" variant="ghost" className="self-start"
              onPress={() => {
                const next = ambiguous[ambiguousLimit]!;
                ambiguityFocus.request(`${next.bill.id}/${next.nominalDate}`);
                setAmbiguousLimit(ambiguousLimit + RENEWAL_PAGE_SIZE);
              }} /> : null}
          </View> : null}
        </View> : null}
        {!month ? <Text className={subdued}>No verified posted subscription payments to show.</Text> : <>
          <Text accessibilityRole="header" aria-level={3} accessibilityLiveRegion="polite"
            className="text-base font-semibold text-ink-900 dark:text-ink-50">{formatMonthLabel(month.month)}</Text>
          {months.length > 1 ? <View className="flex-row flex-wrap gap-2">
            <Button label="Earlier month" variant="secondary" disabled={index + 1 >= months.length} onPress={() => showMonth(index + 1)} />
            <Button label="Later month" variant="secondary" disabled={index === 0} onPress={() => showMonth(index - 1)} />
          </View> : null}
          {month.currencies.map(({ currency, amountCents, subscriptions }) => <View key={currency} className="gap-2">
            <Text accessibilityRole="header" aria-level={4} className="font-semibold text-ink-900 dark:text-ink-50">
              {currency} · {formatExactMoney(amountCents, currency)}
            </Text>
            {subscriptions.map((subscription) => {
              const showPayments = expanded === subscription.id;
              const returnRow = paymentFocus?.month === month.month && paymentFocus.billId === subscription.id ? paymentFocus : undefined;
              const count = subscription.payments.length;
              return <View key={subscription.id} className="gap-1 rounded-lg border border-ink-200 p-3 dark:border-ink-700">
                <Text className="font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                  {subscription.name}{subscription.ended ? ' · Ended' : ''}
                </Text>
                <Text className={subdued}>{formatExactMoney(subscription.amountCents, currency)} · {count} posted {count === 1 ? 'payment' : 'payments'}</Text>
                <Pressable ref={returnRow?.row} accessibilityRole="button" accessibilityState={{ expanded: showPayments }} aria-expanded={showPayments}
                  accessibilityLabel={`${showPayments ? 'Hide' : 'Show'} posted payments for ${subscription.name}`}
                  onPress={() => setExpanded(showPayments ? undefined : subscription.id)}
                  className={`min-h-11 justify-center rounded-lg ${focus}`}>
                  <Text className="font-semibold text-mint-800 dark:text-mint-300">{showPayments ? 'Hide payments' : 'Show payments'}</Text>
                </Pressable>
                {showPayments ? subscription.payments.map(({ id, date, amountCents: cents, firstChargeAtConfirmedRate }) => {
                  const label = `${formatFullDate(date)} · ${formatExactMoney(cents, currency)}`;
                  const rateLabel = firstChargeAtConfirmedRate ? ' · First charge at confirmed rate' : '';
                  return <Pressable key={id} ref={returnRow?.paymentId === id ? returnRow.action : undefined}
                    accessibilityRole="button" disabled={busy} accessibilityState={{ disabled: busy }}
                    accessibilityLabel={`Open ${subscription.name} payment, ${label} ${currency}${rateLabel}`}
                    onPress={() => {
                      if (busy) return;
                      setSelectedMonth(month.month);
                      onOpenPayment({ month: month.month, billId: subscription.id, paymentId: id });
                    }}
                    className={`min-h-11 justify-center rounded-lg pl-2 ${focus}`}>
                    <Text className="text-sm font-medium text-mint-800 dark:text-mint-300">{label}{rateLabel}</Text>
                  </Pressable>;
                }) : null}
              </View>;
            })}
          </View>)}
        </>}
      </View> : null}
    </Card>
  );
}

export function SubscriptionReview({
  agenda, today, busy, estimates, completeHistory, initialExpanded, initialCharge, entry, canRestoreAnnual, onRestoreAnnual, onReviewAnnual,
  accounts, queue, onDismissDuplicate, onRestoreDuplicates, savingsScope, savingsReady = false, savingsFocused = false, headingRef, spendingHistory, paymentReview,
  ambiguousRenewalReview, initialAmbiguousRenewal, onRestorePrices, onKeepPrice, onShowRenewalDate, onExplore, cancellationGuide,
  rateReviews, canTrackRate, onReviewRate, onOpenPostedPayment, postedPaymentFocus, onOpenSubscriptionCharge, subscriptionChargeFocus, ...actions
}: { agenda: Agenda; today: string; busy: boolean; completeHistory: boolean; initialExpanded?: string;
  entry?: 'subscriptions' | 'cancel' | undefined;
  spendingHistory?: SubscriptionSpendingHistory | undefined;
  postedPaymentFocus?: PostedPaymentFocus | undefined;
  onOpenPostedPayment?: (target: PostedPaymentTarget) => void;
  subscriptionChargeFocus?: SubscriptionChargeFocus | undefined;
  onOpenSubscriptionCharge?: (target: SubscriptionChargeTarget) => boolean;
  paymentReview?: BillActions['paymentReview'];
  ambiguousRenewalReview?: AmbiguousRenewalReview | undefined;
  initialAmbiguousRenewal?: AmbiguousRenewalTarget | undefined;
  headingRef?: RefObject<Text | null>;
  cancellationGuide?: ReactNode;
  rateReviews?: ReadonlyMap<string, SubscriptionRateReview>;
  canTrackRate?: (bill: VisibleBill) => boolean;
  onReviewRate?: (billId: string) => void;
  estimates?: { bills: VisibleBill[]; actions: BillActions; onTrackSubscription: (bill: VisibleBill) => void;
    onCancelEstimate: NonNullable<BillActions['onCancelEstimate']>;
    expansion?: { id: string | null; set: (id: string | null) => void };
    paymentFocus?: EstimatePaymentFocus | undefined; listTrigger?: RefObject<View | null> };
  initialCharge?: { date: string; nominalDate: string };
  canRestoreAnnual: boolean; onRestoreAnnual: () => void; onReviewAnnual: (bill: VisibleBill, event: BillEvent) => void;
  accounts?: readonly Pick<AccountRow, 'id' | 'mask'>[];
  queue: ReturnType<typeof subscriptionReviewQueue>;
  onDismissDuplicate: (key: string) => void;
  onRestoreDuplicates: () => void;
  savingsScope?: SubscriptionSavingsScope | undefined; savingsReady?: boolean; savingsFocused?: boolean;
  onRestorePrices: () => void; onKeepPrice: (key: string) => void;
  onShowRenewalDate: (bill: VisibleBill, date: string, nominalDate?: string) => void; onExplore: () => void } & ReviewActions) {
  const { colors } = useTheme();
  const compact = useCompactBillRows();
  const rangeDate = compact ? formatCompactDate : formatFullDate;
  const [expanded, setExpanded] = useState<{ id: string; accountId?: string } | null>(() => subscriptionChargeFocus
    ? { id: subscriptionChargeFocus.billId, accountId: subscriptionChargeFocus.accountId }
    : initialExpanded ? { id: initialExpanded } : null);
  const [filter, setFilter] = useState<SubscriptionFilter | null>(() => subscriptionChargeFocus?.filter ?? (initialExpanded
    ? agenda.rows.find(({ bill }) => bill.id === initialExpanded)?.ended ? 'ended' : 'active'
    : entry === 'cancel' ? 'active' : null));
  const [search, setSearch] = useState(subscriptionChargeFocus?.search ?? '');
  const [sort, setSort] = useState<SubscriptionSort>(subscriptionChargeFocus?.sort ?? 'due');
  const searchInput = useRef<TextInput>(null);
  const [confirmAmount, setConfirmAmount] = useState<string | null>(null);
  const [confirmClear, setConfirmClear] = useState<string | null>(null);
  const [planning, setPlanning] = useState(false);
  const [showEstimates, setShowEstimates] = useState<boolean | null>(null);
  const savingsTrigger = useRef<View>(null);
  const scheduleTrigger = useRef<View>(null);
  const chargeTrigger = useRef<View>(null);
  const spendingTrigger = useRef<View>(null);
  const renewalTrigger = useRef<View>(null);
  const localHeading = useRef<Text>(null);
  const focusedTarget = useRef(false);
  const userId = savingsScope?.userId;
  const householdId = savingsScope?.householdId;
  const timeline = useMemo(() => completeHistory && savingsFocused && savingsReady && userId && householdId
    ? subscriptionCalendarMonths(agenda, today, { userId, householdId }) : [],
  [agenda, completeHistory, householdId, savingsFocused, savingsReady, today, userId]);
  const restoreCharge = initialCharge && initialExpanded && !focusedTarget.current
    ? agenda.upcoming.find((event) => event.bill.id === initialExpanded && event.date === initialCharge.date &&
      event.nominalDate === initialCharge.nominalDate) : undefined;
  useEffect(() => {
    if (postedPaymentFocus || subscriptionChargeFocus) {
      focusedTarget.current = true;
      return;
    }
    if (!savingsFocused || focusedTarget.current || (!initialAmbiguousRenewal && (!initialExpanded || !savingsReady))) return;
    const frame = requestAnimationFrame(() => {
      const target = initialAmbiguousRenewal ? renewalTrigger.current ?? spendingTrigger.current ?? localHeading.current
        : chargeTrigger.current ?? scheduleTrigger.current;
      focusedTarget.current = true;
      if (!target) return;
      if (Platform.OS === 'web') {
        if (document.activeElement === document.body) target.focus();
      } else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [initialAmbiguousRenewal, initialExpanded, postedPaymentFocus, subscriptionChargeFocus, savingsFocused, savingsReady]);
  const savingsOptions = useMemo(() => completeHistory && userId && householdId
    ? subscriptionSavingsOptions(agenda, { userId, householdId }, today) : [], [agenda, completeHistory, householdId, today, userId]);
  useEffect(() => { if (!savingsFocused || !userId || !householdId) setPlanning(false); }, [householdId, savingsFocused, userId]);
  const reviewFocus = useInlineFocus<'restore-prices' | 'restore-duplicates' | 'heading' | `schedule:${string}`>();
  function attachHeading(node: Text | null) {
    localHeading.current = node;
    if (headingRef) headingRef.current = node;
    reviewFocus.target('heading')(node);
  }
  const savingsDialog = planning && savingsFocused && userId && householdId ? (
    <>
      <DialogFocusReturn fallback={savingsTrigger} />
      <SubscriptionSavingsDialog options={savingsOptions} today={today} through={agenda.through}
        ready={savingsReady && completeHistory} close={() => {
          if (!savingsOptions.length || !savingsReady) reviewFocus.request('heading');
          setPlanning(false);
        }} />
    </>
  ) : null;
  const active = agenda.rows.filter(({ ended }) => !ended);
  const ended = agenda.rows.filter((row) => row.ended);
  const ending = active.filter(({ bill }) => bill.plan?.cancellation_effective_date).length;
  const savedFilter = active.length ? 'active' : 'ended';
  const { duplicates } = queue;
  const reviewCount = queue.count;
  const showReview = reviewCount || queue.hidden || canRestoreAnnual || agenda.rows.some(({ priceReviewed }) => priceReviewed);
  const selectedFilter = filter ?? (!entry && showReview ? 'review' : savedFilter);
  const visibleFilter = completeHistory || selectedFilter !== 'review' ? selectedFilter : savedFilter;
  const rows = visibleFilter === 'review' ? agenda.review : visibleFilter === 'ended' ? ended : active;
  const searchTerm = visibleFilter === 'review' ? '' : normalizeSearch(search).trim();
  const matches = searchTerm ? rows.filter(({ bill }) =>
    normalizeSearch(bill.name).includes(searchTerm) || normalizeSearch(bill.accountName ?? '').includes(searchTerm)) : rows;
  const showSearch = visibleFilter !== 'review';
  const showSort = visibleFilter === 'active' && active.length > 1;
  const sortByCost = showSort && sort !== 'due';
  const sortByAnnual = showSort && sort === 'annual';
  const annualCosts = sortByAnnual ? new Map(matches.map(({ bill }) => [bill.id, estimatedAnnualSubscriptionCost(bill)])) : null;
  const sortCost = (row: Agenda['rows'][number]) => annualCosts
    ? annualCosts.get(row.bill.id)?.amountCents ?? -1n : scheduledChargeForSort(row);
  const visible = sortByCost ? [...matches].sort((a, b) => {
    const currencyOrder = a.bill.currency.localeCompare(b.bill.currency);
    if (currencyOrder) return currencyOrder;
    const first = sortCost(a);
    const second = sortCost(b);
    return first === second ? 0 : first > second ? -1 : 1;
  }) : matches;
  const showCurrencyGroups = sortByCost && visible.some(({ bill }) => bill.currency !== visible[0]?.bill.currency);
  const choosingCancellation = entry === 'cancel' && visibleFilter === 'active' && rows.some(({ bill }) => canRecordBillCancellation(bill));
  const listHeading = entry && visibleFilter !== 'review' ? visibleFilter === 'active' ? 'Active subscriptions' : 'Ended subscriptions'
    : completeHistory ? 'Review subscriptions' : 'Saved subscriptions';
  const filters: { value: SubscriptionFilter; label: string }[] = [
    { value: 'review', label: `Review · ${reviewCount}` },
    { value: 'active', label: completeHistory ? `Active · ${active.length}` : 'Active' },
    { value: 'ended', label: completeHistory ? `Ended · ${ended.length}` : 'Ended' },
  ];
  function updateSearch(value: string) {
    setSearch(value);
    setExpanded(null);
    setConfirmAmount(null);
    setConfirmClear(null);
  }

  const firstVisit = !agenda.rows.length;
  const exploring = showEstimates ?? (firstVisit || Boolean(estimates?.expansion?.id));
  const count = completeHistory && savingsReady && savingsFocused ? estimates?.bills.length ?? 0 : 0;
  const unconfirmed = count ? estimates?.bills.filter(({ nextDate }) => nextDate < today).length ?? 0 : 0;
  const unconfirmedSummary = unconfirmed
    ? `${unconfirmed.toLocaleString()} ${unconfirmed === 1 ? 'renewal has' : 'renewals have'} no confirmed payment.` : '';
  const repeats = count && estimates ? (
    <Card className="overflow-hidden">
      <Pressable ref={estimates.listTrigger} accessibilityRole="button" accessibilityState={{ expanded: exploring }} aria-expanded={exploring}
        accessibilityLabel={`Review ${count.toLocaleString()} repeating ${count === 1 ? 'payment' : 'payments'}${unconfirmedSummary ? `. ${unconfirmedSummary}` : ''}`}
        onPress={() => {
          if (exploring) estimates.expansion?.set(null);
          setShowEstimates(!exploring);
        }}
        className={`min-h-14 flex-row items-center gap-3 px-4 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 sm:px-5 ${focus}`}>
        <IconBadge name="repeat-outline" size={38} />
        <View className="min-w-0 flex-1">
          <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
            {count.toLocaleString()} repeating {count === 1 ? 'payment' : 'payments'}
          </Text>
          <Text className={subdued}>{unconfirmedSummary || (exploring
            ? count === 1 ? 'Check whether this is a subscription.' : 'Choose which to track as subscriptions.'
            : 'Review estimates from posted charges.')}</Text>
        </View>
        <DecorativeIcon name={exploring ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textMuted} />
      </Pressable>
      {exploring ? (
        <View className="border-t border-ink-100 dark:border-ink-800">
          <BillScheduleRows bills={estimates.bills} today={today} {...estimates.actions}
            expansion={estimates.expansion} estimatePaymentFocus={estimates.paymentFocus}
            onTrackSubscription={estimates.onTrackSubscription} onCancelEstimate={estimates.onCancelEstimate} />
        </View>
      ) : null}
    </Card>
  ) : null;

  if (firstVisit) {
    const empty = (
      <Card className="items-start gap-3 p-4 sm:p-6">
        <IconBadge name="repeat-outline" size={42} />
        <Text ref={attachHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
          className="web:scroll-mt-3 text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">
          {completeHistory && savingsReady ? 'No subscriptions tracked' : 'Subscriptions'}
        </Text>
        {completeHistory && savingsReady ? <Text className={subdued}>{count
          ? entry === 'cancel' ? 'Open a repeating payment below to review cancellation steps.' : 'Review repeating payments to choose which to track.'
          : 'Add a subscription to review renewal dates and scheduled charges.'}</Text> : null}
        {cancellationGuide}
        <Button label="Manage existing bills" variant="secondary" onPress={onExplore} />
      </Card>
    );
    return (
      <>
        {entry || !repeats ? empty : <>{cancellationGuide}{repeats}</>}
        {entry ? repeats : null}
        {savingsDialog}
      </>
    );
  }

  const overview = (
    <>
      {completeHistory ? (
        <View className="flex-row flex-wrap items-start gap-x-10 gap-y-5 overflow-hidden rounded-[22px] bg-[#0A4937] p-4 sm:p-6">
          <View className="min-w-0 max-w-full grow basis-[274px] gap-1">
            <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-white">Next 12 months</Text>
            <Text className="text-sm leading-5 text-mint-100">{rangeDate(today)} – {rangeDate(addBillDays(agenda.through, -1))}</Text>
            <View className="mt-2 flex-row flex-wrap items-end gap-x-6 gap-y-3">
              {agenda.totals.length ? agenda.totals.map(({ currency, amountCents, hasOverlap }) => (
                <View key={currency} className="min-w-0 max-w-full flex-row flex-wrap items-baseline gap-x-2">
                  <Text className="max-w-full text-[32px] font-semibold leading-10 tracking-[-1px] tabular-nums text-white sm:text-[38px] sm:leading-[46px] web:[overflow-wrap:anywhere]">
                    {hasOverlap ? 'Review overlap' : Number.isSafeInteger(amountCents) ? formatMoney(amountCents, { currency }) : 'Out of range'}
                  </Text>
                  <Text className="text-sm font-semibold text-mint-100">{currency}</Text>
                </View>
              )) : <Text className="text-lg font-semibold text-white">No scheduled charges</Text>}
            </View>
            <Text className="text-sm leading-5 text-mint-100">
              {active.length.toLocaleString()} active{ending ? ` · ${ending} ending` : ''}
              {agenda.upcoming.length ? ` · ${agenda.upcoming.length.toLocaleString()} expected ${agenda.upcoming.length === 1 ? 'charge' : 'charges'}` : ''}
            </Text>
            {agenda.possiblePayments ? <Text className="text-sm leading-5 text-mint-100">
              {agenda.possiblePayments.toLocaleString()} with possible posted matches
            </Text> : null}
            {savingsOptions.length ? <Button ref={savingsTrigger} label="Compare potential savings" variant="secondary" className="mt-3 self-start"
              disabled={!savingsReady || !savingsFocused} onPress={() => setPlanning(true)} /> : null}
          </View>
          {timeline.length ? <SubscriptionTimeline key={today} series={timeline} initialCharge={restoreCharge}
            chargeTrigger={chargeTrigger} onOpen={onShowRenewalDate} /> : null}
        </View>
      ) : null}

      <SubscriptionSpendingReview history={spendingHistory} busy={busy} onReviewRate={onReviewRate}
        onOpenPayment={onOpenPostedPayment ?? (({ paymentId }) => actions.onOpenPayment(paymentId))} paymentFocus={postedPaymentFocus}
        paymentReview={paymentReview} ambiguousRenewalReview={ambiguousRenewalReview} initialAmbiguousRenewal={initialAmbiguousRenewal}
        spendingTrigger={spendingTrigger} renewalTrigger={renewalTrigger} />
      {repeats}
    </>
  );

  return (
    <View className="gap-4">
      {entry ? null : overview}
      <Card className="overflow-hidden">
        <View className="gap-2 px-4 pb-3 pt-4 sm:px-5">
          <Text ref={attachHeading} tabIndex={-1} accessibilityRole="header" aria-level={2}
            className="web:scroll-mt-3 text-lg font-semibold text-ink-900 dark:text-ink-50">
            {listHeading}
          </Text>
          <SegmentedControl options={completeHistory ? filters : filters.filter(({ value }) => value !== 'review')} value={visibleFilter} onChange={(next) => {
            setFilter(next);
            setExpanded(null);
            setConfirmAmount(null);
            setConfirmClear(null);
          }} />
          {visibleFilter === 'review' && visible.length ? (
            <Text className={subdued}>Check changed charges, flagged dates, and annual renewals in the next {ANNUAL_RENEWAL_REVIEW_DAYS} days.</Text>
          ) : null}
          {choosingCancellation ? (
            <Text className={subdued}>Open a subscription for cancellation options.</Text>
          ) : null}
          {cancellationGuide}
          {showSearch ? (
            <View className="flex-row flex-wrap items-end gap-3 pt-1">
              <Field ref={searchInput} label="Search subscriptions" placeholder="Name or account" role="searchbox"
                value={search} onChangeText={updateSearch} autoComplete="off" autoCapitalize="none" autoCorrect={false}
                maxLength={120} returnKeyType="search" compact className="min-w-0 max-w-full grow basis-[220px]"
                accessory={<>
                  {/* Keep the field's input mounted when the clear button appears. */}
                  {search ? <IconButton name="close" label="Clear subscription search" onPress={() => {
                    updateSearch('');
                    searchInput.current?.focus();
                  }} /> : null}
                </>} />
              {showSort ? (
                <View role="group" accessibilityLabel="Sort subscriptions" className="min-w-0 max-w-full grow basis-[220px] gap-1.5">
                  <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Sort by</Text>
                  <SegmentedControl<SubscriptionSort> value={sort} onChange={setSort} options={[
                    { value: 'due', label: completeHistory ? 'Next due' : 'Scheduled date' },
                    { value: 'amount', label: 'Highest charge' },
                    { value: 'annual', label: 'Annual cost' },
                  ]} />
                </View>
              ) : null}
            </View>
          ) : null}
          {sortByAnnual ? <Text className={subdued}>
            Estimates use the saved charge and assume a full year at the same price. One-time and ending subscriptions have no annual estimate.
          </Text> : null}
          {searchTerm ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={subdued}>
              {visible.length === 0 ? 'No matching subscriptions.' : `${visible.length.toLocaleString()} ${visible.length === 1 ? 'match' : 'matches'}`}
            </Text>
          ) : null}
        </View>
        {visibleFilter === 'review' && queue.hidden ? (
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 px-4 pb-2 sm:px-5">
            <Text accessibilityLiveRegion="polite" className={subdued}>Duplicate {queue.hidden === 1 ? 'check' : 'checks'} dismissed for this session. All charges still count.</Text>
            <Button ref={reviewFocus.target('restore-duplicates')} label="Restore duplicate checks" variant="ghost"
              onPress={() => { reviewFocus.request('heading'); onRestoreDuplicates(); }} />
          </View>
        ) : null}
        {visibleFilter === 'review' && duplicates.length ? (
          <View className="border-t border-ink-100 dark:border-ink-800">
            <View className="flex-row items-start gap-3 px-4 py-4 sm:px-5">
              <IconBadge name="copy-outline" size={38} />
              <View className="min-w-0 flex-1 gap-1">
                <Text accessibilityRole="header" aria-level={3}
                  className="text-base font-semibold text-ink-900 dark:text-ink-50">Possible duplicate subscriptions</Text>
                <Text className={subdued}>Separate accounts paid the same service. Check which subscriptions you still want.</Text>
              </View>
            </View>
            {duplicates.map(({ key, name, currency, schedules }) => (
              <View key={key} className="border-t border-ink-100 dark:border-ink-800">
                <Text accessibilityRole="header" aria-level={4}
                  className="px-4 pb-1 pt-3 text-sm font-semibold text-ink-900 dark:text-ink-50 sm:px-5 web:[overflow-wrap:anywhere]">
                  {name} · {currency}
                </Text>
                {schedules.map(({ bill, latest }) => {
                  const mask = accounts?.find(({ id }) => id === bill.accountId)?.mask?.trim().slice(-4);
                  const account = mask ? `${bill.accountName} · ••${mask}` : bill.accountName;
                  const cadence = BILL_CADENCE_LABELS[bill.cadence];
                  const amount = formatMoney(latest.amountCents, { currency });
                  const date = formatFullDate(latest.date);
                  const spokenAccount = mask ? `${bill.accountName} ending in ${mask}` : account;
                  return (
                    <Pressable key={bill.id} accessibilityRole="button"
                      accessibilityLabel={`Review ${bill.name} on ${spokenAccount}, ${cadence}, last paid ${amount} on ${date}`}
                      onPress={() => {
                        reviewFocus.request(`schedule:${bill.id}`);
                        setSearch('');
                        setFilter('active');
                        setExpanded({ id: bill.id });
                        setConfirmAmount(null);
                        setConfirmClear(null);
                      }}
                      className={`min-h-14 flex-row items-center gap-3 px-4 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 sm:px-5 ${focus}`}>
                      <View className="min-w-0 flex-1 gap-0.5">
                        <Text className="font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{account} · {cadence}</Text>
                        <Text className={subdued}>Last paid {amount} on {date}</Text>
                      </View>
                      <DecorativeIcon name="chevron-forward" size={15} color={colors.textMuted} />
                    </Pressable>
                  );
                })}
                <View className="items-start px-4 pb-3 pt-1 sm:px-5">
                  <Button label="Dismiss for this session" variant="secondary" disabled={busy} onPress={() => {
                    setFilter('review');
                    reviewFocus.request('restore-duplicates');
                    onDismissDuplicate(key);
                  }} />
                </View>
              </View>
            ))}
          </View>
        ) : null}
        {visibleFilter === 'review' && canRestoreAnnual ? (
          <Button label="Restore reviewed annual dates" variant="ghost" className="ml-4 self-start" onPress={onRestoreAnnual} />
        ) : null}
        {visibleFilter === 'review' && agenda.rows.some(({ priceReviewed }) => priceReviewed) ? (
          <Button ref={reviewFocus.target('restore-prices')} label="Restore reviewed amount changes" variant="ghost" className="ml-4 self-start"
            onPress={() => { reviewFocus.request('heading'); onRestorePrices(); }} />
        ) : null}
        {completeHistory && !rows.length && !searchTerm && !(visibleFilter === 'review' && duplicates.length) ? (
          <View className="items-start gap-2 px-4 pb-4 sm:px-5">
            <Text className={subdued}>
              {visibleFilter === 'review' ? 'No subscriptions need review.'
                : visibleFilter === 'ended' ? 'No subscriptions have ended.' : 'No active subscriptions.'}
            </Text>
            {visibleFilter === 'review' && active.length ? <Button label="View active subscriptions" variant="secondary" onPress={() => {
              setSearch('');
              setFilter('active');
            }} /> : null}
          </View>
        ) : null}
        {visible.map((row, index) => {
          const { bill, next, reasons, overlap, unambiguousUpcoming, priceChange, priceReviewed, reviewedRatePayment } = row;
          const savedRate = rateReviews?.get(bill.id);
          const plan = bill.plan!;
          const effectiveDate = plan.cancellation_effective_date;
          const accountId = plan.account_id;
          const accountVisible = completeHistory && accountId && accounts?.some(({ id }) => id === accountId);
          const scheduledDate = next?.date ?? bill.scheduledStartBeyondWindow;
          const outsideWindow = completeHistory && savingsReady && savingsFocused && scheduledDate && scheduledDate >= agenda.through
            ? scheduledDate : undefined;
          const due = reasons.includes('flagged');
          const open = expanded?.id === bill.id && (!expanded.accountId || Boolean(accountVisible && expanded.accountId === accountId));
          const returnRow = accountVisible && subscriptionChargeFocus?.billId === bill.id && subscriptionChargeFocus.accountId === accountId &&
            subscriptionChargeFocus.filter === visibleFilter && subscriptionChargeFocus.search === search && subscriptionChargeFocus.sort === sort
            ? subscriptionChargeFocus : undefined;
          const chargeAction = (source: SubscriptionChargeSource, paymentId: string) => ({
            ref: returnRow?.source === source && returnRow.paymentId === paymentId ? returnRow.action : undefined,
            disabled: busy,
            onPress: () => {
              if (busy) return;
              if (!onOpenSubscriptionCharge) { actions.onOpenPayment(paymentId); return; }
              if (!accountId || !onOpenSubscriptionCharge({ source, paymentId, accountId, billId: bill.id, filter: visibleFilter, search, sort })) return;
              setFilter(visibleFilter);
              setExpanded({ id: bill.id, accountId });
            },
          });
          const cancellation = open && canRecordBillCancellation(bill) ? (
            <Button label="Cancellation options" variant={choosingCancellation ? 'secondary' : 'ghost'}
              disabled={busy} onPress={() => actions.onRecordCancellation(bill)} />
          ) : null;
          const { laterCharges, unusualCharge, sharedPayment, latestPayment, priceChange: proposed } = subscriptionChargeLinks(row, completeHistory);
          const reviewingAmount = priceChange !== undefined && priceChange.key === confirmAmount;
          const clearKey = effectiveDate ? JSON.stringify([bill.id, plan.updated_at, effectiveDate]) : null;
          const clearingCancellation = clearKey !== null && clearKey === confirmClear;
          const perChargeChange = proposed ? proposed.amountCents - bill.estimatedAmountCents : 0;
          const projectedChange = perChargeChange * unambiguousUpcoming;
          const direction = perChargeChange > 0 ? 'more' : 'less';
          const priceLabel = perChargeChange > 0
            ? priceChange?.possible ? 'Check a possible price increase' : 'Review a higher charge'
            : reasonLabels['price-change'];
          const annualCost = annualCosts?.get(bill.id);
          const dateStyle = `max-w-full shrink text-xs leading-4 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere] ${compact ? '' : 'text-right'}`;
          const annualAmount = annualCost ? `${formatExactMoney(annualCost.amountCents, bill.currency)} ${bill.currency}` : null;
          const amountDetails = (
            <View className={compact ? 'mt-1.5 min-w-0 flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5' : 'min-w-0 max-w-[47%] items-end gap-0.5'}>
              {annualCost ? <>
                <View className={`flex-row flex-wrap items-baseline gap-x-1.5 ${compact ? 'w-full' : 'max-w-full justify-end'}`}>
                  <Text className={`max-w-full text-base font-semibold tabular-nums text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere] ${compact ? '' : 'text-right'}`}>
                    {annualAmount}
                  </Text>
                  <Text className={dateStyle}>estimated per year</Text>
                </View>
                <Text className={dateStyle}>
                  {`${annualCost.charges} ${annualCost.charges === 1 ? 'charge' : 'charges'} of ${formatExactMoney(bill.estimatedAmountCents, bill.currency)}`}
                </Text>
              </> : !effectiveDate || next ? <Money cents={bill.estimatedAmountCents} currency={bill.currency} size="sm" /> : null}
              {outsideWindow ? <Text className={`mt-0.5 ${dateStyle}`}>
                {next ? 'Due' : 'Schedule starts'} {rangeDate(outsideWindow)} · Outside the next 12 months
              </Text> : next ? <Text className={`mt-0.5 ${dateStyle}`}>{completeHistory ? 'Due' : 'Scheduled'} {formatShortDate(next.date)}</Text> : null}
              {effectiveDate ? <Text className={dateStyle}>
                {effectiveDate > today ? 'Ends' : 'Ended'} {formatShortDate(effectiveDate)}
              </Text> : null}
            </View>
          );
          return (
            <View key={bill.id} className="border-t border-ink-100 dark:border-ink-800">
              {showCurrencyGroups && visible[index - 1]?.bill.currency !== bill.currency ? (
                <Text accessibilityRole="header" aria-level={3}
                  className="bg-ink-50 px-4 py-2 text-sm font-semibold text-ink-600 dark:bg-ink-950 dark:text-ink-300 sm:px-5">
                  {bill.currency}
                </Text>
              ) : null}
              <Pressable ref={reviewFocus.target(`schedule:${bill.id}`, returnRow?.row ?? (initialExpanded === bill.id ? scheduleTrigger : undefined))}
                accessibilityRole="button" aria-expanded={open} accessibilityState={{ expanded: open }}
                onPress={() => {
                  if (Platform.OS !== 'web' && searchInput.current?.isFocused()) Keyboard.dismiss();
                  setExpanded(open ? null : { id: bill.id });
                  setConfirmAmount(null);
                  setConfirmClear(null);
                }}
                className={`min-h-[64px] flex-row flex-wrap items-center gap-x-3 gap-y-1 px-4 py-3 sm:px-5 ${focus} ${open
                  ? 'bg-mint-50 dark:bg-mint-950/60' : 'hover:bg-ink-50 dark:hover:bg-ink-800'}`}>
                <View className="min-w-0 flex-1">
                  <Text className="font-semibold text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">{bill.name}</Text>
                  <Text className="mt-0.5 text-xs text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                    {BILL_CADENCE_LABELS[bill.cadence]}{bill.accountName ? ` · ${bill.accountName}` : ''}
                  </Text>
                  {sortByAnnual && !annualCost ? <Text className={`mt-1 ${subdued}`}>No annual estimate</Text> : null}
                  {reasons.map((reason) => (
                    <Text key={reason} className="mt-1 text-xs font-semibold text-[#4E5DB0] dark:text-[#B3BEFF]">
                      {reason === 'price-change' ? priceLabel : reasonLabels[reason]}
                    </Text>
                  ))}
                  {reviewedRatePayment ? <Text className="mt-1 text-xs font-semibold text-mint-800 dark:text-mint-300">
                    First charge reviewed at {formatExactMoney(reviewedRatePayment.amountCents, bill.currency)}
                  </Text> : null}
                  {compact ? amountDetails : null}
                </View>
                {compact ? null : amountDetails}
                <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
              </Pressable>
              {open ? (
                <View className="gap-3 bg-ink-50 px-4 py-4 dark:bg-ink-950 sm:px-5">
                  {choosingCancellation ? cancellation : null}
                  {next ? <Text className={subdued}>
                    Next scheduled payment {formatFullDate(next.date)}
                    {next.nominalDate !== next.date ? ` · moved from ${formatShortDate(next.nominalDate)}` : ''}
                  </Text> : null}
                  {effectiveDate ? <Text className={subdued}>Cancellation recorded for {formatFullDate(effectiveDate)}.</Text> : null}
                  {reviewedRatePayment ? <Text className={subdued}>
                    {formatFullDate(reviewedRatePayment.date)} · First charge at confirmed rate. Your schedule stays at {formatExactMoney(bill.estimatedAmountCents, bill.currency)} until you edit it.
                  </Text> : null}
                  {savedRate && onReviewRate ? <Button label="Review confirmed rate" variant="secondary" className="self-start"
                    disabled={busy} onPress={() => onReviewRate(bill.id)} /> : null}
                  {laterCharges ? (
                    <View className="items-start gap-2 rounded-xl border border-ink-200 bg-white p-3 dark:border-ink-800 dark:bg-ink-900">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                        {laterCharges.count === 1 ? 'Possible charge after cancellation' : 'Possible charges after cancellation'}
                      </Text>
                      <Text className={subdued}>Check against your final bill or cancellation confirmation.</Text>
                      {laterCharges.payments.map((payment) => {
                        const sameDateAndAmount = laterCharges.payments.filter(({ date, amountCents }) =>
                          date === payment.date && amountCents === payment.amountCents);
                        const position = sameDateAndAmount.length > 1
                          ? ` (${sameDateAndAmount.indexOf(payment) + 1} of ${sameDateAndAmount.length})` : '';
                        return <Button key={payment.id} label={`Open ${formatMoney(payment.amountCents, { currency: bill.currency })} charge from ${formatFullDate(payment.date)}${position}`}
                          variant="secondary" {...chargeAction('laterCharges', payment.id)} />;
                      })}
                      {bill.accountName || laterCharges.count > laterCharges.payments.length ? (
                        <Text className={subdued}>{[
                          bill.accountName,
                          laterCharges.count > laterCharges.payments.length ? `Showing the latest ${laterCharges.payments.length} of ${laterCharges.count}` : '',
                        ].filter(Boolean).join(' · ')}</Text>
                      ) : null}
                    </View>
                  ) : null}
                  {unusualCharge ? (
                    <View className="items-start gap-2 rounded-xl border border-ink-200 bg-white p-3 dark:border-ink-800 dark:bg-ink-900">
                      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Unusually high charge</Text>
                      <Text className={subdued}>
                        A {formatMoney(unusualCharge.amountCents, { currency: bill.currency })} charge on {formatFullDate(unusualCharge.date)} may be for this subscription.
                        {' '}The scheduled amount is {formatMoney(unusualCharge.scheduledAmountCents, { currency: bill.currency })}. Check the charge with your provider.
                      </Text>
                      <Button label="Open unusually high charge" variant="secondary" {...chargeAction('unusualCharge', unusualCharge.id)} />
                    </View>
                  ) : null}
                  {overlap ? (
                    <View className="items-start gap-2">
                      <Text className={subdued}>{sharedPayment
                        ? 'Another active schedule uses the same posted payment as evidence.'
                        : 'Another active schedule has the same name, account, frequency, next date and amount.'} Review both schedules before changing either.</Text>
                      {sharedPayment ? <Button label="Open shared payment" variant="secondary" {...chargeAction('sharedPayment', sharedPayment.id)} /> : null}
                    </View>
                  ) : null}
                  {!effectiveDate || next ? (
                    <>
                      {latestPayment ? (
                        <Button label={`Latest matched charge · ${formatMoney(latestPayment.amountCents, { currency: bill.currency })} · ${formatShortDate(latestPayment.date)}`}
                          variant="ghost" className="self-start" {...chargeAction('latestPayment', latestPayment.id)} />
                      ) : null}
                      {proposed && priceChange ? (
                        <View className="items-start gap-2 rounded-xl border border-ink-200 bg-white p-3 dark:border-ink-800 dark:bg-ink-900">
                          <Text className={subdued}>
                            {priceChange.possible ? 'Possible charge' : 'Latest matched charge'} of {formatMoney(proposed.amountCents, { currency: bill.currency })}
                            {' on '}{formatFullDate(proposed.date)}. Scheduled payment {formatMoney(bill.estimatedAmountCents, { currency: bill.currency })}.
                          </Text>
                          {!overlap && !reasons.includes('check-rate') && !reasons.includes('rate-mismatch') &&
                            perChargeChange !== 0 && Number.isSafeInteger(perChargeChange) ? (
                            <Text className={subdued}>
                              {formatMoney(Math.abs(perChargeChange), { currency: bill.currency })} {direction} per charge.
                              {unambiguousUpcoming > 1 && Number.isSafeInteger(projectedChange)
                                ? ` If the amount repeats on ${unambiguousUpcoming} scheduled dates without possible payment matches, that’s ${formatMoney(Math.abs(projectedChange), { currency: bill.currency })} ${direction} over the next 12 months.`
                                : ''}
                            </Text>
                          ) : null}
                          <View className="flex-row flex-wrap gap-2">
                            <Button label="Open charge" variant="secondary" {...chargeAction('priceChange', proposed.id)} />
                            {!overlap && !priceReviewed ? <Button label={reviewingAmount ? 'Confirm new scheduled amount' : 'Review new amount'}
                              variant={reviewingAmount ? 'primary' : 'ghost'} disabled={busy} onPress={() => {
                                if (!reviewingAmount) { setConfirmAmount(priceChange.key); return; }
                                setConfirmAmount(null);
                                actions.onUseAmount(bill, proposed.amountCents);
                              }} /> : null}
                            {!overlap && !priceReviewed ? <Button label="Keep scheduled amount" variant="ghost" disabled={busy} onPress={() => {
                              reviewFocus.request('restore-prices');
                              setFilter('review');
                              setExpanded(null);
                              setConfirmAmount(null);
                              onKeepPrice(priceChange.key);
                            }} /> : null}
                          </View>
                          {priceReviewed ? <Text className={subdued}>Scheduled amount kept for this session.</Text>
                            : reviewingAmount ? <Text className={subdued}>The new amount applies to future due dates.</Text> : null}
                        </View>
                      ) : null}
                      <View className="flex-row items-center justify-between gap-3">
                        <Text className="min-w-0 flex-1 text-sm text-ink-800 dark:text-ink-200">
                          {`Flag the next unpaid charge when it’s due within ${SUBSCRIPTION_REVIEW_DAYS} days`}
                        </Text>
                        <Switch accessibilityLabel={`Flag upcoming renewals for ${bill.name}`} value={plan.review_renewal}
                          onValueChange={(enabled) => actions.onSetReview(bill, enabled)} disabled={busy} trackColor={{ true: colors.accent }} />
                      </View>
                      <View className="flex-row flex-wrap gap-2">
                        {due ? <Button label="Mark renewal reviewed" variant="secondary" disabled={busy} onPress={() => actions.onMarkReviewed(bill)} /> : null}
                        {!due && next && reasons.includes('annual-renewal') ? (
                          <Button label="Review complete for this session" variant="ghost" disabled={busy}
                            onPress={() => { onReviewAnnual(bill, next); setExpanded(null); }} />
                        ) : null}
                        {next ? <Button label={next.hasPossibleMatch ? 'Check due date and matches' : 'View due date on calendar'} variant="ghost"
                          disabled={busy} onPress={() => onShowRenewalDate(bill, next.date)} /> : null}
                        {canOpenBillSavings(bill) ? <Button label="Compare prices" variant="secondary" disabled={busy} onPress={() => actions.onComparePrices(bill)} /> : null}
                        {!savedRate && canTrackRate?.(bill) && onReviewRate ? <Button label="Track a confirmed rate" variant="ghost"
                          disabled={busy} onPress={() => onReviewRate(bill.id)} /> : null}
                        {!effectiveDate ? <Button label="Edit schedule" variant="ghost" disabled={busy} onPress={() => actions.onEdit(bill)} /> : null}
                        {choosingCancellation ? null : cancellation}
                      </View>
                    </>
                  ) : null}
                  {clearingCancellation ? (
                    <View className="items-start gap-2">
                      <Text className={subdued}>Mintea will resume projecting charges and due reminders for this schedule. Contact the billing service to restart the subscription.</Text>
                      <View className="flex-row flex-wrap gap-2">
                        <Button label="Keep record" variant="ghost" disabled={busy} onPress={() => setConfirmClear(null)} />
                        <Button label="Confirm clear record" variant="secondary" disabled={busy} onPress={() => {
                          setConfirmClear(null);
                          actions.onUndoCancellation(bill);
                        }} />
                      </View>
                    </View>
                  ) : effectiveDate ? (
                    <View className="flex-row flex-wrap gap-2">
                      {!plan.account_id || bill.accountName ? (
                        <Button label="Review recorded cancellation" variant="secondary" disabled={busy}
                          onPress={() => actions.onRecordCancellation(bill)} />
                      ) : null}
                      <Button label="Clear cancellation record" variant="ghost" disabled={busy} onPress={() => setConfirmClear(clearKey)} />
                    </View>
                  ) : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </Card>
      {entry ? overview : null}
      {savingsDialog}
    </View>
  );
}
