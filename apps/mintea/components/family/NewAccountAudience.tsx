import { useQuery } from '@tanstack/react-query';
import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { fetchFamilyReportRecipients, type AccountVisibility, type MinteaClient } from '@mintea/core';
import { ErrorNotice } from '../ui';
import { familySharingOpen } from '../../lib/familyLaunchScope';

export function useNewAccountAudience(client: MinteaClient, profile: { id: string; household_id: string } | undefined, visibility: AccountVisibility) {
  const [confirmed, setConfirmed] = useState<string | null>(null);
  const sharing = familySharingOpen && visibility === 'family';
  const audience = useQuery({
    queryKey: ['family', 'new-account-audience', profile?.id, profile?.household_id],
    queryFn: ({ signal }) => sharing && profile ? fetchFamilyReportRecipients(client, profile.household_id, signal) : Promise.resolve([]),
    enabled: sharing && Boolean(profile),
    gcTime: 0,
    staleTime: 0,
    refetchOnMount: 'always',
    retry: false,
  });
  const current = sharing && profile && audience.isSuccess && audience.isFetchedAfterMount &&
    !audience.isPaused ? audience.data : null;
  const tokens = current?.map(({ membership_token }) => membership_token).sort();
  const identity = tokens ? JSON.stringify([profile?.id, profile?.household_id, tokens]) : null;
  // A refresh can complete while the user is reviewing the amount or address.
  // New membership instances must never inherit an earlier confirmation.
  useEffect(() => {
    setConfirmed((previous) => previous === identity ? previous : null);
  }, [identity]);
  const checked = identity !== null && identity === confirmed;
  return {
    names: current?.map(({ display_name, email }) => display_name?.trim() || email || 'Family member'),
    expectedReaders: checked && !audience.isFetching ? tokens : undefined,
    checked,
    checking: audience.isFetching,
    toggle: () => { if (identity && !audience.isFetching) setConfirmed(checked ? null : identity); },
    failed: audience.isError || audience.isPaused,
    refresh: audience.refetch,
  };
}

export function NewAccountAudience({ audience, records, busy }: {
  audience: ReturnType<typeof useNewAccountAudience>;
  records: string;
  busy: boolean;
}) {
  if (!familySharingOpen) return null;
  if (audience.failed) return <ErrorNotice message="Could not check who can see this account."
    onRetry={() => { void audience.refresh(); }} />;
  const names = audience.names;
  const disabled = busy || audience.checking;
  const label = 'Share with current and future members';
  return <View className="gap-1">
    <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]" accessibilityLiveRegion="polite">
      {!names ? 'Checking who can see this account…' : names.length
        ? `Family members will see ${records}. Current members include ${names.join(', ')}.`
        : `You’re the only member now. People who join later can see ${records}.`}
    </Text>
    {names ? <Pressable accessibilityRole="checkbox" accessibilityLabel={label} aria-checked={audience.checked}
      accessibilityState={{ checked: audience.checked, disabled }} disabled={disabled} onPress={audience.toggle}
      className="min-h-11 flex-row items-center gap-2 rounded-lg py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 disabled:opacity-70">
      <View className={`h-5 w-5 items-center justify-center rounded-md border ${audience.checked
        ? 'border-mint-700 bg-mint-700' : 'border-ink-400 dark:border-ink-500'}`}>
        {audience.checked ? <Ionicons name="checkmark" size={16} color="#fff" accessible={false} aria-hidden /> : null}
      </View>
      <Text className="min-w-0 flex-1 text-sm font-medium leading-5 text-ink-900 dark:text-ink-100">{label}</Text>
    </Pressable> : null}
  </View>;
}
