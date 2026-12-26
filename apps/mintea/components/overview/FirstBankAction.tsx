import { useMemo, type ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { fetchPlaidItems, queryKeys } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { bankConnectionIntent, bankConnectionsHref } from '../../lib/bankConnectionNavigation';
import { withQueryDeadline } from '../../lib/requestDeadline';
import { plaidExchangeReviewBusy, usePlaidExchangeReview } from '../../lib/usePlaidConnect';
import { PlaidConnectOptions } from '../PlaidConnectOptions';
import { Button } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function FirstBankAction({ householdId, fitContent = false, setupActions }: {
  householdId: string; fitContent?: boolean; setupActions?: ReactNode;
}) {
  const { client, session, sessionScope, queryViewer, isSigningOut } = useAuth();
  const access = useAccountAccess();
  const router = useRouter();
  const viewer = session?.user.id;
  const connections = useQuery({
    queryKey: [...queryKeys.plaidItems, 'first-account', viewer, householdId],
    queryFn: ({ signal }) => withQueryDeadline(signal, (current) => fetchPlaidItems(client, current),
      'Couldn’t check bank connections.'),
    enabled: !!viewer,
    refetchOnMount: 'always',
    retry: false,
    gcTime: 0,
  });
  const { review } = usePlaidExchangeReview();
  const savingConnection = plaidExchangeReviewBusy(review);
  const needsReview = !!review && !savingConnection;
  const changed = connections.data?.some((item) => item.household_id !== householdId);
  const hasOwnConnection = connections.data?.some((item) => item.owner_user_id === viewer);
  const checking = !connections.isSuccess || !connections.isFetchedAfterMount || connections.isFetching || !viewer;
  const draftScope = useMemo(() => ({}), [access?.monitor, access?.revision, householdId, sessionScope, viewer]);
  // An in-flight refresh can preserve a draft from the last verified read.
  // The bank status below still blocks new connections until it completes.
  const alternateProfileScope = viewer && queryViewer === viewer && !isSigningOut && access?.status === 'ready' &&
    access.recoveryExit?.scope !== sessionScope && access.monitor.lastVerifiedHousehold() === householdId &&
    connections.isSuccess && connections.isFetchedAfterMount && !connections.isPlaceholderData && !connections.isPaused &&
    !changed && !hasOwnConnection && !review
    ? draftScope : undefined;

  // Keep setup controls mounted while the bank slot changes. A saved-list
  // refresh (or an existing bank) does not settle a lost Link reply.
  let bankStatus: ReactNode;
  if (!needsReview && (connections.isPaused || connections.isError || changed)) {
    bankStatus = (
      <View className="min-w-0 gap-2">
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{connections.isPaused
          ? 'Reconnect to check bank connections.' : 'Couldn’t check bank connections.'}
          {savingConnection ? null : ' You can continue without linking a bank.'}</Text>
        <Button label="Retry bank connections" variant="ghost" className="self-start" loading={connections.isFetching}
          onPress={() => void connections.refetch()} />
      </View>
    );
  } else if (!needsReview && checking) {
    bankStatus = savingConnection ? null : (
      <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Checking bank connections…</Text>
    );
  } else if (!needsReview && hasOwnConnection) {
    bankStatus = (
      <View className="min-w-0 gap-1.5">
        <Text className={detail}>You have a bank connection. Review it to check whether its accounts finished importing.</Text>
        <Button label="Review bank connections" variant="secondary" className={fitContent ? 'self-start' : undefined}
          onPress={() => { bankConnectionIntent.clear(); router.navigate(bankConnectionsHref); }} />
      </View>
    );
  }
  return <PlaidConnectOptions primaryLabel="Connect a bank with Plaid" primaryVariant="secondary"
    firstSetup={{ actions: needsReview ? undefined : setupActions, fitContent, bankStatus, alternateProfileScope }} />;
}
