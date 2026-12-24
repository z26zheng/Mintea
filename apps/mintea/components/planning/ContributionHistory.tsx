import { useId, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { fetchReviewedSavingsContributionActivity, formatFullDate, profileQuery, reportingTimestampFormatter } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar } from '../../lib/householdCalendar';
import { useTheme } from '../../lib/theme';
import { Button, DecorativeIcon, ErrorNotice, Money, Skeleton } from '../ui';
import { SavingsTransferEvidence } from './SavingsTransferEvidence';

export function ContributionHistory({ id, name, revision, linked, active, visible = true, expanded, onToggle }: {
  id: string; name: string; revision: number; linked: boolean; active: boolean; visible?: boolean;
  expanded?: boolean; onToggle?: (open: boolean) => void;
}) {
  const { colors } = useTheme();
  const [localOpen, setOpen] = useState(false);
  const open = expanded ?? localOpen;
  const bodyId = useId();
  const label = linked ? 'Recorded contributions' : 'Goal activity';
  return (
    <View className={open ? 'w-full min-w-0' : 'max-w-full'}>
      <Pressable onPress={() => (onToggle ?? setOpen)(!open)} accessibilityRole="button"
        accessibilityState={{ expanded: open }} aria-expanded={open} aria-controls={open && active ? bodyId : undefined} accessibilityLabel={`${label} for ${name}`}
        className="min-h-11 flex-row items-center gap-2 rounded-lg focus-visible:ring-2 focus-visible:ring-mint-500">
        <Text className="min-w-0 shrink text-sm font-medium text-ink-700 dark:text-ink-200">{label}</Text>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
      </Pressable>
      {open && active ? (
        <View nativeID={bodyId} className="gap-3">
          <Entries id={id} revision={revision} visible={visible} />
          {!linked ? <SavingsTransferEvidence id={id} name={name} revision={revision} canFindTransfers={false} active={active} visible={visible} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function Entries({ id, revision, visible }: { id: string; revision: number; visible: boolean }) {
  const { client, session, mfaStatus } = useAuth();
  const [count, setCount] = useState(6);
  const calendar = useHouseholdCalendar();
  const calendarReady = calendar?.ready ?? true;
  const standaloneProfile = useQuery({ ...profileQuery(client), enabled: !calendar });
  const profile = calendar?.profile ?? standaloneProfile;
  const user = session?.user.id;
  const household = mfaStatus === 'ready' && user && (calendar || (profile.isSuccess && !profile.isPaused)) && profile.data?.id === user
    ? profile.data.household_id : undefined;
  const history = useQuery({
    queryKey: ['goal-contributions', user, household, id, revision],
    queryFn: ({ signal }) => fetchReviewedSavingsContributionActivity(client, { userId: user!, householdId: household! }, { id, revision }, signal),
    enabled: calendarReady && visible && !!household,
    staleTime: 0,
    gcTime: 0,
    refetchOnWindowFocus: 'always',
  });
  if (mfaStatus !== 'ready') return null;
  if (profile.isPaused || history.isPaused) return <ErrorNotice message="Connect to verify contribution history." />;
  if (profile.error || history.error || (!profile.isPending && !household)) {
    return <ErrorNotice message="Couldn’t load contribution history." onRetry={() => {
      if (profile.error || !household) void profile.refetch();
      else void history.refetch();
    }} />;
  }
  if (history.isPending || history.isFetching || !profile.data) return <Skeleton className="my-3 h-16" />;
  const dateTime = reportingTimestampFormatter(profile.data.timezone);
  return (
    <View className="gap-2 pt-1">
      <Text className="text-xs leading-5 text-ink-500 dark:text-ink-400">
        {history.data.length ? 'Starting amounts, edits and linked balances are separate.' : 'No contributions recorded yet.'}
      </Text>
      {history.data.slice(0, count).map((entry) => (
        <View key={entry.id} className="min-h-11 flex-row flex-wrap items-center justify-between gap-2 border-b border-ink-100 py-2 dark:border-ink-800">
          <View className="min-w-[145px] flex-1 gap-0.5">
            <Text className="text-sm text-ink-600 dark:text-ink-300">
              Recorded {dateTime(new Date(entry.created_at)) ?? 'at an unavailable time'}
            </Text>
            {entry.dueOn ? <Text className="text-xs text-ink-600 dark:text-ink-300">Planned for {formatFullDate(entry.dueOn)}</Text> : null}
          </View>
          <Money cents={entry.amount_cents} size="sm" colorize="income-only" />
        </View>
      ))}
      {history.data.length > count ? (
        <Button label="Show earlier contributions" variant="ghost" onPress={() => setCount((n) => n + 12)} />
      ) : null}
    </View>
  );
}
