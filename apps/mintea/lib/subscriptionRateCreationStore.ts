import type { AuthStorageUpdates } from './authSession';

type Storage = {
  getItem(key: string): Promise<string | null>;
  updateIfCurrent(key: string, matches: (raw: string | null) => boolean, updates: AuthStorageUpdates): Promise<boolean>;
};

export type SubscriptionRateCreationScope = { userId: string; householdId: string; billId: string };

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function keyFor({ userId, householdId, billId }: SubscriptionRateCreationScope) {
  if (![userId, householdId, billId].every((id) => uuid.test(id))) throw new Error('Verify your subscription.');
  return `mintea.subscription-rate-create-v1.${userId}.${householdId}.${billId}`;
}

function pendingId(raw: string | null) {
  if (raw !== null && !uuid.test(raw)) throw new Error('Could not read the earlier rate save.');
  return raw;
}

export function createSubscriptionRateCreationStore(storage: Storage) {
  return {
    async read(scope: SubscriptionRateCreationScope) {
      return pendingId(await storage.getItem(keyFor(scope)));
    },
    async reserve(scope: SubscriptionRateCreationScope, id: string, signal: AbortSignal) {
      if (!uuid.test(id)) throw new Error('A rate save ID is required.');
      const key = keyFor(scope);
      let previous: string | null = null;
      const reserved = await storage.updateIfCurrent(key, (raw) => {
        if (signal.aborted) return false;
        previous = pendingId(raw);
        return previous === null;
      }, [[key, id]]);
      if (!signal.aborted && reserved) return id;
      if (!signal.aborted && previous !== null) return previous;
      throw new Error('Could not remember the rate save.');
    },
    async forget(scope: SubscriptionRateCreationScope, id: string, signal: AbortSignal) {
      const key = keyFor(scope);
      await storage.updateIfCurrent(key, (raw) => !signal.aborted && raw === id, [[key, null]]);
    },
  };
}
