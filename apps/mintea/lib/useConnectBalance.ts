import { useMemo, useSyncExternalStore } from 'react';
import { randomUUID } from 'expo-crypto';
import type { ConnectBalanceTarget, ConnectBalanceView } from './connectBalanceView';
import { useConnectSession } from './connectSession';
import { balanceController } from './connectBalanceRequest';

const off: ConnectBalanceView = { state: { kind: 'off' } };
const disabled = { read: () => off, subscribe: () => () => {} };

export function useConnectBalance(target: ConnectBalanceTarget | null): ConnectBalanceView {
  const session = useConnectSession();
  const { householdId, itemId, ownerId } = target ?? {};
  const controller = useMemo(() => {
    if (!session || !householdId || !itemId || !ownerId || session.household !== householdId || session.viewer !== ownerId) {
      return disabled;
    }
    return balanceController(session, { householdId, itemId, ownerId }, randomUUID);
  }, [session, householdId, itemId, ownerId]);
  return useSyncExternalStore(controller.subscribe, controller.read, disabled.read);
}
