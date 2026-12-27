import { lazy, Suspense, type ComponentProps } from 'react';
import { Text } from 'react-native';
import type TransactionsRoute from '../app/(tabs)/transactions';

// Use the tab's existing async entry instead of pulling the ledger into the common bundle.
const Activity = lazy(() => import('../app/(tabs)/transactions'));

export default function AccountActivityContent(props: ComponentProps<typeof TransactionsRoute>) {
  return (
    <Suspense fallback={<Text role="status" className="py-16 text-center text-sm text-ink-600 dark:text-ink-300">Loading activity…</Text>}>
      <Activity {...props} />
    </Suspense>
  );
}
