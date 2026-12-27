import { useLocalSearchParams, useRoute, useRouter } from 'expo-router';
import { useNavigationState } from 'expo-router/react-navigation';

import AccountActivityContent from '../../../components/AccountActivityContent';
import { RequireAuth } from '../../../components/RequireAuth';
import { useDismiss } from '../../../lib/useDismiss';

export default function AccountActivityRoute() {
  const { id } = useLocalSearchParams<{ id: string }>();
  const { key } = useRoute();
  const fromImport = useNavigationState((state) => {
    const index = state.routes.findIndex((route) => route.key === key);
    return index > 0 && state.routes[index - 1]?.name === 'import/index';
  });
  const router = useRouter();
  const back = useDismiss({ pathname: '/account/[id]', params: { id } });

  return (
    <RequireAuth>
      <AccountActivityContent accountActivity={{ id, fromImport, close: () => router.dismissTo('/(tabs)/accounts'), back }} />
    </RequireAuth>
  );
}
