import { createContext, useContext, useEffect, useMemo, useSyncExternalStore, type ReactNode } from 'react';
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { useAuth } from '../../lib/auth';
import { createOverviewPrivacy } from '../../lib/overviewPrivacy';

const Privacy = createContext<ReturnType<typeof createOverviewPrivacy> | null>(null);

/** Stay subscribed while the tab contents are suspended for access checks. */
export function OverviewPrivacyProvider({ children }: { children: ReactNode }) {
  const { queryViewer } = useAuth();
  const store = useMemo(() => queryViewer ? createOverviewPrivacy(queryViewer, AsyncStorage) : null, [queryViewer]);
  useEffect(() => {
    if (!store) return;
    void store.load();
    if (Platform.OS !== 'web') return;
    window.addEventListener('storage', store.receive);
    return () => window.removeEventListener('storage', store.receive);
  }, [store]);
  return <Privacy.Provider value={store}>{children}</Privacy.Provider>;
}

export function useOverviewPrivacy(reader: string) {
  const store = useContext(Privacy);
  if (!store || store.reader !== reader) throw new Error('Overview needs a verified reader.');
  const state = useSyncExternalStore(store.subscribe, store.getSnapshot, store.getSnapshot);
  return { ...state, setHidden: store.setHidden };
}
