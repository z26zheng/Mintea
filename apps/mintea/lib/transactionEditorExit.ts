export function transactionEditorExit({ unsaved, blocked }: { unsaved: boolean; blocked: boolean }) {
  if (blocked) return 'stay';
  return unsaved ? 'confirm' : 'leave';
}

export type EditorHistoryEntry = { href: string; index?: number };

export function editorBrowserEntry(): EditorHistoryEntry | null {
  if (typeof window === 'undefined') return null;
  const navigation = (window as Window & { navigation?: { currentEntry?: { index: number } | null } }).navigation;
  const index = navigation?.currentEntry?.index;
  return { href: window.location.href, index: index !== undefined && index >= 0 ? index : undefined };
}

/** Browser Back moves the address before the navigator can reject the reset. */
export function editorHistoryReturn(editor: EditorHistoryEntry, current: EditorHistoryEntry): number {
  if (editor.index !== undefined && current.index !== undefined && editor.index !== current.index) {
    return editor.index - current.index;
  }
  if (editor.href === current.href) return 0;
  // Browsers without the Navigation API can still return from a Back traversal.
  return 1;
}

/**
 * Expo's web history listener can reset the root directly on Back or Forward.
 * Intercept that same-document traversal before the reset unmounts the editor.
 * Return to the original entry without replacing a URL or pushing extra entries.
 * A confirmed discard can replay just the original distance after the guard exits.
 */
export function guardEditorHistory(
  target: Pick<Window, 'addEventListener' | 'removeEventListener' | 'history'> & { navigation?: Navigation },
  entry: () => EditorHistoryEntry | null,
  onAttempt: (distance: number) => void,
) {
  const editor = entry();
  if (!editor) return;
  let restoring = false;
  // Modern browsers can cancel a same-document Back or Forward *before*
  // the address changes. Cross-document exits use beforeunload instead.
  const navigate = (event: NavigateEvent) => {
    if (!event.cancelable || event.defaultPrevented || event.navigationType !== 'traverse' ||
        !event.destination.sameDocument || editor.index === undefined || event.destination.index < 0) return;
    const distance = event.destination.index - editor.index;
    if (!distance) return;
    event.preventDefault();
    if (event.defaultPrevented) onAttempt(distance);
  };
  const capture = (event: PopStateEvent) => {
    const current = entry();
    if (!current) return;
    // Both the attempted departure and our return must stay out of the
    // router's history. It still has the correct in-memory editor state.
    event.stopImmediatePropagation();
    const distance = editorHistoryReturn(editor, current);
    if (!distance) {
      restoring = false;
      return;
    }
    if (restoring && editor.index === undefined) return;
    restoring = true;
    target.history.go(distance);
    onAttempt(-distance);
  };
  target.navigation?.addEventListener('navigate', navigate);
  target.addEventListener('popstate', capture, true);
  return () => {
    target.navigation?.removeEventListener('navigate', navigate);
    target.removeEventListener('popstate', capture, true);
  };
}
