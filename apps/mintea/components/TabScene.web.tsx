import type { ReactElement } from 'react';
import { useIsFocused } from 'expo-router';
import './tabScene.web.css';

// A cold workspace may only have its loading frame when the stack first
// enters. Hand its focus to the page when it arrives, unless the user moved.
function inheritLoadingFocus(main: HTMLElement | null) {
  if (!main) return;
  const doc = main.ownerDocument;
  const frame = main.closest('.mintea-detail-scene');
  if (frame && doc.visibilityState === 'visible' && doc.activeElement === frame) {
    main.focus({ preventScroll: true });
  }
}

// Bottom tabs retain visited screens behind the active one on web. A negative
// z-index still lets keyboard and screen reader users enter the old screen.
// Keep its view state and scroll position while hiding its entire focus tree.
export function TabScene({ children, label, route }: { children: ReactElement; label: string; route?: string }) {
  const focused = useIsFocused();
  return (
    <main ref={focused ? inheritLoadingFocus : undefined}
      inert={!focused} aria-hidden={!focused} aria-label={label} id={focused ? 'mintea-content' : undefined} data-workspace-route={route}
      tabIndex={-1} style={{
      display: 'flex', flex: 1, minWidth: 0, minHeight: 0, flexDirection: 'column',
      visibility: focused ? 'visible' : 'hidden', outlineOffset: -3,
    }}>
      {children}
      {focused ? (
        <div className="mintea-tab-loading" role="status">
          <span>Opening {label}…</span>
        </div>
      ) : null}
    </main>
  );
}
