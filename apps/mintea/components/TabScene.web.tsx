import type { ReactElement } from 'react';
import { useIsFocused } from 'expo-router';
import './tabScene.web.css';

// Bottom tabs retain visited screens behind the active one on web. A negative
// z-index still lets keyboard and screen reader users enter the old screen.
// Keep its view state and scroll position while hiding its entire focus tree.
export function TabScene({ children, label }: { children: ReactElement; label: string }) {
  const focused = useIsFocused();
  return (
    <main inert={!focused} aria-hidden={!focused} aria-label={label} id={focused ? 'mintea-content' : undefined}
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
