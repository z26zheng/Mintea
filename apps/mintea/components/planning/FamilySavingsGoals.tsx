import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import { useInfiniteQuery, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  createFamilySavingsGoal, familySavingsGoalsQuery, FAMILY_SAVINGS_ACTIVITY_PAGE_SIZE, fetchFamilySavingsActivity,
  formatFullDate, formatMoney, leaveFamilySavingsGoal, queryKeys, recordFamilySavingsContribution, removeFamilySavingsContribution,
  updateFamilySavingsGoal, type FamilySavingsActivityRow, type FamilySavingsGoalSummary,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendarReady, useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { useRouteModal } from '../../lib/routeModal';
import { Button, Card, DecorativeIcon, ErrorNotice, IconButton, Money, Skeleton } from '../ui';
import { FamilySavingsEditor, familyGoalRecipientsQuery, type FamilySavingsChange, type FamilySavingsEditorMode } from './FamilySavingsEditor';
import { GoalProgress } from './GoalProgress';
import { useTheme } from '../../lib/theme';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function FamilySavingsGoals({ userId, householdId }: { userId: string; householdId: string }) {
  const { mfaStatus } = useAuth();
  const focused = useIsFocused();
  if (!focused || mfaStatus !== 'ready') return null;
  return <VerifiedFamilySavings userId={userId} householdId={householdId} />;
}

function VerifiedFamilySavings({ userId, householdId }: { userId: string; householdId: string }) {
  const { client } = useAuth();
  const calendarReady = useHouseholdCalendarReady();
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const [editor, setEditor] = useState<FamilySavingsEditorMode>();
  const [notice, setNotice] = useState<string>();
  const heading = useRef<Text>(null);
  const openModal = useRouteModal();
  const goals = useQuery({
    ...familySavingsGoalsQuery(client, userId, householdId),
    enabled: calendarReady,
    refetchInterval: 15_000,
  });
  const visible = goals.isSuccess && goals.isFetchedAfterMount && !goals.isPaused && !!goals.data;
  const recipientsQuery = familyGoalRecipientsQuery(client, householdId, userId);
  const recipients = useQuery({
    ...recipientsQuery,
    enabled: calendarReady && visible,
  });
  const audienceReady = recipients.isSuccess && recipients.isFetchedAfterMount && !recipients.isPaused;
  const canCreate = audienceReady && recipients.data.length > 0;
  const needsFamily = audienceReady && recipients.data.length === 0;
  const activeGoal = editor && 'goal' in editor ? goals.data?.find(({ id }) => id === editor.goal.id) : undefined;

  async function commit(change: FamilySavingsChange) {
    requireCalendar();
    try {
      if (change.kind === 'create') await createFamilySavingsGoal(client, householdId, change.requestId, change, change.recipients);
      else if (change.kind === 'contribute') {
        await recordFamilySavingsContribution(client, householdId, change.goal, change.requestId, change.amountCents);
      } else if (change.kind === 'remove') {
        await removeFamilySavingsContribution(client, householdId, change.goal, change.entry.id);
      } else if (change.kind === 'leave') {
        await leaveFamilySavingsGoal(client, householdId, change.goal);
      } else {
        await updateFamilySavingsGoal(client, householdId, change.goal, change.kind === 'edit' ? change : null);
      }
      const messages = {
        create: 'Family goal shared.', edit: 'Family goal updated.', contribute: 'Contribution recorded.',
        remove: 'Contribution removed.', stop: 'Goal sharing stopped.', leave: 'You left the goal.',
      };
      setNotice(messages[change.kind]);
    } finally {
      await queryClient.invalidateQueries({ queryKey: queryKeys.familySavingsGoals(userId, householdId) });
      if (change.kind === 'create') {
        await queryClient.invalidateQueries({ queryKey: recipientsQuery.queryKey });
      }
    }
  }

  function renderGoals() {
    if (goals.isPaused) return <ErrorNotice message="Connect to verify Family goals and progress." />;
    if (goals.isError) return <ErrorNotice message="Could not load Family goals." onRetry={() => { void goals.refetch(); }} />;
    if (!visible || !goals.data) return <Skeleton className="h-36" rounded="2xl" />;
    return (
      <>
        <View className="flex-row flex-wrap items-center justify-between gap-3">
          <View className="min-w-[170px] flex-1 gap-1">
            <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-lg font-semibold text-ink-900 dark:text-ink-50">Family savings</Text>
          </View>
          {canCreate ? <Button label="New Family goal" disabled={recipients.isFetching}
            onPress={() => { setNotice(undefined); setEditor({ kind: 'create' }); }} /> : null}
        </View>
        {recipients.isError ? <ErrorNotice message="Could not check who you can share a new goal with." onRetry={() => { void recipients.refetch(); }} />
          : recipients.isPaused ? <Text className={muted}>Connect to check who you can share a new goal with.</Text>
            : !audienceReady ? <Text className={muted}>Checking who you can share a new goal with…</Text> : null}
        {notice ? <Text accessibilityLiveRegion="polite" className={muted}>{notice}</Text> : null}
        {needsFamily ? (
          <Card className="items-start gap-2 p-4 sm:p-5">
            <Text className={muted}>Shared goals need another Family member. Invitations are paused. You can still plan a personal goal.</Text>
            <Button label="Open Family" variant="secondary" onPress={(event) => openModal('/family', event.currentTarget, () => heading.current)} />
          </Card>
        ) : null}
        {!goals.data.length && !needsFamily ? (
          <Card className="gap-1 p-4 sm:p-5">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">No shared savings goals yet</Text>
            {canCreate ? <Text className={muted}>Create one for an expense you’re saving for together.</Text> : null}
          </Card>
        ) : goals.data.map((goal) => (
          <FamilySavingsCard key={goal.id} goal={goal} householdId={householdId} userId={userId}
            open={(mode) => { setNotice(undefined); setEditor(mode); }} />
        ))}
      </>
    );
  }

  return (
    <View className="gap-3">
      {renderGoals()}
      {editor ? (
        <FamilySavingsEditor mode={editor} householdId={householdId} latestGoal={activeGoal}
          visible={calendarReady && visible && (editor.kind === 'create' || !!activeGoal)}
          close={() => setEditor(undefined)} commit={commit} />
      ) : null}
    </View>
  );
}

function FamilySavingsCard({
  goal, householdId, userId, open,
}: {
  goal: FamilySavingsGoalSummary;
  householdId: string;
  userId: string;
  open: (mode: FamilySavingsEditorMode) => void;
}) {
  const [showActivity, setShowActivity] = useState(false);
  const { colors } = useTheme();
  const progress = Math.min(1, goal.saved_cents / goal.target_cents);
  return (
    <Card className="gap-4 p-4 sm:p-5">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold text-ink-900 dark:text-ink-50">{goal.name}</Text>
        <Text className={muted}>{goal.participants.length === 1 ? 'Only you have access' : goal.participants.join(', ')}</Text>
      </View>
      <View className="gap-2">
        <View className="flex-row flex-wrap items-end justify-between gap-2">
          <View className="flex-row flex-wrap items-end gap-x-2">
            <Money cents={goal.saved_cents} size="lg" />
            <Text className={muted}>of {formatMoney(goal.target_cents)} USD recorded</Text>
          </View>
        </View>
        <GoalProgress name={goal.name} progress={progress} />
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Record contribution" variant="secondary" onPress={() => open({ kind: 'contribute', goal })} />
        {goal.mine ? <Button label="Edit goal" variant="ghost" onPress={() => open({ kind: 'edit', goal })} /> : null}
        {goal.mine ? <Button label="Stop sharing" variant="ghost" onPress={() => open({ kind: 'stop', goal })} />
          : <Button label="Leave goal" variant="ghost" onPress={() => open({ kind: 'leave', goal })} />}
      </View>
      <View className="border-t border-ink-100 pt-1 dark:border-ink-800">
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: showActivity }} aria-expanded={showActivity}
          accessibilityLabel={`Contribution activity for ${goal.name}`} onPress={() => setShowActivity(!showActivity)}
          className="min-h-11 flex-row items-center justify-between gap-2 rounded-lg hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:focus-visible:ring-mint-300">
          <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">{showActivity ? 'Hide contributions' : 'Contribution activity'}</Text>
          <DecorativeIcon name={showActivity ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
        </Pressable>
        {showActivity ? <FamilySavingsActivity key={goal.revision} userId={userId} householdId={householdId}
          goal={goal} onRemove={(entry) => open({ kind: 'remove', goal, entry })} /> : null}
      </View>
    </Card>
  );
}

function FamilySavingsActivity({ userId, householdId, goal, onRemove }: {
  userId: string;
  householdId: string;
  goal: FamilySavingsGoalSummary;
  onRemove: (entry: FamilySavingsActivityRow) => void;
}) {
  const { client } = useAuth();
  const queryClient = useQueryClient();
  const calendarReady = useHouseholdCalendarReady();
  const activity = useInfiniteQuery({
    queryKey: [...queryKeys.familySavingsGoals(userId, householdId), 'activity', goal.id, goal.revision],
    queryFn: ({ pageParam, signal }) => fetchFamilySavingsActivity(client, householdId, goal, pageParam, signal),
    initialPageParam: null as string | null,
    enabled: calendarReady,
    getNextPageParam: (page) => page.length === FAMILY_SAVINGS_ACTIVITY_PAGE_SIZE ? page.at(-1)?.id : undefined,
    gcTime: 0,
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  if (activity.isPaused) return <Text className={muted}>Connect to verify activity.</Text>;
  if (activity.isError) return <ErrorNotice message="Could not verify contribution activity." onRetry={() => {
    void queryClient.invalidateQueries({ queryKey: queryKeys.familySavingsGoals(userId, householdId) });
  }} />;
  if (!activity.isFetchedAfterMount || !activity.data) return <Skeleton className="h-14" />;
  const entries = activity.data.pages.flat();
  if (!entries.length) return <Text className={muted}>No contributions recorded yet.</Text>;
  return (
    <View className="gap-1">
      {entries.map((entry) => (
        <View key={entry.id} className="flex-row flex-wrap items-center justify-between gap-2 border-b border-ink-100 py-2 dark:border-ink-800">
          <View className="min-w-[130px] flex-1">
            <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{entry.mine ? 'You' : entry.contributor}</Text>
            <Text className="text-xs text-ink-600 dark:text-ink-300">{formatFullDate(entry.recorded_on)}</Text>
          </View>
          <Money cents={entry.amount_cents} size="sm" />
          {entry.mine ? <IconButton name="trash-outline" label={`Remove your ${formatMoney(entry.amount_cents)} contribution from ${formatFullDate(entry.recorded_on)}`}
            onPress={() => onRemove(entry)} /> : null}
        </View>
      ))}
      {activity.hasNextPage ? <Button label="Show earlier contributions" variant="ghost" className="self-start"
        loading={activity.isFetchingNextPage} onPress={() => { void activity.fetchNextPage(); }} /> : null}
    </View>
  );
}
