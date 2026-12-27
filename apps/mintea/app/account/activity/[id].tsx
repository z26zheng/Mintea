import { useLocalSearchParams, useRouter } from 'expo-router';

import AccountActivityContent from '../../../components/AccountActivityContent';
import { RequireAuth } from '../../../components/RequireAuth';
import { useDismiss } from '../../../lib/useDismiss';

export default function AccountActivityRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const router = useRouter();
  const back = useDismiss({ pathname: '/account/[id]', params: { id } });

  return (
    <RequireAuth>
      <AccountActivityContent accountActivity={{ id, close: () => router.dismissTo('/(tabs)/accounts'), back }} />
    </RequireAuth>
  );
}
