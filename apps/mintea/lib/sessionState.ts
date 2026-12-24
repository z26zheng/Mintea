import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import type { SignInStatus } from './authFlow';

type SessionState = {
  session: Session | null;
  version: number;
  hasReceivedEvent: boolean;
  signOutStatus: SignInStatus | null;
};

export const initialSessionState: SessionState = {
  session: null,
  version: 0,
  hasReceivedEvent: false,
  signOutStatus: null,
};

// Store only an opaque login ID in this tab. A reload can interrupt a local
// exit before the underlying browser lock or device storage becomes available.
export function rememberExit(key: string, login: string | null) {
  try {
    if (login) window.sessionStorage.setItem(key + '-interrupted-exit', login);
    else window.sessionStorage.removeItem(key + '-interrupted-exit');
  } catch { /* The in-memory cover still works without tab storage. */ }
}

export function interruptedExit(key: string, login: string | null): boolean {
  try {
    const pending = window.sessionStorage.getItem(key + '-interrupted-exit');
    if (pending && pending === login) return true;
    if (pending) rememberExit(key, null);
  } catch { /* A denied storage read cannot establish a match. */ }
  return false;
}

export function applySessionEvent(
  current: SessionState,
  event: AuthChangeEvent,
  session: Session | null,
  requestedSignOutStatus?: SignInStatus,
  replacedLogin = false,
): SessionState {
  // A storage read may finish after a sign-in or sign-out from another tab.
  if (event === 'INITIAL_SESSION' && current.hasReceivedEvent) return current;

  // The first event establishes the identity for an empty cache. Keep that
  // screen mount so the navigator can finish opening a cold deep link.
  const changedAccount =
    current.hasReceivedEvent && (replacedLogin || current.session?.user.id !== session?.user.id);
  return {
    session,
    // Count transitions so a sign-out followed by a sign-in as the same user
    // still resets screen state if React batches both events into one render.
    version: changedAccount ? current.version + 1 : current.version,
    hasReceivedEvent: true,
    signOutStatus: session ? null : requestedSignOutStatus ?? current.signOutStatus,
  };
}

type BrowserIdentity = Pick<Session, 'access_token'> & { user: { id: string } };

// A storage event can arrive after another tab has already changed accounts
// again. Compare the current snapshot, never the payload of the old event.
export function storedIdentity(read: () => string | null): BrowserIdentity | null {
  try {
    const value = JSON.parse(read() ?? 'null');
    if (typeof value?.access_token !== 'string' || !value.access_token ||
        typeof value.user?.id !== 'string' || !value.user.id) return null;
    return { access_token: value.access_token, user: { id: value.user.id } };
  } catch {
    return null;
  }
}

export function observeBrowserSession(
  browser: Window,
  key: string,
  current: () => Session | null,
  restore: () => Promise<Session | null>,
  receive: (event: AuthChangeEvent, session: Session | null) => void,
) {
  let revision = 0;
  const snapshot = () => storedIdentity(() => browser.localStorage.getItem(key));

  function reconcile() {
    const check = ++revision;
    const saved = snapshot();
    const active = current();
    if (active && active.user.id !== saved?.user.id) receive('SIGNED_OUT', null);
    if (!saved) return;
    if (active && saved.access_token === active.access_token) {
      // Recovery can complete without rotating the credential.
      receive('TOKEN_REFRESHED', active);
      return;
    }

    // An SDK broadcast may never arrive. Ask the SDK for the replacement
    // outside its auth event callback and discard superseded reads.
    void restore().then((next) => {
      if (revision !== check || !next || next.access_token !== snapshot()?.access_token ||
          current()?.access_token === next.access_token) return;
      receive(next.user.id === current()?.user.id ? 'TOKEN_REFRESHED' : 'SIGNED_IN', next);
    }).catch(() => {
      // A failed read cannot bring back a retired identity.
    });
  }

  function storage(event: StorageEvent) {
    if (event.key === key || event.key === null) reconcile();
  }
  function show(event: PageTransitionEvent) {
    if (event.persisted) reconcile();
  }
  browser.addEventListener('storage', storage);
  browser.addEventListener('pageshow', show);
  return () => {
    revision++;
    browser.removeEventListener('storage', storage);
    browser.removeEventListener('pageshow', show);
  };
}
