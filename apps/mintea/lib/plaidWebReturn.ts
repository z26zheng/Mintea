import { withBrowserAuthLock } from './webAuthStorage';

export { plaidReceivedUri } from './plaidWebCallback';

export type PlaidReturnScope = { userId: string; householdId: string; sessionId: string; origin: string };
export type PlaidWebAttempt = PlaidReturnScope & { id: string; token: string; itemId?: string; expiresAt: number };

type Link = { token: string; expiration: string; itemId?: string };
type BrowserStorage = Pick<Storage, 'getItem' | 'removeItem' | 'setItem'>;
type Browser = {
  location: Pick<Location, 'origin'>;
  sessionStorage: BrowserStorage;
  localStorage: BrowserStorage;
};
type Lock = (operation: () => boolean) => Promise<boolean>;

const tabKey = 'mintea.plaid-web:return:v1';
const claimKey = 'mintea.plaid-web:active:v1';
const maxAgeMs = 15 * 60_000;
const opaqueId = /^[a-zA-Z0-9_-]{1,128}$/;
const linkToken = /^link-sandbox-[a-zA-Z0-9_-]{1,256}$/;
const expiryTimestamp = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,9})?(?:Z|[+-]\d{2}:\d{2})$/;

function isOpaqueId(value: unknown): value is string {
  return typeof value === 'string' && opaqueId.test(value);
}

function hasLinkToken(token: unknown): token is string {
  return typeof token === 'string' && linkToken.test(token);
}

function isScope(scope: PlaidReturnScope) {
  return isOpaqueId(scope.userId) && isOpaqueId(scope.householdId) && isOpaqueId(scope.sessionId) &&
    typeof scope.origin === 'string' && scope.origin.startsWith('https://') && scope.origin.length <= 300;
}

function sameScope(attempt: PlaidReturnScope, scope: PlaidReturnScope) {
  return attempt.userId === scope.userId && attempt.householdId === scope.householdId &&
    attempt.sessionId === scope.sessionId && attempt.origin === scope.origin;
}

function storedAttempt(raw: string | null): PlaidWebAttempt | null {
  if (!raw || raw.length > 2048) return null;
  try {
    const value = JSON.parse(raw) as PlaidWebAttempt | null;
    if (!value || !isScope(value) || !isOpaqueId(value.id) || !hasLinkToken(value.token) ||
        (value.itemId !== undefined && !isOpaqueId(value.itemId)) || !Number.isSafeInteger(value.expiresAt)) return null;
    const { id, token, itemId, expiresAt, userId, householdId, sessionId, origin } = value;
    return { id, token, ...(itemId ? { itemId } : {}), expiresAt, userId, householdId, sessionId, origin };
  } catch {
    return null;
  }
}

export function createPlaidWebReturn(
  readBrowser: () => Browser = () => window,
  lock: Lock = withBrowserAuthLock,
  now = Date.now,
) {
  async function savePlaidWebAttempt(
    scope: PlaidReturnScope, { token, expiration, itemId }: Link, isCurrent: () => boolean = () => true,
  ): Promise<Pick<PlaidWebAttempt, 'id' | 'expiresAt'>> {
    const invalid = () => new Error('Could not save Plaid Link for this tab. Start the connection again.');
    try {
      const browser = readBrowser();
      const { userId, householdId, sessionId, origin } = scope;
      const providerExpiry = typeof expiration === 'string' && expiryTimestamp.test(expiration) ? Date.parse(expiration) : NaN;
      if (!isScope(scope) || origin !== browser.location.origin || !hasLinkToken(token) ||
          (itemId !== undefined && !isOpaqueId(itemId)) || !Number.isFinite(providerExpiry)) throw invalid();
      const id = globalThis.crypto.randomUUID();
      let expiresAt = 0;
      const saved = await lock(() => {
        const currentTime = now();
        if (!isCurrent() || providerExpiry <= currentTime) return false;
        expiresAt = Math.min(providerExpiry, currentTime + maxAgeMs);
        const { sessionStorage, localStorage } = browser;
        const attempt: PlaidWebAttempt = {
          id, token, ...(itemId ? { itemId } : {}), expiresAt, userId, householdId, sessionId, origin,
        };
        sessionStorage.setItem(tabKey, JSON.stringify(attempt));
        try {
          // Replacing one opaque marker keeps storage bounded. A cloned tab
          // still has to use the same lock to consume the marker once.
          localStorage.setItem(claimKey, id);
        } catch (error) {
          sessionStorage.removeItem(tabKey);
          throw error;
        }
        return true;
      });
      if (saved && expiresAt) return { id, expiresAt };
    } catch { /* Keep storage and provider inputs out of the error. */ }
    throw invalid();
  }

  // Capture only the opaque ID synchronously. The token stays in tab storage
  // until this exact setup wins the cross-tab claim.
  function readPlaidWebAttemptId(): string | null {
    try {
      return storedAttempt(readBrowser().sessionStorage.getItem(tabKey))?.id ?? null;
    } catch {
      return null;
    }
  }

  async function claimPlaidWebAttempt(
    scope: PlaidReturnScope, isCurrent: () => boolean = () => true, expectedId = readPlaidWebAttemptId(),
  ): Promise<PlaidWebAttempt | null> {
    let claimed: PlaidWebAttempt | null = null;
    try {
      const browser = readBrowser();
      if (!expectedId || !isScope(scope) || scope.origin !== browser.location.origin) return null;
      const current = { userId: scope.userId, householdId: scope.householdId, sessionId: scope.sessionId, origin: scope.origin };
      const accepted = await lock(() => {
        if (!isCurrent()) return false;
        const { sessionStorage, localStorage } = browser;
        const attempt = storedAttempt(sessionStorage.getItem(tabKey));
        if (attempt?.id !== expectedId) return false;
        const ownsClaim = localStorage.getItem(claimKey) === attempt.id;
        if (ownsClaim) localStorage.removeItem(claimKey);
        sessionStorage.removeItem(tabKey);
        const currentTime = now();
        if (!ownsClaim || !sameScope(attempt, current) || attempt.expiresAt <= currentTime ||
            attempt.expiresAt > currentTime + maxAgeMs) return false;
        claimed = attempt;
        return true;
      });
      return accepted ? claimed : null;
    } catch {
      return null;
    }
  }

  async function clearPlaidWebAttempt(id?: string): Promise<void> {
    try {
      const browser = readBrowser();
      const { sessionStorage } = browser;
      const attempt = storedAttempt(sessionStorage.getItem(tabKey));
      if (id !== undefined && attempt?.id !== id) return;
      try {
        sessionStorage.removeItem(tabKey);
      } finally {
        if (attempt) await lock(() => {
          const { localStorage } = browser;
          if (localStorage.getItem(claimKey) !== attempt.id) return false;
          localStorage.removeItem(claimKey);
          return true;
        });
      }
    } catch { /* Browser storage failure must not block sign-out. */ }
  }

  return { savePlaidWebAttempt, readPlaidWebAttemptId, claimPlaidWebAttempt, clearPlaidWebAttempt };
}

export const {
  savePlaidWebAttempt, readPlaidWebAttemptId, claimPlaidWebAttempt, clearPlaidWebAttempt,
} = createPlaidWebReturn();
