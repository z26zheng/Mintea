import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import * as Crypto from 'expo-crypto';
import { AppState, Platform } from 'react-native';
import type { Session } from '@supabase/supabase-js';
import {
  getDeviceTimeZone, parseAuthLink, readMfaStatus, type MfaStatus, type MinteaClient,
} from '@mintea/core';

import { sessionStorage } from './sessionStorage';
import { revokeNativePushForSignOut } from './pushEnrollment';
import { createNativeLinkQueue, initialNativeUrl, watchNativeTokenRefresh } from './nativeAuth';
import { homeShortcutInbox } from './homeShortcuts';
import { sessionAccess, transitionAssurance, transitionCredential, type Assurance, type CredentialState } from './assuranceState';
import {
  AUTH_INTENT_TTL_MS,
  RECOVERY_INVITE_TTL_MS,
  accountReturnPath,
  authReturnFailureMessage,
  authReturnPath,
  cleanAuthReturn,
  createAuthTask,
  hasCompletedAuthReturn,
  normalizeInviteToken,
  readAuthIntent,
  readAuthReturn,
  readAuthTaskIntent,
  signOutCurrentDevice,
  type AuthFlow,
  type AuthIntent,
  type AuthTaskIntent,
} from './authFlow';

export type SignUpResult = { status: 'signed-in' } | { status: 'confirmation-required' };

export class AuthActionError extends Error {
  readonly needsConfirmation: boolean;

  constructor(message: string, needsConfirmation = false) {
    super(message);
    this.needsConfirmation = needsConfirmation;
  }
}

type AuthReturnState = {
  flow: AuthFlow;
  outcome: 'success' | 'failed';
  invite: string | null;
  userId: string | null;
};

type AuthState = {
  client: MinteaClient;
  session: Session | null;
  credentialScope: object | null;
  isLoading: boolean;
  isRecoveringPassword: boolean;
  mfaStatus: MfaStatus;
  retainingSession: boolean;
  queryViewer: string | null;
  recheckMfa: () => void;
  authReturn: AuthReturnState | null;
  authTask: ReturnType<typeof createAuthTask>;
  finishAuthTask: (userId: string) => { path: AuthTaskIntent['path'] | null } | null;
  resumedInvite: string | null;
  resumeInvite: (invite: string | null) => void;
  linkError: string | null;
  clearLinkError: () => void;
  signIn: (email: string, password: string) => Promise<void>;
  signUp: (email: string, password: string, invite?: string | null) => Promise<SignUpResult>;
  resendConfirmation: (email: string, invite?: string | null) => Promise<void>;
  signInWithGoogle: (invite?: string | null) => Promise<void>;
  signOut: () => Promise<void>;
  requestPasswordReset: (email: string, invite?: string | null) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  passwordResetDraft: string;
  setPasswordResetDraft: (email: string) => void;
};

const AuthContext = createContext<AuthState | null>(null);
const APP_SCHEME = Constants.expoConfig?.scheme;
const INTENT_KEY = 'mintea.auth-intent';
const TASK_KEY = 'mintea.auth-task';
const RECOVERY_KEY = 'mintea.auth-recovery';
const LINK_FAILED = authReturnFailureMessage(null);

// Capture the incoming URL before the Supabase browser client removes a code
// that it has exchanged. Keep metadata only, never the actual code or tokens.
const initialWebReturn = Platform.OS === 'web' && typeof window !== 'undefined'
  ? readAuthReturn(window.location.href)
  : null;
// During a cold tab visit Expo can replace the address with the first tab
// before RequireAuth sees its child. Keep only the page, never its parameters.
const initialWebPath = Platform.OS === 'web' && typeof window !== 'undefined'
  ? accountReturnPath(window.location.pathname)
  : null;

async function readFlowStorage(key: string): Promise<string | null> {
  try {
    return await sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

async function writeFlowStorage(key: string, value: string | null): Promise<void> {
  try {
    if (value === null) await sessionStorage.removeItem(key);
    else await sessionStorage.setItem(key, value);
  } catch {
    // A blocked storage write must not prevent authentication.
  }
}

// Keep a late SecureStore write from recreating a task after sign-out.
let taskStorage = Promise.resolve();
function writeAuthTaskIntent(intent: AuthTaskIntent | null) {
  taskStorage = taskStorage.then(() => writeFlowStorage(TASK_KEY, intent && JSON.stringify(intent)));
  return taskStorage;
}

function takeAuthTaskIntent(info: ReturnType<typeof readAuthReturn>) {
  const operation = taskStorage.then(async () => {
    const path = readAuthTaskIntent(await readFlowStorage(TASK_KEY), info, Date.now());
    if (path) await writeFlowStorage(TASK_KEY, null);
    return path;
  });
  taskStorage = operation.then(() => undefined);
  return operation;
}

async function redirectFor(flow: AuthFlow, invite: string | null, task: ReturnType<typeof createAuthTask>): Promise<string> {
  const token = normalizeInviteToken(invite);
  const destination = token ? null : task.peekForExternalFlow();
  // Correlate the local continuation with its return. Supabase independently
  // authenticates the callback using its authorization code and PKCE verifier.
  const attempt = token || destination ? (globalThis.crypto?.randomUUID?.() ?? `${Date.now()}-${Math.random().toString(36).slice(2)}`) : undefined;
  const intent: AuthIntent | null = token && attempt
    ? { flow, attempt, invite: token, expiresAt: Date.now() + AUTH_INTENT_TTL_MS }
    : null;
  const taskIntent: AuthTaskIntent | null = destination && attempt
    ? { flow, attempt, path: destination, expiresAt: Date.now() + AUTH_INTENT_TTL_MS }
    : null;
  await Promise.all([
    writeFlowStorage(INTENT_KEY, intent && JSON.stringify(intent)),
    writeAuthTaskIntent(taskIntent),
  ]);

  const path = flow === 'recovery' && !attempt ? '/reset-password' : authReturnPath(flow, attempt);
  if (Platform.OS === 'web' && typeof window !== 'undefined') {
    return new URL(path, `${window.location.origin}/`).toString();
  }
  const [route = '', search] = path.split('?');
  return Linking.createURL(route, { queryParams: Object.fromEntries(new URLSearchParams(search)) });
}

async function getReturnIntent(info: ReturnType<typeof readAuthReturn>): Promise<string | null> {
  const invite = readAuthIntent(await readFlowStorage(INTENT_KEY), info, Date.now());
  if (invite) await writeFlowStorage(INTENT_KEY, null);
  return invite;
}

async function restoreRecovery(session: Session | null) {
  if (!session) return null;
  try {
    const raw = await readFlowStorage(RECOVERY_KEY);
    if (!raw) return null;
    const record: { userId?: unknown; expiresAt?: unknown; invite?: unknown; destination?: unknown } | null = JSON.parse(raw);
    if (record?.userId === session.user.id) {
      const fresh = typeof record.expiresAt === 'number' && record.expiresAt > Date.now();
      const invite = fresh && typeof record.invite === 'string' ? normalizeInviteToken(record.invite) : null;
      const destination = fresh && !invite && typeof record.destination === 'string' ? accountReturnPath(record.destination) : null;
      if ((record.invite || record.destination) && !invite && !destination) {
        await writeFlowStorage(RECOVERY_KEY, JSON.stringify({ userId: session.user.id }));
      }
      return { invite, destination };
    }
  } catch {
    // Stale or unreadable local state cannot restore a recovery screen.
  }
  return null;
}

function rememberRecovery(session: Session, invite: string | null, destination: AuthTaskIntent['path'] | null): Promise<void> {
  return writeFlowStorage(RECOVERY_KEY, JSON.stringify({
    userId: session.user.id,
    expiresAt: Date.now() + RECOVERY_INVITE_TTL_MS,
    invite,
    destination,
  }));
}

export function AuthProvider({ client, children }: { client: MinteaClient; children: ReactNode }) {
  const [{ session, credentialScope }, setCredential] = useState<CredentialState<Session | null>>({
    session: null, credentialScope: null,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [recoveryUserId, setRecoveryUserId] = useState<string | null>(null);
  const [linkReturn, setAuthReturn] = useState<AuthReturnState | null>(null);
  const [resumedInvite, setResumedInvite] = useState<string | null>(null);
  const [passwordResetDraft, setPasswordResetDraft] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [queueLink] = useState(createNativeLinkQueue);
  const nativeLinkSession = useRef(0);
  const [authTask] = useState(() => createAuthTask(Date.now, initialWebPath));
  const [assurance, setAssurance] = useState<Assurance | null>(null);
  const [mfaCheck, setMfaCheck] = useState(0);
  const token = session?.access_token;
  const userId = session?.user.id;
  const isRecoveringPassword = Boolean(userId && userId === recoveryUserId);
  const authReturn = linkReturn?.userId && linkReturn.userId !== userId ? null : linkReturn;
  const { mfaStatus, retainingSession, queryViewer } = sessionAccess(session, assurance, isRecoveringPassword);

  useEffect(() => {
    if (!token || !userId) {
      setAssurance(null);
      return;
    }
    let active = true;
    void readMfaStatus(() => client.auth.mfa.getAuthenticatorAssuranceLevel(token)).then((status) => {
      if (active) setAssurance({ userId, token, status });
    });
    return () => { active = false; };
  }, [client, mfaCheck, token, userId]);

  const recheckMfa = useCallback(() => {
    setAssurance(null);
    setMfaCheck((current) => current + 1);
  }, []);


  const finishLink = useCallback(async (
    info: ReturnType<typeof readAuthReturn>,
    nextSession: Session | null,
    taskEpoch: number,
  ) => {
    const invite = await getReturnIntent(info);
    const reader = nextSession?.user.id ?? null;
    const path = !invite && info.attempt
      ? await takeAuthTaskIntent(info)
      : null;
    // Link and storage operations can finish after another account takes over.
    if (reader ? !authTask.isUser(reader) : authTask.getEpoch() !== taskEpoch) return;
    const restored = Boolean(path || (info.flow === 'recovery' && nextSession)) && authTask.restore(path, reader, taskEpoch);
    if (info.flow) {
      setAuthReturn({ flow: info.flow, outcome: nextSession ? 'success' : 'failed', invite, userId: reader });
    }
    setLinkError(nextSession ? null : authReturnFailureMessage(info.flow));
    if (info.flow === 'recovery' && nextSession) {
      setRecoveryUserId(nextSession.user.id);
      await rememberRecovery(nextSession, invite, restored ? path : null);
    }
  }, [authTask]);

  const handleNativeLink = useCallback((url: string | null): Promise<void> | undefined => {
    const scheme = Array.isArray(APP_SCHEME) ? APP_SCHEME[0] : APP_SCHEME;
    if (!url || !scheme) return;
    const link = parseAuthLink(url, { scheme });
    if (link.kind === 'none') return;

    const info = readAuthReturn(url);
    const linkSession = nativeLinkSession.current;
    // Only a code bound to a verifier on this device may start a new session.
    // Accepting tokens supplied by another app could switch the active reader.
    return queueLink(
      () => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, link.kind === 'code' ? link.code : url),
      async () => {
        const taskEpoch = authTask.getEpoch();
        if (link.kind !== 'code' || info.hasError || info.hasTokens) {
          await finishLink(info, null, taskEpoch);
          return false;
        }
        const { data, error } = await client.auth.exchangeCodeForSession(link.code);
        const next = error ? null : data.session;
        await finishLink(link.isRecovery ? { ...info, flow: 'recovery' } : info, next, taskEpoch);
        return Boolean(next);
      },
      () => linkSession === nativeLinkSession.current,
    );
  }, [authTask, client, finishLink, queueLink]);

  useEffect(() => {
    let active = true;
    let initialized = false;
    let pendingLinks = 0;
    let stopRenewal: ReturnType<typeof watchNativeTokenRefresh> | undefined;
    let signedOut = false;
    let sessionEvent: Session | null | undefined;
    const { data: subscription } = client.auth.onAuthStateChange((event, next) => {
      if (event === 'INITIAL_SESSION' && sessionEvent !== undefined) return;
      sessionEvent = next;
      const changedUser = authTask.setUser(next?.user.id ?? null);
      if (event === 'SIGNED_OUT' || changedUser) {
        nativeLinkSession.current += 1;
        if (!changedUser) authTask.suppress();
        void writeAuthTaskIntent(null);
        setRecoveryUserId(null);
        setAuthReturn(null);
        setResumedInvite(null);
        setPasswordResetDraft('');
        void writeFlowStorage(RECOVERY_KEY, null);
      }
      if (initialized) {
        setAssurance((previous) => transitionAssurance(previous, event, next));
        setCredential((previous) => transitionCredential(previous, event, next));
        // Recovery can arrive for the same credential, so revalidate even if
        // the token itself did not change.
        if (event === 'PASSWORD_RECOVERY') setMfaCheck((current) => current + 1);
      }
      if (event === 'PASSWORD_RECOVERY') setRecoveryUserId(next?.user.id ?? null);
      if (event === 'SIGNED_OUT') signedOut = true;
    });

    const initialize = async () => {
      const taskEpoch = authTask.getEpoch();
      if (Platform.OS !== 'web') {
        try {
          const url = await initialNativeUrl(Platform.OS, Linking);
          if (!active) return;
          if (!signedOut && authTask.getEpoch() === taskEpoch) {
            authTask.receiveNative(url, true);
            // Router and Auth can both see the native launch intent.
            if (url) homeShortcutInbox.receive(url, { initial: true });
            await handleNativeLink(url);
          }
        } catch {
          // A broken return should not prevent restoring an existing session.
          if (active) setLinkError(LINK_FAILED);
        }
      }
      const { error } = await client.auth.initialize();
      if (!active) return;
      if (Platform.OS !== 'web') stopRenewal = watchNativeTokenRefresh(client.auth, AppState);
      const { data } = await client.auth.getSession();
      if (!active) return;
      authTask.setUser((sessionEvent === undefined ? data.session : sessionEvent)?.user.id ?? null);
      const info = initialWebReturn;
      if (info && (info.hasCode || info.hasTokens || info.hasError)) {
        const href = window.location.href;
        const completed = !error && hasCompletedAuthReturn(info, readAuthReturn(href));
        await finishLink(info, completed ? data.session : null, taskEpoch);
        window.history.replaceState(window.history.state, '', cleanAuthReturn(href));
      }

      const next = sessionEvent === undefined ? data.session : sessionEvent;
      const recovery = await restoreRecovery(next);
      if (!active) return;
      const current = sessionEvent === undefined ? data.session : sessionEvent;
      authTask.setUser(current?.user.id ?? null);
      if (!signedOut && recovery && next && current?.user.id === next.user.id) {
        if (recovery.destination) authTask.restore(recovery.destination, next.user.id, taskEpoch);
        setRecoveryUserId(next.user.id);
        setAuthReturn({ flow: 'recovery', outcome: 'success', invite: recovery.invite, userId: next.user.id });
        setLinkError(null);
      }
      initialized = true;
      setCredential((previous) => transitionCredential(previous, 'INITIAL_SESSION', current));
      setIsLoading(pendingLinks > 0);
    };

    void initialize().catch(() => {
      if (!active) return;
      initialized = true;
      setLinkError('Could not restore your session. Sign in to continue.');
      setIsLoading(pendingLinks > 0);
    });

    const links = Platform.OS === 'web' ? null : Linking.addEventListener('url', ({ url }) => {
      authTask.receiveNative(url);
      const pending = handleNativeLink(url);
      if (!pending) return;
      pendingLinks++;
      setIsLoading(true);
      void pending.catch(() => { if (active) setLinkError(LINK_FAILED); }).finally(() => {
        pendingLinks--;
        if (active && initialized && !pendingLinks) setIsLoading(false);
      });
    });
    return () => {
      active = false;
      links?.remove();
      void stopRenewal?.();
      subscription.subscription.unsubscribe();
    };
  }, [authTask, client, finishLink, handleNativeLink]);

  const value = useMemo<AuthState>(() => ({
    client,
    session,
    credentialScope,
    isLoading,
    isRecoveringPassword,
    mfaStatus,
    retainingSession,
    queryViewer,
    recheckMfa,
    authReturn,
    authTask,
    finishAuthTask: (expectedUser) => {
      if (!authTask.isUser(expectedUser)) return null;
      const path = authTask.take(expectedUser);
      void writeAuthTaskIntent(null);
      return { path };
    },
    resumedInvite,
    passwordResetDraft,
    setPasswordResetDraft,
    resumeInvite: setResumedInvite,
    linkError,
    clearLinkError: () => setLinkError(null),

    signIn: async (email, password) => {
      const { error } = await client.auth.signInWithPassword({ email: normalizeEmail(email), password });
      if (error) throw friendlyAuthError(error, 'Could not sign in. Try again.');
    },

    signUp: async (email, password, invite) => {
      const { data, error } = await client.auth.signUp({
        email: normalizeEmail(email),
        password,
        options: {
          emailRedirectTo: await redirectFor('signup', invite ?? null, authTask),
          data: { timezone: getDeviceTimeZone() },
        },
      });
      // Confirmation must look the same for newly created and existing users.
      if (error && error.code !== 'user_already_exists') {
        throw friendlyAuthError(error, 'Could not create your account. Try again.');
      }
      return data?.session ? { status: 'signed-in' } : { status: 'confirmation-required' };
    },

    resendConfirmation: async (email, invite) => {
      const { error } = await client.auth.resend({
        type: 'signup',
        email: normalizeEmail(email),
        options: { emailRedirectTo: await redirectFor('signup', invite ?? null, authTask) },
      });
      if (error) throw friendlyAuthError(error, 'Could not send the confirmation link. Try again.');
    },

    signInWithGoogle: async (invite) => {
      const { error } = await client.auth.signInWithOAuth({
        provider: 'google',
        options: {
          redirectTo: await redirectFor('oauth', invite ?? null, authTask),
          queryParams: { prompt: 'select_account' },
        },
      });
      if (error) throw friendlyAuthError(error, 'Could not reach Google. Try again.');
    },

    signOut: () => {
      async function endSession() {
        // Invalidate callbacks received before sign-out, including ones waiting
        // for an earlier exchange or a slower native fingerprint operation.
        nativeLinkSession.current += 1;
        authTask.suppress();
        await writeAuthTaskIntent(null);
        await revokeNativePushForSignOut();
        await signOutCurrentDevice(client);
      }
      return Platform.OS === 'web' ? endSession() : homeShortcutInbox.duringSignOut(endSession);
    },

    requestPasswordReset: async (email, invite) => {
      const { error } = await client.auth.resetPasswordForEmail(
        normalizeEmail(email),
        { redirectTo: await redirectFor('recovery', invite ?? null, authTask) },
      );
      if (error) throw friendlyAuthError(error, 'Could not send the reset link. Try again.');
    },

    updatePassword: async (password) => {
      if (!session || !isRecoveringPassword) throw new AuthActionError('Request a new password reset link.');
      if (mfaStatus !== 'ready') throw new AuthActionError('Verify your authenticator before changing your password.');
      const { error } = await client.auth.updateUser({ password });
      if (error) throw friendlyAuthError(error, 'Could not save your password. Try again.');
      await writeFlowStorage(RECOVERY_KEY, null);
      setRecoveryUserId((current) => current === session.user.id ? null : current);
      setAuthReturn((current) => current?.userId === session.user.id ? null : current);
    },
  }), [authReturn, authTask, client, credentialScope, isLoading, isRecoveringPassword, linkError, mfaStatus, passwordResetDraft, queryViewer, recheckMfa, resumedInvite, retainingSession, session]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function friendlyAuthError({ code, message }: { code?: string; message: string }, fallback: string): AuthActionError {
  const lower = message.toLowerCase();
  if (code === 'invalid_credentials' || lower.includes('invalid login credentials')) {
    return new AuthActionError('That email and password combination is not right.');
  }
  if (code === 'email_not_confirmed' || lower.includes('email not confirmed')) {
    return new AuthActionError('Confirm your email address before signing in.', true);
  }
  if (code === 'same_password') return new AuthActionError('Choose a password different from your current one.');
  if (code === 'weak_password' || lower.includes('password should be at least')) {
    return new AuthActionError('Choose a stronger password with at least 8 characters.');
  }
  if (code?.startsWith('over_') || lower.includes('rate limit') || lower.includes('too many requests')) {
    return new AuthActionError('Too many attempts. Wait a minute and try again.');
  }
  if (lower.includes('failed to fetch') || lower.includes('network')) {
    return new AuthActionError('Check your internet connection and try again.');
  }
  return new AuthActionError(fallback);
}

export function useAuth(): AuthState {
  const context = useContext(AuthContext);
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

export function useClient(): MinteaClient {
  return useAuth().client;
}
