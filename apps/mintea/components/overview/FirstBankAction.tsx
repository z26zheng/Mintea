import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { plaidItemsQuery } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { bankConnectionIntent, bankConnectionsHref } from '../../lib/bankConnectionNavigation';
import { plaidExchangeReviewBusy, usePlaidExchangeReview } from '../../lib/usePlaidConnect';
import { LinkAccountButton } from '../PlaidLink';
import { PlaidConnectionSaving } from '../PlaidLinkFailure';
import { Button } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function FirstBankAction({ householdId, fitContent = false, setupActions }: {
  householdId: string; fitContent?: boolean; setupActions?: ReactNode;
}) {
  const { client, session } = useAuth();
  const router = useRouter();
  const connections = useQuery({ ...plaidItemsQuery(client), refetchOnMount: 'always' });
  const { review } = usePlaidExchangeReview();
  const savingConnection = plaidExchangeReviewBusy(review);
  const availableSetup = savingConnection ? <PlaidConnectionSaving /> : setupActions;
  const viewer = session?.user.id;
  const changed = connections.data?.some((item) => item.household_id !== householdId);

  // A saved-list refresh (or an existing bank) does not settle a lost Link reply.
  if (review && !savingConnection) {
    return <LinkAccountButton label="Connect a bank with Plaid" variant="secondary" fitContent={fitContent} />;
  }
  if (connections.isPaused || connections.isError || changed) {
    return (
      <View className="gap-2">
        <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{connections.isPaused
          ? 'Reconnect to check bank connections.' : 'Couldn’t check bank connections.'}
          {savingConnection ? null : ' You can continue without linking a bank.'}</Text>
        {availableSetup}
        <Button label="Retry bank connections" variant="ghost" className="self-start" onPress={() => void connections.refetch()} />
      </View>
    );
  }
  const checking = !connections.isSuccess || connections.isFetching || !viewer;
  if (checking || connections.data.some((item) => item.owner_user_id === viewer)) {
    return (
      <View className="gap-3">
        {availableSetup}
        <View className="gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800">
          {checking ? savingConnection ? null : <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Checking bank connections…</Text> : (
            <>
              <Text className={detail}>You have a bank connection. Review it to check whether its accounts finished importing.</Text>
              <Button label="Review bank connections" variant="secondary" className={fitContent ? 'self-start' : undefined}
                onPress={() => { bankConnectionIntent.clear(); router.navigate(bankConnectionsHref); }} />
            </>
          )}
        </View>
      </View>
    );
  }
  return <LinkAccountButton label="Connect a bank with Plaid" variant="secondary" beforeLink={setupActions} fitContent={fitContent} statementHelp
    alternatives={{ manualHref: { pathname: '/account/new', params: { recordActivity: '1' } }, importCsv: true }}
    description="Optional. Sync balances and transactions from supported banks." />;
}
