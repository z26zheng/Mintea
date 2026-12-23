import { chunkKey, joinChunks, parseChunkCount, splitIntoChunks } from '@mintea/core';
import type { AuthStorageEntry } from './authSession';

export type SessionStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

// Allow nearly 96 KiB of session data while bounding keystore operations and
// allocations, including reads of the old numeric manifests.
const MAX_CHUNKS = 64;
const REMOVED = 'session-v2:removed';
type Bank = 'a' | 'b';
type ConditionalCommit = { previousPointer: string | null; onCommit: () => void };
type Manifest =
  | { kind: 'missing' | 'removed' | 'invalid' }
  | { kind: 'legacy'; count: number }
  | { kind: 'bank'; bank: Bank; count: number };

function parseManifest(raw: string | null): Manifest {
  if (raw === null) return { kind: 'missing' };
  if (raw === REMOVED) return { kind: 'removed' };
  const match = /^session-v2:([ab]):([1-9]\d*)$/.exec(raw);
  const count = parseChunkCount(match?.[2] ?? raw, MAX_CHUNKS);
  if (count === null) return { kind: 'invalid' };
  return match ? { kind: 'bank', bank: match[1] as Bank, count } : { kind: 'legacy', count };
}

const bankKey = (key: string, bank: Bank) => `${key}.session-v2.${bank}`;
const retirementKey = (key: string) => `${key}.session-v2.legacy-retired`;
const legacyCountKey = (key: string) => `${key}.session-v2.legacy-count`;
const otherBank = (bank: Bank): Bank => bank === 'a' ? 'b' : 'a';

export function createNativeSessionStorage(secure: SessionStorage, legacy: SessionStorage) {
  const pending = new Map<string, Promise<void>>();
  const removalFences = new Map<string, symbol>();
  const retiredLegacy = new Set<string>();
  const inspected = new Set<string>();

  function inOrder<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (pending.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(() => {}, () => {});
    pending.set(key, tail);
    void tail.then(() => { if (pending.get(key) === tail) pending.delete(key); });
    return result;
  }

  async function retireLegacy(key: string, retry = false): Promise<boolean> {
    if (!retry && retiredLegacy.has(key)) return true;
    // The marker lives with the old value. A future keystore reset must not
    // revive that plaintext copy, even if its deletion failed.
    const [marker, removal] = await Promise.allSettled([
      legacy.setItem(retirementKey(key), '1'),
      legacy.removeItem(key),
    ]);
    if (marker.status === 'fulfilled' && removal.status === 'fulfilled') retiredLegacy.add(key);
    return marker.status === 'fulfilled' || removal.status === 'fulfilled';
  }

  async function readChunks(prefix: string, count: number): Promise<string | null> {
    const chunks = await Promise.all(Array.from({ length: count }, (_, index) => secure.getItem(chunkKey(prefix, index))));
    return joinChunks(chunks);
  }

  function readActive(key: string, active: Manifest): Promise<string | null> {
    if (active.kind === 'bank') return readChunks(bankKey(key, active.bank), active.count);
    if (active.kind === 'legacy') return readChunks(key, active.count);
    return Promise.resolve(null);
  }

  async function readDurable(key: string, active: Manifest): Promise<string | null> {
    if (active.kind === 'missing' && !retiredLegacy.has(key) && await legacy.getItem(retirementKey(key)) === null) {
      return legacy.getItem(key);
    }
    return readActive(key, active);
  }

  async function clearChunks(prefix: string, first: number, count: number) {
    for (let index = first; index < count; index += 1) {
      await secure.removeItem(chunkKey(prefix, index));
    }
  }

  async function cleanBank(key: string, bank: Bank, keep = 0, minimum = 0) {
    const prefix = bankKey(key, bank);
    const raw = await secure.getItem(prefix);
    const reserved = raw === null ? 0 : (parseChunkCount(raw, MAX_CHUNKS) ?? MAX_CHUNKS);
    await clearChunks(prefix, keep, Math.max(reserved, minimum));
    if (keep && reserved !== keep) await secure.setItem(prefix, String(keep));
    if (!keep && raw !== null) await secure.removeItem(prefix);
  }

  async function reserveLegacyChunks(key: string, count: number) {
    const raw = await secure.getItem(legacyCountKey(key));
    const reserved = raw === null ? 0 : (parseChunkCount(raw, MAX_CHUNKS) ?? MAX_CHUNKS);
    if (count > reserved) await secure.setItem(legacyCountKey(key), String(count));
  }

  async function cleanLegacyChunks(key: string, minimum = 0) {
    const raw = await secure.getItem(legacyCountKey(key));
    const reserved = raw === null ? 0 : (parseChunkCount(raw, MAX_CHUNKS) ?? MAX_CHUNKS);
    let count = Math.max(reserved, minimum);
    if (!count && await secure.getItem(chunkKey(key, 0)) !== null) count = MAX_CHUNKS;
    if (count > reserved) await reserveLegacyChunks(key, count);
    await clearChunks(key, 0, count);
    if (count) await secure.removeItem(legacyCountKey(key));
  }

  function cleanRemoved(key: string, previous: Manifest) {
    return Promise.allSettled([
      cleanBank(key, 'a', 0, previous.kind === 'bank' && previous.bank === 'a' ? previous.count : 0),
      cleanBank(key, 'b', 0, previous.kind === 'bank' && previous.bank === 'b' ? previous.count : 0),
      cleanLegacyChunks(key, previous.kind === 'legacy' ? previous.count : 0),
    ]);
  }

  async function restorePointer(key: string, published: string | null, previous: string | null) {
    // The queue covers this adapter. Another instance may have already
    // replaced the pointer, in which case its chunks must stay untouched.
    if (published === previous || await secure.getItem(key) !== published) return false;
    try {
      if (previous === null) await secure.removeItem(key);
      else await secure.setItem(key, previous);
    } catch (error) {
      if (await secure.getItem(key) !== previous) throw error;
    }
    return true;
  }

  async function commit(key: string, value: string, previous: Manifest, canPublish: () => boolean,
    conditional?: ConditionalCommit) {
    const chunks = splitIntoChunks(value, undefined, MAX_CHUNKS);
    const bank = previous.kind === 'bank' ? otherBank(previous.bank) : 'a';
    const prefix = bankKey(key, bank);
    const raw = await secure.getItem(prefix);
    const reserved = raw === null ? 0 : (parseChunkCount(raw, MAX_CHUNKS) ?? MAX_CHUNKS);
    if (previous.kind === 'legacy') await reserveLegacyChunks(key, previous.count);

    // Reserve the bank before staging data, so a restart can clean its partial
    // writes. Keep the previous value readable until the manifest switches.
    await secure.setItem(prefix, String(Math.max(reserved, chunks.length)));
    for (const [index, chunk] of chunks.entries()) {
      await secure.setItem(chunkKey(prefix, index), chunk);
    }
    if (!canPublish()) return false;
    const published = `session-v2:${bank}:${chunks.length}`;
    try {
      await secure.setItem(key, published);
    } catch (error) {
      // The native write can commit even when its acknowledgment is lost.
      // Such a write still needs the same cancellation check as a success.
      const stored = await secure.getItem(key);
      if (stored !== published) {
        if (conditional && stored !== conditional.previousPointer) return false;
        throw error;
      }
    }
    if (conditional && !canPublish()) {
      if (await restorePointer(key, published, conditional.previousPointer)) {
        await Promise.allSettled([cleanBank(key, bank)]);
      }
      return false;
    }
    conditional?.onCommit();

    // The new value is committed. Cleanup must not turn that into a failed save.
    await Promise.allSettled([
      retireLegacy(key),
      cleanBank(key, bank, chunks.length),
      cleanBank(key, otherBank(bank), 0, previous.kind === 'bank' ? previous.count : 0),
      cleanLegacyChunks(key),
    ]);
    return true;
  }

  async function removeDurably(key: string, previous: Manifest) {
    const retired = retireLegacy(key, true);
    try {
      await secure.setItem(key, REMOVED);
    } catch (error) {
      // If the legacy copy is gated, deleting the pointer is also safe.
      if (!await retired) throw error;
      await secure.removeItem(key);
    }
    // Leave the committed chunks intact when both removal paths fail so a
    // retry can still identify the session behind the in-memory fence.
    await Promise.all([retired, cleanRemoved(key, previous)]);
  }

  async function commitRemoval(key: string, previousPointer: string | null, canCommit: () => boolean, onCommit: () => void) {
    if (!canCommit()) return false;
    let published: string | null = REMOVED;
    try {
      await secure.setItem(key, REMOVED);
    } catch (error) {
      const currentPointer = await secure.getItem(key);
      if (currentPointer !== REMOVED) {
        if (currentPointer !== previousPointer) return false;
        // A pointer deletion can be staged only if it cannot expose plaintext.
        // Retiring a live legacy copy here would make cancellation irreversible.
        const legacySafe = retiredLegacy.has(key) || await legacy.getItem(retirementKey(key)) !== null ||
          await legacy.getItem(key) === null;
        if (!legacySafe) throw error;
        if (await secure.getItem(key) !== previousPointer || !canCommit()) return false;
        try {
          await secure.removeItem(key);
        } catch (removeError) {
          if (await secure.getItem(key) !== null) throw removeError;
        }
        published = null;
      }
    }
    if (canCommit()) {
      onCommit();
      return true;
    }

    await restorePointer(key, published, previousPointer);
    return false;
  }

  function removeItem(key: string) {
    // An already queued read must not deliver a session after removal starts.
    removalFences.set(key, Symbol());
    return inOrder(key, async () => {
      const previous = parseManifest(await secure.getItem(key).catch(() => null));
      await removeDurably(key, previous);
    });
  }

  const storage = {
    getItem(key: string) {
      return inOrder(key, async () => {
        if (removalFences.has(key)) return null;
        try {
          const active = parseManifest(await secure.getItem(key));
          let value: string | null = null;
          if (active.kind === 'bank' || active.kind === 'legacy') {
            value = await readActive(key, active);
            await retireLegacy(key);
            if (active.kind === 'bank' && value !== null && !inspected.has(key)) {
              const cleaned = await Promise.allSettled([cleanBank(key, otherBank(active.bank)), cleanLegacyChunks(key)]);
              if (cleaned.every((result) => result.status === 'fulfilled')) inspected.add(key);
            }
          } else if (active.kind !== 'missing' || retiredLegacy.has(key) || await legacy.getItem(retirementKey(key)) !== null) {
            await retireLegacy(key);
            if (active.kind === 'removed' && !inspected.has(key)) {
              const cleaned = await cleanRemoved(key, active);
              if (cleaned.every((result) => result.status === 'fulfilled')) inspected.add(key);
            }
          } else if (!removalFences.has(key)) {
            value = await legacy.getItem(key);
            if (value !== null && !removalFences.has(key)) await commit(key, value, active, () => !removalFences.has(key));
          }
          return removalFences.has(key) ? null : value;
        } catch {
          // A temporarily unavailable keystore must not read an older source.
          return null;
        }
      });
    },

    setItem(key: string, value: string) {
      const fence = removalFences.get(key);
      return inOrder(key, async () => {
        const canPublish = () => removalFences.get(key) === fence;
        if (!canPublish()) return;
        await commit(key, value, parseManifest(await secure.getItem(key)), canPublish);
        if (canPublish()) removalFences.delete(key);
      });
    },

    setIfCurrent(key: string, value: string, matches: (raw: string | null) => boolean) {
      const fence = removalFences.get(key);
      return inOrder(key, async () => {
        const canPublish = () => removalFences.get(key) === fence;
        const previous = parseManifest(await secure.getItem(key));
        if (fence || !canPublish() || !matches(await readDurable(key, previous))) return false;
        await commit(key, value, previous, canPublish);
        return canPublish();
      });
    },

    removeItem,

    removeIfCurrent(key: string, matches: (raw: string | null) => boolean, related: readonly string[]) {
      return inOrder(key, async () => {
        const fence = removalFences.get(key);
        const previousPointer = await secure.getItem(key);
        const previous = parseManifest(previousPointer);
        const raw = await readDurable(key, previous);
        const canCommit = () => removalFences.get(key) === fence && matches(raw);
        const stopReads = () => removalFences.set(key, Symbol());
        try {
          if (!await commitRemoval(key, previousPointer, canCommit, stopReads)) return false;
        } catch (error) {
          // If the user still wants to leave and both durable writes fail,
          // keep the credential out of SDK reads until the user retries.
          // A canceled switch leaves the original session readable.
          if (canCommit()) stopReads();
          throw error;
        }

        // The session is gone. Cleanup failures must not report that the
        // original session can still be used, and cancellation is now moot.
        await Promise.allSettled([retireLegacy(key, true), cleanRemoved(key, previous),
          ...related.map((name) => removeItem(name))]);
        return true;
      });
    },
  };
  return {
    ...storage,
    updateIfCurrent(key: string, matches: (raw: string | null) => boolean,
      updates: readonly AuthStorageEntry[], expected: readonly AuthStorageEntry[] = [], onCommit?: () => void) {
      return inOrder(key, async () => {
        const previousPointer = await secure.getItem(key);
        const previous = parseManifest(previousPointer);
        for (const [name, value] of expected) {
          if (await inOrder(name, async () => readDurable(name, parseManifest(await secure.getItem(name)))) !== value) return false;
        }
        const raw = await readDurable(key, previous);
        if (!matches(raw)) return false;
        for (const [name, value] of updates) {
          if (name === key && value !== null) {
            const fence = removalFences.get(key);
            const canPublish = () => removalFences.get(key) === fence && matches(raw);
            if (!await commit(key, value, previous, canPublish, {
              previousPointer,
              onCommit: () => { removalFences.delete(key); onCommit?.(); },
            })) return false;
          } else if (name === key) {
            await removeDurably(key, previous);
          } else if (value === null) await storage.removeItem(name);
          else await storage.setItem(name, value);
        }
        return true;
      });
    },
  };
}
