import { useEffect, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatBudgetAmount, formatFullDate, formatMoney, isCashFlowDate, isPlanningAmount, isSavingsSyncUnavailable,
  profileQuery, readSavingsContributionPlan, resolveSavingsContributionOccurrence, saveSavingsContributionPlan,
  syncedSavingsGoalsKey, type EditableSavingsGoal, type SavingsContributionCadence, type SavingsContributionOccurrence,
  type SavingsContributionPlanInput,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, ErrorNotice } from '../ui';
import { SavingsGoalAction } from './SavingsGoalAction';
import { MoneyField, readPlanMoney } from './fields';

const CADENCES: Record<SavingsContributionCadence, string> = {
  weekly: 'Weekly',
  biweekly: 'Every two weeks',
  monthly: 'Monthly',
};
const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const listenOnline = (listener: () => void) => onlineManager.subscribe(listener);
const isOnline = () => onlineManager.isOnline();

type PlanStatus = Awaited<ReturnType<typeof readSavingsContributionPlan>>;
type ReviewedDate = Omit<SavingsContributionOccurrence, 'record'>;
type PlanDraft = { cadence: SavingsContributionCadence; amount: string; firstDate: string; attempted: boolean; stopping: boolean };
type Review = { revision: number; householdId: string; userId: string } & (
  { kind: 'plan'; status: PlanStatus } | { kind: 'due'; occurrence: ReviewedDate; savedCents: number }
);
type Change = { kind: 'plan'; plan: SavingsContributionPlanInput | null }
  | { kind: 'due'; occurrence: SavingsContributionOccurrence };

export function SavingsContributionPlan({ goal, revision, today, active, visible = true, disabled, renderActions }: {
  goal: EditableSavingsGoal; revision: number; today: string; active: boolean; visible?: boolean; disabled: boolean;
  renderActions: (separateFromPlan: boolean, setupPlan?: ReactNode) => ReactNode;
}) {
  const { client, session, mfaStatus } = useAuth();
  const calendar = useHouseholdCalendar();
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = calendar?.ready ?? true;
  const standaloneProfile = useQuery({ ...profileQuery(client), enabled: !calendar });
  const profile = calendar?.profile ?? standaloneProfile;
  const queryClient = useQueryClient();
  const online = useSyncExternalStore(listenOnline, isOnline, isOnline);
  const userId = session?.user.id;
  const householdId = mfaStatus === 'ready' && userId && (calendar || (profile.isSuccess && !profile.isPaused)) && profile.data?.id === userId
    ? profile.data.household_id : undefined;
  const scope = { householdId: householdId ?? '', id: goal.id, revision };
  const planKey = ['savings-contribution-plan', userId, householdId, goal.id] as const;
  const planQuery = useQuery({
    queryKey: [...planKey, revision, today],
    queryFn: ({ signal }) => readSavingsContributionPlan(client, scope, signal),
    enabled: calendarReady && active && visible && online && !!householdId,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    retry: false,
  });
  const manageTrigger = useRef<View>(null);
  const reviewTrigger = useRef<View>(null);
  const savingNow = useRef(false);
  const [review, setReview] = useState<Review>();
  const [planDraft, setPlanDraft] = useState<PlanDraft>();
  const [checking, setChecking] = useState(false);
  const [notice, setNotice] = useState('');
  const [error, setError] = useState('');

  useEffect(() => {
    if (!active) setReview(undefined);
  }, [active]);

  const status = planQuery.isSuccess && !planQuery.isPaused && online && planQuery.data.reportingDate === today ? planQuery.data : undefined;
  const plan = status?.plan;
  const linked = Boolean(goal.funding || status?.linked);
  const planReady = !!status && !planQuery.isFetching && !!householdId && !!userId;
  const changed = !!review && (review.revision !== revision || review.householdId !== householdId || review.userId !== userId ||
    (review.kind === 'due' && !!status && (plan?.id !== review.occurrence.planId || plan.nextDueOn !== review.occurrence.dueOn ||
      plan.amountCents !== review.occurrence.amountCents || plan.dueCount === 0)));
  const goalsKey = syncedSavingsGoalsKey(userId, householdId);

  const mutation = useMutation({
    networkMode: 'always',
    retry: false,
    meta: { shareChanges: false },
    mutationFn: async (change: Change) => {
      requireCalendar();
      if (!isOnline()) throw new Error('Connect to update your contribution plan.');
      if (!review || changed || !householdId || !userId || !active || !visible) {
        throw new Error('Review the latest goal before making this change.');
      }
      if (change.kind === 'plan') await saveSavingsContributionPlan(client, scope, change.plan);
      else await resolveSavingsContributionOccurrence(client, scope, change.occurrence);
    },
  });
  const busy = mutation.isPending || checking;
  const blocked = !calendarReady || !visible || disabled || busy || !planReady;
  const dueDate = plan?.nextDueOn;
  const due = Boolean(!linked && dueDate && plan && plan.dueCount > 0);

  async function refresh() {
    await queryClient.invalidateQueries({ queryKey: goalsKey });
    await queryClient.invalidateQueries({ queryKey: planKey });
  }

  async function confirm(change: Change) {
    if (blocked || changed || savingNow.current) return;
    savingNow.current = true;
    setError('');
    try {
      await mutation.mutateAsync(change);
      setNotice(change.kind === 'due'
        ? change.occurrence.record ? 'Contribution recorded.' : 'Due date skipped.'
        : change.plan ? 'Contribution plan saved.' : 'Contribution plan stopped.');
      setReview(undefined);
    } catch (cause) {
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
      setError(code === '40001' || code === '22023' || code === '42501'
        ? (cause as Error).message
        : 'Couldn’t confirm this change. Check the current plan before trying again.');
    } finally {
      setChecking(true);
      try {
        await refresh();
      } finally {
        savingNow.current = false;
        setChecking(false);
      }
    }
  }

  function open(next: Review) {
    if (savingNow.current) return;
    setNotice('');
    setError('');
    setReview(next);
  }

  function close() {
    if (!savingNow.current) setReview(undefined);
  }

  if (isSavingsSyncUnavailable(planQuery.error)) return <>{renderActions(false)}</>;

  function openPlan() {
    if (!status || !userId || !householdId) return;
    const { lastResolvedOn, reportingDate } = status;
    setPlanDraft({
      cadence: plan?.cadence ?? 'weekly',
      amount: plan ? formatBudgetAmount(plan.amountCents) : '',
      firstDate: plan?.firstDueOn ?? (!lastResolvedOn || reportingDate > lastResolvedOn ? reportingDate : ''),
      attempted: false,
      stopping: false,
    });
    open({ kind: 'plan', revision, householdId, userId, status });
  }

  const setupPlan = status && !plan && !linked ? (
    <SavingsGoalAction ref={manageTrigger} goalName={goal.name} label="Set up recurring contributions" disabled={blocked} onPress={openPlan} />
  ) : undefined;

  return (
    <>
      {!due ? renderActions(Boolean(plan) && !linked, setupPlan) : null}
      {!online ? <Text className={DETAIL}>Connect to review or change your contribution plan.</Text> : null}
      {planQuery.isError ? <ErrorNotice message="Couldn’t load the contribution plan." onRetry={() => { void refresh(); }} /> : null}
      {online && !status && planQuery.isFetching ? (
        <Text accessibilityLiveRegion="polite" className={DETAIL}>Checking contribution plan…</Text>
      ) : null}
      {online && planQuery.isSuccess && !status && !planQuery.isFetching ? (
        <ErrorNotice message="The reporting date changed. Refresh the contribution plan." onRetry={() => { void refresh(); }} />
      ) : null}
      {plan ? (
        <View className={`min-w-0 gap-1.5 rounded-xl px-3 py-2 ${due ? 'bg-amber-50 dark:bg-amber-950/40' : 'bg-ink-50 dark:bg-ink-800/60'}`}>
          <Text accessibilityRole="header" aria-level={4} className="text-sm font-semibold text-ink-900 dark:text-ink-50">
            {linked ? 'Contribution plan paused' : due ? 'Contribution due' : 'Contribution plan'}
          </Text>
          <Text className={DETAIL}>{formatMoney(plan.amountCents)} · {CADENCES[plan.cadence]} · {plan.recordedCount} recorded</Text>
          {dueDate ? (
            <Text className={DETAIL}>
              {plan.dueCount > 0 ? 'Oldest due' : 'Next due'} {formatFullDate(dueDate)}{plan.dueCount > 1 ? ` · ${plan.dueCount} due` : ''}
            </Text>
          ) : <Text className={DETAIL}>This plan reached the last supported date.</Text>}
          {linked ? <Text className={DETAIL}>Due dates stay open while you track a linked balance.</Text> : null}
          <View className="flex-row flex-wrap gap-1">
            {due && dueDate && userId && householdId ? (
              <SavingsGoalAction ref={reviewTrigger} goalName={goal.name} label="Review due contribution" prominent disabled={blocked} onPress={() => open({
                kind: 'due', revision, householdId, userId, savedCents: goal.savedCents,
                occurrence: { planId: plan.id, dueOn: dueDate, amountCents: plan.amountCents },
              })} />
            ) : null}
            <SavingsGoalAction ref={manageTrigger} goalName={goal.name} label="Manage plan" disabled={blocked} onPress={openPlan} />
          </View>
        </View>
      ) : null}
      {notice ? <Text accessibilityLiveRegion="polite" className={DETAIL}>{notice}</Text> : null}
      {active && review ? (
        <>
          <DialogFocusReturn fallback={review.kind === 'due' ? reviewTrigger : manageTrigger} />
          <BudgetDialog visible={visible} headingLevel={2} title={review.kind === 'due' ? 'Review due contribution' : 'Recurring contribution plan'}
            subtitle={goal.name} busy={busy} close={close}>
            {changed ? <ErrorNotice message="This goal or due date changed. Close this review and check the current plan." /> : null}
            {!online ? <ErrorNotice message="Connect to update your contribution plan." /> : null}
            {error ? <ErrorNotice message={error} /> : null}
            {review.kind === 'due' ? (
              <View className="gap-3">
                <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">
                  {formatMoney(review.occurrence.amountCents)} due {formatFullDate(review.occurrence.dueOn)}
                </Text>
                <Text className={DETAIL}>
                  Record this after you’ve set the money aside. Mintea adds it to this goal’s tracked savings without moving funds.
                  If the money is already included or you missed the contribution, you can skip this due date.
                </Text>
                {isPlanningAmount(review.savedCents + review.occurrence.amountCents) ? (
                  <Text className={DETAIL}>Tracked savings after recording {formatMoney(review.savedCents + review.occurrence.amountCents)}</Text>
                ) : <ErrorNotice message="This contribution would exceed the supported savings total." />}
                <View className="flex-row flex-wrap gap-2">
                  <Button label="Record this contribution" loading={mutation.isPending && mutation.variables?.kind === 'due' && mutation.variables.occurrence.record}
                    disabled={blocked || changed || linked || !isPlanningAmount(review.savedCents + review.occurrence.amountCents)}
                    onPress={() => { void confirm({ kind: 'due', occurrence: { ...review.occurrence, record: true } }); }} />
                  <Button label="Skip this due date" variant="secondary" disabled={blocked || changed || linked}
                    onPress={() => { void confirm({ kind: 'due', occurrence: { ...review.occurrence, record: false } }); }} />
                </View>
              </View>
            ) : planDraft ? (
              <PlanEditor draft={planDraft} setDraft={setPlanDraft} status={review.status} linked={linked} disabled={blocked || changed} saving={mutation.isPending}
                onSave={(input) => { void confirm({ kind: 'plan', plan: input }); }} />
            ) : null}
            <Button label="Close" variant="ghost" disabled={busy} onPress={close} className="self-start" />
          </BudgetDialog>
        </>
      ) : null}
      {due ? renderActions(true) : null}
    </>
  );
}

function PlanEditor({ draft, setDraft, status, linked, disabled, saving, onSave }: {
  draft: PlanDraft;
  setDraft: Dispatch<SetStateAction<PlanDraft | undefined>>;
  status: PlanStatus; linked: boolean; disabled: boolean; saving: boolean; onSave: (plan: SavingsContributionPlanInput | null) => void;
}) {
  const { plan, lastResolvedOn, reportingDate } = status;
  const { cadence, amount, firstDate, attempted, stopping } = draft;
  function update(patch: Partial<PlanDraft>) {
    setDraft((previous) => previous && { ...previous, ...patch });
  }
  const amountCents = readPlanMoney(amount);
  const firstDueOn = firstDate.trim();
  const dateChanged = cadence !== plan?.cadence || firstDueOn !== plan?.firstDueOn;
  const dateError = !isCashFlowDate(firstDueOn) ? 'Enter a valid date as YYYY-MM-DD.'
    : dateChanged && lastResolvedOn && firstDueOn <= lastResolvedOn
      ? `Choose a date after ${formatFullDate(lastResolvedOn)}, the last reviewed date.` : undefined;
  const amountError = amountCents === null || amountCents <= 0 ? 'Enter an amount greater than $0.' : undefined;

  function save() {
    update({ attempted: true });
    if (amountCents === null || amountError || dateError || disabled || linked) return;
    onSave({ cadence, amountCents, firstDueOn });
  }

  if (stopping) return (
    <View className="gap-3">
      <Text className={DETAIL}>Stop future due dates for this goal. Your recorded contributions stay in its history.</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Stop contribution plan" variant="danger" loading={saving} disabled={disabled} onPress={() => onSave(null)} />
        <Button label="Keep plan" variant="secondary" disabled={saving} onPress={() => update({ stopping: false })} />
      </View>
    </View>
  );

  return (
    <View className="gap-3">
      {linked ? <Text className={DETAIL}>Switch to manual tracking to change the schedule or review due dates.</Text> : (
        <>
          <Text className={DETAIL}>Mintea tracks due dates. You review and record each contribution after setting the money aside.</Text>
          <Text className={DETAIL}>Change the monthly amount for the goal estimate under Edit goal.</Text>
          <MoneyField label="Amount per contribution" value={amount} onChange={(amount) => update({ amount })} editable={!disabled} error={attempted ? amountError : undefined} />
          <View accessibilityLabel="Contribution frequency" role="group" className="gap-1">
            <Text className={DETAIL}>Frequency</Text>
            <View className="flex-row flex-wrap gap-2">
              {(Object.entries(CADENCES) as [SavingsContributionCadence, string][]).map(([value, label]) => (
                <Pressable key={value} accessibilityRole="button" accessibilityState={{ selected: cadence === value, disabled }}
                  aria-pressed={cadence === value}
                  disabled={disabled} onPress={() => update({ cadence: value })}
                  className={`min-h-11 justify-center rounded-xl border px-3 focus-visible:ring-2 focus-visible:ring-mint-500 ${cadence === value
                    ? 'border-mint-600 bg-mint-50 dark:border-mint-300 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                  <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{label}</Text>
                </Pressable>
              ))}
            </View>
          </View>
          <DateInput label="First contribution date" value={firstDate} onChange={(firstDate) => update({ firstDate })} today={reportingDate}
            editable={!disabled} error={attempted ? dateError : undefined} />
          {cadence === 'monthly' ? (
            <Text className={DETAIL}>Monthly dates use the same day number as the first contribution. Shorter months use their last day.</Text>
          ) : null}
          {plan && dateChanged ? <Text className={DETAIL}>Changing the frequency or first date replaces any open due dates. Your recorded contributions stay in history.</Text> : null}
        </>
      )}
      <View className="flex-row flex-wrap gap-2">
        {!linked ? <Button label="Save contribution plan" loading={saving}
          disabled={disabled || (!dateChanged && amountCents === plan?.amountCents)} onPress={save} /> : null}
        {plan ? <Button label="Stop plan" variant="ghost" disabled={disabled} onPress={() => update({ stopping: true })} /> : null}
      </View>
    </View>
  );
}
