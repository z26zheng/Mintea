import { useEffect, useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { getRandomValues, randomUUID } from 'expo-crypto';
import {
  addBillDays, changeSubscriptionRateReview, finishSubscriptionRateReviewCreate, formatExactMoney, formatFullDate, isBillSavingsAmount, isValidIsoDate,
  listSubscriptionRateReviewPayments, parseBudgetAmount,
  type BillPlanRow, type SubscriptionRateChange, type SubscriptionRatePayment,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { newBillCreationId } from '../lib/billCreationStore';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { decimalFormAmount } from '../lib/formKeyboard';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { sessionStorage } from '../lib/sessionStorage';
import { createSubscriptionRateCreationStore } from '../lib/subscriptionRateCreationStore';
import { useSubscriptionRateReviews } from '../lib/subscriptionRates';
import { useTheme } from '../lib/theme';
import { BillDateInput } from './BillDateInput';
import { BillDialog } from './BillEditor';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { observedSubscriptionRateSavings } from './subscriptionRateEvidence';
import { Button, DecorativeIcon, ErrorNotice, Field, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
const creationStore = createSubscriptionRateCreationStore(sessionStorage);
const storageWait = 5_000;
const requestWait = 10_000;
const candidateLimit = 25;
type PendingChange = { action: 'create'; id: string } | Exclude<SubscriptionRateChange, { action: 'create' }>;
type Command = SubscriptionRateChange | { action: 'check'; pending: PendingChange };

const choice = 'flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800';

function Confirmation({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: () => void; label: string;
}) {
  const { colors } = useTheme();
  return <Pressable accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={checked}
    accessibilityState={{ checked, disabled }} disabled={disabled}
    className={choice} onPress={onChange}>
    <DecorativeIcon name={checked ? 'checkbox' : 'square-outline'} size={20} color={checked ? colors.accent : colors.textMuted} />
    <Text className={`${detail} min-w-0 flex-1`}>{label}</Text>
  </Pressable>;
}

function sameRatePlan(draft: BillPlanRow | undefined, current: BillPlanRow | undefined) {
  return !!draft && !!current && draft.id === current.id && draft.updated_at === current.updated_at &&
    draft.account_id === current.account_id;
}

function hasIndistinguishablePayment(payments: SubscriptionRatePayment[], payment: SubscriptionRatePayment) {
  return payments.some((other) => other.payment_id !== payment.payment_id && other.payment_date === payment.payment_date &&
    other.payment_cents === payment.payment_cents && other.description === payment.description);
}

export function SubscriptionRateReviewDialog({ billId, plan, householdId, userId, today, nextDue, visible, close }: {
  billId: string; plan?: BillPlanRow | undefined; householdId: string; userId: string;
  today: string; nextDue?: string | undefined; visible: boolean; close: () => void;
}) {
  const { client, isCurrentSession, sessionScope } = useAuth();
  const { colors } = useTheme();
  const [amount, setAmount] = useState('');
  const startingDay = nextDue && nextDue >= today && nextDue <= addBillDays(today, 366) ? nextDue : '';
  const [day, setDay] = useState(startingDay);
  const [draftPlan, setDraftPlan] = useState(plan);
  const [attested, setAttested] = useState(false);
  const [comparable, setComparable] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<SubscriptionRatePayment>();
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState<PendingChange>();
  const [recovery, setRecovery] = useState<{ scope: string; session: object; status: 'ready' | 'error' }>();
  const [checkingRecovery, retryRecovery] = useState(0);
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const operation = useRef<AbortController | null>(null);
  const canUse = visible && isCurrentSession();
  const scope = { userId, householdId, billId };
  // The subscriptions list can stay mounted when this dialog closes. Read the
  // shared query again on opening before showing a charge or any savings.
  const rates = useSubscriptionRateReviews(scope, canUse, true);
  const review = rates.data?.find(({ bill_id }) => bill_id === billId);
  const ratesReady = rates.isSuccess && rates.isFetchedAfterMount && !rates.isFetching && !rates.isPaused;
  const scopeKey = `${userId}.${householdId}.${billId}`;
  const recoveryStatus = recovery?.scope === scopeKey && recovery.session === sessionScope ? recovery.status : null;
  const latest = useRef({ canUse, scopeKey, sessionScope, plan, startingDay, isCurrentSession });
  latest.current = { canUse, scopeKey, sessionScope, plan, startingDay, isCurrentSession };
  const current = canUse && review?.current && review.plan_revision === plan?.updated_at;
  const candidates = useQuery({
    queryKey: ['transactions', 'subscription-rate-payments', userId, householdId, review?.id, review?.revision],
    enabled: Boolean(ratesReady && current && review && choosing && !pending), retry: false, staleTime: 0,
    queryFn: ({ signal }) => withQueryDeadline(signal, async (request) => {
      if (!review || !isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      const payments = await listSubscriptionRateReviewPayments(client, householdId, review, request);
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      return payments;
    }, 'Could not check posted charges. Try again.'),
  });
  useEffect(() => {
    setPending(undefined);
    setFeedback('');
    setWorking(false);
    setDraftPlan(latest.current.plan);
    setAmount('');
    setDay(latest.current.startingDay);
    setAttested(false);
    setComparable(false);
    setChoosing(false);
    setSelected(undefined);
    setRemoving(false);
  }, [scopeKey, sessionScope]);
  useEffect(() => {
    if (!visible) setWorking(false);
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [billId, householdId, userId, sessionScope, visible]);
  useEffect(() => {
    setRecovery(undefined);
    if (!canUse) return;
    const controller = new AbortController();
    let active = true;
    const scope = { userId, householdId, billId };
    void withRequestDeadline(() => creationStore.read(scope), 'Could not check for an earlier rate save.', storageWait, controller)
      .then((id) => {
        if (!active || !latest.current.canUse || latest.current.scopeKey !== scopeKey ||
            latest.current.sessionScope !== sessionScope || !latest.current.isCurrentSession()) return;
        setPending((previous) => id ? { action: 'create', id } : previous?.action === 'create' ? undefined : previous);
        setRecovery({ scope: scopeKey, session: sessionScope, status: 'ready' });
      }, () => {
        if (active && latest.current.isCurrentSession()) setRecovery({ scope: scopeKey, session: sessionScope, status: 'error' });
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [billId, canUse, checkingRecovery, householdId, scopeKey, sessionScope, userId]);
  useEffect(() => {
    if (!draftPlan && plan) setDraftPlan(plan);
  }, [draftPlan, plan]);
  useEffect(() => {
    setChoosing(false);
    setSelected(undefined);
    setRemoving(false);
  }, [review?.id, review?.revision]);

  const min = plan && plan.anchor_date > addBillDays(today, -7) ? plan.anchor_date : addBillDays(today, -7);
  const max = addBillDays(today, 366);
  const cents = parseBudgetAmount(decimalFormAmount(amount) ?? '');
  const validAmount = cents !== null && cents > 0 && isBillSavingsAmount(cents);
  const validDay = isValidIsoDate(day) && day >= min && day <= max;
  const draftCurrent = sameRatePlan(draftPlan, plan);
  const savings = review ? observedSubscriptionRateSavings(review, plan?.updated_at) : null;
  const candidatePayments = candidates.data ?? [];
  const canChoose = candidatePayments.length > 0 && candidatePayments.length <= candidateLimit && !candidates.isError && !candidates.isFetching;
  const selectable = canChoose ? candidatePayments.filter((payment) =>
    payment.payment_id !== review?.payment_id && !hasIndistinguishablePayment(candidatePayments, payment)) : [];
  const confirmedCandidate = selectable.find(({ payment_id, payment_revision }) =>
    payment_id === selected?.payment_id && payment_revision === selected.payment_revision);
  const tabStop = confirmedCandidate ?? selectable[0];

  function resetConsent() {
    setAttested(false);
    setComparable(false);
  }

  async function run(command: Command) {
    if (!canUse || operation.current || recoveryStatus !== 'ready' || !isCurrentSession() || (command.action !== 'check' && !ratesReady)) return;
    if (command.action === 'create' && !sameRatePlan(draftPlan, latest.current.plan)) return;
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    setFeedback('');
    let attempt: PendingChange = command.action === 'check' ? command.pending : command.action === 'create'
      ? { action: 'create', id: command.id } : command;
    let remembered = command.action !== 'create';
    const stillHere = () => operation.current === controller && latest.current.canUse && latest.current.scopeKey === scopeKey &&
      latest.current.sessionScope === sessionScope && isCurrentSession();
    try {
      if (command.action === 'create') {
        const id = await withRequestDeadline((signal) => creationStore.reserve(scope, command.id, signal),
          'Could not remember the rate save.', storageWait, controller);
        if (!stillHere()) return;
        remembered = true;
        attempt = { action: 'create', id };
        setPending(attempt);
        if (id !== command.id) {
          setFeedback('Check the earlier rate save before trying again.');
          return;
        }
        if (!sameRatePlan(draftPlan, latest.current.plan)) {
          await withRequestDeadline((signal) => creationStore.forget(scope, id, signal),
            'Could not clear the rate save.', storageWait, controller);
          if (stillHere()) setPending(undefined);
          return;
        }
      } else {
        setPending(attempt);
      }

      if (command.action !== 'check') {
        await withRequestDeadline((signal) => changeSubscriptionRateReview(client, householdId, command, signal),
          'Could not confirm the rate review change.', requestWait, controller);
      } else if (attempt.action === 'create') {
        await withRequestDeadline((signal) => finishSubscriptionRateReviewCreate(client, householdId, attempt.id, signal),
          'Could not check the saved rate.', requestWait, controller);
      }
      if (!stillHere()) return;
      const { data: reviews } = await withRequestDeadline(() => rates.refetch({ throwOnError: true }),
        'Could not refresh saved rates.', requestWait, controller);
      if (!stillHere()) return;
      if (!reviews) throw new Error('Could not refresh saved rates.');
      const saved = reviews.find(({ id, bill_id }) => id === attempt.id && bill_id === billId);
      if (attempt.action === 'create') {
        if (!saved && command.action !== 'check') throw new Error('The rate save could not be verified.');
        await withRequestDeadline((signal) => creationStore.forget(scope, attempt.id, signal),
          'Could not clear the rate save.', storageWait, controller);
        if (!stillHere()) return;
        setFeedback(saved ? 'Confirmed rate saved.' : 'No confirmed rate is saved for that request. Review the schedule before trying again.');
      } else if (attempt.action === 'remove' && !saved) {
        setFeedback('Saved rate removed.');
      } else {
        let confirmed = false;
        if (attempt.action === 'confirm' && saved?.current && saved.revision === attempt.revision + 1 &&
            saved.payment_id === attempt.payment.payment_id) {
          const payment = attempt.payment;
          const payments = await withRequestDeadline((signal) => listSubscriptionRateReviewPayments(client, householdId, saved, signal),
            'Could not verify the reviewed charge.', requestWait, controller);
          if (!stillHere()) return;
          confirmed = payments.length <= candidateLimit && payments.some(({ payment_id, payment_revision }) =>
            payment_id === payment.payment_id && payment_revision === payment.payment_revision) &&
            !hasIndistinguishablePayment(payments, payment);
        }
        setFeedback(confirmed ? 'Posted charge reviewed.' : 'That change could not be verified. Review the current record before trying again.');
      }
      setPending(undefined);
      setChoosing(false);
      setSelected(undefined);
      setRemoving(false);
    } catch {
      if (stillHere()) {
        if (remembered) setFeedback('Could not confirm the change. Check the saved rate before trying again.');
        else setRecovery({ scope: scopeKey, session: sessionScope, status: 'error' });
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setWorking(false);
      }
    }
  }

  return <BillDialog title={review ? 'Review confirmed rate' : 'Track a confirmed rate'} visible={canUse} busy={working} avoidAndroidKeyboard
    focusKey={choosing ? 'charges' : removing ? 'remove' : feedback || 'rate'}
    onClose={() => { if (!operation.current) close(); }}>
    {plan ? <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-950 dark:text-ink-50">{plan.name}</Text> : null}
    {feedback ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{feedback}</Text>
      : !working && pending?.action === 'create' ? <Text className={detail}>Check the earlier save before entering a new rate.</Text> : null}
    {recoveryStatus === null ? <Loading label="Checking for an earlier rate save…" />
      : recoveryStatus === 'error' ? <ErrorNotice message="Could not check for an earlier rate save on this device."
        onRetry={() => retryRecovery((read) => read + 1)} />
      : pending ? <Button label="Check saved rate" disabled={working} loading={working} onPress={() => void run({ action: 'check', pending })} />
      : rates.isPaused ? <Text className={detail}>Reconnect to check saved rates.</Text>
      : rates.isError ? <ErrorNotice message="Could not check the saved rate." onRetry={() => { void rates.refetch(); }} />
      : !ratesReady ? <Loading label="Checking the saved rate…" />
        : review ? <>
          <Text className={detail}>{formatExactMoney(review.baseline_cents, review.currency)} scheduled · {formatExactMoney(review.confirmed_cents, review.currency)} confirmed · {BILL_CADENCE_LABELS[review.cadence]}</Text>
          <Text className={detail}>First charge expected {formatFullDate(review.first_charge_on)}</Text>
          {!current ? <Text className={detail}>The subscription or linked account changed. You can remove this saved review.</Text>
            : review.payment_date && review.payment_cents !== null ? <>
              <Text className={detail}>Reviewed charge {formatExactMoney(review.payment_cents, review.currency)} on {formatFullDate(review.payment_date)}.</Text>
              {savings !== null ? <Text className={detail}>{formatExactMoney(savings, review.currency)} less than the previous scheduled amount for this charge.</Text>
                : review.payment_cents !== review.confirmed_cents ? <Text className={detail}>The posted amount differs from the confirmed rate. Check the bill with your provider.</Text>
                  : !review.comparable ? <Text className={detail}>Fees, promotions or other terms can affect what you saved on this charge.</Text> : null}
            </> : <Text className={detail}>{review.evidence_needs_review ? 'The reviewed charge changed. Check the current posted charges.' : 'Check the posted charge against your confirmed rate when it arrives.'}</Text>}
          {!removing && !choosing ? <View className="flex-row flex-wrap gap-2">
            {current ? <Button label={review.payment_id ? 'Change reviewed charge' : 'Check posted charges'} variant="secondary" onPress={() => setChoosing(true)} /> : null}
            <Button label="Remove saved rate" variant="ghost" onPress={() => setRemoving(true)} />
          </View> : null}
          {removing ? <View className="gap-2">
            <Text className={detail}>Remove this rate review? Your tracked schedule and transactions stay as they are.</Text>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Keep review" variant="secondary" onPress={() => setRemoving(false)} />
              <Button label="Confirm removal" variant="danger" onPress={() => void run({ action: 'remove', id: review.id, revision: review.revision })} />
            </View>
          </View> : null}
          {choosing && current ? <View className="gap-2">
            {candidates.isPaused ? <Text className={detail}>Reconnect to check posted charges.</Text>
              : candidates.isFetching ? <Loading label="Checking posted charges…" />
              : candidates.isError ? <ErrorNotice message="Could not check posted charges." onRetry={() => { void candidates.refetch(); }} />
                : candidates.data?.length === 0 ? <Text className={detail}>No eligible posted charges found near the expected date.</Text>
                  : !canChoose ? <Text className={detail}>There are too many possible charges to review here.</Text> : <>
                    <Text className={detail}>Check your provider’s bill and select the first charge under the confirmed rate.</Text>
                    <View accessibilityRole="radiogroup" accessibilityLabel="Posted charges" className="gap-2"
                      {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
                      {candidatePayments.map((payment, index) => {
                        const reviewed = payment.payment_id === review.payment_id;
                        const ambiguous = hasIndistinguishablePayment(candidatePayments, payment);
                        const checked = payment.payment_id === (confirmedCandidate?.payment_id ?? review.payment_id);
                        const disabled = reviewed || ambiguous;
                        return <Pressable key={payment.payment_id} accessibilityRole="radio" aria-checked={checked}
                          accessibilityState={{ checked, disabled }} disabled={disabled}
                          tabIndex={Platform.OS === 'web' ? (payment === tabStop ? 0 : -1) : undefined}
                          accessibilityLabel={`${index + 1}. ${payment.description}, ${formatExactMoney(payment.payment_cents, review.currency)}, ${formatFullDate(payment.payment_date)}`}
                          onPress={() => setSelected(payment)} className={choice}>
                          <DecorativeIcon name={checked ? 'radio-button-on' : 'radio-button-off'} size={19} color={checked ? colors.accent : colors.textMuted} />
                          <View className="min-w-0 flex-1">
                            <Text className={detail}>{payment.description}</Text>
                            <Text className={detail}>{formatExactMoney(payment.payment_cents, review.currency)} · {formatFullDate(payment.payment_date)}</Text>
                            {reviewed ? <Text className={detail}>Currently reviewed charge</Text> : null}
                            {ambiguous ? <Text className={detail}>Another charge has the same date, amount and description.</Text> : null}
                          </View>
                        </Pressable>;
                      })}
                    </View>
                  </>}
            <View className="flex-row flex-wrap gap-2">
              <Button label="Back to rate review" variant="ghost" onPress={() => { setChoosing(false); setSelected(undefined); }} />
              {canChoose ? <Button label={review.payment_id ? 'Replace reviewed charge' : 'Confirm first charge'} disabled={!confirmedCandidate} onPress={() => {
                if (confirmedCandidate && selected) void run({ action: 'confirm', id: review.id, revision: review.revision, payment: selected });
              }} /> : null}
            </View>
          </View> : null}
        </> : plan && !draftCurrent ? <>
          <Text className={detail}>This subscription changed. Review the current schedule before entering the confirmed rate.</Text>
          <Button label="Review current schedule" onPress={() => {
            setDraftPlan(plan);
            setAmount('');
            setDay(startingDay);
            resetConsent();
            setFeedback('');
          }} />
        </> : plan ? <>
          <Text className={detail}>Current schedule {formatExactMoney(plan.amount_cents, plan.currency)} · {BILL_CADENCE_LABELS[plan.cadence]}</Text>
          <Field label={`Confirmed regular amount (${plan.currency})`} value={amount} onChangeText={(value) => { setAmount(value); resetConsent(); }}
            inputMode="decimal" keyboardType="decimal-pad" maxLength={18} editable={!working}
            error={amount.trim() && !validAmount ? 'Enter a positive amount with up to two decimal places.' : undefined} />
          <BillDateInput label="First charge at the confirmed rate" value={day} onChange={(value) => { setDay(value); resetConsent(); }}
            today={today} min={min} max={max} editable={!working}
            error={day && !validDay ? `Enter a date between ${formatFullDate(min)} and ${formatFullDate(max)}.` : undefined} />
          <Confirmation checked={attested} disabled={working} onChange={() => setAttested(!attested)}
            label="My provider confirmed this amount including tax, in the same currency, for the same service and billing frequency." />
          <Confirmation checked={comparable} disabled={working} onChange={() => setComparable(!comparable)}
            label="The first charge covers a full period at this rate, without fees, a promotion or other adjustments." />
          <Button label="Save confirmed rate" disabled={working || !validAmount || !validDay || !attested} loading={working} onPress={() => {
            if (validAmount && validDay && attested && draftCurrent) {
              const id = newBillCreationId(randomUUID, getRandomValues);
              if (id) void run({ action: 'create', id, plan, confirmedCents: cents, firstChargeOn: day, comparable });
              else setFeedback('Could not start a secure rate save. Try again.');
            }
          }} />
        </> : <ErrorNotice message="This private subscription is no longer available." />}
  </BillDialog>;
}
