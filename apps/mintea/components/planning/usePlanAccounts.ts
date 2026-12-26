import { useCallback, useState } from 'react';
import { useFocusEffect } from 'expo-router';
import { skipToken, useQuery } from '@tanstack/react-query';
import { fetchAccounts, fetchProfile, queryKeys } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useHouseholdCalendar } from '../../lib/householdCalendar';
import { reportingProfileRefresh } from '../../lib/useReportingDate';
import { visiblePlanAccounts } from './planDataScope';

export function usePlanProfile(trackReportingCalendar = false) {
  const { client, session } = useAuth();
  const userId = session?.user.id;
  const calendar = useHouseholdCalendar();
  const accountProfile = useQuery({
    queryKey: [...queryKeys.profile, userId],
    queryFn: userId ? () => fetchProfile(client) : skipToken,
    enabled: !calendar && !!userId,
    staleTime: 5 * 60 * 1000,
    ...reportingProfileRefresh(trackReportingCalendar),
  });
  const profile = calendar?.profile ?? accountProfile;
  return { client, userId, profile, householdId: profile.data?.id === userId ? profile.data?.household_id : undefined };
}

export function usePlanAccounts(active: boolean) {
  const { client, userId, profile, householdId } = usePlanProfile();
  const [verifiedScope, setVerifiedScope] = useState<string | null>(null);
  const scopeKey = userId && householdId ? `${userId}:${householdId}` : null;
  const accounts = useQuery({
    queryKey: [...queryKeys.accounts, 'planning', userId, householdId],
    queryFn: userId && householdId ? async () => visiblePlanAccounts(await fetchAccounts(client), { userId, householdId }) : skipToken,
    enabled: active && !!householdId,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const { refetch } = accounts;
  useFocusEffect(useCallback(() => {
    if (!active || !scopeKey) return;
    let current = true;
    setVerifiedScope(null);
    void refetch({ cancelRefetch: false }).then(() => { if (current) setVerifiedScope(scopeKey); });
    return () => { current = false; setVerifiedScope(null); };
  }, [active, scopeKey, refetch]));

  const error = accounts.error ?? profile.error;
  const available = active && scopeKey && verifiedScope === scopeKey && !accounts.isFetching && !accounts.isPaused && !error ? accounts.data : undefined;
  const paused = profile.isPaused || accounts.isPaused;
  return { accounts: available, client, userId, householdId, checking: !error && !available && !paused, paused, error, retry: profile.isError ? profile.refetch : refetch };
}
