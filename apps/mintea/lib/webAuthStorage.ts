import type { AuthStorageEntry } from './authSession';

type BrowserStore = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
type Write = <T>(operation: () => T) => Promise<T>;
const storageLock = 'mintea:auth-storage:v1';

// Browsers without Web Locks still serialize read/write transactions on the
// same object store across tabs. The store stays empty. The operation runs
// synchronously in the transaction callback and never includes a network call.
export function writeWithIndexedDB<T>(database: IDBFactory, operation: () => T): Promise<T> {
  return new Promise((resolve, reject) => {
    const open = database.open(storageLock, 1);
    let blocked = false;
    open.onupgradeneeded = () => { open.result.createObjectStore('writes'); };
    open.onerror = () => reject(open.error);
    open.onblocked = () => {
      blocked = true;
      reject(new Error('Close older Mintea tabs and try again.'));
    };
    open.onsuccess = () => {
      const db = open.result;
      if (blocked) { db.close(); return; }
      try {
        const lock = db.transaction('writes', 'readwrite');
        const acquired = lock.objectStore('writes').get('turn');
        let result: T;
        acquired.onsuccess = () => {
          try { result = operation(); }
          catch (error) { reject(error); lock.abort(); }
        };
        lock.oncomplete = () => resolve(result);
        lock.onabort = () => reject(lock.error ?? new Error('Could not update sign-in storage.'));
      } catch (error) {
        reject(error);
      } finally {
        // close() waits for the transaction and releases the connection.
        db.close();
      }
    };
  });
}

function withStorageWrite<T>(operation: () => T): Promise<T> {
  const locks = globalThis.navigator?.locks;
  if (locks) return locks.request(storageLock, operation);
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
        return { session: store.getItem(sessionKey), recovery: store.getItem(recoveryKey) };
      } catch {
        return null;
      }
    },
    getItem: (key: string) => accessStorage(() => readStore().getItem(key)),
    setItem: (key: string, value: string) => write(() => readStore().setItem(key, value)),
    setIfCurrent: (key: string, value: string, matches: (raw: string | null) => boolean) => write(() => {
      const storage = readStore();
      if (!matches(storage.getItem(key))) return false;
      storage.setItem(key, value);
      return true;
    }),
    removeItem: (key: string) => write(() => readStore().removeItem(key)),
    updateIfCurrent: (key: string, matches: (raw: string | null) => boolean,
      updates: readonly AuthStorageEntry[], expected: readonly AuthStorageEntry[] = [], onCommit?: () => void) => write(() => {
      const storage = readStore();
      if (!matches(storage.getItem(key)) || expected.some(([name, value]) => storage.getItem(name) !== value)) return false;
      for (const [name, value] of updates) {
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
