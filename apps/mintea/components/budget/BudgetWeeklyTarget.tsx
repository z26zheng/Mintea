import { useId, useRef, useState } from 'react';
import { Keyboard, Platform, Text, TextInput, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  formatMoney, parseBudgetAmount, queryKeys, type MinteaClient,
} from '@mintea/core';
import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field, Money } from '../ui';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from './BudgetDialog';
import { budgetMonthLabel } from './BudgetMonthNavigation';
import { applyReviewedWeeklyTarget, budgetWeekLabel, fetchReviewedWeeklyTarget, type ReviewedWeeklyTarget } from './weeklyBudgetReview';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';

export function BudgetWeeklyTarget({ client, householdId, viewerId, month, weekStart, weekEnd, canApply, close, applied }: {
  client: MinteaClient;
  householdId: string;
  viewerId: string;
  month: string;
  weekStart: string;
  weekEnd: string;
  canApply: boolean;
  close: () => void;
  applied: (message: string) => void;
}) {
  const [draft, setDraft] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [approved, setApproved] = useState<ReviewedWeeklyTarget | null>(null);
  const [updated, setUpdated] = useState(false);
  const weeklyInput = useRef<TextInput>(null);
  const reviewTitle = useRef<Text>(null);
  const weeklyId = useId();
  const reviewId = useId();
  const submitting = useRef(false);
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const weekly = parseBudgetAmount(decimalKeyboardAmount(draft, Platform.OS) ?? '');
  const reviewed = approved?.preview ?? null;
  const unchanged = reviewed !== null && reviewed.proposal.capCents === reviewed.capCents;
  const refreshPlan = () => Promise.all([
    queryKeys.budgetMonthCap(householdId, month), queryKeys.budgetPlans(month), queryKeys.budgetSpending(month),
    queryKeys.budgetIrregularTargets(householdId), queryKeys.categoryTree,
  ].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
  const prepare = useMutation({
    networkMode: 'always',
    mutationFn: (amount: number) => {
      requireCalendar();
      return fetchReviewedWeeklyTarget(client, { householdId, viewerId }, month, weekStart, amount);
    },
    onSuccess: (fresh) => { setApproved(fresh); setUpdated(false); },
    onSettled: () => { submitting.current = false; },
  });
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (review: ReviewedWeeklyTarget) => {
      requireCalendar();
      return applyReviewedWeeklyTarget(client, { householdId, viewerId }, review);
    },
    onSuccess: async (changed) => {
      if (changed) {
        setApproved(changed);
        setUpdated(true);
        void refreshPlan();
        return;
      }
      await refreshPlan();
      applied('Monthly cap saved from your weekly target.');
      close();
    },
    onError: (error) => {
      if ('code' in error && error.code === '40001') {
        setApproved(null);
        void refreshPlan();
      }
    },
    onSettled: () => { submitting.current = false; },
  });

  function review() {
    setAttempted(true);
    if (weekly === null) { weeklyInput.current?.focus(); return; }
    if (!canApply || submitting.current) return;
    submitting.current = true;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    save.reset();
    prepare.mutate(weekly);
  }

  function apply() {
    if (!approved || !canApply || unchanged || submitting.current) return;
    submitting.current = true;
    save.mutate(approved);
  }

  return (
    <BudgetDialog title={reviewed ? 'Review monthly cap' : 'Plan from a weekly target'} headingLevel={2}
      focusTarget={reviewed ? reviewTitle : weeklyInput} focusTargetId={reviewed ? reviewId : weeklyId}
      focusKey={approved?.revision} subtitle={budgetMonthLabel(month)} close={close} busy={prepare.isPending || save.isPending}>
      {!reviewed ? (
        <>
          <Field ref={weeklyInput} nativeID={weeklyId} label="Weekly target (USD)" description="Flexible spending for seven days." value={draft} placeholder="0.00"
            onChangeText={(value) => { setDraft(value); setAttempted(false); prepare.reset(); save.reset(); }}
            editable={!prepare.isPending && !save.isPending} keyboardType="decimal-pad"
            {...(Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const })}
            onSubmitEditing={review} returnKeyType="done"
            {...(attempted && weekly === null ? { error: 'Enter an amount with up to two decimal places.' } : {})} />
          {prepare.error || save.error ? <ErrorNotice message={(prepare.error ?? save.error)!.message} /> : null}
          <Text className={muted}>Review for {budgetWeekLabel(weekStart, weekEnd)}. The cap applies to all of {budgetMonthLabel(month)}.</Text>
          <Button label={prepare.isPending ? 'Checking latest plan…' : 'Review monthly cap'} disabled={!canApply || save.isPending}
            loading={prepare.isPending} onPress={review} />
        </>
      ) : (
        <>
          {updated ? <Text accessibilityRole="alert" className="rounded-xl bg-amber-50 p-3 text-sm leading-5 text-ink-800 dark:bg-amber-950 dark:text-ink-100">
            {unchanged ? 'The plan changed during review. The latest monthly cap already matches this target.'
              : 'The budget was refreshed. Review the latest amounts before saving.'}
          </Text> : null}
          <View className="gap-2 rounded-2xl bg-mint-50 p-4 dark:bg-mint-950">
            <Text ref={reviewTitle} nativeID={reviewId} tabIndex={-1} accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-mint-900 dark:text-mint-100">
              Flexible allowance · {budgetWeekLabel(reviewed.week.start, reviewed.week.end)}
            </Text>
            <Money cents={reviewed.week.allowanceCents} size="lg" />
            <Text className={muted}>{reviewed.limiter === 'categories' && reviewed.flexiblePlannedCents !== null
              ? `Flexible category limits total ${formatMoney(reviewed.flexiblePlannedCents)} for the month. Raise them in Budget → Plan → Categories to increase this allowance.`
              : reviewed.limiter === 'both'
                ? 'The monthly cap and flexible category limits allow the same amount. Review both to raise this allowance.'
                : `The cap leaves ${formatMoney(reviewed.flexibleLimitCents)} for flexible spending for the month after fixed and irregular costs. Adjust the weekly target to change the cap.`}</Text>
            {reviewed.week.days < 7 ? <Text className={muted}>This week includes {reviewed.week.days} {reviewed.week.days === 1 ? 'day' : 'days'} in this month.</Text> : null}
          </View>
          <View className="gap-2 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
            <AmountLine label="Entered weekly target · 7 days" cents={reviewed.weeklyCents} />
            <AmountLine label={`Flexible target · ${reviewed.proposal.monthDays} days`} cents={reviewed.proposal.flexibleCents} />
            {reviewed.proposal.fixedCents > 0 ? <AmountLine label="Fixed commitments" cents={reviewed.proposal.fixedCents} /> : null}
            {reviewed.proposal.irregularCents > 0 ? <AmountLine label="Irregular commitments" cents={reviewed.proposal.irregularCents} /> : null}
            <View className="mt-1 gap-2 border-t border-ink-200 pt-3 dark:border-ink-800">
              {!unchanged && reviewed.capCents !== null ? <AmountLine label="Current cap" cents={reviewed.capCents} /> : null}
              <AmountLine label={unchanged ? 'Monthly cap · already set' : 'New shared monthly cap'} cents={reviewed.proposal.capCents} total />
            </View>
          </View>
          {save.error ? <ErrorNotice message={save.error.message} /> : null}
          <View className="flex-row flex-wrap gap-2">
            {!unchanged ? <Button label={save.isPending ? 'Checking latest plan…' : 'Save monthly cap'} onPress={apply}
              loading={save.isPending} disabled={!canApply} /> : null}
            <Button label="Edit target" variant="ghost" disabled={save.isPending} onPress={() => { setApproved(null); setUpdated(false); save.reset(); }} />
          </View>
        </>
      )}
    </BudgetDialog>
  );
}

function AmountLine({ label, cents, total }: { label: string; cents: number; total?: boolean }) {
  return (
    <View className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
      <Text className={total ? 'text-sm font-semibold text-ink-900 dark:text-ink-50' : muted}>{label}</Text>
      <Money cents={cents} size={total ? 'lg' : 'sm'} />
    </View>
  );
}
