export function transactionEditorExit({ unsaved, blocked }: { unsaved: boolean; blocked: boolean }) {
  if (blocked) return 'stay';
  return unsaved ? 'confirm' : 'leave';
}

type HistoryPosition = { chain: object; index: number };
type WebHistory = Pick<History, 'state' | 'pushState' | 'replaceState'>;
type HistoryWindow = { history: WebHistory; navigation?: { currentEntry?: { index: number } | null } };

export type EditorHistoryEntry = { index?: number; position?: HistoryPosition };
const trackedHistories = new WeakMap<WebHistory, {
  positions: Map<string, HistoryPosition | null>;
  listeners: Set<() => void>;
}>();

function nativeIndex(target: HistoryWindow) {
  const index = target.navigation?.currentEntry?.index;
  return index !== undefined && index >= 0 ? index : undefined;
}

function historyId(history: WebHistory): string | undefined {
  const id: unknown = history.state?.id;
  return typeof id === 'string' && id ? id : undefined;
}

/** Observe Expo's opaque browser entry IDs on browsers without native indexes. */
export function trackEditorBrowserHistory(target: HistoryWindow) {
  const { history } = target;
  if (nativeIndex(target) !== undefined || trackedHistories.has(history)) return;
  const positions = new Map<string, HistoryPosition | null>();
  const listeners = new Set<() => void>();
  const tracker = { positions, listeners };
  const first = historyId(history);
  if (first) positions.set(first, { chain: {}, index: 0 });
  const { pushState, replaceState } = history;

  function remember(id: string, position: HistoryPosition) {
    if (!positions.has(id)) positions.set(id, position);
    else positions.set(id, null); // A reused ID no longer identifies one browser entry.
  }

  function push(this: WebHistory, ...args: Parameters<History['pushState']>) {
    if (this !== history) return pushState.apply(this, args);
    const previous = positions.get(historyId(history) ?? '');
    pushState.apply(this, args);
    // Successful pushes discard the old forward entries in this chain.
    if (previous) {
      for (const [id, position] of positions) {
        if (position?.chain === previous.chain && position.index > previous.index) positions.delete(id);
      }
    }
    const id = historyId(history);
    if (id) remember(id, previous ? { chain: previous.chain, index: previous.index + 1 } : { chain: {}, index: 0 });
    listeners.forEach((listener) => listener());
  }

  function replace(this: WebHistory, ...args: Parameters<History['replaceState']>) {
    if (this !== history) return replaceState.apply(this, args);
    const old = historyId(history);
    replaceState.apply(this, args);
    const id = historyId(history);
    if (old !== id) {
      const previous = old && positions.get(old);
      if (old && previous) positions.delete(old);
      if (id) remember(id, previous || { chain: {}, index: 0 });
    }
    listeners.forEach((listener) => listener());
  }

  function release() {
    if (history.pushState === push) history.pushState = pushState;
    if (history.replaceState === replace) history.replaceState = replaceState;
    if (trackedHistories.get(history) === tracker) trackedHistories.delete(history);
  }

  try {
    history.pushState = push;
    history.replaceState = replace;
    trackedHistories.set(history, tracker);
  } catch {
    release();
    return;
  }
  return release;
}

export function editorBrowserEntry(target = typeof window === 'undefined' ? undefined : window as HistoryWindow): EditorHistoryEntry | null {
  if (!target) return null;
  const index = nativeIndex(target);
  if (index !== undefined) return { index };
  const position = trackedHistories.get(target.history)?.positions.get(historyId(target.history) ?? '');
  return position ? { position } : null;
}

/** Browser Back moves the address before the navigator can reject the reset. */
export function editorHistoryReturn(editor: EditorHistoryEntry, current: EditorHistoryEntry): number | null {
  if (editor.index !== undefined && current.index !== undefined) {
    return editor.index - current.index;
  }
  if (editor.position && current.position && editor.position.chain === current.position.chain) {
    return editor.position.index - current.position.index;
  }
  return null;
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
  isEditorLocation = () => true,
) {
  let editor: EditorHistoryEntry | null = null;
  let restoring: number | null = null;
  function recordEditorEntry() {
    if (isEditorLocation()) editor = entry();
  }
  // Expo may commit the URL after the editor's focus effects run.
  const tracker = trackedHistories.get(target.history);
  recordEditorEntry();
  tracker?.listeners.add(recordEditorEntry);
  function entryChanged(event: NavigationCurrentEntryChangeEvent) {
    if (event.navigationType === 'push' || event.navigationType === 'replace') recordEditorEntry();
  }
  // Modern browsers can cancel a same-document Back or Forward *before*
  // the address changes. Cross-document exits use beforeunload instead.
  const navigate = (event: NavigateEvent) => {
    if (!event.cancelable || event.defaultPrevented || event.navigationType !== 'traverse' ||
        !event.destination.sameDocument || editor?.index === undefined || event.destination.index < 0) return;
    const distance = event.destination.index - editor.index;
    if (!distance) return;
    event.preventDefault();
    if (event.defaultPrevented) onAttempt(distance);
  };
  const capture = (event: PopStateEvent) => {
    const current = entry();
    const distance = editor && current ? editorHistoryReturn(editor, current) : null;
    if (restoring !== null) {
      const requested = restoring;
      restoring = null;
      // An intervening traversal must be allowed through. Only our confirmed
      // return to the editor can suppress Expo's navigation and open the prompt.
      if (distance === 0) {
        event.stopImmediatePropagation();
        onAttempt(requested);
      }
      return;
    }
    if (!distance) return;
    restoring = -distance;
    try {
      target.history.go(distance);
      event.stopImmediatePropagation();
    } catch {
      restoring = null;
    }
  };
  target.navigation?.addEventListener('navigate', navigate);
  target.navigation?.addEventListener('currententrychange', entryChanged);
  target.addEventListener('popstate', capture, true);
  return () => {
    target.navigation?.removeEventListener('navigate', navigate);
    target.navigation?.removeEventListener('currententrychange', entryChanged);
    tracker?.listeners.delete(recordEditorEntry);
    target.removeEventListener('popstate', capture, true);
  };
}
