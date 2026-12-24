import type { AuthResponse } from '@supabase/supabase-js';
import { toByteArray } from 'base64-js';

type Session = { access_token: string; user: { id: string } };
export type AuthStorageEntry = readonly [key: string, value: string | null];
export type AuthStorageUpdates = readonly AuthStorageEntry[] |
  ((current: string | null) => readonly AuthStorageEntry[]);
export type AuthStorageValue = string | ((current: string | null) => string);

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

export function createAuthCommandQueue(exclusive: <T>(command: () => Promise<T>) => Promise<T> = (command) => command()) {
  let pending = Promise.resolve();
  return function run<T>(command: () => Promise<T>) {
    const result = pending.then(() => exclusive(command));
    pending = result.then(() => {}, () => {});
    return result;
  };
}

type LocalStorage = {
  readSessionSnapshot?(key: string, relatedKey: string): { session: string | null; recovery: string | null } | null;
  getItem(key: string): Promise<string | null>;
  setItem(key: string, value: string): Promise<void>;
  removeItem(key: string): Promise<void>;
  updateIfCurrent(key: string, matches: (raw: string | null) => boolean,
    updates: AuthStorageUpdates, expected?: readonly AuthStorageEntry[], onCommit?: () => void): Promise<boolean>;
  setIfCurrent(key: string, value: AuthStorageValue, matches: (raw: string | null) => boolean): Promise<boolean>;
  removeIfCurrent(key: string, matches: (raw: string | null) => boolean, related: readonly string[], onCommit?: () => void): Promise<boolean>;
};

type AuthReturn = {
  claim: string;
  previousLogin: string | null;
  verifier?: string;
  recovering: boolean;
  acceptToken?: (token: string) => void;
  password?: PasswordSignIn;
  registration?: () => boolean;
};

export type PasswordSignIn = { signal: AbortSignal; accepted: () => void };
// A native HTTP request lives only as long as this process. The keystore's
// conditional update rechecks the claim before publishing the active pointer.
const nativeReturns = new WeakMap<LocalStorage['removeIfCurrent'], AuthReturn>();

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

// Store the pending flag in the credential record. Publishing the native
// pointer or the web storage value makes both visible in the same write.
const recoveryField = 'mintea_password_recovery';
export function storedPasswordRecovery(raw: string | null): boolean {
  try {
    return JSON.parse(raw ?? 'null')?.[recoveryField] === true;
  } catch {
    return false;
  }
}

export function withPasswordRecovery(value: string, recovering: boolean): string {
  if (storedPasswordRecovery(value) === recovering) return value;
  const credential = JSON.parse(value);
  if (recovering) credential[recoveryField] = true;
  else delete credential[recoveryField];
  return JSON.stringify(credential);
}

export function completeStoredPasswordRecovery(
  storage: Pick<LocalStorage, 'setIfCurrent'>, key: string, expected: Session, isCurrent: () => boolean,
) {
  return storage.setIfCurrent(key, (raw) => withPasswordRecovery(raw ?? '', false),
    (raw) => isCurrent() && matchesStoredSession(raw, expected));
}

/** A retryable auth error can leave a session on disk. Forget only the attempted session. */
export async function forgetLocalSession(
  storage: Pick<LocalStorage, 'removeIfCurrent'>, key: string, expected: Session | null,
  related: readonly string[] = [], isCurrent: () => boolean = () => true, onCommit?: () => void,
) {
  // Re-read under the same storage lock as credential and verifier writes.
  // Native storage's public read can mask a failed durable deletion.
  let accessToken: string | null = null;
  const browser = 'readSessionSnapshot' in storage;
  const removed = await storage.removeIfCurrent(key, (raw) => {
    if (!isCurrent() || !matchesStoredSession(raw, expected)) return false;
    if (!browser) nativeReturns.delete(storage.removeIfCurrent);
    accessToken = storedAccessToken(raw);
    return true;
  }, [`${key}-code-verifier`, ...(browser ? [webExchangeKey(key)] : []), ...related], onCommit);
  return removed ? { accessToken } : null;
}

export const webExchangeKey = (sessionKey: string) => `${sessionKey}-pending-return`;

/** Stop a stalled callback before the SDK can install a late reply. */
async function sendAuthRequest(send: typeof fetch, input: RequestInfo | URL, init: RequestInit) {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const cancel = () => controller.abort();
  const stopped = new Promise<never>((_, reject) => {
    controller.signal.addEventListener('abort', () => reject(new Error(init.signal?.aborted
      ? 'Sign-in was canceled.' : 'Sign-in took too long. Try again.')), { once: true });
    timer = setTimeout(cancel, 20_000);
  });
  if (init.signal?.aborted) cancel();
  else init.signal?.addEventListener('abort', cancel, { once: true });
  async function read() {
    if (controller.signal.aborted) throw new Error('Sign-in was canceled.');
    const response = await send(input, { ...init, signal: controller.signal });
    // Fetch can resolve on headers alone. Include the auth response body in
    // the deadline as the SDK needs the complete JSON to finish startup.
    if (!controller.signal.aborted) await response.clone().text();
    return response;
  }
  try {
    // Some native transports keep running after abort. The late response
    // cannot pass this point and create a credential write.
    return await Promise.race([stopped, read()]);
  } finally {
    clearTimeout(timer);
    init.signal?.removeEventListener('abort', cancel);
  }
}

/** Give the SDK its own view of shared storage, separate from app reads and sign-out. */
export function guardSessionWrites<T extends LocalStorage>(storage: T, sessionKey: string,
  staleWrite: () => Error, send: typeof fetch = globalThis.fetch, requirePasswordAttempt = false) {
  type CleanupSnapshot = { raw: string | null; verifier: string | null };
  type RefreshAttempt = { body: string; snapshot: CleanupSnapshot; retryUntil: number; returning?: AuthReturn };
  type TokenLink = { accessToken: string; attempt?: AuthReturn };
  const observed = new Set<string>();
  const verifierKey = sessionKey + '-code-verifier';
  const userKey = sessionKey + '-user';
  const browser = 'readSessionSnapshot' in storage;
  const returnKey = webExchangeKey(sessionKey);
  const returns = new Map<string, AuthReturn>();
  const recoveryCodes = new Set<string>();
  const tokenLinks = new Map<string, TokenLink>();
  const browserExit: AuthStorageEntry[] = browser ? [[returnKey, null]] : [];
  let lastRead: string | null = null;
  let verifier: string | null = null;
  let failedRefresh: CleanupSnapshot | null = null;
  // Supabase coalesces refresh calls on this client. Match only the returned
  // token so an abandoned refresh can never block a separate password login.
  let rotated: { token: string; original: string | null; returning?: AuthReturn } | null = null;
  let revokedUser: CleanupSnapshot | null = null;
  let retry: RefreshAttempt | null = null;
  let retryExpiry: ReturnType<typeof setTimeout> | undefined;
  let requestingPassword: PasswordSignIn | undefined;
  type Registration = { attempt?: AuthReturn; priorVerifier?: string | null; preparing?: boolean; sent?: boolean };
  let registration: Registration | undefined;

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
    let token: unknown;
    try { token = JSON.parse(body)?.refresh_token; }
    catch { /* No authority to save or delete a credential we cannot identify. */ }
    // Capture the claim before awaiting storage. A retry or a late response
    // must never inherit a newer return's authority to install a login.
    const returning = typeof token === 'string' ? tokenLinks.get(token)?.attempt : undefined;
    const raw = await storage.getItem(sessionKey);
    const priorVerifier = await storage.getItem(verifierKey);
    let matches = false;
    try {
      matches = Boolean(raw && typeof token === 'string' && token && JSON.parse(raw)?.refresh_token === token);
    } catch { /* No authority to delete a credential we cannot identify. */ }
    return { body, snapshot: { raw: matches ? raw : null, verifier: priorVerifier }, retryUntil, returning };
  }

  async function sendOtherRequest(input: RequestInfo | URL, init?: RequestInit) {
    if (init?.method !== 'GET' || !/\/auth\/v1\/user(?:\?|$)/.test(String(input))) return send(input, init);
    const raw = await storage.getItem(sessionKey);
    const token = storedAccessToken(raw);
    const matches = token && new Headers(init.headers).get('Authorization') === `Bearer ${token}`;
    const priorVerifier = matches ? await storage.getItem(verifierKey) : null;
    const response = await sendAuthRequest(send, input, init);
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

  async function removeVerifier(expected: string | null) {
    if (expected !== null) await storage.removeIfCurrent(verifierKey, (raw) => raw === expected, []);
  }

  async function beginReturn(recovering: boolean, expectedVerifier?: string, password?: PasswordSignIn,
    registering?: () => boolean): Promise<AuthReturn> {
    const attempt: AuthReturn = { claim: '', previousLogin: null, verifier: expectedVerifier, recovering, password, registration: registering };
    const mayStart = (raw: string | null) => registering ? raw === null && registering()
      : !password || (raw === null && !password.signal.aborted);
    if (password?.signal.aborted) throw staleWrite();
    if (!browser) {
      nativeReturns.set(storage.removeIfCurrent, attempt);
      const raw = await storage.getItem(sessionKey);
      if (nativeReturns.get(storage.removeIfCurrent) !== attempt) throw staleWrite();
      if (!mayStart(raw)) {
        await retireReturn(attempt, false);
        throw staleWrite();
      }
      attempt.previousLogin = loginId(raw);
      return attempt;
    }

    attempt.claim = globalThis.crypto?.randomUUID?.() ?? `${Date.now()}:${Math.random()}`;
    const claimed = await storage.updateIfCurrent(sessionKey, (raw) => {
      if (!mayStart(raw)) return false;
      attempt.previousLogin = loginId(raw);
      return true;
    }, [[returnKey, attempt.claim]], expectedVerifier ? [[verifierKey, expectedVerifier]] : []);
    if (!claimed) throw staleWrite();
    return attempt;
  }

  async function retireReturn(attempt: AuthReturn, cleanVerifier: boolean) {
    if (!browser) {
      if (nativeReturns.get(storage.removeIfCurrent) !== attempt) return;
      nativeReturns.delete(storage.removeIfCurrent);
      if (cleanVerifier && attempt.verifier) await removeVerifier(attempt.verifier);
      return;
    }
    const ownsClaim = (raw: string | null) => raw === attempt.claim;
    try {
      if (cleanVerifier && attempt.verifier) {
        await storage.updateIfCurrent(returnKey, ownsClaim, [[verifierKey, null]], [[verifierKey, attempt.verifier]]);
      }
    } finally {
      await storage.removeIfCurrent(returnKey, ownsClaim, []);
    }
  }

  function mayRegister(attempt: AuthReturn, raw: string | null) {
    return raw === null && Boolean(attempt.registration?.()) &&
      (browser || nativeReturns.get(storage.removeIfCurrent) === attempt);
  }

  async function sendSignIn(input: RequestInfo | URL, init: RequestInit, kind: 'pkce' | 'password' | 'signup', password?: PasswordSignIn) {
    let submittedVerifier: string | undefined;
    let recovering = false;
    // Match the verifier in the SDK's actual request. Its prior storage read
    // can already be stale by the time fetch starts.
    if (kind === 'pkce') {
      const raw = await storage.getItem(verifierKey);
      const savedVerifier = raw && JSON.parse(raw);
      const [codeVerifier, redirectType] = typeof savedVerifier === 'string' ? savedVerifier.split('/') : [];
      const request = JSON.parse(String(init.body));
      if (!raw || !codeVerifier || codeVerifier !== request.code_verifier) throw staleWrite();
      submittedVerifier = raw;
      recovering = redirectType === 'recovery' || recoveryCodes.has(request.auth_code);
    }

    const signup = kind === 'signup' ? registration : undefined;
    if (kind === 'signup' && (!signup?.attempt?.verifier || signup.sent)) throw staleWrite();
    const attempt = signup?.attempt ?? await beginReturn(recovering, submittedVerifier, password);

    let response: Response | undefined;
    let expectsSave = false;
    try {
      if (signup) {
        signup.sent = true;
        // The SDK has awaited PKCE generation. An intervening login, logout
        // or email link must invalidate this request, even if storage is empty again.
        const expected: AuthStorageEntry[] = browser ? [[returnKey, attempt.claim]] : [];
        if (attempt.verifier) expected.push([verifierKey, attempt.verifier]);
        if (!await storage.updateIfCurrent(sessionKey, (raw) => mayRegister(attempt, raw), [], expected)) throw staleWrite();
      }
      response = await sendAuthRequest(send, input, password ? { ...init, signal: password.signal } : init);
      if (response.ok) {
        const data = await response.clone().json();
        if (typeof data?.access_token === 'string' && data.access_token && data.refresh_token && data.expires_in &&
            (kind === 'signup' || data.user || typeof data.id === 'string')) {
          returns.set(data.access_token, attempt);
          expectsSave = true;
        }
      }
      return response;
    } finally {
      if (!expectsSave) {
        try {
          if (!response?.ok && signup && attempt.verifier) await removeVerifier(attempt.verifier);
        } finally {
          // The SDK requests unconditional verifier deletion on failure.
          // Remove only the verifier owned by this attempt.
          // A confirmation email still needs its verifier on this device.
          await retireReturn(attempt, kind !== 'signup');
        }
      }
    }
  }

  async function sendRecoveryRequest(input: RequestInfo | URL, init: RequestInit) {
    const expected = verifier;
    let response: Response | undefined;
    try {
      response = await sendAuthRequest(send, input, init);
      return response;
    } finally {
      if (!response?.ok) await removeVerifier(expected);
    }
  }

  async function saveReturn(value: string, token: string, attempt: AuthReturn) {
    const expected: AuthStorageEntry[] = attempt.verifier ? [[verifierKey, attempt.verifier]] : [];
    const updates: AuthStorageEntry[] = [];
    const isCurrent = (raw: string | null) => attempt.registration ? mayRegister(attempt, raw) : !attempt.password?.signal.aborted &&
      (attempt.password ? raw === null : loginId(raw) === attempt.previousLogin) &&
      (browser || nativeReturns.get(storage.removeIfCurrent) === attempt);
    if (browser) {
      expected.push([returnKey, attempt.claim]);
      updates.unshift([returnKey, null]);
      if (attempt.verifier) updates.unshift([verifierKey, null]);
    }
    const { acceptToken } = attempt;
    // A startup read can see the published credential before cleanup finishes.
    const onCommit = (attempt.password || attempt.registration || acceptToken) ? () => {
      attempt.password?.accepted();
      acceptToken?.(token);
    } : undefined;
    let committed = value;
    try {
      const installedLogin = loginId(value);
      const saved = await storage.updateIfCurrent(sessionKey, isCurrent, (raw) => {
        committed = withPasswordRecovery(value, attempt.recovering ||
          (installedLogin === loginId(raw) && storedPasswordRecovery(raw)));
        return [...updates, [sessionKey, committed]];
      }, expected, onCommit);
      if (!saved) throw staleWrite();
    } catch (error) {
      await retireReturn(attempt, Boolean(attempt.registration));
      throw error;
    }
    if (!browser) {
      // The session is already durable. A cleanup failure cannot undo it.
      await retireReturn(attempt, true).catch(() => {});
    }
    return committed;
  }

  // Supabase coalesces refreshes per client. Its final read after a rejection
  // can already see a *different* expired login. Bind cleanup to the submitted
  // refresh token before the network call, not whichever record it reads last.
  const guardedFetch: typeof fetch = async (input, init) => {
    if (init?.method === 'POST') {
      const url = String(input);
      const grant = /\/auth\/v1\/token\?.*\bgrant_type=(pkce|password)(?:&|$)/.exec(url)?.[1];
      if (grant === 'password') {
        if (requirePasswordAttempt && !requestingPassword) throw staleWrite();
        return sendSignIn(input, init, grant, requestingPassword);
      }
      if (grant === 'pkce') return sendSignIn(input, init, grant);
      if (/\/auth\/v1\/signup(?:\?|$)/.test(url)) return sendSignIn(input, init, 'signup');
      if (/\/auth\/v1\/recover(?:\?|$)/.test(url)) return sendRecoveryRequest(input, init);
    }

    if (init?.method !== 'POST' || typeof init.body !== 'string' ||
        !/[?&]grant_type=refresh_token(?:&|$)/.test(String(input))) return sendOtherRequest(input, init);
    const original = retry?.body === init.body && Date.now() < retry.retryUntil ? retry : null;
    clearRetry();
    failedRefresh = null;
    rotated = null;
    const attempt = original ?? await captureRefresh(init.body);
    try {
      const response = await sendAuthRequest(send, input, init);
      if (isRetryableStatus(response.status)) {
        allowRetry(attempt);
      } else if (!response.ok) {
        failedRefresh = attempt.snapshot;
      } else {
        // The SDK checks storage before saving, but another tab can sign out
        // between that check and setItem. Even an opaque token is a refresh.
        const session = await response.clone().json();
        if (typeof session?.access_token !== 'string' || !session.access_token) throw staleWrite();
        rotated = { token: session.access_token, original: attempt.snapshot.raw, returning: attempt.returning };
      }
      return response;
    } catch (error) {
      allowRetry(attempt);
      throw error;
    }
  };
  function loginId(raw: string | null): string | null {
    try {
      const session: Session | null = raw === null ? null : JSON.parse(raw);
      return session ? localSessionId(session) ?? storedAccessToken(raw) : null;
    } catch {
      return null;
    }
  }
  return {
    ...storage,
    fetch: guardedFetch,
    withPasswordSignIn<T>(attempt: PasswordSignIn, signIn: () => Promise<T>): Promise<T> {
      // AuthClient 2.110.9 invokes fetch synchronously for the password grant.
      // Capture its owner for that call alone. Unscoped production calls fail closed.
      const previous = requestingPassword;
      requestingPassword = attempt;
      try { return signIn(); }
      finally { requestingPassword = previous; }
    },
    async withRegistration<T>(current: () => boolean, signUp: () => Promise<T>): Promise<T> {
      if (registration || !current()) throw staleWrite();
      const signup: Registration = {};
      if (storage.readSessionSnapshot) {
        // A reset or OAuth request can start as we wait for the storage lock.
        const snapshot = storage.readSessionSnapshot(sessionKey, verifierKey);
        if (!snapshot || snapshot.session !== null) throw staleWrite();
        signup.priorVerifier = snapshot.recovery;
      }
      registration = signup;
      try {
        signup.attempt = await beginReturn(false, undefined, undefined, current);
        if (!current()) throw staleWrite();
        // The pinned SDK starts writing its verifier synchronously, then
        // awaits that write and derives the challenge before calling fetch.
        signup.preparing = true;
        let response: Promise<T>;
        try { response = signUp(); }
        finally { signup.preparing = false; }
        return await response;
      } finally {
        registration = undefined;
        if (signup.attempt && !signup.sent) await retireReturn(signup.attempt, true);
      }
    },
    async withRecoveryCode<T>(code: string, exchange: () => Promise<T>): Promise<T> {
      if (recoveryCodes.has(code)) throw staleWrite();
      recoveryCodes.add(code);
      try { return await exchange(); }
      finally { recoveryCodes.delete(code); }
    },
    async withTokenReturn(accessToken: string, refreshToken: string, install: () => Promise<AuthResponse>,
      { recovering = false, onAcceptedAccessToken }: {
        recovering?: boolean; onAcceptedAccessToken?: (token: string) => void;
      } = {}): Promise<AuthResponse> {
      // A native token link can install its original access token or the token
      // the SDK obtains by refreshing the link's credentials.
      if (tokenLinks.has(refreshToken) || Array.from(tokenLinks.values()).some((link) => link.accessToken === accessToken)) {
        throw staleWrite();
      }
      const link: TokenLink = { accessToken };
      tokenLinks.set(refreshToken, link);
      try {
        const attempt = link.attempt = await beginReturn(recovering);
        let acceptedToken: string | undefined;
        attempt.acceptToken = (token) => {
          acceptedToken = token;
          onAcceptedAccessToken?.(token);
        };
        returns.set(accessToken, attempt);
        const result = await install();
        // The SDK can share a different in-flight refresh with setSession.
        // Only report success for the session committed by this return.
        if (!result.error && (!acceptedToken || result.data.session?.access_token !== acceptedToken)) throw staleWrite();
        return result;
      } finally {
        tokenLinks.delete(refreshToken);
        const { attempt } = link;
        if (attempt) {
          if (returns.get(accessToken) === attempt) returns.delete(accessToken);
          if (rotated?.returning === attempt) rotated = null;
          if (retry?.returning === attempt) clearRetry();
          await retireReturn(attempt, false);
        }
      }
    },
    async getItem(key: string) {
      const raw = await storage.getItem(key);
      if (key === sessionKey) {
        lastRead = raw;
        const id = loginId(raw);
        if (id) observed.add(id);
      }
      return raw;
    },
    async setItem(key: string, value: string) {
      if (key === verifierKey && registration?.preparing && registration.attempt) {
        const attempt = registration.attempt;
        const expected: AuthStorageEntry[] = browser ? [[returnKey, attempt.claim]] : [];
        if (registration.priorVerifier !== undefined) expected.push([key, registration.priorVerifier]);
        if (!await storage.updateIfCurrent(sessionKey, (raw) => mayRegister(attempt, raw), [[key, value]], expected)) throw staleWrite();
        attempt.verifier = value;
        return;
      }
      if (key === verifierKey && !browser) {
        const pending = nativeReturns.get(storage.removeIfCurrent);
        if (pending?.verifier || pending?.registration) nativeReturns.delete(storage.removeIfCurrent);
      }
      const id = key === sessionKey ? loginId(value) : null;
      const token = key === sessionKey ? storedAccessToken(value) : null;
      const rotation = token && rotated?.token === token ? rotated : null;
      if (rotation) rotated = null;
      const returning = rotation?.returning ?? (token ? returns.get(token) : undefined);
      let committed = value;
      function preserveRecovery(raw: string | null) {
        committed = withPasswordRecovery(value, storedPasswordRecovery(raw));
        return committed;
      }
      if (returning && token) {
        if (returns.get(token) === returning) returns.delete(token);
        committed = await saveReturn(value, token, returning);
        // Browser initialization saves the callback twice. Its second write
        // must still match the login that was just committed.
        if (id) observed.add(id);
      } else if (rotation) {
        const { original } = rotation;
        // The password can be verified as a refresh is in flight. Carry the
        // current flag forward only if the credential itself still matches.
        const unchanged = (raw: string | null) => raw !== null && original !== null &&
          withPasswordRecovery(raw, false) === withPasswordRecovery(original, false);
        if (!original || !await storage.setIfCurrent(key, preserveRecovery, unchanged)) throw staleWrite();
      } else if (id && observed.has(id)) {
        // Other updates (e.g. MFA) must still belong to the current login.
        if (!await storage.setIfCurrent(key, preserveRecovery, (raw) => loginId(raw) === id)) throw staleWrite();
      } else {
        if (key === sessionKey) committed = withPasswordRecovery(value, false);
        await storage.setItem(key, committed);
      }
      if (key === sessionKey) lastRead = committed;
      if (key === verifierKey) verifier = value;
    },
    async removeItem(key: string) {
      // _removeSession asks for all three keys in order. Only the first call
      // can delete the group. Never repeat its cleanup against a newer flow.
      // Verifier deletion is scoped to the originating HTTP request or
      // included in an atomic session removal. SDK callbacks are unscoped.
      if (key === userKey || key === verifierKey) return;
      if (key !== sessionKey) return storage.removeItem(key);
      const attempt = revokedUser ?? failedRefresh;
      const expected = attempt ? attempt.raw : lastRead;
      revokedUser = null;
      failedRefresh = null;
      clearRetry();
      lastRead = null;
      verifier = null;
      if (expected === null) return;
      await storage.updateIfCurrent(key, (raw) => {
        if (raw !== expected) return false;
        if (!browser) nativeReturns.delete(storage.removeIfCurrent);
        return true;
      },
        [...browserExit, [key, null], [verifierKey, null], [userKey, null]],
        attempt ? [[verifierKey, attempt.verifier]] : []);
    },
  };
}
