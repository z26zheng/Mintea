import { infiniteQueryOptions } from '@tanstack/react-query';
import { listRecentManualAccountRemovals, type MinteaClient, type RecentManualAccountRemoval } from '@mintea/core';

export function recentManualAccountRemovalsQuery(client: MinteaClient, readerId: string, householdId: string) {
  return infiniteQueryOptions({
    queryKey: ['recent-manual-account-removals', readerId, householdId] as const,
    initialPageParam: null as RecentManualAccountRemoval | null,
    queryFn: ({ pageParam, signal }) => listRecentManualAccountRemovals(client, pageParam, signal),
    getNextPageParam: (page) => page.next,
    staleTime: 0,
    gcTime: 0,
    retry: false,
  });
}
