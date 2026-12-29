import type { Href } from 'expo-router';

type BankScope = { userId: string; householdId: string };
type BankIntent = BankScope & { itemId: string; expiresAt: number };

export const bankConnectionsHref = { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } } as const satisfies Href;
export const simplefinImportHref = { pathname: '/import', params: { source: 'simplefin' } } as const satisfies Href;
export const simplefinAccessLabel = 'Manage SimpleFIN connection';

// Only the generic task is part of the route. The viewer's chosen bank can
// be opened once, during this navigation, after the destination verifies it.
export function createBankConnectionIntent(now = Date.now) {
  let pending: BankIntent | undefined;
  return {
    remember(scope: BankScope, itemId: string) {
      pending = { ...scope, itemId, expiresAt: now() + 30_000 };
    },
    read(userId: string) {
      return pending?.userId === userId && pending.expiresAt > now() ? pending : undefined;
    },
    consume(intent: BankIntent) {
      if (pending === intent) pending = undefined;
    },
    clear() { pending = undefined; },
  };
}

export const bankConnectionIntent = createBankConnectionIntent();
