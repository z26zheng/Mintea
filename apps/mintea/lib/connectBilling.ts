import { useEffect, useMemo, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import type { ConnectBillingView } from './connectBillingView';
import { connectBillingController } from './connectBillingController';
import { useConnectSession } from './connectSession';
import { buyStorePlan, manageStorePlan, restoreStorePlan, storeConfigured, storeSource, verifyStoreOffer } from './connectStore';
import { withRequestDeadline } from './requestDeadline';

const off: ConnectBillingView = { state: { kind: 'off' } };
const disabled = { read: () => off, subscribe: () => () => {}, refresh() {} };

export function useConnectBilling(): ConnectBillingView {
  const session = useConnectSession();
  const controller = useMemo(() => {
    const source = Platform.OS === 'web' ? 'stripe' : storeSource();
    if (!session || !source) return disabled;
    return connectBillingController(session, {
      source,
      configured: source === 'stripe' ? typeof window !== 'undefined' && window.location.origin === 'https://mintea-ai.app'
        : storeConfigured(),
      verify: (subject, live) => withRequestDeadline(
        signal => verifyStoreOffer(subject, () => !signal.aborted && live()), 'Check store availability.'),
      buy: buyStorePlan, restore: restoreStorePlan, manage: manageStorePlan,
      open(url: string) {
        if (Platform.OS !== 'web' || typeof window === 'undefined' ||
          window.location.origin !== 'https://mintea-ai.app' || !session.visible()) throw new Error('Open Mintea on the web.');
        window.location.assign(url);
      },
    });
  }, [session]);
  useEffect(() => {
    if (controller === disabled) return;
    if (Platform.OS === 'web') {
      const refresh = () => { if (document.visibilityState === 'visible') controller.refresh(); };
      window.addEventListener('pageshow', refresh);
      document.addEventListener('visibilitychange', refresh);
      return () => {
        window.removeEventListener('pageshow', refresh);
        document.removeEventListener('visibilitychange', refresh);
      };
    }
    const subscription = AppState.addEventListener('change', state => { if (state === 'active') controller.refresh(); });
    return () => subscription.remove();
  }, [controller]);
  return useSyncExternalStore(controller.subscribe, controller.read, disabled.read);
}
