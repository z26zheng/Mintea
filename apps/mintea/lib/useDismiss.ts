import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { useNavigation, useRouter, type Href } from 'expo-router';
import { useOptionalAuth } from './auth';

/**
 * Closes a modal route safely.
 *
 * `router.back()` throws "The action 'GO_BACK' was not handled by any
 * navigator" when there is no history to pop — which is exactly what happens
 * when a modal is opened directly by URL, or reached by a deep link, or after
 * a full page reload on web. Every modal here is addressable that way, so
 * every dismissal needs a fallback destination rather than a bare `back()`.
 */
export function useDismiss(fallback: Href): () => void {
  const router = useRouter();
  const navigation = useNavigation();
  const auth = useOptionalAuth();
  const scope = auth?.sessionScope;
  const [visit, setVisit] = useState({});
  const active = useRef<{ visit: object; scope: object | undefined } | null>({ visit, scope });
  useLayoutEffect(() => {
    active.current = { visit, scope };
    const stop = navigation.addListener('blur', () => {
      // A previous save cannot regain ownership by waiting for refocus.
      active.current = null;
      setVisit({});
    });
    return () => {
      active.current = null;
      stop();
    };
  }, [navigation, scope, visit]);

  return useCallback(() => {
    if (active.current?.visit !== visit || active.current.scope !== scope || !navigation.isFocused()) return;
    // The auth boundary updates at credential commit, before React rerenders.
    // Public guides remain dismissible during recovery and without sign-in.
    if (auth?.queryViewer && !auth.isCurrentSession()) return;
    if (router.canGoBack()) router.back();
    else router.replace(fallback);
  }, [router, fallback, auth, navigation, scope, visit]);
}
