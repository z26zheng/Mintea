import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { ReactNode } from 'react';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import { Platform } from 'react-native';
import { AuthClient, type AuthChangeEvent, type Session } from '@supabase/supabase-js';
import {
  getDeviceTimeZone,
  parseAuthLink,
  type MinteaClient,
} from '@mintea/core';

import { initialWebExchange, sessionDataClient, supabase } from './supabase';
import { authSessionKey, nativeExitWarning, sdkSessionStorage, sessionStorage } from './sessionStorage';
import {
  browserExitWarning,
  completeStoredPasswordRecovery,
  createAuthSessionBoundary,
  forgetLocalSession,
  localSessionId,
  matchesStoredSession,
  storedPasswordRecovery,
  withPasswordRecovery,
  type PasswordSignIn,
} from './authSession';
import { revokeCurrentDeviceSession, type SignInStatus } from './authFlow';
import { commitSessionExit } from './commitSessionExit';
import { applySessionEvent, initialSessionState, interruptedExit, interruptedSwitch, observeBrowserSession, rememberExit, storedIdentity } from './sessionState';

export type SignUpResult =
  /** Supabase returned a session — email confirmation is off, user is in. */
  | { status: 'signed-in' }
  /** No session yet; the user must click the link in their inbox. */
  | { status: 'confirmation-required' };

type Exit = { status: SignInStatus; pending: boolean };

type AuthState = {
  client: MinteaClient;
  session: Session | null;
  sessionVersion: number;
  signOutStatus: SignInStatus | null;
  exit: Exit | null;
  /** True until the persisted session has been read from storage. */
  isLoading: boolean;
  /**
   * Set when the user arrived through a password-reset link. Supabase creates a
   * real session for recovery, so without this flag they'd land on the
   * dashboard and never be asked for a new password.
   */
  isRecoveringPassword: boolean;
  isUpdatingPassword: boolean;
  /**
   * Why the last email or OAuth link failed, if it did. Set from outside any
   * screen — the link can arrive while the app shows anything at all — so the
   * sign-in screen reads it rather than being handed it.
   */
  linkError: string | null;
  clearLinkError: () => void;
  signIn: (email: string, password: string, attempt: PasswordSignIn) => Promise<void>;
  signUp: (email: string, password: string, onForm: () => boolean) => Promise<SignUpResult>;
  signInWithGoogle: () => Promise<void>;
  signOut: (status?: SignInStatus) => Promise<void>;
  requestPasswordReset: (email: string) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
};

const AuthContext = createContext<AuthState | null>(null);

/**
 * Returns an absolute callback URL for the deployment that initiated auth.
 *
 * Expo's web implementation can omit the trailing slash for `/`. Supabase's
 * redirect allow-list treats a bare origin and `/**` as different patterns,
 * so preview OAuth would otherwise fall back to the production Site URL.
 */
function authRedirectUrl(path: string): string {
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return new URL(path, `${window.location.origin}/`).toString();
  }

  return Linking.createURL(path);
}

/**
 * The scheme this build answers to. Links using anything else are not ours and
 * are ignored — see `parseAuthLink`.
 */
const APP_SCHEME = Constants.expoConfig?.scheme;

export function AuthProvider({
  client,
  children,
}: {
  client: MinteaClient;
  children: ReactNode;
}) {
  const boundary = useMemo(() => createAuthSessionBoundary<Session>(localSessionId), []);
  const [{ sessionState, dataScope, isRecoveringPassword }, publishSession] = useState(() => ({
    sessionState: initialSessionState,
    dataScope: boundary.snapshot().scope,
    isRecoveringPassword: false,
  }));
  const [exit, setExit] = useState<Exit | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [checkingLaunch, setCheckingLaunch] = useState(Platform.OS !== 'web' || Boolean(initialWebExchange));
  const [linkError, setLinkError] = useState<string | null>(null);
  const passwordWrite = useRef<object | null>(null);
  const [passwordWriteScope, setPasswordWriteScope] = useState<object | null>(null);
  const exitInProgress = useRef<object | null>(null);
  const committedExit = useRef<((status?: SignInStatus) => void) | null>(null);
  const committedRecoveryRefresh = useRef<((next: Session, raw: string) => void) | null>(null);
  const dataClient = useMemo(() => sessionDataClient(client, () => boundary.accessToken(dataScope, async () => {
    function checkExit() {
      const { session } = boundary.snapshot();
      if (exitInProgress.current === dataScope || (session && nativeExitWarning?.matches(localSessionId(session)))) {
        throw new Error('Your session changed. Try again.');
      }
    }
    checkExit();
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
    if (data.session && Platform.OS === 'web') {
      // Check durable recovery even before this tab receives its notification.
      const raw = await sessionStorage.getItem(authSessionKey);
      const login = localSessionId(data.session);
      if (storedIdentity(() => raw)?.access_token !== data.session.access_token || storedPasswordRecovery(raw) ||
          interruptedExit(authSessionKey, login) || browserExitWarning(window, authSessionKey, login)?.read()) {
        throw new Error('Your session changed. Try again.');
      }
    }
    // An interrupted native exit can leave a readable credential while the
    // workspace is covered. Do not let a waiting request use that credential.
    checkExit();
    return data.session;
  })), [boundary, client, dataScope]);

  /**
   * URLs already handled. A cold start delivers the launch URL through
   * `getInitialURL` *and*, on some Android versions, through the listener; a
   * PKCE code is single-use, so the second attempt would fail and clear a
   * session that had just been established.
   */
  const handledLinks = useRef(new Set<string>());

  const handleAuthLink = useCallback(
    async (url: string | null) => {
      if (!url || handledLinks.current.has(url)) return;

      const scheme = Array.isArray(APP_SCHEME) ? APP_SCHEME[0] : APP_SCHEME;
      if (!scheme) return;

      const link = parseAuthLink(url, { scheme });
      if (link.kind === 'none') return;

      handledLinks.current.add(url);

      if (link.kind === 'error') {
        setLinkError(link.message);
        setIsLoading(false);
        return;
      }

      const { scope: startedScope } = boundary.snapshot();
      try {
        const { error } = link.kind === 'code'
          ? await sdkSessionStorage.withCodeReturn(link.code, link.isRecovery, () => client.auth.exchangeCodeForSession(link.code))
          : await sdkSessionStorage.withTokenReturn(link.accessToken, link.refreshToken, () => client.auth.setSession({
            access_token: link.accessToken,
            refresh_token: link.refreshToken,
          }), { recovering: link.isRecovery });
        if (error) throw error;
        setLinkError(null);
      } catch (error) {
        if (boundary.snapshot().scope !== startedScope) return;
        setLinkError(error instanceof Error ? friendlyAuthError(error.message) : 'Could not check this sign-in link.');
        setIsLoading(false);
      }
    },
    [boundary, client],
  );

  useEffect(() => {
    let active = true;
    if (Platform.OS === 'web') {
      void initialWebExchange?.then((error) => {
        if (!active) return;
        setLinkError(error);
        setCheckingLaunch(false);
      });
      return () => { active = false; };
    }

    let waitingForUrl = true;
    const pending = new Map<string, Promise<void>>();
    function receive(url: string) {
      const inFlight = pending.get(url);
      if (inFlight) return inFlight;
      const task = handleAuthLink(url).finally(() => pending.delete(url));
      pending.set(url, task);
      return task;
    }
    // Android can deliver the same launch twice. Wait for the first exchange
    // before letting INITIAL_SESSION expose a previously saved account.
    const subscription = Linking.addEventListener('url', ({ url }) => {
      void receive(url);
    });
    function finishLaunch() {
      waitingForUrl = false;
      void Promise.allSettled([...pending.values()]).then(() => {
        if (active) setCheckingLaunch(false);
      });
    }
    // A stalled OS lookup must not prevent a normal launch. Ignore its late
    // result after we have allowed someone to sign in.
    const timer = setTimeout(finishLaunch, 4_000);
    void Linking.getInitialURL().then((url) => {
      if (active && waitingForUrl && url) void receive(url);
    }).catch(() => {
      if (active && waitingForUrl) setLinkError('Could not read the sign-in link. Try opening it again.');
    }).finally(() => {
      clearTimeout(timer);
      if (active && waitingForUrl) finishLaunch();
    });

    return () => {
      active = false;
      clearTimeout(timer);
      subscription.remove();
    };
  }, [handleAuthLink]);

  useEffect(() => {
    const browser = Platform.OS === 'web' && typeof window !== 'undefined' ? window : null;
    let latest = initialSessionState;
    function receive(event: AuthChangeEvent, next: Session | null, status?: SignInStatus, nativeRaw: string | null = null) {
      if (event === 'INITIAL_SESSION' && latest.hasReceivedEvent) return;
      if (event === 'SIGNED_OUT' && latest.hasReceivedEvent && !latest.session) return;
      if (next && boundary.wasRetired(next)) return;
      let raw = nativeRaw;
      if (browser) {
        try { raw = browser.localStorage.getItem(authSessionKey); }
        catch { raw = null; }
      }
      const saved = storedIdentity(() => raw);
      // A delayed notification can arrive after a different login commits.
      if (next && (next.access_token !== saved?.access_token || next.user.id !== saved.user.id)) {
        if (!latest.hasReceivedEvent) setIsLoading(false);
        return;
      }
      if (browser && !next && latest.session && matchesStoredSession(raw, latest.session)) return;
      const prior = boundary.snapshot();
      const priorId = prior.session && localSessionId(prior.session);
      const sameLogin = prior.session && next && prior.session.user.id === next.user.id &&
        (prior.session.access_token === next.access_token || (priorId && priorId === localSessionId(next)));
      const recovering = next && storedPasswordRecovery(raw);
      if (recovering && (!sameLogin || !prior.recovering)) event = 'PASSWORD_RECOVERY';
      else if (event === 'PASSWORD_RECOVERY' || (sameLogin && event === 'SIGNED_IN')) event = 'TOKEN_REFRESHED';
      const scope = boundary.record(event, next);
      if (!recovering) boundary.completeRecovery(scope);
      if (prior.session && !sameLogin && prior.scope !== scope) {
        boundary.retire(prior.session);
      }
      latest = applySessionEvent(latest, event, next, status, scope !== prior.scope);
      if (prior.scope !== scope || event === 'INITIAL_SESSION') {
        // The observer can briefly publish no session while a newer one is
        // already durable. Leave that login's interrupted exit intact.
        if (browser && !next && status) rememberExit(authSessionKey, null);
        const login = next && localSessionId(next);
        const shared = browser && browserExitWarning(browser, authSessionKey, login)?.read();
        const paused = browser ? shared || next && interruptedExit(authSessionKey, login)
          : next && nativeExitWarning?.matches(login);
        if (next && !paused) void nativeExitWarning?.clear();
        const switching = browser ? shared ? shared === 'switch-account' : interruptedSwitch(authSessionKey, login)
          : nativeExitWarning?.switching(login);
        setExit(paused ? { status: switching ? 'switch-account' : 'signed-out', pending: false } : null);
      }
      publishSession({ sessionState: latest, dataScope: scope, isRecoveringPassword: boundary.snapshot().recovering });
      setIsLoading(false);
    }

    // The subscription also restores the initial session from storage.
    let active = true;
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (browser) return receive(event, next);
      if (event === 'SIGNED_OUT' && 'confirmedAbsent' in sessionStorage) {
        // Supabase emits SIGNED_OUT even if its conditional cleanup correctly
        // skipped a replacement login. Ignore that earlier login's exit.
        const { scope } = boundary.snapshot();
        return sessionStorage.confirmedAbsent(authSessionKey).then((gone) => {
          if (active && gone && boundary.snapshot().scope === scope) receive(event, null);
        }, () => { /* A locked keystore cannot confirm an exit. */ });
      }
      // Resolve durable recovery and any interrupted exit before publishing
      // a restored native session, including one the SDK refreshed at startup.
      return Promise.all([nativeExitWarning?.ready, next ? sessionStorage.getItem(authSessionKey) : null])
        .then(([, raw]) => { if (active) receive(event, next, undefined, raw); });
    });
    committedExit.current = (status) => receive('SIGNED_OUT', null, status);
    committedRecoveryRefresh.current = (next, raw) => receive('TOKEN_REFRESHED', next, undefined, raw);
    const stop = browser && observeBrowserSession(browser, authSessionKey,
      () => latest.session,
      async () => (await client.auth.getSession()).data.session,
      (event, next) => commitSessionExit(() => receive(event, next)),
      matchesStoredSession,
      (active) => {
        const { scope } = boundary.snapshot();
        if (!browser || exitInProgress.current === scope) return;
        const status = browserExitWarning(browser, authSessionKey, localSessionId(active))?.read();
        if (status) commitSessionExit(() => setExit({ status, pending: false }));
      },
    );
    return () => {
      active = false;
      committedExit.current = null;
      committedRecoveryRefresh.current = null;
      stop?.();
      data.subscription.unsubscribe();
    };
  }, [boundary, client]);

  const value = useMemo<AuthState>(
    () => ({
      client: dataClient,
      session: sessionState.session,
      sessionVersion: sessionState.version,
      signOutStatus: sessionState.signOutStatus,
      exit,
      isLoading: isLoading || checkingLaunch,
      isRecoveringPassword,
      isUpdatingPassword: passwordWriteScope === dataScope,
      linkError,
      clearLinkError: () => setLinkError(null),

      signIn: async (email, password, attempt) => {
        const { error } = await sdkSessionStorage.withPasswordSignIn(attempt, () => client.auth.signInWithPassword({
          email: email.trim().toLowerCase(),
          password,
        }));
        if (error) throw new Error(friendlyAuthError(error.message));
      },

      signUp: async (email, password, onForm) => {
        const current = () => {
          const { scope, session } = boundary.snapshot();
          return scope === dataScope && !session && !!committedExit.current && onForm();
        };
        const { data, error } = await sdkSessionStorage.withRegistration(current, () => client.auth.signUp({
          email: email.trim().toLowerCase(),
          password,
          options: {
            emailRedirectTo: authRedirectUrl('/'),
            data: { timezone: getDeviceTimeZone() },
          },
        }));

        if (error) throw new Error(friendlyAuthError(error.message));

        return data.session
          ? { status: 'signed-in' }
          : { status: 'confirmation-required' };
      },

      /**
       * Hands off to Google and comes back with a session.
       *
       * Web only: on native this needs an in-app browser session and a deep
       * link back, which means expo-web-browser and a rebuild. The button is
       * hidden there rather than failing on tap.
       */
      signInWithGoogle: async () => {
        const { error } = await client.auth.signInWithOAuth({
          provider: 'google',
          options: {
            redirectTo: authRedirectUrl('/'),
            // Ask Google to pick an account rather than silently reusing the
            // one already signed in, which strands anyone with two accounts.
            queryParams: { prompt: 'select_account' },
          },
        });

        if (error) throw new Error(friendlyAuthError(error.message));
      },

      signOut: async (status = 'signed-out') => {
        const current = () => boundary.snapshot().scope === dataScope && !!committedExit.current;
        const changed = () => new Error('Check the current account before signing out.');
        if (!current() || !sessionState.session || exitInProgress.current === dataScope) throw changed();
        if (passwordWrite.current === dataScope) throw new Error('Wait until your password finishes saving.');
        exitInProgress.current = dataScope;
        // Remove the reviewed login under the same lock as token refreshes.
        // The SDK's ordinary signOut waits for the network before deleting
        // shared storage, which can already contain another person's login.
        const login = localSessionId(sessionState.session);
        const shared = Platform.OS === 'web' ? browserExitWarning(window, authSessionKey, login) : null;
        if (Platform.OS === 'web') rememberExit(authSessionKey, login, status === 'switch-account');
        shared?.mark(status);
        const attempt = { status, pending: true };
        setExit(attempt);
        try {
          if (nativeExitWarning) await nativeExitWarning.mark(login, status === 'switch-account');
          const removed = await forgetLocalSession(sessionStorage, authSessionKey,
            sessionState.session, [authSessionKey + '-user'], current,
            () => {
              shared?.clear();
              if (!current()) return;
              void nativeExitWarning?.clear();
              committedExit.current?.(status);
            });
          if (!removed) throw changed();
          if (removed.accessToken) void revokeCurrentDeviceSession(client, removed.accessToken);
        } catch (error) {
          if (current()) setExit((prior) => prior === attempt ? { status, pending: false } : prior);
          throw error;
        } finally {
          if (exitInProgress.current === dataScope) exitInProgress.current = null;
        }
      },

      requestPasswordReset: async (email) => {
        const { error } = await client.auth.resetPasswordForEmail(
          email.trim().toLowerCase(),
          { redirectTo: authRedirectUrl('/reset-password') },
        );
        if (error) throw new Error(friendlyAuthError(error.message));
      },

      updatePassword: async (password) => {
        const expected = sessionState.session;
        if (!expected || !isRecoveringPassword) throw new Error('Request a new password reset link.');
        const login = localSessionId(expected);
        const changed = () => new Error('Your session changed. Sign in again.');
        const sameLogin = (session: Session) => session.user.id === expected.user.id &&
          (session.access_token === expected.access_token || (login !== null && localSessionId(session) === login));
        function current() {
          const { scope, recovering, session } = boundary.snapshot();
          return !!committedRecoveryRefresh.current && scope === dataScope && recovering && !!session && sameLogin(session) &&
            !exit && exitInProgress.current !== dataScope && !(Platform.OS === 'web'
              ? interruptedExit(authSessionKey, login) || browserExitWarning(window, authSessionKey, login)?.read()
              : nativeExitWarning?.matches(login));
        }
        function readRecovery(raw: string | null): Session {
          if (!current() || !raw || !storedPasswordRecovery(raw) || !matchesStoredSession(raw, expected)) throw changed();
          return JSON.parse(raw);
        }
        if (!current()) throw changed();
        if (passwordWrite.current === dataScope) throw new Error('Wait until your password finishes saving.');
        passwordWrite.current = dataScope;
        setPasswordWriteScope(dataScope);
        try {
          let raw = await sessionStorage.getItem(authSessionKey);
          let recovery = readRecovery(raw);
          if (recovery.expires_at !== undefined && recovery.expires_at * 1000 - Date.now() < 30_000) {
            const refreshed = await refreshRecoveryCredential(recovery.refresh_token);
            if (!current() || (refreshed && !sameLogin(refreshed))) throw changed();
            if (refreshed) {
              const reviewed = raw;
              const candidate = withPasswordRecovery(JSON.stringify(refreshed), true);
              await sessionStorage.setIfCurrent(authSessionKey, candidate, (saved) => current() && saved === reviewed);
            }
            // A concurrent renewal of the same login may already have won.
            raw = await sessionStorage.getItem(authSessionKey);
            recovery = readRecovery(raw);
            if (recovery.expires_at !== undefined && recovery.expires_at * 1000 <= Date.now()) {
              throw new Error('Could not renew your password reset session. Check your connection or request a new reset link.');
            }
          }
          if (raw && boundary.snapshot().session?.access_token !== recovery.access_token) {
            committedRecoveryRefresh.current?.(recovery, raw);
          }
          if (!current() || boundary.snapshot().session?.access_token !== recovery.access_token) throw changed();
          await updateRecoveryPassword(recovery, password);
          const completed = await completeStoredPasswordRecovery(sessionStorage, authSessionKey, recovery, current)
            .catch(() => {
              if (!current()) throw changed();
              throw new Error('Your password was saved. Sign out, then sign in with your new password to finish.');
            });
          if (!completed || !current()) throw changed();
          boundary.completeRecovery(dataScope);
          publishSession((state) => state.dataScope === dataScope ? { ...state, isRecoveringPassword: false } : state);
        } finally {
          if (passwordWrite.current === dataScope) {
            passwordWrite.current = null;
            setPasswordWriteScope(null);
          }
        }
      },
    }),
    [boundary, client, dataClient, dataScope, exit, sessionState, isLoading, checkingLaunch, isRecoveringPassword, passwordWriteScope, linkError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

async function refreshRecoveryCredential(refreshToken: string): Promise<Session | null> {
  const origin = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const apikey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!origin || !apikey || !refreshToken) return null;

  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  // Even an explicit refresh on the shared client reads the current stored
  // login first. Give this SDK call only the reviewed login's refresh token.
  const auth = new AuthClient({
    url: origin.replace(/\/$/, '') + '/auth/v1',
    headers: { apikey, Authorization: `Bearer ${apikey}` },
    autoRefreshToken: false, persistSession: false, detectSessionInUrl: false, skipAutoInitialize: true,
    fetch: (input, init) => globalThis.fetch(input, {
      ...init, redirect: 'error', cache: 'no-store', credentials: 'omit', signal: controller.signal,
    }),
  });
  try {
    const timedOut = new Promise<null>((resolve) => { timer = setTimeout(() => resolve(null), 20_000); });
    const refresh = auth.refreshSession({ refresh_token: refreshToken }).then(({ data, error }) => error ? null : data.session, () => null);
    return await Promise.race([refresh, timedOut]);
  } finally {
    clearTimeout(timer);
    controller.abort();
    await auth.dispose();
  }
}

// The SDK's updateUser reads credentials from shared storage and saves its
// response there. A password-only update needs neither operation.
async function updateRecoveryPassword(recovery: Session, password: string) {
  const origin = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const apikey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const failed = 'Could not save your password. Try again.';
  if (!origin || !apikey || !recovery.access_token) throw new Error(failed);

  const timeout = new AbortController();
  const timer = setTimeout(() => timeout.abort(), 20_000);
  let response: Response;
  let result;
  try {
    response = await globalThis.fetch(origin.replace(/\/$/, '') + '/auth/v1/user', {
      method: 'PUT',
      redirect: 'error',
      cache: 'no-store',
      credentials: 'omit',
      signal: timeout.signal,
      headers: {
        apikey,
        Authorization: `Bearer ${recovery.access_token}`,
        'Content-Type': 'application/json',
        'X-Supabase-Api-Version': '2024-01-01',
      },
      body: JSON.stringify({ password }),
    });
    result = await response.json().catch(() => null);
  } catch {
    throw new Error('Could not reach the server. Check your connection and try again.');
  } finally {
    clearTimeout(timer);
  }

  if (!response.ok) {
    const message = [result?.msg, result?.message, result?.error_description, result?.error]
      .find((value) => typeof value === 'string' && value.length > 0);
    throw new Error(message ? friendlyAuthError(message) : failed);
  }
  if ((result?.user ?? result)?.id !== recovery.user.id) throw new Error(failed);
}

/**
 * Supabase's messages are accurate but terse. These are the ones users actually
 * hit; anything else passes through unchanged rather than being swallowed.
 */
function friendlyAuthError(message: string): string {
  const lower = message.toLowerCase();

  if (lower.includes('invalid login credentials')) {
    return 'That email and password combination is not right.';
  }
  if (lower.includes('email not confirmed')) {
    return 'Check your inbox and confirm your email address first.';
  }
  if (lower.includes('user already registered')) {
    return 'That email already has an account. Try signing in instead.';
  }
  if (lower.includes('password should be at least')) {
    return 'Password is too short — use at least 8 characters.';
  }
  if (lower.includes('rate limit') || lower.includes('too many requests')) {
    return 'Too many attempts. Wait a minute and try again.';
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return 'Could not reach the server. Check your connection and try again.';
  }

  return message;
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error('useAuth must be used inside <AuthProvider>');
  }

  return context;
}

/**
 * The Supabase client, for screens that already know a session exists.
 * Everything below the auth gate can call this freely.
 */
export function useClient(): MinteaClient {
  return useAuth().client;
}

export const hasSupabaseClient = supabase !== null;
