type SignOutStatus = 'signed-out' | 'switch-account' | null;
type RecoveryBrowser = Pick<Window, 'addEventListener' | 'removeEventListener' | 'localStorage'> & {
  location: Pick<Location, 'pathname' | 'search' | 'hash' | 'reload'>;
  navigator: Pick<Navigator, 'onLine'>;
};

const draftGuards = new Set<() => boolean>();
const hasActiveDraft = () => [...draftGuards].some((isCurrent) => isCurrent());
// The root route fallback can outlive AuthProvider after a lazy layout fails.
// Keep the authorization in this document only, with no account data or credentials.
let pending: {
  enteringSignIn: boolean;
  expiresAt: number;
  expectedSearch: string;
  storageKey: string;
  stillSignedOut: () => boolean;
  dispose: () => void;
} | null = null;

export function clearWebSignInRecovery() {
  pending?.dispose();
  pending = null;
}

export function guardWebBeforeUnload(browser: Pick<Window, 'addEventListener' | 'removeEventListener'> = window, isCurrent = () => true) {
  const draft = () => isCurrent();
  const warn = (event: BeforeUnloadEvent) => {
    if (!draft()) return;
    event.preventDefault();
    event.returnValue = '';
  };
  if (draft()) clearWebSignInRecovery();
  draftGuards.add(draft);
  browser.addEventListener('beforeunload', warn);
  return () => {
    draftGuards.delete(draft);
    browser.removeEventListener('beforeunload', warn);
  };
}

export function noteWebSignOut(storageKey: string, status: SignOutStatus, stillSignedOut: () => boolean, browser: RecoveryBrowser = window) {
  clearWebSignInRecovery();
  if (!storageKey || hasActiveDraft()) return;
  const expectedSearch = status ? `?status=${status}` : '';
  browser.addEventListener('pagehide', clearWebSignInRecovery, { once: true });
  pending = {
    enteringSignIn: false,
    expiresAt: Date.now() + 15_000,
    expectedSearch, storageKey, stillSignedOut,
    dispose: () => browser.removeEventListener('pagehide', clearWebSignInRecovery),
  };
}

/** Only a protected route's sign-out redirect can authorize the fresh document. */
export function prepareSignedOutWebLogin() {
  if (pending) pending.enteringSignIn = true;
}

/** Called only for a rejected web route download. All other recovery stays manual. */
export function recoverSignedOutWebLogin(browser: RecoveryBrowser = window) {
  const request = pending;
  if (!request?.enteringSignIn) return;
  const { location } = browser;
  if (location.pathname !== '/sign-in' || location.search !== request.expectedSearch || location.hash) return;
  clearWebSignInRecovery();
  if (Date.now() >= request.expiresAt || hasActiveDraft() || !browser.navigator.onLine || !request.stillSignedOut()) return;
  try {
    // Another tab can acquire a credential or start PKCE before this document
    // gets an auth notification. If storage cannot be checked, leave the manual action available.
    if (browser.localStorage.getItem(request.storageKey) !== null ||
        browser.localStorage.getItem(`${request.storageKey}-code-verifier`) !== null) return;
    location.reload();
  } catch {
    // A browser may block storage or navigation in this document.
  }
}
