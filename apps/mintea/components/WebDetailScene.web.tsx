import { useLayoutEffect, useRef, type PropsWithChildren } from 'react';
import { useIsFocused } from 'expo-router';

import { workspacePages } from '../lib/appDestinations';
import { webDestinationTitle } from './WebDestinationTitle';
import './webDetailScene.css';

export function WebDetailScene({ children, route }: PropsWithChildren<{ route: string }>) {
  const focused = useIsFocused();
  const scene = useRef<HTMLElement>(null);
  const entered = useRef(false);
  const title = webDestinationTitle(route) ?? 'Mintea';
  // WorkspacePage renders navigation alongside its own main and skip target.
  // The stack still owns loading, focus and visibility while the page mounts.
  const workspace = Object.hasOwn(workspacePages, route.replace(/\/index$/, ''));
  const Scene = workspace ? 'div' : 'main';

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
        const content = workspace ? node.querySelector<HTMLElement>('main#mintea-content') : null;
        (content ?? node).focus({ preventScroll: true });
      }
    });
    return () => cancelAnimationFrame(frame);
  }, [focused, workspace]);

  // Expo Router renders null from its Suspense boundary while a production
  // route chunk loads. The scene keeps its canvas and focus when content replaces it.
  return (
    <Scene ref={(node: HTMLElement | null) => { scene.current = node; }}
      className="mintea-detail-scene" aria-label={workspace ? undefined : title}
      inert={!focused} aria-hidden={!focused} tabIndex={-1}>
      {children}
      {focused ? (
        <div className="mintea-detail-loading" role="status">
          <div>
            <span>{title}</span>
            <span>Opening page…</span>
          </div>
        </div>
      ) : null}
    </Scene>
  );
}
