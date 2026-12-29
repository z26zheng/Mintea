import { useQuery } from '@tanstack/react-query';
import { readSubscriptionRateReviews } from '@mintea/core';
import { useAuth } from './auth';
import { withQueryDeadline } from './requestDeadline';

export function subscriptionRateReviewsKey(scope: { userId: string; householdId: string } | undefined) {
  return ['transactions', 'subscription-rate-reviews', scope?.userId, scope?.householdId] as const;
}

export function useSubscriptionRateReviews(scope: { userId: string; householdId: string } | undefined, enabled: boolean,
  refreshOnOpen = false) {
  const { client, isCurrentSession } = useAuth();
  return useQuery({
    queryKey: subscriptionRateReviewsKey(scope),
    enabled: enabled && !!scope && isCurrentSession(),
    retry: false,
    refetchOnWindowFocus: 'always',
    ...(refreshOnOpen ? { refetchOnMount: 'always' as const, staleTime: 0 } : {}),
    queryFn: ({ signal }) => withQueryDeadline(signal, async (request) => {
      if (!scope || !isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      const reviews = await readSubscriptionRateReviews(client, scope.householdId, request);
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      return reviews;
    }, 'Could not check saved rates. Try again.'),
  });
}
