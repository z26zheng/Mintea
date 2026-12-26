import { useEffect, useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import {
  addBillDays, changeSubscriptionRateReview, finishSubscriptionRateReviewCreate, formatExactMoney, formatFullDate, isBillSavingsAmount, isValidIsoDate,
  listSubscriptionRateReviewPayments, parseBudgetAmount,
  type BillPlanRow, type SubscriptionRateChange, type SubscriptionRatePayment, type SubscriptionRateReview,
} from '@mintea/core';

import { useAuth } from '../lib/auth';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { BillDateInput } from './BillDateInput';
import { BillDialog } from './BillEditor';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { observedSubscriptionRateSavings } from './subscriptionRateEvidence';
import { Button, DecorativeIcon, ErrorNotice, Field, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
const choice = 'flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-800';

function Confirmation({ checked, disabled, onChange, label }: {
  checked: boolean; disabled?: boolean; onChange: () => void; label: string;
}) {
  return <Pressable accessibilityRole="checkbox" accessibilityState={{ checked, disabled }} disabled={disabled}
    className={choice} onPress={onChange}>
    <DecorativeIcon name={checked ? 'checkbox' : 'square-outline'} size={20} color="#379772" />
    <Text className={`${detail} min-w-0 flex-1`}>{label}</Text>
  </Pressable>;
}

export function SubscriptionRateReviewDialog({ plan, review, householdId, userId, today, nextDue, visible,
  checking, loadError, refresh, close }: {
  plan?: BillPlanRow | undefined; review?: SubscriptionRateReview | undefined; householdId: string; userId: string;
  today: string; nextDue?: string | undefined; visible: boolean; checking: boolean; loadError: boolean;
  refresh: () => Promise<SubscriptionRateReview[]>; close: () => void;
}) {
  const { client, isCurrentSession, sessionScope } = useAuth();
  const [amount, setAmount] = useState('');
  const [day, setDay] = useState(nextDue && nextDue >= today && nextDue <= addBillDays(today, 366) ? nextDue : '');
  const [attested, setAttested] = useState(false);
  const [comparable, setComparable] = useState(false);
  const [choosing, setChoosing] = useState(false);
  const [selected, setSelected] = useState<SubscriptionRatePayment>();
  const [removing, setRemoving] = useState(false);
  const [pending, setPending] = useState<SubscriptionRateChange>();
  const [working, setWorking] = useState(false);
  const [feedback, setFeedback] = useState('');
  const operation = useRef<AbortController | null>(null);
  const canUse = visible && isCurrentSession();
  const current = canUse && review?.current && review.plan_revision === plan?.updated_at;
  const candidates = useQuery({
    queryKey: ['transactions', 'subscription-rate-payments', userId, householdId, review?.id, review?.revision],
    enabled: Boolean(current && review && choosing && !pending), retry: false,
    queryFn: ({ signal }) => withQueryDeadline(signal, async (request) => {
      if (!review || !isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      const payments = await listSubscriptionRateReviewPayments(client, householdId, review, request);
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      return payments;
    }, 'Could not check posted charges. Try again.'),
  });
  useEffect(() => {
    if (!visible) setWorking(false);
    return () => {
      operation.current?.abort();
      operation.current = null;
    };
  }, [sessionScope, visible]);
  useEffect(() => {
    setChoosing(false);
    setSelected(undefined);
    setRemoving(false);
  }, [review?.id, review?.revision]);

  const min = plan && plan.anchor_date > addBillDays(today, -7) ? plan.anchor_date : addBillDays(today, -7);
  const max = addBillDays(today, 366);
  const cents = parseBudgetAmount(amount);
  const valid = plan && cents !== null && cents > 0 && isBillSavingsAmount(cents) && isValidIsoDate(day) && day >= min && day <= max;
  const savings = review ? observedSubscriptionRateSavings(review, plan?.updated_at) : null;
  const canChoose = !!candidates.data?.length && candidates.data.length <= 25 && !candidates.isError && !candidates.isFetching;
  const distinct = (payment: SubscriptionRatePayment) => !candidates.data?.some((other) =>
    other.payment_id !== payment.payment_id && other.payment_date === payment.payment_date &&
    other.payment_cents === payment.payment_cents && other.description === payment.description);
  const confirmedCandidate = canChoose && candidates.data?.some(({ payment_id, payment_revision }) =>
    payment_id === selected?.payment_id && payment_revision === selected.payment_revision) && selected && distinct(selected);

  async function run(change: SubscriptionRateChange, checkOnly: boolean) {
    if (!canUse || operation.current || !isCurrentSession()) return;
    const controller = new AbortController();
    operation.current = controller;
    setWorking(true);
    setPending(change);
    setFeedback('');
    const stillCurrent = () => operation.current === controller && !controller.signal.aborted && isCurrentSession();
    try {
      if (!checkOnly) await withRequestDeadline((signal) => changeSubscriptionRateReview(client, householdId, change, signal),
        'Could not confirm the rate review change.', 10_000, controller);
      else if (change.action === 'create') await withRequestDeadline((signal) => finishSubscriptionRateReviewCreate(client, householdId, change.id, signal),
        'Could not check the saved rate.', 10_000, controller);
      if (!stillCurrent()) return;
      const reviews = await refresh();
      if (!stillCurrent()) return;
      const saved = reviews.find(({ id }) => id === change.id);
      const confirmed = change.action === 'remove' ? !saved : change.action === 'create' ? Boolean(saved)
        : saved?.payment_id === change.payment.payment_id;
      setFeedback(confirmed ? change.action === 'remove' ? 'Saved rate removed.'
        : change.action === 'create' ? 'Confirmed rate saved.' : 'Posted charge reviewed.'
        : 'That change could not be verified. Review the current record before trying again.');
      setPending(undefined);
      setChoosing(false);
      setSelected(undefined);
      setRemoving(false);
    } catch {
      if (operation.current === controller && isCurrentSession()) {
        setFeedback('Could not confirm the change. Check the saved rate before trying again.');
      }
    } finally {
      if (operation.current === controller) {
        operation.current = null;
        setWorking(false);
      }
    }
  }

  return <BillDialog title={review ? 'Review confirmed rate' : 'Track a confirmed rate'} visible={canUse} busy={working}
    onClose={() => { if (!operation.current) close(); }}>
    {plan ? <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-950 dark:text-ink-50">{plan.name}</Text> : null}
    {feedback ? <Text accessibilityLiveRegion="polite" className={detail}>{feedback}</Text> : null}
    {pending ? <Button label="Check saved rate" disabled={working} loading={working} onPress={() => void run(pending, true)} />
      : loadError || checking ? loadError ? <ErrorNotice message="Could not check the saved rate." onRetry={() => { void refresh().catch(() => {}); }} />
        : <Loading label="Checking the saved rate…" />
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
              <Button label="Confirm removal" variant="danger" onPress={() => void run({ action: 'remove', id: review.id, revision: review.revision }, false)} />
            </View>
          </View> : null}
          {choosing && current ? <View className="gap-2">
            {candidates.isFetching ? <Loading label="Checking posted charges…" />
              : candidates.isError ? <ErrorNotice message="Could not check posted charges." onRetry={() => { void candidates.refetch(); }} />
                : candidates.data?.length === 0 ? <Text className={detail}>No eligible posted charges found near the expected date.</Text>
                  : !canChoose ? <Text className={detail}>There are too many possible charges to review here.</Text> : <>
                    <Text className={detail}>Check your provider’s bill and select the first charge under the confirmed rate.</Text>
                    <View accessibilityRole="radiogroup" accessibilityLabel="Posted charges" className="gap-2">
                      {candidates.data?.map((payment, index) => {
                        const checked = payment.payment_id === selected?.payment_id;
                        const disabled = !distinct(payment);
                        return <Pressable key={payment.payment_id} accessibilityRole="radio" accessibilityState={{ checked, disabled }} disabled={disabled}
                          accessibilityLabel={`${index + 1}. ${payment.description}, ${formatExactMoney(payment.payment_cents, review.currency)}, ${formatFullDate(payment.payment_date)}`}
                          onPress={() => setSelected(payment)} className={choice}>
                          <DecorativeIcon name={checked ? 'radio-button-on' : 'radio-button-off'} size={19} color="#379772" />
                          <View className="min-w-0 flex-1">
                            <Text className={detail}>{payment.description}</Text>
                            <Text className={detail}>{formatExactMoney(payment.payment_cents, review.currency)} · {formatFullDate(payment.payment_date)}</Text>
                            {disabled ? <Text className={detail}>Another charge has the same date, amount and description.</Text> : null}
                          </View>
                        </Pressable>;
                      })}
                    </View>
                  </>}
            <View className="flex-row flex-wrap gap-2">
              <Button label="Back to rate review" variant="ghost" onPress={() => { setChoosing(false); setSelected(undefined); }} />
              {canChoose ? <Button label={review.payment_id ? 'Replace reviewed charge' : 'Confirm first charge'} disabled={!confirmedCandidate} onPress={() => {
                if (confirmedCandidate && selected) void run({ action: 'confirm', id: review.id, revision: review.revision, payment: selected }, false);
              }} /> : null}
            </View>
          </View> : null}
        </> : plan ? <>
          <Text className={detail}>Current schedule {formatExactMoney(plan.amount_cents, plan.currency)} · {BILL_CADENCE_LABELS[plan.cadence]}</Text>
          <Field label={`Confirmed regular amount (${plan.currency})`} value={amount} onChangeText={(value) => { setAmount(value); setAttested(false); }}
            inputMode="decimal" keyboardType="decimal-pad" maxLength={18} />
          <BillDateInput label="First charge at the confirmed rate" value={day} onChange={(value) => { setDay(value); setAttested(false); }}
            today={today} min={min} max={max} />
          <Confirmation checked={attested} onChange={() => setAttested(!attested)}
            label="My provider confirmed this amount including tax, in the same currency, for the same service and billing frequency." />
          <Confirmation checked={comparable} onChange={() => setComparable(!comparable)}
            label="The first charge covers a full period at this rate, without fees, a promotion or other adjustments." />
          <Button label="Save confirmed rate" disabled={!valid || !attested} onPress={() => {
            if (valid && attested) void run({ action: 'create', id: randomUUID(), plan, confirmedCents: cents, firstChargeOn: day, comparable }, false);
          }} />
        </> : <ErrorNotice message="This private subscription is no longer available." />}
  </BillDialog>;
}
