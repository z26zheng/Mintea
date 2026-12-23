import { createContext, useCallback, useContext, useLayoutEffect, useMemo, type ReactNode } from 'react';
import { useNavigationContainerRef, useRoute, useRouter, type Href } from 'expo-router';
import { Platform } from 'react-native';
import { createModalRouteFocus, focusReturnedControl, modalRouteName, routePressOpener, type FocusTargets } from './modalRouteFocus';

const Context = createContext<ReturnType<typeof createModalRouteFocus<FocusTargets>> | null>(null);

function currentLocation() {
  return window.location.pathname + window.location.search;
}

function WebRouteFocusProvider({ children, scope, revision, ready }: {
  children: ReactNode;
  scope: { getSnapshot: () => { revision: number; status: string } };
  revision: number;
  ready: boolean;
}) {
  const tracker = useMemo(() => createModalRouteFocus<FocusTargets>(), [scope, revision]);
  const nav = useNavigationContainerRef();

  useLayoutEffect(() => {
    let frame = 0;
    function changed() {
      cancelAnimationFrame(frame);
      if (!nav.isReady()) return;
      const state = nav.getRootState();
      if (!state) return;
      tracker.observe(state);
      if (document.visibilityState !== 'visible') tracker.finish();
      if (!ready || !tracker.pending()) return;

      // The URL and screen visibility can settle a frame after navigation.
      const deadline = performance.now() + 500;
      function restore() {
        const target = tracker.pending();
        if (!nav.isReady()) return;
        const current = nav.getRootState();
        if (!current || !target) return;
        tracker.observe(current);
        if (tracker.pending() !== target) return;
        // A focus-triggered access check can publish before the provider re-renders.
        const access = scope.getSnapshot();
        if (access.revision !== revision || document.visibilityState !== 'visible' || performance.now() > deadline ||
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
  }, [nav, ready, revision, scope, tracker]);

  return <Context.Provider value={tracker}>{children}</Context.Provider>;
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
  const tracker = useContext(Context);
  const nav = useNavigationContainerRef();
  const route = useRoute();

  return useCallback((href: Href, opener: unknown, fallback: () => unknown) => {
    if (tracker && nav.isReady()) {
      const state = nav.getRootState();
      if (state) tracker.arm(state, route.key, currentLocation(), modalDestination(href), { opener: routePressOpener(opener), fallback });
    }
  }, [nav, route.key, tracker]);
}

function modalDestination(href: Href) {
  const pathname = typeof href === 'string' ? href : href.pathname;
  const params = typeof href === 'string' ? undefined : href.params;
  const name = modalRouteName(pathname);
  return { name, ...(typeof params?.id === 'string' ? { id: params.id } : {}) };
}

export function useReplaceRouteModal() {
  const tracker = useContext(Context);
  const nav = useNavigationContainerRef();
  const route = useRoute();
  const router = useRouter();
  return (href: Href) => {
    if (tracker && nav.isReady()) {
      const state = nav.getRootState();
      if (state) tracker.replace(state, route.key, modalDestination(href));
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
