export const plaidWebCallbackPath = '/link/oauth';
export const plaidIosCallbackPath = '/link/ios';

export function plaidReceivedUri(href: string, origin: string): string | null {
  try {
    const url = new URL(href);
    const state = url.searchParams.get('oauth_state_id');
    if (url.protocol === 'https:' && url.origin === origin &&
        state && /^[a-zA-Z0-9_-]{1,128}$/.test(state) &&
        href === `${origin}${plaidWebCallbackPath}?oauth_state_id=${state}`) return href;
  } catch { /* A malformed return cannot open Link. */ }
  return null;
}
