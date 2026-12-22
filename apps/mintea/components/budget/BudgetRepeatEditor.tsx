import { useId, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  applyIrregularBudgetRepeatChange,
  formatBudgetAmount,
  irregularBudgetTarget,
  IRREGULAR_REPEAT_CADENCES,
  parseBudgetAmount,
  queryKeys,
  type BudgetIrregularTargetRow,
  type MinteaClient,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field } from '../ui';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';
import { BudgetRepeatCycles } from './BudgetRepeatCycles';

type RepeatCycle = BudgetIrregularTargetRow & {
  series_id: NonNullable<BudgetIrregularTargetRow['series_id']>;
  repeat_cadence: NonNullable<BudgetIrregularTargetRow['repeat_cadence']>;
  cycle_number: NonNullable<BudgetIrregularTargetRow['cycle_number']>;
};

export function isRepeatCycle(target: BudgetIrregularTargetRow): target is RepeatCycle {
  return target.series_id != null && target.repeat_cadence != null && target.cycle_number != null;
}

type Review = { cycles: RepeatCycle[]; targetCents?: number };

export function BudgetRepeatEditor({
  client, householdId, categoryName, target, targets, currentMonth, eligible, close, applied,
}: {
  client: MinteaClient;
  householdId: string;
  categoryName: string;
  target: RepeatCycle;
  targets: readonly BudgetIrregularTargetRow[];
  currentMonth: string;
  eligible: boolean;
  close: () => void;
  applied: (message: string) => void;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const series = targets.filter(isRepeatCycle).filter((cycle) => cycle.series_id === target.series_id)
    .sort((a, b) => a.cycle_number - b.cycle_number);
  const future = series.filter((cycle) => cycle.start_month > currentMonth);
  const [amount, setAmount] = useState(future[0] ? formatBudgetAmount(future[0].target_cents) : '');
  const [attempted, setAttempted] = useState(false);
  const [review, setReview] = useState<Review>();
  const [returnTo, setReturnTo] = useState<'amount' | 'stop' | null>(null);
  const amountInput = useRef<TextInput>(null);
  const stopTrigger = useRef<View>(null);
  const reviewIntro = useRef<Text>(null);
  const amountId = useId();
  const reviewId = useId();
  const targetCents = parseBudgetAmount(decimalKeyboardAmount(amount, Platform.OS) ?? '');
  const validAmount = targetCents !== null && targetCents > 0 && future.every((cycle) => cycle.opening_cents <= targetCents);
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.budgetIrregularTargets(householdId) });
  const change = useMutation({
    mutationFn: (pending: Review) => {
      requireCalendar();
      return applyIrregularBudgetRepeatChange(
        client, { householdId, seriesId: target.series_id }, pending.cycles, pending.targetCents,
      );
    },
    onSuccess: async (_, pending) => {
      await refresh();
      applied(pending.targetCents === undefined ? 'Future target cycles stopped.' : 'Future target amounts updated.');
      close();
    },
    onError: async () => {
      await refresh();
      setReview(undefined);
    },
  });
  const cadence = IRREGULAR_REPEAT_CADENCES[target.repeat_cadence].label;
  const stopping = review?.targetCents === undefined;
  const editingAmount = returnTo === 'amount' && eligible && future.length > 0;

  function reviewAmount() {
    if (change.isPending || !eligible || !future.length) return;
    setAttempted(true);
    if (!validAmount) { amountInput.current?.focus(); return; }
    change.reset();
    setReturnTo('amount');
    setReview({ cycles: future, targetCents });
  }

  return (
    <BudgetDialog title={review ? (stopping ? 'Review stopping this repeat' : 'Review new expense totals') : `${cadence} target`}
      headingLevel={2} subtitle={categoryName} close={close} busy={change.isPending}
      focusTarget={review ? reviewIntro : editingAmount ? amountInput : returnTo === 'stop' ? stopTrigger : undefined}
      focusTargetId={review ? reviewId : editingAmount ? amountId : undefined}>
      {review ? (
        <>
          <Text ref={reviewIntro} nativeID={reviewId} tabIndex={-1} className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {stopping
              ? 'Remove these future cycles from Budget. Cycles that have begun stay on your plan.'
              : 'Apply the new expense total to these future cycles. Cycles that have begun keep their amounts.'}
          </Text>
          <BudgetRepeatCycles stopping={stopping} cycles={review.cycles.map((cycle) => ({
            number: cycle.cycle_number,
            schedule: { ...irregularBudgetTarget(cycle), targetCents: review.targetCents ?? cycle.target_cents },
          }))} />
          <View className="flex-row flex-wrap gap-2">
            <Button label={stopping ? 'Stop future cycles' : 'Save future amounts'} variant={stopping ? 'danger' : 'primary'}
              loading={change.isPending} disabled={!stopping && !eligible} onPress={() => change.mutate(review)} />
            <Button label="Back" variant="ghost" disabled={change.isPending} onPress={() => setReview(undefined)} />
          </View>
        </>
      ) : (
        <>
          {series.length ? (
            <BudgetRepeatCycles cycles={series.map((cycle) => ({
              number: cycle.cycle_number,
              schedule: irregularBudgetTarget(cycle),
              status: cycle.start_month > currentMonth ? 'Upcoming' : cycle.due_month < currentMonth ? 'Past' : 'Started',
            }))} />
          ) : null}
          {future.length ? (
            <>
              {eligible ? (
                <Field ref={amountInput} nativeID={amountId} label="New expense total per future cycle (USD)" value={amount} onChangeText={setAmount}
                  keyboardType="decimal-pad" maxLength={20} returnKeyType="done" onSubmitEditing={reviewAmount}
                  {...(Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const })} />
              ) : (
                <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                  Include this expense category in Budget to change its future amounts.
                </Text>
              )}
              {eligible && attempted && !validAmount ? (
                <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">
                  Enter a positive total at least as high as any amount already set aside.
                </Text>
              ) : null}
              <View className="flex-row flex-wrap gap-2">
                {eligible ? <Button label="Review new amounts" onPress={reviewAmount} /> : null}
                <Button ref={stopTrigger} label="Review stopping repeat" variant="ghost" onPress={() => {
                  change.reset();
                  setReturnTo('stop');
                  setReview({ cycles: future });
                }} />
              </View>
            </>
          ) : (
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">There are no upcoming cycles to change or stop.</Text>
          )}
        </>
      )}
      {change.error ? <ErrorNotice message={change.error.message} /> : null}
    </BudgetDialog>
  );
}
