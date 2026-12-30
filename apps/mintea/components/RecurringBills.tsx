import { Fragment, type ReactNode, type Ref, type RefObject, useId, useRef, useState } from 'react';
import { Pressable, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  BILL_IGNORED_PAYMENT_LIMIT,
  canCompareBill,
  canRecordBillCancellation,
  formatFullDate,
  formatMoney,
  formatShortDate,
  isCardStatementPlan,
  type BillCadence,
  type IsoDate,
  type RecurringTotal,
  type BillEvent,
  type BillWindowDays,
  type SubscriptionPriceChange,
  type VisibleBill,
} from '@mintea/core';

import { useTheme } from '../lib/theme';
import { inlineEscape } from '../lib/useInlineFocus';
import { LeafContours } from './overview/MonthlyCards';
import { billScheduleStatus, type BillHistoryStatus } from './billCalendarView';
import { Button, Money } from './ui';

export type BillCancellationFocus = { action: RefObject<View | null>; row: RefObject<View | null> };
export type EstimatePaymentFocus = { billId: string; paymentId: string; action: RefObject<View | null>; row: RefObject<View | null> };
type BillPaymentStatus = 'expected' | 'paid' | 'skipped';
type CalendarStatusChange = (event: BillEvent, status: BillPaymentStatus, opener: unknown) => void;

export type BillActions = {
  isSaving: boolean;
  paymentStatusPending?: boolean;
  initialPayment?: { billId: string; nominalDate: string } | undefined;
  paymentReview?: {
    dates: ReadonlyMap<string, BillEvent[]>;
    open: (event: BillEvent) => void;
  } | undefined;
  onTrackSubscription?: (bill: VisibleBill) => void;
  onCancelEstimate?: (bill: VisibleBill, focus: BillCancellationFocus) => void;
  onEdit: (bill: VisibleBill) => void;
  onComparePrices: (bill: VisibleBill) => void;
  onRecordCancellation: (bill: VisibleBill, focus?: BillCancellationFocus) => void;
  onHide: (bill: VisibleBill) => void;
  onRestore: (bill: VisibleBill) => void;
  onRemove: (bill: VisibleBill) => void;
  onShowSubscription: (bill: VisibleBill) => void;
  priceReviewFor: (bill: VisibleBill) => SubscriptionPriceChange | undefined;
  onUseAmount: (bill: VisibleBill, amountCents: number) => void;
  onMove: (event: BillEvent) => void;
  onMatch: (event: BillEvent, rejected: boolean) => void;
  onStatus: (event: BillEvent, status: BillPaymentStatus) => void;
  onOpenTransaction: (id: string) => void;
  onOpenEstimatePayment?: (bill: VisibleBill, paymentId: string) => void;
};

export function canOpenBillSavings(bill: VisibleBill) {
  return canCompareBill(bill.plan) && (!bill.plan.account_id || Boolean(bill.accountName));
}

export function useCompactBillRows() {
  const { width, fontScale } = useWindowDimensions();
  return width < 410 * Math.max(1, fontScale);
}

export const BILL_CADENCE_LABELS: Record<BillCadence, string> = {
  once: 'One time',
  weekly: 'Weekly',
  biweekly: 'Every two weeks',
  monthly: 'Monthly',
  quarterly: 'Quarterly',
  annual: 'Annual',
};

const INSET_FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset';
const BUTTON_FOCUS = `${INSET_FOCUS} focus-visible:ring-mint-500`;
const SUBTLE_TEXT = 'text-sm text-ink-600 dark:text-ink-400';

/** Preserve the complete amount at large text sizes and on small screens. */
export function BillTotals({ totals }: { totals: RecurringTotal[] }) {
  return (
    <View className="flex-row flex-wrap items-end gap-x-7 gap-y-3">
      {totals.map(({ currency, amountCents, possibleOverlapCents }) => {
        const amount = Number.isSafeInteger(amountCents) ? formatMoney(amountCents, { currency }) : 'Out of range';
        return (
          <View key={currency} className="min-w-0 max-w-full gap-0.5">
            {totals.length > 1 ? <Text className="text-xs font-semibold text-mint-100">{currency}</Text> : null}
            <Text accessibilityLabel={amount}
              className={`min-w-0 max-w-full font-semibold tracking-tight tabular-nums text-white web:[overflow-wrap:anywhere] ${amount.length > 12
                ? 'text-xl leading-7 sm:text-3xl' : 'text-[32px] leading-[38px] sm:text-[40px] sm:leading-[46px]'}`}>
              {amount}
            </Text>
            {possibleOverlapCents !== undefined ? (
              <Text className="max-w-full text-sm leading-5 text-amber-100 web:[overflow-wrap:anywhere]">
                {Number.isSafeInteger(possibleOverlapCents)
                  ? `Includes ${formatMoney(possibleOverlapCents, { currency })} in estimates that may duplicate tracked bills.`
                  : 'Some estimates may duplicate tracked bills.'}
              </Text>
            ) : null}
          </View>
        );
      })}
    </View>
  );
}

const BILL_HISTORY_MESSAGES = {
  checking: 'Checking payment history…',
  partial: 'Payment history is incomplete',
  unavailable: 'Payment history unavailable',
};

export function BillSummary({ totals, start, end, count, trackedCount, needsSetup, days, historyStatus, onDays, onRetry, headingRef, children }: {
  totals: RecurringTotal[];
  start: IsoDate;
  end: IsoDate;
  count: number;
  trackedCount: number;
  needsSetup: boolean;
  days: BillWindowDays;
  historyStatus: BillHistoryStatus;
  onDays: (days: BillWindowDays) => void;
  onRetry: () => void;
  headingRef?: Ref<Text>;
  children?: ReactNode;
}) {
  const showSetup = historyStatus === 'ready' && count === 0 && needsSetup;
  if (showSetup) return (
    <View className="items-start gap-4 overflow-hidden rounded-[24px] bg-mint-800 p-5 sm:p-6">
      <LeafContours />
      <View accessibilityLiveRegion="polite" aria-live="polite" className="w-full max-w-sm gap-1.5">
        <Text ref={headingRef} tabIndex={-1} accessibilityRole="header" aria-level={2}
          className="text-xl font-display web:font-bold tracking-tight text-white">No bills tracked yet</Text>
        <Text className="text-sm leading-5 text-mint-100">Add a bill to track due dates and payments.</Text>
      </View>
      {children}
    </View>
  );
  return (
    <View className="overflow-hidden rounded-[24px] bg-mint-800 p-4 sm:p-6">
      <LeafContours />
      <View className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-3">
        <View className="min-w-0 max-w-full grow gap-1.5" accessibilityLiveRegion="polite" aria-live="polite">
          <View className="flex-row flex-wrap items-center gap-x-2 gap-y-0.5">
            <Text ref={headingRef} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-base font-semibold text-white">
              {historyStatus === 'ready' ? 'Due soon' : 'Upcoming schedules'}
            </Text>
            <Text className="text-sm tabular-nums text-mint-100">{formatShortDate(start)} – {formatShortDate(end)}</Text>
          </View>
          {historyStatus !== 'ready' ? (
            <>
              <Text className="text-xl font-semibold tracking-tight text-white">{BILL_HISTORY_MESSAGES[historyStatus]}</Text>
              {trackedCount > 0 ? (
                <Text className="text-sm font-medium text-mint-100">
                  {trackedCount} {trackedCount === 1 ? 'scheduled reminder' : 'scheduled reminders'}
                </Text>
              ) : null}
              {historyStatus === 'unavailable' ? <Button label="Try again" variant="secondary" className="mt-1 self-start" onPress={onRetry} /> : null}
            </>
          ) : count === 0 ? (
            <>
              <Text className="text-xl font-semibold tracking-tight text-white">
                No upcoming payments found
              </Text>
              <Text className="text-sm text-mint-100">
                This checks your tracked bills and available estimates for these dates.
              </Text>
            </>
          ) : (
            <>
              <BillTotals totals={totals} />
              <View className="flex-row flex-wrap gap-x-3 gap-y-1">
                {trackedCount ? <Text className="text-sm font-medium text-mint-100">{trackedCount} tracked</Text> : null}
                {count > trackedCount ? <Text className="text-sm font-medium text-[#D9DEFF]">{count - trackedCount} estimated</Text> : null}
              </View>
            </>
          )}
        </View>
        <View className="max-w-full grow flex-row flex-wrap rounded-2xl bg-black/20 p-1 sm:grow-0">
          {([7, 14, 30] as const).map((length) => (
            <Pressable key={length} onPress={() => onDays(length)} accessibilityRole="button"
              accessibilityLabel={`Next ${length} days`} accessibilityState={{ selected: length === days }} aria-pressed={length === days}
              className={`min-h-11 min-w-11 max-w-full grow items-center justify-center rounded-xl px-2 sm:px-4 ${BUTTON_FOCUS} ${length === days
                ? 'bg-mint-200' : 'hover:bg-white/10'}`}>
              <Text className={`text-center text-sm font-semibold ${length === days ? 'text-mint-950' : 'text-white'}`}>{length} days</Text>
            </Pressable>
          ))}
        </View>
      </View>
    </View>
  );
}

function BillDetails({
  bill,
  event,
  compact,
  priceReview,
  isSaving,
  paymentStatusPending,
  paymentReview,
  initialPayment,
  onTrackSubscription,
  onCancelEstimate,
  onEdit,
  onComparePrices,
  onRecordCancellation,
  onHide,
  onRestore,
  onRemove,
  onShowSubscription,
  onUseAmount,
  onMove,
  onMatch,
  onStatus,
  onCalendarStatus,
  onOpenTransaction,
  onOpenEstimatePayment,
  onDismiss,
  rowTrigger,
  recentlyDue,
  estimatePaymentFocus,
}: { bill: VisibleBill; event?: BillEvent; compact: boolean; priceReview?: SubscriptionPriceChange; onDismiss?: (event: BillEvent) => void;
  onCalendarStatus?: CalendarStatusChange | undefined;
  rowTrigger: RefObject<View | null>; recentlyDue: boolean; estimatePaymentFocus?: EstimatePaymentFocus | undefined } & BillActions) {
  const { colors } = useTheme();
  const paymentActionsDisabled = isSaving || Boolean(paymentStatusPending);
  const change = bill.plan?.classification === 'subscription' ? null : bill.amountChange;
  const hidden = Boolean(bill.plan && bill.plan.state !== 'tracked');
  const canceled = Boolean(bill.plan?.cancellation_effective_date);
  const tracked = bill.plan?.state === 'tracked';
  const statement = isCardStatementPlan(bill.plan) ? bill.plan : null;
  const reviewed = event?.reviewedPaymentMatch;
  const ignoredFull = !reviewed && !statement && (event?.status === 'expected' || event?.status === 'posted') &&
    (event.override?.ignored_payment_ids?.length ?? 0) >= BILL_IGNORED_PAYMENT_LIMIT;
  const eventPayment = reviewed ? {
    id: reviewed.payment_id, date: reviewed.payment_date, amountCents: reviewed.amount_cents,
  } : event?.paymentId ? bill.payments.find(({ id }) => id === event.paymentId) : undefined;
  const dates = paymentReview?.dates.get(bill.id) ?? [];
  const returning = !event && initialPayment?.billId === bill.id;
  const [dateCount, setDateCount] = useState(returning
    ? Math.max(3, 1 + dates.findIndex((item) => item.nominalDate === initialPayment.nominalDate)) : 0);
  const datesId = useId();
  const canMatch = event && dates.some((entry) => entry.nominalDate === event.nominalDate);
  const possiblePayments = event?.status === 'expected' ? event.possiblePayments ?? [] : [];
  const pastPayments = bill.payments.filter(({ id }) => id !== eventPayment?.id && !possiblePayments.some((payment) => payment.id === id));
  const [optionsOpen, setOptionsOpen] = useState(false);
  const optionsId = useId();
  const optionsTrigger = useRef<View>(null);
  // These occurrences already have a direct payment action as well as Edit
  // schedule and Hide bill. Keep standalone schedule and statement actions inline.
  const compactOptions = compact && tracked && !canceled && !statement && !onDismiss &&
    Boolean(event && (event.status !== 'posted' || event.paymentId));
  const closeOptions = compactOptions && optionsOpen ? inlineEscape(() => {
    optionsTrigger.current?.focus();
    setOptionsOpen(false);
  }) : {};
  const cancellationTrigger = useRef<View>(null);
  const cancellation = canRecordBillCancellation(bill) ? (
    <BillActionButton ref={cancellationTrigger} label="Cancellation options" disabled={isSaving}
      onPress={() => onRecordCancellation(bill, { action: cancellationTrigger, row: rowTrigger })} />
  ) : null;
  const latestAmount = !hidden && !canceled && tracked && change && change.latestCents !== bill.estimatedAmountCents ? (
    <BillActionButton label="Use latest amount" onPress={() => onUseAmount(bill, change.latestCents)} disabled={isSaving} />
  ) : null;
  const paymentLists = [
    { heading: '', payments: eventPayment ? [eventPayment, ...pastPayments] : pastPayments },
    { heading: 'Possible matches', payments: possiblePayments },
  ];
  function changePayment(status: BillPaymentStatus, press: GestureResponderEvent) {
    if (!event) return;
    if (onCalendarStatus) onCalendarStatus(event, status, press.currentTarget);
    else onStatus(event, status);
  }

  return (
    <View className="gap-3 border-t border-ink-100 bg-ink-50/70 px-4 pb-4 pt-3 dark:border-ink-800 dark:bg-ink-950/60">
      {statement ? (
        <Text className={SUBTLE_TEXT}>
          Statement {formatFullDate(statement.statement_date)} · {formatMoney(statement.statement_amount_cents, { currency: bill.currency })}
          {' · Minimum '}{formatMoney(statement.statement_minimum_cents, { currency: bill.currency })}
        </Text>
      ) : null}
      {event && onDismiss ? (
        <Text className={SUBTLE_TEXT}>{bill.accountId
          ? statement ? 'No confirmed transfer matches this statement.' : 'No matching payment found on the linked account.'
          : 'This schedule has no linked account. Check whether you paid it.'}</Text>
      ) : null}
      {reviewed && event ? (
        <Text className={SUBTLE_TEXT}>Confirmed payment for {formatFullDate(event.override?.moved_date ?? event.nominalDate)}.</Text>
      ) : event?.override?.moved_date ? (
        <Text className={SUBTLE_TEXT}>Originally due {formatFullDate(event.nominalDate)}.</Text>
      ) : null}
      {change ? (
        <View className="gap-0.5">
          <Text className="text-sm font-semibold text-ink-800 dark:text-ink-100">Recent amount change</Text>
          <Text className={SUBTLE_TEXT}>
            Latest {formatMoney(change.latestCents, { currency: bill.currency })} · {tracked ? 'Scheduled' : 'Previously typical'} {formatMoney(change.previousCents, { currency: bill.currency })}
          </Text>
        </View>
      ) : null}
      {priceReview ? (
        <View className="items-start gap-1">
          <Text className={SUBTLE_TEXT}>
            {priceReview.possible ? 'A possible match' : 'A matched charge'} of {formatMoney(priceReview.payment.amountCents, { currency: bill.currency })}
            {' posted '}{formatFullDate(priceReview.payment.date)}. Scheduled amount {formatMoney(bill.estimatedAmountCents, { currency: bill.currency })}.
          </Text>
          <BillActionButton label="Review subscription amount" onPress={() => onShowSubscription(bill)} disabled={isSaving} />
        </View>
      ) : null}

      {!bill.plan ? (
        <Text className={SUBTLE_TEXT}>
          {BILL_CADENCE_LABELS[bill.cadence]} pattern from {bill.payments.length} posted payments.
          {recentlyDue ? ` No payment was confirmed for the estimated date of ${formatFullDate(bill.nextDate)}.`
            : onTrackSubscription ? ` Estimated date ${formatFullDate(bill.nextDate)}.` : ' Track it to adjust the schedule or manage due dates.'}
        </Text>
      ) : null}

      {paymentLists.map(({ heading, payments }) => payments.length ? (
        <View key={heading} className="gap-1">
          {heading ? <Text className={SUBTLE_TEXT}>Check these charges before marking this due date paid.</Text> : null}
          <View className="overflow-hidden rounded-xl border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
            {payments.slice(0, 4).map(({ id, date, amountCents }, index) => (
              <Pressable
                key={id}
                ref={estimatePaymentFocus?.paymentId === id ? estimatePaymentFocus.action : undefined}
                onPress={() => {
                  if (!bill.plan && onOpenEstimatePayment) onOpenEstimatePayment(bill, id);
                  else onOpenTransaction(id);
                }}
                accessibilityRole="button"
                accessibilityLabel={`Open ${heading ? 'possible match' : 'payment'} from ${formatFullDate(date)}, ${formatMoney(amountCents, { currency: bill.currency })}`}
                className={`min-h-11 flex-row items-center justify-between gap-2 px-3 hover:bg-ink-50 dark:hover:bg-ink-800 ${BUTTON_FOCUS} ${index ? 'border-t border-ink-100 dark:border-ink-800' : ''}`}
              >
                <Text className="min-w-0 flex-1 text-sm text-ink-800 dark:text-ink-200">
                  {eventPayment?.id === id ? 'Matched · ' : ''}{formatShortDate(date)}
                </Text>
                <Money cents={amountCents} currency={bill.currency} size="sm" />
                <Ionicons size={15} name="chevron-forward" color={colors.textMuted} accessible={false} aria-hidden />
              </Pressable>
            ))}
          </View>
        </View>
      ) : null)}

      {tracked && ignoredFull ? (
        <Text className={SUBTLE_TEXT}>
          This date already ignores {BILL_IGNORED_PAYMENT_LIMIT} payments. Recheck matches to consider them all again.
        </Text>
      ) : null}
      {tracked && event ? (
        <View className="flex-row flex-wrap gap-2">
          <Fragment key={onCalendarStatus ? event.status : undefined}>
            {event.status === 'expected' ? (
              <BillActionButton primary label="Mark paid" onPress={(press) => changePayment('paid', press)} disabled={paymentActionsDisabled} />
            ) : null}
            {canMatch && paymentReview ? (
              <BillActionButton label={reviewed ? 'Remove match' : event.status === 'posted' ? 'Review payment match' : 'Match posted payment'}
                onPress={() => paymentReview.open(event)} disabled={paymentActionsDisabled} />
            ) : null}
            {!statement && !reviewed && (event.status === 'expected' || event.override?.moved_date) ? (
              <BillActionButton label={event.override?.moved_date ? 'Review move' : 'Move date'}
                onPress={() => onMove(event)} disabled={paymentActionsDisabled} />
            ) : null}
            {event.status === 'expected' ? (
              <>
                <BillActionButton label="Skip this payment" onPress={(press) => changePayment('skipped', press)} disabled={paymentActionsDisabled} />
                {event.override?.ignored_payment_ids.length ? (
                  <BillActionButton label="Recheck matches" onPress={() => onMatch(event, false)} disabled={paymentActionsDisabled} />
                ) : null}
              </>
            ) : event.status === 'paid' || event.status === 'skipped' ? (
              <BillActionButton label={event.status === 'paid' ? 'Undo mark paid' : 'Undo skip'}
                onPress={(press) => changePayment('expected', press)} disabled={paymentActionsDisabled} />
            ) : ignoredFull ? (
              <BillActionButton label="Recheck matches" onPress={() => onMatch(event, false)} disabled={paymentActionsDisabled} />
            ) : event.paymentId && !reviewed ? (
              <BillActionButton label="Not this payment" onPress={() => onMatch(event, true)} disabled={paymentActionsDisabled} />
            ) : null}
          </Fragment>
          {compactOptions ? <>
            {latestAmount}
            {cancellation}
            <Pressable ref={optionsTrigger} accessibilityRole="button" accessibilityLabel="Bill options"
              {...closeOptions}
              accessibilityState={{ expanded: optionsOpen }} aria-expanded={optionsOpen}
              aria-controls={optionsOpen ? optionsId : undefined} onPress={() => setOptionsOpen((open) => !open)}
              className={`min-h-11 min-w-11 max-w-full flex-row items-center justify-center gap-1.5 rounded-xl px-3 py-2 hover:bg-ink-100 dark:hover:bg-ink-800 ${BUTTON_FOCUS}`}>
              <Text className="min-w-0 shrink text-xs font-semibold text-ink-800 dark:text-ink-100 sm:text-sm web:[overflow-wrap:anywhere]">Bill options</Text>
              <Ionicons name={optionsOpen ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden />
            </Pressable>
          </> : null}
        </View>
      ) : null}
      {!event && paymentReview && dates.length > 0 ? (
        <View className="gap-2">
          <Pressable accessibilityRole="button" accessibilityState={{ expanded: dateCount > 0 }}
            aria-expanded={dateCount > 0} aria-controls={dateCount > 0 ? datesId : undefined}
            onPress={() => setDateCount((count) => count ? 0 : 3)}
            className={`min-h-11 flex-row items-center justify-between gap-2 rounded-xl px-2 hover:bg-ink-100 dark:hover:bg-ink-800 ${BUTTON_FOCUS}`}>
            <Text className="min-w-0 shrink text-sm font-semibold text-ink-900 dark:text-ink-50">Payment matches</Text>
            <Ionicons name={dateCount ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} aria-hidden />
          </Pressable>
          {dateCount > 0 ? (
            <View nativeID={datesId} className="items-start gap-2">
              {dates.slice(0, dateCount).map((entry) => {
                const due = entry.override?.moved_date ?? entry.nominalDate;
                const command = entry.reviewedPaymentMatch ? 'Remove match' : entry.status === 'posted' ? 'Review payment match' : 'Match posted payment';
                const original = due === entry.nominalDate ? '' : ` · Originally due ${formatFullDate(entry.nominalDate)}`;
                return (
                  <BillActionButton key={entry.nominalDate} disabled={paymentActionsDisabled}
                    label={`${command} · Due ${formatFullDate(due)}${original}`}
                    onPress={() => paymentReview.open(entry)} />
                );
              })}
              {dates.length > dateCount ? <Button label="Show earlier dates" variant="ghost"
                onPress={() => setDateCount((count) => count + 6)} /> : null}
            </View>
          ) : null}
        </View>
      ) : null}
      {event && onDismiss ? (
        <View className="flex-row flex-wrap gap-2">
          {statement ? <BillActionButton label="Edit statement" onPress={() => onEdit(bill)} disabled={isSaving} /> : null}
          <BillActionButton label="Dismiss for now" onPress={() => onDismiss(event)} disabled={isSaving} />
          {cancellation}
        </View>
      ) : !bill.plan && onTrackSubscription ? (
        <View className="flex-row flex-wrap gap-2">
          {onCancelEstimate ? <BillActionButton ref={cancellationTrigger} label="Find cancellation steps" disabled={isSaving}
            onPress={() => onCancelEstimate(bill, { action: cancellationTrigger, row: rowTrigger })} /> : null}
          <BillActionButton label="Track as subscription" onPress={() => onTrackSubscription(bill)} disabled={isSaving} />
        </View>
      ) : compactOptions && !optionsOpen ? null : <View nativeID={compactOptions ? optionsId : undefined}
        {...closeOptions}
        className={`flex-row flex-wrap gap-2 ${compactOptions ? 'border-l-2 border-ink-200 pl-2 dark:border-ink-800' : ''}`}>
        {hidden ? (
          <BillActionButton label="Restore bill" onPress={() => onRestore(bill)} disabled={isSaving} />
        ) : canceled ? (
          <BillActionButton label="View cancellation" onPress={() => onShowSubscription(bill)} />
        ) : (
          <BillActionButton label={statement ? 'Edit statement' : tracked ? 'Edit schedule' : 'Track bill'} onPress={() => onEdit(bill)} disabled={isSaving} />
        )}
        {compactOptions ? null : latestAmount}
        {canOpenBillSavings(bill) ? (
          <BillActionButton label="Compare prices" onPress={() => onComparePrices(bill)} disabled={isSaving} />
        ) : null}
        {compactOptions ? null : cancellation}
        {!hidden && !canceled ? (
          <BillActionButton label={tracked ? 'Hide bill' : 'Hide estimate'} onPress={() => onHide(bill)} disabled={isSaving} />
        ) : null}
        {bill.plan && bill.plan.state !== 'dismissed' && !event && !canceled ? (
          <BillActionButton label="Stop tracking" onPress={() => onRemove(bill)} disabled={isSaving} />
        ) : null}
      </View>}
    </View>
  );
}

export function BillActionButton({ label, onPress, disabled = false, primary = false, ref }: {
  label: string; onPress: (event: GestureResponderEvent) => void; disabled?: boolean; primary?: boolean; ref?: Ref<View>;
}) {
  return (
    <Pressable
      ref={ref}
      disabled={disabled}
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      onPress={onPress}
      className={`min-h-11 max-w-full justify-center rounded-xl border px-3 py-2 disabled:opacity-50 ${INSET_FOCUS} ${primary
        ? 'border-mint-700 bg-mint-700 hover:bg-mint-800 active:bg-mint-900 focus-visible:ring-mint-100 dark:border-mint-300 dark:bg-mint-300 dark:hover:bg-mint-200 dark:active:bg-mint-100 dark:focus-visible:ring-mint-950'
        : 'border-ink-300 bg-white hover:border-mint-400 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-900 dark:hover:border-mint-600'}`}
    >
      <Text className={`min-w-0 text-xs font-semibold sm:text-sm web:[overflow-wrap:anywhere] ${primary
        ? 'text-white dark:text-mint-950' : 'text-ink-800 dark:text-ink-100'}`}>{label}</Text>
    </Pressable>
  );
}

function BillRow({
  bill,
  event,
  expanded,
  onExpand,
  compact,
  agenda,
  today,
  completeHistory = true,
  onDismiss,
  onCalendarStatus,
  focusRef,
  estimatePaymentFocus,
  ...actions
}: {
  bill: VisibleBill;
  event?: BillEvent;
  expanded: boolean;
  onExpand: () => void;
  compact: boolean;
  agenda?: boolean;
  today?: IsoDate;
  completeHistory?: boolean;
  onDismiss?: (event: BillEvent) => void;
  onCalendarStatus?: CalendarStatusChange | undefined;
  focusRef?: RefObject<View | null> | undefined;
  estimatePaymentFocus?: EstimatePaymentFocus | undefined;
} & BillActions) {
  const { colors } = useTheme();
  const rowTrigger = useRef<View>(null);
  const amount = event?.amountCents ?? bill.estimatedAmountCents;
  const candidate = actions.priceReviewFor(bill);
  const isChangedPayment = event?.status === 'posted' && event.paymentId === candidate?.payment.id;
  const priceReview = !event || event.status === 'expected' || isChangedPayment ? candidate : undefined;
  const priceStatus = priceReview ? priceReview.payment.amountCents > bill.estimatedAmountCents
    ? priceReview.possible ? 'Possible price increase' : 'Higher charge posted'
    : 'Review amount change' : null;
  const amountChanged = bill.plan?.classification !== 'subscription' && Boolean(bill.amountChange);
  const recentlyDue = Boolean(!event && !bill.plan && actions.onTrackSubscription && today && bill.nextDate < today);
  const status = event?.reviewedPaymentMatch ? 'Payment confirmed' : event ? event.status === 'expected' && event.hasPossibleMatch ? 'Check possible match'
    : event.hasPossibleScheduleOverlap ? 'Possible schedule overlap'
      : billScheduleStatus(event.status, Boolean(bill.plan), event.date, today ?? event.date, completeHistory)
    : bill.plan?.cancellation_effective_date ? 'Cancellation recorded'
      : bill.nextTrackedDue ? `${completeHistory ? 'Due' : 'Scheduled'} ${formatShortDate(bill.nextTrackedDue)}`
        : recentlyDue ? 'Renewal unconfirmed' : !bill.plan ? `Est. ${formatShortDate(bill.nextDate)}` : undefined;
  const statusClass = status === 'Past due' || status === 'Check possible match' || event?.hasPossibleScheduleOverlap ? 'text-amber-800 dark:text-amber-200'
    : status === 'Estimate' ? 'text-[#4E5DB0] dark:text-[#B3BEFF]'
      : 'text-ink-600 dark:text-ink-400';
  const description = [bill.plan?.classification === 'subscription' ? 'Subscription' : null,
    bill.accountName, bill.categoryName, BILL_CADENCE_LABELS[bill.cadence]].filter(Boolean).join(' · ');
  const detailAlignment = compact ? '' : 'text-right';
  const amountDetails = (
    <View className={compact ? 'mt-1.5 min-w-0 flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5' : 'min-w-0 max-w-[38%] items-end'}>
      <Money cents={amount} currency={bill.currency} size="sm" />
      {status ? <Text className={`mt-0.5 max-w-full shrink text-xs font-medium ${detailAlignment} ${statusClass}`}>{status}</Text> : null}
      {(priceStatus || (amountChanged && event?.status !== 'posted')) && !expanded ? (
        <Text className={`max-w-full shrink text-xs font-medium text-mint-800 dark:text-mint-300 ${detailAlignment}`}>{priceStatus ?? 'Amount changed'}</Text>
      ) : null}
    </View>
  );
  return (
    <View>
      <Pressable
        ref={focusRef ? (row) => { rowTrigger.current = focusRef.current = row; } : rowTrigger}
        onPress={onExpand}
        accessibilityRole="button"
        aria-expanded={expanded}
        accessibilityState={{ expanded }}
        accessibilityLabel={[
          bill.name, formatMoney(amount, { currency: bill.currency }),
          event ? formatFullDate(event.date) : null,
          event?.override?.moved_date ? `Originally due ${formatFullDate(event.nominalDate)}` : null,
          description, status, priceStatus ?? (amountChanged ? 'Amount changed' : null),
        ].filter(Boolean).join(', ')}
        className={`min-h-[62px] flex-row items-center gap-2.5 px-3.5 py-2.5 hover:bg-ink-50 dark:hover:bg-ink-800 ${BUTTON_FOCUS}`}
      >
        {agenda && event ? (
          <View aria-hidden className={`min-w-10 shrink-0 items-center justify-center rounded-xl px-1.5 py-1 ${event.date === today
            ? 'bg-mint-100 dark:bg-mint-950' : 'bg-ink-100 dark:bg-ink-800'}`}>
            <Text className="text-[11px] font-semibold uppercase leading-4 tracking-wide text-ink-600 dark:text-ink-300">
              {formatShortDate(event.date).split(' ')[0]}
            </Text>
            <Text className="text-base font-semibold leading-5 tabular-nums text-ink-900 dark:text-ink-50">
              {Number(event.date.slice(-2))}
            </Text>
          </View>
        ) : (
          <View className={`h-9 w-9 shrink-0 items-center justify-center rounded-xl ${bill.plan
            ? 'bg-mint-50 dark:bg-mint-950/70' : 'bg-[#EEF0FF] dark:bg-[#282C50]'}`}>
            <Ionicons name={bill.plan?.classification === 'subscription' || !bill.plan ? 'repeat-outline' : 'receipt-outline'}
              size={17} color={bill.plan ? colors.accent : '#7A89DE'} accessible={false} aria-hidden />
          </View>
        )}

        <View className="min-w-0 flex-1">
          <Text numberOfLines={expanded || compact ? undefined : 2} className="text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">
            {bill.name}
          </Text>
          <Text numberOfLines={expanded ? undefined : 2} className="mt-0.5 text-xs leading-4 text-ink-600 dark:text-ink-400">
            {description}
          </Text>
          {compact ? amountDetails : null}
        </View>

        {compact ? null : amountDetails}
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden />
      </Pressable>
      {expanded ? <BillDetails bill={bill} event={event} compact={compact} priceReview={priceReview} onDismiss={onDismiss}
        onCalendarStatus={onCalendarStatus} rowTrigger={rowTrigger} recentlyDue={recentlyDue}
        estimatePaymentFocus={estimatePaymentFocus} {...actions} /> : null}
    </View>
  );
}

function billEventKey(event: BillEvent, calendar: boolean) {
  // Keep the same occurrence expanded even if Undo moves it to a different date group.
  if (calendar && event.bill.plan) return `${event.bill.plan.id}-${event.nominalDate}`;
  return `${event.bill.id}-${event.nominalDate}-${event.paymentId ?? ''}`;
}

export function BillEvents({ events, today, agenda = false, hideDateHeading = false, completeHistory = true, onDismiss, initialExpanded, onCalendarStatus, focusTarget, ...actions }: {
  events: BillEvent[]; today: IsoDate; agenda?: boolean; hideDateHeading?: boolean; completeHistory?: boolean;
  onDismiss?: (event: BillEvent) => void;
  initialExpanded?: BillEvent | undefined;
  onCalendarStatus?: CalendarStatusChange | undefined;
  focusTarget?: { event: BillEvent; ref: RefObject<View | null> } | undefined;
} & BillActions) {
  const compact = useCompactBillRows();
  const [expanded, setExpanded] = useState<string | null>(initialExpanded ? billEventKey(initialExpanded, Boolean(onCalendarStatus)) : null);
  const days = new Map<IsoDate, BillEvent[]>();
  for (const event of events) {
    const list = days.get(event.date) ?? [];
    list.push(event);
    days.set(event.date, list);
  }

  return (
    <View>
      {[...days].map(([date, items], dayIndex) => (
        <View key={date} className={agenda && dayIndex ? 'border-t border-ink-100 dark:border-ink-800' : ''}>
          {!agenda && !hideDateHeading ? (
            <Text accessibilityRole="header" aria-level={3} accessibilityLabel={formatFullDate(date)} className="border-y border-ink-100 bg-ink-50 px-4 py-2 text-xs font-semibold text-ink-700 dark:border-ink-800 dark:bg-ink-950/50 dark:text-ink-300">
              {formatShortDate(date)}
            </Text>
          ) : null}
          {items.map((event, index) => {
            const key = billEventKey(event, Boolean(onCalendarStatus));
            return (
              <View key={key} className={index ? 'border-t border-ink-100 dark:border-ink-800' : ''}>
                <BillRow
                  bill={event.bill}
                  agenda={agenda}
                  event={event}
                  today={today}
                  completeHistory={completeHistory}
                  compact={compact}
                  expanded={expanded === key}
                  onExpand={() => setExpanded(expanded === key ? null : key)}
                  onDismiss={onDismiss}
                  onCalendarStatus={onCalendarStatus}
                  focusRef={focusTarget?.event === event ? focusTarget.ref : undefined}
                  {...actions}
                />
              </View>
            );
          })}
        </View>
      ))}
    </View>
  );
}

export function BillScheduleRows({ bills, today, completeHistory = true, expansion, estimatePaymentFocus, ...actions }: {
  bills: VisibleBill[]; today?: IsoDate; completeHistory?: boolean;
  expansion?: { id: string | null; set: (id: string | null) => void } | undefined;
  estimatePaymentFocus?: EstimatePaymentFocus | undefined;
} & BillActions) {
  const compact = useCompactBillRows();
  const [localExpanded, setLocalExpanded] = useState<string | null>(actions.initialPayment?.billId ?? null);
  const expanded = expansion ? expansion.id : localExpanded;
  const setExpanded = expansion?.set ?? setLocalExpanded;
  return (
    <View>
      {bills.map((bill, index) => (
        <View key={bill.id} className={index ? 'border-t border-ink-100 dark:border-ink-800' : ''}>
          <BillRow
            bill={bill}
            today={today}
            completeHistory={completeHistory}
            compact={compact}
            expanded={expanded === bill.id}
            onExpand={() => setExpanded(expanded === bill.id ? null : bill.id)}
            focusRef={estimatePaymentFocus?.billId === bill.id ? estimatePaymentFocus.row : undefined}
            estimatePaymentFocus={estimatePaymentFocus?.billId === bill.id ? estimatePaymentFocus : undefined}
            {...actions}
          />
        </View>
      ))}
    </View>
  );
}
