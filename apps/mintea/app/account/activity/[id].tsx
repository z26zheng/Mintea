import { useLocalSearchParams, useRouter } from 'expo-router';

import { RequireAuth } from '../../../components/RequireAuth';
import { useDismiss } from '../../../lib/useDismiss';
import TransactionsRoute from '../../(tabs)/transactions';

export default function AccountActivityRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const back = useDismiss({ pathname: '/account/[id]', params: { id } });

  return (
    <RequireAuth>
      <TransactionsRoute accountActivity={{ id, close: () => router.dismissTo('/(tabs)/accounts'), back }} />
    </RequireAuth>
  );
}
