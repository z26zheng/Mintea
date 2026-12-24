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
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import {
  getDeviceTimeZone,
  parseAuthLink,
  type MinteaClient,
} from '@mintea/core';

import { sessionDataClient, supabase } from './supabase';
import { authSessionKey, nativeExitWarning, sdkSessionStorage, sessionStorage } from './sessionStorage';
import { createAuthSessionBoundary, forgetLocalSession, localSessionId, matchesStoredSession } from './authSession';
import { revokeCurrentDeviceSession, type SignInStatus } from './authFlow';
import { applySessionEvent, initialSessionState, interruptedExit, observeBrowserSession, rememberExit, storedIdentity } from './sessionState';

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
  resumeSession: () => Promise<void>;
  /** True until the persisted session has been read from storage. */
  isLoading: boolean;
  /**
   * Set when the user arrived through a password-reset link. Supabase creates a
   * real session for recovery, so without this flag they'd land on the
   * dashboard and never be asked for a new password.
   */
  isRecoveringPassword: boolean;
  /**
   * Why the last email or OAuth link failed, if it did. Set from outside any
   * screen — the link can arrive while the app shows anything at all — so the
   * sign-in screen reads it rather than being handed it.
   */
  linkError: string | null;
  clearLinkError: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string) => Promise<SignUpResult>;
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
  const [linkError, setLinkError] = useState<string | null>(null);
  const recoveryTokens = useRef(new Set<string>());
  const committedExit = useRef<((status?: SignInStatus) => void) | null>(null);
  const dataClient = useMemo(() => sessionDataClient(client, () => boundary.accessToken(dataScope, async () => {
    const { data, error } = await client.auth.getSession();
    if (error) throw error;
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
      let recoveryToken: string | undefined;
      try {
        const { error } = link.kind === 'code'
          ? await client.auth.exchangeCodeForSession(link.code)
          : await sdkSessionStorage.withTokenReturn(link.accessToken, link.refreshToken, () => client.auth.setSession({
            access_token: link.accessToken,
            refresh_token: link.refreshToken,
          }), (acceptedToken) => {
            // setSession emits SIGNED_IN or TOKEN_REFRESHED before resolving.
            // Bind recovery to the token committed by this particular return.
            if (link.isRecovery) {
              recoveryToken = acceptedToken;
              recoveryTokens.current.add(acceptedToken);
            }
          });
        if (error) throw error;
        setLinkError(null);
      } catch (error) {
        if (boundary.snapshot().scope !== startedScope) return;
        setLinkError(error instanceof Error ? friendlyAuthError(error.message) : 'Could not check this sign-in link.');
        setIsLoading(false);
      } finally {
        if (recoveryToken) recoveryTokens.current.delete(recoveryToken);
      }
    },
    [boundary, client],
  );

  // Native only: on web Supabase reads the URL itself via detectSessionInUrl.
  useEffect(() => {
    if (Platform.OS === 'web') return;

    let active = true;

    // Cold start: the link that launched the app.
    Linking.getInitialURL().then((url) => {
      if (active) void handleAuthLink(url);
    });

    // Running app, foreground or background.
    const subscription = Linking.addEventListener('url', ({ url }) => {
      void handleAuthLink(url);
    });

    return () => {
      active = false;
      subscription.remove();
    };
  }, [handleAuthLink]);

  useEffect(() => {
    const browser = Platform.OS === 'web' && typeof window !== 'undefined' ? window : null;
    let latest = initialSessionState;
    function receive(event: AuthChangeEvent, next: Session | null, status?: SignInStatus) {
      if (event === 'INITIAL_SESSION' && latest.hasReceivedEvent) return;
      if (event === 'SIGNED_OUT' && latest.hasReceivedEvent && !latest.session) return;
      if (next && boundary.wasRetired(next)) return;
      // Do not let a delayed tab notification replace a newer sign-in.
      if (browser && event !== 'INITIAL_SESSION') {
        const saved = storedIdentity(() => browser.localStorage.getItem(authSessionKey));
        if (next && next.access_token !== saved?.access_token) return;
        if (!next && saved && latest.session?.access_token === saved.access_token) return;
      }
      const prior = boundary.snapshot();
      const priorId = prior.session && localSessionId(prior.session);
      const sameLogin = prior.session && next && prior.session.user.id === next.user.id &&
        (prior.session.access_token === next.access_token || (priorId && priorId === localSessionId(next)));
      if (next && recoveryTokens.current.delete(next.access_token)) {
        event = 'PASSWORD_RECOVERY';
      }
      const scope = boundary.record(sameLogin && event === 'SIGNED_IN' ? 'TOKEN_REFRESHED' : event, next);
      if (prior.session && !sameLogin && prior.scope !== scope) {
        boundary.retire(prior.session);
      }
      latest = applySessionEvent(latest, event, next, status, scope !== prior.scope);
      if (prior.scope !== scope || event === 'INITIAL_SESSION') {
        const paused = browser ? interruptedExit(authSessionKey, next && localSessionId(next))
          : next && nativeExitWarning?.matches(localSessionId(next));
        if (next && !paused) void nativeExitWarning?.clear();
        setExit(paused ? { status: 'signed-out', pending: false } : null);
      }
      publishSession({ sessionState: latest, dataScope: scope, isRecoveringPassword: boundary.snapshot().recovering });
      setIsLoading(false);
    }

    // The subscription also restores the initial session from storage.
    let active = true;
    const { data } = client.auth.onAuthStateChange((event, next) => {
      if (!nativeExitWarning) return receive(event, next);
      // Check the previous process's warning before unmounting the loading
      // screen, even when the SDK restores or renews its token immediately.
      return nativeExitWarning.ready.then(() => { if (active) receive(event, next); });
    });
    committedExit.current = (status) => receive('SIGNED_OUT', null, status);
    const stop = browser && observeBrowserSession(browser, authSessionKey,
      () => latest.session,
      async () => (await client.auth.getSession()).data.session,
      receive,
    );
    return () => {
      active = false;
      committedExit.current = null;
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
      resumeSession: async () => {
        const expected = sessionState.session;
        if (!expected || !exit || exit.pending || boundary.snapshot().scope !== dataScope) return;
        const { data, error } = await client.auth.getUser(expected.access_token);
        const current = () => boundary.snapshot().scope === dataScope;
        if (error || data.user?.id !== expected.user.id || !current()) throw new Error('Check your sign-in again.');
        const matches = (raw: string | null) => current() && matchesStoredSession(raw, expected);
        const saved = 'reopenIfCurrent' in sessionStorage
          ? await sessionStorage.reopenIfCurrent(authSessionKey, matches)
          : matches(await sessionStorage.getItem(authSessionKey));
        if (!saved || !current()) throw new Error('Check your sign-in again.');
        if (Platform.OS === 'web') rememberExit(authSessionKey, null);
        else void nativeExitWarning?.clear();
        setExit((current) => current === exit ? null : current);
      },
      isLoading,
      isRecoveringPassword,
      linkError,
      clearLinkError: () => setLinkError(null),

      signIn: async (email, password) => {
        const { error } = await client.auth.signInWithPassword({
          email: email.trim().toLowerCase(),
          password,
        });
        if (error) throw new Error(friendlyAuthError(error.message));
      },

      signUp: async (email, password) => {
        const { data, error } = await client.auth.signUp({
          email: email.trim().toLowerCase(),
          password,
          options: {
            emailRedirectTo: authRedirectUrl('/'),
            data: { timezone: getDeviceTimeZone() },
          },
        });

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
        if (!current() || !sessionState.session) throw changed();
        // Remove the reviewed login under the same lock as token refreshes.
        // The SDK's ordinary signOut waits for the network before deleting
        // shared storage, which can already contain another person's login.
        if (Platform.OS === 'web') rememberExit(authSessionKey, localSessionId(sessionState.session));
        const attempt = { status, pending: true };
        setExit(attempt);
        try {
          if (nativeExitWarning) await nativeExitWarning.mark(localSessionId(sessionState.session));
          const removed = await forgetLocalSession(sessionStorage, authSessionKey,
            sessionState.session, [authSessionKey + '-user'], current,
            () => {
              if (!current()) return;
              void nativeExitWarning?.clear();
              committedExit.current?.(status);
            });
          if (!removed) throw changed();
          if (removed.accessToken) void revokeCurrentDeviceSession(client, removed.accessToken);
        } catch (error) {
          if (current()) setExit((prior) => prior === attempt ? { status, pending: false } : prior);
          throw error;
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
        const { user: { id: expectedUser }, access_token: expectedToken } = expected;
        const login = localSessionId(expected);
        const changed = () => new Error('Your session changed. Sign in again.');
        function currentRecovery() {
          const current = boundary.snapshot();
          const recovery = current.session;
          if (!committedExit.current || current.scope !== dataScope || !current.recovering ||
              !recovery || recovery.user.id !== expectedUser ||
              (recovery.access_token !== expectedToken && (!login || localSessionId(recovery) !== login))) {
            throw changed();
          }
          return recovery;
        }
        async function withVerifiedRecovery<T>(perform: (recovery: Session) => T) {
          currentRecovery();
          const raw = await sessionStorage.getItem(authSessionKey);
          const saved = storedIdentity(() => raw);
          const recovery = currentRecovery();
          if (saved?.user.id !== recovery.user.id || saved.access_token !== recovery.access_token) throw changed();
          return perform(recovery);
        }

        await withVerifiedRecovery((recovery) => updateRecoveryPassword(recovery, password));
        await withVerifiedRecovery(() => {
          boundary.completeRecovery(dataScope);
          publishSession((current) => current.dataScope === dataScope ? { ...current, isRecoveringPassword: false } : current);
        });
      },
    }),
    [boundary, client, dataClient, dataScope, exit, sessionState, isLoading, isRecoveringPassword, linkError],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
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
