import type { AuthStorageEntry, AuthStorageUpdates, AuthStorageValue } from './authSession';

type BrowserStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Write = <T>(operation: () => T) => Promise<T>;
const storageLock = 'mintea:auth-storage:v1';
const storageWaitMs = 5_000;

function limitAcquisition<T>(operation: () => T, acquire: (run: () => T, signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const { signal } = controller;
  const started = performance.now();
  const expire = () => controller.abort(new Error('Timed out waiting for sign-in storage.'));
  const expired = new Promise<never>((_, reject) => {
    signal.addEventListener('abort', () => reject(signal.reason), { once: true });
  });
  const timer = setTimeout(expire, storageWaitMs);
  const pending = Promise.resolve().then(() => {
    if (signal.aborted) throw signal.reason;
    return acquire(() => {
      // A delayed callback can arrive before a throttled timer runs.
      if (performance.now() - started >= storageWaitMs) expire();
      if (signal.aborted) throw signal.reason;
      // Once the locked write begins, wait for its actual result.
      clearTimeout(timer);
      return operation();
    }, signal);
  });
  return Promise.race([pending, expired]).finally(() => clearTimeout(timer));
}

// Browsers without Web Locks still serialize read/write transactions on the
// same object store across tabs. The store stays empty. The operation runs
// synchronously in the transaction callback and never includes a network call.
export function writeWithIndexedDB<T>(database: IDBFactory, operation: () => T): Promise<T> {
  return limitAcquisition(operation, (run, signal) => new Promise<T>((resolve, reject) => {
    const open = database.open(storageLock, 1);
    let abandoned = false;
    let transaction: IDBTransaction | undefined;
    function abandon(error: unknown) {
      abandoned = true;
      signal.removeEventListener('abort', cancel);
      reject(error);
    }
    function cancel() {
      abandon(signal.reason);
      try { transaction?.abort(); } catch { /* The transaction has already ended. */ }
    }
    signal.addEventListener('abort', cancel, { once: true });
    open.onupgradeneeded = () => {
      if (abandoned) open.transaction?.abort();
      else open.result.createObjectStore('writes');
    };
    open.onerror = () => abandon(open.error);
    open.onblocked = () => abandon(new Error('Close older Mintea tabs and try again.'));
    open.onsuccess = () => {
      const db = open.result;
      try {
        if (abandoned) return;
        const lock = transaction = db.transaction('writes', 'readwrite');
        const acquired = lock.objectStore('writes').get('turn');
        let result: T;
        acquired.onsuccess = () => {
          if (abandoned) return;
          signal.removeEventListener('abort', cancel);
          try { result = run(); }
          catch (error) { reject(error); lock.abort(); }
        };
        lock.oncomplete = () => resolve(result);
        lock.onabort = () => abandon(lock.error ?? new Error('Could not update sign-in storage.'));
      } catch (error) {
        abandon(error);
      } finally {
        // close() waits for the transaction and releases the connection.
        db.close();
      }
    };
  }));
}

function withStorageWrite<T>(operation: () => T): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks) return limitAcquisition(operation, (run, signal) =>
    locks.request(storageLock, { mode: 'exclusive', signal }, (lock) => {
      if (!lock) throw new Error('Could not lock sign-in storage.');
      return run();
    }));
  return writeWithIndexedDB(globalThis.indexedDB, operation);
}

// Browsers can deny storage even when they expose the corresponding APIs.
// Never retry a failed conditional write outside the cross-tab lock.
async function accessStorage<T>(operation: () => T | Promise<T>): Promise<T> {
  try {
    return await operation();
  } catch {
    throw new Error('Couldn’t access sign-in storage. Allow site data for Mintea and try again.');
  }
}

// File handoffs and credential changes use the same exclusive lock in every
// tab. A synchronous callback also fits the IndexedDB transaction fallback.
export function withBrowserAuthLock(handoff: () => boolean) {
  return accessStorage(() => withStorageWrite(handoff));
}

export function createWebAuthStorage(
  readStore: () => BrowserStore = () => window.localStorage,
  exclusive: Write = withStorageWrite,
) {
  const write: Write = (operation) => accessStorage(() => exclusive(operation));
  return {
    // The SDK calls its listeners inside its auth lock. Inspect storage
    // synchronously so no other event can overtake the recovery check.
    readSessionSnapshot(sessionKey: string, recoveryKey: string) {
      try {
        const store = readStore();
        const session = store.getItem(sessionKey);
        try {
          return { session, recovery: store.getItem(recoveryKey) };
        } catch {
          return { session, recovery: null, recoveryUnavailable: true };
        }
      } catch {
        return null;
      }
    },
    getItem: (key: string) => accessStorage(() => readStore().getItem(key)),
    setItem: (key: string, value: string) => write(() => readStore().setItem(key, value)),
    setIfCurrent: (key: string, value: AuthStorageValue, matches: (raw: string | null) => boolean) => write(() => {
      const storage = readStore();
      const raw = storage.getItem(key);
      if (!matches(raw)) return false;
      storage.setItem(key, typeof value === 'string' ? value : value(raw));
      return true;
    }),
    removeItem: (key: string) => write(() => readStore().removeItem(key)),
    updateIfCurrent: (key: string, matches: (raw: string | null) => boolean,
      updates: AuthStorageUpdates, expected: readonly AuthStorageEntry[] = [], onCommit?: () => void) => write(() => {
      const storage = readStore();
      const raw = storage.getItem(key);
      if (!matches(raw) || expected.some(([name, value]) => storage.getItem(name) !== value)) return false;
      for (const [name, value] of typeof updates === 'function' ? updates(raw) : updates) {
        if (value === null) storage.removeItem(name);
        else storage.setItem(name, value);
      }
      onCommit?.();
      return true;
    }),
    removeIfCurrent: (key: string, matches: (raw: string | null) => boolean, related: readonly string[], onCommit?: () => void) => write(() => {
      const storage = readStore();
      if (!matches(storage.getItem(key))) return false;
      for (const name of related) storage.removeItem(name);
      storage.removeItem(key);
      onCommit?.();
      return true;
    }),
  };
}
