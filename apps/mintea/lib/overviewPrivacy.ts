type PreferenceStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
};

type Preference = { ready: boolean; hidden: boolean; error: 'read' | 'write' | null };

/** Only the reader's display preference goes into device storage. A second
 * window can conceal an open Overview, but revealing it takes a local action. */
export function createOverviewPrivacy(reader: string, storage: PreferenceStorage) {
  const key = `mintea.overview.privacy.v1.${reader}`;
  let state: Preference = { ready: false, hidden: true, error: null };
  const listeners = new Set<() => void>();
  let writes = Promise.resolve();
  function update(next: Preference) {
    state = next;
    listeners.forEach((notify) => notify());
  }
  return {
    reader,
    getSnapshot: () => state,
    subscribe(notify: () => void) {
      listeners.add(notify);
      return () => { listeners.delete(notify); };
    },
    async load() {
      if (state.ready) return;
      try {
        const value = await storage.getItem(key);
        // A hide from another window may have arrived during the read.
        if (state.ready) return;
        const invalid = value !== null && value !== 'hidden' && value !== 'visible';
        update({ ready: true, hidden: invalid || value === 'hidden', error: invalid ? 'read' : null });
      } catch {
        if (!state.ready) update({ ready: true, hidden: true, error: 'read' });
      }
    },
    receive({ key: changed, newValue }: Pick<StorageEvent, 'key' | 'newValue'>) {
      if (changed !== null && changed !== key) return;
      if (newValue !== 'visible') update({ ready: true, hidden: true, error: newValue === 'hidden' ? null : 'read' });
    },
    setHidden(hidden: boolean) {
      if (!state.ready) return;
      const next = { ready: true, hidden, error: null };
      update(next);
      // Keep rapid taps in order on asynchronous native storage. Never undo
      // the reader's choice on screen just because a write failed.
      writes = writes.then(async () => {
        if (state !== next) return;
        await storage.setItem(key, hidden ? 'hidden' : 'visible');
      }).catch(() => {
        if (state === next) update({ ...next, error: 'write' });
      });
      return writes;
    },
  };
}
