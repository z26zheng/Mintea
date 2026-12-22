import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Platform } from 'react-native';
import { usePathname, useRootNavigationState, useRouter, useSegments } from 'expo-router';
import { getLinkingURL } from 'expo-linking';

import { useAuth } from './auth';
import { useAccountAccess } from './accountAccessBoundary';
import { useDeviceLock } from './deviceLock';
import { deviceLockCoversSession } from './deviceLockState';
import { homeShortcutDestination, homeShortcutInbox, homeShortcutStep, isCachedLauncherAction } from './homeShortcuts';
import { openNativeTab } from './nativeTabIntent';

const store = homeShortcutInbox;

export function useHomeShortcuts() {
  const { session, isLoading, isRecoveringPassword, mfaStatus, retainingSession, queryViewer } = useAuth();
  const router = useRouter();
  const navigation = useRootNavigationState();
  const pathname = usePathname();
  const segments = useSegments();
  const lock = useDeviceLock();
  const access = useAccountAccess();
  const intent = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const [appState, setAppState] = useState(AppState.currentState);
  const prompted = useRef<typeof intent>(null);
  const userId = session?.user.id ?? null;
  const monitor = access?.monitor;
  const revision = access?.revision;
  // An opaque token is stable for one verified account-access scope. A
  // refresh can wait without losing the tap, but a different scope drops it.
  const workspace = useMemo(() => monitor ? { monitor, revision } : null, [monitor, revision]);
  const verifiedWorkspace = userId && queryViewer === userId && access?.managed && access.status === 'ready' ? workspace : null;
  const accountFlow = segments[0] === '(auth)' || isRecoveringPassword ||
    pathname === '/family/accept' || pathname.startsWith('/security/');

  useEffect(() => {
    function activate(state: typeof AppState.currentState) {
      setAppState(state);
      if (state !== 'active' || Platform.OS !== 'ios') return;
      // Scene connection can deliver a cold action before Router subscribes.
      // Only inspect unique events. Reusing a static widget URL here would
      // replay an old tap on every foreground or even after switching users.
      const url = getLinkingURL();
      if (url && isCachedLauncherAction(url)) store.receive(url);
    }
    const subscription = AppState.addEventListener('change', activate);
    activate(AppState.currentState);
    return () => subscription.remove();
  }, []);

  useLayoutEffect(() => {
    // While the initial session is unknown, a pending action remains unbound.
    if (!isLoading || userId) store.setAccess(userId, verifiedWorkspace);
  }, [isLoading, userId, verifiedWorkspace]);

  useEffect(() => {
    if (!intent) return;
    const timer = setTimeout(() => store.expire(intent), Math.max(0, intent.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [intent]);

  useEffect(() => {
    if (!intent || intent !== store.getSnapshot()) return;
    const currentAccess = monitor?.getSnapshot();
    const currentWorkspace = currentAccess?.status === 'ready' && currentAccess.revision === revision ? verifiedWorkspace : null;
    // A new background transition can cover the workspace before this effect runs.
    const currentLock = lock?.getSnapshot();
    const step = homeShortcutStep(intent, {
      userId,
      loading: isLoading || retainingSession,
      foreground: appState === 'active' && AppState.currentState === 'active',
      routerReady: Boolean(navigation?.key),
      accountFlow,
      workspace: currentWorkspace,
      mayOpen: Boolean(userId && queryViewer === userId && mfaStatus === 'ready' &&
        currentLock && !deviceLockCoversSession(currentLock, userId) && pathname !== '/'),
    });
    if (step === 'sign-in' && prompted.current !== intent && Date.now() < intent.expiresAt) {
      prompted.current = intent;
      router.navigate('/(auth)/sign-in');
    } else if (step === 'open' && userId && currentWorkspace) {
      const action = store.take(intent, userId, currentWorkspace);
      if (!action) return;
      const destination = homeShortcutDestination(action);
      // The destination still uses RequireAuth, AccountAccessScene, and DeviceLockScene.
      if (action === 'add-transaction') {
        if (pathname !== '/transaction/new') router.navigate(destination);
      } else {
        openNativeTab(router, segments, destination);
      }
    }
  }, [accountFlow, appState, intent, isLoading, lock, mfaStatus, monitor, navigation?.key,
    pathname, queryViewer, retainingSession, revision, router, segments, userId, verifiedWorkspace]);
}
