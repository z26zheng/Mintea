import type { Session as AuthSession } from '@supabase/supabase-js';
import { toByteArray } from 'base64-js';

type Session = { access_token: string; user: { id: string } };
export type AuthStorageEntry = readonly [key: string, value: string | null];
export type AuthStorageValue = string | ((raw: string | null) => string);
export type AuthStorageUpdates = readonly AuthStorageEntry[] | ((raw: string | null) => readonly AuthStorageEntry[]);

export function createAuthSessionBoundary<S extends Session = Session>(sessionId: (value: S) => string | null = () => null) {
  let session: S | null = null;
  let scope = {};
  let recovering = false;
  const retired = new Set<string>();

  function record(event: string, next: S | null) {
    const sameReader = session?.user.id === next?.user.id;
    const previousId = session ? sessionId(session) : null;
    const nextId = next ? sessionId(next) : null;
    const replaced = previousId && nextId && previousId !== nextId;
    const refresh = event === 'TOKEN_REFRESHED' || event === 'USER_UPDATED' || event === 'MFA_CHALLENGE_VERIFIED';
    if (!sameReader || replaced || event === 'PASSWORD_RECOVERY' || event === 'SIGNED_OUT' ||
      (!refresh && session?.access_token !== next?.access_token)) {
      scope = {};
      recovering = event === 'PASSWORD_RECOVERY';
    }
    session = next;
    return scope;
  }

  return {
    record,
    retire(value: S) { retired.add(sessionId(value) ?? value.access_token); },
    wasRetired(value: S) { return retired.has(sessionId(value) ?? value.access_token); },
    snapshot: () => ({ session, scope, recovering }),
    completeRecovery(expectedScope: object) {
      if (scope === expectedScope) recovering = false;
    },
    async accessToken(expectedScope: object, read: () => Promise<S | null>): Promise<string | null> {
      if (scope !== expectedScope || recovering) throw new Error('Your session changed. Try again.');
      const stored = await read();
      // The SDK gets its credentials from shared storage. It can see a new
      // sign-in before this tab receives that session's notification.
      if (scope !== expectedScope || recovering || stored?.access_token !== session?.access_token) {
        throw new Error('Your session changed. Try again.');
      }
      return stored?.access_token ?? null;
    },
  };
}

/** Correlates local recovery records only. Supabase still verifies access and assurance. */
export function recoverySessionId(session: Session, decodeBase64: (encoded: string) => string): string | null {
  try {
    const payload = session.access_token.split('.')[1];
    if (!payload || payload.length > 16_384) return null;
    const claims = JSON.parse(decodeBase64(payload.replace(/-/g, '+').replace(/_/g, '/')));
    return claims?.sub === session.user.id && typeof claims.session_id === 'string' ? claims.session_id : null;
  } catch {
    return null;
  }
}

export function localSessionId(session: Session): string | null {
  return recoverySessionId(session,
    (encoded) => String.fromCharCode(...toByteArray(encoded.padEnd(Math.ceil(encoded.length / 4) * 4, '='))));
}

// A sign-out may be interrupted before the credential lock is available.
// Hide that exact login in other tabs as well as newly opened ones. A late
// cleanup can only remove its own warning. Never store an email or token here.
export function browserExitWarning(browser: Window, sessionKey: string, login: string | null) {
  if (!sessionKey || !login || !/^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i.test(login)) return null;
  const key = sessionKey + '-leaving-' + login;
  return {
    key,
    read() {
      try {
        const value = browser.localStorage.getItem(key);
        return value === 'switch-account' || value === 'signed-out' ? value : null;
      } catch { return null; }
    },
    mark(status: 'switch-account' | 'signed-out') {
      try { browser.localStorage.setItem(key, status); }
      catch { /* The current tab keeps its own independent warning. */ }
    },
    clear() {
      try { browser.localStorage.removeItem(key); }
      catch { /* A stale warning cannot apply to a new login. */ }
    },
  };
}

// React Native may implement AbortSignal without throwIfAborted or reason.
function checkAuthCommand(signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason ?? Object.assign(new Error('Sign-in aborted.'), { name: 'AbortError' });
}

export function createAuthCommandQueue(exclusive: <T>(command: () => Promise<T>, signal?: AbortSignal) => Promise<T> = (command) => command()) {
  let pending = Promise.resolve();
  return function run<T>(command: () => Promise<T>, signal?: AbortSignal) {
    const result = pending.then(() => {
      checkAuthCommand(signal);
      return exclusive(command, signal);
    });
    pending = result.then(() => {}, () => {});
    return result;
  };
}

const AUTH_LOCK_WAIT_MS = 5_000;

export async function requestAuthCommandLock<T>(locks: LockManager, name: string,
  command: () => Promise<T>, signal?: AbortSignal): Promise<T> {
  checkAuthCommand(signal);
  const acquisition = new AbortController();
  const deadline = performance.now() + AUTH_LOCK_WAIT_MS;
  const expire = () => acquisition.abort(new Error('Sign-in is busy in another tab. Try again.'));
  const cancel = () => acquisition.abort(signal?.reason);
  signal?.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(expire, AUTH_LOCK_WAIT_MS);
  const stopWaiting = () => {
    clearTimeout(timer);
    signal?.removeEventListener('abort', cancel);
  };
  const interrupted = new Promise<never>((_, reject) => {
    acquisition.signal.addEventListener('abort', () => reject(acquisition.signal.reason ?? new Error('Sign-in interrupted. Try again.')), { once: true });
  });
  try {
    const acquired = locks.request(name, { signal: acquisition.signal }, () => {
      if (performance.now() >= deadline) expire();
      checkAuthCommand(acquisition.signal);
      // Keep exclusivity until the command has finished its guarded writes.
      stopWaiting();
      return command();
    });
    return await Promise.race([acquired, interrupted]);
  } finally {
    stopWaiting();
  }
}

type LocalStorage = {
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  updateIfCurrent(key: string, matches: (raw: string | null) => boolean,
    updates: AuthStorageUpdates, expected?: readonly AuthStorageEntry[]): Promise<boolean>;
  setIfCurrent(key: string, value: AuthStorageValue, matches: (raw: string | null) => boolean): Promise<boolean>;
  removeIfCurrent(key: string, matches: (raw: string | null) => boolean, related: readonly string[], onCommit?: () => void): Promise<boolean>;
};

// Sign-in needs the Mintea credential. The app never calls a user's
// Google or Apple APIs with the optional provider credentials.
export function withoutProviderTokens(session: AuthSession): AuthSession {
  if (!('provider_token' in session || 'provider_refresh_token' in session)) return session;
  const copy = { ...session };
  delete copy.provider_token;
  delete copy.provider_refresh_token;
  return copy;
}

// Inspection can precede SDK initialization, especially when offline. Keep
// malformed records intact for the exact-match local forget operation.
export function restoredSignIn(raw: string): { raw: string; session: AuthSession | null } {
  try {
    const value = JSON.parse(raw) as AuthSession | null;
    if (typeof value?.user?.id === 'string' && typeof value.access_token === 'string' && value.access_token) {
      const session = withoutProviderTokens(value);
      return { raw: session === value ? raw : JSON.stringify(session), session };
    }
  } catch { /* Keep the original for local removal. */ }
  return { raw, session: null };
}

function minimizeStoredSession(raw: string): string {
  return restoredSignIn(raw).raw;
}

// Another tab can clean up an older login while this request is in flight.
// Accept only the original bytes or the exact one-way cleanup of those
// bytes. A new login, rotation or recovery marker still cancels the write.
export function matchesSessionSnapshot(raw: string | null, original: string) {
  return raw === original || (raw !== null && raw === minimizeStoredSession(original));
}

export function storedAccessToken(serialized: string | null): string | null {
  try {
    const value = serialized && JSON.parse(serialized)?.access_token;
    return typeof value === 'string' && value ? value : null;
  } catch {
    return null;
  }
}

export function matchesStoredSession(raw: string | null, expected: Session | null): boolean {
  if (!expected) return raw === null;
  try {
    const actual: Session | null = raw === null ? null : JSON.parse(raw);
    if (!actual || actual.user?.id !== expected.user.id || !storedAccessToken(raw)) return false;
    const previous = localSessionId(expected);
    const current = localSessionId(actual);
    return previous && current ? previous === current : actual.access_token === expected.access_token;
  } catch {
    return false;
  }
}

// This field is published with the credential and cannot grant access. It
// uses the same format as the focused account-controls release.
export function sessionRequiresPasswordRecovery(session: unknown): boolean {
  return Boolean(session && typeof session === 'object' && 'mintea_password_recovery' in session &&
    session.mintea_password_recovery === true);
}

export function storedPasswordRecovery(raw: string | null): boolean {
  try { return sessionRequiresPasswordRecovery(JSON.parse(raw ?? 'null')); }
  catch { return false; }
}

export function withPasswordRecovery(value: string, recovering: boolean): string {
  if (storedPasswordRecovery(value) === recovering) return value;
  const credential = JSON.parse(value);
  if (recovering) credential.mintea_password_recovery = true;
  else delete credential.mintea_password_recovery;
  return JSON.stringify(credential);
}

/** A retryable auth error can leave a session on disk. Forget only the attempted session. */
export async function forgetLocalSession(
  storage: Pick<LocalStorage, 'removeIfCurrent'>, key: string, expected: Session | null,
  related: readonly string[] = [], isCurrent: () => boolean = () => true, onCommit?: () => void,
) {
  // Re-read under the same storage lock as credential and verifier writes.
  // Native storage's public read can mask a failed durable deletion.
  let accessToken: string | null = null;
  const removed = await storage.removeIfCurrent(key, (raw) => {
    if (!isCurrent() || !matchesStoredSession(raw, expected)) return false;
    accessToken = storedAccessToken(raw);
    return true;
  }, [`${key}-code-verifier`, ...related], onCommit);
  return removed ? { accessToken } : null;
}

export const webExchangeKey = (sessionKey: string) => `${sessionKey}-pending-return`;
export const webChooserDeadlineKey = (sessionKey: string) => `${sessionKey}-web-oauth-deadline`;

/** Give the SDK its own view of shared storage, separate from app reads and sign-out. */
export function guardSessionWrites<T extends LocalStorage>(storage: T, sessionKey: string,
  staleWrite: () => Error, send: typeof fetch = globalThis.fetch) {
  type CleanupSnapshot = { raw: string | null; verifier: string | null };
  type RefreshAttempt = { body: string; snapshot: CleanupSnapshot; retryUntil: number };
  const observed = new Set<string>();
  const verifierKey = sessionKey + '-code-verifier';
  const userKey = sessionKey + '-user';
  // Implicit SDK sign-out (expiry or revocation) also retires browser returns.
  const browserExit: AuthStorageEntry[] = 'readSessionSnapshot' in storage
    ? [[webExchangeKey(sessionKey), null], [webChooserDeadlineKey(sessionKey), null]] : [];
  let lastRead: string | null = null;
  let failedRefresh: CleanupSnapshot | null = null;
  // Supabase coalesces refresh calls on this client. Match only the returned
  // token so an abandoned refresh can never block a separate password login.
  let rotated: { token: string; original: string | null } | null = null;
  let revokedUser: CleanupSnapshot | null = null;
  let retry: RefreshAttempt | null = null;
  let retryExpiry: ReturnType<typeof setTimeout> | undefined;

  function isRetryableStatus(status: number) {
    // The installed SDK retries these infrastructure statuses without reading the body.
    return (status >= 500 && status <= 504) || (status >= 520 && status <= 530);
  }

  function clearRetry() {
    clearTimeout(retryExpiry);
    retryExpiry = undefined;
    retry = null;
  }

  function allowRetry(attempt: RefreshAttempt) {
    const remaining = attempt.retryUntil - Date.now();
    if (remaining <= 0) return;
    retry = attempt;
    retryExpiry = setTimeout(clearRetry, remaining);
  }

  async function captureRefresh(body: string): Promise<RefreshAttempt> {
    // AuthClient's automatic backoff is bounded to one 30-second tick.
    const retryUntil = Date.now() + 30_000;
    const raw = await storage.getItem(sessionKey);
    const priorVerifier = await storage.getItem(verifierKey);
    let matches = false;
    try {
      const token = JSON.parse(body)?.refresh_token;
      matches = Boolean(raw && typeof token === 'string' && token && JSON.parse(raw)?.refresh_token === token);
    } catch { /* No authority to delete a credential we cannot identify. */ }
    return { body, snapshot: { raw: matches ? raw : null, verifier: priorVerifier }, retryUntil };
  }

  async function sendOtherRequest(input: RequestInfo | URL, init?: RequestInit) {
    if (init?.method !== 'GET' || !/\/auth\/v1\/user(?:\?|$)/.test(String(input))) return send(input, init);
    const raw = await storage.getItem(sessionKey);
    const token = storedAccessToken(raw);
    const matches = token && new Headers(init.headers).get('Authorization') === `Bearer ${token}`;
    const priorVerifier = matches ? await storage.getItem(verifierKey) : null;
    const response = await send(input, init);
    if (!response.ok && !isRetryableStatus(response.status)) {
      try {
        const error = await response.clone().json();
        const version = response.headers.get('X-Supabase-Api-Version');
        const versionDate = version && /^\d{4}-\d{2}-\d{2}$/.test(version) ? Date.parse(`${version}T00:00:00Z`) : 0;
        const code = versionDate >= Date.UTC(2024, 0, 1) && typeof error?.code === 'string'
          ? error.code : error?.error_code;
        // A session read or refresh may have picked up another login during
        // getUser(). Clean up only the credential this request submitted.
        if (code === 'session_not_found') {
          revokedUser = { raw: matches ? raw : null, verifier: priorVerifier };
        }
      } catch { /* Let AuthClient handle the original response. */ }
    }
    return response;
  }

  // Supabase coalesces refreshes per client. Its final read after a rejection
  // can already see a *different* expired login. Bind cleanup to the submitted
  // refresh token before the network call, not whichever record it reads last.
  const guardedFetch: typeof fetch = async (input, init) => {
    if (init?.method !== 'POST' || typeof init.body !== 'string' ||
        !/[?&]grant_type=refresh_token(?:&|$)/.test(String(input))) return sendOtherRequest(input, init);
    const original = retry?.body === init.body && Date.now() < retry.retryUntil ? retry : null;
    clearRetry();
    failedRefresh = null;
    rotated = null;
    const attempt = original ?? await captureRefresh(init.body);
    try {
      const response = await send(input, init);
      if (isRetryableStatus(response.status)) {
        allowRetry(attempt);
      } else if (!response.ok) {
        failedRefresh = attempt.snapshot;
      } else {
        // The SDK checks storage before saving, but another tab can sign out
        // between that check and setItem. Even an opaque token is a refresh.
        const session = await response.clone().json();
        if (typeof session?.access_token !== 'string' || !session.access_token) throw staleWrite();
        rotated = { token: session.access_token, original: attempt.snapshot.raw };
      }
      return response;
    } catch (error) {
      allowRetry(attempt);
      throw error;
    }
  };
  function sessionId(raw: string | null): string | null {
    try {
      const session: Session | null = raw === null ? null : JSON.parse(raw);
      return session ? localSessionId(session) : null;
    } catch {
      return null;
    }
  }
  return {
    ...storage,
    fetch: guardedFetch,
    async getItem(key: string) {
      let raw = await storage.getItem(key);
      if (key !== sessionKey) return raw;
      let visible = raw && minimizeStoredSession(raw);
      if (visible && visible !== raw) {
        // Older versions kept the entire reply. Upgrade just that value under
        // the credential lock. Keep the exact durable bytes for refresh and
        // removal even when the write failed or a different login won.
        const prior = raw;
        const changed = await storage.setIfCurrent(key, visible, (value) => value === prior).catch(() => false);
        if (changed) raw = visible;
        else {
          raw = await storage.getItem(key);
          visible = raw && minimizeStoredSession(raw);
        }
      }
      lastRead = raw;
      const id = sessionId(raw);
      if (id) observed.add(id);
      return visible;
    },
    async setItem(key: string, value: string) {
      if (key === sessionKey) value = minimizeStoredSession(value);
      const id = key === sessionKey ? sessionId(value) : null;
      let committed = value;
      if (key === sessionKey && rotated && storedAccessToken(value) === rotated.token) {
        const { original } = rotated;
        rotated = null;
        committed = withPasswordRecovery(value, storedPasswordRecovery(original));
        if (!original || !await storage.setIfCurrent(key, committed, (raw) => matchesSessionSnapshot(raw, original))) throw staleWrite();
      } else if (id && observed.has(id)) {
        // Other updates (e.g. MFA) must still belong to the current login.
        if (!await storage.setIfCurrent(key, (raw) => {
          committed = withPasswordRecovery(value, storedPasswordRecovery(raw));
          return committed;
        }, (raw) => sessionId(raw) === id)) throw staleWrite();
      } else await storage.setItem(key, value);
      if (key === sessionKey) lastRead = committed;
    },
    async removeItem(key: string) {
      // _removeSession asks for all three keys in order. Only the session
      // cleanup has a snapshot of the old verifier. The app explicitly
      // consumes or retires its own links and native OAuth attempts.
      if (key === userKey || key === verifierKey) return;
      if (key !== sessionKey) return storage.removeItem(key);
      const attempt = revokedUser ?? failedRefresh;
      const expected = attempt ? attempt.raw : lastRead;
      revokedUser = null;
      failedRefresh = null;
      clearRetry();
      lastRead = null;
      if (expected === null) return;
      await storage.updateIfCurrent(key, (raw) => matchesSessionSnapshot(raw, expected),
        [...browserExit, [key, null], [verifierKey, null], [userKey, null]],
        attempt ? [[verifierKey, attempt.verifier]] : []);
    },
  };
}
