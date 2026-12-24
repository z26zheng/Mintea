// Expo snapshots the initial URL before the root layout mounts. Waiting for
// the SDK to remove a code after the request can put it back in history.
const responseFields = [
  'code', 'access_token', 'refresh_token', 'provider_token', 'provider_refresh_token',
  'token_type', 'expires_in', 'expires_at', 'error', 'error_code', 'error_description',
];

export function captureWebAuthReturn(browser: Pick<Window, 'location' | 'history'>) {
  const { location, history } = browser;
  const url = new URL(location.href);
  const path = url.pathname.replace(/\/$/, '');
  if (!['https:', 'http:'].includes(url.protocol) || !['', '/reset-password', '/auth/callback'].includes(path)) {
    return null;
  }
  const hash = new URLSearchParams(url.hash.slice(1));
  const hasResponse = (params: URLSearchParams) => responseFields.some((key) => params.has(key));
  if (!hasResponse(url.searchParams) && !hasResponse(hash)) return null;
  const codes = url.searchParams.getAll('code');
  const recovery = path === '/reset-password' || url.searchParams.get('type') === 'recovery';
  // Web sign-in uses PKCE. Never accept a fragment credential, an error
  // paired with a code, or two conflicting exchange codes.
  const valid = codes.length === 1 && !hasResponse(hash) &&
    !responseFields.some((field) => field !== 'code' && url.searchParams.has(field));
  for (const field of [...responseFields, 'type']) url.searchParams.delete(field);
  if (hasResponse(hash)) url.hash = '';
  // A successful sign-in should go straight to the app. Use the existing
  // sign-in guard so failed returns also have an actionable destination.
  url.pathname = recovery ? '/reset-password' : '/sign-in';
  try {
    history.replaceState(history.state, '', url.pathname + url.search + url.hash);
  } catch {
    return { recovery, code: null };
  }
  return { recovery, code: valid && codes[0] ? codes[0] : null };
}

let initial = typeof window !== 'undefined' && window.location && window.history
  ? captureWebAuthReturn(window) : null;

export function takeWebAuthReturn() {
  const callback = initial;
  initial = null;
  return callback;
}
