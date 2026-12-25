import { useLocalSearchParams } from 'expo-router';

import { RequireAuth } from '../../../components/RequireAuth';
import { useDismiss } from '../../../lib/useDismiss';
import TransactionsRoute from '../../(tabs)/transactions';

export default function AccountActivityRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const close = useDismiss('/(tabs)/accounts');
  const back = useDismiss({ pathname: '/account/[id]', params: { id } });

  return (
    <RequireAuth>
      <TransactionsRoute accountActivity={{ id, close, back }} />
    </RequireAuth>
  );
}
