type Navigation = { index?: number; routes: readonly Route[] };
type Route = { key?: string; name: string; params?: Readonly<object>; state?: Navigation };

// Expo Router gives directory entry points an /index suffix in stack state.
const indexModals = new Set(['/holdings', '/import', '/export', '/family', '/categories', '/tags', '/rules']);

export function modalRouteName(pathname: string) {
  return indexModals.has(pathname) ? `${pathname.slice(1)}/index` : pathname.slice(1);
}

type Origin = { root: string; leaf: string; location: string };
type Destination = { name: string; id?: string; accountId?: string };
type Target<T> = { origin: Origin; destination: Destination; focus: T };

function activeRoute(state: Navigation) {
  return state.routes[state.index ?? state.routes.length - 1];
}

function appStack(state: Navigation) {
  // Expo Router wraps the app's Stack in a generated root navigator.
  const route = activeRoute(state);
  return route?.name === '__root' ? route.state : state;
}

function activeLeaf(route: Route | undefined): string | undefined {
  while (route?.state) {
    const child = activeRoute(route.state);
    if (!child) break;
    route = child;
  }
  return route?.key;
}

function atOrigin(state: Navigation, origin: Origin) {
  const root = activeRoute(state);
  return root?.key === origin.root && activeLeaf(root) === origin.leaf;
}

export function createModalRouteFocus<T>(now = Date.now) {
  let opening: (Target<T> & { expiresAt: number; replacing?: string }) | null = null;
  let returning: Target<T> | null = null;
  const children = new Map<string, Target<T>>();

  return {
    arm(navigation: Navigation, leaf: string, location: string, destination: Destination, focus: T) {
      const state = appStack(navigation);
      if (!state) return;
      const top = activeRoute(state);
      if (!top?.key) return;
      const active = activeLeaf(top);
      // The shared sidebar and command launcher belong to the tab navigator.
      // Preserve the actual child here so Back can't focus a different tab.
      const fromWorkspace = top.name === '(tabs)' && top.key === leaf;
      if (!active || (active !== leaf && !fromWorkspace)) return;
      returning = null;
      opening = { origin: { root: top.key, leaf: active, location }, destination, focus, expiresAt: now() + 1_000 };
    },
    // Only a deliberate replacement can inherit an opener. A deep link,
    // unrelated redirect, or an editor for another record must not adopt it.
    replace(navigation: Navigation, leaf: string, destination: Destination) {
      const state = appStack(navigation);
      if (!state) return;
      const top = activeRoute(state);
      if (!top?.key || activeLeaf(top) !== leaf) return;
      const child = children.get(top.key);
      if (!child) return;
      returning = null;
      opening = { origin: child.origin, focus: child.focus, destination, replacing: top.key, expiresAt: now() + 1_000 };
    },
    targetFor(navigation: Navigation, leaf: string) {
      const state = appStack(navigation);
      const top = state && activeRoute(state);
      if (top?.key && activeLeaf(top) === leaf) return children.get(top.key);
    },
    reset(keep?: Origin) {
      if (opening?.origin !== keep) opening = null;
      if (returning?.origin !== keep) returning = null;
      for (const [key, target] of children) {
        if (target.origin !== keep) children.delete(key);
      }
    },
    observe(navigation: Navigation) {
      const state = appStack(navigation);
      if (!state) return;
      const top = activeRoute(state);
      if (!top?.key) return;
      if (returning && !atOrigin(state, returning.origin)) returning = null;

      if (opening && opening.expiresAt <= now()) opening = null;
      if (opening && (opening.replacing ? top.key !== opening.replacing : !atOrigin(state, opening.origin))) {
        const previous = state.routes[(state.index ?? state.routes.length - 1) - 1];
        const id = top.params && 'id' in top.params ? top.params.id : undefined;
        const accountId = top.params && 'accountId' in top.params ? top.params.accountId : undefined;
        if (top.name === opening.destination.name && opening.destination.id === id && previous?.key === opening.origin.root &&
            (!opening.destination.accountId || opening.destination.accountId === accountId)) {
          children.set(top.key, opening);
        }
        opening = null;
      }
      for (const [key, target] of children) {
        if (state.routes.some((route) => route.key === key)) continue;
        children.delete(key);
        if (atOrigin(state, target.origin)) returning = target;
      }
    },
    pending: () => returning,
    matches(navigation: Navigation, location: string) {
      const state = appStack(navigation);
      return !!returning && !!state && atOrigin(state, returning.origin) && location === returning.origin.location;
    },
    finish() {
      returning = null;
    },
  };
}

export type FocusTargets = { opener: unknown; fallback: () => unknown };

export function routePressOpener(opener: unknown, doc: Document = document) {
  // RN Web invokes a keyboard Pressable from its document keyup listener.
  // In that case currentTarget is the document and the control still has focus.
  return opener === doc ? doc.activeElement : opener;
}

function visible(node: HTMLElement) {
  return node.isConnected && !node.closest('[hidden],[inert],[aria-hidden="true"]') &&
    node.getClientRects().length > 0 && node.ownerDocument.defaultView?.getComputedStyle(node).visibility === 'visible';
}

export function focusReturnedControl(
  { opener, fallback, replaceFocus, scrollBlock = 'nearest', waitIfDisabled = false }: FocusTargets & {
    replaceFocus?: HTMLElement | null;
    scrollBlock?: ScrollLogicalPosition;
    waitIfDisabled?: boolean;
  },
  doc: Document = document,
) {
  if (doc.visibilityState !== 'visible') return 'skip';
  const Element = doc.defaultView?.HTMLElement;
  if (!Element) return 'skip';
  const active = doc.activeElement;
  if (active && active !== replaceFocus && active !== doc.body && active !== doc.documentElement &&
      (!(active instanceof Element) || visible(active))) return 'skip';
  const onScreen = (node: unknown): node is HTMLElement => node instanceof Element && node.ownerDocument === doc &&
    node !== doc.body && node !== doc.documentElement && visible(node);
  const usable = (node: unknown): node is HTMLElement => onScreen(node) && !node.closest(':disabled,[aria-disabled="true"]');
  const canReturn = usable(opener);
  if (waitIfDisabled && !canReturn && onScreen(opener)) return 'wait';
  const candidate = canReturn ? opener : fallback();
  if (!usable(candidate)) return 'wait';
  for (const dialog of doc.querySelectorAll<HTMLElement>('[aria-modal="true"]')) {
    if (visible(dialog) && !dialog.contains(candidate)) return 'wait';
  }

  candidate.focus({ preventScroll: true });
  if (doc.activeElement !== candidate) return 'wait';
  candidate.scrollIntoView({ block: scrollBlock, inline: 'nearest', behavior: 'instant' });
  return 'focused';
}
