import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { onlineManager, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateAutomatedSavings, AUTOMATED_SAVINGS_HISTORY_PAGE, changeAutomatedSavings, formatFullDate, formatMoney,
  isSavingsSyncUnavailable, previewAutomatedSavings, profileQuery, readAutomatedSavings, reportingTimestampFormatter,
  type AutomatedSavingsAction, type AutomatedSavingsOccurrence, type AutomatedSavingsReview, type AutomatedSavingsRule,
  type AutomatedSavingsSnapshot, type EditableSavingsGoal, type UnresolvedAutomatedSavingsTransfer,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { withQueryDeadline, withRequestDeadline } from '../../lib/requestDeadline';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, ErrorNotice, IconBadge } from '../ui';
import { SavingsGoalAction } from './SavingsGoalAction';
import {
  FREQUENCY, getSavingsSchedule, newSavingsSchedule, SAVINGS_TRANSFER_PROGRAM, SavingsScheduleEditor,
  SavingsScheduleReview, TRANSFER_DETAIL, TRANSFER_HEADING, type SavingsScheduleDraft,
} from './AutomatedSavingsSchedule';

const subscribeOnline = (callback: () => void) => onlineManager.subscribe(callback);
const isOnline = () => onlineManager.isOnline();
const REVIEW_DURATION_MS = 10 * 60 * 1000;
const REQUEST_TIMEOUT_MS = 15_000;
const TRANSFER_STATUS_REFRESH_MS = 30_000;

const RULE_STATUS = { active: 'Active', paused: 'Paused', revoked: 'Revoked', completed: 'Completed' };
const VERIFICATION_NEEDED = 'Transfers need current verification for the original accounts and an available worker.';
const MOVE_LABEL = {
  scheduled: 'Scheduled', submitting: 'Confirming submission', pending: 'Processing', unknown: 'Confirming outcome',
  settled: 'Settled', failed: 'Failed', returned: 'Returned', skipped: 'Skipped',
};
const REVIEW_NEEDED = 'Provider review needed';
const SKIP_REASON = {
  'missed-date': 'The scheduled date passed.',
  inactive: 'The schedule was paused or revoked.',
  prerequisites: 'An account or program prerequisite changed.',
  'unverified-balance': 'Available checking funds could not be verified.',
  reserve: 'Checking funds would fall below your minimum.',
  'another-transfer': 'Another transfer from this checking account was still being confirmed.',
  cap: 'The schedule reached its maximum total.',
  provider: 'The transfer provider reported this outcome.',
};
const ACTION = {
  pause: {
    title: 'Pause transfers',
    details: 'Future transfers stop while the rule is paused. An already authorized transfer may still finish.',
    success: 'Future transfers paused.',
    status: 'paused',
  },
  resume: {
    title: 'Resume transfers',
    details: 'Transfers resume on the next scheduled date after today. Dates that passed while paused are skipped.',
    success: 'The transfer schedule resumed.',
    status: 'active',
  },
  revoke: {
    title: 'Revoke schedule',
    details: 'Stop future transfers on this schedule. An already authorized transfer may still finish, and its activity stays in history. A replacement needs a fresh review and authorization.',
    success: 'Future transfers revoked.',
    status: 'revoked',
  },
};

type HistoryCursor = Pick<AutomatedSavingsOccurrence, 'id' | 'date'>;
type OpenReview = { terms: AutomatedSavingsReview; deadline: number; wallDeadline: number };
type RuleChange = { action: AutomatedSavingsAction; rule: AutomatedSavingsRule };
type ActivationAttempt = { reviewId: string; previousRule?: AutomatedSavingsRule | null };

function matchesReviewedRule(reviewed: AutomatedSavingsRule, current?: AutomatedSavingsRule | null) {
  return current?.id === reviewed.id && current?.revision === reviewed.revision && current?.status === reviewed.status;
}

function confirmsRuleChange(change: RuleChange, current?: AutomatedSavingsRule | null) {
  return !!current && current.id === change.rule.id && current.revision > change.rule.revision && current.status === ACTION[change.action].status;
}

function timeRemaining(review: OpenReview) {
  return Math.min(review.deadline - performance.now(), review.wallDeadline - Date.now());
}

function errorCopy(cause: unknown, fallback: string) {
  return cause instanceof Error && 'code' in cause && ['40001', '22023', '42501', '55000'].includes(String(cause.code))
    ? cause.message : fallback;
}

export function AutomatedSavings({ goal, revision, active, visible, disabled, onLink }: {
  goal: EditableSavingsGoal;
  revision: number;
  active: boolean;
  visible: boolean;
  disabled: boolean;
  onLink?: () => void;
}) {
  const { client, session, sessionScope, isCurrentSession, mfaStatus } = useAuth();
  const calendar = useHouseholdCalendar();
  const requireCalendar = useRequireHouseholdCalendar();
  const fallbackProfile = useQuery({ ...profileQuery(client), enabled: !calendar });
  const profile = calendar?.profile ?? fallbackProfile;
  const userId = session?.user.id;
  const householdId = mfaStatus === 'ready' && userId && profile.data?.id === userId &&
    (calendar ? calendar.ready : profile.isSuccess && !profile.isPaused) ? profile.data.household_id : undefined;
  const online = useSyncExternalStore(subscribeOnline, isOnline, isOnline);
  const queryClient = useQueryClient();
  const scope = { householdId: householdId ?? '', goalId: goal.id };
  const scopeKey = ['automated-savings', userId, householdId, goal.id] as const;
  const queryKey = [...scopeKey, revision] as const;
  const ready = active && visible && !!householdId && online;
  const canReadTransfers = ready && isCurrentSession();

  const [dialog, setDialog] = useState<'setup' | 'review' | 'manage' | 'history'>();
  const [openedRevision, setOpenedRevision] = useState<number>();
  const [draft, setDraft] = useState<SavingsScheduleDraft>();
  const [openReview, setOpenReview] = useState<OpenReview>();
  const [expiredReviewId, setExpiredReviewId] = useState<string>();
  const [consent, setConsent] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [change, setChange] = useState<RuleChange>();
  const [pendingChange, setPendingChange] = useState<RuleChange>();
  const [pendingActivation, setPendingActivation] = useState<ActivationAttempt>();
  const [returnAction, setReturnAction] = useState<AutomatedSavingsAction>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const working = useRef<AbortController | null>(null);
  const pendingRuleChange = useRef<RuleChange | undefined>(undefined);
  const view = useMemo(() => ({}), [active, visible, disabled, sessionScope, householdId, goal.id, revision, online,
    dialog, openReview, consent, change]);
  const liveView = useRef<object | null>(null);
  const owner = useRef({ sessionScope, householdId, goalId: goal.id });
  const mainTrigger = useRef<View>(null);
  const historyTrigger = useRef<View>(null);
  const manageTrigger = useRef<View>(null);
  const sectionHeading = useRef<Text>(null);

  useLayoutEffect(() => {
    liveView.current = view;
    const previous = owner.current;
    const ownerChanged = previous.sessionScope !== sessionScope || previous.goalId !== goal.id ||
      (householdId && previous.householdId && previous.householdId !== householdId);
    owner.current = { sessionScope, householdId: householdId ?? previous.householdId, goalId: goal.id };
    setBusy(false);
    if (ownerChanged) {
      pendingRuleChange.current = undefined;
      setPendingChange(undefined);
      setPendingActivation(undefined);
      setNotice('');
      setError('');
    }
    if (ownerChanged || !active || !visible || !householdId) {
      setDialog(undefined);
      setChange(undefined);
      setOpenReview(undefined);
      setConsent(false);
    }
    return () => {
      liveView.current = null;
      working.current?.abort();
      working.current = null;
    };
  }, [view, active, visible, sessionScope, householdId, goal.id]);

  useEffect(() => {
    if (!openReview) return;
    const expire = () => setExpiredReviewId(openReview.terms.id);
    const remaining = timeRemaining(openReview);
    if (remaining <= 0) {
      expire();
      return;
    }
    const timeout = setTimeout(expire, remaining);
    return () => clearTimeout(timeout);
  }, [openReview]);

  const snapshot = useQuery({
    queryKey,
    queryFn: ({ signal }) => withQueryDeadline(signal, (timeout) => readAutomatedSavings(client, scope, undefined, timeout),
      'Couldn’t check test savings transfers.'),
    enabled: canReadTransfers,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: ({ state }) => {
      if (!canReadTransfers) return false;
      if (dialog) return TRANSFER_STATUS_REFRESH_MS;
      // An active rule can recover after its worker becomes available again.
      // A failed read can retain the last result for deciding when to retry.
      if (state.status === 'pending') return false;
      const rule = state.data?.rule;
      return state.data?.unresolvedTransfer || rule?.status === 'active'
        ? TRANSFER_STATUS_REFRESH_MS : false;
    },
    refetchIntervalInBackground: false,
    retry: false,
  });
  const history = useInfiniteQuery({
    queryKey: [...queryKey, 'history'],
    queryFn: ({ pageParam, signal }) => withQueryDeadline(signal, (timeout) => readAutomatedSavings(client, scope, pageParam, timeout),
      'Couldn’t load transfer activity.'),
    initialPageParam: undefined as HistoryCursor | undefined,
    getNextPageParam: (page) => page.history.length > AUTOMATED_SAVINGS_HISTORY_PAGE
      ? page.history[AUTOMATED_SAVINGS_HISTORY_PAGE - 1] : undefined,
    enabled: canReadTransfers && dialog === 'history',
    refetchOnWindowFocus: 'always',
    refetchInterval: canReadTransfers && dialog === 'history' ? TRANSFER_STATUS_REFRESH_MS : false,
    refetchIntervalInBackground: false,
    retry: false,
  });

  const data = householdId ? snapshot.data : undefined;
  const verifiedSnapshot = canReadTransfers && snapshot.isSuccess && !snapshot.isPaused && !snapshot.isPlaceholderData;
  const unresolvedTransfer = verifiedSnapshot ? data?.unresolvedTransfer : undefined;
  // A cached rule keeps Manage and Transfer activity reachable for rechecking.
  const rule = data?.rule;
  const setup = data?.setup;
  const ruleReady = verifiedSnapshot && !snapshot.isFetching;
  const activationKnown = !!pendingActivation && ruleReady && rule?.id === pendingActivation.reviewId;
  const needsCheck = !!pendingChange || (!!pendingActivation && !activationKnown);
  const canManage = !needsCheck && (rule?.status === 'active' || rule?.status === 'paused');
  const canStart = verifiedSnapshot && !!setup && !needsCheck && !canManage;
  const eligibleSavings = data?.eligibleSavingsNames ?? [];
  const canLink = verifiedSnapshot && !needsCheck && eligibleSavings.length > 0 && !setup && !!onLink;
  const replacementUnavailable = Boolean(rule && !needsCheck && !canManage && !setup && verifiedSnapshot);
  const changed = openedRevision !== revision;
  const actionBlocked = !ready || disabled;
  const hasHistory = !!rule || !!data?.history.length || !!unresolvedTransfer;
  const program = verifiedSnapshot ? rule?.provider ?? setup?.provider : undefined;
  const offer = openReview?.terms;
  const confirmedRule = verifiedSnapshot && offer && rule?.id === offer.id ? rule : undefined;
  const reviewExpired = !!offer && (expiredReviewId === offer.id || (!!setup && offer.startOn <= setup.today));

  function open(next: 'setup' | 'manage' | 'history') {
    if (!ready || busy || (needsCheck && next !== 'history') || (next === 'setup' && !canStart)) return;
    if (activationKnown) setPendingActivation(undefined);
    if (next === 'setup' && setup) setDraft(newSavingsSchedule(setup, rule));
    setOpenedRevision(revision);
    setAttempted(false);
    setConsent(false);
    setChange(undefined);
    setReturnAction(undefined);
    setOpenReview(undefined);
    setError('');
    setNotice('');
    setDialog(next);
  }

  function refreshSchedules() {
    void queryClient.invalidateQueries({ queryKey: scopeKey }).catch(() => {});
  }

  async function perform<T>(operation: (signal: AbortSignal) => Promise<T>, done: (result: T) => void, failure: string,
    refresh = false, requireOpenRevision = true) {
    if (actionBlocked || (requireOpenRevision && changed) || liveView.current !== view || working.current || !isOnline() || !isCurrentSession()) return;
    const controller = new AbortController();
    const current = () => working.current === controller && isCurrentSession();
    working.current = controller;
    setBusy(true);
    setError('');
    try {
      requireCalendar();
      const result = await withRequestDeadline(operation, failure, REQUEST_TIMEOUT_MS, controller);
      if (current()) done(result);
    } catch (cause) {
      if (current()) setError(errorCopy(cause, failure));
    } finally {
      if (working.current === controller) {
        const refreshCurrent = refresh && current();
        working.current = null;
        setBusy(false);
        if (refreshCurrent) refreshSchedules();
      }
    }
  }

  function preview() {
    if (!ruleReady || !setup || !draft || needsCheck) return;
    setAttempted(true);
    const { input, source } = getSavingsSchedule(draft, setup);
    if (!input || !source) return;
    // Start the elapsed time at request dispatch. The server validates the
    // exact expiry independently, including the reporting day rolling over.
    const deadline = performance.now() + REVIEW_DURATION_MS;
    const wallDeadline = Date.now() + REVIEW_DURATION_MS;
    void perform(
      (signal) => previewAutomatedSavings(client, scope, { ...input, goalRevision: revision }, signal),
      (result) => {
        if (result.sourceName !== source.name) {
          setError('The checking account name changed. Review the updated account choices and try again.');
          refreshSchedules();
          return;
        }
        setOpenReview({ terms: result, deadline, wallDeadline });
        setConsent(false);
        setDialog('review');
      },
      'Couldn’t prepare this review. Check the eligible accounts and try again.',
    );
  }

  function activate() {
    if (dialog !== 'review' || !openReview || !consent || confirmedRule || !ruleReady ||
        (pendingActivation && pendingActivation.reviewId !== openReview.terms.id && !activationKnown)) return;
    const { terms } = openReview;
    if (reviewExpired || timeRemaining(openReview) <= 0) {
      setExpiredReviewId(terms.id);
      return;
    }
    const attempt = pendingActivation?.reviewId === terms.id ? pendingActivation : {
      reviewId: terms.id, previousRule: queryClient.getQueryData<AutomatedSavingsSnapshot>(queryKey)?.rule,
    };
    void perform(
      (signal) => {
        setPendingActivation(attempt);
        setNotice('');
        return activateAutomatedSavings(client, scope, terms, consent, signal);
      },
      (confirmed) => {
        if (confirmed.id !== terms.id) throw new Error('Unexpected schedule confirmation.');
        const cached = queryClient.getQueryData<AutomatedSavingsSnapshot>(queryKey)?.rule;
        const newer = cached && (cached.id === confirmed.id ? cached.revision > confirmed.revision
          : !matchesReviewedRule(cached, attempt.previousRule));
        if (newer) {
          setNotice(`Current test schedule: ${RULE_STATUS[cached.status]}.`);
        } else {
          queryClient.setQueryData<AutomatedSavingsSnapshot>(queryKey, (data) => data && { ...data, rule: confirmed });
          setNotice(confirmed.status === 'active' ? 'Your test transfer schedule is active.' : `This schedule is ${confirmed.status}.`);
        }
        setPendingActivation(undefined);
        setDialog(undefined);
        setOpenReview(undefined);
        setConsent(false);
      },
      'Couldn’t confirm activation. Retry this review or close it and check the current schedule.',
      true,
    );
  }

  function backToSchedule() {
    if (!change || working.current) return;
    setReturnAction(change.action);
    setChange(undefined);
    setError('');
  }

  function confirmChange() {
    if (!change || pendingRuleChange.current || !ruleReady || !matchesReviewedRule(change.rule, rule)) return;
    void perform(
      async (signal) => {
        pendingRuleChange.current = change;
        setPendingChange(change);
        setNotice('');
        const current = await readAutomatedSavings(client, scope, undefined, signal);
        if (signal.aborted || !isCurrentSession()) throw new Error('This transfer review is no longer current.');
        requireCalendar();
        if (!matchesReviewedRule(change.rule, current.rule)) throw new Error('This schedule changed. Check its current status.');
        return changeAutomatedSavings(client, scope, change.rule, change.action, signal);
      },
      (confirmed) => {
        if (!confirmsRuleChange(change, confirmed)) throw new Error('Couldn’t confirm the schedule change.');
        const cached = queryClient.getQueryData<AutomatedSavingsSnapshot>(queryKey)?.rule;
        if (cached && (cached.id !== confirmed.id || cached.revision > confirmed.revision)) {
          throw new Error('A more recent test schedule is available.');
        }
        queryClient.setQueryData<AutomatedSavingsSnapshot>(queryKey, (data) => data &&
          data.rule?.id === confirmed.id && data.rule.revision < confirmed.revision ? { ...data, rule: confirmed } : data);
        setNotice(ACTION[change.action].success);
        pendingRuleChange.current = undefined;
        setPendingChange(undefined);
        setDialog(undefined);
      },
      'Couldn’t confirm the schedule change. Check its current status before trying again.',
      true,
    );
  }

  function checkCurrentSchedule() {
    if (!needsCheck || (pendingChange && pendingRuleChange.current !== pendingChange)) return;
    void perform(async (signal) => {
      const cancel = () => { void queryClient.cancelQueries({ queryKey, exact: true }); };
      signal.addEventListener('abort', cancel, { once: true });
      try {
        const result = await snapshot.refetch({ cancelRefetch: true, throwOnError: true });
        if (!result.isSuccess || !result.data) throw new Error('Transfer status is unavailable.');
        return result.data;
      } finally {
        signal.removeEventListener('abort', cancel);
      }
    }, (current) => {
      pendingRuleChange.current = undefined;
      setPendingChange(undefined);
      setPendingActivation(undefined);
      setChange(undefined);
      if (!current.rule) setDialog(undefined);
      setNotice(pendingChange && confirmsRuleChange(pendingChange, current.rule) ? ACTION[pendingChange.action].success
        : current.rule ? `Current test schedule: ${RULE_STATUS[current.rule.status]}.` : 'There is no current test schedule.');
    }, 'Couldn’t check the current schedule. Try checking again.', false, false);
  }

  if (isSavingsSyncUnavailable(snapshot.error) || !householdId) return null;
  if (!setup && !hasHistory && !canLink && !snapshot.isError && !dialog && !needsCheck) return null;

  const reviewTitle = confirmedRule ? 'Saved transfer schedule' : 'Review transfer authorization';
  const recovery = needsCheck ? (
    <View className="items-start gap-2">
      {!busy ? <ErrorNotice message={error || 'The schedule change is unconfirmed. Check its current status before trying again.'} /> : null}
      <Button label="Check current schedule" variant="secondary" loading={busy} disabled={actionBlocked || busy}
        onPress={checkCurrentSchedule} />
    </View>
  ) : null;
  const statusError = snapshot.isError && !needsCheck ? <ErrorNotice message="Couldn’t check test savings transfers."
    onRetry={online ? () => { void snapshot.refetch(); } : undefined} /> : null;
  const title = dialog === 'setup' ? 'Schedule test transfers' : dialog === 'review' ? reviewTitle
    : dialog === 'history' ? 'Test transfer activity' : needsCheck ? 'Check transfer status' : change ? ACTION[change.action].title : 'Manage test transfers';

  return (
    <View className="min-w-0 gap-2 rounded-2xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950/70 sm:p-4">
      <View className="flex-row items-start gap-3">
        <IconBadge name="repeat-outline" size={38} tone={program ? 'accent' : 'neutral'} />
        <View className="min-w-0 flex-1 gap-1">
          <Text ref={sectionHeading} tabIndex={-1} accessibilityRole="header" aria-level={4} className={TRANSFER_HEADING}>Test savings transfers</Text>
          {program ? <Text className="text-xs font-semibold text-mint-800 dark:text-mint-200">
            {SAVINGS_TRANSFER_PROGRAM[program]}{rule && !needsCheck ? ` · ${RULE_STATUS[rule.status]}` : ''}
          </Text> : null}
          {needsCheck || !verifiedSnapshot ? null : rule ? (
            <>
              <Text className={TRANSFER_DETAIL}>{formatMoney(rule.amountCents)} · {FREQUENCY[rule.cadence]}</Text>
              {rule.status === 'active' && rule.nextOn && rule.ready !== false ? <Text className={TRANSFER_DETAIL}>Next scheduled attempt {formatFullDate(rule.nextOn)}</Text> : null}
              {canManage && rule.ready === false ? (
                <Text className={TRANSFER_DETAIL}>{VERIFICATION_NEEDED}</Text>
              ) : null}
              {replacementUnavailable && online ? (
                <Text accessibilityLiveRegion="polite" className={TRANSFER_DETAIL}>
                  {snapshot.isFetching ? 'Checking current transfer eligibility…' : canLink
                    ? 'Link an eligible savings account to review a new schedule.'
                    : 'A new schedule needs verified accounts, active test enrollment, and an available transfer service.'}
                </Text>
              ) : null}
            </>
          ) : (
            <Text className={TRANSFER_DETAIL}>
              {setup ? `Schedule recurring test transfers into ${setup.destination}.`
                : canLink ? `Choose an enrolled savings account for this goal. ${eligibleSavings.join(', ')}`
                : snapshot.isFetching ? 'Checking transfer enrollment…' : 'Test transfers require an enrolled workspace with verified checking and savings accounts.'}
            </Text>
          )}
        </View>
      </View>
      {!dialog || dialog === 'history' ? statusError : null}
      {!online ? <Text className={TRANSFER_DETAIL}>Connect to manage test savings transfers.</Text> : null}
      {unresolvedTransfer && !dialog ? <UnresolvedTransferNotice transfer={unresolvedTransfer} /> : null}
      {canManage || canStart || hasHistory || canLink ? <View className="flex-row flex-wrap gap-1">
        {canManage || canStart ? <SavingsGoalAction ref={mainTrigger} goalName={goal.name} prominent disabled={actionBlocked || busy}
          label={canManage ? 'Manage transfers' : rule ? 'Set up new schedule' : 'Set up transfers'} onPress={() => open(canManage ? 'manage' : 'setup')} /> : null}
        {hasHistory ? <SavingsGoalAction ref={historyTrigger} goalName={goal.name} disabled={actionBlocked || busy}
          label="Transfer activity" onPress={() => open('history')} /> : null}
        {canLink && onLink ? <SavingsGoalAction goalName={goal.name} prominent={!canManage} disabled={actionBlocked || busy}
          label={goal.funding ? 'Review goal account' : 'Link savings account'} onPress={onLink} /> : null}
        {replacementUnavailable && !canLink ? <SavingsGoalAction goalName={goal.name} disabled={actionBlocked || busy || snapshot.isFetching}
          label="Check transfer eligibility" onPress={() => { void snapshot.refetch(); }} /> : null}
      </View> : null}
      {verifiedSnapshot && notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-mint-800 dark:text-mint-200">{notice}</Text> : null}
      {!dialog ? recovery : null}

      {active && dialog ? (
        <>
          <DialogFocusReturn fallback={dialog === 'history' ? historyTrigger : mainTrigger} section={sectionHeading} />
          <BudgetDialog title={title} subtitle={goal.name} visible={visible} busy={busy}
            focusTarget={dialog === 'manage' && !needsCheck && !change && returnAction ? manageTrigger : undefined}
            focusKey={needsCheck && dialog === 'manage' ? 'check-status' : change?.action ?? dialog}
            close={() => {
              if (working.current) return;
              if (dialog === 'manage' && change && !needsCheck) backToSchedule();
              else {
                if (confirmedRule) setPendingActivation(undefined);
                setDialog(undefined);
              }
            }}>
            {changed && dialog !== 'history' ? <ErrorNotice message="This goal changed. Close this dialog and review the latest goal." /> : null}
            {!online ? <ErrorNotice message="Connect to check the current schedule." /> : null}
            {dialog !== 'history' ? statusError : null}
            {error && !confirmedRule && (!needsCheck || dialog === 'review') ? <ErrorNotice message={error} /> : null}
            {dialog === 'setup' && setup && draft ? (
              <>
                {rule ? <Text className={TRANSFER_DETAIL}>Review these settings and choose a maximum total for the new schedule.</Text> : null}
                <SavingsScheduleEditor setup={setup} draft={draft} setDraft={setDraft} attempted={attempted}
                  busy={busy} disabled={actionBlocked || changed || !ruleReady} submit={preview} />
              </>
            ) : null}
            {dialog === 'setup' && verifiedSnapshot && !setup ? <ErrorNotice message="Transfer enrollment changed. Close this dialog and check the eligible accounts." /> : null}
            {dialog === 'review' && confirmedRule ? (
              <>
                <Text accessibilityLiveRegion="polite" className={TRANSFER_DETAIL}>Your authorization was recorded.</Text>
                <RuleDetails rule={confirmedRule} />
                <Button label="Done" className="self-start" disabled={busy} onPress={() => {
                  setPendingActivation(undefined);
                  setDialog(undefined);
                }} />
              </>
            ) : dialog === 'review' && offer ? (
              <SavingsScheduleReview review={offer} consent={consent} setConsent={setConsent} busy={busy}
                disabled={actionBlocked || changed || !ruleReady} expired={reviewExpired} confirm={activate}
                back={() => { setOpenReview(undefined); setConsent(false); setError(''); setDialog(needsCheck ? undefined : 'setup'); }} />
            ) : null}
            {dialog === 'manage' && needsCheck ? recovery : null}
            {dialog === 'manage' && rule && !needsCheck ? (
              <>
                {verifiedSnapshot ? <RuleDetails rule={rule} /> : null}
                {verifiedSnapshot && canManage && rule.ready === false ? <Text className={TRANSFER_DETAIL}>{VERIFICATION_NEEDED}</Text> : null}
                {change ? (
                  <View className="gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                    <Text className={TRANSFER_DETAIL}>{ACTION[change.action].details}</Text>
                    <View className="flex-row flex-wrap gap-2">
                      <Button label={ACTION[change.action].title} loading={busy} disabled={actionBlocked || changed || !ruleReady || !matchesReviewedRule(change.rule, rule)}
                        variant={change.action === 'revoke' ? 'danger' : 'primary'} onPress={confirmChange} />
                      <Button label="Back to schedule" variant="ghost" disabled={busy} onPress={backToSchedule} />
                    </View>
                    {!matchesReviewedRule(change.rule, rule) ? <ErrorNotice message="This schedule changed. Go back to review its current status." /> : null}
                  </View>
                ) : canManage ? (
                  <>
                    <Text className={TRANSFER_DETAIL}>To change the amount, dates or accounts, revoke this schedule and review a new one.</Text>
                    <View className="flex-row flex-wrap gap-2">
                      {rule.status === 'active' ? <Button {...(returnAction === 'pause' ? { ref: manageTrigger } : {})} label="Pause…" variant="secondary" disabled={actionBlocked || changed || !ruleReady}
                        onPress={() => setChange({ action: 'pause', rule })} /> : null}
                      {rule.status === 'paused' ? <Button {...(returnAction === 'resume' ? { ref: manageTrigger } : {})} label="Resume…" variant="secondary" disabled={actionBlocked || changed || !ruleReady || rule.ready === false || !setup}
                        onPress={() => setChange({ action: 'resume', rule })} /> : null}
                      <Button {...(returnAction === 'revoke' ? { ref: manageTrigger } : {})} label="Revoke…" variant="ghost" disabled={actionBlocked || changed || !ruleReady}
                        onPress={() => setChange({ action: 'revoke', rule })} />
                    </View>
                  </>
                ) : null}
              </>
            ) : null}
            {dialog === 'history' && online ? (
              <>
                {unresolvedTransfer ? <UnresolvedTransferNotice transfer={unresolvedTransfer} /> : null}
                {history.isError ? <ErrorNotice message="Couldn’t load transfer activity." onRetry={() => { void history.refetch(); }} /> : null}
                {history.isPending ? <Text accessibilityLiveRegion="polite" className={TRANSFER_DETAIL}>Loading transfer activity…</Text> : null}
                {history.isSuccess ? (
                  <TransferHistory pages={history.data.pages.map((page) => page.history.slice(0, AUTOMATED_SAVINGS_HISTORY_PAGE))}
                    events={history.data.pages[0]?.events ?? []} timezone={history.data.pages[0]?.rule?.timezone} />
                ) : null}
                {history.hasNextPage ? <Button label="Load older transfers" variant="secondary" className="self-start"
                  loading={history.isFetchingNextPage} onPress={() => { void history.fetchNextPage(); }} /> : null}
              </>
            ) : null}
          </BudgetDialog>
        </>
      ) : null}
    </View>
  );
}

function transferGuidance(requiresReview: boolean, sourceName?: string | null) {
  const source = sourceName ? `“${sourceName}”` : 'the original checking account';
  return requiresReview
    ? `The transfer records disagree. Contact support with the date and amount. Mintea skips scheduled transfers from ${source} until the issue is resolved.`
    : `Mintea skips scheduled transfers from ${source} while the provider confirms the result.`;
}

function UnresolvedTransferNotice({ transfer }: { transfer: UnresolvedAutomatedSavingsTransfer }) {
  return (
    <View className="gap-1 rounded-xl border border-amber-300 bg-amber-50 px-3 py-2.5 dark:border-amber-800 dark:bg-amber-950">
      <Text className="text-sm font-semibold text-amber-900 dark:text-amber-100">
        {transfer.requiresReview ? REVIEW_NEEDED : MOVE_LABEL[transfer.status]}
      </Text>
      <Text className={TRANSFER_DETAIL}>{formatFullDate(transfer.date)} · {formatMoney(transfer.amountCents)}</Text>
      <Text className={TRANSFER_DETAIL}>{transferGuidance(transfer.requiresReview, transfer.sourceName)}</Text>
      {transfer.sourceName ? null : <Text className={TRANSFER_DETAIL}>Details for the original checking account are unavailable.</Text>}
    </View>
  );
}

function RuleDetails({ rule }: { rule: AutomatedSavingsRule }) {
  return (
    <View className="gap-1.5 rounded-xl bg-mint-50 p-4 dark:bg-mint-950">
      <Text className={TRANSFER_HEADING}>{RULE_STATUS[rule.status]} · {SAVINGS_TRANSFER_PROGRAM[rule.provider]}</Text>
      <Text className={TRANSFER_DETAIL}>{formatMoney(rule.amountCents)} · {FREQUENCY[rule.cadence]}</Text>
      <Text className={TRANSFER_DETAIL}>{rule.sourceName ?? 'Checking account unavailable'} → {rule.destinationName ?? 'Savings account unavailable'}</Text>
      <Text className={TRANSFER_DETAIL}>Ends {formatFullDate(rule.endOn)} · {rule.timezone}</Text>
      <Text className={TRANSFER_DETAIL}>Checking minimum {formatMoney(rule.reserveCents)}</Text>
      <Text className={TRANSFER_DETAIL}>{formatMoney(rule.committedCents)} authorized of {formatMoney(rule.capCents)} maximum</Text>
    </View>
  );
}

function TransferHistory({ pages, events, timezone }: {
  pages: AutomatedSavingsOccurrence[][];
  events: { action: string; reason: string | null; at: string }[];
  timezone: string | undefined;
}) {
  const entries = [...new Map(pages.flat().map((entry) => [entry.id, entry])).values()];
  const formatTimestamp = timezone ? reportingTimestampFormatter(timezone) : undefined;

  return (
    <>
      <View className="gap-2">
        <Text accessibilityRole="header" aria-level={3} className={TRANSFER_HEADING}>Scheduled transfers</Text>
        {!entries.length ? <Text className={TRANSFER_DETAIL}>No scheduled dates have been processed yet.</Text> : null}
        {entries.map((entry) => (
          <View key={entry.id} className="gap-1 rounded-xl border border-ink-200 px-3 py-2.5 dark:border-ink-800">
            <View className="flex-row flex-wrap items-center justify-between gap-x-3">
              <Text className={TRANSFER_HEADING}>{formatFullDate(entry.date)}</Text>
              <Text className="font-semibold tabular-nums text-ink-900 dark:text-ink-50">{formatMoney(entry.amountCents)}</Text>
            </View>
            <Text className={TRANSFER_DETAIL}>{entry.requiresReview ? REVIEW_NEEDED : MOVE_LABEL[entry.status]} · {SAVINGS_TRANSFER_PROGRAM[entry.provider]}</Text>
            {entry.reason ? <Text className={TRANSFER_DETAIL}>{SKIP_REASON[entry.reason]}</Text> : null}
            {entry.status === 'unknown' ? <Text className="text-sm leading-5 text-amber-800 dark:text-amber-200">
              {transferGuidance(entry.requiresReview)}
            </Text> : null}
          </View>
        ))}
      </View>
      {events.length ? <View className="gap-2">
        <Text accessibilityRole="header" aria-level={3} className={TRANSFER_HEADING}>Latest schedule changes</Text>
        {events.map((event, index) => (
          <View key={`${event.at}-${index}`} className="flex-row flex-wrap justify-between gap-x-3 border-b border-ink-100 py-1.5 dark:border-ink-800">
            <Text className={`${TRANSFER_DETAIL} capitalize`}>{event.action}{event.reason === 'prerequisites' ? ' · Accounts need review' : ''}</Text>
            <Text className={TRANSFER_DETAIL}>{formatTimestamp?.(new Date(event.at)) ?? formatFullDate(event.at.slice(0, 10))}</Text>
          </View>
        ))}
      </View> : null}
    </>
  );
}
