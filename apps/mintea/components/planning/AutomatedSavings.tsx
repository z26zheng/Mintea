import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { onlineManager, useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  activateAutomatedSavings, AUTOMATED_SAVINGS_HISTORY_PAGE, changeAutomatedSavings, formatFullDate, formatMoney,
  isSavingsSyncUnavailable, previewAutomatedSavings, profileQuery, readAutomatedSavings, reportingTimestampFormatter,
  type AutomatedSavingsAction, type AutomatedSavingsOccurrence, type AutomatedSavingsReview, type AutomatedSavingsRule,
  type EditableSavingsGoal,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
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

const RULE_STATUS = { active: 'Active', paused: 'Paused', revoked: 'Revoked', completed: 'Completed' };
const MOVE_LABEL = {
  scheduled: 'Scheduled', submitting: 'Confirming submission', pending: 'Processing', unknown: 'Confirming outcome',
  settled: 'Settled', failed: 'Failed', returned: 'Returned', skipped: 'Skipped',
};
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
  },
  resume: {
    title: 'Resume transfers',
    details: 'Transfers resume on the next scheduled date after today. Dates that passed while paused are skipped.',
    success: 'The transfer schedule resumed.',
  },
  revoke: {
    title: 'Revoke schedule',
    details: 'End this authorization for future transfers. An already authorized transfer may still finish. You can still view its history.',
    success: 'Future transfers revoked.',
  },
};

type HistoryCursor = Pick<AutomatedSavingsOccurrence, 'id' | 'date'>;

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
  const { client, session, mfaStatus } = useAuth();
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
  const queryKey = ['automated-savings', userId, householdId, goal.id, revision] as const;
  const ready = active && visible && !!householdId && online;

  const [dialog, setDialog] = useState<'setup' | 'review' | 'manage' | 'history'>();
  const [openedRevision, setOpenedRevision] = useState<number>();
  const [draft, setDraft] = useState<SavingsScheduleDraft>();
  const [offer, setOffer] = useState<AutomatedSavingsReview>();
  const [consent, setConsent] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const [change, setChange] = useState<{ action: AutomatedSavingsAction; rule: AutomatedSavingsRule }>();
  const [returnAction, setReturnAction] = useState<AutomatedSavingsAction>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [notice, setNotice] = useState('');
  const working = useRef(false);
  const viewVersion = useRef(0);
  const mainTrigger = useRef<View>(null);
  const historyTrigger = useRef<View>(null);
  const manageTrigger = useRef<View>(null);
  const sectionHeading = useRef<Text>(null);

  useEffect(() => {
    if (!active || !visible || !householdId) {
      viewVersion.current += 1;
      setDialog(undefined);
      setOffer(undefined);
      setConsent(false);
    }
  }, [active, visible, householdId]);

  const snapshot = useQuery({
    queryKey,
    queryFn: ({ signal }) => readAutomatedSavings(client, scope, undefined, signal),
    enabled: ready,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    refetchInterval: ready && dialog ? 30_000 : false,
    retry: false,
  });
  const history = useInfiniteQuery({
    queryKey: [...queryKey, 'history'],
    queryFn: ({ pageParam, signal }) => readAutomatedSavings(client, scope, pageParam, signal),
    initialPageParam: undefined as HistoryCursor | undefined,
    getNextPageParam: (page) => page.history.length > AUTOMATED_SAVINGS_HISTORY_PAGE
      ? page.history[AUTOMATED_SAVINGS_HISTORY_PAGE - 1] : undefined,
    enabled: ready && dialog === 'history',
    refetchOnWindowFocus: 'always',
    refetchInterval: ready && dialog === 'history' ? 30_000 : false,
    retry: false,
  });

  const data = householdId ? snapshot.data : undefined;
  const rule = data?.rule;
  const setup = data?.setup;
  const canManage = rule?.status === 'active' || rule?.status === 'paused';
  const canStart = !!setup && !canManage;
  const eligibleSavings = data?.eligibleSavingsNames ?? [];
  const canLink = eligibleSavings.length > 0 && !setup && !!onLink;
  const changed = openedRevision !== revision;
  const actionBlocked = !ready || disabled;
  const hasHistory = !!rule || !!data?.history.length;
  const program = setup?.provider ?? rule?.provider;

  function open(next: 'setup' | 'manage' | 'history') {
    if (!ready || busy) return;
    if (next === 'setup' && setup) setDraft(newSavingsSchedule(setup));
    setOpenedRevision(revision);
    setAttempted(false);
    setConsent(false);
    setChange(undefined);
    setReturnAction(undefined);
    setOffer(undefined);
    setError('');
    setNotice('');
    setDialog(next);
  }

  async function perform<T>(operation: () => Promise<T>, done: (result: T) => void, failure: string, refresh: boolean) {
    if (actionBlocked || changed || working.current || !isOnline()) return;
    const version = viewVersion.current;
    working.current = true;
    setBusy(true);
    setError('');
    try {
      requireCalendar();
      const result = await operation();
      if (version === viewVersion.current) done(result);
    } catch (cause) {
      if (version === viewVersion.current) setError(errorCopy(cause, failure));
    } finally {
      if (refresh) await queryClient.invalidateQueries({ queryKey });
      working.current = false;
      setBusy(false);
    }
  }

  function preview() {
    if (!setup || !draft) return;
    setAttempted(true);
    const { input } = getSavingsSchedule(draft, setup);
    if (!input) return;
    void perform(
      () => previewAutomatedSavings(client, scope, { ...input, goalRevision: revision }),
      (result) => { setOffer(result); setConsent(false); setDialog('review'); },
      'Couldn’t prepare this review. Check the eligible accounts and try again.',
      false,
    );
  }

  function activate() {
    if (!offer || !consent) return;
    void perform(
      () => activateAutomatedSavings(client, scope, offer, consent),
      (confirmed) => {
        setNotice(confirmed.status === 'active' ? 'Your test transfer schedule is active.' : `This schedule is ${confirmed.status}.`);
        setDialog(undefined);
        setOffer(undefined);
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
    if (!change) return;
    void perform(
      () => changeAutomatedSavings(client, scope, change.rule, change.action),
      () => { setNotice(ACTION[change.action].success); setDialog(undefined); setChange(undefined); },
      'Couldn’t confirm the change. Refresh the schedule before trying again.',
      true,
    );
  }

  if (isSavingsSyncUnavailable(snapshot.error) || (!goal.funding && !setup && !hasHistory && !canLink) || !householdId) return null;

  const title = dialog === 'setup' ? 'Schedule automated savings' : dialog === 'review' ? 'Review transfer authorization'
    : dialog === 'history' ? 'Automated savings history' : change ? ACTION[change.action].title : 'Manage automated savings';

  return (
    <View className="min-w-0 gap-2 rounded-2xl border border-ink-200 bg-ink-50 p-3 dark:border-ink-800 dark:bg-ink-950/70 sm:p-4">
      <View className="flex-row items-start gap-3">
        <IconBadge name="repeat-outline" size={38} tone={program ? 'accent' : 'neutral'} />
        <View className="min-w-0 flex-1 gap-1">
          <Text ref={sectionHeading} tabIndex={-1} accessibilityRole="header" aria-level={4} className={TRANSFER_HEADING}>Automated savings</Text>
          {program ? <Text className="text-xs font-semibold text-mint-800 dark:text-mint-200">
            {SAVINGS_TRANSFER_PROGRAM[program]}{rule ? ` · ${RULE_STATUS[rule.status]}` : ''}
          </Text> : null}
          {rule ? (
            <>
              <Text className={TRANSFER_DETAIL}>{formatMoney(rule.amountCents)} · {FREQUENCY[rule.cadence]}</Text>
              {rule.status === 'active' && rule.nextOn && rule.ready !== false ? <Text className={TRANSFER_DETAIL}>Next transfer {formatFullDate(rule.nextOn)}</Text> : null}
              {canManage && rule.ready === false ? (
                <Text className={TRANSFER_DETAIL}>Transfers need current verification for the original accounts and an available worker.</Text>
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
      {snapshot.isError ? <ErrorNotice message="Couldn’t check automated savings." onRetry={() => { void snapshot.refetch(); }} /> : null}
      {!online ? <Text className={TRANSFER_DETAIL}>Connect to manage automated savings.</Text> : null}
      {canManage || canStart || hasHistory || canLink ? <View className="flex-row flex-wrap gap-1">
        {canManage || canStart ? <SavingsGoalAction ref={mainTrigger} goalName={goal.name} prominent disabled={actionBlocked || busy}
          label={canManage ? 'Manage transfers' : 'Set up transfers'} onPress={() => open(canManage ? 'manage' : 'setup')} /> : null}
        {hasHistory ? <SavingsGoalAction ref={historyTrigger} goalName={goal.name} disabled={actionBlocked || busy}
          label="Transfer activity" onPress={() => open('history')} /> : null}
        {canLink && onLink ? <SavingsGoalAction goalName={goal.name} prominent={!canManage} disabled={actionBlocked || busy}
          label={goal.funding ? 'Review goal account' : 'Link savings account'} onPress={onLink} /> : null}
      </View> : null}
      {notice ? <Text accessibilityLiveRegion="polite" className="text-sm text-mint-800 dark:text-mint-200">{notice}</Text> : null}

      {active && dialog ? (
        <>
          <DialogFocusReturn fallback={dialog === 'history' ? historyTrigger : mainTrigger} section={sectionHeading} />
          <BudgetDialog title={title} subtitle={goal.name} visible={visible} busy={busy}
            focusTarget={dialog === 'manage' && !change && returnAction ? manageTrigger : undefined}
            focusKey={change?.action ?? dialog}
            close={() => {
              if (working.current) return;
              if (dialog === 'manage' && change) backToSchedule();
              else setDialog(undefined);
            }}>
            {changed && dialog !== 'history' ? <ErrorNotice message="This goal changed. Close this dialog and review the latest goal." /> : null}
            {!online ? <ErrorNotice message="Connect to check the current schedule." /> : null}
            {error ? <ErrorNotice message={error} /> : null}
            {dialog === 'setup' && setup && draft ? (
              <SavingsScheduleEditor setup={setup} draft={draft} setDraft={setDraft} attempted={attempted}
                busy={busy} disabled={actionBlocked || changed} submit={preview} />
            ) : null}
            {dialog === 'setup' && !setup ? <ErrorNotice message="Transfer enrollment changed. Close this dialog and check the eligible accounts." /> : null}
            {dialog === 'review' && offer ? (
              <SavingsScheduleReview review={offer} consent={consent} setConsent={setConsent} busy={busy}
                disabled={actionBlocked || changed} confirm={activate} back={() => { setConsent(false); setError(''); setDialog('setup'); }} />
            ) : null}
            {dialog === 'manage' && rule ? (
              <>
                <RuleDetails rule={rule} />
                {change ? (
                  <View className="gap-3 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
                    <Text className={TRANSFER_DETAIL}>{ACTION[change.action].details}</Text>
                    <View className="flex-row flex-wrap gap-2">
                      <Button label={ACTION[change.action].title} loading={busy} disabled={actionBlocked || changed || change.rule.revision !== rule.revision}
                        variant={change.action === 'revoke' ? 'danger' : 'primary'} onPress={confirmChange} />
                      <Button label="Back to schedule" variant="ghost" disabled={busy} onPress={backToSchedule} />
                    </View>
                    {change.rule.revision !== rule.revision ? <ErrorNotice message="This schedule changed. Go back to review its current status." /> : null}
                  </View>
                ) : canManage ? (
                  <View className="flex-row flex-wrap gap-2">
                    {rule.status === 'active' ? <Button {...(returnAction === 'pause' ? { ref: manageTrigger } : {})} label="Pause…" variant="secondary" disabled={actionBlocked || changed}
                      onPress={() => setChange({ action: 'pause', rule })} /> : null}
                    {rule.status === 'paused' ? <Button {...(returnAction === 'resume' ? { ref: manageTrigger } : {})} label="Resume…" variant="secondary" disabled={actionBlocked || changed || rule.ready === false || !setup}
                      onPress={() => setChange({ action: 'resume', rule })} /> : null}
                    <Button {...(returnAction === 'revoke' ? { ref: manageTrigger } : {})} label="Revoke…" variant="ghost" disabled={actionBlocked || changed}
                      onPress={() => setChange({ action: 'revoke', rule })} />
                  </View>
                ) : null}
              </>
            ) : null}
            {dialog === 'history' && online ? (
              <>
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
            <Text className={TRANSFER_DETAIL}>{entry.requiresReview ? 'Provider review needed' : MOVE_LABEL[entry.status]} · {SAVINGS_TRANSFER_PROGRAM[entry.provider]}</Text>
            {entry.reason ? <Text className={TRANSFER_DETAIL}>{SKIP_REASON[entry.reason]}</Text> : null}
            {entry.status === 'unknown' ? <Text className="text-sm leading-5 text-amber-800 dark:text-amber-200">
              {entry.requiresReview
                ? 'The transfer records disagree. Contact support with the date and amount. No more scheduled transfers will leave this checking account until the issue is resolved.'
                : 'Future transfers from this checking account are skipped until the provider confirms the result.'}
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
