import { useEffect, useId, useRef, useState } from 'react';
import { Keyboard, Platform, Text, View, type TextInput } from 'react-native';
import {
  budgetMonthRange, formatBudgetAmount, formatFullDate, formatMoney, irregularBudgetTarget, parseBudgetAmount,
  planIrregularBudgetRefill, type BudgetIrregularTargetRow, type IrregularBudgetFundingCheck,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field } from '../ui';
import { BudgetDialog } from './BudgetDialog';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

type RefillReview = NonNullable<ReturnType<typeof planIrregularBudgetRefill>>;

export function BudgetRefillCalculator({
  target, today, latest, visible, ready, close,
}: {
  target: BudgetIrregularTargetRow;
  today: string;
  latest?: IrregularBudgetFundingCheck;
  visible: boolean;
  ready: boolean;
  close: () => void;
}) {
  const deadline = target.due_date ?? budgetMonthRange(target.due_month).end;
  const basis = JSON.stringify([
    target.id, target.updated_at, target.start_month, deadline, target.target_cents, today, latest?.id,
  ]);
  const prefilled = latest?.recorded_on === today &&
    latest.target_due_on === deadline && latest.target_cents === target.target_cents
    ? formatBudgetAmount(latest.balance_cents) : '';
  const [openedBasis, setOpenedBasis] = useState(basis);
  const [held, setHeld] = useState(prefilled);
  const [available, setAvailable] = useState('');
  const [limit, setLimit] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [review, setReview] = useState<RefillReview | null>(null);
  const heldField = useRef<TextInput>(null);
  const reviewHeading = useRef<Text>(null);
  const heldId = useId();
  const reviewId = useId();
  const changed = openedBasis !== basis;
  const expired = deadline < today;
  const hasLaterMonths = today.slice(0, 7) < target.due_month.slice(0, 7);
  const editable = visible && ready && !changed && !expired;

  useEffect(() => {
    if (!visible) setReview(null);
  }, [visible]);

  const readCents = (value: string) => parseBudgetAmount(decimalKeyboardAmount(value, Platform.OS) ?? '');
  const heldCents = readCents(held);
  const availableCents = available.trim() ? readCents(available) : 0;
  const limitCents = limit.trim() ? readCents(limit) : null;
  const limitInvalid = Boolean(limit.trim()) && limitCents === null;

  function startAgain() {
    setOpenedBasis(basis);
    setHeld(prefilled);
    setAvailable('');
    setLimit('');
    setAttempted(false);
    setReview(null);
  }

  function reviewRefill() {
    if (!editable) return;
    setAttempted(true);
    if (heldCents === null || availableCents === null || limitInvalid) return;
    const next = planIrregularBudgetRefill(irregularBudgetTarget(target), {
      today, heldCents, availableNowCents: availableCents, monthlyLimitCents: limitCents,
    });
    if (!next) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setReview(next);
  }

  const result = editable ? review : null;
  const showInputs = editable && !result;
  return (
    <BudgetDialog title="Refill calculator" headingLevel={2} subtitle={`Target ${formatMoney(target.target_cents)} by ${formatFullDate(deadline)}`}
      visible={visible} close={close} focusTarget={result ? reviewHeading : showInputs ? heldField : undefined}
      focusTargetId={result ? reviewId : showInputs ? heldId : undefined} focusKey={result ? 'review' : 'amounts'}>
      {expired ? <ErrorNotice message="This target’s deadline has passed." />
        : !ready ? <Text accessibilityLiveRegion="polite" className={detail}>Checking the current target and funding checks…</Text>
          : changed ? (
        <View className="gap-2">
          <ErrorNotice message="The target, funding check or reporting day changed. Review the current amounts again." />
          <Button label="Start again" variant="secondary" onPress={startAgain} />
        </View>
      ) : null}
      {showInputs ? (
        <>
          <Text className={detail}>Estimate personal set-asides using the cash you choose. The calculator leaves your Budget and funding checks as saved.</Text>
          <Field ref={heldField} nativeID={heldId} label="Total currently set aside (USD)" value={held} onChangeText={setHeld}
            description={prefilled ? 'Prefilled from today’s check. Update this total if the balance has changed.' : 'Enter what you still hold after any withdrawals. Enter 0 if nothing is set aside.'}
            keyboardType="decimal-pad" maxLength={20} editable={editable}
            error={attempted && heldCents === null ? 'Enter a USD amount in whole cents.' : undefined} />
          <Field label="Additional cash available today (optional)" value={available} onChangeText={setAvailable}
            description="Enter money outside the total already set aside."
            keyboardType="decimal-pad" maxLength={20} editable={editable}
            error={attempted && availableCents === null ? 'Enter a USD amount in whole cents.' : undefined}
            onSubmitEditing={hasLaterMonths ? undefined : reviewRefill} returnKeyType={hasLaterMonths ? undefined : 'done'} />
          {hasLaterMonths ? <Field label="Later monthly limit (optional)" value={limit} onChangeText={setLimit}
            description="Enter the most you can set aside in a later month. Leave blank to see the amounts needed to reach the target."
            keyboardType="decimal-pad" maxLength={20} editable={editable}
            error={attempted && limitInvalid ? 'Enter a USD amount in whole cents.' : undefined}
            onSubmitEditing={reviewRefill} returnKeyType="done" submitBehavior="submit" /> : null}
          <Button label="Review refill" onPress={reviewRefill} disabled={!editable} className="self-start" />
        </>
      ) : null}
      {result ? (
        <>
          <Text ref={reviewHeading} nativeID={reviewId} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>Refill review</Text>
          <Text className={detail}>{formatMoney(result.gapCents)} left before this refill.</Text>
          <View className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
            <Text className={heading}>Suggested today · {formatFullDate(today)}</Text>
            <Text className={detail}>Set aside {formatMoney(result.todayCents)}.</Text>
            {result.unusedNowCents > 0 ? <Text className={detail}>{formatMoney(result.unusedNowCents)} of today’s cash stays available.</Text> : null}
          </View>
          {result.installments.length ? (
            <View className="gap-2">
              <Text accessibilityRole="header" aria-level={4} className={heading}>Later set-asides</Text>
              {result.installments.map(({ date, cents }) => (
                <View key={date} className="flex-row flex-wrap items-baseline justify-between gap-x-3 border-t border-ink-200 py-2 dark:border-ink-800">
                  <Text className={detail}>{formatFullDate(date)}</Text>
                  <Text className={heading}>{formatMoney(cents)}</Text>
                </View>
              ))}
            </View>
          ) : null}
          <Text className={heading}>{result.gapCents === 0 ? 'You already have the target amount set aside.'
            : result.shortfallCents > 0 ? `${formatMoney(result.shortfallCents)} still needed by ${formatFullDate(result.deadline)}.`
              : 'These amounts cover the target.'}</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Done" onPress={close} />
            <Button label="Edit amounts" variant="secondary" onPress={() => setReview(null)} />
          </View>
        </>
      ) : null}
    </BudgetDialog>
  );
}
