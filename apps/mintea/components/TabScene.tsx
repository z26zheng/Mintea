import type { ReactElement } from 'react';

// Native screens already manage focus, visibility and transitions.
export function TabScene({ children }: { children: ReactElement; label: string; route?: string }) {
  return children;
}
