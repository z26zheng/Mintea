import { chunkKey, joinChunks, parseChunkCount, splitIntoChunks } from '@mintea/core';
import type { AuthStorageEntry, AuthStorageUpdates, AuthStorageValue } from './authSession';

export type SessionStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
};

// A locked keystore may reject the very first sign-out write. Keep a warning
// in independent app storage so restarting cannot silently reopen that login.
// Store only a session UUID with an optional switch hint, or a generic
// warning. The marker cannot authorize a read, a write, or a deletion.
export function createNativeExitWarning(store: SessionStorage, sessionKey: string) {
  const key = sessionKey + '.session-v2.exit';
  const unknown = 'pending';
  const switchPrefix = 'switch:';
  const identifier = (id: string | null) => id && /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(id) ? id : unknown;
  let marker: string | null = null;
  let initialized = false;
  let pending = store.getItem(key).then((saved) => {
    if (initialized || saved === null) return;
    const login = identifier(saved.startsWith(switchPrefix) ? saved.slice(switchPrefix.length) : saved);
    marker = login !== unknown && saved.startsWith(switchPrefix) ? switchPrefix + login : login;
  }, () => { if (!initialized) marker = unknown; });
  function write(value: string | null) {
    initialized = true;
    marker = value;
    // Finish an earlier dismissal before recording another exit. If the
    // warning store is unavailable, still attempt the real credential removal.
    pending = pending.then(() => value === null ? store.removeItem(key) : store.setItem(key, value)).catch(() => {});
    return pending;
  }
  return {
    get ready() { return pending; },
    matches(id: string | null) {
      const login = identifier(id);
      return marker === unknown || marker === login || marker === switchPrefix + login;
    },
    switching(id: string | null) { return marker === switchPrefix + identifier(id); },
    mark(id: string | null, switching = false) {
      const login = identifier(id);
      return write(switching && login !== unknown ? switchPrefix + login : login);
    },
    clear() { return marker === null ? pending : write(null); },
  };
}

// Allow nearly 96 KiB of session data while bounding keystore operations and
// allocations, including reads of the old numeric manifests.
const MAX_CHUNKS = 64;
const REMOVED = 'session-v2:removed';
type Bank = 'a' | 'b';
type ConditionalCommit = { previousPointer: string | null; acceptSignIn?: boolean; onCommit?: () => void };
type SecureSessionStorage = SessionStorage & {
  // Only the final short manifest can be published synchronously. All token
  // chunks, staging, migration and cleanup use the asynchronous API.
  activateSignIn(key: string, pointer: string): undefined;
};
type Manifest =
  | { kind: 'missing' | 'removed' | 'invalid' }
  | { kind: 'legacy'; count: number }
  | { kind: 'bank'; bank: Bank; count: number; generation?: string };
type RelatedRemoval = readonly [name: string, value: string | null | undefined];
type RemovalReceipt = {
  marker: string;
  previous: Manifest;
  raw: string | null;
  related: readonly RelatedRemoval[];
};
type RemovalFence = { receipt?: RemovalReceipt; relatedCleanupFailed?: true };

function parseManifest(raw: string | null): Manifest {
  if (raw === null) return { kind: 'missing' };
  if (/^session-v2:removed(?::[1-9]\d*)?$/.test(raw)) return { kind: 'removed' };
  const paired = /^session-v3:([ab]):([1-9]\d*):([a-f0-9]{32})$/.exec(raw);
  if (paired) {
    const count = parseChunkCount(paired[2], MAX_CHUNKS);
    return count === null ? { kind: 'invalid' } : { kind: 'bank', bank: paired[1] as Bank, count, generation: paired[3] };
  }
  const match = /^session-v2:([ab]):([1-9]\d*)$/.exec(raw);
  const count = parseChunkCount(match?.[2] ?? raw, MAX_CHUNKS);
  if (count === null) return { kind: 'invalid' };
  return match ? { kind: 'bank', bank: match[1] as Bank, count } : { kind: 'legacy', count };
}

const bankKey = (key: string, bank: Bank) => `${key}.session-v2.${bank}`;
const retirementKey = (key: string) => `${key}.session-v2.legacy-retired`;
const generationKey = (key: string) => `${key}.session-v3.generation`;
const legacyCountKey = (key: string) => `${key}.session-v2.legacy-count`;
const stagedKey = (key: string) => `${key}.session-v2.staged`;
const otherBank = (bank: Bank): Bank => bank === 'a' ? 'b' : 'a';
let stageSequence = 0;

// Adapters in this runtime can wrap the same Keychain and app storage with
// different objects. Serialize the whole read, cleanup or publication by
// logical key, including the wait for the native pointer write to finish.
const pending = new Map<string, Promise<void>>();

export function createNativeSessionStorage(secure: SecureSessionStorage, legacy: SessionStorage,
  newGeneration?: () => string) {
  const removalFences = new Map<string, RemovalFence>();
  const retiredLegacy = new Set<string>();
  const inspected = new Set<string>();

  function inOrder<T>(key: string, operation: () => Promise<T>): Promise<T> {
    const result = (pending.get(key) ?? Promise.resolve()).then(operation);
    const tail = result.then(() => {}, () => {});
    pending.set(key, tail);
    void tail.then(() => { if (pending.get(key) === tail) pending.delete(key); });
    return result;
  }

  async function legacyRetirementConfirmed(key: string) {
    const marker = await legacy.getItem(retirementKey(key)).catch(() => null);
    return marker !== null || (await legacy.getItem(key).catch(() => undefined)) === null;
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
    return marker.status === 'fulfilled' || removal.status === 'fulfilled' ||
      (retry && await legacyRetirementConfirmed(key));
  }

  async function verifyLegacyRemoval(key: string) {
    if (!await retireLegacy(key, true)) throw new Error('Could not remove the legacy sign-in. Try again.');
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
      newGeneration && legacy.removeItem(generationKey(key)),
      cleanBank(key, 'a', 0, previous.kind === 'bank' && previous.bank === 'a' ? previous.count : 0),
      cleanBank(key, 'b', 0, previous.kind === 'bank' && previous.bank === 'b' ? previous.count : 0),
      cleanLegacyChunks(key, previous.kind === 'legacy' ? previous.count : 0),
    ]);
  }

  async function writePointer(key: string, pointer: string, previous?: string | null, onUnconfirmed?: () => void) {
    try {
      await secure.setItem(key, pointer);
    } catch (error) {
      // SecureStore can persist a write before reporting an error.
      const stored = await secure.getItem(key).catch((readError) => {
        onUnconfirmed?.();
        throw readError;
      });
      if (stored !== pointer) {
        if (previous !== undefined && stored !== previous) return false;
        throw error;
      }
    }
    return true;
  }

  // iOS may keep Keychain items when the app's own storage is removed.
  // Check the installation *before* reading chunks, comparing a session or
  // repairing legacy state. A failed storage read must remain retryable.
  async function readPointer(key: string) {
    const raw = await secure.getItem(key);
    if (!newGeneration && !raw?.startsWith('session-v3:')) return raw;
    const active = parseManifest(raw);
    if (active.kind !== 'bank' && active.kind !== 'legacy') return raw;
    // In-place upgrades have the earlier per-key marker in the app container.
    // Their next save pairs the new pointer with a fresh local value.
    const sameInstallation = active.kind === 'bank' && active.generation
      ? await legacy.getItem(generationKey(key)) === active.generation
      : await legacy.getItem(retirementKey(key)) === '1';
    // The in-process queue cannot exclude a change outside this runtime.
    if (await secure.getItem(key) !== raw) throw new Error('Saved sign-in changed. Try again.');
    if (sameInstallation) return raw;
    // Retire the pointer first. Writing the old marker before this succeeds
    // could make a previous installation's credential readable after a crash.
    if (!await writePointer(key, REMOVED, raw)) throw new Error('Saved sign-in changed. Try again.');
    await cleanRemoved(key, active);
    return REMOVED;
  }

  async function publicationPointer(key: string, previous: Manifest, bank: Bank, count: number) {
    if (!newGeneration) return `session-v2:${bank}:${count}`;
    // Keep the existing pair valid while staging a refresh or a replacement.
    let generation = previous.kind === 'bank' ? previous.generation : undefined;
    if (!generation) {
      generation = newGeneration().replaceAll('-', '').toLowerCase();
      if (!/^[a-f0-9]{32}$/.test(generation)) throw new Error('Cannot save this sign-in.');
      await legacy.setItem(generationKey(key), generation);
    }
    if (await legacy.getItem(generationKey(key)) !== generation) throw new Error('Saved sign-in storage is unavailable.');
    return `session-v3:${bank}:${count}:${generation}`;
  }

  async function publishStagedPointer(key: string, previous: string | null, pointer: string,
    canPublish: () => boolean, publish: () => Promise<boolean>) {
    if (!canPublish()) return false;
    const staging = stagedKey(key);
    const staged = `${pointer}:${++stageSequence}`;
    try {
      // This pointer is never used for reads, including after restart. The
      // existing manifest remains authoritative until the atomic write below.
      await writePointer(staging, staged);
      if (await secure.getItem(key) !== previous || !canPublish()) return false;
      // Once the native commit has been issued, its durable result determines
      // the outcome. Attempting a second write to undo it cannot be made safe.
      return await publish();
    } finally {
      try {
        if (await secure.getItem(staging) === staged) await secure.removeItem(staging);
      } catch { /* A leftover staged pointer cannot change the active session. */ }
    }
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
    const published = await publicationPointer(key, previous, bank, chunks.length);
    const publish = async () => {
      if (conditional?.acceptSignIn) {
        // Back can abandon a login during any await. Once the active pointer
        // exists a restart can restore it, even if JS never resumes to remove
        // it. Accept and publish the sign-in in one turn after the last check.
        secure.activateSignIn(key, published);
      } else if (!await writePointer(key, published, conditional?.previousPointer)) return false;
      conditional?.onCommit?.();
      return true;
    };
    const committed = conditional
      ? await publishStagedPointer(key, conditional.previousPointer, published, canPublish, publish)
      : canPublish() && await publish();
    if (!committed) return false;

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
    // On iOS the legacy marker also proves an in-place update. Never create
    // that marker while an earlier installation's pointer could still be live.
    const retired = newGeneration ? null : retireLegacy(key, true);
    try {
      await writePointer(key, REMOVED);
    } catch (error) {
      // If the legacy copy is already gated, deleting the pointer is safe.
      if (!await (retired ?? legacyRetirementConfirmed(key))) throw error;
      await secure.removeItem(key);
    }
    if (!await (retired ?? retireLegacy(key, true))) throw new Error('Could not remove the legacy sign-in. Try again.');
    await cleanRemoved(key, previous);
  }

  async function commitRemoval(key: string, previousPointer: string | null, marker: string, canCommit: () => boolean,
    onUnconfirmed: () => void, onCommit: () => boolean | Promise<boolean>) {
    return publishStagedPointer(key, previousPointer, marker, canCommit, async () => {
      let unconfirmed = false;
      try {
        if (!await writePointer(key, marker, previousPointer, () => {
          unconfirmed = true;
          onUnconfirmed();
        })) return false;
      } catch (error) {
        // A missing pointer cannot identify which session was removed.
        // Only a matching marker can prove an interrupted checked sign-out.
        // Keep the original pointer for retry when its replacement failed.
        if (!unconfirmed && !canCommit()) return false;
        throw error;
      }
      return onCommit();
    });
  }

  const readRelated = (name: string) => inOrder(name, async () => readDurable(name, parseManifest(await readPointer(name))));

  async function removeRelated([name, expected]: RelatedRemoval) {
    if (expected === undefined) return;
    await inOrder(name, async () => {
      const previous = parseManifest(await readPointer(name));
      if (await readDurable(name, previous) !== expected) return;
      try {
        await removeDurably(name, previous);
      } catch (error) {
        // Hide an old value that failed to clear. A queued replacement still
        // gets its turn to write, including one triggered by the exit callback.
        if (!removalFences.has(name)) removalFences.set(name, { relatedCleanupFailed: true });
        throw error;
      }
    });
  }

  function finishRemoval(key: string, previous: Manifest, related: readonly RelatedRemoval[], tryLegacyCleanup = false) {
    // Cleanup cannot undo the committed removal.
    return Promise.allSettled([
      tryLegacyCleanup && retireLegacy(key, true), cleanRemoved(key, previous), ...related.map(removeRelated),
    ]);
  }

  async function removeChecked(key: string, pointer: string | null, previous: Manifest, raw: string | null, canCommit: () => boolean,
    related: readonly RelatedRemoval[] = [], onCommit?: () => void) {
    const fence = removalFences.get(key);
    const marker = `${REMOVED}:${++stageSequence}`;
    const legacyConfirmed = await legacyRetirementConfirmed(key);
    const retryFence = { receipt: { marker, previous, raw, related: [...related] } };
    const stopReads = () => removalFences.set(key, {});
    const remember = () => {
      // The write was already issued. A retry still has to find this exact
      // marker and prove it owns the original session.
      if (removalFences.get(key) === fence) removalFences.set(key, retryFence);
    };
    const complete = () => {
      stopReads();
      onCommit?.();
      return true;
    };
    try {
      if (!await commitRemoval(key, pointer, marker, canCommit, remember, () => {
        // Only leave once neither the secure pointer nor the legacy fallback
        // can restore the session. Keep the reader covered while retrying.
        if (legacyConfirmed) return complete();
        remember();
        return verifyLegacyRemoval(key).then(async () => {
          if (await secure.getItem(key) !== marker || removalFences.get(key) !== retryFence) return false;
          return complete();
        });
      })) return false;
    } catch (error) {
      // Keep failed sign-outs out of SDK reads, retaining any receipt.
      if (removalFences.get(key) === fence && canCommit()) stopReads();
      throw error;
    }

    await finishRemoval(key, previous, related, legacyConfirmed);
    return true;
  }

  function removeItem(key: string) {
    // An already queued read must not deliver a session after removal starts.
    removalFences.set(key, {});
    return inOrder(key, async () => {
      const previous = parseManifest(await secure.getItem(key).catch(() => null));
      await removeDurably(key, previous);
    });
  }

  function writeFence(key: string) {
    const fence = removalFences.get(key);
    return fence?.relatedCleanupFailed ? undefined : fence;
  }

  const storage = {
    getItem(key: string) {
      return inOrder(key, async () => {
        if (removalFences.has(key)) return null;
        try {
          const active = parseManifest(await readPointer(key));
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
      const fence = writeFence(key);
      return inOrder(key, async () => {
        const canPublish = () => writeFence(key) === fence;
        if (!canPublish()) return;
        await commit(key, value, parseManifest(await readPointer(key)), canPublish);
        if (canPublish()) removalFences.delete(key);
      });
    },

    setIfCurrent(key: string, value: AuthStorageValue, matches: (raw: string | null) => boolean) {
      const fence = removalFences.get(key);
      return inOrder(key, async () => {
        if (fence || removalFences.get(key) !== fence) return false;
        const previousPointer = await readPointer(key);
        const previous = parseManifest(previousPointer);
        const raw = await readDurable(key, previous);
        const canPublish = () => removalFences.get(key) === fence && matches(raw);
        if (!canPublish()) return false;
        return commit(key, typeof value === 'string' ? value : value(raw), previous, canPublish, { previousPointer });
      });
    },

    removeItem,

    removeIfCurrent(key: string, matches: (raw: string | null) => boolean, related: readonly string[], onCommit?: () => void) {
      const names = [...new Set(related)].filter((name) => name !== key);
      return inOrder(key, async () => {
        const fence = removalFences.get(key);
        const previousPointer = await readPointer(key);
        const receipt = fence?.receipt;
        if (receipt && receipt.marker === previousPointer) {
          const sameCleanup = names.length === receipt.related.length &&
            names.every((name, index) => name === receipt.related[index][0]);
          // Use the original session for the caller's session and scope checks.
          if (!sameCleanup || !matches(receipt.raw) || removalFences.get(key) !== fence) return false;
          await verifyLegacyRemoval(key);
          if (await secure.getItem(key) !== receipt.marker || removalFences.get(key) !== fence) return false;
          removalFences.set(key, {});
          onCommit?.();
          await finishRemoval(key, receipt.previous, receipt.related);
          return true;
        }
        if (fence?.receipt) delete fence.receipt;
        const previous = parseManifest(previousPointer);
        const raw = await readDurable(key, previous);
        const canCommit = () => removalFences.get(key) === fence && matches(raw);
        const records = await Promise.all(names.map(async (name): Promise<RelatedRemoval> =>
          [name, await readRelated(name).catch(() => undefined)]));
        return removeChecked(key, previousPointer, previous, raw, canCommit, records, onCommit);
      });
    },
  };
  return {
    ...storage,
    // Inspect durable state under the credential lock. A public read can
    // hide a failed removal, and an incomplete record cannot prove absence.
    inspectStoredSession(key: string) {
      return inOrder(key, async () => {
        const active = parseManifest(await readPointer(key));
        const raw = await readDurable(key, active);
        if (active.kind === 'invalid' || (raw === null && (active.kind === 'bank' || active.kind === 'legacy')) ||
            (active.kind === 'removed' && !await legacyRetirementConfirmed(key))) {
          throw new Error('Saved sign-in storage is unavailable.');
        }
        return raw;
      });
    },
    updateIfCurrent(key: string, matches: (raw: string | null) => boolean,
      makeUpdates: AuthStorageUpdates, expected: readonly AuthStorageEntry[] = [], onCommit?: () => void) {
      return inOrder(key, async () => {
        const previousPointer = await readPointer(key);
        const previous = parseManifest(previousPointer);
        const raw = await readDurable(key, previous);
        if (!matches(raw)) return false;
        const updates = typeof makeUpdates === 'function' ? makeUpdates(raw) : makeUpdates;
        const cleanupValues = updates.some(([name, value]) => name === key && value === null)
          ? new Map<string, string | null | undefined>() : null;
        for (const [name, value] of expected) {
          const actual = name === key ? raw : await readRelated(name);
          if (actual !== value) return false;
          cleanupValues?.set(name, value);
        }
        if (!matches(raw)) return false;
        // Keep the values checked before staging. Related keys can be updated
        // by a new password reset or sign-up while the session pointer commits.
        const related: RelatedRemoval[] = [];
        if (cleanupValues) {
          for (const [name, value] of updates) {
            if (name === key || value !== null) continue;
            if (!cleanupValues.has(name)) cleanupValues.set(name, await readRelated(name).catch(() => undefined));
            related.push([name, cleanupValues.get(name)]);
          }
        }
        const fence = removalFences.get(key);
        const canPublish = () => removalFences.get(key) === fence && matches(raw);
        for (const [name, value] of updates) {
          if (name === key && value !== null) {
            if (!await commit(key, value, previous, canPublish, {
              previousPointer,
              // A sign-in link may replace an existing session. Another
              // link can supersede it during any asynchronous pointer write.
              acceptSignIn: !!onCommit,
              onCommit: () => {
                if (removalFences.get(key) === fence) removalFences.delete(key);
                onCommit?.();
              },
            })) return false;
          } else if (name === key) {
            // Once the credential is gone, finishRemoval attempts all matching
            // records independently. One failed deletion must not suppress the
            // SDK's sign-out event or prevent the next record from clearing.
            if (!await removeChecked(key, previousPointer, previous, raw, canPublish, related)) return false;
          } else if (value === null) {
            if (!cleanupValues) await storage.removeItem(name);
          } else await storage.setItem(name, value);
        }
        return true;
      });
    },
  };
}
