import type { ReactElement } from 'react';

// These pages still open in native sheets with their own dismissal controls.
export function useWorkspaceSidebar() {
  return false;
}

export function WorkspacePage({ children }: { route: 'holdings' | 'family'; children: ReactElement }) {
  return children;
}
