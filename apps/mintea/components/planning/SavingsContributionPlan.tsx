import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore, type Dispatch, type ReactNode, type SetStateAction } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager, skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  checkSavingsContributionOccurrence, findRecentSavingsContribution, formatBudgetAmount, formatFullDate, formatMoney, isCashFlowDate, isPlanningAmount, isSavingsSyncUnavailable,
  profileQuery, readSavingsContributionPlan, RECENT_SAVINGS_CONTRIBUTION_MS, reportingTimestampFormatter,
  resolveSavingsContributionOccurrence, saveSavingsContributionPlan, SavingsContributionReviewChanged,
  syncedSavingsGoalsKey, tryToIsoDateInTimeZone, type EditableSavingsGoal, type SavingsContributionCadence,
  type SavingsContributionOccurrence, type SavingsContributionPlanInput, type SyncedSavingsGoal,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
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
type ReviewScope = {
  id: string; revision: number; householdId: string; userId: string; sessionScope: object; today: string; timeZone: string;
};
type ReviewDetails = { kind: 'plan'; status: PlanStatus }
  | { kind: 'due'; occurrence: ReviewedDate; savedCents: number; attempt: number };
type Review = ReviewDetails & { scope: ReviewScope };
type Change = { kind: 'plan'; plan: SavingsContributionPlanInput | null }
  | { kind: 'due'; occurrence: SavingsContributionOccurrence; matchingContributionId?: string | null };

const planReadFailed = 'Couldn’t check the current contribution plan. Try again.';
const writeUnconfirmed = 'Couldn’t confirm this change. Check the current plan before trying again.';
const staleReview = 'This goal or reporting date changed. Check the current plan.';
const editDue = 'Record or skip the due contributions before changing the plan.';

function decisionNotice(occurrence: SavingsContributionOccurrence, outcome: Awaited<ReturnType<typeof checkSavingsContributionOccurrence>>) {
  const label = `${formatMoney(occurrence.amountCents)} due ${formatFullDate(occurrence.dueOn)}`;
  switch (outcome) {
    case 'recorded': return `${label} was recorded. Open Goal activity to review it.`;
    case 'skipped': return `${label} was skipped. No deposit was added for this date.`;
    case 'reversed': return `${label} was recorded and later undone. The date stays resolved.`;
    case 'open': return `${label} is still open. Review this date before recording or skipping it.`;
    default: return `The plan changed. Check Goal activity for ${label} before adding another deposit.`;
  }
}

function sameReader(a: ReviewScope, b: ReviewScope) {
  return a.sessionScope === b.sessionScope && a.userId === b.userId && a.householdId === b.householdId && a.id === b.id;
}

function sameCalendar(a: ReviewScope, b: ReviewScope) {
  return a.today === b.today && a.timeZone === b.timeZone;
}

function changedReview(review: Review, current: ReviewScope | null, status: PlanStatus | undefined) {
  if (!current || !sameReader(review.scope, current) || !sameCalendar(review.scope, current) || review.scope.revision !== current.revision) return true;
  if (!status) return false;
  const plan = status.plan;
  if (review.kind === 'due') return !plan || plan.id !== review.occurrence.planId || plan.nextDueOn !== review.occurrence.dueOn ||
    plan.amountCents !== review.occurrence.amountCents || plan.dueCount === 0;
  const previous = review.status.plan;
  return plan?.id !== previous?.id || plan?.nextDueOn !== previous?.nextDueOn || plan?.dueCount !== previous?.dueCount;
}

export function SavingsContributionPlan({ goal, revision, today, active, visible = true, disabled, renderActions }: {
  goal: EditableSavingsGoal; revision: number; today: string; active: boolean; visible?: boolean; disabled: boolean;
  renderActions: (separateFromPlan: boolean, setupPlan?: ReactNode) => ReactNode;
}) {
  const { client, session, sessionScope, isCurrentSession, mfaStatus } = useAuth();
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
  const timeZone = profile.data?.timezone;
  const reviewScope = householdId && userId && timeZone ? { ...scope, userId, sessionScope, today, timeZone } : null;
  const planKey = ['savings-contribution-plan', userId, householdId, goal.id] as const;
  const planQuery = useQuery({
    queryKey: [...planKey, revision, today],
    queryFn: ({ signal }) => withQueryDeadline(signal, (current) => readSavingsContributionPlan(client, scope, current), planReadFailed),
    enabled: calendarReady && active && visible && online && !!householdId,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    retry: false,
  });
  const manageTrigger = useRef<View>(null);
  const reviewTrigger = useRef<View>(null);
  const checkTrigger = useRef<View>(null);
  const dueAttempt = useRef(0);
  const pendingDue = useRef<{ scope: ReviewScope; occurrence: SavingsContributionOccurrence } | null>(null);
  const savingNow = useRef(false);
  const checkingNow = useRef(false);
  const returnFromCheck = useRef<ReviewScope>(null);
  const [review, setReview] = useState<Review>();
  const [, refreshHistoryTime] = useState(0);
  const [planDraft, setPlanDraft] = useState<PlanDraft>();
  const [checking, setChecking] = useState(false);
  const [needsCheck, setNeedsCheck] = useState(false);
  const [notice, setNotice] = useState<{ message: string; throughRevision?: number }>();
  const [error, setError] = useState('');

  const workspace = useRef<{ id: string; householdId?: string; userId?: string; sessionScope: object }>(null);
  useLayoutEffect(() => {
    const previous = workspace.current;
    const sameSession = previous?.sessionScope === sessionScope && previous.userId === userId && previous.id === goal.id;
    if (sameSession && (!householdId || previous.householdId === householdId)) return;
    workspace.current = { id: goal.id, householdId, userId, sessionScope };
    if (!previous) return;
    pendingDue.current = null;
    setReview(undefined);
    setPlanDraft(undefined);
    setNotice(undefined);
    setError('');
    setNeedsCheck(false);
  }, [goal.id, householdId, userId, sessionScope]);

  useEffect(() => {
    if (!active) setReview(undefined);
  }, [active]);

  const status = planQuery.isSuccess && !planQuery.isPaused && !planQuery.isPlaceholderData && online &&
    planQuery.data.reportingDate === today ? planQuery.data : undefined;
  const plan = status?.plan;
  const linked = Boolean(goal.funding || status?.linked);
  const planReady = !!status && !planQuery.isFetching && !!reviewScope;
  const changed = !!review && changedReview(review, reviewScope, status);
  const goalsKey = syncedSavingsGoalsKey(userId, householdId);
  const canUsePlan = active && visible && calendarReady && !disabled;
  const dueReview = review?.kind === 'due' ? review : undefined;
  const canCheckHistory = !!dueReview && !changed && !linked && planReady && canUsePlan && online;
  const history = useQuery({
    queryKey: ['due-contribution-history', userId, householdId, goal.id, revision, dueReview?.occurrence.amountCents, dueReview?.attempt],
    queryFn: dueReview ? ({ signal }) => withQueryDeadline(signal, async (current) => {
      requireCalendar();
      if (!isCurrentSession()) throw new Error('Couldn’t check recent contributions.');
      const match = await findRecentSavingsContribution(client, dueReview.scope, dueReview.occurrence.amountCents, current);
      requireCalendar();
      if (!isCurrentSession()) throw new Error('Couldn’t check recent contributions.');
      return match;
    }, 'Couldn’t check recent contributions.') : skipToken,
    enabled: canCheckHistory,
    retry: false,
    gcTime: 0,
  });
  const historyChanged = canCheckHistory && history.isError && history.error instanceof SavingsContributionReviewChanged;
  const reviewChanged = changed || historyChanged;
  const checkedHistoryMatch = canCheckHistory && history.isSuccess && !history.isFetching && !history.isPaused && !history.isPlaceholderData
    ? history.data : undefined;
  const historyExpiresAt = checkedHistoryMatch
    ? Date.parse(checkedHistoryMatch.created_at) + RECENT_SAVINGS_CONTRIBUTION_MS + 1 : 0;
  const historyMatch = historyExpiresAt && Date.now() >= historyExpiresAt ? null : checkedHistoryMatch;
  const recordedAt = historyMatch && dueReview
    ? reportingTimestampFormatter(dueReview.scope.timeZone)(new Date(historyMatch.created_at)) : null;
  useLayoutEffect(() => {
    // The review can stay mounted while the workspace hides it. Check the
    // clock on every render and schedule only while the match is visible.
    if (!historyExpiresAt || !historyMatch) return;
    let timer: ReturnType<typeof setTimeout>;
    function update() {
      const remaining = historyExpiresAt - Date.now();
      if (remaining > 0) timer = setTimeout(update, Math.min(remaining, RECENT_SAVINGS_CONTRIBUTION_MS));
      else refreshHistoryTime((version) => version + 1);
    }
    update();
    return () => clearTimeout(timer);
  }, [historyExpiresAt, historyMatch]);
  const current = { scope: reviewScope, review, linked, stopping: !!planDraft?.stopping, planReady, canUsePlan, reviewChanged,
    status, checkedHistoryMatch, historyExpiresAt, isCurrentSession };
  const live = useRef<typeof current | null>(current);
  useLayoutEffect(() => {
    live.current = current;
    return () => { live.current = null; };
  });

  function currentReader(expected: ReviewScope) {
    const latest = live.current;
    return latest?.scope && sameReader(expected, latest.scope) && latest.isCurrentSession() ? latest : null;
  }

  function canSend(expected: Review, change: Change) {
    const latest = currentReader(expected.scope);
    if (!latest?.canUsePlan || !latest.planReady || latest.review !== expected || latest.reviewChanged || !isOnline() ||
        tryToIsoDateInTimeZone(new Date(), expected.scope.timeZone) !== expected.scope.today) return false;
    if (change.kind === 'due') {
      const matchId = latest.historyExpiresAt && Date.now() >= latest.historyExpiresAt ? null : latest.checkedHistoryMatch?.id ?? null;
      return expected.kind === 'due' && !latest.linked && (!change.occurrence.record ||
        (latest.checkedHistoryMatch !== undefined && matchId === change.matchingContributionId));
    }
    if (expected.kind !== 'plan') return false;
    return change.plan ? !latest.linked && !latest.stopping && !latest.status?.plan?.dueCount
      : latest.stopping && !!latest.status?.plan;
  }

  const mutation = useMutation({
    networkMode: 'always',
    retry: false,
    meta: { shareChanges: false },
    mutationFn: ({ selected, change }: { selected: Review; change: Change }) =>
      withRequestDeadline(async (signal) => {
        requireCalendar();
        if (!canSend(selected, change)) throw new Error(staleReview);
        if (change.kind === 'plan') await saveSavingsContributionPlan(client, selected.scope, change.plan, signal);
        else await resolveSavingsContributionOccurrence(client, selected.scope, change.occurrence, signal);
      }, writeUnconfirmed),
  });
  const busy = mutation.isPending || checking;
  const blocked = !canUsePlan || busy || needsCheck || !planReady;
  const dueDate = plan?.nextDueOn;
  const due = Boolean(!linked && dueDate && plan && plan.dueCount > 0);

  // The dialog can close before the check finishes. Return focus after the
  // relevant action mounts, while this goal is visible and focus is lost.
  useLayoutEffect(() => {
    const expected = returnFromCheck.current;
    if (!expected || checking) return;
    const latest = currentReader(expected);
    if (!latest?.canUsePlan || !latest.scope || !sameCalendar(expected, latest.scope)) {
      returnFromCheck.current = null;
      return;
    }
    if (!needsCheck && blocked) return;
    returnFromCheck.current = null;
    if (document.visibilityState !== 'visible' || document.activeElement !== document.body) return;
    if (needsCheck) {
      if (online) checkTrigger.current?.focus();
    } else {
      (due ? reviewTrigger : manageTrigger).current?.focus();
    }
  });

  async function refresh(returnToReview = false) {
    const expected = live.current?.scope;
    if (!expected || !currentReader(expected)?.canUsePlan || !isOnline() || checkingNow.current) return;
    checkingNow.current = true;
    setChecking(true);
    const pending = pendingDue.current;
    try {
      const checked = await withRequestDeadline(async (signal) => {
        requireCalendar();
        await queryClient.invalidateQueries({ queryKey: goalsKey }, { throwOnError: true });
        const latest = currentReader(expected);
        if (signal.aborted || !latest?.scope || !sameCalendar(expected, latest.scope) || !isOnline()) throw new Error(planReadFailed);
        const currentGoal = queryClient.getQueryData<SyncedSavingsGoal[]>(goalsKey)?.find(({ id }) => id === expected.id);
        if (!currentGoal) throw new Error(planReadFailed);
        const nextScope = { ...expected, revision: currentGoal.revision };
        const next = await queryClient.fetchQuery({
          queryKey: [...planKey, nextScope.revision, expected.today],
          staleTime: 0,
          retry: false,
          queryFn: ({ signal: querySignal }) => withQueryDeadline(querySignal,
            (currentSignal) => readSavingsContributionPlan(client, nextScope, currentSignal), planReadFailed),
        });
        const verified = currentReader(expected);
        if (!verified?.scope || !sameCalendar(expected, verified.scope) || next.reportingDate !== expected.today ||
            signal.aborted || !isOnline()) throw new Error(planReadFailed);
        if (!pending || !sameReader(pending.scope, expected)) return;
        requireCalendar();
        const outcome = await checkSavingsContributionOccurrence(client, nextScope, pending.occurrence, signal);
        const complete = currentReader(expected);
        if (!complete?.scope || !sameCalendar(expected, complete.scope) || pendingDue.current !== pending ||
            signal.aborted || !isOnline() || queryClient.getQueryData<SyncedSavingsGoal[]>(goalsKey)
              ?.find(({ id }) => id === expected.id)?.revision !== nextScope.revision) throw new Error(planReadFailed);
        return { message: decisionNotice(pending.occurrence, outcome), throughRevision: nextScope.revision };
      }, planReadFailed, 20_000);
      if (currentReader(expected)) {
        if (checked) {
          pendingDue.current = null;
          setNotice(checked);
        }
        returnFromCheck.current = typeof document !== 'undefined' && (returnToReview ||
          (!!checkTrigger.current && document.activeElement === (checkTrigger.current as unknown))) ? expected : null;
        setNeedsCheck(false);
        setError('');
      }
    } catch {
      if (currentReader(expected)) {
        if (returnToReview && typeof document !== 'undefined') returnFromCheck.current = expected;
        setNeedsCheck(true);
        setError(planReadFailed);
      }
    } finally {
      checkingNow.current = false;
      setChecking(false);
    }
  }

  function checkChangedReview(expected: Review) {
    const latest = currentReader(expected.scope);
    if (!latest?.canUsePlan || !latest.reviewChanged || latest.review !== expected ||
        savingNow.current || checkingNow.current || !isOnline()) return;
    setReview(undefined);
    setNeedsCheck(true);
    void refresh(true);
  }

  async function confirm(change: Change) {
    const selected = review;
    if (!selected || blocked || reviewChanged || savingNow.current || live.current?.review !== selected) return;
    if (change.kind === 'plan' && !change.plan && !live.current.stopping) return;
    if (!canSend(selected, change)) {
      if (currentReader(selected.scope)) {
        setError(staleReview);
        setNeedsCheck(true);
        setReview(undefined);
      }
      return;
    }
    savingNow.current = true;
    setError('');
    try {
      await mutation.mutateAsync({ selected, change });
      const latest = currentReader(selected.scope);
      if (!latest) return;
      if (latest.scope && sameCalendar(selected.scope, latest.scope) && latest.review === selected) {
        setNotice({
          message: change.kind === 'due'
            ? change.occurrence.record ? 'Contribution recorded. Open Goal activity to review or undo it.' : 'Due date skipped.'
            : change.plan ? 'Contribution plan saved.' : 'Contribution plan stopped.',
          throughRevision: selected.scope.revision + 1,
        });
      }
      setReview(undefined);
      setNeedsCheck(true);
      await refresh(true);
    } catch (cause) {
      if (!currentReader(selected.scope)) return;
      const code = cause && typeof cause === 'object' && 'code' in cause ? cause.code : null;
      setReview(undefined);
      setNeedsCheck(true);
      if (code === 'MT410' && change.kind === 'due' && change.occurrence.record) {
        const { amountCents, dueOn } = change.occurrence;
        setNotice({ message: `The ${formatMoney(amountCents)} contribution for ${formatFullDate(dueOn)} was already undone. The planned date stays resolved.` });
        await refresh(true);
      } else {
        const rejected = code === '40001' || code === '22023' || code === '42501' || code === '55000';
        if (change.kind === 'due' && !rejected) {
          pendingDue.current = { scope: selected.scope, occurrence: change.occurrence };
          setError('Couldn’t confirm this contribution. Check the current plan to see what happened to this date.');
        } else setError(rejected ? (cause as Error).message : writeUnconfirmed);
      }
    } finally {
      savingNow.current = false;
    }
  }

  function open(next: ReviewDetails) {
    if (blocked || savingNow.current || !reviewScope || !currentReader(reviewScope)) return;
    setNotice(undefined);
    setError('');
    setReview({ ...next, scope: reviewScope });
  }

  function openDue() {
    if (!due || !dueDate || !plan) return;
    open({ kind: 'due', savedCents: goal.savedCents, attempt: ++dueAttempt.current,
      occurrence: { planId: plan.id, dueOn: dueDate, amountCents: plan.amountCents } });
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
    open({ kind: 'plan', status });
  }

  const setupPlan = status && !plan && !linked ? (
    <SavingsGoalAction ref={manageTrigger} goalName={goal.name} label="Set up recurring contributions" disabled={blocked} onPress={openPlan} />
  ) : undefined;

  return (
    <>
      {!due ? renderActions(Boolean(plan) && !linked, setupPlan) : null}
      {!online ? <Text className={DETAIL}>Connect to review or change your contribution plan.</Text> : null}
      {planQuery.isError && !needsCheck ? <ErrorNotice message="Couldn’t load the contribution plan." onRetry={() => { void refresh(); }} /> : null}
      {online && !status && planQuery.isFetching ? (
        <Text accessibilityLiveRegion="polite" className={DETAIL}>Checking contribution plan…</Text>
      ) : null}
      {online && planQuery.isSuccess && !status && !planQuery.isFetching && !needsCheck ? (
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
              <SavingsGoalAction ref={reviewTrigger} goalName={goal.name} label="Review due contribution" prominent disabled={blocked} onPress={openDue} />
            ) : null}
            <SavingsGoalAction ref={manageTrigger} goalName={goal.name} label="Manage plan" disabled={blocked} onPress={openPlan} />
          </View>
        </View>
      ) : null}
      {notice && (notice.throughRevision === undefined || revision <= notice.throughRevision) ? (
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={DETAIL}>{notice.message}</Text>
      ) : null}
      {needsCheck && (!checking || error) ? (
        <View aria-busy={checking} className="gap-2">
          <ErrorNotice message={error || planReadFailed} />
          <Button ref={checkTrigger} label="Check current plan" variant="secondary" className="self-start"
            disabled={!online || !canUsePlan} onPress={() => { void refresh(); }} />
        </View>
      ) : null}
      {checking ? <Text accessibilityLiveRegion="polite" className={DETAIL}>Checking current contribution plan…</Text> : null}
      {active && review ? (
        <>
          <DialogFocusReturn fallback={review.kind === 'due' ? reviewTrigger : manageTrigger} section={checkTrigger} />
          <BudgetDialog visible={visible} headingLevel={2} title={review.kind === 'due' ? 'Review due contribution'
            : planDraft?.stopping ? 'Stop contribution plan?' : 'Recurring contribution plan'}
            focusKey={review.kind === 'due' ? 'due' : planDraft?.stopping ? 'stop' : 'plan'} subtitle={goal.name} busy={busy} close={close}>
            {reviewChanged ? (
              <>
                <ErrorNotice message="This goal or due date changed. Check the current plan and review again." />
                <Button label="Check current plan" variant="secondary" className="self-start"
                  disabled={busy || !canUsePlan || !online || !reviewScope || !sameReader(review.scope, reviewScope)}
                  onPress={() => checkChangedReview(review)} />
              </>
            ) : null}
            {!online ? <ErrorNotice message="Connect to update your contribution plan." /> : null}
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
                <Text accessibilityLiveRegion="polite" aria-live="polite" aria-atomic={true} className={historyMatch ? DETAIL : 'absolute'}>
                  {historyMatch ? `You already recorded ${formatMoney(review.occurrence.amountCents)} ${recordedAt ? 'on ' + recordedAt : 'in the last 24 hours'}. Skip this due date if it was the same deposit.` : null}
                </Text>
                {canCheckHistory && !historyChanged && historyMatch === undefined ? history.isError && !history.isFetching ? (
                  <ErrorNotice message="Couldn’t check recent contributions."
                    onRetry={() => { if (live.current?.review === review) void history.refetch(); }} />
                ) : <Text accessibilityLiveRegion="polite" className={DETAIL}>Checking recent contributions…</Text> : null}
                <View className="flex-row flex-wrap gap-2">
                  <Button label={historyMatch ? `Record a separate ${formatMoney(review.occurrence.amountCents)} deposit` : 'Record this contribution'}
                    variant={historyMatch ? 'secondary' : 'primary'}
                    loading={mutation.isPending && mutation.variables?.change.kind === 'due' && mutation.variables.change.occurrence.record}
                    disabled={blocked || reviewChanged || linked || historyMatch === undefined || !isPlanningAmount(review.savedCents + review.occurrence.amountCents)}
                    onPress={() => {
                      if (historyMatch !== undefined) void confirm({ kind: 'due', occurrence: { ...review.occurrence, record: true },
                        matchingContributionId: historyMatch?.id ?? null });
                    }} />
                  <Button label="Skip this due date" variant={historyMatch ? 'primary' : 'secondary'} disabled={blocked || reviewChanged || linked}
                    onPress={() => { void confirm({ kind: 'due', occurrence: { ...review.occurrence, record: false } }); }} />
                </View>
              </View>
            ) : planDraft ? (
              <PlanEditor draft={planDraft} setDraft={setPlanDraft} status={review.status} linked={linked} disabled={blocked || reviewChanged}
                saving={mutation.isPending} onReviewDue={openDue} onSave={(input) => { void confirm({ kind: 'plan', plan: input }); }} />
            ) : null}
            <Button label="Close" variant="ghost" disabled={busy} onPress={close} className="self-start" />
          </BudgetDialog>
        </>
      ) : null}
      {due ? renderActions(true) : null}
    </>
  );
}

function PlanEditor({ draft, setDraft, status, linked, disabled, saving, onReviewDue, onSave }: {
  draft: PlanDraft;
  setDraft: Dispatch<SetStateAction<PlanDraft | undefined>>;
  status: PlanStatus; linked: boolean; disabled: boolean; saving: boolean; onReviewDue: () => void;
  onSave: (plan: SavingsContributionPlanInput | null) => void;
}) {
  const { plan, lastResolvedOn, reportingDate } = status;
  const { cadence, amount, firstDate, attempted, stopping } = draft;
  const mustReview = !!plan?.dueCount;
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
    if (amountCents === null || amountError || dateError || disabled || linked || mustReview) return;
    onSave({ cadence, amountCents, firstDueOn });
  }

  if (stopping) return (
    <View className="gap-3">
      <Text className={DETAIL}>Stopping removes unreviewed and future due dates. You can still see recorded contributions in Goal activity.</Text>
      <Text className={DETAIL}>To stop any separate bank transfer, use your bank’s app or website.</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Stop contribution plan" variant="danger" loading={saving} disabled={disabled} onPress={() => onSave(null)} />
        <Button label="Keep plan" variant="secondary" disabled={saving} onPress={() => update({ stopping: false })} />
      </View>
    </View>
  );

  return (
    <View className="gap-3">
      {linked ? <Text className={DETAIL}>Switch to manual tracking to change the schedule or review due dates.</Text> : mustReview ? (
        <>
          <Text className={DETAIL}>{editDue}</Text>
          <Button label="Review oldest due date" variant="secondary" disabled={disabled} onPress={onReviewDue} />
        </>
      ) : (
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
          {plan && dateChanged ? <Text className={DETAIL}>Changing the frequency or first date replaces the upcoming schedule.</Text> : null}
        </>
      )}
      <View className="flex-row flex-wrap gap-2">
        {!linked && !mustReview ? <Button label="Save contribution plan" loading={saving}
          disabled={disabled || (!dateChanged && amountCents === plan?.amountCents)} onPress={save} /> : null}
        {plan ? <Button label="Stop plan" variant="ghost" disabled={disabled} onPress={() => update({ stopping: true })} /> : null}
      </View>
    </View>
  );
}
