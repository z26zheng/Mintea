import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { skipToken, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  canConfirmManualAccountBalance,
  estimateSavingsGoal,
  formatBudgetAmount,
  formatFullDate,
  formatMoney,
  formatMonthLabel,
  isPlanningAmount,
  MAX_PAYOFF_MONTHS,
  isCashFlowDate,
  RECENT_SAVINGS_CONTRIBUTION_MS,
  reportingTimestampFormatter,
  reviewSavingsDeadline,
  savingsGoalForProjection,
  savingsGoalTrajectory,
  type EditableSavingsGoal,
  type SavingsContributionRow,
  type SavingsEstimateChange,
  type SyncedSavingsGoal,
} from '@mintea/core';

import { BudgetDialog } from '../budget/BudgetDialog';
import { DraftReviewDialog } from '../budget/BudgetLimitDialog';
import { AutomatedSavings } from './AutomatedSavings';
import { ContributionHistory } from './ContributionHistory';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { FinancialChart } from '../FinancialChart';
import { Button, Card, DecorativeIcon, ErrorNotice, Field } from '../ui';
import { useTheme } from '../../lib/theme';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { useRouteModal } from '../../lib/routeModal';
import type { useSyncedGoalEditor } from '../../lib/useSyncedGoalEditor';
import { GoalProgress } from './GoalProgress';
import { MoneyField, readPlanMoney } from './fields';
import { SavingsContributionPlan } from './SavingsContributionPlan';
import { SavingsGoalAction } from './SavingsGoalAction';
import { SavingsTransferEvidence } from './SavingsTransferEvidence';
import { SAVINGS_DEADLINE_LABELS, SavingsDeadlineDialog } from './SavingsDeadlineDialog';
import { usePlanAccounts } from './usePlanAccounts';

type GoalFields = {
  name: string;
  target: string;
  saved: string;
  monthly: string;
  targetDate: string;
};

type Draft = GoalFields & {
  id: string;
  revision?: number;
  editing: boolean;
  linked: boolean;
  original: GoalFields;
};

type EditorErrors = Partial<Record<'name' | 'target' | 'saved' | 'monthly' | 'targetDate', string>>;
type ContributionDraft = { request: string; revision?: number };
type PendingContribution = { request: string; revision: number; cents: number };
type SavingsContributionReview = {
  state: 'checking' | 'ready' | 'unavailable' | 'error';
  receipts?: readonly SavingsContributionRow[];
  timeZone: string;
  onRecent: (id: string, revision: number, signal: AbortSignal) => Promise<SavingsContributionRow[]>;
  onFind: (id: string, cents: number, request: string) => Promise<string | null>;
  onCheck: (id: string) => Promise<{ goal: SyncedSavingsGoal; receipt?: SavingsContributionRow }>;
  onAcknowledge: (id: string, contributionId: string) => Promise<unknown>;
  onReverse: (id: string, revision: number, contributionId: string, cents: number, dueOn: string | null) => Promise<unknown>;
};
const UNCONFIRMED_CONTRIBUTION = 'Couldn’t confirm whether this contribution was recorded.';
const GOAL_DETAIL = 'min-w-0 max-w-full shrink text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

function requestId(prefix: 'goal' | 'contribution'): string {
  return `${prefix}-${Date.now()}-${Math.random().toString(36).slice(2, 9)}`;
}

function sameGoalAmount(value: string, original: string, optional = false) {
  const entered = value.trim() || (optional ? '0' : '');
  const start = original.trim() || (optional ? '0' : '');
  if (entered === start) return true;
  const cents = readPlanMoney(entered);
  return cents !== null && cents === readPlanMoney(start);
}

function GoalCard({
  goal, today, active, visible, disabled, editBlocked, spacious, contributionScope, contributionReview, fundingAccess, onEdit, onSaveEstimate, onContribution, onManageFunding,
}: {
  goal: EditableSavingsGoal;
  today: string;
  active: boolean;
  visible: boolean;
  disabled: boolean;
  editBlocked?: boolean;
  spacious: boolean;
  contributionScope?: string;
  contributionReview?: SavingsContributionReview;
  fundingAccess: Pick<ReturnType<typeof usePlanAccounts>, 'accounts' | 'userId' | 'checking' | 'paused' | 'error' | 'retry'>;
  onEdit: (trigger: RefObject<View | null>) => void;
  onSaveEstimate: (goal: EditableSavingsGoal, change: SavingsEstimateChange) => Promise<unknown>;
  onContribution: (cents: number, request: string, revision?: number) => Promise<void>;
  onManageFunding?: () => void;
}) {
  const openModal = useRouteModal();
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const pendingKey = ['pending-private-contribution', contributionScope, goal.id] as const;
  // Keep unresolved requests with the verified workspace when the editor or
  // route remounts. This query is local memory and never fetches or persists.
  const pendingQuery = useQuery<PendingContribution | null>({ queryKey: pendingKey, queryFn: skipToken, gcTime: Infinity });
  const pendingContribution = contributionScope ? pendingQuery.data : undefined;
  const receipt = contributionReview?.receipts?.find(({ goal_id }) => goal_id === goal.id);
  const receiptReady = contributionReview?.state === 'ready';
  const [contributionDraft, setContributionDraft] = useState<ContributionDraft | null>(null);
  const [amount, setAmount] = useState('');
  const [repeatId, setRepeatId] = useState<string>();
  const [error, setError] = useState<string | undefined>();
  const [contributionNotice, setContributionNotice] = useState<{ cents: number; id?: string; reversed?: boolean }>();
  const [receiptError, setReceiptError] = useState<string>();
  const [unconfirmedAcknowledgment, setUnconfirmedAcknowledgment] = useState<string>();
  const [checkingReceipt, setCheckingReceipt] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const contributing = useRef(false);
  const [showTrajectory, setShowTrajectory] = useState(false);
  const [showOptions, setShowOptions] = useState(false);
  const optionsId = useId();
  const projectionId = useId();
  const [deadlineOpen, setDeadlineOpen] = useState(false);
  const deadlineTrigger = useRef<View>(null);
  const actionFocus = useInlineFocus<'record' | 'pace'>();
  const editTrigger = useRef<View>(null);
  const goalHeading = useRef<Text>(null);
  const balanceTrigger = useRef<View>(null);
  const nativeTarget = useCallback(() => balanceTrigger.current ?? undefined, []);
  const { remember } = useEvidenceFocus(`${contributionScope ?? ''}:${goal.id}`,
    active && visible && !fundingAccess.checking, goalHeading, nativeTarget);
  const funding = goal.funding;
  const balancePaused = funding?.status === 'balance-unavailable';
  const balanceAccount = balancePaused && funding.accountId
    ? fundingAccess.accounts?.find((account) => account.id === funding.accountId && !account.is_hidden) : undefined;
  const accountUnavailable = funding?.status === 'account-unavailable' ||
    (balancePaused && (!funding.accountId || (fundingAccess.accounts && !balanceAccount)));
  const accountCheckFailed = balancePaused && !accountUnavailable && Boolean(fundingAccess.error);
  let balanceAction: { label: string; detail: string; focus?: 'balance' } | undefined;
  if (balanceAccount && fundingAccess.userId) {
    if (canConfirmManualAccountBalance(balanceAccount, fundingAccess.userId)) {
      balanceAction = { label: 'Update balance', detail: 'Confirm or edit today’s balance.', focus: 'balance' };
    } else if (balanceAccount.plaid_item_id) {
      balanceAction = { label: 'View bank account', detail: balanceAccount.owner_user_id === fundingAccess.userId
        ? 'Bank balances update through the bank connection. Refresh Accounts for a current balance.'
        : 'Ask the connection owner to refresh the bank balance.' };
    } else {
      balanceAction = { label: 'Open account', detail: balanceAccount.owner_user_id === fundingAccess.userId
        ? 'Open the account to check its balance.' : 'Ask the account owner to confirm the balance.' };
    }
  }
  const editingContribution = Boolean(!receipt && contributionDraft && (!funding || pendingContribution));
  // A receipt may have been marked Done on another device while this tab
  // reloaded. Check the journal before treating a new entry as a second deposit.
  const reviewBalance = Boolean(contributionScope && editingContribution && !pendingContribution && contributionDraft?.revision === undefined);
  const reviewRecent = Boolean(contributionScope && editingContribution && !pendingContribution && !reviewBalance);
  const recent = useQuery({
    queryKey: ['recent-goal-contributions', contributionScope, goal.id, goal.revision],
    queryFn: contributionReview && goal.revision !== undefined
      ? ({ signal }) => contributionReview.onRecent(goal.id, goal.revision!, signal) : skipToken,
    enabled: reviewRecent && active && visible,
    retry: false,
    gcTime: 0,
  });
  const waitingForHistory = reviewRecent && (!recent.isSuccess || recent.isFetching || recent.isPaused);
  const enteredCents = readPlanMoney(amount);
  const match = reviewRecent && !waitingForHistory ? recent.data?.find((entry) =>
    entry.amount_cents === enteredCents && Date.parse(entry.created_at) >= Date.now() - RECENT_SAVINGS_CONTRIBUTION_MS) : undefined;
  const reviewingRepeat = match && repeatId === match.id;
  const recordedAt = reviewingRepeat && contributionReview
    ? reportingTimestampFormatter(contributionReview.timeZone)(new Date(match.created_at)) : null;
  const checkBeforeRetry = pendingContribution && goal.revision !== undefined &&
    goal.revision > pendingContribution.revision && !receiptError;
  const receiptProblem = receiptError ?? (receipt && unconfirmedAcknowledgment === receipt.id
    ? 'Couldn’t confirm that this receipt was reviewed. Check its status or try Done again.'
    : contributionReview?.state === 'error' ? 'Couldn’t check contribution status.' : undefined);
  const projected = savingsGoalForProjection(goal, funding);
  const estimate = projected ? estimateSavingsGoal(projected, today) : null;
  const goalReached = estimate?.remainingCents === 0;
  const completionDate = estimate && estimate.remainingCents > 0 ? estimate.completionDate : null;
  const trajectory = (spacious || showOptions) && showTrajectory && projected && completionDate
    ? savingsGoalTrajectory(projected, today) : [];
  const dateLabel = estimate?.completionDate && estimate.remainingCents > 0
    ? `Estimated ${formatMonthLabel(estimate.completionDate)}`
    : estimate?.months ? estimate.months > MAX_PAYOFF_MONTHS ? 'Beyond 50 years at this rate' : 'Completion date is outside the supported calendar'
    : null;

  const deadline = projected && goal.targetDate ? reviewSavingsDeadline(projected, today, goal.targetDate) : null;
  const targetReview = deadline?.status === 'behind' && deadline.monthlyRequiredCents !== null
    ? `Below target pace · ${formatMoney(deadline.monthlyRequiredCents)} per month needed`
    : deadline && deadline.status !== 'complete' ? SAVINGS_DEADLINE_LABELS[deadline.status] : null;
  const deadlineTone = deadline?.status === 'on-track' ? 'text-mint-800 dark:text-mint-200' : 'text-amber-800 dark:text-amber-200';
  const pace = <SavingsGoalAction ref={actionFocus.target('pace', deadlineTrigger)} goalName={goal.name}
    label={goal.targetDate || dateLabel ? 'Review pace' : 'Plan by date'} disabled={disabled || editingContribution}
    onPress={() => setDeadlineOpen(true)} />;
  const projectionControl = completionDate ? <SavingsGoalAction goalName={goal.name}
    label={showTrajectory ? 'Hide projection' : 'View projection'} expanded={showTrajectory}
    controls={showTrajectory ? projectionId : undefined} onPress={() => setShowTrajectory((shown) => !shown)} /> : null;
  const projection = trajectory.length ? (
    <View nativeID={projectionId} className={spacious ? 'rounded-2xl border border-ink-200 py-3 dark:border-ink-800' : undefined}>
      <FinancialChart series={trajectory} valuesHeadingLevel={4} chartType="line" granularity="daily" height={spacious ? 170 : 120} includeZero
        label="Projected savings trajectory" headlineLabel="Projected savings at completion" headlineCents={goal.targetCents} />
    </View>
  ) : null;

  useEffect(() => {
    if (!active) setDeadlineOpen(false);
  }, [active]);

  useEffect(() => {
    if (!receiptReady || !receipt) return;
    // A different tab can submit the same amount. Only retire the notice
    // when the displayed receipt belongs to this exact request.
    setContributionNotice((notice) => notice?.id === receipt.id ? undefined : notice);
    setReceiptError(undefined);
  }, [receiptReady, receipt, contributionNotice?.id]);

  function closeContribution() {
    actionFocus.request('record');
    setRepeatId(undefined);
    setContributionDraft(null);
  }

  function closeDeadline() {
    if (Platform.OS !== 'web') actionFocus.request('pace');
    setDeadlineOpen(false);
  }

  function retireReversedRequest(request: string, cents: number) {
    if (queryClient.getQueryData<PendingContribution | null>(pendingKey)?.request !== request) return;
    queryClient.setQueryData(pendingKey, null);
    setAmount('');
    setError(undefined);
    setReceiptError(undefined);
    setContributionNotice({ cents, reversed: true });
    closeContribution();
    // A different device may have undone the contribution after the last read.
    // Keep the original request retired even if refreshing its balance fails.
    void contributionReview?.onCheck(goal.id).catch(() => {
      setReceiptError('Contribution undone. Refresh to check the latest goal balance.');
    });
  }

  async function resolvePending(request: string, cents: number) {
    if (!contributionReview || !contributionScope) return false;
    const ownsRequest = () => queryClient.getQueryData<PendingContribution | null>(pendingKey)?.request === request;
    if (!ownsRequest()) return true;
    let id: string | null;
    try {
      id = await contributionReview.onFind(goal.id, cents, request);
    } catch (cause) {
      if (!(cause instanceof Error && 'code' in cause && cause.code === 'MT410')) throw cause;
      retireReversedRequest(request, cents);
      return true;
    }
    if (!ownsRequest()) return true;
    if (!id) return false;
    queryClient.setQueryData(pendingKey, null);
    setContributionNotice({ id, cents });
    setAmount('');
    setError(undefined);
    closeContribution();
    return true;
  }

  async function addContribution(confirmedId?: string) {
    const pending = contributionScope ? queryClient.getQueryData<PendingContribution | null>(pendingKey) : undefined;
    const request = contributionDraft?.request;
    const revision = pending?.revision ?? contributionDraft?.revision;
    if (!request || !active || !visible || disabled || receipt || checkingReceipt || checkBeforeRetry ||
        waitingForHistory || (funding && !pending) || contributing.current ||
        (contributionScope && (!receiptReady || revision === undefined)) || (pending && pending.request !== request)) return;
    const cents = pending?.cents ?? readPlanMoney(amount);
    if (cents === null || cents <= 0) {
      setError('Enter a contribution greater than $0.');
      return;
    }
    if (!pending && !isPlanningAmount(goal.savedCents + cents)) {
      setError('This amount exceeds the supported savings total.');
      return;
    }
    if (match && (!reviewingRepeat || confirmedId !== match.id)) {
      setRepeatId(match.id);
      return;
    }
    setRepeatId(undefined);
    contributing.current = true;
    setError(undefined);
    if (contributionScope && revision !== undefined && !pending) queryClient.setQueryData(pendingKey, { request, revision, cents });
    const dismissPending = () => {
      if (contributionScope) queryClient.setQueryData<PendingContribution | null>(pendingKey, (current) =>
        current?.request === request ? null : current);
    };
    try {
      await onContribution(cents, request, revision);
      dismissPending();
      setAmount('');
      setError(undefined);
      if (!contributionScope) setContributionNotice({ cents });
      closeContribution();
    } catch (cause) {
      const code = cause instanceof Error && 'code' in cause ? cause.code : undefined;
      if (contributionScope && code === 'MT410') {
        retireReversedRequest(request, cents);
        return;
      }
      const definite = !contributionScope || ['22023', '23505', '40001', '55000'].some((value) => code === value);
      if (definite) dismissPending();
      else {
        setCheckingReceipt(true);
        try {
          if (await resolvePending(request, cents)) return;
        } catch {
          // The original write may still have reached the server. Keep the
          // same amount, goal revision and request available for a retry.
        } finally {
          setCheckingReceipt(false);
        }
      }
      if (contributionScope && (code === '40001' || code === '55000')) {
        // A rejected retry may have followed a failed status check. Preserve
        // the amount, but require a fresh revision before another submission.
        setAmount(formatBudgetAmount(cents));
        setContributionDraft({ request: requestId('contribution') });
        setReceiptError(undefined);
        setError(code === '40001' ? 'This goal changed. Review its latest balance before trying again.'
          : 'Review the recorded contribution before adding another.');
        return;
      }
      if (contributionScope && definite) setContributionDraft({ request: requestId('contribution'), revision });
      setError(definite && cause instanceof Error ? cause.message
        : UNCONFIRMED_CONTRIBUTION);
    } finally {
      contributing.current = false;
    }
  }

  async function checkContribution() {
    if (!contributionReview || !active || !visible || disabled || checkingReceipt) return;
    setCheckingReceipt(true);
    setReceiptError(undefined);
    setError(undefined);
    try {
      const current = await contributionReview.onCheck(goal.id);
      if (reviewBalance && contributionDraft && !current.receipt) {
        if (current.goal.funding) {
          closeContribution();
          setReceiptError('This goal now tracks an account balance. Your manual contribution wasn’t recorded.');
          return;
        }
        setContributionDraft({ ...contributionDraft, revision: current.goal.revision });
        setError(`Review the new balance of ${formatMoney(current.goal.savedCents)} before saving.`);
        return;
      }
      if (!pendingContribution) return;
      const { request, cents, revision } = pendingContribution;
      // Check the exact request after refreshing the goal. A write at the
      // earlier revision can no longer commit once the goal has moved on.
      if (await resolvePending(request, cents) || current.receipt) return;
      if (current.goal.revision > revision) {
        if (queryClient.getQueryData<PendingContribution | null>(pendingKey)?.request !== request) return;
        queryClient.setQueryData(pendingKey, null);
        if (current.goal.funding) {
          closeContribution();
          setReceiptError('This goal now tracks an account balance. Your manual contribution wasn’t recorded.');
          return;
        }
        setAmount(formatBudgetAmount(cents));
        setContributionDraft({ request: requestId('contribution'), revision: current.goal.revision });
        setError(`This goal changed. Your ${formatMoney(cents)} entry wasn’t recorded. Review the new balance of ${formatMoney(current.goal.savedCents)} before saving.`);
        return;
      }
      setError('No matching entry yet. Retrying uses the same amount and request.');
    } catch {
      setReceiptError('Couldn’t check contribution status. Try again.');
    } finally {
      setCheckingReceipt(false);
    }
  }

  async function acknowledgeContribution() {
    if (!receipt || !contributionReview || !active || !visible || disabled || checkingReceipt || contributing.current) return;
    contributing.current = true;
    setReceiptError(undefined);
    setUnconfirmedAcknowledgment(undefined);
    try {
      await contributionReview.onAcknowledge(goal.id, receipt.id);
      actionFocus.request('record');
    } catch {
      setUnconfirmedAcknowledgment(receipt.id);
    } finally {
      contributing.current = false;
    }
  }

  const renderActions = (separateFromPlan: boolean, setupPlan?: ReactNode) => (
    editingContribution ? (
      <View role="group" accessibilityLabel={`Record a contribution for ${goal.name}`}
        {...inlineEscape(() => { if (!disabled && !checkingReceipt && !contributing.current) closeContribution(); })} className="gap-2">
        <MoneyField autoFocus
          label="Amount added to savings"
          accessibilityLabel={`Amount added to ${goal.name} savings`}
          value={pendingContribution ? formatBudgetAmount(pendingContribution.cents) : amount}
          onChange={(value) => { setAmount(value); setError(undefined); setRepeatId(undefined); }}
          editable={!disabled && !checkingReceipt && !pendingContribution && (!contributionScope || receiptReady)}
          returnKeyType="done" onSubmitEditing={() => { void addContribution(); }}
        />
        {error ? <ErrorNotice message={error} /> : null}
        {waitingForHistory ? recent.error || recent.isPaused ? (
          <ErrorNotice message="Couldn’t check recent contributions. Your entry hasn’t been sent."
            onRetry={() => { void recent.refetch(); }} />
        ) : <Text accessibilityLiveRegion="polite" className={GOAL_DETAIL}>Checking recent contributions…</Text> : null}
        {reviewingRepeat ? (
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={GOAL_DETAIL}>
            {`You already recorded ${formatMoney(match.amount_cents)} ${recordedAt ? 'on ' + recordedAt : 'in the last 24 hours'}. Only record this amount again for a separate deposit.`}
          </Text>
        ) : null}
        <View className="flex-row flex-wrap gap-2">
          {reviewBalance ? <Button label="Review latest balance" loading={checkingReceipt}
            disabled={disabled} onPress={() => { void checkContribution(); }} />
            : !checkBeforeRetry && !reviewingRepeat ? <Button label={pendingContribution ? 'Retry same contribution' : 'Save contribution'}
            onPress={() => { void addContribution(); }} loading={disabled}
            disabled={checkingReceipt || waitingForHistory || Boolean(contributionScope && !receiptReady)} /> : null}
          {pendingContribution ? <Button label="Check contribution status" variant={checkBeforeRetry ? 'primary' : 'secondary'} loading={checkingReceipt}
            disabled={disabled} onPress={() => { void checkContribution(); }} /> : null}
          <Button label={pendingContribution ? 'Close' : 'Cancel'} variant="ghost" disabled={disabled || checkingReceipt} onPress={closeContribution} />
          {reviewingRepeat ? <Button label={`Record another ${formatMoney(match.amount_cents)}`} loading={disabled}
            disabled={checkingReceipt || !receiptReady} onPress={() => { void addContribution(match.id); }} /> : null}
        </View>
      </View>
    ) : (
      <View className="flex-row flex-wrap gap-x-1 gap-y-0.5">
        {!receipt && (!funding || pendingContribution) && (!contributionScope || receiptReady || pendingContribution) ? (
          <SavingsGoalAction ref={actionFocus.target('record')} goalName={goal.name}
            label={pendingContribution ? 'Review pending contribution' : separateFromPlan ? 'Record separately' : 'Add contribution'}
            prominent={Boolean(pendingContribution) || !separateFromPlan} disabled={disabled || !active || !visible} onPress={() => {
            setContributionNotice(undefined);
            setReceiptError(undefined);
            setAmount(pendingContribution ? formatBudgetAmount(pendingContribution.cents) : '');
            setError(pendingContribution ? UNCONFIRMED_CONTRIBUTION : undefined);
            setContributionDraft(pendingContribution ?? { request: requestId('contribution'), revision: goal.revision });
          }} />
        ) : null}
        {funding && !accountUnavailable && onManageFunding ? <SavingsGoalAction goalName={goal.name} label="Manage account link"
          prominent={!pendingContribution && !balanceAction && !accountCheckFailed} disabled={disabled} onPress={onManageFunding} /> : null}
        {setupPlan}
      </View>
    )
  );

  return (
    <Card className={spacious ? 'min-w-0 gap-4 rounded-[22px] p-6' : 'min-w-0 gap-2.5 p-3.5 sm:p-4'}>
      <View className="min-w-0 gap-1">
        <Text ref={goalHeading} tabIndex={Platform.OS === 'web' ? -1 : undefined} accessibilityRole="header" aria-level={3} className={`min-w-0 font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${spacious ? 'text-2xl tracking-tight' : 'text-lg'}`}>{goal.name}</Text>
        {funding?.status === 'available' ? (
          <Text className={GOAL_DETAIL}>
            {funding.accountName} · {funding.basis === 'recorded' ? 'Recorded account balance' : 'Linked cash balance'}{funding.observedOn ? ` as of ${formatFullDate(funding.observedOn)}` : ''}
          </Text>
        ) : funding ? (
          <View className="mt-1 items-start gap-1 rounded-xl border border-ink-200 px-2.5 py-2 dark:border-ink-800">
            <Text accessibilityLiveRegion="polite" className="min-w-0 text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50">
              {accountUnavailable ? 'Tracking paused · Linked account unavailable' : 'Tracking paused · Balance needs an update'}
            </Text>
            {accountCheckFailed ? <Text className={GOAL_DETAIL}>Couldn’t check the linked account.</Text>
              : balanceAction ? <Text className={GOAL_DETAIL}>{balanceAction.detail}</Text>
              : balancePaused && !accountUnavailable && fundingAccess.checking
                ? <Text className={GOAL_DETAIL}>Checking the linked account…</Text>
                : balancePaused && !accountUnavailable && fundingAccess.paused
                  ? <Text className={GOAL_DETAIL}>Reconnect to check the linked account.</Text> : null}
            {accountCheckFailed ? (
              <SavingsGoalAction goalName={goal.name} label="Retry account check" prominent={!pendingContribution} disabled={disabled || editingContribution}
                onPress={() => { void fundingAccess.retry(); }} />
            ) : balanceAccount && balanceAction ? (
              <SavingsGoalAction ref={balanceTrigger} goalName={goal.name} label={balanceAction.label}
                prominent={!pendingContribution} disabled={disabled || editingContribution} onPress={() => {
                  if (!active || !visible || disabled || editingContribution) return;
                  if (Platform.OS !== 'web') remember('balance');
                  openModal({ pathname: '/account/[id]', params: { id: balanceAccount.id, ...(balanceAction.focus ? { focus: balanceAction.focus } : {}) } },
                    balanceTrigger.current, () => goalHeading.current);
                }} />
            ) : accountUnavailable && onManageFunding ? (
              <SavingsGoalAction goalName={goal.name} label="Manage account link" prominent={!pendingContribution}
                disabled={disabled || editingContribution} onPress={onManageFunding} />
            ) : null}
          </View>
        ) : <Text className={GOAL_DETAIL}>Manual tracking</Text>}
      </View>
      <View className={spacious ? 'min-w-0 flex-row items-stretch gap-4' : 'min-w-0 gap-2.5'}>
        <View className={`min-w-0 bg-mint-50 dark:bg-mint-950/60 ${spacious ? 'flex-[3] justify-center gap-3 rounded-2xl p-5' : 'gap-2 rounded-xl px-3 py-2.5'}`}>
          {projected && estimate ? (
            <>
              <View className="flex-row flex-wrap items-end justify-between gap-x-3 gap-y-1">
                <View className="min-w-0 max-w-full">
                  <Text className={GOAL_DETAIL}>{funding ? 'Counted toward goal' : 'Saved'}</Text>
                  <Text selectable className={`min-w-0 max-w-full font-semibold tracking-tight tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${spacious ? 'text-3xl' : 'text-xl'}`}>
                    {formatMoney(projected.savedCents)}
                  </Text>
                </View>
                <View className="min-w-0 max-w-full">
                  <Text className={GOAL_DETAIL}>Target savings</Text>
                  <Text className="min-w-0 text-base font-semibold tabular-nums text-ink-800 dark:text-ink-100 web:[overflow-wrap:anywhere]">
                    {formatMoney(goal.targetCents)}
                  </Text>
                </View>
              </View>
              <GoalProgress name={goal.name} progress={estimate.progress} />
              {!spacious || !goalReached ? <Text className={`min-w-0 text-sm font-semibold web:[overflow-wrap:anywhere] ${goalReached
                ? 'text-mint-800 dark:text-mint-200' : 'text-ink-800 dark:text-ink-200'}`}>
                {goalReached ? 'Goal reached' : `${formatMoney(estimate.remainingCents)} still needed`}
              </Text> : null}
            </>
          ) : <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">Target savings {formatMoney(goal.targetCents)}</Text>}
        </View>
        {spacious ? (
          <View className="min-w-0 flex-[2] justify-between gap-3 rounded-2xl bg-ink-50 p-5 dark:bg-ink-950/70">
            <View className="min-w-0 gap-1">
              {!goalReached ? <Text className={GOAL_DETAIL}>Estimated completion</Text> : null}
              <Text className="min-w-0 text-2xl font-semibold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                {completionDate ? formatMonthLabel(completionDate) : goalReached ? 'Goal reached'
                  : dateLabel ?? (estimate ? 'Set a monthly estimate' : 'Estimate unavailable')}
              </Text>
              {estimate?.months ? (
                <Text className={GOAL_DETAIL}>{completionDate ? `In ${estimate.months} ${estimate.months === 1 ? 'month' : 'months'} at ` : ''}{formatMoney(goal.monthlyCents)} per month</Text>
              ) : null}
              {goal.targetDate ? <Text className={GOAL_DETAIL}>Target {formatFullDate(goal.targetDate)}</Text> : null}
              {targetReview ? <Text className={`min-w-0 text-sm font-semibold web:[overflow-wrap:anywhere] ${deadlineTone}`}>{targetReview}</Text> : null}
            </View>
            <View className="flex-row flex-wrap gap-1">
              {pace}
              {projectionControl}
            </View>
          </View>
        ) : (
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <View className="min-w-[128px] max-w-full flex-1">
              <Text className="min-w-0 text-sm font-semibold text-ink-900 dark:text-ink-50">
                {goal.targetDate ? `Target ${formatFullDate(goal.targetDate)}` : 'No target date'}
              </Text>
              {targetReview ? <Text className={`min-w-0 max-w-full text-sm font-semibold ${deadlineTone}`}>{targetReview}</Text> : null}
              {dateLabel ? <Text className={GOAL_DETAIL}>{dateLabel} at {formatMoney(goal.monthlyCents)} per month</Text> : null}
            </View>
            {pace}
          </View>
        )}
      </View>
      {spacious ? projection : null}
      <View className="min-w-0 gap-2">
        {receipt ? (
          <View className="min-w-0 flex-row flex-wrap items-center justify-between gap-x-3 rounded-xl bg-mint-50 px-3 py-2 dark:bg-mint-950/60">
            <View className="min-w-0 shrink gap-1">
              <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-semibold text-mint-900 dark:text-mint-100">
                {`${pendingContribution ? 'Receipt for' : 'Recorded'} ${formatMoney(receipt.amount_cents)}`}
              </Text>
              {pendingContribution ? <Text className={GOAL_DETAIL} accessibilityLiveRegion="polite">
                {checkingReceipt || disabled ? 'Checking your contribution…'
                  : `This receipt may be for a different entry. Choose Done to review your pending ${formatMoney(pendingContribution.cents)} contribution.`}
              </Text> : null}
            </View>
            <View className="flex-row flex-wrap items-center gap-1">
              <SavingsGoalAction goalName={goal.name} label={historyOpen ? 'Hide contribution history' : 'View contribution history'}
                expanded={historyOpen} onPress={() => setHistoryOpen(!historyOpen)} />
              <SavingsGoalAction goalName={goal.name} label="Done" prominent disabled={disabled || checkingReceipt}
                onPress={() => { void acknowledgeContribution(); }} />
            </View>
          </View>
        ) : null}
        {contributionReview?.state === 'unavailable' && !funding ? (
          <Text className={GOAL_DETAIL}>Recording contributions is unavailable right now.</Text>
        ) : null}
        {receiptProblem ? <ErrorNotice message={receiptProblem} onRetry={() => { void checkContribution(); }} /> : null}
        {goal.revision != null && contributionReview ? <SavingsContributionPlan goal={goal} revision={goal.revision} today={today}
          active={active} visible={visible} disabled={disabled} renderActions={renderActions} /> : renderActions(false)}
        {contributionNotice && (!receipt || receipt.id !== contributionNotice.id) ? <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-mint-800 dark:text-mint-200">
          {contributionNotice.reversed ? `This ${formatMoney(contributionNotice.cents)} contribution was already undone. No new entry was added.`
            : `${formatMoney(contributionNotice.cents)} contribution recorded.`}
        </Text> : null}
      </View>
      {goal.revision != null ? <AutomatedSavings goal={goal} revision={goal.revision}
        active={active} visible={visible} disabled={disabled} onLink={onManageFunding} /> : null}
      <View className="min-w-0 flex-row flex-wrap items-start gap-x-4 border-t border-ink-200 dark:border-ink-800">
        {goal.revision != null ? <ContributionHistory id={goal.id} name={goal.name} revision={goal.revision}
          correction={contributionScope && contributionReview && !funding ? {
            scope: contributionScope, savedCents: goal.savedCents,
            blocked: disabled || !receiptReady || checkingReceipt || Boolean(pendingContribution || contributionDraft),
            refresh: async () => (await contributionReview.onCheck(goal.id)).goal.revision,
            reverse: async (id, cents, dueOn) => {
              if (contributing.current || goal.revision == null || queryClient.getQueryData(pendingKey)) {
                throw new Error('Check your pending contribution first.');
              }
              contributing.current = true;
              setContributionNotice((notice) => notice?.id === id ? undefined : notice);
              try {
                await contributionReview.onReverse(goal.id, goal.revision, id, cents, dueOn);
                setUnconfirmedAcknowledgment((previous) => previous === id ? undefined : previous);
              } finally {
                contributing.current = false;
              }
            },
          } : undefined}
          linked={Boolean(funding)} active={active} visible={visible} expanded={historyOpen} onToggle={setHistoryOpen} /> : null}
        {goal.revision != null && funding ? <SavingsTransferEvidence id={goal.id} name={goal.name} revision={goal.revision}
          canFindTransfers={!!funding.accountId} linkedAccountId={funding.status === 'account-unavailable' ? undefined : funding.accountId ?? undefined}
          active={active} visible={visible} /> : null}
        <View className={showOptions ? 'w-full min-w-0' : 'max-w-full'}>
          <Pressable accessibilityRole="button" accessibilityLabel={`Goal options for ${goal.name}`} aria-expanded={showOptions}
            aria-controls={showOptions ? optionsId : undefined} accessibilityState={{ expanded: showOptions }} onPress={() => setShowOptions(!showOptions)}
            className="min-h-11 flex-row items-center justify-between gap-2 rounded-lg text-ink-900 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300">
            <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">Goal options</Text>
            <DecorativeIcon name={showOptions ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
          </Pressable>
          {showOptions ? (
            <View nativeID={optionsId} className="gap-2 pb-2">
              <View className="flex-row flex-wrap gap-1">
                <SavingsGoalAction ref={editTrigger} goalName={goal.name} label="Edit goal" disabled={disabled || editBlocked} onPress={() => onEdit(editTrigger)} />
                {!funding && onManageFunding ? <SavingsGoalAction goalName={goal.name} label="Link account" disabled={disabled} onPress={onManageFunding} /> : null}
                {!spacious ? projectionControl : null}
              </View>
              {!spacious ? projection : null}
            </View>
          ) : null}
        </View>
      </View>
      {active && deadlineOpen ? <>
        <DialogFocusReturn fallback={deadlineTrigger} />
        <SavingsDeadlineDialog visible={visible} goal={goal} today={today} saving={disabled} onSave={onSaveEstimate} onClose={closeDeadline} />
      </> : null}
    </Card>
  );
}

export function SavingsGoals({
  goals, today, active, visible = true, saving, maxGoals, synced = false, remembered = false, goalEditor,
  contributionScope, contributionReview, onSave, onSaveEstimate, onContribution, onRemove, onManageFunding,
}: {
  goals: EditableSavingsGoal[];
  today: string;
  active: boolean;
  visible?: boolean;
  saving: boolean;
  maxGoals?: number;
  synced?: boolean;
  goalEditor?: Pick<ReturnType<typeof useSyncedGoalEditor>, 'pending' | 'check' | 'retry' | 'stopRetrying'>;
  contributionScope?: string;
  contributionReview?: SavingsContributionReview;
  remembered?: boolean;
  onSave: (goal: EditableSavingsGoal) => Promise<unknown>;
  onSaveEstimate: (goal: EditableSavingsGoal, change: SavingsEstimateChange) => Promise<unknown>;
  onContribution: (id: string, cents: number, requestId: string, revision?: number) => Promise<unknown>;
  onRemove: (id: string, revision?: number) => Promise<unknown>;
  onManageFunding?: (goal: EditableSavingsGoal) => void;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [errors, setErrors] = useState<EditorErrors>({});
  const [confirmRemoval, setConfirmRemoval] = useState(false);
  const [writeError, setWriteError] = useState<string>();
  const [notice, setNotice] = useState<string>();
  const addTrigger = useRef<View>(null);
  const section = useRef<Text>(null);
  const editTrigger = useRef<RefObject<View | null>>(null);
  const sessionNoticeId = useId();
  const sessionOnly = !synced && !remembered;
  const sessionNotice = Platform.OS === 'web'
    ? 'This goal clears when you sign out, switch accounts, close this tab, or reload it.'
    : 'Signing out or switching accounts clears this goal.';
  const removalWarningId = useId();
  const removalWarning = synced
    ? 'Mintea removes this synced goal, its contribution history and its transfer receipts from your account. Any automated savings schedule for this goal will end. Your bank accounts, transactions, and balances stay the same. Copies in saved archives can remain.'
    : 'This removes the local goal and the amount you entered on this device. Your actual savings stay the same.';
  const { width, fontScale } = useWindowDimensions();
  const spacious = Platform.OS === 'web' && goals.length === 1 && width / Math.max(1, fontScale) >= 1024;
  const fundingAccess = usePlanAccounts(synced && active && visible && goals.some(({ funding }) =>
    funding?.status === 'balance-unavailable' && Boolean(funding.accountId)));

  const latest = draft?.editing ? goals.find((goal) => goal.id === draft.id) : undefined;
  const conflict = Boolean(synced && draft?.editing && latest?.revision !== draft.revision);
  const pendingEdit = goalEditor?.pending;
  const pendingChange = pendingEdit?.change;
  const pendingCreate = pendingChange?.kind === 'save' && pendingChange.goal.revision === undefined;
  const editorBusy = saving || pendingEdit?.phase === 'checking';
  const editable = !editorBusy && !pendingEdit;
  const canAdd = maxGoals === undefined || goals.length < maxGoals;
  const dirty = draft !== null && (
    draft.name.trim() !== draft.original.name.trim() || draft.targetDate.trim() !== draft.original.targetDate.trim() ||
    !sameGoalAmount(draft.target, draft.original.target) || !sameGoalAmount(draft.monthly, draft.original.monthly, true) ||
    (!draft.linked && !sameGoalAmount(draft.saved, draft.original.saved, true))
  );

  function begin(goal?: EditableSavingsGoal, trigger?: RefObject<View | null>) {
    if (!active || !visible || !editable) return;
    if (trigger) editTrigger.current = trigger;
    else if (!goal) editTrigger.current = addTrigger;
    setErrors({});
    setConfirmRemoval(false);
    setWriteError(undefined);
    setNotice(undefined);
    const original = goal ? {
      name: goal.name,
      target: formatBudgetAmount(goal.targetCents),
      saved: formatBudgetAmount(goal.savedCents),
      monthly: formatBudgetAmount(goal.monthlyCents),
      targetDate: goal.targetDate ?? '',
    } : { name: '', target: '', saved: '', monthly: '', targetDate: '' };
    setDraft({ ...original, original, id: goal?.id ?? requestId('goal'), revision: goal?.revision,
      editing: !!goal, linked: !!goal?.funding });
  }

  function update(key: keyof EditorErrors, value: string) {
    if (!editable) return;
    setDraft((previous) => previous ? { ...previous, [key]: value } : null);
    setErrors((previous) => ({ ...previous, [key]: undefined }));
  }

  async function submit() {
    if (!draft || !active || !visible || !editable || conflict) return;
    setWriteError(undefined);
    const name = draft.name.trim();
    const targetCents = readPlanMoney(draft.target);
    const savedCents = draft.linked && latest ? latest.savedCents : readPlanMoney(draft.saved || '0');
    const monthlyCents = readPlanMoney(draft.monthly || '0');
    const targetDate = draft.targetDate.trim() || null;
    const nextErrors: EditorErrors = {};
    if (!name) nextErrors.name = 'Give your goal a name.';
    if (targetCents === null || targetCents === 0) nextErrors.target = 'Enter an amount greater than $0.';
    if (savedCents === null) nextErrors.saved = 'Enter a dollar amount with up to two decimals.';
    if (monthlyCents === null) nextErrors.monthly = 'Enter a dollar amount with up to two decimals.';
    if (targetDate && !isCashFlowDate(targetDate)) nextErrors.targetDate = 'Use YYYY-MM-DD, for example 2027-06-30.';
    setErrors(nextErrors);
    if (Object.keys(nextErrors).length || targetCents === null || savedCents === null || monthlyCents === null) return;

    try {
      await onSave({
        id: draft.id,
        revision: draft.revision,
        name, targetCents, savedCents, monthlyCents, targetDate,
      });
      if (!goalEditor) setNotice(draft.editing ? 'Goal updated.' : 'Goal created.');
      setDraft(null);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : 'Could not save this goal. Try again.');
    }
  }

  async function remove() {
    if (!draft?.editing || !active || !visible || !editable || conflict) return;
    setWriteError(undefined);
    try {
      await onRemove(draft.id, draft.revision);
      if (!goalEditor) setNotice('Goal removed.');
      setDraft(null);
    } catch (cause) {
      setWriteError(cause instanceof Error ? cause.message : 'Could not remove this goal. Try again.');
    }
  }

  async function reviewGoalChange(action: 'check' | 'retry' | 'stopRetrying') {
    if (!active || !visible || !goalEditor || editorBusy) return;
    setWriteError(undefined);
    if (!await goalEditor[action]()) return;
    if (action === 'stopRetrying' && !pendingCreate) {
      setConfirmRemoval(false);
      return;
    }
    setDraft((current) => current === draft ? null : current);
  }

  const review = pendingEdit && pendingEdit.phase !== 'writing' ? (
    <View className="gap-2">
      {pendingEdit.message ? <Text accessibilityLiveRegion="polite" className={GOAL_DETAIL}>{pendingEdit.message}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Check goal status" variant="secondary" disabled={editorBusy}
          loading={pendingEdit.phase === 'checking'} onPress={() => { void reviewGoalChange('check'); }} />
        {pendingEdit.phase === 'retry' ? (
          <>
            <Button label={pendingEdit.change.kind === 'remove' ? 'Retry same removal' : 'Retry same save'} disabled={editorBusy}
              onPress={() => { void reviewGoalChange('retry'); }} />
            <Button label={pendingCreate ? 'Check later' : 'Stop retrying'} variant="ghost" disabled={editorBusy}
              onPress={() => { void reviewGoalChange('stopRetrying'); }} />
          </>
        ) : null}
      </View>
    </View>
  ) : null;

  return (
    <View className="gap-4">
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text ref={section} tabIndex={-1} accessibilityRole="header" aria-level={2} className="min-w-0 shrink text-lg font-semibold text-ink-900 dark:text-ink-50">
          {synced ? 'Private savings goals' : 'Local savings goals'}
        </Text>
        {active && visible && canAdd ? <Button ref={addTrigger} label="New goal" onPress={() => begin()} disabled={!editable} /> : null}
      </View>
      {active && visible && !draft ? review : null}
      {!goals.length ? (
        <Card className="gap-1 rounded-[22px] p-4 sm:p-5">
          <Text accessibilityRole="header" aria-level={3} className="text-base font-semibold text-ink-900 dark:text-ink-50">
            {synced ? 'No synced goals yet' : 'No local goals yet'}
          </Text>
          <Text className={GOAL_DETAIL}>
            {synced ? 'Set a target and add what you’ve saved. You can link an eligible account after saving the goal.' : 'Add a target and record what you’ve already saved.'}
          </Text>
        </Card>
      ) : null}
      {draft && active ? (
        <>
          <DialogFocusReturn fallback={editTrigger.current ?? addTrigger} section={section} />
          <DraftReviewDialog visible={visible} dirty={dirty || Boolean(pendingEdit)} dismissOnBackdrop={false}
            discardMessage={pendingEdit ? 'You can check the pending goal change from Goals after closing this editor.' : 'Your unsaved goal changes will be cleared.'}
            headingLevel={2} title={draft.editing ? 'Edit savings goal' : synced ? 'New synced goal' : 'New local goal'}
            subtitle={`${synced ? 'Private sync' : remembered ? 'Saved on this device' : 'This session only'} · USD`} busy={editorBusy}
            close={() => { if (!editorBusy) setDraft(null); }}>
            {(_requestRemoval, requestClose) => (
              <>
                {writeError && !pendingEdit ? <ErrorNotice message={writeError} /> : null}
                {review}
                {conflict && !pendingEdit ? (
                  <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                    <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
                      {latest ? 'This goal changed on another device. Load the latest version to continue.' : 'This goal was removed or is no longer available.'}
                    </Text>
                    {latest ? <Button label="Load latest goal" variant="secondary" disabled={saving} onPress={() => begin(latest)} className="self-start" /> : null}
                  </View>
                ) : null}
                <Field label="Goal name" accessibilityLabel="Goal name" value={draft.name} onChangeText={(value) => update('name', value)} error={errors.name} maxLength={40} placeholder="Emergency fund" editable={editable} />
                <View className="flex-row flex-wrap gap-3">
                  <MoneyField label="Target amount" value={draft.target} onChange={(value) => update('target', value)} error={errors.target} editable={editable} />
                  {!draft.linked ? <MoneyField label="Current savings" value={draft.saved} onChange={(value) => update('saved', value)} error={errors.saved} editable={editable} /> : null}
                </View>
                <View className="flex-row flex-wrap gap-3">
                  <MoneyField label="Monthly amount for estimate" value={draft.monthly} onChange={(value) => update('monthly', value)} error={errors.monthly} editable={editable} />
                  <View className="min-w-0 basis-[220px] grow shrink">
                    <DateInput label="Target date (optional)" value={draft.targetDate} onChange={(value) => update('targetDate', value)}
                      today={today} optional editable={editable} error={errors.targetDate} />
                  </View>
                </View>
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                  {draft.linked ? 'Your linked account supplies the current savings amount.' : 'Enter your current savings. You can update this amount after a withdrawal.'}
                  {' The monthly amount is used for the goal’s completion estimate.'}
                </Text>
                {sessionOnly ? <Text nativeID={sessionNoticeId} className={GOAL_DETAIL}>{sessionNotice}</Text> : null}
                <View className="flex-row flex-wrap gap-2">
                  <Button label={synced ? 'Save synced goal' : sessionOnly ? 'Save for this session' : 'Save goal'}
                    describedBy={sessionOnly && Platform.OS === 'web' ? sessionNoticeId : undefined}
                    accessibilityHint={sessionOnly && Platform.OS !== 'web' ? sessionNotice : undefined}
                    disabled={conflict || !editable} loading={saving} onPress={() => { void submit(); }} />
                  <Button label="Cancel" variant="ghost" disabled={editorBusy} onPress={requestClose} />
                  {draft.editing ? <Button label="Remove goal" variant="ghost" disabled={conflict || !editable} onPress={() => setConfirmRemoval(true)} /> : null}
                </View>
                {confirmRemoval && draft.editing && !conflict ? (
                  <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                    <Text accessibilityRole="header" aria-level={3} className="font-semibold text-ink-900 dark:text-ink-50">Remove {draft.original.name}?</Text>
                    <Text nativeID={removalWarningId} className="text-sm text-ink-600 dark:text-ink-300">{removalWarning}</Text>
                    <View className="flex-row flex-wrap gap-2">
                      <Button label="Permanently remove goal" variant="danger" disabled={!editable}
                        describedBy={Platform.OS === 'web' ? removalWarningId : undefined}
                        accessibilityHint={Platform.OS === 'web' ? undefined : removalWarning}
                        onPress={() => { void remove(); }} />
                      <Button label="Keep goal" variant="ghost" disabled={editorBusy} onPress={() => setConfirmRemoval(false)} />
                    </View>
                  </View>
                ) : null}
              </>
            )}
          </DraftReviewDialog>
        </>
      ) : null}
      {notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-mint-800 dark:text-mint-200">{notice}</Text> : null}
      <View className="items-stretch gap-4 lg:flex-row lg:flex-wrap lg:items-start lg:justify-between">
        {goals.map((goal) => (
          <View key={goal.id} className={`min-w-0 w-full ${goals.length > 1 ? 'lg:w-[48.5%]' : spacious ? '' : 'lg:max-w-[680px]'}`}>
            <GoalCard
              key={synced ? contributionScope : 'local'}
              goal={goal}
              today={today}
              active={active}
              visible={visible}
              disabled={saving}
              editBlocked={Boolean(pendingEdit)}
              spacious={spacious}
              contributionScope={synced ? contributionScope : undefined}
              contributionReview={synced ? contributionReview : undefined}
              fundingAccess={fundingAccess}
              onEdit={(trigger) => begin(goal, trigger)}
              onSaveEstimate={onSaveEstimate}
              onContribution={async (cents, request, revision) => { await onContribution(goal.id, cents, request, revision); }}
              onManageFunding={onManageFunding ? () => onManageFunding(goal) : undefined}
            />
          </View>
        ))}
      </View>
      {maxGoals !== undefined && !canAdd ? <Text className="text-xs text-ink-500 dark:text-ink-400">Up to {maxGoals} goals fit in this workspace.</Text> : null}
      {goals.length || draft ? (
        <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
          Estimates assume contributions at the end of each month, starting next month, with no interest.
        </Text>
      ) : null}
    </View>
  );
}
