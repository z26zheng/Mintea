import { useRef, useState, type Ref } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Text, View, type TextInput } from 'react-native';
import {
  PLAN_CURRENCY, estimateSavingsGoal, formatBudgetAmount, formatFullDate, formatMoney, isCashFlowDate, reviewSavingsDeadline, savingsGoalForProjection,
  type EditableSavingsGoal, type SavingsEstimateChange,
} from '@mintea/core';

import { DateInput } from '../DateInput';
import { BudgetDialog } from '../budget/BudgetDialog';
import { Button, ErrorNotice, Money } from '../ui';
import { MoneyField, readPlanMoney } from './fields';
import { useInlineFocus } from '../../lib/useInlineFocus';

const HEADING = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const PANEL = 'min-w-0 gap-1.5 rounded-xl border border-ink-200 p-3 dark:border-ink-800 sm:flex-1';

type Review = NonNullable<ReturnType<typeof reviewSavingsDeadline>>;

export const SAVINGS_DEADLINE_LABELS: Record<Review['status'], string> = {
  complete: 'Goal reached',
  past: 'Target date passed',
  'due-today': 'Due today',
  'before-first': 'Before the first month-end contribution',
  behind: 'Behind at the current rate',
  'on-track': 'On track at the current rate',
};

function DeadlineComparison({ monthlyCents, date, review, headingRef, onUseMonthlyAmount }: {
  monthlyCents: number; date: string; review: Review; headingRef: Ref<Text>; onUseMonthlyAmount?: () => void;
}) {
  const { status, remainingCents, contributionCount, firstContributionDate, lastContributionDate,
    savedByDeadlineCents, monthlyRequiredCents, shortfallCents } = review;
  const currency = PLAN_CURRENCY;
  const deadline = formatFullDate(date);
  const amountLabel = status === 'due-today' ? 'needed today'
    : status === 'before-first' ? `needed by ${deadline}` : 'still to save';
  const comparePlans = status === 'on-track' || status === 'behind';
  return (
    <View className="gap-3">
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
        <Text ref={headingRef} tabIndex={-1} accessibilityRole="header" aria-level={3} className={HEADING}>{SAVINGS_DEADLINE_LABELS[status]}</Text>
        <View className="flex-row flex-wrap items-baseline gap-x-2 gap-y-1">
          <Money currency={currency} cents={remainingCents} size="lg" />
          <Text className={DETAIL}>{amountLabel}</Text>
        </View>
      </View>
      {status === 'past' ? (
        <Text className={DETAIL}>Choose a new target date to compare how much you’d need to save from today.</Text>
      ) : null}
      {(status === 'due-today' || status === 'before-first') && firstContributionDate ? (
        <Text className={DETAIL}>The first month-end in the estimate is {formatFullDate(firstContributionDate)}.</Text>
      ) : null}
      {comparePlans ? (
        <>
          <View className="gap-2 sm:flex-row">
            <View className={PANEL}>
              <Text accessibilityRole="header" aria-level={4} className={HEADING}>Monthly estimate</Text>
              <Text className={DETAIL}>{monthlyCents > 0
                ? `${formatMoney(monthlyCents, { currency })} per month`
                : 'No monthly contribution set'}</Text>
              {savedByDeadlineCents !== null ? (
                <Text className={DETAIL}>{formatMoney(savedByDeadlineCents, { currency })} estimated by {deadline}</Text>
              ) : null}
            </View>
            {monthlyRequiredCents !== null ? (
              <View className={PANEL}>
                <Text accessibilityRole="header" aria-level={4} className={HEADING}>To reach the target</Text>
                <View className="flex-row flex-wrap items-baseline gap-x-1.5">
                  <Money currency={currency} cents={monthlyRequiredCents} size="lg" />
                  <Text className={DETAIL}>per month until funded</Text>
                </View>
                {onUseMonthlyAmount ? <Button label="Use this monthly amount" variant="secondary"
                  className="self-start" onPress={onUseMonthlyAmount} /> : null}
              </View>
            ) : null}
          </View>
          {shortfallCents && shortfallCents > 0 ? (
            <Text className={DETAIL}>At this monthly amount, set aside an extra {formatMoney(shortfallCents, { currency })} by {deadline}.</Text>
          ) : null}
          {firstContributionDate && lastContributionDate ? (
            <Text className={DETAIL}>
              {contributionCount === 1
                ? `One month-end contribution fits, on ${formatFullDate(firstContributionDate)}.`
                : `${contributionCount} month-end contributions fit, from ${formatFullDate(firstContributionDate)} through ${formatFullDate(lastContributionDate)}.`}
            </Text>
          ) : null}
        </>
      ) : null}
    </View>
  );
}

function basis(goal: EditableSavingsGoal) {
  const projected = savingsGoalForProjection(goal, goal.funding);
  return JSON.stringify([goal.id, goal.revision, goal.targetDate, goal.name, goal.targetCents, goal.monthlyCents,
    projected?.savedCents, goal.funding?.accountId, goal.funding?.status]);
}

export function SavingsDeadlineDialog({ goal, today, saving, visible = true, onClose, onSave }: {
  goal: EditableSavingsGoal;
  today: string;
  saving: boolean;
  visible?: boolean;
  onClose: () => void;
  onSave: (goal: EditableSavingsGoal, change: SavingsEstimateChange) => Promise<unknown>;
}) {
  const submitting = useRef(false);
  const dateInput = useRef<TextInput>(null);
  const monthlyInput = useRef<TextInput>(null);
  const summary = useRef<Text>(null);
  const reviewFocus = useInlineFocus<'estimate'>();
  const action = useRef<View>(null);
  const [date, setDate] = useState(goal.targetDate ?? '');
  const [amount, setAmount] = useState(() => formatBudgetAmount(goal.monthlyCents));
  const month = today.slice(0, 7);
  const [opened, setOpened] = useState(() => ({ basis: basis(goal), month, date: goal.targetDate, monthlyCents: goal.monthlyCents }));
  const [attempted, setAttempted] = useState(false);
  const [error, setError] = useState<string>();
  const normalizedDate = date.trim() || null;
  const validDate = normalizedDate === null || isCashFlowDate(normalizedDate);
  const monthlyCents = amount.trim() ? readPlanMoney(amount) : 0;
  const changed = opened.month !== month || opened.basis !== basis(goal);
  const dateDiffers = normalizedDate !== goal.targetDate;
  const amountDiffers = monthlyCents !== goal.monthlyCents;
  const differs = dateDiffers || amountDiffers;
  const projected = savingsGoalForProjection(goal, goal.funding);
  const review = validDate && normalizedDate && projected && monthlyCents !== null
    ? reviewSavingsDeadline({ ...projected, monthlyCents }, today, normalizedDate) : null;
  const completionDate = !normalizedDate && projected && projected.savedCents < projected.targetCents && monthlyCents !== null
    ? estimateSavingsGoal({ ...projected, monthlyCents }, today).completionDate : null;
  const required = review?.monthlyRequiredCents;
  const saveLabel = dateDiffers && amountDiffers
    ? normalizedDate === null ? 'Clear date and save monthly estimate' : 'Save date and monthly estimate'
    : amountDiffers ? 'Save monthly estimate' : normalizedDate === null ? 'Save without a target date' : 'Save target date';

  function reviewInputs() {
    setAttempted(true);
    if (!validDate) { dateInput.current?.focus(); return; }
    if (monthlyCents === null) { monthlyInput.current?.focus(); return; }
    const target = summary.current ?? (differs && !changed ? action.current : null);
    if (Platform.OS === 'web') target?.focus();
    else {
      Keyboard.dismiss();
      if (target) AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    }
  }

  async function save() {
    if (!visible || saving || submitting.current || changed || !differs) return;
    setAttempted(true);
    if (!validDate) { dateInput.current?.focus(); return; }
    if (monthlyCents === null) { monthlyInput.current?.focus(); return; }
    submitting.current = true;
    setError(undefined);
    try {
      await onSave(goal, { targetDate: normalizedDate, monthlyCents });
      onClose();
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Couldn’t save the goal estimate. Try again.');
    } finally {
      submitting.current = false;
    }
  }

  return (
    <BudgetDialog visible={visible} title="Plan by date" headingLevel={2} subtitle={goal.name} close={() => { if (!submitting.current) onClose(); }}
      busy={saving}>
      <Text className={DETAIL}>
        Try a date or monthly amount. The estimate starts at the end of next month and assumes no interest.
      </Text>
      <View className="gap-3 sm:flex-row">
        <View className="min-w-0 sm:flex-1">
          <DateInput ref={dateInput} label="Target date" value={date} today={today} optional editable={!saving}
            returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => monthlyInput.current?.focus()}
            onChange={(next) => { setDate(next); setError(undefined); }}
            error={attempted && !validDate ? 'Enter a valid date as YYYY-MM-DD.' : undefined} />
        </View>
        <MoneyField ref={monthlyInput} label="Monthly amount for estimate (USD)" value={amount} editable={!saving}
          onChange={(next) => { setAmount(next); setError(undefined); }} returnKeyType="done" onSubmitEditing={reviewInputs}
          error={attempted && monthlyCents === null ? 'Enter a dollar amount with up to two decimals.' : undefined} />
      </View>
      <Text className={DETAIL}>The monthly amount is for planning. Record actual contributions separately.</Text>
      {changed ? (
        <View className="items-start gap-2">
          <ErrorNotice message="The goal or reporting month changed. Review the updated estimate before saving." />
          <Button label="Review updated goal" variant="secondary" disabled={saving} onPress={() => {
            if (normalizedDate === opened.date) setDate(goal.targetDate ?? '');
            if (monthlyCents === opened.monthlyCents || !projected) setAmount(formatBudgetAmount(goal.monthlyCents));
            setOpened({ basis: basis(goal), month, date: goal.targetDate, monthlyCents: goal.monthlyCents });
            setError(undefined);
            dateInput.current?.focus();
          }} />
        </View>
      ) : null}
      {review && normalizedDate && monthlyCents !== null ? (
        <DeadlineComparison monthlyCents={monthlyCents} date={normalizedDate} review={review} headingRef={reviewFocus.target('estimate', summary)}
          onUseMonthlyAmount={!saving && !changed && required != null && monthlyCents !== required
            ? () => { reviewFocus.request('estimate'); setAmount(formatBudgetAmount(required)); setError(undefined); } : undefined} />
      ) : completionDate ? (
        <Text ref={reviewFocus.target('estimate', summary)} tabIndex={-1} accessibilityRole="header" aria-level={3}
          accessibilityLiveRegion="polite" className={HEADING}>Estimated completion {formatFullDate(completionDate)}</Text>
      ) : normalizedDate && !projected ? (
        <Text className={DETAIL}>Verify the linked account balance in Savings before comparing contributions.</Text>
      ) : null}
      {error ? <ErrorNotice message={error} /> : null}
      <View className="flex-row flex-wrap items-center gap-2">
        <Button ref={action} label={saveLabel}
          loading={saving} disabled={changed || !differs} onPress={() => { void save(); }} />
        {date ? <Button label="Clear date" variant="ghost" disabled={saving} onPress={() => { setDate(''); setError(undefined); dateInput.current?.focus(); }} /> : null}
        <Button label="Cancel" variant="ghost" disabled={saving} onPress={() => { if (!submitting.current) onClose(); }} />
      </View>
    </BudgetDialog>
  );
}
