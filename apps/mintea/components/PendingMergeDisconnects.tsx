import { Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { disconnectPlaidItem, pendingMergeDisconnects, queryKeys } from '@mintea/core';

import { useAuth } from '../lib/auth';
import { Button, Card, ErrorNotice } from './ui';

/** The ledger can finish before the provider confirms an old Item's removal. */
export function PendingMergeDisconnects() {
  const { client, session } = useAuth();
  const cache = useQueryClient();
  const pending = useQuery({
    queryKey: [...queryKeys.plaidItems, 'pending-merges', session?.user.id],
    queryFn: () => pendingMergeDisconnects(client),
    enabled: Boolean(session?.user.id),
    refetchOnWindowFocus: true,
  });
  const finish = useMutation({
    networkMode: 'always',
    mutationFn: (itemId: string) => disconnectPlaidItem(client, itemId, 'remove'),
    onSettled: () => cache.invalidateQueries({ queryKey: queryKeys.plaidItems }),
  });

  if ((pending.isError || pending.isPaused) && !pending.data) {
    return <ErrorNotice message={pending.isPaused ? 'Reconnect to check for unfinished bank disconnections.'
      : 'We couldn’t check for unfinished bank disconnections.'} onRetry={() => pending.refetch()} />;
  }
  if (!pending.data?.length) return null;
  return (
    <Card className="mb-4 gap-4 border-amber-200 bg-amber-50 p-4 dark:border-amber-900 dark:bg-amber-950">
      {pending.data.map(({ item_id, institution_name }) => (
        <View className="items-start gap-2" key={item_id}>
          <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-amber-950 dark:text-amber-100">
            Finish disconnecting {institution_name || 'the old bank'}
          </Text>
          <Text className="text-sm leading-5 text-amber-900 dark:text-amber-200">
            Your accounts were merged. The old connection has stopped syncing, but the bank still needs to confirm removal.
          </Text>
          {finish.isError && finish.variables === item_id ? (
            <Text accessibilityRole="alert" className="text-sm text-negative">Couldn’t confirm removal. Try again in a moment.</Text>
          ) : null}
          <Button label="Finish disconnecting" variant="secondary" loading={finish.isPending && finish.variables === item_id}
            disabled={finish.isPending} onPress={() => finish.mutate(item_id)} />
        </View>
      ))}
    </Card>
  );
}
