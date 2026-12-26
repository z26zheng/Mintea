import { useQuery } from '@tanstack/react-query';
import { readSubscriptionRateReviews } from '@mintea/core';
import { useAuth } from './auth';
import { withQueryDeadline } from './requestDeadline';

export function useSubscriptionRateReviews(scope: { userId: string; householdId: string } | undefined, enabled: boolean) {
  const { client, isCurrentSession } = useAuth();
  return useQuery({
    queryKey: ['transactions', 'subscription-rate-reviews', scope?.userId, scope?.householdId],
    enabled: enabled && !!scope && isCurrentSession(),
    retry: false,
    refetchOnWindowFocus: 'always',
    queryFn: ({ signal }) => withQueryDeadline(signal, async (request) => {
      if (!scope || !isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      const reviews = await readSubscriptionRateReviews(client, scope.householdId, request);
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Reopen Bills.');
      return reviews;
    }, 'Could not check saved rates. Try again.'),
  });
}
