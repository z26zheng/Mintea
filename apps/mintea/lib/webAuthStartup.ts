import { cleanAuthReturn, readAuthReturn, webAuthCode } from './authFlow';
import { SIGN_IN_EMAIL_CHANGE_PATH } from './signInEmailChange';

function captureWebAuthReturn(browser: Pick<Window, 'location' | 'history'>) {
  const { location, history } = browser;
  if (location.pathname.replace(/\/$/, '') === SIGN_IN_EMAIL_CHANGE_PATH) {
    // Confirmed email changes only need their destination. They never exchange a code.
    if (location.search || location.hash) replaceAddress(history, SIGN_IN_EMAIL_CHANGE_PATH);
    return null;
  }
  const href = location.href;
  const info = readAuthReturn(href);
  if (!info.hasCode && !info.hasTokens && !info.hasError) return null;

  const scrubbed = replaceAddress(history, cleanAuthReturn(href));
  return { info, code: scrubbed ? webAuthCode(href) : null };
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

// Expo snapshots the initial URL for navigation before AuthProvider mounts.
// Clear the address before that snapshot and keep only the exchange inputs.
let initialWebReturn = typeof window !== 'undefined' && window.location && window.history
  ? captureWebAuthReturn(window) : null;

export function takeInitialWebAuthReturn() {
  const callback = initialWebReturn;
  initialWebReturn = null;
  return callback;
}
