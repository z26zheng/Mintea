import { useId, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { fetchReviewedSavingsContributionActivity, formatFullDate, formatMoney, profileQuery, reportingTimestampFormatter } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { focusReturnedControl } from '../../lib/modalRouteFocus';
import { withQueryDeadline } from '../../lib/requestDeadline';
import { useTheme } from '../../lib/theme';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, DecorativeIcon, ErrorNotice, Money, Skeleton } from '../ui';
import { SavingsTransferEvidence } from './SavingsTransferEvidence';

type Correction = {
  scope: string;
  savedCents: number;
  blocked: boolean;
  reverse: (contributionId: string, cents: number, dueOn: string | null) => Promise<void>;
  refresh: () => Promise<number>;
};
type Activity = Awaited<ReturnType<typeof fetchReviewedSavingsContributionActivity>>[number];

export function ContributionHistory({ id, name, revision, linked, active, visible = true, expanded, onToggle, correction }: {
  id: string; name: string; revision: number; linked: boolean; active: boolean; visible?: boolean;
  expanded?: boolean; onToggle?: (open: boolean) => void;
  correction?: Correction;
}) {
  const { colors } = useTheme();
  const [localOpen, setOpen] = useState(false);
  const open = expanded ?? localOpen;
  const bodyId = useId();
  const toggle = useRef<View>(null);
  const label = linked ? 'Recorded contributions' : 'Goal activity';
  return (
    <View className={open ? 'w-full min-w-0' : 'max-w-full'}>
      <Pressable ref={toggle} onPress={() => (onToggle ?? setOpen)(!open)} accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open} aria-controls={open && active && visible ? bodyId : undefined} accessibilityLabel={`${label} for ${name}`}
        className="min-h-11 flex-row items-center gap-2 rounded-lg focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">{label}</Text>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
      </Pressable>
      {open && active && visible ? (
        <View nativeID={bodyId} className="gap-3">
          <Entries key={`${correction?.scope}:${id}`} id={id} name={name} revision={revision} toggle={toggle}
            correction={linked ? undefined : correction} />
          {!linked ? <SavingsTransferEvidence id={id} name={name} revision={revision} canFindTransfers={false} active={active} visible={visible} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function Entries({ id, name, revision, correction, toggle }: {
  id: string; name: string; revision: number; correction?: Correction; toggle: RefObject<View | null>;
}) {
  const { client, session, mfaStatus, sessionScope, isCurrentSession } = useAuth();
  const [count, setCount] = useState(6);
  const retryButton = useRef<View>(null);
  const [retryFocus, setRetryFocus] = useState<{ sessionScope: object } | null>(null);
  const [outcome, setOutcome] = useState<{
    id: string; revision: number; status: 'saving' | 'stale' | 'unknown' | 'checking' | 'saved';
  }>();
  const calendar = useHouseholdCalendar();
  const requireCalendar = useRequireHouseholdCalendar();
  const calendarReady = calendar?.ready ?? true;
  const standaloneProfile = useQuery({ ...profileQuery(client), enabled: !calendar });
  const profile = calendar?.profile ?? standaloneProfile;
  const user = session?.user.id;
  const household = mfaStatus === 'ready' && user && (calendar || (profile.isSuccess && !profile.isPaused)) && profile.data?.id === user
    ? profile.data.household_id : undefined;
  const history = useQuery({
    queryKey: ['goal-contributions', user, household, id, revision],
    queryFn: ({ signal }) => withQueryDeadline(signal, (timeout) =>
      fetchReviewedSavingsContributionActivity(client, { userId: user!, householdId: household! }, { id, revision }, timeout),
    'Couldn’t load contribution history.'),
    enabled: calendarReady && !!household,
    retry: false,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  const offline = profile.isPaused || history.isPaused;
  const failed = profile.error || history.error || (!profile.isPending && !household);
  const loading = history.isPending || history.isFetching || !profile.data;
  useLayoutEffect(() => {
    if (!retryFocus) return;
    if (retryFocus.sessionScope !== sessionScope || mfaStatus !== 'ready' || !calendarReady || !isCurrentSession()) {
      setRetryFocus(null);
      return;
    }
    if (profile.isFetching || history.isFetching || (!offline && !failed && loading)) return;
    setRetryFocus(null);
    focusReturnedControl({ opener: retryButton.current, fallback: () => toggle.current }, document);
  }, [calendarReady, failed, history.isFetching, isCurrentSession, loading, mfaStatus, offline, profile.isFetching, retryFocus, sessionScope, toggle]);

  async function retry(read: () => Promise<unknown>) {
    const restoreFocus = Platform.OS === 'web' && typeof document !== 'undefined' &&
      retryButton.current !== null && (retryButton.current as unknown) === document.activeElement;
    try {
      await read();
    } finally {
      if (restoreFocus && isCurrentSession()) setRetryFocus({ sessionScope });
    }
  }

  if (mfaStatus !== 'ready' || !calendarReady) return null;
  const reviewed = correction?.scope === `${user}:${household}` ? correction : undefined;
  async function refresh() {
    if (outcome?.status === 'checking' || outcome?.status === 'saving') return;
    if (outcome) setOutcome({ ...outcome, status: 'checking' });
    try {
      const latest = await reviewed?.refresh();
      if (latest === undefined || latest === revision) {
        const result = await history.refetch({ throwOnError: true });
        if (!result.isSuccess || result.isPaused) throw new Error('History unavailable.');
      }
      setOutcome(undefined);
    } catch {
      if (outcome) setOutcome({ ...outcome, status: 'unknown' });
    }
  }
  async function reverse(entry: Activity) {
    if (!reviewed || reviewed.blocked || !isCurrentSession()) return;
    const request = { id: entry.id, revision };
    setOutcome({ ...request, status: 'saving' });
    try {
      requireCalendar();
      await reviewed.reverse(entry.id, entry.amount_cents, entry.dueOn);
      setOutcome({ ...request, status: 'saved' });
    } catch (error) {
      const stale = error instanceof Error && 'code' in error && error.code === '40001';
      setOutcome({ ...request, status: stale ? 'stale' : 'unknown' });
    }
  }
  if (offline) return <ErrorNotice message="Connect to verify contribution history." />;
  if (failed) {
    return <ErrorNotice message="Couldn’t load contribution history." retryRef={retryButton}
      onRetry={() => { void retry(profile.error || !household ? () => profile.refetch() : refresh); }} />;
  }
  if (loading) return <Skeleton className="my-3 h-16" />;
  const dateTime = reportingTimestampFormatter(profile.data.timezone);
  const reviewedEntry = outcome && history.data.find((entry) => entry.id === outcome.id);
  const unresolved = outcome && revision === outcome.revision && !reviewedEntry?.reversedAt;
  // A rejected write refreshes the goal before its error reaches this view.
  // Keep the result visible even when that refresh loaded a newer revision.
  const stillRecorded = outcome && revision !== outcome.revision && reviewedEntry && !reviewedEntry.reversedAt &&
    (outcome.status === 'stale' || outcome.status === 'unknown');
  const datesUnavailable = history.data[0]?.datesUnavailable;
  const undoUnavailable = reviewed && history.data[0]?.undoUnavailable;
  return (
    <View className="gap-2 pt-1">
      <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
        {history.data.length ? 'Starting amounts, edits and linked balances are separate.' : 'No contributions recorded yet.'}
      </Text>
      {datesUnavailable || undoUnavailable ? (
        <View className="items-start gap-1">
          <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-700 dark:text-ink-200">
            {datesUnavailable ? (reviewed ? 'Couldn’t verify planned dates. Undo is paused.' : 'Couldn’t verify planned dates.')
              : 'Undo is currently unavailable. Try reviewing the activity again.'}
          </Text>
          {!unresolved ? <Button ref={retryButton} label={datesUnavailable ? 'Retry planned dates' : 'Retry contribution review'} variant="ghost"
            onPress={() => { void retry(() => history.refetch()); }} /> : null}
        </View>
      ) : null}
      {stillRecorded && reviewed ? (
        <View className="items-start gap-1">
          <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-800 dark:text-ink-200">
            {`This goal changed. The ${formatMoney(reviewedEntry.amount_cents)} contribution is still recorded. Your latest balance is ${formatMoney(reviewed.savedCents)}.`}
          </Text>
          <Button label="Dismiss update" variant="ghost" onPress={() => setOutcome(undefined)} />
        </View>
      ) : null}
      {unresolved && outcome ? (
        outcome.status === 'saving' || outcome.status === 'checking' ?
          <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
            {outcome.status === 'saving' ? 'Undoing contribution…' : 'Checking goal activity…'}
          </Text> : (
            <View className="items-start gap-1">
              <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-700 dark:text-ink-200">
                {outcome.status === 'stale' ? 'This goal changed. Check its latest balance and activity.'
                  : outcome.status === 'saved' ? 'Contribution undone. Refresh to see your latest balance.'
                  : 'Couldn’t confirm the change. Check goal activity before trying again.'}
              </Text>
              <Button label="Check goal activity" variant="secondary" onPress={() => { void refresh(); }} />
            </View>
          )
      ) : null}
      {history.data.slice(0, count).map((entry) => (
        <View key={entry.id} className="min-h-11 flex-row flex-wrap items-center justify-between gap-2 border-b border-ink-100 py-2 dark:border-ink-800">
          <View className="min-w-[145px] max-w-full flex-1 gap-0.5">
            {entry.reversedAt ? <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-semibold text-ink-800 dark:text-ink-200">
              Undone {dateTime(new Date(entry.reversedAt)) ?? 'at an unavailable time'}
            </Text> : null}
            <Text className="text-sm text-ink-600 dark:text-ink-300">
              Recorded {dateTime(new Date(entry.created_at)) ?? 'at an unavailable time'}
            </Text>
            {entry.dueOn ? <Text className="text-xs text-ink-600 dark:text-ink-300">Planned for {formatFullDate(entry.dueOn)}</Text> : null}
          </View>
          {entry.reversedAt ?
            <Text className="max-w-full text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
              {formatMoney(entry.amount_cents)} excluded
            </Text> : <Money cents={entry.amount_cents} size="sm" colorize="income-only" />}
          {reviewed && !reviewed.blocked && !unresolved && entry.canReverse && !entry.reversedAt &&
              entry.amount_cents <= reviewed.savedCents ? (
            <UndoContribution key={`${revision}:${entry.amount_cents}:${reviewed.savedCents}:${entry.created_at}:${entry.dueOn}:${profile.data.timezone}`}
              name={name} savedCents={reviewed.savedCents} amount={entry.amount_cents} toggle={toggle} sessionScope={sessionScope}
              dueDate={entry.dueOn ? formatFullDate(entry.dueOn) : null} recorded={dateTime(new Date(entry.created_at))}
              onConfirm={() => { void reverse(entry); }} />
          ) : null}
        </View>
      ))}
      {history.data.length > count ? (
        <Button label="Show earlier contributions" variant="ghost" onPress={() => setCount((n) => n + 12)} />
      ) : null}
    </View>
  );
}

// Only mounted for the exact entry, balance and account that passed the latest read.
function UndoContribution({ name, savedCents, amount, dueDate, recorded, toggle, sessionScope, onConfirm }: {
  name: string; savedCents: number; amount: number; dueDate: string | null; recorded: string | null;
  toggle: RefObject<View | null>; sessionScope: object; onConfirm: () => void;
}) {
  const [review, setReview] = useState<{ sessionScope: object } | null>(null);
  const selected = review?.sessionScope === sessionScope ? review : null;
  const current = useRef<object | null>(null);
  const mountedScope = useRef<object | null>(null);
  const trigger = useRef<View>(null);
  useLayoutEffect(() => {
    mountedScope.current = sessionScope;
    // Activity can reconnect with its previous state. Require a fresh Undo review.
    setReview(null);
    return () => {
      mountedScope.current = null;
      current.current = null;
    };
  }, [sessionScope]);
  function open() {
    if (mountedScope.current !== sessionScope || current.current) return;
    const next = { sessionScope };
    current.current = next;
    setReview(next);
  }
  function close(confirm: boolean) {
    if (!selected || current.current !== selected) return;
    current.current = null;
    setReview(null);
    if (confirm) onConfirm();
  }
  const contribution = dueDate ? 'planned contribution' : 'contribution';
  const formattedAmount = formatMoney(amount);
  const reviewId = useId();
  const datesId = `${reviewId}-date`;
  const recordedId = `${reviewId}-recorded`;
  const balanceId = `${reviewId}-balance`;
  const description = dueDate && recorded ? `${datesId} ${recordedId} ${balanceId}` : `${datesId} ${balanceId}`;
  return (
    <>
      <Button ref={trigger} label={`Undo ${contribution}`} variant="ghost"
        accessibilityLabel={`Undo ${formattedAmount} ${contribution} to ${name}${dueDate ? ` for ${dueDate}` : ''}`}
        onPress={open} />
      {selected ? <>
        <DialogFocusReturn fallback={trigger} section={toggle} />
        <BudgetDialog title={`Undo ${contribution}?`} subtitle={name} close={() => close(false)}>
          <Text nativeID={datesId} className="text-base leading-6 text-ink-800 dark:text-ink-100">
            {dueDate ? `Undo the ${formattedAmount} contribution planned for ${dueDate}?`
              : `Undo the ${formattedAmount} you recorded${recorded ? ' on ' + recorded : ''}?`}
          </Text>
          {dueDate && recorded ? <Text nativeID={recordedId} className="text-sm text-ink-600 dark:text-ink-300">Recorded {recorded}</Text> : null}
          <View className="gap-2 rounded-2xl bg-ink-50 p-4 dark:bg-ink-950">
            <Text className="text-sm text-ink-600 dark:text-ink-300">Saved now · {formatMoney(savedCents)}</Text>
            <Text nativeID={balanceId} className="text-lg font-semibold text-ink-900 dark:text-ink-50">After undo · {formatMoney(savedCents - amount)}</Text>
          </View>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            No money moves. The entry stays in goal activity and stops counting toward your savings.
          </Text>
          {dueDate ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            This date stays resolved and the plan continues on its existing schedule. To correct the amount, record a separate contribution.
          </Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={`Undo ${formattedAmount}`} variant="danger" describedBy={description} onPress={() => close(true)} />
            <Button label="Keep contribution" variant="secondary" onPress={() => close(false)} />
          </View>
        </BudgetDialog>
      </> : null}
    </>
  );
}
