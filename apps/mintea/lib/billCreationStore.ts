import type { AuthStorageUpdates } from './authSession';

type Storage = {
  getItem(key: string): Promise<string | null>;
  updateIfCurrent(key: string, matches: (raw: string | null) => boolean, updates: AuthStorageUpdates): Promise<boolean>;
};

const lifetime = 24 * 60 * 60 * 1000;
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i;
export type BillCreationKind = 'manual' | 'final-charge';
type BillCreationAttempt = { id: string; kind: BillCreationKind };

function keyFor(scope: string) {
  if (!/^[\w-]+\.[\w-]+$/.test(scope) || scope.length > 100) throw new Error('Verify your Bills workspace.');
  return `mintea.bill-create-v1.${scope}`;
}

function liveAttempt(raw: string | null, now: number): BillCreationAttempt | null {
  if (!raw || raw.length > 100) return null;
  try {
    const value = JSON.parse(raw);
    if (typeof value?.id === 'string' && uuid.test(value.id) && Number.isSafeInteger(value.expiresAt) &&
        value.expiresAt > now && value.expiresAt <= now + lifetime) {
      const fields = Object.keys(value).length;
      if (fields === 2 && value.kind === undefined) return { id: value.id, kind: 'manual' };
      if (fields === 3 && value.kind === 'final-charge') return { id: value.id, kind: value.kind };
    }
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
      const attempt = liveAttempt(raw, clock());
      if (!attempt && raw !== null && !signal.aborted) {
        void storage.updateIfCurrent(key, (current) => !signal.aborted && current === raw, [[key, null]]).catch(() => {});
      }
      return attempt;
    },
    // Persist before sending the insert. Another tab may already own the
    // current attempt, in which case the caller must check that exact ID.
    async reserve(scope: string, id: string, kind: BillCreationKind, signal: AbortSignal) {
      if (!uuid.test(id)) throw new Error('A bill save ID is required.');
      const key = keyFor(scope);
      const now = clock();
      const reservation: { previous: BillCreationAttempt | null } = { previous: null };
      const stored = JSON.stringify({ id, expiresAt: now + lifetime, ...(kind === 'final-charge' ? { kind } : {}) });
      const saved = await storage.updateIfCurrent(key, (raw) => {
        const previous = liveAttempt(raw, now);
        reservation.previous = previous;
        return !signal.aborted && (!previous || (previous.id === id && previous.kind === kind));
      }, () => reservation.previous ? [] : [[key, stored]]);
      const { previous } = reservation;
      if (!signal.aborted && previous && (previous.id !== id || previous.kind !== kind)) return previous;
      if (signal.aborted || !saved) throw new Error('Could not remember the bill save.');
      return { id, kind };
    },
    async forget(scope: string, id: string) {
      const key = keyFor(scope);
      await storage.updateIfCurrent(key, (raw) => liveAttempt(raw, clock())?.id === id, [[key, null]]);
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
