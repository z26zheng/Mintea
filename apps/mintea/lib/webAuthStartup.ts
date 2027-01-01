import { cleanAuthReturn, readAuthReturn, webAccountInvitationReturn, webAuthCode } from './authFlow';
import { emailChangeReturnPath, SIGN_IN_EMAIL_CHANGE_PATH } from './signInEmailChange';

function captureWebAuthReturn(browser: Pick<Window, 'location' | 'history'>) {
  const { location, history } = browser;
  if (location.pathname.replace(/\/$/, '') === SIGN_IN_EMAIL_CHANGE_PATH) {
    const path = emailChangeReturnPath(location.href);
    if (location.pathname + location.search + location.hash !== path && !replaceAddress(history, path)) {
      try { location.replace(location.origin + path); } catch { /* The browser may deny navigation as well. */ }
    }
    return null;
  }
  const href = location.href;
  const invitation = webAccountInvitationReturn(href);
  const info = readAuthReturn(href);
  if (!invitation && !info.hasCode && !info.hasTokens && !info.hasError) return null;

  const fragment = new URLSearchParams(location.hash.slice(1));
  const errors = [...new URLSearchParams(location.search).getAll('error_code'), ...fragment.getAll('error_code')];
  const expiredHomeEmailLink = location.pathname === '/' && !info.flow && !info.hasCode && !info.hasTokens &&
    errors.length === 1 && errors[0] === 'otp_expired';
  // An invitation-shaped return cannot supply navigation context or a signed-in reader.
  const clean = invitation || expiredHomeEmailLink ? location.pathname : cleanAuthReturn(href);
  const address = clean.startsWith('//') ? location.origin + clean : clean;
  const scrubbed = replaceAddress(history, address);
  if (!scrubbed && (invitation || info.hasTokens)) {
    // Drop credentials even when replacing the current history entry fails.
    // Keep the original origin and path, never a destination from the link.
    try { location.replace(location.origin + location.pathname); } catch { /* The browser may deny navigation as well. */ }
  }
  const help = scrubbed && invitation === 'instructions' ? 'account-invite'
    : scrubbed && expiredHomeEmailLink ? 'expired-email-link' : null;
  return {
    info: invitation ? { ...info, flow: null, attempt: null } : info,
    code: scrubbed && !invitation ? webAuthCode(href) : null,
    help,
  } as const;
}

function replaceAddress(history: History, path: string) {
  try {
    history.replaceState(history.state, '', path);
    return true;
  } catch {
    // Keep startup available even if the browser denies history updates.
    return false;
  }
}

function isFreshWelcome(browser: Pick<Window, 'location' | 'localStorage' | 'sessionStorage'>, allowSection = false) {
  const { pathname, search, hash } = browser.location;
  if (pathname !== '/' || search) return false;
  // The original address must be bare. Once Welcome is visible, its own
  // anchors can update the fragment while authentication is still opening.
  if (hash && !(allowSection && /^#(?:top|main-content|features|how|pricing|questions|about)$/.test(hash))) return false;
  // Only a clean visitor can see the public page before the SDK finishes.
  // Any other key may belong to sign-in, recovery or another browser tab.
  try {
    const { localStorage, sessionStorage } = browser;
    const localKeys = localStorage.length;
    return sessionStorage.length === 0 && (localKeys === 0 || (localKeys === 1 && localStorage.key(0) === 'mintea.theme-preference'));
  } catch {
    return false;
  }
}

const startedAtFreshWelcome = typeof window !== 'undefined' && Boolean(window.location) && isFreshWelcome(window);

// Expo snapshots the initial URL for navigation before AuthProvider mounts.
// Clear the address before that snapshot and keep only the exchange inputs.
let initialWebReturn = typeof window !== 'undefined' && window.location && window.history
  ? captureWebAuthReturn(window) : null;
// Compare the same address representation even if the browser refused to
// replace a credential fragment. A rejected, mixed return still has no code.
let initialCodeAddress = initialWebReturn?.code || initialWebReturn?.info.flow === 'oauth' ? webAuthReturnAddress() : null;
let lastHistoryLength = initialCodeAddress ? window.history.length : 0;

function lateFragmentPath(location: Location) {
  if (!location.hash) return null;
  // This page permits only the fixed failure marker, just as at startup.
  if (location.pathname.replace(/\/$/, '') === SIGN_IN_EMAIL_CHANGE_PATH) return emailChangeReturnPath(location.href);
  const fragment = readAuthReturn(location.origin + location.pathname + location.hash);
  return fragment.hasTokens || fragment.hasCode ? location.pathname + location.search : null;
}

// A response may arrive between a fragment change and its browser event.
// Ignore only the part the listener discards. A real navigation, including
// an ordinary anchor, must still invalidate an unfinished exchange.
export function webAuthReturnAddress() {
  const { location } = window;
  const path = lateFragmentPath(location);
  return path === null ? location.href : location.origin + path;
}

// Observe a departure before cleaning the new entry. Removing a query
// credential can restore the old address, but cannot restore its code.
export function onOriginalCodePage() {
  if (initialCodeAddress !== null && webAuthReturnAddress() !== initialCodeAddress) retireCodePage();
  return initialCodeAddress !== null;
}

export function retireCodePage() {
  initialCodeAddress = null;
  window.navigation?.removeEventListener('currententrychange', observeEntry);
}

function observeEntry(event: NavigationCurrentEntryChangeEvent) {
  // Back and Forward can change entries without changing the visible URL.
  if (event.navigationType === 'traverse') retireCodePage();
  else onOriginalCodePage();
}

function lateResponsePath(location: Location) {
  const { pathname, search, hash } = location;
  if (pathname.replace(/\/$/, '') === SIGN_IN_EMAIL_CHANGE_PATH) {
    const clean = emailChangeReturnPath(location.href);
    return clean === pathname + search + hash ? null : clean;
  }
  if (search) {
    const query = readAuthReturn(location.origin + pathname + search);
    if (query.hasTokens || query.hasCode || query.hasError) return cleanAuthReturn(location.href);
  }
  // Preserve the exact spelling of a non-response query on a hash change.
  return lateFragmentPath(location);
}

// Same-document navigation doesn't run startup again. Read the current
// address because the event may describe an earlier history entry. Never
// exchange a code or claim a sign-in from this listener.
if (typeof window !== 'undefined' && window.location && window.history) {
  if (initialCodeAddress) window.navigation?.addEventListener('currententrychange', observeEntry);
  const clearLateResponse = () => {
    const { location, history } = window;
    onOriginalCodePage();
    const path = lateResponsePath(location);
    if (path === null) return;
    if (!replaceAddress(history, path.startsWith('//') ? location.origin + path : path)) {
      // Never send arbitrary query fields back to the server on fallback.
      const safe = location.pathname.replace(/\/$/, '') === SIGN_IN_EMAIL_CHANGE_PATH ? path : location.pathname;
      try { location.replace(location.origin + safe); } catch { /* Navigation may also be blocked. */ }
    }
  };
  window.addEventListener?.('popstate', () => {
    if (initialCodeAddress && !window.navigation) {
      // Older browsers may also send popstate when appending a fragment.
      // Only ignore a new credential hash on the same return. When forward
      // history was replaced and traversal is ambiguous, leave the code unused.
      if (window.history.length === lastHistoryLength + 1 && lateFragmentPath(window.location) !== null) {
        lastHistoryLength = window.history.length;
      } else {
        retireCodePage();
      }
    }
    clearLateResponse();
  }, true);
  window.addEventListener?.('hashchange', clearLateResponse, true);
}

// The router sees a clean Home address even when it was originally a
// callback. Keep only the entry type once Auth consumes the exchange.
export const startedWithHomeAuthReturn = Boolean(initialWebReturn && window.location.pathname === '/');
export const initialHomeAuthHelp = startedWithHomeAuthReturn ? initialWebReturn?.help ?? null : null;

export function canShowWelcomeWhileOpening() {
  return startedAtFreshWelcome && !initialWebReturn && isFreshWelcome(window, true);
}

export function takeInitialWebAuthReturn(leftGoogleReturn?: (attempt: string) => void) {
  const callback = initialWebReturn;
  initialWebReturn = null;
  if ((callback?.code || callback?.info.flow === 'oauth') && !onOriginalCodePage()) {
    // Only the attempt ID is needed to clean up a matching chooser.
    if (callback.info.flow === 'oauth' && callback.info.attempt) leftGoogleReturn?.(callback.info.attempt);
    return null;
  }
  return callback;
}
