import { useId, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { Keyboard, Platform, Pressable, Text, TextInput, View } from 'react-native';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  budgetMonth,
  createIrregularBudgetRepeat,
  deleteIrregularBudgetTarget,
  describeIrregularBudget,
  formatBudgetAmount,
  formatMoney,
  formatMonthLabel,
  IRREGULAR_REPEAT_CADENCES,
  IRREGULAR_REPEAT_COUNTS,
  parseBudgetAmount,
  planIrregularBudgetRepeat,
  queryKeys,
  saveIrregularBudgetTarget,
  shiftBudgetMonth,
  type BudgetIrregularCadence,
  type BudgetIrregularTargetRow,
  type CategoryRow,
  type IrregularBudgetSchedule,
  type MinteaClient,
} from '@mintea/core';

import { decimalFormAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field } from '../ui';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { DraftReviewDialog, hasBudgetAmountDraft } from './BudgetLimitDialog';
import { BudgetRepeatCycles } from './BudgetRepeatCycles';
import { budgetFundingLabel } from './budgetFundingLabel';

type Cadence = 'once' | BudgetIrregularCadence;
type RepeatReview = Parameters<typeof createIrregularBudgetRepeat>[2];
const CADENCES: { value: Cadence; label: string }[] = [
  { value: 'once', label: 'Once' },
  { value: 'quarterly', label: IRREGULAR_REPEAT_CADENCES.quarterly.label },
  { value: 'half-yearly', label: IRREGULAR_REPEAT_CADENCES['half-yearly'].label },
  { value: 'annual', label: IRREGULAR_REPEAT_CADENCES.annual.label },
];
const COUNTS = IRREGULAR_REPEAT_COUNTS.map((count) => ({ value: String(count), label: String(count) }));

export function BudgetIrregularEditor({
  client, householdId, category, month, newScheduleMonth = month, currentMonth, target, eligible, close, applied, editMonthly, visible, onDismiss,
}: {
  client: MinteaClient;
  householdId: string;
  category: CategoryRow;
  month: string;
  newScheduleMonth?: string;
  currentMonth: string;
  target?: BudgetIrregularTargetRow;
  eligible: boolean;
  close: () => void;
  applied: (message: string) => void;
  editMonthly: () => void;
  visible?: boolean;
  onDismiss?: () => void;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const [amount, setAmount] = useState(target ? formatBudgetAmount(target.target_cents) : '');
  const [opening, setOpening] = useState(target?.opening_cents ? formatBudgetAmount(target.opening_cents) : '');
  const initialStart = (target?.start_month ?? newScheduleMonth).slice(0, 7);
  const [start, setStart] = useState(initialStart);
  const defaultDue = newScheduleMonth > '9999-07-01' ? '9999-12-01' : shiftBudgetMonth(newScheduleMonth, 5);
  const initialDue = (target?.due_month ?? defaultDue).slice(0, 7);
  const [due, setDue] = useState(initialDue);
  const [dueEdited, setDueEdited] = useState(false);
  const [cadence, setCadence] = useState<Cadence>('once');
  const [count, setCount] = useState('3');
  const [review, setReview] = useState<RepeatReview>();
  const [confirming, setConfirming] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const expenseInput = useRef<TextInput>(null);
  const reviewIntro = useRef<Text>(null);
  const removeIntro = useRef<Text>(null);
  const expenseId = useId();
  const reviewId = useId();
  const removeId = useId();
  const openingInput = useRef<TextInput>(null);
  const startInput = useRef<TextInput>(null);
  const dueInput = useRef<TextInput>(null);
  const targetCents = parseBudgetAmount(decimalFormAmount(amount) ?? '');
  const openingCents = opening.trim() ? parseBudgetAmount(decimalFormAmount(opening) ?? '') : 0;
  const dirty = hasBudgetAmountDraft(amount, targetCents, target?.target_cents) ||
    openingCents !== (target?.opening_cents ?? 0) || start !== initialStart || due !== initialDue || cadence !== 'once';
  const expenseError = targetCents === null || targetCents <= 0 ? 'Enter an expense amount above zero.' : undefined;
  const openingError = openingCents === null ? 'Enter an amount with up to two decimal places.'
    : targetCents !== null && openingCents > targetCents ? 'Enter no more than the expense total.' : undefined;
  const startError = !validMonth(start) ? 'Enter a start month as YYYY-MM.' : undefined;
  const dueError = !validMonth(due) ? 'Enter a due month as YYYY-MM.'
    : !startError && due < start ? 'Choose the start month or a later month.'
      : target?.due_date && due !== target.due_month.slice(0, 7) ? 'Clear the exact due date in target details before changing the due month.' : undefined;
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.budgetIrregularTargets(householdId) });

  let input: IrregularBudgetSchedule | undefined;
  let preview: ReturnType<typeof describeIrregularBudget> | undefined;
  if (targetCents !== null && openingCents !== null && start.length === 7 && due.length === 7) {
    try {
      const draft = {
        startMonth: budgetMonth(start), dueMonth: budgetMonth(due),
        targetCents, openingCents,
      };
      preview = describeIrregularBudget(draft);
      input = draft;
    } catch {
      // Keep partial dates and amounts editable until the form is submitted.
    }
  }

  let repeatError: string | undefined;
  if (input && cadence !== 'once') {
    try {
      if (input.startMonth < currentMonth) throw new Error('Choose a start month in the current month or later.');
      planIrregularBudgetRepeat(input, cadence, Number(count));
    } catch (error) {
      repeatError = (error as Error).message;
    }
  }

  function suggestDue(nextStart: string, nextCadence: Cadence) {
    if (dueEdited || !validMonth(nextStart)) return;
    const steps = nextCadence === 'once' ? 6 : IRREGULAR_REPEAT_CADENCES[nextCadence].months;
    const nextDue = shiftBudgetMonth(budgetMonth(nextStart), Math.min(steps, 6) - 1);
    setDue(validMonth(nextDue.slice(0, 7)) ? nextDue.slice(0, 7) : '9999-12');
  }

  const repeat = useMutation({
    mutationFn: (pending: RepeatReview) => {
      requireCalendar();
      return createIrregularBudgetRepeat(client, { householdId, categoryId: category.id }, pending);
    },
    onSuccess: async () => {
      await refresh();
      applied('Repeating target saved.');
      close();
    },
    onError: refresh,
  });
  const save = useMutation({
    mutationFn: (draft: IrregularBudgetSchedule) => {
      requireCalendar();
      return saveIrregularBudgetTarget(client, { householdId, categoryId: category.id }, draft, target);
    },
    onSuccess: async () => {
      await refresh();
      applied('Irregular target saved.');
      close();
    },
    onError: refresh,
  });
  const remove = useMutation({
    mutationFn: (row: BudgetIrregularTargetRow) => {
      requireCalendar();
      return deleteIrregularBudgetTarget(client, row);
    },
    onSuccess: async () => {
      await refresh();
      applied('Irregular target removed.');
      close();
    },
    onError: refresh,
  });
  const busy = save.isPending || remove.isPending || repeat.isPending;

  function submit() {
    if (!eligible || busy) return;
    setAttempted(true);
    if (expenseError) expenseInput.current?.focus();
    else if (openingError) openingInput.current?.focus();
    else if (startError) startInput.current?.focus();
    else if (dueError || !input) dueInput.current?.focus();
    if (!input || dueError || repeatError) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    if (cadence === 'once') save.mutate(input);
    else setReview({ requestId: randomUUID(), cadence, count: Number(count), schedule: input });
  }

  const cycles = review ? planIrregularBudgetRepeat(review.schedule, review.cadence, review.count) : [];
  return (
    <DraftReviewDialog title={review ? 'Review repeating target' : target ? 'Edit irregular target' : 'Add an irregular target'} headingLevel={2} subtitle={category.name}
      focusTarget={review ? reviewIntro : confirming ? removeIntro : eligible ? expenseInput : undefined}
      focusTargetId={review ? reviewId : confirming ? removeId : eligible ? expenseId : undefined}
      dirty={dirty} busy={busy} close={close} visible={visible} onDismiss={onDismiss} dismissOnBackdrop={false}
      discardMessage="Your unsaved target changes will be cleared.">
      {(_requestRemoval, _requestClose, requestDiscard) => review ? <>
        <Text ref={reviewIntro} nativeID={reviewId} tabIndex={-1} className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {IRREGULAR_REPEAT_CADENCES[review.cadence].label} · {cycles.length} scheduled cycles
        </Text>
        <BudgetRepeatCycles cycles={cycles.map((schedule, index) => ({ number: index + 1, schedule }))} />
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
          Set-asides are plans. Any amount already set aside applies to the first cycle.
        </Text>
        {repeat.error ? <ErrorNotice message={repeat.error.message} /> : null}
        <View className="flex-row flex-wrap gap-2">
          <Button label="Save repeating target" loading={repeat.isPending} disabled={!eligible} onPress={() => repeat.mutate(review)} />
          <Button label="Back" variant="ghost" disabled={busy} onPress={() => { repeat.reset(); setReview(undefined); }} />
        </View>
      </> : <>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Plan monthly set-asides for an upcoming expense. Your household can see this schedule and the amounts you enter.
      </Text>
      {!eligible ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          This category is outside Budget. Include it as an expense category to edit the schedule.
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-3">
        <Field ref={expenseInput} nativeID={expenseId} className="min-w-[132px] flex-1" label="Expense total (USD)" value={amount}
          onChangeText={setAmount} keyboardType="decimal-pad" placeholder="1,200.00" maxLength={20}
          returnKeyType="next" onSubmitEditing={() => openingInput.current?.focus()}
          {...keyboardSubmit} error={attempted ? expenseError : undefined} editable={eligible && !busy} />
        <Field ref={openingInput} className="min-w-[132px] flex-1" label="Already set aside" description="Optional"
          value={opening} onChangeText={setOpening} keyboardType="decimal-pad" placeholder="0.00" maxLength={20}
          returnKeyType="next" onSubmitEditing={() => startInput.current?.focus()}
          {...keyboardSubmit} error={attempted ? openingError : undefined} editable={eligible && !busy} />
      </View>
      <View className="flex-row flex-wrap gap-3">
        <Field ref={startInput} className="min-w-[108px] flex-1" label="Start month" accessibilityLabel="Start month, year and month"
          value={start} onChangeText={(value) => { setStart(value); if (!target) suggestDue(value, cadence); }}
          returnKeyType="next" onSubmitEditing={() => dueInput.current?.focus()} {...keyboardSubmit}
          placeholder="YYYY-MM" maxLength={7} autoCorrect={false} error={attempted ? startError : undefined} editable={eligible && !busy} />
        <Field ref={dueInput} className="min-w-[108px] flex-1" label="Due month" accessibilityLabel="Due month, year and month"
          value={due} onChangeText={(value) => { setDueEdited(true); setDue(value); }} returnKeyType="done"
          placeholder="YYYY-MM" maxLength={7} autoCorrect={false} error={attempted ? dueError : undefined} editable={eligible && !busy} />
      </View>
      {target ? null : (
        <View className="gap-2">
          <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">Repeat</Text>
          <BudgetChoices label="Repeat" value={cadence} options={CADENCES}
            select={(value) => { setCadence(value); suggestDue(start, value); }} disabled={!eligible || busy} />
          {cadence !== 'once' ? (
            <>
              <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">Cycles to schedule</Text>
              <BudgetChoices label="Cycles to schedule" value={count} options={COUNTS} select={setCount} disabled={!eligible || busy} />
            </>
          ) : null}
        </View>
      )}
      {repeatError ? (
        <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">{repeatError}</Text>
      ) : preview && input && cadence === 'once' ? (
        <View className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
          <Text className="text-sm font-semibold text-mint-900 dark:text-mint-100">
            {budgetFundingLabel(preview, formatMoney)}
          </Text>
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
            {preview.months} {preview.months === 1 ? 'month' : 'months'}, through {formatMonthLabel(input.dueMonth)}.
          </Text>
        </View>
      ) : attempted && !input && !expenseError && !openingError && !startError && !dueError ? (
        <Text accessibilityRole="alert" className="text-sm text-negative dark:text-red-300">
          Choose a funding window of 1 to 60 months.
        </Text>
      ) : null}
      {save.error || remove.error ? <ErrorNotice message={(save.error ?? remove.error)!.message} /> : null}
      {confirming ? (
        <View className="gap-2 rounded-xl bg-red-50 p-3 dark:bg-red-950/40">
          <Text ref={removeIntro} nativeID={removeId} tabIndex={-1} accessibilityRole="header" aria-level={3} className="text-sm text-ink-900 dark:text-ink-50">Remove this schedule from all its months?</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Remove schedule" variant="danger" loading={remove.isPending} onPress={() => { if (target) remove.mutate(target); }} />
            <Button label="Keep schedule" variant="ghost" disabled={busy} onPress={() => setConfirming(false)} />
          </View>
        </View>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button label={cadence === 'once' ? 'Save target' : 'Review repeat'} loading={save.isPending}
            disabled={!eligible || busy} onPress={submit} />
          {target ? <Button label="Remove target" variant="ghost" disabled={busy} onPress={() => setConfirming(true)} /> : null}
          {eligible ? <Button label="Monthly limit" variant="ghost" disabled={busy} onPress={() => requestDiscard(editMonthly)} /> : null}
        </View>
      )}
      {target && month >= target.start_month && month <= target.due_month && input &&
        (input.startMonth !== target.start_month || input.dueMonth !== target.due_month) ? (
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
            Changing the dates recalculates the planned set-asides for this target’s months.
          </Text>
        ) : null}
      </>}
    </DraftReviewDialog>
  );
}

const keyboardSubmit = Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const };

function validMonth(value: string) {
  try {
    return value.length === 7 && budgetMonth(value) >= '1900-01-01';
  } catch {
    return false;
  }
}

function BudgetChoices<T extends string>({ label, value, options, select, disabled }: {
  label: string;
  value: T;
  options: { value: T; label: string }[];
  select: (value: T) => void;
  disabled: boolean;
}) {
  return (
    <View role="group" accessibilityLabel={label} className="flex-row flex-wrap gap-1 rounded-xl bg-ink-100 p-1 dark:bg-ink-800">
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <Pressable key={option.value} accessibilityRole="button" accessibilityState={{ selected, disabled }}
            aria-pressed={selected} disabled={disabled} onPress={() => select(option.value)}
            className={`min-h-11 min-w-[60px] flex-1 items-center justify-center rounded-lg px-1.5 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${selected
              ? 'bg-white dark:bg-ink-700' : 'hover:bg-white/60 dark:hover:bg-ink-700/60'}`}>
            <Text className={`text-center text-sm font-medium ${selected
              ? 'text-ink-900 dark:text-ink-50' : 'text-ink-600 dark:text-ink-300'}`}>{option.label}</Text>
          </Pressable>
        );
      })}
    </View>
  );
}
