import { useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import { Text, View } from 'react-native';
import { plaidItemsQuery } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { LinkAccountButton } from '../PlaidLink';
import { Button } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function FirstBankAction({ householdId }: { householdId: string }) {
  const { client, session } = useAuth();
  const router = useRouter();
  const connections = useQuery({ ...plaidItemsQuery(client), refetchOnMount: 'always' });
  const viewer = session?.user.id;
  const changed = connections.data?.some((item) => item.household_id !== householdId);

  let action;
  if (connections.isPaused || connections.isError || changed) {
    action = <>
      <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{connections.isPaused
        ? 'Reconnect to check bank connections.' : 'Couldn’t check bank connections.'}</Text>
      <Button label="Retry bank connections" variant="ghost" className="self-start" onPress={() => void connections.refetch()} />
    </>;
  } else if (!connections.isSuccess || connections.isFetching || !viewer) {
    action = <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>Checking bank connections…</Text>;
  } else if (connections.data.some((item) => item.owner_user_id === viewer)) {
    action = <>
      <Text className={detail}>You have a bank connection. Review it to check whether its accounts finished importing.</Text>
      <Button label="Review bank connections" variant="secondary"
        onPress={() => router.navigate({ pathname: '/(tabs)/settings', params: { section: 'banks' } })} />
    </>;
  } else {
    action = <>
      <LinkAccountButton label="Connect a bank with Plaid" variant="secondary" />
      <Text className={detail}>Optional. Plaid can import balances and transactions from supported institutions.</Text>
    </>;
  }
  return <View className="gap-2 border-t border-ink-100 pt-4 dark:border-ink-800">{action}</View>;
}
