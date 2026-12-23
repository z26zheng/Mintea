import { createContext, useCallback, useContext, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { useNavigationContainerRef, useRoute, useRouter, type Href } from 'expo-router';
import { Platform } from 'react-native';
import type { AccountRecordingReceipt } from './accountAccess';
import { createModalRouteFocus, focusReturnedControl, modalRouteName, routePressOpener, type FocusTargets } from './modalRouteFocus';

const Context = createContext<{ focus: ReturnType<typeof createScopedRouteFocus>; revision: number } | null>(null);

type AccessScope = {
  getSnapshot: () => { revision: number; status: string };
  verifiedAccountAdded: (receipt: AccountRecordingReceipt) => boolean;
};

function createScopedRouteFocus(scope: AccessScope, sessionScope: object) {
  const tracker = createModalRouteFocus<FocusTargets>();
  let revision = scope.getSnapshot().revision;
  let expected: { receipt: AccountRecordingReceipt; origin: NonNullable<ReturnType<typeof tracker.originFor>> } | undefined;

  function sync() {
    const current = scope.getSnapshot().revision;
    if (current !== revision) {
      // An expected creation can retain this one navigation chain. Every
      // other opener belongs to the retired access revision.
      tracker.reset(expected && scope.verifiedAccountAdded(expected.receipt) ? expected.origin : undefined);
      expected = undefined;
      revision = current;
    }
    return current;
  }

  return {
    tracker,
    sync,
    expectAccount(navigation: Parameters<typeof tracker.originFor>[0], leaf: string, receipt: AccountRecordingReceipt) {
      if (receipt.sessionScope !== sessionScope || receipt.revision !== revision) return;
      const origin = tracker.originFor(navigation, leaf);
      if (origin) expected = { origin, receipt };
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
      if (!ready || !tracker.pending()) return;

      // The URL and screen visibility can settle a frame after navigation.
      const deadline = performance.now() + 500;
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
        if (document.visibilityState !== 'visible' || performance.now() > deadline ||
            (access.status === 'ready' && tracker.matches(current, currentLocation()) &&
              focusReturnedControl(target.focus) !== 'wait')) {
          tracker.finish();
        } else {
          frame = requestAnimationFrame(restore);
        }
      }
      frame = requestAnimationFrame(restore);
    }
    function visibilityChanged() {
      if (document.visibilityState !== 'visible') tracker.finish();
    }
    const unsubscribe = nav.addListener('state', changed);
    const unsubscribeReady = nav.addListener('ready', changed);
    document.addEventListener('visibilitychange', visibilityChanged);
    changed();
    return () => {
      unsubscribe();
      unsubscribeReady();
      document.removeEventListener('visibilitychange', visibilityChanged);
      cancelAnimationFrame(frame);
    };
  }, [nav, ready, revision, scope, sync, tracker]);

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

  return useCallback((href: Href, opener: unknown, fallback: () => unknown) => {
    if (context && nav.isReady() && context.focus.sync() === context.revision) {
      const state = nav.getRootState();
      if (!state) return;
      const firstAccount = typeof href !== 'string' && href.pathname === '/account/new' && href.params?.recordActivity === '1';
      context.focus.tracker.arm(state, route.key, currentLocation(), modalDestination(href), {
        opener: routePressOpener(opener),
        fallback: firstAccount ? () => fallback() ?? document.getElementById('mintea-content') : fallback,
      });
    }
  }, [context, nav, route.key]);
}

export function useRememberCreatedAccountFocus() {
  const context = useContext(Context);
  const nav = useNavigationContainerRef();
  const route = useRoute();
  return (receipt: AccountRecordingReceipt) => {
    if (context && nav.isReady()) {
      const state = nav.getRootState();
      if (state) context.focus.expectAccount(state, route.key, receipt);
    }
  };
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
  return (href: Href, opener: unknown, fallback: () => unknown) => {
    remember(href, opener, fallback);
    router.push(href);
  };
}
