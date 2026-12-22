import { useLayoutEffect, useRef, type PropsWithChildren } from 'react';
import { useIsFocused } from 'expo-router';

import { webDestinationTitle } from './WebDestinationTitle';
import './webDetailScene.css';

export function WebDetailScene({ children, route }: PropsWithChildren<{ route: string }>) {
  const focused = useIsFocused();
  const scene = useRef<HTMLElement>(null);
  const entered = useRef(false);
  const title = webDestinationTitle(route) ?? 'Mintea';

  useLayoutEffect(() => {
    if (!focused || entered.current) return;
    const frame = requestAnimationFrame(() => {
      const node = scene.current;
      if (!node?.isConnected) return;
      entered.current = true;
      const doc = node.ownerDocument;
      const active = doc.activeElement;
      // Leave an autofocus target or an open dialog alone. Back navigation
      // restores the opener through RouteFocusProvider.
      if (doc.visibilityState === 'visible' &&
          (active === doc.body || active?.closest('[hidden],[inert],[aria-hidden="true"]'))) {
        node.focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focused]);

  // Expo Router renders null from its Suspense boundary while a production
  // route chunk loads. The scene keeps its canvas and focus when content replaces it.
  return (
    <main ref={scene} className="mintea-detail-scene" aria-label={title} inert={!focused} aria-hidden={!focused} tabIndex={-1}>
      {children}
      {focused ? (
        <div className="mintea-detail-loading" role="status">
          <div>
            <span>{title}</span>
            <span>Opening page…</span>
          </div>
        </div>
      ) : null}
    </main>
  );
}
