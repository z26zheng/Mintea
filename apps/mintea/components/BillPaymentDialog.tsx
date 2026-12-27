import { useLayoutEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import {
  addBillDays,
  billPlansQuery,
  fetchBillTracking,
  fetchBillPaymentChoices,
  formatFullDate,
  formatMoney,
  queryKeys,
  saveReviewedBillPaymentMatch,
  type BillEvent,
  type BillPaymentChoice as Payment,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { BillDialog } from './BillEditor';
import { Button, ErrorNotice, Loading } from './ui';

type UnresolvedStatus = 'unknown' | 'changed';
type ReviewState = 'saving' | 'checking' | UnresolvedStatus;
type ReviewRequest = { controller: AbortController; previousStatus: UnresolvedStatus | null };
type Props = {
  scope: { userId: string; householdId: string };
  event: BillEvent;
  latest: BillEvent | undefined;
  today: string;
  visible: boolean;
  refreshing: boolean;
  partialHistory: boolean;
  unavailable: boolean;
  onRetry: () => void;
  onInspect: (paymentId: string) => void;
  onClose: () => void;
  onDone: (message: string, paymentId: string | null) => void;
};

const BODY = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const STRONG = 'text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]';
const CHANGED = 'This bill or payment changed. Close this review and check the latest due date.';
const SAME_ACCOUNT = 'Your account changed. Close this review and refresh Bills.';

function amountUnderReview(event: BillEvent) {
  return event.reviewableDetectedPayment?.amountCents ?? event.amountCents;
}

function matchesDate(row: Payment, event: BillEvent, today: string) {
  const due = event.override?.moved_date ?? event.nominalDate;
  return row.bill_id === event.bill.plan?.id && row.nominal_date === event.nominalDate &&
    row.plan_revision === event.bill.plan.updated_at && row.occurrence_revision === (event.override?.updated_at ?? null) &&
    row.amount_cents === amountUnderReview(event) && row.payment_date <= today &&
    row.payment_date >= addBillDays(due, -7) && row.payment_date <= addBillDays(due, 7);
}

function sameChoice(row: Payment, original: Payment) {
  return row.payment_id === original.payment_id && row.review_token === original.review_token &&
    row.payment_revision === original.payment_revision && row.payment_date === original.payment_date &&
    row.payment_description === original.payment_description && row.amount_cents === original.amount_cents &&
    row.distinction === original.distinction && row.indistinguishable === original.indistinguishable;
}

function description(payment: Payment) {
  return payment.payment_description.trim() || 'Posted payment';
}

export function BillPaymentDialog({ scope, event, latest, today, visible, refreshing, partialHistory, unavailable: historyError,
  onRetry, onInspect, onClose, onDone }: Props) {
  const { client, session, mfaStatus, isCurrentSession } = useAuth();
  const queryClient = useQueryClient();
  const [selected, select] = useState<Payment>();
  const [returnChoiceId, setReturnChoiceId] = useState<string>();
  const [choiceChanged, setChoiceChanged] = useState(false);
  const [state, setState] = useState<ReviewState>();
  const [checkFailed, setCheckFailed] = useState(false);
  const previousChoice = useRef<View>(null);
  const request = useRef<ReviewRequest | null>(null);
  const confirmed = useRef(false);
  const activeChoice = useRef<Payment | undefined>(undefined);
  const plan = event.bill.plan!;
  const original = event.reviewedPaymentMatch;
  const detectedPayment = event.reviewableDetectedPayment;
  const latestDetectedPayment = latest?.reviewableDetectedPayment;
  const remove = Boolean(original);
  const incomplete = partialHistory && !remove;
  const payment: Payment | undefined = original ?? selected;
  const saving = state === 'saving';
  const checking = state === 'checking';
  const key = billPlansQuery(client, scope).queryKey;
  const authorized = visible && mfaStatus === 'ready' && session?.user.id === scope.userId &&
    plan.user_id === scope.userId && plan.household_id === scope.householdId;
  const current = authorized && !historyError && !incomplete && latest?.bill.plan?.id === plan.id && latest.nominalDate === event.nominalDate &&
    latest.bill.plan.updated_at === plan.updated_at && latest.date === event.date &&
    latest.amountCents === event.amountCents && latest.bill.currency === event.bill.currency &&
    latest.bill.accountId === event.bill.accountId && latest.override?.updated_at === event.override?.updated_at &&
    (original ? Boolean(latest.reviewedPaymentMatch && sameChoice(latest.reviewedPaymentMatch, original)) :
      latest.status === event.status && latest.paymentId === event.paymentId && !latest.reviewedPaymentMatch &&
      latestDetectedPayment?.id === detectedPayment?.id && latestDetectedPayment?.date === detectedPayment?.date &&
      latestDetectedPayment?.amountCents === detectedPayment?.amountCents);

  const candidates = useQuery({
    queryKey: [...key, 'payment-candidates', plan.id, event.nominalDate, plan.updated_at, event.override?.updated_at ?? null, today],
    enabled: current && !remove && !state,
    retry: false,
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => withQueryDeadline(signal, async (read) => {
      if (!isCurrentSession()) throw new Error(SAME_ACCOUNT);
      const choices = await fetchBillPaymentChoices(client, scope, plan, event.nominalDate, read);
      if (!isCurrentSession() || choices.some((row) => !matchesDate(row, event, today))) throw new Error(CHANGED);
      return choices;
    }, 'Couldn’t check posted payments.'),
  });

  // A backgrounded write may already have committed. Only a read can settle it.
  useLayoutEffect(() => {
    if (!authorized) setState((prior) => prior === 'saving' || prior === 'checking' ? 'unknown' : prior);
    return () => {
      request.current?.controller.abort();
      request.current = null;
    };
  }, [authorized]);

  const choices = candidates.data ?? [];
  const [firstChoice] = choices;
  // The calendar offers detected renewals only when one debit qualifies.
  // A fresh response can include a second posting while the calendar is unchanged.
  const detectedChoiceChanged = !remove && detectedPayment && candidates.data &&
    (choices.length !== 1 || !firstChoice || firstChoice.payment_id !== detectedPayment.id ||
      firstChoice.payment_date !== detectedPayment.date || firstChoice.amount_cents !== detectedPayment.amountCents);
  const unavailable = !remove && (candidates.isError || candidates.isPaused);
  const reading = !remove && (candidates.isPending || candidates.isFetching || candidates.isPlaceholderData);
  const stale = !current || detectedChoiceChanged || (payment && (!matchesDate(payment, event, today) ||
    (!remove && !choices.some((row) => sameChoice(row, payment)))));
  const amount = formatMoney(amountUnderReview(event), { currency: event.bill.currency });
  const due = formatFullDate(event.override?.moved_date ?? event.nominalDate);
  const canConfirm = authorized && !state && !stale && !reading && !unavailable && !refreshing && !payment?.indistinguishable;

  useLayoutEffect(() => {
    if (selected && current && stale && !reading && !unavailable && !refreshing && !state) {
      select(undefined);
      setChoiceChanged(true);
    }
  }, [selected, current, stale, reading, unavailable, refreshing, state]);

  // Native press events can arrive after a new snapshot has replaced a button.
  useLayoutEffect(() => {
    activeChoice.current = canConfirm ? payment : undefined;
    return () => { activeChoice.current = undefined; };
  }, [canConfirm, payment]);

  function refresh() {
    void queryClient.invalidateQueries({ queryKey: key });
    void queryClient.invalidateQueries({ queryKey: queryKeys.notifications });
  }

  function stopCheck() {
    const active = request.current;
    if (!active?.previousStatus) return;
    request.current = null;
    active.controller.abort();
    setState(active.previousStatus);
  }

  function close() {
    if (saving || (request.current && !request.current.previousStatus)) return;
    stopCheck();
    activeChoice.current = undefined;
    if (state || stale) refresh();
    onClose();
  }

  async function submit(checkOnly: boolean) {
    if (request.current || !payment || !authorized || !isCurrentSession()) return;
    const previousStatus = state === 'changed' || state === 'unknown' ? state : null;
    if (checkOnly ? !previousStatus : confirmed.current || activeChoice.current !== payment) return;
    if (!checkOnly) confirmed.current = true;
    const controller = new AbortController();
    const attempt = { controller, previousStatus: checkOnly ? previousStatus : null };
    request.current = attempt;
    setCheckFailed(false);
    setState(checkOnly ? 'checking' : 'saving');
    try {
      const result = await withRequestDeadline(async (signal) => {
        if (!checkOnly) {
          await saveReviewedBillPaymentMatch(client, scope, payment, randomUUID(), remove, signal);
          return {
            message: remove ? 'Match removed. The posted payment is unchanged.' : 'Payment matched. Your account balance is unchanged.',
            id: remove ? null : payment.payment_id,
          };
        }
        const tracking = await fetchBillTracking(client, scope, signal);
        if (!tracking.reviewedPaymentMatches || !tracking.plans.some((row) => row.id === plan.id && row.state === 'tracked')) {
          throw new Error(CHANGED);
        }
        const saved = tracking.reviewedPaymentMatches.find((row) => row.bill_id === plan.id && row.nominal_date === event.nominalDate);
        if (!saved) return { message: 'No confirmed match for this due date. Check the bill before trying again.', id: null };
        return {
          message: saved.payment_id === payment.payment_id ? 'This payment is matched to the bill.' : 'A different payment is now matched. Review the current bill.',
          id: saved.payment_id,
        };
      }, 'Couldn’t confirm the payment match.', 15_000, controller);
      if (request.current !== attempt || !isCurrentSession()) return;
      refresh();
      onDone(result.message, result.id);
    } catch (error) {
      if (request.current !== attempt || !isCurrentSession()) return;
      if (attempt.previousStatus) {
        setCheckFailed(true);
        setState(attempt.previousStatus);
      } else {
        setState(error && typeof error === 'object' && 'code' in error && error.code === '40001' ? 'changed' : 'unknown');
      }
    } finally {
      if (request.current === attempt) request.current = null;
    }
  }

  const title = state ? 'Payment status' : remove ? 'Remove match?' : payment ? 'Confirm payment match' : 'Match posted payment';
  const step = state ?? (historyError ? 'history-error' : refreshing || (current && !unavailable && reading) ? 'reading'
    : incomplete ? 'partial' : !current || (!unavailable && stale) ? 'stale'
      : unavailable ? 'candidates-error' : payment ? 'confirm' : 'choices');
  const canReturnToChoice = step === 'choices' && choices.some((row) => row.payment_id === returnChoiceId && !row.indistinguishable);
  const confirmation = step === 'confirm';
  const canCheck = state === 'changed' || state === 'unknown';
  const footer = saving ? undefined : (
    <View className="flex-row items-stretch gap-2">
      {confirmation ? <Button label={remove ? 'Remove match' : 'Confirm match'} variant={remove ? 'danger' : 'primary'}
        className="flex-1" onPress={() => void submit(false)} /> : null}
      {canCheck ? <Button label="Check payment" className="flex-1" onPress={() => void submit(true)} /> : null}
      {checking ? <Button label="Stop checking" variant="secondary" className="flex-1" onPress={stopCheck} />
        : <Button label={confirmation && remove ? 'Keep match' : step === 'choices' || confirmation ? 'Cancel' : 'Close review'}
          variant="ghost" className={confirmation || canCheck ? '' : 'flex-1'} onPress={close} />}
    </View>
  );
  return (
    <BillDialog title={title} visible={authorized} onClose={close} busy={saving} footer={footer}
      focusKey={step} focusTarget={canReturnToChoice ? previousChoice : undefined}>
      {state ? (
        saving || checking ? <Loading label={checking ? 'Checking payment…' : remove ? 'Removing match…' : 'Matching payment…'} /> :
        <>
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={BODY}>
            {state === 'changed'
              ? 'The bill or payment changed before Mintea could save this change. Check which payment is matched to this due date.'
              : 'Couldn’t confirm this change. Check the current match before trying again.'}
          </Text>
          {checkFailed ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={BODY}>
            Couldn’t check the current match. Try checking again.
          </Text> : null}
        </>
      ) : historyError ? (
        <ErrorNotice message="Couldn’t verify this bill or your payment history." onRetry={onRetry} />
      ) : step === 'reading' ? (
        <Loading label="Checking posted payments…" />
      ) : step === 'partial' ? (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={BODY}>
          Only part of your payment history is available. Check the charge in Activity. You can match a new payment when the full history is available.
        </Text>
      ) : step === 'stale' ? (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={BODY}>{CHANGED}</Text>
      ) : step === 'candidates-error' ? (
        <ErrorNotice message="Couldn’t check posted payments." onRetry={() => void candidates.refetch()} />
      ) : (
        <>
          <View className="gap-1 rounded-2xl bg-mint-50 px-4 py-3 dark:bg-mint-950/60">
            <Text className={STRONG}>{event.bill.name}</Text>
            <Text className="text-2xl font-semibold tabular-nums text-mint-900 dark:text-mint-100 web:[overflow-wrap:anywhere]">{amount}</Text>
            <Text className={BODY}>Due {due}</Text>
            {event.override?.moved_date && event.override.moved_date !== event.nominalDate ?
              <Text className={BODY}>Originally due {formatFullDate(event.nominalDate)}</Text> : null}
            <Text className={BODY}>{event.bill.accountName}</Text>
          </View>
          {choiceChanged && step === 'choices' ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={BODY}>
            The selected charge changed. Review the latest payments before choosing again.
          </Text> : null}
          {step === 'choices' ? choices.length ? (
            <>
              <Text className={BODY}>Choose the charge that paid this bill. These posted charges match the exact amount within seven days of the due date.</Text>
              {choices.some((row) => row.indistinguishable) ? <Text className={BODY}>
                Some charges look identical. Open them in Activity and add a distinct note before matching.
              </Text> : null}
              <View className="gap-2">
                {choices.map((row, index) => (
                  <Pressable key={row.payment_id} accessibilityRole="button"
                    ref={canReturnToChoice && returnChoiceId === row.payment_id ? previousChoice : undefined}
                    accessibilityLabel={`${row.indistinguishable ? 'Open in Activity' : 'Review'} ${description(row)}, ${amount}, posted ${formatFullDate(row.payment_date)}` +
                      (row.distinction ? `, ${row.distinction}` : row.indistinguishable ? `, payment ${index + 1} of ${choices.length}` : '')}
                    onPress={() => {
                      if (!isCurrentSession() || request.current) return;
                      if (row.indistinguishable) onInspect(row.payment_id);
                      else {
                        setReturnChoiceId(undefined);
                        select(row);
                      }
                    }}
                    className="min-h-14 gap-1 rounded-2xl border border-ink-200 p-3 hover:bg-ink-50 active:bg-ink-100 focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:hover:bg-ink-800">
                    <Text className={STRONG}>{description(row)}</Text>
                    <Text className={BODY}>Posted {formatFullDate(row.payment_date)} · {amount}</Text>
                    {row.distinction ? <Text className={BODY}>{row.distinction}</Text> : null}
                    {row.indistinguishable ? <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
                      Open in Activity · {index + 1} of {choices.length}
                    </Text> : null}
                  </Pressable>
                ))}
              </View>
              {choices.length === 25 ? <Text className={BODY}>Showing up to 25 matches. Check Activity if the charge is missing.</Text> : null}
            </>
          ) : (
            <Text className={BODY}>No available charges match this amount within seven days of the due date. Check Activity for a pending charge or a payment from a different account.</Text>
          ) : payment ? (
            <>
              <View className="gap-1 rounded-2xl border border-ink-200 p-3 dark:border-ink-700">
                <Text className={STRONG}>{description(payment)}</Text>
                <Text className={BODY}>Posted {formatFullDate(payment.payment_date)} · {amount}</Text>
                {payment.distinction ? <Text className={BODY}>{payment.distinction}</Text> : null}
              </View>
              <Text className={BODY}>
                {remove ? 'Mintea will stop using this charge for this due date. The transaction and your balance stay the same.'
                  : 'This marks the bill paid for this date and stops its reminder. No money moves and the transaction stays unchanged.'}
              </Text>
              {!remove ? <Button label="Choose another payment" variant="secondary" onPress={() => {
                setReturnChoiceId(payment.payment_id);
                select(undefined);
              }} /> : null}
            </>
          ) : null}
        </>
      )}
    </BillDialog>
  );
}
