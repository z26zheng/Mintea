import { createContext, useCallback, useContext, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { useNavigationContainerRef, useRoute, useRouter, type Href } from 'expo-router';
import { Platform } from 'react-native';
import type { AccountAccessReceipt } from './accountAccess';
import { createModalRouteFocus, focusReturnedControl, modalRouteName, routePressOpener, type FocusTargets } from './modalRouteFocus';

const Context = createContext<{ focus: ReturnType<typeof createScopedRouteFocus>; revision: number } | null>(null);

type AccessScope = {
  getSnapshot: () => { revision: number; status: string };
  verifiedAccountAdded: (receipt: AccountAccessReceipt) => boolean;
  verifiedLastAccountRemoved: (receipt: AccountAccessReceipt) => boolean;
};

type DeferredFallback = { delayMs: number; fallback: () => unknown };
type RouteFocusTargets = FocusTargets & { deferredFallback?: DeferredFallback };

function createScopedRouteFocus(scope: AccessScope, sessionScope: object) {
  const tracker = createModalRouteFocus<RouteFocusTargets>();
  let revision = scope.getSnapshot().revision;
  type Origin = NonNullable<ReturnType<typeof tracker.targetFor>>['origin'];
  let expected: { receipt: AccountAccessReceipt; origin: Origin; change: 'added' | 'removed' } | undefined;

  function sync() {
    const current = scope.getSnapshot().revision;
    if (current !== revision) {
      const keep = expected && (expected.change === 'added'
        ? scope.verifiedAccountAdded(expected.receipt)
        : scope.verifiedLastAccountRemoved(expected.receipt)) ? expected.origin : undefined;
      tracker.reset(keep);
      expected = undefined;
      revision = current;
    }
    return current;
  }

  return {
    tracker,
    sync,
    waitingForRemoval(origin: Origin) {
      return expected?.change === 'removed' && expected.origin === origin;
    },
    expectAccount(navigation: Parameters<typeof tracker.targetFor>[0], leaf: string, receipt: AccountAccessReceipt,
      change: 'added' | 'removed') {
      if (receipt.sessionScope !== sessionScope || receipt.revision !== revision) return;
      const target = tracker.targetFor(navigation, leaf);
      if (target) {
        // The old row and its fallback both belong to the removed account's view.
        if (change === 'removed') target.focus = { opener: null, fallback: () => document.getElementById('mintea-content') };
        expected = { origin: target.origin, receipt, change };
      }
      sync();
    },
  };
}

function currentLocation() {
  return window.location.pathname + window.location.search;
}

function WebRouteFocusProvider({ children, scope, sessionScope, revision, ready }: {
  children: ReactNode;
  scope: AccessScope;
  sessionScope: object;
  revision: number;
  ready: boolean;
}) {
  const focus = useMemo(() => createScopedRouteFocus(scope, sessionScope), [scope, sessionScope]);
  const context = useMemo(() => ({ focus, revision }), [focus, revision]);
  const { tracker, sync } = focus;
  const nav = useNavigationContainerRef();

  useLayoutEffect(() => {
    let frame = 0;
    function changed() {
      cancelAnimationFrame(frame);
      if (!nav.isReady()) return;
      const state = nav.getRootState();
      if (!state) return;
      sync();
      tracker.observe(state);
      if (document.visibilityState !== 'visible') tracker.finish();
      const pending = tracker.pending();
      // The empty workspace mounts on the verified revision after removal.
      if (!ready || !pending || focus.waitingForRemoval(pending.origin)) return;

      // The URL and screen visibility can settle a frame after navigation.
      // A returning screen can briefly disable its opener while refreshing
      // bank data. Reserve half the normal restoration window for its fallback.
      const start = performance.now();
      const deadline = start + (pending.focus.deferredFallback?.delayMs ?? 500);
      function restore() {
        sync();
        const target = tracker.pending();
        if (!nav.isReady()) return;
        const current = nav.getRootState();
        if (!current || !target) return;
        tracker.observe(current);
        if (tracker.pending() !== target) return;
        // A focus-triggered access check can publish before the provider re-renders.
        // Let the layout effect for the verified revision restore the retained target.
        const access = scope.getSnapshot();
        if (access.revision !== revision) return;
        const now = performance.now();
        const expired = now > deadline;
        const canRestore = access.status === 'ready' && tracker.matches(current, currentLocation());
        const { deferredFallback } = target.focus;
        if (document.visibilityState !== 'visible' || (expired && (!deferredFallback || !canRestore))) {
          tracker.finish();
          return;
        }
        if (canRestore) {
          const result = focusReturnedControl({ ...target.focus, waitIfDisabled: now - start < 250 });
          if (deferredFallback && expired && result === 'wait') {
            focusReturnedControl({ opener: null, fallback: deferredFallback.fallback });
          }
          if (result !== 'wait' || expired) {
            tracker.finish();
            return;
          }
        }
        frame = requestAnimationFrame(restore);
      }
      frame = requestAnimationFrame(restore);
    }
    function visibilityChanged() {
      if (document.visibilityState !== 'visible') tracker.finish();
    }
    function userInteracted() {
      if (!tracker.pending()?.focus.deferredFallback) return;
      tracker.finish();
      cancelAnimationFrame(frame);
    }
    const unsubscribe = nav.addListener('state', changed);
    const unsubscribeReady = nav.addListener('ready', changed);
    document.addEventListener('visibilitychange', visibilityChanged);
    document.addEventListener('keydown', userInteracted, true);
    document.addEventListener('pointerdown', userInteracted, true);
    changed();
    return () => {
      unsubscribe();
      unsubscribeReady();
      document.removeEventListener('visibilitychange', visibilityChanged);
      document.removeEventListener('keydown', userInteracted, true);
      document.removeEventListener('pointerdown', userInteracted, true);
      cancelAnimationFrame(frame);
    };
  }, [focus, nav, ready, revision, scope, sync, tracker]);

  return <Context.Provider value={context}>{children}</Context.Provider>;
}

export function RouteFocusProvider(props: Parameters<typeof WebRouteFocusProvider>[0]) {
  return Platform.OS === 'web' ? <WebRouteFocusProvider {...props} /> : props.children;
}

/**
 * For Link asChild, call this from the child's onPress. An onPress prop
 * on Link itself replaces Expo's press handler in a web Pressable and lets
 * the browser reload the document, losing both the opener and app history.
 */
export function useRememberRouteModal() {
  const context = useContext(Context);
  const nav = useNavigationContainerRef();
  const route = useRoute();

  return useCallback((href: Href, opener: unknown, fallback: () => unknown, deferredFallback?: DeferredFallback) => {
    if (context && nav.isReady() && context.focus.sync() === context.revision) {
      const state = nav.getRootState();
      if (!state) return;
      const firstAccount = typeof href !== 'string' && href.pathname === '/account/new' && href.params?.recordActivity === '1';
      context.focus.tracker.arm(state, route.key, currentLocation(), modalDestination(href), {
        opener: routePressOpener(opener),
        fallback: firstAccount ? () => fallback() ?? document.getElementById('mintea-content') : fallback,
        deferredFallback,
      });
    }
  }, [context, nav, route.key]);
}

function useRememberAccountChangeFocus(change: 'added' | 'removed') {
  const context = useContext(Context);
  const nav = useNavigationContainerRef();
  const route = useRoute();
  return (receipt: AccountAccessReceipt) => {
    if (context && nav.isReady()) {
      const state = nav.getRootState();
      if (state) context.focus.expectAccount(state, route.key, receipt, change);
    }
  };
}

export function useRememberCreatedAccountFocus() {
  return useRememberAccountChangeFocus('added');
}

export function useRememberRemovedAccountFocus() {
  return useRememberAccountChangeFocus('removed');
}

function modalDestination(href: Href) {
  const pathname = typeof href === 'string' ? href : href.pathname;
  const params = typeof href === 'string' ? undefined : href.params;
  const name = modalRouteName(pathname);
  return {
    name,
    ...(typeof params?.id === 'string' ? { id: params.id } : {}),
    ...(typeof params?.accountId === 'string' ? { accountId: params.accountId } : {}),
  };
}

export function useReplaceRouteModal() {
  const context = useContext(Context);
  const nav = useNavigationContainerRef();
  const route = useRoute();
  const router = useRouter();
  return (href: Href) => {
    if (context && nav.isReady() && context.focus.sync() === context.revision) {
      const state = nav.getRootState();
      if (state) context.focus.tracker.replace(state, route.key, modalDestination(href));
    }
    router.replace(href);
  };
}

export function useRouteModal() {
  const remember = useRememberRouteModal();
  const router = useRouter();
  return (href: Href, opener: unknown, fallback: () => unknown, deferredFallback?: DeferredFallback) => {
    remember(href, opener, fallback, deferredFallback);
    router.push(href);
  };
}
