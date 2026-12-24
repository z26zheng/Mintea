import type { AuthStorageUpdates } from './authSession';

type Storage = {
  getItem(key: string): Promise<string | null>;
  updateIfCurrent(key: string, matches: (raw: string | null) => boolean, updates: AuthStorageUpdates): Promise<boolean>;
};

const lifetime = 24 * 60 * 60 * 1000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;

function keyFor(scope: string) {
  if (!/^[\w-]+\.[\w-]+$/.test(scope) || scope.length > 100) throw new Error('Verify your Bills workspace.');
  return `mintea.bill-create-v1.${scope}`;
}

function liveId(raw: string | null, now: number): string | null {
  if (!raw || raw.length > 100) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.id === 'string' && uuid.test(value.id) && Number.isSafeInteger(value.expiresAt) &&
        value.expiresAt > now && value.expiresAt <= now + lifetime && Object.keys(value).length === 2) return value.id;
  } catch {
    // Corrupt or unsupported values are not pending attempts.
  }
  return null;
}

export function createBillCreationStore(storage: Storage, clock = Date.now) {
  return {
    async latest(scope: string, signal: AbortSignal) {
      const key = keyFor(scope);
      const raw = await storage.getItem(key);
      const id = liveId(raw, clock());
      if (!id && raw !== null && !signal.aborted) {
        void storage.updateIfCurrent(key, (current) => !signal.aborted && current === raw, [[key, null]]).catch(() => {});
      }
      return id;
    },
    // Persist before sending the insert. Another tab may already own the
    // current attempt, in which case the caller must check that exact ID.
    async reserve(scope: string, id: string, signal: AbortSignal) {
      if (!uuid.test(id)) throw new Error('A bill save ID is required.');
      const key = keyFor(scope);
      const now = clock();
      let prior: string | null = null;
      const saved = await storage.updateIfCurrent(key, (raw) => {
        prior = liveId(raw, now);
        return !signal.aborted && (!prior || prior === id);
      }, () => prior === id ? [] : [[key, JSON.stringify({ id, expiresAt: now + lifetime })]]);
      if (!signal.aborted && prior && prior !== id) return prior;
      if (signal.aborted || !saved) throw new Error('Could not remember the bill save.');
      return id;
    },
    async forget(scope: string, id: string) {
      const key = keyFor(scope);
      await storage.updateIfCurrent(key, (raw) => liveId(raw, clock()) === id, [[key, null]]);
    },
  };
}

export function newBillCreationId(randomUUID: () => string, fillRandom: (bytes: Uint8Array) => Uint8Array) {
  try {
    const id = randomUUID();
    if (uuid.test(id)) return id;
  } catch {
    // Web can expose secure random bytes without exposing randomUUID.
  }
  try {
    const bytes = fillRandom(new Uint8Array(16));
    bytes[6] = (bytes[6]! & 15) | 64;
    bytes[8] = (bytes[8]! & 63) | 128;
    const hex = Array.from(bytes, (byte) => byte.toString(16).padStart(2, '0')).join('');
    return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
  } catch {
    return null;
  }
}
