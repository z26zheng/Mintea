export type HomeShortcut = 'add-transaction' | 'activity' | 'bills';
type Workspace = object;
type ShortcutIntent = { id: number; action: HomeShortcut; userId: string | null; workspace: Workspace | null; expiresAt: number };

const shortcutUrl = /^mintea:\/\/\/?quick-action\/(add-transaction|activity|bills)(?:\?event=([a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}))?$/i;
const lifetime = 5 * 60_000;

export function isHomeShortcutUrl(url: string) {
  return /^mintea:\/\/\/?quick-action(?:[/?#]|$)/i.test(url);
}

// The iOS app delegate gives a fresh event ID to each launcher action.
// iOS also caches ordinary widget URLs indefinitely. Only Expo Router may
// deliver those, because repeated taps deliberately use the same URL.
export function isCachedLauncherAction(url: string): boolean {
  return Boolean(shortcutUrl.exec(url)?.[2]);
}

/** Only action IDs enter the app. No route parameters or financial data are accepted. */
export function createHomeShortcutInbox(now = Date.now) {
  let userId: string | null = null;
  let sessionScope: object | null = null;
  let workspace: Workspace | null = null;
  let intent: ShortcutIntent | null = null;
  const listeners = new Set<() => void>();
  const seenEvents = new Set<string>();
  let receivedAction = false;
  let signingOut = 0;
  let lastIntentId = 0;

  function update(next: ShortcutIntent | null) {
    if (intent === next) return;
    intent = next;
    listeners.forEach((listener) => listener());
  }

  return {
    receive(url: string, { initial = false } = {}) {
      const match = shortcutUrl.exec(url);
      // Router and auth startup can both observe the cold launch. A late
      // initial read must never replay an action or replace a newer tap.
      if (!match || (initial && receivedAction && signingOut === 0)) return;
      const nonce = match[2]?.toLowerCase();
      if (nonce) {
        if (seenEvents.has(nonce)) return;
        if (seenEvents.size >= 16) seenEvents.delete(seenEvents.values().next().value!);
        seenEvents.add(nonce);
      }
      receivedAction = true;
      // Remember a delivered nonce even during sign-out so the native cache
      // cannot replay that tap into the next session.
      if (signingOut > 0) return;
      update({ id: ++lastIntentId, action: match[1].toLowerCase() as HomeShortcut, userId, workspace, expiresAt: now() + lifetime });
    },
    async duringSignOut(endSession: () => Promise<void>) {
      const departingUser = userId;
      const departingScope = sessionScope;
      signingOut++;
      update(null);
      try {
        await endSession();
        if (userId === departingUser && sessionScope === departingScope) {
          userId = null;
          sessionScope = null;
          workspace = null;
        }
      } finally {
        signingOut--;
      }
    },
    setAccess(nextUser: string | null, verifiedWorkspace: Workspace | null, nextScope: object | null = null) {
      const sessionChanged = userId !== nextUser || sessionScope !== nextScope;
      if (sessionChanged) workspace = null;
      userId = nextUser;
      sessionScope = nextScope;
      if (nextUser && verifiedWorkspace) workspace = verifiedWorkspace;
      if (!intent) return;
      if (intent.expiresAt <= now() || (intent.userId && sessionChanged) ||
          (intent.workspace && workspace && intent.workspace !== workspace)) {
        update(null);
      } else if (userId && (intent.userId !== userId || intent.workspace !== workspace)) {
        update({ ...intent, userId, workspace });
      }
    },
    take(current: ShortcutIntent, signedInUser: string, verifiedWorkspace: Workspace): HomeShortcut | null {
      if (current !== intent || current.userId !== signedInUser || userId !== signedInUser ||
          current.workspace !== verifiedWorkspace || workspace !== verifiedWorkspace) return null;
      update(null);
      return current.expiresAt > now() ? current.action : null;
    },
    expire(current: ShortcutIntent) {
      if (current === intent && current.expiresAt <= now()) update(null);
    },
    abandon(id: number) {
      if (intent?.id === id) update(null);
    },
    getSnapshot: () => intent,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
  };
}

export const homeShortcutInbox = createHomeShortcutInbox();

export const homeShortcutSignInTitle: Record<HomeShortcut, string> = {
  'add-transaction': 'Sign in to add a transaction',
  activity: 'Sign in to open Activity',
  bills: 'Sign in to open Bills',
};

export function homeShortcutDestination(action: HomeShortcut) {
  switch (action) {
    case 'add-transaction': return '/transaction/new' as const;
    case 'activity': return { pathname: '/(tabs)/transactions', params: { resetFilters: '1' } } as const;
    case 'bills': return { pathname: '/(tabs)/bills', params: { fromOverview: 'calendar' } } as const;
  }
}

export function homeShortcutStep(
  intent: ShortcutIntent,
  access: {
    userId: string | null;
    loading: boolean;
    foreground: boolean;
    routerReady: boolean;
    accountFlow: boolean;
    workspace: Workspace | null;
    mayOpen: boolean;
  },
) {
  if (access.loading || !access.foreground || !access.routerReady || access.accountFlow ||
    (intent.userId && intent.userId !== access.userId)) return 'wait';
  if (!access.userId) return 'sign-in';
  return access.mayOpen && intent.userId === access.userId && access.workspace && intent.workspace === access.workspace
    ? 'open' : 'wait';
}
