import { plaidIosCallbackPath, plaidReceivedUri, plaidWebCallbackPath } from './plaidWebCallback';

const scrubFailed = Symbol('Plaid callback history update failed');

function capturePlaidWebReturn(browser: Pick<Window, 'location' | 'history'>) {
  const { location } = browser;
  const missedUniversalLink = location.pathname === plaidIosCallbackPath;
  if (!missedUniversalLink && location.pathname !== plaidWebCallbackPath) return null;

  const { href, origin } = location;
  const cleanAddress = `${origin}${plaidWebCallbackPath}`;
  if (href === cleanAddress) return null;

  try {
    const { history } = browser;
    history.replaceState(history.state, '', plaidWebCallbackPath);
    if (location.href !== cleanAddress) return scrubFailed;
  } catch {
    return scrubFailed;
  }

  // If iOS opened a browser, the LinkKit session cannot be resumed here.
  // Show clean recovery and never transfer the iOS response into the web SDK.
  return missedUniversalLink ? null : plaidReceivedUri(href, origin);
}

function showPlaidReturnFailure(page: Document) {
  const notice = page.createElement('main');
  const message = page.createElement('p');
  message.textContent = 'Mintea couldn’t open this bank connection. Open Mintea and start the connection again.';
  const home = page.createElement('a');
  home.href = '/';
  home.referrerPolicy = 'no-referrer';
  home.rel = 'noreferrer';
  home.textContent = 'Open Mintea';
  notice.append(message, home);
  page.body.replaceChildren(notice);
}

// Expo Router snapshots the initial address during startup. Capture the return
// in memory and clear it from the address before loading the router.
let initialPlaidWebReturn = typeof window !== 'undefined' && typeof document !== 'undefined' && window.location
  ? capturePlaidWebReturn(window) : null;
export const canStartAfterPlaidReturn = initialPlaidWebReturn !== scrubFailed;

if (!canStartAfterPlaidReturn) showPlaidReturnFailure(document);

export function takeInitialPlaidWebReturn(): string | null {
  const callback = initialPlaidWebReturn;
  initialPlaidWebReturn = null;
  return typeof callback === 'string' ? callback : null;
}
