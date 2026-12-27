import { useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, BackHandler, Keyboard, Platform } from 'react-native';
import { useNavigationContainerRef, usePathname, useRootNavigationState, useRouter, useSegments } from 'expo-router';
import { getLinkingURL } from 'expo-linking';

import { useAuth } from './auth';
import { useAccountAccess } from './accountAccessBoundary';
import { useDeviceLock } from './deviceLock';
import { deviceLockCoversSession } from './deviceLockState';
import { homeShortcutDestination, homeShortcutInbox, homeShortcutStep, isCachedLauncherAction } from './homeShortcuts';
import { nativeTabHandoff } from './nativeTabIntent';

const store = homeShortcutInbox;

function appStack(root: ReturnType<typeof useRootNavigationState> | undefined) {
  const route = root?.routes[root.index];
  return route?.name === '__root' ? route.state : root;
}

function focusedScreen(stack: ReturnType<typeof appStack>) {
  return stack?.routes[stack.index ?? stack.routes.length - 1];
}

export function useHomeShortcuts() {
  const { session, sessionScope, isLoading, isRecoveringPassword, mfaStatus, retainingSession, queryViewer } = useAuth();
  const router = useRouter();
  const navigation = useRootNavigationState();
  const navigationRef = useNavigationContainerRef();
  const pathname = usePathname();
  const segments = useSegments();
  const lock = useDeviceLock();
  const access = useAccountAccess();
  const intent = useSyncExternalStore(store.subscribe, store.getSnapshot);
  const handoff = useSyncExternalStore(nativeTabHandoff.subscribe, nativeTabHandoff.getSnapshot);
  const [appState, setAppState] = useState(AppState.currentState);
  const prompted = useRef<number>(null);
  const shortcutAuth = useRef<{ routeKey: string; intentId: number }>(null);
  const userId = session?.user.id ?? null;
  const monitor = access?.monitor;
  const revision = access?.revision;
  // An opaque token is stable for one verified account-access scope. A
  // refresh can wait without losing the tap, but a different scope drops it.
  const workspace = useMemo(() => monitor ? { monitor, revision } : null, [monitor, revision]);
  const verifiedWorkspace = userId && queryViewer === userId && access?.managed && access.status === 'ready' ? workspace : null;
  const accountFlow = segments[0] === '(auth)' || isRecoveringPassword ||
    pathname === '/family/accept' || pathname.startsWith('/security/');
  const stack = appStack(navigation);
  const focusedRoute = focusedScreen(stack);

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
    if (!isLoading || userId) store.setAccess(userId, verifiedWorkspace, userId ? sessionScope : null);
  }, [isLoading, userId, sessionScope, verifiedWorkspace]);

  useLayoutEffect(() => {
    if (Platform.OS === 'web' || !stack?.key) return;
    if (!intent || intent.userId || userId) {
      shortcutAuth.current = null;
      return;
    }
    if (focusedRoute?.name === '(auth)' && focusedRoute.key) {
      shortcutAuth.current = { routeKey: focusedRoute.key, intentId: intent.id };
      prompted.current = intent.id;
      return;
    }
    const previous = shortcutAuth.current;
    // Auth subroutes and resource screens pushed above auth leave its stack
    // in place. An unsigned exit removes that stack from the root navigator.
    if (!previous || accountFlow || stack.routes.some(({ key }) => key === previous.routeKey)) return;
    shortcutAuth.current = null;
    store.abandon(previous.intentId);
  }, [accountFlow, focusedRoute, intent, stack, userId]);

  useEffect(() => {
    if (Platform.OS !== 'android' || focusedRoute?.name !== '(auth)' || !focusedRoute.key || !intent || intent.userId || userId) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => {
      // With no screen to go back to, Android can leave the app without
      // updating the navigator. Let Android handle that Back as usual.
      if (navigationRef.isReady() && !navigationRef.canGoBack() && !Keyboard.isVisible()) {
        const active = focusedScreen(appStack(navigationRef.getRootState()));
        if (active?.key === focusedRoute.key) store.abandon(intent.id);
      }
      return false;
    });
    return () => back.remove();
  }, [focusedRoute, intent, navigationRef, userId]);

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
    if (step === 'sign-in' && prompted.current !== intent.id && Date.now() < intent.expiresAt) {
      prompted.current = intent.id;
      router.navigate('/(auth)/sign-in');
    } else if (step === 'open' && userId && currentWorkspace) {
      const action = store.take(intent, userId, currentWorkspace);
      if (!action) return;
      const destination = homeShortcutDestination(action);
      // The destination still uses RequireAuth, AccountAccessScene, and DeviceLockScene.
      if (typeof destination === 'string') {
        if (pathname !== '/transaction/new') router.navigate(destination);
      } else if (monitor && revision !== undefined) {
        nativeTabHandoff.open(router, navigation, destination, { userId, monitor, revision }, intent.expiresAt);
      }
    }
  }, [accountFlow, appState, intent, isLoading, lock, mfaStatus, monitor, navigation,
    pathname, queryViewer, retainingSession, revision, router, userId, verifiedWorkspace]);

  useEffect(() => {
    if (!handoff) return;
    const timer = setTimeout(() => nativeTabHandoff.expire(handoff), Math.max(0, handoff.expiresAt - Date.now()));
    return () => clearTimeout(timer);
  }, [handoff]);

  useEffect(() => {
    if (!handoff || !navigation?.key || !navigationRef.isReady()) return;
    const scope = userId && monitor && revision !== undefined ? { userId, monitor, revision } : null;
    const currentLock = lock?.getSnapshot();
    const currentAccess = monitor?.getSnapshot();
    const ready = !!scope && !!currentLock && !deviceLockCoversSession(currentLock, userId) &&
      !isLoading && !retainingSession && !accountFlow && pathname !== '/' &&
      queryViewer === userId && mfaStatus === 'ready' && currentAccess?.status === 'ready' &&
      currentAccess.revision === revision && appState === 'active' && AppState.currentState === 'active';
    nativeTabHandoff.advance(navigationRef.getRootState(), scope, ready, router, navigationRef.dispatch);
  }, [accountFlow, appState, handoff, isLoading, lock, mfaStatus, monitor, navigation, navigationRef,
    pathname, queryViewer, retainingSession, revision, router, userId, verifiedWorkspace]);
}
