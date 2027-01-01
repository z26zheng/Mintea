import { familyInvitationsOpen } from './familyLaunchScope';
import { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { ReactNode } from 'react';
import Constants from 'expo-constants';
import * as Linking from 'expo-linking';
import * as Crypto from 'expo-crypto';
import * as WebBrowser from 'expo-web-browser';
import { AppState, Platform } from 'react-native';
import { onlineManager } from '@tanstack/react-query';
import type { AuthChangeEvent, Session } from '@supabase/supabase-js';
import {
  authenticatorErrorMessage, getDeviceTimeZone, isAuthenticatorCode, parseAuthLink, readMfaStatus, type MfaStatus, type MinteaClient, type enrollAuthenticator,
} from '@mintea/core';

import { nativeExitWarning, sessionStorage } from './sessionStorage';
import { commitSessionExit } from './commitSessionExit';
import { retireOtherDeletionReceipt } from './deletionReceipt';
import { authSessionKey, sessionDataClient, withSignInEmailClient, withSignInMfaClient, withWebOAuthClient, type MfaOperation } from './supabase';
import { emailChangeEligible, signInEmailChangeRedirect, type SignInEmailStatus } from './signInEmailChange';
import {
  browserExitWarning, createAuthCommandQueue, createAuthSessionBoundary, forgetLocalSession, localSessionId, matchesStoredSession, recoverySessionId, requestAuthCommandLock,
  matchesSessionSnapshot, restoredSignIn, sessionRequiresPasswordRecovery, storedAccessToken, storedPasswordRecovery, webChooserDeadlineKey,
  webExchangeKey, withoutProviderTokens, withPasswordRecovery, type AuthStorageEntry,
} from './authSession';
import { revokeNativePushForSignOut } from './pushEnrollment';
import {
  createNativeLinkQueue, createNativeReturnScopes, initialNativeUrl, isNativeOAuthPath, NATIVE_OAUTH_CALLBACK, NATIVE_OAUTH_TTL_MS,
  readNativeOAuthReturn, socialProviders, watchAndroidAuthReturn, watchNativeTokenRefresh, type SocialProvider,
} from './nativeAuth';
import { homeShortcutInbox } from './homeShortcuts';
import { clearWebSignInRecovery, noteWebSignOut } from './webSignInRecovery';
import { onOriginalCodePage, retireCodePage, takeInitialWebAuthReturn, webAuthReturnAddress } from './webAuthStartup';
import { clearPlaidWebAttempt } from './plaidWebReturn';
import { takeInitialPlaidWebReturn } from './plaidWebStartup';
import { sessionAccess, transitionAssurance, transitionCredential, type Assurance, type CredentialState } from './assuranceState';
import {
  AUTH_INTENT_TTL_MS,
  CONFIRMATION_RESEND_DELAY_MS,
  RECOVERY_INVITE_TTL_MS,
  SIGNED_IN_RESET_PREFIX,
  WEB_TASK_TTL_MS,
  authReturnFailureMessage,
  browserAuthReturnUrl,
  createAuthTask,
  matchesSignedInReset,
  nativeAuthReturnUrl,
  nativeAuthTaskDestination,
  normalizeInviteToken,
  passwordRecoveryDestination,
  readAuthIntent,
  readAuthReturn,
  readAuthTaskIntent,
  readNativeOAuthAttempt,
  readRecoveryRecord,
  revokeCurrentDeviceSession,
  validateAuthEmail,
  webAuthTask,
  type RecoveryDestination,
  type AuthFlow,
  type AuthIntent,
  type AuthTaskIntent,
  type NativeOAuthAttempt,
  type WebPasswordOutcome,
} from './authFlow';

export type SignUpResult = { status: 'signed-in' } | { status: 'confirmation-required' };
export const EMAIL_REQUEST_THROTTLED = 'Too many attempts to send email. Check your inbox and spam folder before requesting another link.';

export class AuthActionError extends Error {
  readonly needsConfirmation: boolean;

  constructor(message: string, needsConfirmation = false, readonly checkRegistration = false,
    readonly retryHint?: 'email-cooldown', readonly retryAt?: number) {
    super(message);
    this.needsConfirmation = needsConfirmation;
  }
}

type AuthReturnState = {
  flow: AuthFlow;
  outcome: 'success' | 'failed';
  invite: string | null;
  userId: string | null;
  retryAccountSwitch?: true;
  reviewFamily?: true;
};

type FamilySwitch = { token: string; pasted: boolean; from: string | null };
type VerificationExit = { scope: object; phase: 'pending' | 'failed'; switching: boolean };
type WebPasswordAttempt = { form?: object | undefined; outcome: WebPasswordOutcome; isCurrent: () => boolean };

type StoredSignIn = { raw: string; session: Session | null };
type RestoreIssue = StoredSignIn | 'unavailable';
type SignInRestore = {
  afterAuthLink: boolean;
  canForget: boolean;
  startingUp?: true;
  retry: () => Promise<void>;
  forget: () => Promise<void>;
};

type AuthenticatorSettings = {
  list: () => Promise<NonNullable<Session['user']['factors']>>;
  enroll: (name: string) => ReturnType<typeof enrollAuthenticator>;
  verify: (id: string, code: string) => Promise<void>;
  remove: (id: string) => Promise<void>;
};

type AuthState = {
  client: MinteaClient;
  session: Session | null;
  sessionScope: object;
  /** Recheck an asynchronous action immediately before sharing a private file. */
  isCurrentSession: () => boolean;
  credentialScope: object | null;
  isLoading: boolean;
  isSigningOut: boolean;
  verificationExit: VerificationExit['phase'] | null;
  retryingAccountSwitch: boolean;
  dismissExitWarning: () => void;
  signInRestore: SignInRestore | null;
  isRecoveringPassword: boolean;
  isUpdatingPassword: boolean;
  mfaStatus: MfaStatus;
  retainingSession: boolean;
  queryViewer: string | null;
  recheckMfa: () => void;
  authenticatorSettings: AuthenticatorSettings;
  listSignInAuthenticators: (signal: AbortSignal) => Promise<NonNullable<Session['user']['factors']>>;
  verifySignInAuthenticator: (factorId: string, code: string, signal: AbortSignal) => Promise<void>;
  authReturn: AuthReturnState | null;
  authTask: ReturnType<typeof createAuthTask>;
  finishAuthTask: (userId: string) => { path: AuthTaskIntent['path'] | null } | null;
  resumedInvite: string | null;
  resumeInvite: (invite: string | null) => void;
  familySwitch: FamilySwitch | null;
  switchFamilyAccount: (invite: FamilySwitch, isActive: () => boolean) => Promise<void>;
  retryAccountSwitchWithInvite: (invite: string, isActive: () => boolean) => Promise<void>;
  linkError: string | null;
  clearLinkError: () => void;
  cancelWebSignIn: (preferencesId?: string) => string | null;
  signIn: (email: string, password: string, reviewFamily?: boolean, webPasswordForm?: object, signal?: AbortSignal) => Promise<void>;
  signUp: (email: string, password: string, ticket: string, invite?: string | null, reviewFamily?: boolean, signal?: AbortSignal) => Promise<SignUpResult>;
  resendConfirmation: (email: string, invite?: string | null, signal?: AbortSignal) => Promise<void>;
  providers: readonly SocialProvider[];
  signInWithProvider: (provider: SocialProvider, invite: string | null, switching: boolean,
    reviewFamily?: boolean, signal?: AbortSignal) => Promise<void | false>;
  signOut: () => Promise<void>;
  signOutOtherSessions: () => Promise<void>;
  canChangeSignInEmail: boolean;
  checkSignInEmail: () => Promise<SignInEmailStatus>;
  requestSignInEmailChange: (email: string, reviewed: SignInEmailStatus) => Promise<SignInEmailStatus>;
  requestPasswordReset: (email: string, invite?: string | null, signal?: AbortSignal) => Promise<void>;
  updatePassword: (password: string) => Promise<void>;
  passwordResetDraft: string;
  setPasswordResetDraft: (email: string) => void;
};

const AuthContext = createContext<AuthState | null>(null);
const APP_SCHEME = Constants.expoConfig?.scheme;
const INTENT_KEY = 'mintea.auth-intent';
const TASK_KEY = 'mintea.auth-task';
const WEB_OAUTH_KEY = `${authSessionKey}-web-oauth`;
const WEB_EXIT_KEY = `${authSessionKey}-interrupted-exit`;
const WEB_SWITCH_KEY = `${WEB_EXIT_KEY}-switch`;
// The shared marker contains only a nonce. A null credential alone cannot
// distinguish an untouched browser from a completed sign-in/sign-out cycle.
const WEB_EXCHANGE_KEY = webExchangeKey(authSessionKey);
const WEB_OAUTH_TTL_MS = 10 * 60_000;
// Keep the existing shared nonce readable by older clients. Only Google
// launches have a deadline. The verifier never leaves this tab's storage.
const WEB_OAUTH_DEADLINE = webChooserDeadlineKey(authSessionKey);
const clearChooserDeadline: AuthStorageEntry = [WEB_OAUTH_DEADLINE, null];
const RECOVERY_KEY = 'mintea.auth-recovery';
// Reuse the original storage key so pending signed-in resets survive an upgrade.
// Only the opaque attempt ID travels with an email. The verifier stays local.
const EMAIL_LINK_KEY = 'mintea.auth-signed-in-reset';
const EMAIL_LINK_SENT_KEY = 'mintea.auth-email-link-sent';
const EMAIL_RETRY_KEY = 'mintea.auth-email-retry';
const MAIL_ATTEMPT_PREFIX = 'mail.';
const NATIVE_OAUTH_KEY = `${authSessionKey}-native-oauth`;
const NATIVE_VERIFIER_KEY = `${authSessionKey}-code-verifier`;
const LINK_FAILED = authReturnFailureMessage(null);
const RESTORE_WAIT_MS = 1_500;
const ASSURANCE_WAIT_MS = 10_000;
const PRIVATE_AUTH_WAIT_MS = 20_000;
const EMAIL_RETURN_POLL_MS = 100;
const PROVIDERS = socialProviders(
  Constants.executionEnvironment === 'storeClient' ? 'expo-go' : Platform.OS,
  {
    ...Constants.expoConfig?.extra?.nativeSignIn,
    webGoogle: process.env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN !== 'false',
  },
);

// All reads and writes that can authorize an exchange run in the auth queue.
// Replacing an OAuth attempt also retires its verifier before any new flow.
async function clearNativeOAuth() {
  if (Platform.OS === 'web' || !authSessionKey) return;
  const raw = await sessionStorage.getItem(NATIVE_OAUTH_KEY);
  if (!raw) return;
  await sessionStorage.removeItem(NATIVE_OAUTH_KEY);
  await sessionStorage.removeItem(NATIVE_VERIFIER_KEY);
}

// Capture the allowlisted task before Expo can change the cold-launch address.
let initialWebLocation = Platform.OS === 'web' && typeof window !== 'undefined'
  ? { pathname: window.location.pathname, search: window.location.search, hash: window.location.hash } : null;

async function readFlowStorage(key: string): Promise<string | null> {
  try {
    return await sessionStorage.getItem(key);
  } catch {
    return null;
  }
}

async function readStoredSignIn(): Promise<RestoreIssue | null> {
  if (!authSessionKey) return null;
  try {
    const raw = 'inspectStoredSession' in sessionStorage ? await sessionStorage.inspectStoredSession(authSessionKey)
      : await sessionStorage.getItem(authSessionKey);
    return raw === null ? null : restoredSignIn(raw);
  } catch {
    return 'unavailable';
  }
}

function matchesStoredSignIn(raw: string | null, saved: StoredSignIn) {
  return saved.session ? matchesStoredSession(raw, saved.session) : raw === saved.raw;
}

// The caller has already matched this record's token to the session. Only
// carry confirmed email metadata into the session, never a pending address.
function withStoredEmail(session: Session, raw: string) {
  const { user } = JSON.parse(raw) as Session;
  return user?.id === session.user.id && user.email_confirmed_at && user.email && user.email !== session.user.email
    ? { ...session, user: { ...session.user, email: user.email, email_confirmed_at: user.email_confirmed_at } }
    : session;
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
function readTaskStorage() {
  if (Platform.OS !== 'web') return readFlowStorage(TASK_KEY);
  try { return window.sessionStorage.getItem(TASK_KEY); } catch { return null; }
}

function writeTaskStorage(value: string | null) {
  if (Platform.OS !== 'web') return writeFlowStorage(TASK_KEY, value);
  try {
    if (value === null) window.sessionStorage.removeItem(TASK_KEY);
    else window.sessionStorage.setItem(TASK_KEY, value);
  } catch { /* Browsers can deny storage. */ }
}

// A restart can interrupt credential removal. Keep the warning in this tab
// or on this device, scoped to the departing login. It never grants access.
function rememberExitWarning(session: Session | null, switching = false) {
  if (nativeExitWarning) {
    if (!session) {
      void nativeExitWarning.clear();
      return false;
    }
    const login = localSessionId(session);
    const existing = nativeExitWarning.matches(login);
    void nativeExitWarning.mark(login, switching);
    return existing;
  }
  if (Platform.OS !== 'web') return false;
  try {
    const id = session && localSessionId(session);
    const existing = !!id && window.sessionStorage.getItem(WEB_EXIT_KEY) === id;
    if (id && !existing) window.sessionStorage.setItem(WEB_EXIT_KEY, id);
    if (!id) window.sessionStorage.removeItem(WEB_EXIT_KEY);
    // The optional destination hint must never prevent reading or writing
    // the original privacy warning, including in an older browser tab.
    try {
      if (id && switching) window.sessionStorage.setItem(WEB_SWITCH_KEY, id);
      else window.sessionStorage.removeItem(WEB_SWITCH_KEY);
    } catch { /* A normal sign-in remains available. */ }
    return existing;
  } catch { /* The in-memory exit remains available if tab storage is denied. */ }
  return false;
}

function hasExitWarning(login: string) {
  if (nativeExitWarning) return nativeExitWarning.matches(login);
  if (Platform.OS !== 'web') return false;
  if (browserExitWarning(window, authSessionKey, login)?.read()) return true;
  try { return window.sessionStorage.getItem(WEB_EXIT_KEY) === login; }
  catch { return false; }
}

function restoreExitWarning(session: Session | null, scope: object): VerificationExit | null {
  if (nativeExitWarning && session) {
    const id = localSessionId(session);
    if (nativeExitWarning.matches(id)) return { scope, phase: 'failed', switching: nativeExitWarning.switching(id) };
    void nativeExitWarning.clear();
    return null;
  }
  if (Platform.OS !== 'web') return null;
  const shared = session && browserExitWarning(window, authSessionKey, localSessionId(session))?.read();
  if (shared) return { scope, phase: 'failed', switching: shared === 'switch-account' };
  try {
    const id = window.sessionStorage.getItem(WEB_EXIT_KEY);
    if (id && session && localSessionId(session) === id) {
      let switching = false;
      try { switching = window.sessionStorage.getItem(WEB_SWITCH_KEY) === id; } catch { /* Keep the warning. */ }
      return { scope, phase: 'failed', switching };
    }
    if (id) window.sessionStorage.removeItem(WEB_EXIT_KEY);
    window.sessionStorage.removeItem(WEB_SWITCH_KEY);
  } catch { /* The normal assurance check still runs. */ }
  return null;
}

type WebOAuthAttempt = {
  id: string; verifier: string; expiresAt: number; invite: string | null;
  launchEntry?: string; reviewFamily?: true; switching?: true;
};

function webLaunchEntry() {
  try { return window.navigation?.currentEntry?.key || undefined; } catch { return undefined; }
}

function storedWebOAuthAttempt(): WebOAuthAttempt | null {
  try {
    const attempt: Partial<WebOAuthAttempt> | null = JSON.parse(window.sessionStorage.getItem(WEB_OAUTH_KEY) ?? 'null');
    if (typeof attempt?.id === 'string' && attempt.id && typeof attempt.verifier === 'string' && attempt.verifier &&
        typeof attempt.expiresAt === 'number' && Number.isFinite(attempt.expiresAt)) {
      return { id: attempt.id, verifier: attempt.verifier, expiresAt: attempt.expiresAt, invite: normalizeInviteToken(attempt.invite),
        ...(typeof attempt.launchEntry === 'string' && attempt.launchEntry ? { launchEntry: attempt.launchEntry } : {}),
        ...(attempt.reviewFamily === true ? { reviewFamily: true } : {}),
        ...(attempt.switching === true ? { switching: true } : {}) };
    }
  } catch { /* An unreadable attempt can't authorize a return. */ }
  return null;
}

function readWebOAuthAttempt(id: string | null): WebOAuthAttempt | null {
  const saved = id ? storedWebOAuthAttempt() : null;
  return saved?.id === id ? saved : null;
}

function clearWebOAuthAttempt(id?: string) {
  if (Platform.OS !== 'web') return;
  try {
    if (!id || readWebOAuthAttempt(id)) window.sessionStorage.removeItem(WEB_OAUTH_KEY);
  } catch { /* Storage may be unavailable. */ }
}

// A new tab can inherit the verifier, even if it later loses its opener.
// Require the browser's actual launch entry before releasing a live chooser.
// Some browsers hide it across origins. Leave expiry in charge in that case.
function ownsDepartedChooser(attempt: WebOAuthAttempt) {
  try {
    const navigation = window.performance.getEntriesByType('navigation')[0] as PerformanceNavigationTiming | undefined;
    return Boolean(attempt.launchEntry && !window.opener && navigation?.type === 'navigate' &&
      window.navigation?.entries().some(entry => entry.key === attempt.launchEntry));
  } catch {
    return false;
  }
}

function abandonWebChooser(attempt: WebOAuthAttempt) {
  clearWebOAuthAttempt(attempt.id);
  if (ownsDepartedChooser(attempt)) void releaseWebExchange([WEB_EXCHANGE_KEY, attempt.id]);
  else if (attempt.expiresAt <= Date.now()) void webExchangeVacantAfterExpiry(attempt.id).catch(() => false);
  void takeAuthTaskIntent({ flow: 'oauth', attempt: attempt.id });
}

function writeAuthTaskIntent(intent: AuthTaskIntent | null, isCurrent = () => true) {
  taskStorage = taskStorage.then(() => {
    if (isCurrent()) return writeTaskStorage(intent && JSON.stringify(intent));
  });
  return taskStorage;
}

function takeAuthTaskIntent(info: Pick<ReturnType<typeof readAuthReturn>, 'flow' | 'attempt'>) {
  const operation = taskStorage.then(async () => {
    const path = readAuthTaskIntent(await readTaskStorage(), info, Date.now(), Platform.OS === 'web');
    // A stale OAuth return must leave the current attempt's task available.
    if (path || (Platform.OS === 'web' && info.flow !== 'oauth')) await writeTaskStorage(null);
    return path;
  });
  taskStorage = operation.then(() => undefined);
  return operation;
}

function prepareAuthRedirect(flow: AuthFlow, invite: string | null, task: ReturnType<typeof createAuthTask>,
  { resetSessionId, webOAuthAttempt }: { resetSessionId?: string; webOAuthAttempt?: string } = {}) {
  const token = familyInvitationsOpen ? normalizeInviteToken(invite) : null;
  const pending = token ? null : task.peekForExternalFlow(Platform.OS === 'web' && typeof window !== 'undefined' ? window.location : undefined);
  const destination = flow === 'recovery' ? passwordRecoveryDestination(pending) : pending;
  // Correlate the local continuation with its return. Supabase independently
  // authenticates the callback using its authorization code and PKCE verifier.
  const attempt = webOAuthAttempt ?? (resetSessionId ? SIGNED_IN_RESET_PREFIX : MAIL_ATTEMPT_PREFIX) + Crypto.randomUUID();
  const intent: AuthIntent | null = token
    ? { flow, attempt, invite: token, expiresAt: Date.now() + AUTH_INTENT_TTL_MS }
    : null;
  const taskIntent: AuthTaskIntent | null = destination
    ? { flow, attempt, path: destination, expiresAt: Date.now() +
      (typeof destination === 'string' || (flow === 'recovery' && destination.kind !== 'alert-preferences')
        ? AUTH_INTENT_TTL_MS : WEB_TASK_TTL_MS) }
    : null;
  const inviteRecord = intent && JSON.stringify(intent);
  const emailRecord = JSON.stringify({ flow, attempt, sessionId: resetSessionId, expiresAt: Date.now() + AUTH_INTENT_TTL_MS });
  const redirectTo = Platform.OS === 'web'
    ? typeof window !== 'undefined'
      ? browserAuthReturnUrl(flow, attempt, window.location.origin, {
        authUrl: process.env.EXPO_PUBLIC_SUPABASE_URL,
        siteUrl: process.env.EXPO_PUBLIC_MINTEA_SITE_URL,
        previewOrigin: process.env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN,
      })
      : null
    : nativeAuthReturnUrl(flow, attempt, Linking.createURL,
      Constants.executionEnvironment === 'storeClient' || Boolean(Constants.expoConfig?.hostUri));
  if (!redirectTo) throw new AuthActionError('Open the published Mintea site to continue signing in.');
  return { redirectTo, attempt, inviteRecord, emailRecord, taskIntent };
}

// A callback can fail after taking the shared slot. Only its exact owner
// may relinquish it, even when another tab is also signed out.
function releaseWebExchange(reservation: AuthStorageEntry) {
  return sessionStorage.updateIfCurrent(authSessionKey, () => true,
    [[WEB_EXCHANGE_KEY, null], clearChooserDeadline], [reservation]).catch(() => false);
}

function webChooserExpiry(id: string | null | undefined, raw: string | null | undefined): number | null {
  if (!id || !raw) return null;
  try {
    const deadline = JSON.parse(raw);
    return deadline?.id === id && Number.isSafeInteger(deadline.expiresAt) && deadline.expiresAt > 0
      ? deadline.expiresAt : null;
  } catch { return null; }
}

// A cold Back can discard the only tab-local verifier. An older email link
// may proceed after that chooser expires, never during a newer exchange.
async function webExchangeVacantAfterExpiry(expectedId?: string): Promise<boolean> {
  const id = await sessionStorage.getItem(WEB_EXCHANGE_KEY);
  if (id === null) return true;
  if (expectedId !== undefined && id !== expectedId) return false;
  const raw = await sessionStorage.getItem(WEB_OAUTH_DEADLINE);
  const expiresAt = webChooserExpiry(id, raw);
  if (expiresAt === null || expiresAt > Date.now()) return false;
  return sessionStorage.updateIfCurrent(authSessionKey, (session) => session === null,
    [[WEB_EXCHANGE_KEY, null], clearChooserDeadline], [[WEB_EXCHANGE_KEY, id], [WEB_OAUTH_DEADLINE, raw]]);
}

async function finishCodeExchange<T>(reservation: AuthStorageEntry | undefined, exchange: () => Promise<T | null>) {
  let committed = false;
  try {
    const result = await exchange();
    committed = result !== null;
    return result;
  } finally {
    if (reservation && !committed) void releaseWebExchange(reservation);
  }
}

async function requestWebPasswordSignIn(credentials: { email: string; password: string }, isCurrent: () => boolean,
  publish: (next: Session) => void, signal?: AbortSignal) {
  const changed = () => new AuthActionError('Your sign-in changed. Try again.');
  const reservation: AuthStorageEntry = [WEB_EXCHANGE_KEY, Crypto.randomUUID()];
  const vacant = (raw: string | null) => raw === null && isCurrent();
  if (!authSessionKey || !await sessionStorage.updateIfCurrent(authSessionKey, vacant, [reservation, clearChooserDeadline])) throw changed();

  let committed = false;
  const transport = new AbortController();
  try {
    // The SDK normally stores the password response before returning it.
    // Publish only while the form still owns this reservation.
    const result = await waitForPrivateAuth(() => withWebOAuthClient(null,
      (auth) => auth.signInWithPassword(credentials), undefined, transport.signal), signal);
    if (!isCurrent()) throw changed();
    if (!result) throw new AuthActionError('Sign-in timed out. Check your connection and try again.');
    const next = result.data.session && withoutProviderTokens(result.data.session);
    if (!result.error && next) {
      committed = await sessionStorage.updateIfCurrent(authSessionKey, vacant,
        [[WEB_EXCHANGE_KEY, null], [authSessionKey, JSON.stringify(next)]], [reservation], () => publish(next));
      if (!committed) throw changed();
    }
    return result;
  } finally {
    transport.abort();
    if (!committed) await releaseWebExchange(reservation);
  }
}

async function requestNativePasswordSignIn(credentials: { email: string; password: string }, isCurrent: () => boolean,
  publish: (next: Session) => void, signal?: AbortSignal) {
  const changed = () => new AuthActionError('Your sign-in changed. Try again.');
  if (!authSessionKey || !isCurrent()) throw changed();
  const result = await waitForPrivateAuth(() => withWebOAuthClient(null,
    (auth) => auth.signInWithPassword(credentials), undefined, signal), signal);
  if (!isCurrent()) throw changed();
  if (!result) throw new AuthActionError('Sign-in timed out. Check your connection and try again.');
  const next = result.data.session && withoutProviderTokens(result.data.session);
  if (result.error || !next) return result;

  // Native storage checks the form again after staging the private token.
  // Its active pointer and this callback are committed in one JS turn.
  const committed = await sessionStorage.updateIfCurrent(authSessionKey, (raw) => raw === null && isCurrent(),
    [[authSessionKey, JSON.stringify(next)]], [], () => publish(next));
  if (!committed) throw changed();
  return result;
}

type EmailRequestError = { status?: number; code?: string; message: string };

function emailRequestThrottled({ status, code }: EmailRequestError) {
  return status === 429 || code === 'over_email_send_rate_limit';
}

function emailRequestRejected(error: EmailRequestError) {
  const { status } = error;
  return emailRequestThrottled(error) || (status !== undefined && status >= 400 && status < 500 && status !== 408);
}

const emailAttemptMetadataKeys = [EMAIL_LINK_KEY, INTENT_KEY, EMAIL_LINK_SENT_KEY, EMAIL_RETRY_KEY];

function readEmailAttemptState() {
  const keys = [...emailAttemptMetadataKeys, NATIVE_VERIFIER_KEY,
    ...(Platform.OS === 'web' ? [WEB_EXCHANGE_KEY, WEB_OAUTH_DEADLINE] : [NATIVE_OAUTH_KEY])];
  return Promise.all(keys.map(async (key) => [key, await sessionStorage.getItem(key)] as const));
}

type EmailLinkFlow = 'signup' | 'recovery';
type IssuedEmailAttempt = { attempt: string; metadata: AuthStorageEntry[]; verifier: string; task: string | null; expiresAt: number };

function emailSendMarker(flow: EmailLinkFlow, attempt: string, email: string) {
  // Bind the address only within this issued attempt. Neither the address nor
  // a digest reusable across several requests needs to survive in storage.
  return Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256,
    JSON.stringify(['mintea-email-send-v1', flow, attempt, normalizeEmail(email)]));
}

function emailSendReceipt(marker: string | null, confirmed: boolean, retryAt = Date.now() + CONFIRMATION_RESEND_DELAY_MS) {
  return marker && JSON.stringify({ marker, confirmed, retryAt });
}

async function issuedEmailAttempt(entries: AuthStorageEntry[], flow: EmailLinkFlow, email: string,
  sessionId?: string): Promise<IssuedEmailAttempt | null> {
  const saved = new Map(entries);
  const record = saved.get(EMAIL_LINK_KEY);
  const verifier = saved.get(NATIVE_VERIFIER_KEY);
  const sent = saved.get(EMAIL_LINK_SENT_KEY);
  const returnKey = Platform.OS === 'web' ? WEB_EXCHANGE_KEY : NATIVE_OAUTH_KEY;
  if (!record || !verifier || !sent) return null;
  try {
    const { flow: issuedFlow, attempt, sessionId: login, expiresAt } = JSON.parse(record);
    if (issuedFlow !== flow || typeof attempt !== 'string' || login !== sessionId ||
        !attempt.startsWith(sessionId ? SIGNED_IN_RESET_PREFIX : MAIL_ATTEMPT_PREFIX) ||
        typeof expiresAt !== 'number' || !Number.isFinite(expiresAt) || expiresAt <= Date.now()) return null;
    const tag = await emailSendMarker(flow, attempt, email);
    const confirmedSignup = flow === 'signup' && sent === tag;
    if (!confirmedSignup) {
      const receipt = JSON.parse(sent);
      if (receipt?.marker !== tag) return null;
      // GoTrue can replace the pending challenge even when it rejects a
      // duplicate recovery request. A confirmation with an uncertain outcome
      // also needs its verifier preserved while the reader checks their inbox.
      const now = Date.now();
      if (Number.isFinite(receipt.retryAt) && receipt.retryAt > now && receipt.retryAt <= now + CONFIRMATION_RESEND_DELAY_MS) {
        const recent = flow === 'recovery' ? 'A reset link was requested recently.' : 'A confirmation link was requested recently.';
        throw new AuthActionError(`${recent} Check your inbox and spam folder before trying again.`,
          false, false, 'email-cooldown', receipt.retryAt);
      }
      if (flow === 'signup' || receipt.confirmed !== true) return null;
    }
    // The Google chooser has its own tab-local verifier. An explicit retry
    // retires that chooser, but a rejected send can preserve the last email.
    // An exchange already in progress has no chooser deadline.
    const pending = saved.get(returnKey);
    if (saved.get(EMAIL_RETRY_KEY) || (pending !== null && (sessionId || Platform.OS !== 'web' ||
        webChooserExpiry(pending, saved.get(WEB_OAUTH_DEADLINE)) === null))) return null;
    const task = await taskStorage.then(readTaskStorage);
    return {
      attempt,
      metadata: emailAttemptMetadataKeys.map((key) => [key, saved.get(key) ?? null]),
      verifier,
      task: readAuthTaskIntent(task, { flow, attempt }, Date.now(), Platform.OS === 'web') ? task : null,
      expiresAt,
    };
  } catch (error) {
    if (error instanceof AuthActionError) throw error;
    return null;
  }
}

function pendingEmailRetry(attempt: string, previous: IssuedEmailAttempt | null, reservation: string | null) {
  return previous && JSON.stringify({ attempt, replaces: previous.attempt, reservation,
    expiresAt: Math.min(previous.expiresAt, Date.now() + PRIVATE_AUTH_WAIT_MS) });
}

async function finishPendingEmailRetry(matches: (raw: string | null) => boolean, emailRecord: string | null, retry: string | null) {
  if (!authSessionKey || !retry) return;
  await sessionStorage.updateIfCurrent(authSessionKey, matches, [[EMAIL_RETRY_KEY, null]],
    [[EMAIL_LINK_KEY, emailRecord], [EMAIL_RETRY_KEY, retry]]).catch(() => {});
}

function finishRejectedEmailAttempt(matches: (raw: string | null) => boolean, rejected: AuthStorageEntry[],
  taskIntent: AuthTaskIntent | null, prior: IssuedEmailAttempt | null, retiredReservation?: AuthStorageEntry) {
  const key = authSessionKey;
  if (!key) return Promise.resolve();
  const settle = taskStorage.then(async () => {
    const rejectedTask = taskIntent && JSON.stringify(taskIntent);
    const ownsTask = await readTaskStorage() === rejectedTask;
    const previous = prior && prior.expiresAt > Date.now() ? prior : null;
    const metadata: AuthStorageEntry[] = previous?.metadata ?? emailAttemptMetadataKeys.map((name) => [name, null]);
    const updates: AuthStorageEntry[] = [[NATIVE_VERIFIER_KEY, null], ...metadata];
    if (retiredReservation) updates.push(retiredReservation);
    const expected = [...rejected];
    if (Platform.OS !== 'web' && ownsTask) {
      updates.push([TASK_KEY, previous?.task ?? null]);
      expected.push([TASK_KEY, rejectedTask]);
    }
    // Publish the verifier after restoring the metadata on stores that write each value separately.
    if (previous) updates.push([NATIVE_VERIFIER_KEY, previous.verifier]);
    const onCommit = () => {
      if (Platform.OS === 'web' && ownsTask && readTaskStorage() === rejectedTask) writeTaskStorage(previous?.task ?? null);
    };
    const restored = await sessionStorage.updateIfCurrent(key, matches, updates, expected, onCommit);
    if (!restored && retiredReservation) {
      // A canceled browser form may have released its reservation before the
      // rejection arrived. The verifier and metadata must still match exactly.
      const released = expected.map((entry) => entry[0] === retiredReservation[0] ? retiredReservation : entry);
      await sessionStorage.updateIfCurrent(key, matches, updates, released, onCommit);
    }
  }).catch(() => {});
  taskStorage = settle;
  return settle;
}

function accountEmailError(error: EmailRequestError, fallback: string, checkRegistration = false) {
  if (emailRequestThrottled(error)) return new AuthActionError(EMAIL_REQUEST_THROTTLED, false, false, 'email-cooldown');
  return friendlyAuthError(error, fallback, checkRegistration);
}

// Keep signup and resend writes private until we can publish the new request
// and its verifier together. An SDK error must not clear another tab's link.
async function requestConfirmation(email: string, password: string | null, ticket: string | null, invite: string | null,
  task: ReturnType<typeof createAuthTask>, signedIn: (next: Session) => void, isCurrent: () => boolean,
  sameContext: () => boolean, signal?: AbortSignal) {
  const { redirectTo, attempt, emailRecord, inviteRecord, taskIntent } = prepareAuthRedirect('signup', invite, task);
  const changed = () => new AuthActionError('Your session changed. Try again.');
  const controller = new AbortController();
  const stop = () => controller.abort();
  const current = () => !controller.signal.aborted && isCurrent();
  const vacant = (raw: string | null) => raw === null && current();
  const sameLogin = (raw: string | null) => raw === null && sameContext();
  if (!authSessionKey || !current()) throw changed();
  const web = Platform.OS === 'web';
  const returnKey = web ? WEB_EXCHANGE_KEY : NATIVE_OAUTH_KEY;
  const reservation: AuthStorageEntry[] = web ? [[returnKey, Crypto.randomUUID()]] : [];
  const retireReturn: AuthStorageEntry[] = web ? [[returnKey, null]] : [];
  let reserved = false;
  let published: string | undefined;
  let pendingReceipt: string | null = null;
  let pendingRetryAt = 0;
  let committed = false;
  let verifiedBeforeSend = false;
  let restoreRejectedRequest: (() => Promise<void>) | undefined;
  let retry: string | null = null;
  function unconfirmed(checkRegistration = false) {
    const message = 'Couldn’t confirm the email request. Check your inbox and spam before trying again.';
    return pendingRetryAt > Date.now()
      ? new AuthActionError(message, false, checkRegistration, 'email-cooldown', pendingRetryAt)
      : new AuthActionError(message, false, checkRegistration);
  }
  const publishedAttempt = (): AuthStorageEntry[] => [[EMAIL_LINK_KEY, emailRecord], [NATIVE_VERIFIER_KEY, published ?? null],
    ...(web ? reservation : [[returnKey, null]] as const)];
  const matches = (): AuthStorageEntry[] => [...publishedAttempt(), [EMAIL_LINK_SENT_KEY, pendingReceipt]];
  async function send() {
    const expected = await readEmailAttemptState();
    const previous = await issuedEmailAttempt(expected, 'signup', email);
    const sent = await emailSendMarker('signup', attempt, email).catch(() => null);
    retry = pendingEmailRetry(attempt, previous, reservation[0]?.[1] ?? null);
    restoreRejectedRequest = async () => {
      if (published) await finishRejectedEmailAttempt(sameLogin,
        [...matches(), [INTENT_KEY, inviteRecord]], taskIntent, previous, retireReturn[0]);
    };
    const reserve = web ? [...reservation, clearChooserDeadline] : reservation;
    const publishExpected = web ? Array.from(new Map([...expected, ...reserve])) : expected;
    // Reserve the blank browser before generating a verifier. It can become
    // blank again after another tab signs in and signs out during that work.
    if (!await sessionStorage.updateIfCurrent(authSessionKey, vacant, reserve, expected)) throw changed();
    reserved = web;
    const publish = async (verifier: string) => {
      if (!await sessionStorage.updateIfCurrent(authSessionKey, vacant,
        [[NATIVE_VERIFIER_KEY, null], [EMAIL_LINK_SENT_KEY, null], [EMAIL_LINK_KEY, emailRecord],
          [INTENT_KEY, inviteRecord], [EMAIL_RETRY_KEY, retry], [NATIVE_VERIFIER_KEY, verifier],
          ...(web ? [] : [[returnKey, null]] as const)], publishExpected)) throw changed();
      published = verifier;
      await writeAuthTaskIntent(taskIntent, current);
      if (!current()) {
        await restoreRejectedRequest?.();
        throw changed();
      }
    };
    if (!current()) {
      if (reserved) void sessionStorage.updateIfCurrent(authSessionKey, () => true, retireReturn, reservation).catch(() => {});
      throw changed();
    }
    let superseded = false;
    let emailThrottled = false;
    async function verifyBeforeSend() {
      // The SDK derives the PKCE challenge after storing its verifier.
      const retryAt = Date.now() + CONFIRMATION_RESEND_DELAY_MS;
      const receipt = emailSendReceipt(sent, false, retryAt);
      const ready = published && await sessionStorage.updateIfCurrent(authSessionKey, vacant,
        [[EMAIL_LINK_SENT_KEY, receipt]], matches()).catch(() => false);
      if (ready) pendingReceipt = receipt;
      if (!ready || !current()) {
        superseded = true;
        await restoreRejectedRequest?.();
        throw changed();
      }
      pendingRetryAt = retryAt;
      verifiedBeforeSend = true;
    }
    return withWebOAuthClient(null, async (auth): Promise<SignUpResult> => {
      const message = password === null ? 'Could not send the confirmation link. Try again.' : 'Could not create your account. Try again.';
      const { data, error: sdkError } = await (password === null
        ? auth.resend({ type: 'signup', email, options: { emailRedirectTo: redirectTo } })
        : auth.signUp({ email, password, options: { emailRedirectTo: redirectTo, data: { timezone: getDeviceTimeZone(), mintea_signup: ticket } } }))
        .catch((error: unknown) => { throw verifiedBeforeSend ? unconfirmed() : error; });
      if (superseded) throw changed();
      const error: EmailRequestError | null = emailThrottled ? { status: 429, message: EMAIL_REQUEST_THROTTLED } : sdkError;
      if (error) {
        const existing = password !== null && error.code === 'user_already_exists' && !emailRequestThrottled(error);
        // An ambiguous or abandoned request may already have sent its email.
        const rejected = emailRequestRejected(error) || existing;
        if (rejected) await restoreRejectedRequest?.();
        // Keep signup indistinguishable for existing and newly invited users.
        if (existing) return { status: 'confirmation-required' };
        const failure = accountEmailError(error, message, password !== null);
        throw !rejected && verifiedBeforeSend ? unconfirmed(failure.checkRegistration) : failure;
      }
      if (data.session) {
        const next = withoutProviderTokens(data.session);
        if (!published || !await sessionStorage.updateIfCurrent(authSessionKey, vacant,
          [[authSessionKey, JSON.stringify(next)], [NATIVE_VERIFIER_KEY, null],
            ...emailAttemptMetadataKeys.map((key): AuthStorageEntry => [key, null]), ...retireReturn],
          matches(), () => { committed = true; signedIn(next); })) throw changed();
        return { status: 'signed-in' };
      }
      if (!published) throw changed();
      const finished = await sessionStorage.updateIfCurrent(authSessionKey, vacant,
        [[EMAIL_LINK_SENT_KEY, sent], [EMAIL_RETRY_KEY, null], ...retireReturn], matches()).catch(() =>
        // Losing the optional receipt must not report an issued link as unsent.
        sessionStorage.updateIfCurrent(authSessionKey, vacant, retireReturn, publishedAttempt()).catch(() => false));
      if (!finished) throw changed();
      return { status: 'confirmation-required' };
    }, publish, controller.signal, verifyBeforeSend, {
      endpoint: password === null ? 'resend' : 'signup', onThrottle: () => { emailThrottled = true; },
    });
  }
  signal?.addEventListener('abort', stop, { once: true });
  try {
    const result = await waitForPrivateAuth(send, controller.signal);
    if (!result) {
      if (committed) return { status: 'signed-in' } as const;
      stop();
      if (signal?.aborted) throw changed();
      throw unconfirmed();
    }
    return result;
  } finally {
    signal?.removeEventListener('abort', stop);
    if (!verifiedBeforeSend) await restoreRejectedRequest?.();
    await finishPendingEmailRetry(sameLogin, emailRecord, retry);
    if (reserved) void sessionStorage.updateIfCurrent(authSessionKey, () => true, retireReturn, reservation).catch(() => {});
  }
}

async function getReturnIntent(info: ReturnType<typeof readAuthReturn>, consume: boolean): Promise<string | null> {
  const raw = await readFlowStorage(INTENT_KEY);
  const invite = readAuthIntent(raw, info, Date.now());
  if (consume && invite) await sessionStorage.removeIfCurrent(INTENT_KEY, (saved) => raw === saved, []).catch(() => {});
  return invite;
}

async function authSessionId(client: MinteaClient, session: Session): Promise<string | null> {
  if (typeof atob === 'function') return recoverySessionId(session, atob);
  const { data, error } = await client.auth.getClaims(session.access_token);
  const claims = data?.claims;
  return !error && claims?.sub === session.user.id && typeof claims.session_id === 'string' ? claims.session_id : null;
}

type ReturnSession = { session: Session | null; emailRecord: string | null };

// Network cancellation may arrive before the isolated SDK request settles.
// Waiting for that request must not block the next sign-in.
async function waitForPrivateAuth<T>(request: () => Promise<T>, signal?: AbortSignal, timeoutMs = PRIVATE_AUTH_WAIT_MS) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  let retire: (() => void) | undefined;
  if (signal?.aborted) return null;
  try {
    const unavailable = new Promise<null>((resolve) => {
      retire = () => resolve(null);
      signal?.addEventListener('abort', retire, { once: true });
      timer = setTimeout(retire, timeoutMs);
    });
    return await Promise.race([request(), unavailable]);
  } finally {
    clearTimeout(timer);
    if (retire) signal?.removeEventListener('abort', retire);
  }
}

async function exchangePrivateCode(verifier: string | null, code: string, signal?: AbortSignal) {
  const result = await waitForPrivateAuth(() => withWebOAuthClient(verifier, (auth) => auth.exchangeCodeForSession(code)), signal);
  if (!result || result.error || !result.data.session) return result;
  return { ...result, data: { ...result.data, session: withoutProviderTokens(result.data.session) } };
}

async function checkPrivateRecovery<T>(run: (auth: Pick<MinteaClient['auth'], 'refreshSession' | 'mfa'>) => Promise<T>) {
  const controller = new AbortController();
  try {
    // The primary SDK's getSession and refreshSession both consult shared
    // storage. They could renew a replacement login before we verify it.
    return await waitForPrivateAuth(() => withWebOAuthClient(null, run, undefined, controller.signal));
  } finally {
    controller.abort();
  }
}

async function waitForPriorEmailAttempt(raw: string | null, info: ReturnType<typeof readAuthReturn>, session: Session | null,
  login: string | null, isCurrent: () => boolean) {
  if (!raw || !info.attempt || !authSessionKey || (session && !login)) return raw;
  const returnKey = Platform.OS === 'web' ? WEB_EXCHANGE_KEY : NATIVE_OAUTH_KEY;
  try {
    const current = JSON.parse(raw);
    const prefix = login ? SIGNED_IN_RESET_PREFIX : MAIL_ATTEMPT_PREFIX;
    if (current?.flow !== info.flow || current?.sessionId !== (login ?? undefined) ||
        typeof current?.attempt !== 'string' || current.attempt === info.attempt ||
        !current.attempt.startsWith(prefix) || !info.attempt.startsWith(prefix)) return raw;
    const marker = await sessionStorage.getItem(EMAIL_RETRY_KEY);
    const retry = JSON.parse(marker ?? 'null');
    if (retry?.attempt !== current.attempt || retry?.replaces !== info.attempt) {
      // The rejection can restore the earlier record during the first read.
      const latest = await sessionStorage.getItem(EMAIL_LINK_KEY);
      return isCurrent() ? latest : raw;
    }
    if ((retry.reservation !== null && typeof retry.reservation !== 'string') || !Number.isFinite(retry.expiresAt)) return raw;
    const until = performance.now() + Math.min(PRIVATE_AUTH_WAIT_MS, retry.expiresAt - Date.now());
    const waiting = () => isCurrent() && Date.now() < retry.expiresAt && performance.now() < until;
    while (waiting()) {
      const [pending, reservation, credential] = await Promise.all([
        sessionStorage.getItem(EMAIL_RETRY_KEY), sessionStorage.getItem(returnKey), sessionStorage.getItem(authSessionKey),
      ]);
      if (!waiting() || !matchesStoredSession(credential, session)) return raw;
      if (pending !== marker || reservation !== retry.reservation) {
        if (reservation !== null) return raw;
        const latest = await sessionStorage.getItem(EMAIL_LINK_KEY);
        return waiting() ? latest : raw;
      }
      // The callback code stays in memory while another tab or the original
      // screen resolves the send. The exchange uses the restored stored proof.
      await new Promise((resolve) => setTimeout(resolve, EMAIL_RETURN_POLL_MS));
    }
  } catch { /* Unavailable storage cannot authorize a return. */ }
  return raw;
}

async function sessionForReturn(client: MinteaClient, info: ReturnType<typeof readAuthReturn>,
  isCurrent: () => boolean): Promise<ReturnSession | false> {
  const { data, error } = await client.auth.getSession();
  if (error) return false;
  const login = info.attempt?.startsWith(SIGNED_IN_RESET_PREFIX) && data.session ? await authSessionId(client, data.session) : null;
  const raw = await waitForPriorEmailAttempt(await sessionStorage.getItem(EMAIL_LINK_KEY), info, data.session, login, isCurrent);
  if (info.attempt?.startsWith(SIGNED_IN_RESET_PREFIX)) {
    if (info.flow !== 'recovery' || !matchesSignedInReset(raw, info.attempt, login, Date.now())) return false;
  } else if (raw !== null || info.attempt?.startsWith(MAIL_ATTEMPT_PREFIX)) {
    if (!raw || !info.attempt?.startsWith(MAIL_ATTEMPT_PREFIX)) return false;
    try {
      const record = JSON.parse(raw);
      if (record?.attempt !== info.attempt || record.flow !== info.flow ||
          typeof record.expiresAt !== 'number' || record.expiresAt <= Date.now()) return false;
    } catch { return false; }
  }
  // An older app could send a confirmation or signed-out reset without an ID.
  // Such a link can only use an unbound legacy verifier, never a new one.
  return { session: data.session, emailRecord: raw };
}

function recoveryRecord(userId: string, sessionId: string, invite: string | null, destination: RecoveryDestination | null) {
  return JSON.stringify({ userId, sessionId, expiresAt: Date.now() + RECOVERY_INVITE_TTL_MS, invite, destination });
}

function completedRecoveryRecord(raw: string | null, userId: string, sessionId: string | null) {
  if (!raw || !sessionId) return false;
  try {
    const completed = JSON.parse(raw)?.completed;
    return completed?.userId === userId && completed.sessionId === sessionId;
  } catch {
    return false;
  }
}

let recoveryStorage = Promise.resolve();
function writeRecovery<T>(save: () => Promise<T>) {
  const request = recoveryStorage.then(save);
  recoveryStorage = request.then(() => {}, () => {});
  return request;
}

const recoveryWithoutContinuation = { invite: null, destination: null };

function pendingRecovery(credential: string | null, metadata: string | null, session: Session) {
  if (credential && !matchesStoredSession(credential, session)) return null;
  const continuation = readRecoveryRecord(metadata, session.user.id, localSessionId(session), Date.now());
  return continuation ?? ((credential ? storedPasswordRecovery(credential) : sessionRequiresPasswordRecovery(session))
    ? recoveryWithoutContinuation : null);
}

function recoveryFromStorage(session: Session, credential: string | null, metadata: string | null) {
  const recovery = pendingRecovery(credential, metadata, session);
  if (recovery && metadata && credential && !storedPasswordRecovery(credential)) {
    // Adopt a valid legacy guard without changing its invitation or path.
    void writeRecovery(() => sessionStorage.updateIfCurrent(authSessionKey,
      (raw) => matchesStoredSession(raw, session),
      (raw) => storedPasswordRecovery(raw) ? [] : [[authSessionKey, withPasswordRecovery(restoredSignIn(raw!).raw, true)]],
      [[RECOVERY_KEY, metadata]])).catch(() => {});
  }
  return recovery;
}

async function restoreRecovery(session: Session | null) {
  if (!session) return null;
  try {
    await recoveryStorage;
    const [credential, metadata] = await Promise.all([readFlowStorage(authSessionKey), readFlowStorage(RECOVERY_KEY)]);
    return recoveryFromStorage(session, credential, metadata);
  } catch {
    return sessionRequiresPasswordRecovery(session) ? recoveryWithoutContinuation : null;
  }
}

// A public SDK read can return null while the keystore is locked. Inspect
// the durable credential last, after any recovery metadata read, and pair
// only an exact token and reader with the SDK's result.
async function inspectNativeLogin(next: Session | null) {
  let metadata: string | null = null;
  let missingMetadata = false;
  if (next) {
    await recoveryStorage;
    try {
      metadata = 'inspectStoredSession' in sessionStorage
        ? await sessionStorage.inspectStoredSession(RECOVERY_KEY) : await sessionStorage.getItem(RECOVERY_KEY);
    } catch {
      missingMetadata = true;
    }
  }
  // A failed removal can deliberately hide a still-durable credential from
  // the SDK. Keep that record available to Forget, never to a late refresh.
  const visible = next ? await readFlowStorage(authSessionKey) : null;
  const stored = await readStoredSignIn();
  if (!next || !stored || stored === 'unavailable' || storedAccessToken(visible) !== next.access_token ||
      stored.session?.user.id !== next.user.id || stored.session.access_token !== next.access_token) {
    return { issue: stored };
  }
  if (missingMetadata && !storedPasswordRecovery(stored.raw)) return { issue: 'unavailable' as const };
  return {
    session: withStoredEmail(next, stored.raw),
    recovery: recoveryFromStorage(next, stored.raw, metadata),
  };
}

function rememberRecovery(client: MinteaClient, session: Session, invite: string | null,
  destination: RecoveryDestination | null, isCurrent: () => boolean) {
  return writeRecovery(async () => {
    if (!isCurrent()) return;
    const sessionId = await authSessionId(client, session);
    if (!sessionId || !isCurrent()) return;
    const metadata = await sessionStorage.getItem(RECOVERY_KEY);
    if (completedRecoveryRecord(metadata, session.user.id, sessionId)) return;
    const legacy = readRecoveryRecord(metadata, session.user.id, sessionId, Date.now());
    // A delayed notification must not overwrite a newer tab’s recovery.
    await sessionStorage.updateIfCurrent(authSessionKey, (stored) => isCurrent() && matchesStoredSession(stored, session), (stored) => {
      const marked = storedPasswordRecovery(stored);
      const updates: AuthStorageEntry[] = [];
      if (invite || destination || (!legacy && !marked)) updates.push([RECOVERY_KEY, recoveryRecord(session.user.id, sessionId, invite, destination)]);
      if (!marked) updates.push([authSessionKey, withPasswordRecovery(restoredSignIn(stored!).raw, true)]);
      return updates;
    }, [[RECOVERY_KEY, metadata]]);
  }).catch(() => {});
}

function clearRecovery(client: MinteaClient, session: Session, isCurrent = () => true) {
  return writeRecovery(async () => {
    const id = await authSessionId(client, session);
    await sessionStorage.removeIfCurrent(RECOVERY_KEY,
      (raw) => isCurrent() && (completedRecoveryRecord(raw, session.user.id, id) ||
        Boolean(readRecoveryRecord(raw, session.user.id, id, Date.now()))), []);
  }).catch(() => {});
}

export function AuthProvider({ client, children }: { client: MinteaClient; children: ReactNode }) {
  const boundary = useMemo(() => createAuthSessionBoundary<Session>(localSessionId), [client]);
  const runAuthCommand = useMemo(() => createAuthCommandQueue((command, signal) => {
    const locks = Platform.OS === 'web' ? globalThis.navigator?.locks : undefined;
    return locks ? requestAuthCommandLock(locks, `mintea:auth:${authSessionKey}`, command, signal) : command();
  }), [client]);
  const [dataScope, setDataScope] = useState(() => boundary.snapshot().scope);
  const [closing, setClosing] = useState<{ scope: object } | null>(null);
  const [verificationExit, setVerificationExit] = useState<VerificationExit | null>(null);
  const pendingExitWarning = useRef<{ scope: object; hadWarning: boolean } | null>(null);
  // The saved token may still be readable when both warning stores are full.
  // Keep this reader retired until the auth boundary installs a different login.
  const departingReader = useRef<object | null>(null);
  const passwordWrite = useRef<object | null>(null);
  const [passwordWriteScope, setPasswordWriteScope] = useState<object | null>(null);
  const [{ session, credentialScope }, setCredential] = useState<CredentialState<Session | null>>({
    session: null, credentialScope: null,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [signInRestore, setSignInRestore] = useState<SignInRestore | null>(null);
  const [nativeStartupRestore, setNativeStartupRestore] = useState<SignInRestore | null>(null);
  const [recoveryScope, setRecoveryScope] = useState<object | null>(null);
  const [linkReturn, setAuthReturn] = useState<AuthReturnState | null>(null);
  const [resumedInvite, setResumedInvite] = useState<string | null>(null);
  const [familySwitch, setFamilySwitch] = useState<FamilySwitch | null>(null);
  const signingInForFamily = useRef(false);
  const signingOutOtherSessions = useRef<{ scope: object; request: Promise<void> } | null>(null);
  const [passwordResetDraft, setPasswordResetDraft] = useState('');
  const [linkError, setLinkError] = useState<string | null>(null);
  const [queueLink] = useState(createNativeLinkQueue);
  const [nativeReturns] = useState(createNativeReturnScopes);
  const [pendingNativeLinks, setPendingNativeLinks] = useState<{ epoch: number; count: number } | null>(null);
  const nativeLinkSession = useRef(0);
  const callbackEpoch = useRef(0);
  const androidAuthReturn = useRef<ReturnType<typeof watchAndroidAuthReturn> | null>(null);
  const canceledNativeOAuth = useRef(new Map<string, number>());
  const nativeOAuthLaunch = useRef<{ id: string; accepted: boolean; callback?: Promise<void> } | null>(null);
  const receiveSession = useRef<((event: AuthChangeEvent, session: Session | null) => void) | null>(null);
  const webReturn = useRef<ReturnType<typeof takeInitialWebAuthReturn>>(null);
  const departedWebAttempt = useRef<string | null>(null);
  const launchedWebOAuth = useRef<string | null>(null);
  const webExchange = useRef<Promise<Awaited<ReturnType<MinteaClient['auth']['exchangeCodeForSession']>> | null> | null>(null);
  const [authTask] = useState(() => createAuthTask(Date.now,
    initialWebLocation ? webAuthTask(initialWebLocation.pathname, initialWebLocation.search) : null,
    Platform.OS === 'web' && typeof window !== 'undefined' ? {
      location: initialWebLocation ?? window.location, storage: () => window.sessionStorage, newId: Crypto.randomUUID,
    } : undefined));
  const runSignInCommand = useCallback(<T,>(command: (canClaimPasswordTask: boolean) => Promise<T>, reviewFamily = false,
    passwordAttempt?: WebPasswordAttempt, currentConfirmation?: () => boolean, signal?: AbortSignal) => {
    if (Platform.OS === 'web') clearWebSignInRecovery();
    return runAuthCommand(async () => {
      if ((passwordAttempt && !passwordAttempt.isCurrent()) || (currentConfirmation && !currentConfirmation())) {
        throw new AuthActionError('Your sign-in changed. Try again.');
      }
      clearWebOAuthAttempt();
      if (Platform.OS !== 'web') nativeReturns.cancel();
      const finishPassword = passwordAttempt?.form && !reviewFamily
        ? authTask.beginWebPasswordSignIn(window.location, passwordAttempt.form) : null;
      const cancel = Platform.OS === 'web' && !finishPassword ? authTask.beginWebSignIn(window.location) : undefined;
      signingInForFamily.current = reviewFamily;
      try { return await command(Boolean(finishPassword)); }
      catch (error) {
        cancel?.();
        if (!currentConfirmation && (cancel || finishPassword)) void writeAuthTaskIntent(null);
        throw error;
      } finally {
        if (finishPassword && passwordAttempt) finishPassword(passwordAttempt.outcome, window.location);
        signingInForFamily.current = false;
      }
    }, Platform.OS === 'web' ? signal : undefined);
  }, [authTask, nativeReturns, runAuthCommand]);
  const sendConfirmation = useCallback((email: string, password: string | null, ticket: string | null,
    invite?: string | null, reviewFamily?: boolean, signal?: AbortSignal) => {
    if (!familyInvitationsOpen && password !== null && (invite || reviewFamily)) {
      return Promise.reject(new AuthActionError('Family invitations are paused.'));
    }
    if (password !== null && (typeof ticket !== 'string' ||
        !/^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/.test(ticket))) {
      return Promise.reject(new AuthActionError('Check signup availability again before creating an account.'));
    }
    const epoch = callbackEpoch.current;
    const location = Platform.OS === 'web' ? window.location.href : null;
    const sameContext = () => receiveSession.current !== null && callbackEpoch.current === epoch && boundary.snapshot().scope === dataScope;
    const current = () => !signal?.aborted && sameContext() && (location === null || location === window.location.href);
    return runSignInCommand(() => requestConfirmation(normalizeEmail(email), password, ticket, familyInvitationsOpen ? invite ?? null : null, authTask,
      (next) => receiveSession.current?.('SIGNED_IN', next), current, sameContext, signal), reviewFamily, undefined, current, signal);
  }, [authTask, boundary, dataScope, runSignInCommand]);
  const [assurance, setAssurance] = useState<Assurance | null>(null);
  const [mfaCheck, setMfaCheck] = useState(0);
  const dataClient = useMemo(() => sessionDataClient(client, () => boundary.accessToken(dataScope, async () => {
    const leaving = () => departingReader.current === dataScope || pendingExitWarning.current?.scope === dataScope;
    if (leaving()) throw new AuthActionError('Your session changed. Try again.');
    const { data, error } = await client.auth.getSession();
    if (leaving()) throw new AuthActionError('Your session changed. Try again.');
    if (error) throw error;
    if (sessionRequiresPasswordRecovery(data.session)) throw new AuthActionError('Your session changed. Try again.');
    const login = data.session && localSessionId(data.session);
    if (login && hasExitWarning(login)) throw new AuthActionError('Your session changed. Try again.');
    if (data.session && Platform.OS === 'web' && 'readSessionSnapshot' in sessionStorage) {
      const saved = sessionStorage.readSessionSnapshot(authSessionKey, RECOVERY_KEY);
      if (!saved || storedAccessToken(saved.session) !== data.session.access_token ||
          saved.recoveryUnavailable || pendingRecovery(saved.session, saved.recovery, data.session)) {
        throw new AuthActionError('Your session changed. Try again.');
      }
    }
    return data.session;
  })), [boundary, client, dataScope]);
  const token = session?.access_token;
  const userId = session?.user.id;
  const isRecoveringPassword = Boolean(userId && recoveryScope === dataScope);
  const authReturn = linkReturn?.userId && linkReturn.userId !== userId ? null : linkReturn;
  // The assurance response can win the race against a blocked credential
  // removal. Never open the household after the reader canceled that check.
  const pausedExit = verificationExit?.scope === dataScope ? verificationExit : null;
  const priorPause = useRef<VerificationExit | null>(null);
  useEffect(() => {
    // A password editor from an earlier render must also see the cover.
    priorPause.current = pausedExit;
  }, [dataScope, pausedExit]);
  const { mfaStatus, retainingSession, queryViewer } = sessionAccess(session, pausedExit ? null : assurance, isRecoveringPassword);
  const emailChangeRedirect = Platform.OS === 'web' && typeof window === 'undefined' ? null : signInEmailChangeRedirect({
    authUrl: process.env.EXPO_PUBLIC_SUPABASE_URL ?? '',
    webOrigin: Platform.OS === 'web' ? window.location.origin : undefined,
    hostedVerified: process.env.EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE === 'true',
    localTest: process.env.EXPO_PUBLIC_MINTEA_LOCAL_EMAIL_CHANGE === 'true',
    siteUrl: process.env.EXPO_PUBLIC_MINTEA_SITE_URL,
  });
  const canChangeSignInEmail = Boolean(emailChangeRedirect && mfaStatus === 'ready' && !isRecoveringPassword && emailChangeEligible(session?.user));

  useEffect(() => {
    if (!token || !userId || pausedExit) {
      setAssurance(null);
      return;
    }
    let active = true;
    const finish = (status: Awaited<ReturnType<typeof readMfaStatus>>) => {
      if (!active) return;
      active = false;
      clearTimeout(timeout);
      const current = boundary.snapshot();
      if (current.scope === dataScope && current.session?.access_token === token) {
        setAssurance({ userId, token, status });
      }
    };
    const timeout = setTimeout(() => finish('unavailable'), ASSURANCE_WAIT_MS);
    void readMfaStatus(() => client.auth.mfa.getAuthenticatorAssuranceLevel(token)).then(finish);
    return () => {
      active = false;
      clearTimeout(timeout);
    };
  }, [boundary, client, dataScope, mfaCheck, pausedExit, token, userId]);

  const recheckMfa = useCallback(() => {
    setAssurance(null);
    setMfaCheck((current) => current + 1);
  }, []);

  const exchangeStoredCode = useCallback(async (code: string, expected: Session | null, isCurrent: () => boolean,
    { requireRecovery = false, emailRecord, nativeVerifier, signal, onNativeOAuthCommit }: {
      requireRecovery?: boolean; emailRecord?: string | null; nativeVerifier?: string; signal?: AbortSignal;
      onNativeOAuthCommit?: () => void;
    } = {}) => {
    // Reserve and commit under the auth queue. The isolated network exchange
    // has no live storage access and must leave the queue available for sign-in.
    // Old links have no record tying them to a particular sign-in. A later
    // session, even for the same reader, must not be replaced by that link.
    const unbound = Platform.OS === 'web' && emailRecord === null;
    if (unbound && (expected || !await webExchangeVacantAfterExpiry())) return null;
    const matches = (raw: string | null) => isCurrent() && matchesStoredSession(raw, expected);
    const expectations: AuthStorageEntry[] = emailRecord === undefined ? [] : [[EMAIL_LINK_KEY, emailRecord]];
    if (Platform.OS !== 'web') expectations.push([NATIVE_OAUTH_KEY, null]);
    const reservation: AuthStorageEntry[] = Platform.OS === 'web' ? [[WEB_EXCHANGE_KEY, Crypto.randomUUID()]] : [];
    const reserved = nativeVerifier ? { verifier: nativeVerifier } : await runAuthCommand(async () => {
      const verifier = await sessionStorage.getItem(NATIVE_VERIFIER_KEY);
      // A second tab may have already taken this verifier. Do not change
      // its in-flight reservation or send a request with an empty proof.
      if (!verifier) return null;
      // Consume the verifier before sending the code. An interrupted response
      // can follow a successful exchange, so never restore it for another try.
      const retireProof: AuthStorageEntry[] = [[NATIVE_VERIFIER_KEY, null]];
      if (emailRecord !== undefined) retireProof.push([EMAIL_LINK_SENT_KEY, null], [EMAIL_RETRY_KEY, null]);
      const checks: AuthStorageEntry[] = [[NATIVE_VERIFIER_KEY, verifier], ...expectations];
      // Another tab may have started a sign-in since the read above. Require a
      // vacant slot only when reserving, then require our own nonce at commit.
      if (unbound) checks.push([WEB_EXCHANGE_KEY, null]);
      if (Platform.OS === 'web') retireProof.push(clearChooserDeadline);
      if (!await sessionStorage.updateIfCurrent(authSessionKey, matches, [...retireProof, ...reservation], checks)) return null;
      return { verifier };
    });
    if (!reserved) return null;
    return finishCodeExchange(reservation[0], async () => {
      if (!isCurrent()) return null;
      const result = await exchangePrivateCode(reserved.verifier, code, signal);
      if (!result || !isCurrent()) return null;
      const next = result.error ? null : result.data.session;
      const recovery = !result.error && 'redirectType' in result.data && result.data.redirectType === 'recovery';
      const accepted = next && (!requireRecovery || recovery) && (!expected || expected.user.id === next.user.id) ? next : null;
      if (!accepted) return null;
      return runAuthCommand(async () => {
        const updates: AuthStorageEntry[] = Platform.OS === 'web' ? [[WEB_EXCHANGE_KEY, null]] : [];
        const checks: AuthStorageEntry[] = [[NATIVE_VERIFIER_KEY, null], ...expectations, ...reservation];
        if (recovery) {
          const sessionId = localSessionId(accepted);
          if (!sessionId) return null;
          const previous = await sessionStorage.getItem(RECOVERY_KEY);
          // A second callback must not replace the guard on a recovery already
          // in progress. Otherwise a failed credential write could unlock it.
          if (expected && (sessionRequiresPasswordRecovery(expected) ||
              readRecoveryRecord(previous, expected.user.id, localSessionId(expected), Date.now()))) return null;
          checks.push([RECOVERY_KEY, previous]);
          // A tab can open (or a native process can restart) as soon as the
          // credential is visible. Publish its session-bound guard first.
          updates.push([RECOVERY_KEY, recoveryRecord(accepted.user.id, sessionId, null, null)]);
        }
        if (emailRecord !== undefined) updates.push([EMAIL_LINK_KEY, null], [EMAIL_LINK_SENT_KEY, null], [EMAIL_RETRY_KEY, null]);
        updates.push([authSessionKey, withPasswordRecovery(JSON.stringify(accepted), recovery)]);
        const committed = await sessionStorage.updateIfCurrent(authSessionKey,
          (raw) => matches(raw) && !(recovery && storedPasswordRecovery(raw)), updates, checks, () => {
          onNativeOAuthCommit?.();
          receiveSession.current?.(recovery ? 'PASSWORD_RECOVERY' : 'SIGNED_IN', accepted);
        });
        return committed ? result : null;
      });
    });
  }, [runAuthCommand]);


  const finishLink = useCallback(async (
    info: ReturnType<typeof readAuthReturn>,
    nextSession: Session | null,
    taskEpoch: number,
    expectedCallback: number,
    nativeAttempt?: NativeOAuthAttempt,
    webAttempt?: WebOAuthAttempt | null,
  ) => {
    const start = boundary.snapshot();
    if (expectedCallback !== callbackEpoch.current || nextSession && start.session?.access_token !== nextSession.access_token) return;
    const priorInvitation = nativeAttempt ? nativeAttempt.invite : webAttempt === undefined
      ? await getReturnIntent(info, Boolean(nextSession)) : webAttempt?.invite ?? null;
    const invite = familyInvitationsOpen ? priorInvitation : null;
    const reader = nextSession?.user.id ?? null;
    const savedPath = !nextSession && info.flow !== 'oauth' ? null : nativeAttempt ? nativeAttempt.destination
      : Platform.OS === 'web' || (!invite && info.attempt) ? await takeAuthTaskIntent(info) : null;
    const path = invite && !nativeAttempt ? null : savedPath;
    // Link and storage operations can finish after another account takes over.
    if (expectedCallback !== callbackEpoch.current || boundary.snapshot().scope !== start.scope ||
      (reader ? !authTask.isUser(reader) : authTask.getEpoch() !== taskEpoch)) return;
    const restored = Boolean(nextSession && (path || info.flow === 'recovery')) && authTask.restore(path, reader, taskEpoch);
    if (!nextSession && Platform.OS === 'web') authTask.discardPublicTask();
    if (info.flow) {
      setAuthReturn({
        flow: info.flow,
        outcome: nextSession ? 'success' : 'failed',
        invite,
        userId: reader,
        ...(familyInvitationsOpen && webAttempt?.reviewFamily ? { reviewFamily: true } : {}),
        ...(!nextSession && (nativeAttempt?.switching || webAttempt?.switching) ? { retryAccountSwitch: true } : {}),
      });
    }
    const provider = nativeAttempt?.provider === 'apple' ? 'Apple' : 'Google';
    setLinkError(nextSession ? null : nativeAttempt ? `Could not finish ${provider} sign-in. Try again.` : authReturnFailureMessage(info.flow));
    if (info.flow === 'recovery' && nextSession) {
      setRecoveryScope(start.scope);
      await rememberRecovery(client, nextSession, invite, restored ? passwordRecoveryDestination(path) : null,
        () => boundary.snapshot().scope === start.scope && boundary.snapshot().recovering);
    }
  }, [authTask, boundary, client]);

  const handleNativeLink = useCallback((url: string | null): Promise<void> | undefined => {
    const scheme = Array.isArray(APP_SCHEME) ? APP_SCHEME[0] : APP_SCHEME;
    if (!url || !scheme) return;
    const expectedCallback = callbackEpoch.current;
    if (isNativeOAuthPath(url)) {
      const callback = readNativeOAuthReturn(url);
      if (!callback || !authSessionKey) return;
      if (!PROVIDERS.length) {
        if (!callback.code) return;
        const { scope } = boundary.snapshot();
        const taskEpoch = authTask.getEpoch();
        return nativeReturns.run(callback.attempt, (signal) => runAuthCommand(async () => {
          const current = () => {
            const live = boundary.snapshot();
            return !signal.aborted && !live.session && live.scope === scope &&
              expectedCallback === callbackEpoch.current && authTask.getEpoch() === taskEpoch;
          };
          if (!current()) return;
          const saved = await sessionStorage.getItem(NATIVE_OAUTH_KEY);
          const attempt = readNativeOAuthAttempt(saved);
          if (!attempt || attempt.id !== callback.attempt || attempt.expiresAt <= Date.now()) return;
          const verifier = await sessionStorage.getItem(NATIVE_VERIFIER_KEY);
          if (!verifier) return;
          const fresh = () => current() && attempt.expiresAt > Date.now();
          // Retire only the disabled provider's local attempt. Never ask Auth
          // to exchange this code or clear a newer email flow's verifier.
          const retired = await sessionStorage.updateIfCurrent(authSessionKey, (raw) => raw === null && fresh(),
            [[NATIVE_VERIFIER_KEY, null], [NATIVE_OAUTH_KEY, null]], [[NATIVE_OAUTH_KEY, saved], [NATIVE_VERIFIER_KEY, verifier]]);
          if (!retired || !current()) return;
          await finishLink({ flow: 'oauth', attempt: attempt.id, hasCode: true, hasTokens: false, hasError: false },
            null, taskEpoch, expectedCallback, { ...attempt, invite: null, destination: null });
        })).catch(() => {});
      }
      return nativeReturns.run(callback.attempt, async (signal) => {
        const canceled = () => signal.aborted || canceledNativeOAuth.current.has(callback.attempt) ||
          expectedCallback !== callbackEpoch.current ||
          (nativeOAuthLaunch.current !== null && nativeOAuthLaunch.current.id !== callback.attempt);
        if (canceled() || boundary.snapshot().session) return;
        const saved = await sessionStorage.getItem(NATIVE_OAUTH_KEY);
        const attempt = readNativeOAuthAttempt(saved);
        if (!attempt || attempt.id !== callback.attempt || !PROVIDERS.includes(attempt.provider)) return;
        const { data: restored, error } = await client.auth.getSession();
        if (error || restored.session || canceled()) return;
        const isCurrent = () => !canceled() && !boundary.snapshot().session;
        const prepared = await runAuthCommand(async () => {
          if (!isCurrent()) return null;
          const verifier = await sessionStorage.getItem(NATIVE_VERIFIER_KEY);
          const taskEpoch = authTask.getEpoch();
          // The browser result and Linking can both supply the same URL.
          // Take its attempt and verifier together before releasing the queue.
          const taken = await sessionStorage.updateIfCurrent(authSessionKey, (raw) => raw === null && isCurrent(),
            [[NATIVE_VERIFIER_KEY, null], [NATIVE_OAUTH_KEY, null]], [[NATIVE_OAUTH_KEY, saved], [NATIVE_VERIFIER_KEY, verifier]]);
          return taken ? { verifier, taskEpoch } : null;
        });
        if (!prepared || canceled()) return;
        let next: Session | null = null;
        if (callback.code && prepared.verifier && attempt.expiresAt > Date.now()) {
          const result = await exchangeStoredCode(callback.code, null, isCurrent, {
            nativeVerifier: prepared.verifier, signal,
            onNativeOAuthCommit: () => {
              const launch = nativeOAuthLaunch.current;
              if (launch?.id === callback.attempt) launch.accepted = true;
            },
          }).catch(() => null);
          if (result && !result.error) next = result.data.session;
        }
        if (canceled()) return;
        await finishLink({ flow: 'oauth', attempt: attempt.id, hasCode: Boolean(callback.code), hasTokens: false, hasError: !callback.code },
          next, prepared.taskEpoch, expectedCallback, attempt);
      });
    }
    const link = parseAuthLink(url, { scheme });
    if (link.kind === 'none') return;

    const info = readAuthReturn(url);
    if (info.flow === 'oauth') return;
    const signedInReset = info.flow === 'recovery' && Boolean(info.attempt?.startsWith(SIGNED_IN_RESET_PREFIX));
    const linkSession = nativeLinkSession.current;
    const start = boundary.snapshot();
    // Only a code bound to a verifier on this device may start a new session.
    // Accepting tokens supplied by another app could switch the active reader.
    return nativeReturns.run(null, (signal) => {
      const active = () => !signal.aborted && expectedCallback === callbackEpoch.current;
      const queued = () => active() && linkSession === nativeLinkSession.current;
      return queueLink(
        () => Crypto.digestStringAsync(Crypto.CryptoDigestAlgorithm.SHA256, link.kind === 'code' ? link.code : url),
        async () => {
          if (await sessionStorage.getItem(NATIVE_OAUTH_KEY) || !queued()) return false;
          const taskEpoch = authTask.getEpoch();
          const expected = link.kind === 'code' && !info.hasError && !info.hasTokens
            ? await sessionForReturn(client, info, () => queued() &&
              (boundary.snapshot().scope === start.scope || (signedInReset && !start.session))).catch<false>(() => false) : false;
          const isCurrent = () => {
            if (!queued()) return false;
            const current = boundary.snapshot();
            // Startup can publish the saved credential while a live return
            // reads it. Keep the return only for that same verified login.
            return current.scope === start.scope || (signedInReset && !start.session && expected !== false &&
              !!expected.session && !!current.session && !current.recovering &&
              matchesStoredSession(JSON.stringify(current.session), expected.session));
          };
          if (!isCurrent()) return false;
          if (link.kind !== 'code' || expected === false) {
            await finishLink(info, null, taskEpoch, expectedCallback);
            return false;
          }
          const result = await exchangeStoredCode(link.code, expected.session, isCurrent,
            { requireRecovery: info.flow === 'recovery', emailRecord: expected.emailRecord, signal }).catch(() => null);
          const linked = result?.data.session ?? null;
          const current = boundary.snapshot();
          if (!active() || (linked ? current.session?.access_token !== linked.access_token : !isCurrent())) return false;
          const recovering = current.recovering && current.session?.access_token === linked?.access_token;
          const flow = recovering ? 'recovery' : info.flow;
          const next = flow === 'recovery' && !recovering ? null : linked;
          await finishLink({ ...info, flow }, next, taskEpoch, expectedCallback);
          return Boolean(next);
        },
        queued,
      );
    });
  }, [authTask, boundary, client, exchangeStoredCode, finishLink, nativeReturns, queueLink, runAuthCommand]);

  const receiveNativeLink = useCallback((url: string) => {
    if (androidAuthReturn.current?.receive(url) === false) return;
    const launch = nativeOAuthLaunch.current;
    const matchingLaunch = launch && readNativeOAuthReturn(url)?.attempt === launch.id ? launch : null;
    // Keep the attempt attached until the real exchange finishes, even if
    // the browser and Linking both report its return.
    if (matchingLaunch?.callback) return matchingLaunch.callback;
    const epoch = callbackEpoch.current;
    const pending = handleNativeLink(url);
    if (!pending) return;
    if (!PROVIDERS.length && isNativeOAuthPath(url)) return pending;
    setPendingNativeLinks((current) => ({ epoch, count: current?.epoch === epoch ? current.count + 1 : 1 }));
    const settled = pending.finally(() => setPendingNativeLinks((current) => {
      if (current?.epoch !== epoch) return current;
      return current.count === 1 ? null : { ...current, count: current.count - 1 };
    }));
    if (matchingLaunch) matchingLaunch.callback = settled;
    return settled;
  }, [handleNativeLink]);

  useEffect(() => {
    initialWebLocation = null;
    webReturn.current ??= takeInitialWebAuthReturn(id => { departedWebAttempt.current = id; });
    authTask.clearInactiveWebSignIn();
    const departed = departedWebAttempt.current;
    if (departed) {
      // Back ran before mount. The callback ID alone cannot cancel another
      // tab's chooser. Require this tab's proof and compare the shared nonce.
      const attempt = readWebOAuthAttempt(departed);
      if (attempt) abandonWebChooser(attempt);
    } else if (Platform.OS === 'web' && !webReturn.current) {
      // A new tab can inherit sessionStorage and even the opener's history.
      // Discard the local proof, but only the original live page can cancel
      // an unexpired chooser for all tabs.
      const abandoned = storedWebOAuthAttempt();
      clearWebOAuthAttempt();
      if (abandoned && abandoned.expiresAt <= Date.now()) {
        void webExchangeVacantAfterExpiry(abandoned.id).catch(() => false);
      }
      void writeAuthTaskIntent(null);
    }
    let active = true;
    let initialized = false;
    let normalBootstrap = false;
    let bootstrapRetired = false;
    let restoreTimer: ReturnType<typeof setTimeout> | undefined;
    let restoreIssue: RestoreIssue | null = null;
    let restoreAfterAuthLink = false;
    let retrying: Promise<void> | null = null;
    let forgetting = false;
    let stopReconnect: (() => void) | undefined;
    let stopRenewal: ReturnType<typeof watchNativeTokenRefresh> | undefined;
    let signedOut = false;
    let sessionEvent: Session | null | undefined;
    let pendingExit: Promise<void> | undefined;
    const onSession = (event: AuthChangeEvent, next: Session | null, keepLinkResult = false) => {
      // initialize() performs its own session read. The SDK's parallel initial
      // notification can still carry the previous reader or a refresh error.
      if (event === 'INITIAL_SESSION') return;
      // A refresh can finish saving just before sign-out wins the storage lock
      // and still deliver its notification after the local session is retired.
      if (next && boundary.wasRetired(next)) return;
      // A still-open older tab may broadcast a complete provider reply.
      if (next) next = withoutProviderTokens(next);
      const previous = boundary.snapshot();
      // Suspending an unreadable tab removes its access immediately, but the
      // same saved login may become readable again. It has not been revoked.
      const suspended = event === 'SIGNED_OUT' && restoreIssue === 'unavailable';
      // An SDK exit reaches here only after a durable read or a committed
      // removal. An unreadable sign-in must keep its restart warning.
      if (event === 'SIGNED_OUT' && !suspended) void nativeExitWarning?.clear();
      // The SDK can announce a local exit again after the confirmed switch
      // has handed an invitation to the signed-out screen. The first exit
      // still has to invalidate a pending startup read, even without a user.
      if (event === 'SIGNED_OUT' && signedOut && !previous.session) return;
      let credentialMarked = sessionRequiresPasswordRecovery(next);
      let needsRecovery = credentialMarked;
      if (next && Platform.OS === 'web') {
        // A broadcast can arrive after another tab has replaced the login.
        // Even explicit recovery must still match the stored credential.
        const stored = 'readSessionSnapshot' in sessionStorage
          ? sessionStorage.readSessionSnapshot(authSessionKey, RECOVERY_KEY) : null;
        if (!stored?.session || storedAccessToken(stored.session) !== next.access_token ||
            (stored.recoveryUnavailable && !storedPasswordRecovery(stored.session))) return;
        next = withStoredEmail(next, stored.session);
        const id = localSessionId(next);
        credentialMarked = storedPasswordRecovery(stored.session);
        needsRecovery = Boolean(pendingRecovery(stored.session, stored.recovery, next));
        if (event === 'PASSWORD_RECOVERY' && !needsRecovery && completedRecoveryRecord(stored.recovery, next.user.id, id)) {
          event = 'TOKEN_REFRESHED';
        }
      }
      if (next && event !== 'PASSWORD_RECOVERY' && needsRecovery) {
        const sameReset = previous.recovering && previous.session?.user.id === next.user.id &&
          localSessionId(previous.session) === localSessionId(next);
        if (!sameReset) event = 'PASSWORD_RECOVERY';
        else if (event === 'SIGNED_IN') event = 'TOKEN_REFRESHED';
      }
      if (previous.session) {
        const previousId = localSessionId(previous.session);
        const nextId = next && localSessionId(next);
        const replaced = next && (next.user.id !== previous.session.user.id || previousId && nextId && previousId !== nextId);
        if ((event === 'SIGNED_OUT' && !suspended) || replaced) boundary.retire(previous.session);
      }
      sessionEvent = next;
      const scope = boundary.record(event, next);
      if (next && (!previous.session || previous.scope !== scope)) {
        void retireOtherDeletionReceipt(localSessionId(next)).catch(() => {});
      }
      const changedUser = authTask.setUser(next?.user.id ?? null);
      if (next && !previous.session && !signingInForFamily.current) setFamilySwitch(null);
      if (Platform.OS === 'web' && next) clearWebSignInRecovery();
      if (event === 'SIGNED_OUT') {
        signedOut = true;
        callbackEpoch.current++;
        setPendingNativeLinks(null);
        nativeReturns.cancel();
        clearWebOAuthAttempt();
        // Capture draft guards before the signed-out render removes protected forms.
        if (!suspended && Platform.OS === 'web' && initialized && previous.session && !next) {
          noteWebSignOut(authSessionKey, authTask.signInStatus(),
            () => !boundary.snapshot().session && !webReturn.current && !webExchange.current, window);
        }
      }
      const replaced = previous.session && previous.scope !== scope && event !== 'PASSWORD_RECOVERY';
      if (Platform.OS === 'web' && (event === 'PASSWORD_RECOVERY' || (event === 'SIGNED_OUT' && !suspended) || replaced)) {
        takeInitialPlaidWebReturn();
        void clearPlaidWebAttempt();
      }
      if (event === 'SIGNED_OUT' || changedUser || replaced) {
        nativeLinkSession.current += 1;
        if (!changedUser) authTask.suppress();
        void writeAuthTaskIntent(null);
        setRecoveryScope(null);
        if (!keepLinkResult) {
          setAuthReturn(null);
          setLinkError(null);
          setResumedInvite(null);
          setFamilySwitch(null);
        }
        setPasswordResetDraft('');
        if (previous.session && !suspended) void clearRecovery(client, previous.session);
      }
      if (initialized) {
        setDataScope(scope);
        if (previous.scope !== scope) setVerificationExit(suspended ? null : restoreExitWarning(next, scope));
        setAssurance((prior) => previous.scope === scope ? transitionAssurance(prior, event, next) : null);
        setCredential((previous) => transitionCredential(previous, event, next));
        // Recovery can arrive for the same credential, so revalidate even if
        // the token itself did not change.
        if (event === 'PASSWORD_RECOVERY') setMfaCheck((current) => current + 1);
      }
      if (event === 'PASSWORD_RECOVERY' && next) {
        if (Platform.OS === 'web') authTask.discardPublicTask();
        setRecoveryScope(scope);
        if (!credentialMarked) {
          void rememberRecovery(client, next, null, null, () => boundary.snapshot().scope === scope && boundary.snapshot().recovering);
        }
      }
    };
    function finishRestore(event: AuthChangeEvent, next: Session | null, recovery?: Awaited<ReturnType<typeof restoreRecovery>>) {
      bootstrapRetired = true;
      initialized = true;
      restoreIssue = null;
      clearTimeout(restoreTimer);
      stopReconnect?.();
      stopReconnect = undefined;
      setSignInRestore(null);
      // A failed incoming link and its invitation belong to the signed-out
      // flow, even after the earlier saved sign-in is removed from this device.
      onSession(recovery ? 'PASSWORD_RECOVERY' : event, next, restoreAfterAuthLink && event === 'SIGNED_OUT');
      if (recovery && next) {
        if (recovery.destination) authTask.restore(recovery.destination, next.user.id, authTask.getEpoch());
        setAuthReturn({ flow: 'recovery', outcome: 'success', invite: familyInvitationsOpen ? recovery.invite : null, userId: next.user.id });
        setLinkError(null);
      }
      setIsLoading(false);
    }

    async function receiveRestoredSession(event: AuthChangeEvent, next: Session, expected: RestoreIssue) {
      if (Platform.OS !== 'web') {
        const checked = await inspectNativeLogin(next);
        if (!active || restoreIssue !== expected || forgetting || boundary.wasRetired(next)) return;
        if (checked.session) finishRestore(event, checked.session, checked.recovery);
        else updateRestoreStorage(expected, checked.issue);
        return;
      }
      const recovery = await restoreRecovery(next);
      const raw = await sessionStorage.getItem(authSessionKey);
      if (active && restoreIssue === expected && !forgetting && !boundary.wasRetired(next) &&
          raw && storedAccessToken(raw) === next.access_token) {
        finishRestore(event, withStoredEmail(next, raw), recovery);
      }
    }

    function retryRestore() {
      if (retrying) return retrying;
      const pending = restoreIssue;
      if (!active || !pending || forgetting) return Promise.resolve();
      retrying = (async () => {
        // A keystore may have become readable while the device is still
        // offline. Enable local forget before retrying the SDK's network read.
        await reconcileRestoreStorage(pending);
        const expected = restoreIssue;
        if (!active || !expected || forgetting) return;
        const result = await client.auth.getSession().catch(() => null);
        if (!active || restoreIssue !== expected || forgetting) return;
        if (result?.data.session) await receiveRestoredSession('SIGNED_IN', result.data.session, expected);
        if (!active || restoreIssue !== expected || forgetting) return;
        const stored = await readStoredSignIn();
        if (!active || restoreIssue !== expected || forgetting) return;
        updateRestoreStorage(expected, stored);
        if (restoreIssue === expected) throw new AuthActionError('Could not restore your sign-in. Try again.');
      })().finally(() => { retrying = null; });
      return retrying;
    }

    async function forgetRestore(saved: StoredSignIn) {
      const changed = () => new AuthActionError('Could not forget this sign-in. Try again.');
      if (!active || restoreIssue !== saved || forgetting || !authSessionKey) throw changed();
      forgetting = true;
      callbackEpoch.current++;
      setPendingNativeLinks(null);
      nativeReturns.cancel();
      nativeLinkSession.current++;
      androidAuthReturn.current?.cancel();
      const related = [EMAIL_LINK_KEY, EMAIL_LINK_SENT_KEY, EMAIL_RETRY_KEY,
        ...(Platform.OS === 'web' ? [WEB_EXCHANGE_KEY, WEB_OAUTH_DEADLINE] : [NATIVE_OAUTH_KEY])];
      let removed = false;
      const remove = async () => {
        removed = await sessionStorage.removeIfCurrent(authSessionKey,
          (raw) => active && restoreIssue === saved && matchesStoredSignIn(raw, saved), [NATIVE_VERIFIER_KEY, ...related]);
        if (!removed) return;
        if (saved.session) boundary.retire(saved.session);
        if (active && restoreIssue === saved) finishRestore('SIGNED_OUT', null);
        void revokeNativePushForSignOut().catch(() => {});
      };
      try {
        if (Platform.OS === 'web') await remove();
        else await homeShortcutInbox.duringSignOut(remove);
      } finally {
        forgetting = false;
      }
      if (!removed) {
        // A replacement credential needs its own review. The old confirmation
        // can never authorize removal of the new one.
        await reconcileRestoreStorage(saved);
        throw changed();
      }
    }

    function showRestore(issue: RestoreIssue, afterAuthLink = restoreAfterAuthLink) {
      restoreIssue = issue;
      restoreAfterAuthLink = afterAuthLink;
      stopReconnect ??= onlineManager.subscribe((online) => {
        if (online) void retryRestore().catch(() => {});
      });
      setSignInRestore({
        afterAuthLink,
        canForget: issue !== 'unavailable',
        retry: retryRestore,
        forget: () => issue === 'unavailable' ? Promise.reject(new AuthActionError('Sign-in storage is unavailable.')) : forgetRestore(issue),
      });
    }

    function updateRestoreStorage(expected: RestoreIssue, stored: RestoreIssue | null) {
      if (!active || restoreIssue !== expected || forgetting) return;
      if (stored === null) {
        finishRestore('SIGNED_OUT', null);
        return;
      }
      const sameSignIn = stored === 'unavailable' || expected === 'unavailable'
        ? stored === expected : matchesStoredSignIn(stored.raw, expected);
      if (!sameSignIn) showRestore(stored);
    }

    async function reconcileRestoreStorage(expected: RestoreIssue) {
      updateRestoreStorage(expected, await readStoredSignIn());
    }

    const receive = (event: AuthChangeEvent, next: Session | null) => {
      if (restoreIssue && next && !forgetting) finishRestore(event, next);
      else if (!restoreIssue) onSession(event, next);
    };
    receiveSession.current = receive;
    const { data: subscription } = client.auth.onAuthStateChange((event, next) => {
      const expected = restoreIssue;
      if (expected) {
        if (forgetting) return;
        if (next) void receiveRestoredSession(event === 'INITIAL_SESSION' ? 'SIGNED_IN' : event, next, expected).catch(() => {});
        else if (event === 'SIGNED_OUT') void reconcileRestoreStorage(expected);
      } else if (event === 'SIGNED_OUT') {
        // A delayed SDK notification cannot sign out a newer credential.
        const { scope } = boundary.snapshot();
        pendingExit = readStoredSignIn().then((stored) => {
          if (!active || scope !== boundary.snapshot().scope) return;
          if (stored === null) onSession(event, null);
          else if (Platform.OS !== 'web' && !restoreIssue && (stored === 'unavailable' || !stored.session)) {
            // Hide private data until storage can confirm what happened.
            showRestore('unavailable', false);
            onSession(event, null);
          }
        });
      } else onSession(event, next);
    });
    let reconcileTimer: ReturnType<typeof setTimeout> | undefined;
    let reconcileRevision = 0;
    function reconcileBrowserSession(event?: StorageEvent | PageTransitionEvent) {
      const revision = ++reconcileRevision;
      clearTimeout(reconcileTimer);
      const current = boundary.snapshot().session;
      if (initialized && !restoreIssue && current && 'readSessionSnapshot' in sessionStorage) {
        const { scope } = boundary.snapshot();
        // Another tab can lose the credential lock or close before the
        // removal completes. Cover this login even when its token is unchanged.
        const shared = browserExitWarning(window, authSessionKey, localSessionId(current))?.read();
        if (shared && pendingExitWarning.current?.scope !== scope) {
          commitSessionExit(() => {
            setAssurance(null);
            setVerificationExit({ scope, phase: 'failed', switching: shared === 'switch-account' });
          });
        }
        // Storage events can arrive late, and a restored page may have missed
        // them. Retire the visible workspace from the live storage snapshot
        // before waiting for the replacement sign-in or SDK broadcast.
        const stored = sessionStorage.readSessionSnapshot(authSessionKey, RECOVERY_KEY);
        if (!stored || (stored.recoveryUnavailable && !storedPasswordRecovery(stored.session))) {
          // Storage denial while this page was hidden gives us no evidence
          // that the earlier reader is still the one sharing this browser.
          commitSessionExit(() => {
            showRestore('unavailable', false);
            onSession('SIGNED_OUT', null);
          });
          return;
        }
        if (!matchesStoredSession(stored.session, current)) {
          commitSessionExit(() => onSession('SIGNED_OUT', null));
          if (stored.session === null) return;
        } else if (storedAccessToken(stored.session) === current.access_token) {
          const prior = boundary.snapshot();
          const id = localSessionId(current);
          const { user: { id: userId } } = current;
          const marked = storedPasswordRecovery(stored.session);
          const recovering = pendingRecovery(stored.session, stored.recovery, current);
          const removedByOlderTab = event && 'key' in event && event.key === RECOVERY_KEY && stored.recovery === null &&
            readRecoveryRecord(event.oldValue, userId, id, Date.now());
          const finishedCredential = event && 'key' in event && event.key === authSessionKey && event.oldValue &&
            storedPasswordRecovery(event.oldValue) &&
            matchesSessionSnapshot(stored.session, withPasswordRecovery(event.oldValue, false)) ? stored.session : null;
          if (finishedCredential && recovering && id) {
            // A client that stores only the credential flag can finish the
            // same login without touching our continuation record.
            void sessionStorage.updateIfCurrent(authSessionKey, (raw) => matchesSessionSnapshot(raw, finishedCredential),
              [[RECOVERY_KEY, JSON.stringify({ completed: { userId, sessionId: id } })]], [[RECOVERY_KEY, stored.recovery]])
              .then((saved) => { if (saved && active) reconcileBrowserSession(); }).catch(() => {});
          } else if (recovering && !prior.recovering) {
            onSession('PASSWORD_RECOVERY', current);
          } else if (prior.recovering && !marked && !recovering &&
              (completedRecoveryRecord(stored.recovery, userId, id) || removedByOlderTab || finishedCredential)) {
            boundary.completeRecovery(prior.scope);
            setRecoveryScope((scope) => scope === prior.scope ? null : scope);
            setAuthReturn((currentReturn) => currentReturn?.flow === 'recovery' && currentReturn.userId === userId
              ? null : currentReturn);
          }
        }
      }
      // Let the SDK's broadcast deliver its specific event first. The storage
      // check also covers browsers where BroadcastChannel isn't available.
      reconcileTimer = setTimeout(async () => {
        try {
          if (restoreIssue) {
            await reconcileRestoreStorage(restoreIssue);
            if (restoreIssue) await retryRestore();
            return;
          }
          const raw = await sessionStorage.getItem(authSessionKey);
          const token = storedAccessToken(raw);
          if (!active || revision !== reconcileRevision) return;
          const current = boundary.snapshot().session;
          if (token === (current?.access_token ?? null)) {
            // A verified email change updates user metadata without replacing the token.
            if (current && raw) {
              const next = withStoredEmail(current, raw);
              if (next !== current) onSession('USER_UPDATED', next);
            }
            return;
          }
          if (!token) {
            onSession('SIGNED_OUT', null);
            return;
          }
          if (current && !matchesStoredSession(raw, current)) onSession('SIGNED_OUT', null);
          const { data, error } = await client.auth.getSession();
          const next = data.session;
          if (error || !next) return;
          const recovering = await restoreRecovery(next);
          const stored = storedAccessToken(await sessionStorage.getItem(authSessionKey));
          if (active && revision === reconcileRevision && stored === next.access_token &&
            next.access_token !== boundary.snapshot().session?.access_token) {
            const previous = boundary.snapshot().session;
            const id = recoverySessionId(next, atob);
            const refreshed = previous?.user.id === next.user.id && id && id === recoverySessionId(previous, atob);
            onSession(recovering ? 'PASSWORD_RECOVERY' : refreshed ? 'TOKEN_REFRESHED' : 'SIGNED_IN', next);
          }
        } catch {
          // A storage error must not make the stored credential appear current.
        }
      }, 150);
    }
    function onStorage(event: StorageEvent) {
      if (event.key === null || event.key === authSessionKey || event.key === RECOVERY_KEY ||
          event.key.startsWith(authSessionKey + '-leaving-')) reconcileBrowserSession(event);
    }
    if (Platform.OS === 'web' && authSessionKey && typeof window !== 'undefined') {
      window.addEventListener('storage', onStorage);
      window.addEventListener('pageshow', reconcileBrowserSession);
    }

    const initialize = async () => {
      const taskEpoch = authTask.getEpoch();
      const expectedCallback = callbackEpoch.current;
      let nativeReturn = false;
      if (Platform.OS !== 'web') {
        if (nativeExitWarning) await nativeExitWarning.ready;
        if (!active) return;
        try {
          const url = await initialNativeUrl(Platform.OS, Linking);
          if (!active) return;
          const scheme = Array.isArray(APP_SCHEME) ? APP_SCHEME[0] : APP_SCHEME;
          // A disabled provider return cannot exchange a credential. Keep the
          // ordinary startup checks for an existing login and its recovery.
          nativeReturn = Boolean(url && (isNativeOAuthPath(url) ? PROVIDERS.length > 0
            : scheme && parseAuthLink(url, { scheme }).kind !== 'none'));
          if (!signedOut && authTask.getEpoch() === taskEpoch) {
            authTask.receiveNative(url, true);
            // Router and Auth can both see the native launch intent.
            if (url) homeShortcutInbox.receive(url, { initial: true });
            await handleNativeLink(url);
          }
        } catch {
          // A broken return should not prevent restoring an existing session.
          if (active && expectedCallback === callbackEpoch.current) setLinkError(LINK_FAILED);
        }
      }
      const callback = webReturn.current;
      // The SDK may be restoring a session when the reader leaves the callback.
      // Compare to the cleaned URL at entry, before waiting for initialization.
      const location = callback ? webAuthReturnAddress() : null;
      const onReturnPage = () => callback?.code || callback?.info.flow === 'oauth'
        ? onOriginalCodePage() : webAuthReturnAddress() === location;
      normalBootstrap = !callback && !nativeReturn;
      if (normalBootstrap && !sessionEvent) {
        const saved = await readStoredSignIn();
        if (!active) return;
        if (saved && !sessionEvent && !signedOut) {
          if (saved === 'unavailable' || !onlineManager.isOnline()) showRestore(saved);
          else restoreTimer = setTimeout(() => {
            if (active && !initialized && !sessionEvent && !signedOut) showRestore(saved);
          }, RESTORE_WAIT_MS);
        }
      }
      await client.auth.initialize();
      if (!active) return;
      if (Platform.OS !== 'web') stopRenewal = watchNativeTokenRefresh(client.auth, AppState);
      if (bootstrapRetired) return;
      const { data } = await client.auth.getSession();
      // Finish a real exit that raced the read before installing its result.
      if (pendingExit) await pendingExit;
      if (!active || bootstrapRetired) return;
      if (normalBootstrap && (Platform.OS === 'web' || restoreIssue) && !data.session && !sessionEvent && !forgetting) {
        const saved = await readStoredSignIn();
        if (!active || bootstrapRetired) return;
        if (saved && !sessionEvent && !restoreIssue) showRestore(saved);
        else if (saved === null && restoreIssue && !forgetting) finishRestore('SIGNED_OUT', null);
      }
      if (bootstrapRetired) return;
      clearTimeout(restoreTimer);
      if (restoreIssue) {
        if (data.session) await receiveRestoredSession('SIGNED_IN', data.session, restoreIssue);
        if (active && !bootstrapRetired) {
          initialized = true;
          setIsLoading(false);
        }
        return;
      }
      const bootSession = sessionEvent === undefined
        ? data.session && withoutProviderTokens(data.session) : sessionEvent;
      if (sessionEvent === undefined) boundary.record('INITIAL_SESSION', bootSession);
      // A cold native return has already restored its approved destination.
      // A pre-existing login still discards unclaimed sign-in tasks.
      if (bootSession && !nativeReturn) authTask.discardPublicTask();
      authTask.setUser(bootSession?.user.id ?? null);
      if (callback && !signedOut) {
        const { code } = callback;
        const isOAuth = callback.info.flow === 'oauth';
        const oauth = isOAuth ? readWebOAuthAttempt(callback.info.attempt) : null;
        if (code && !webExchange.current && onReturnPage()) {
          const exchange = async () => {
            if (signedOut) return null;
            if (!isOAuth) {
              const { scope } = boundary.snapshot();
              const isCurrent = () => active && !signedOut && expectedCallback === callbackEpoch.current &&
                scope === boundary.snapshot().scope && onReturnPage();
              const expected = await sessionForReturn(client, callback.info, isCurrent);
              return expected !== false && isCurrent() ? exchangeStoredCode(code, expected.session, isCurrent,
                { requireRecovery: callback.info.flow === 'recovery', emailRecord: expected.emailRecord }) : null;
            }
            if (!authSessionKey || !oauth || bootSession) return null;
            const isCurrent = () => active && onReturnPage() &&
              oauth.expiresAt > Date.now() && !signedOut && !boundary.snapshot().session &&
              expectedCallback === callbackEpoch.current &&
              readWebOAuthAttempt(oauth.id)?.verifier === oauth.verifier;
            const reservation: AuthStorageEntry = [WEB_EXCHANGE_KEY, Crypto.randomUUID()];
            const available = await runAuthCommand(() => sessionStorage.updateIfCurrent(authSessionKey,
              (raw) => raw === null && isCurrent(), [reservation, clearChooserDeadline], [[WEB_EXCHANGE_KEY, oauth.id]]));
            if (!available) return null;
            return finishCodeExchange(reservation, async () => {
              // IndexedDB may finish the reservation after the reader leaves.
              if (!isCurrent()) return null;
              const result = await exchangePrivateCode(oauth.verifier, code);
              const linked = result?.data.session;
              if (!result || result.error || !linked) return null;
              return runAuthCommand(async () => {
                // A tab can sign in while the exchange is in flight. Check again
                // under the same write lock used for ordinary SDK session writes.
                if (!await sessionStorage.updateIfCurrent(authSessionKey, (raw) => raw === null && isCurrent(),
                  [[WEB_EXCHANGE_KEY, null], [authSessionKey, JSON.stringify(linked)]], [reservation])) return null;
                const stored = storedAccessToken(await sessionStorage.getItem(authSessionKey));
                const current = boundary.snapshot().session;
                if (stored !== linked.access_token || expectedCallback !== callbackEpoch.current ||
                    (current && current.access_token !== linked.access_token)) return null;
                receiveSession.current?.('SIGNED_IN', linked);
                return result;
              });
            });
          };
          // A failed verifier or recovery-marker write invalidates the link.
          // Keep bootstrapping the session that was already on this device.
          webExchange.current = exchange().catch(() => null);
        }
        const exchanged = await webExchange.current;
        if (!active) return;
        webReturn.current = null;
        webExchange.current = null;
        if (oauth && !exchanged && !onReturnPage()) {
          abandonWebChooser(oauth);
        } else if (oauth) {
          clearWebOAuthAttempt(oauth.id);
          // A provider denial or expired attempt never claimed a new nonce.
          if (!exchanged) void releaseWebExchange([WEB_EXCHANGE_KEY, oauth.id]);
        }
        const linked = exchanged?.data.session ?? null;
        const current = boundary.snapshot();
        const recovering = current.recovering && current.session?.access_token === linked?.access_token;
        const flow = recovering ? 'recovery' : callback.info.flow;
        const next = exchanged?.error || (flow === 'recovery' && !recovering) ? null : linked;
        if (linked || onReturnPage()) {
          await finishLink({ ...callback.info, flow }, next, taskEpoch, expectedCallback, undefined, isOAuth ? oauth : undefined);
        }
      }

      let { session: next, scope: readScope } = boundary.snapshot();
      let recovery: Awaited<ReturnType<typeof restoreRecovery>> = null;
      if (Platform.OS === 'web') {
        recovery = await restoreRecovery(next);
        if (!active || bootstrapRetired) return;
      } else {
        for (;;) {
          const checked = await inspectNativeLogin(next);
          if (!active || bootstrapRetired) return;
          // A new SDK event during inspection needs its own checks. Never
          // clear its warning or apply a previous login's recovery record.
          const latest = boundary.snapshot();
          if (latest.scope !== readScope || latest.session !== next) {
            next = latest.session;
            readScope = latest.scope;
            continue;
          }
          if (checked.session) {
            recovery = checked.recovery;
            if (checked.session !== next) boundary.record('USER_UPDATED', checked.session);
          } else if (checked.issue === null) {
            // clear() synchronously retires the in-memory marker and queues
            // removal before the next login can record a new warning.
            if (next) onSession('SIGNED_OUT', null);
            else void nativeExitWarning?.clear();
          } else {
            showRestore(checked.issue, !normalBootstrap);
            // The SDK session was provisional. Retry may still restore it.
            boundary.record('INITIAL_SESSION', null);
            sessionEvent = null;
          }
          break;
        }
      }
      let current = boundary.snapshot().session;
      if (current && Platform.OS === 'web' && 'readSessionSnapshot' in sessionStorage) {
        // A different tab can switch users while we await recovery storage,
        // before either a storage event or SDK broadcast reaches this tab.
        const snapshot = sessionStorage.readSessionSnapshot(authSessionKey, RECOVERY_KEY);
        if (!snapshot || (snapshot.recoveryUnavailable && !storedPasswordRecovery(snapshot.session)) ||
            !matchesStoredSession(snapshot.session, current)) {
          onSession('SIGNED_OUT', null);
          current = null;
          if (snapshot?.session) reconcileBrowserSession();
        }
      }
      if (Platform.OS === 'web' && !normalBootstrap && !current && !signedOut) {
        // Give the incoming link its own outcome before offering local recovery.
        // Even an expired credential can still block the next sign-in on disk.
        const saved = await readStoredSignIn();
        if (!active || bootstrapRetired) return;
        current = boundary.snapshot().session;
        if (saved && !current && !signedOut) showRestore(saved, true);
      }
      authTask.setUser(current?.user.id ?? null);
      if (!signedOut && recovery && next && boundary.snapshot().scope === readScope && current?.user.id === next.user.id) {
        if (recovery.destination) authTask.restore(recovery.destination, next.user.id, taskEpoch);
        setRecoveryScope(boundary.snapshot().recovering ? readScope : boundary.record('PASSWORD_RECOVERY', current));
        setAuthReturn({ flow: 'recovery', outcome: 'success', invite: familyInvitationsOpen ? recovery.invite : null, userId: next.user.id });
        setLinkError(null);
      }
      initialized = true;
      setDataScope(boundary.snapshot().scope);
      setVerificationExit(restoreExitWarning(current, boundary.snapshot().scope));
      setCredential((previous) => transitionCredential(previous, 'INITIAL_SESSION', current));
      setIsLoading(false);
    };

    const startup = initialize().catch(async () => {
      if (!active || bootstrapRetired) return;
      clearTimeout(restoreTimer);
      if (!restoreIssue && (!sessionEvent || Platform.OS !== 'web')) {
        const saved = await readStoredSignIn();
        if (!active || bootstrapRetired) return;
        if (!restoreIssue) {
          if (Platform.OS !== 'web' && sessionEvent) showRestore(saved ?? 'unavailable', !normalBootstrap);
          else if (saved && !sessionEvent && !signedOut) showRestore(saved, !normalBootstrap);
          else if (saved === null && !sessionEvent) void nativeExitWarning?.clear();
        }
      }
      initialized = true;
      if (!restoreIssue || restoreAfterAuthLink) setLinkError((current) =>
        current ?? 'Could not restore your session. Sign in to continue.');
      setIsLoading(false);
    });
    // Native startup can stall before the saved-credential check installs its
    // recovery view. Offer help without authorizing removal of unread storage.
    const startupTimer = Platform.OS === 'web' ? undefined : setTimeout(() => {
      if (!active || initialized || bootstrapRetired) return;
      setNativeStartupRestore({
        afterAuthLink: false,
        canForget: false,
        startingUp: true,
        retry: async () => {
          if (await waitForPrivateAuth(() => startup, undefined, RESTORE_WAIT_MS) === null) {
            throw new AuthActionError('Mintea is still waiting for this device.');
          }
        },
        forget: () => Promise.reject(new AuthActionError('Sign-in storage is unavailable.')),
      });
    }, RESTORE_WAIT_MS);
    void startup.finally(() => {
      clearTimeout(startupTimer);
      if (active && Platform.OS === 'web') retireCodePage();
      if (active && Platform.OS !== 'web') setNativeStartupRestore(null);
    });

    const links = Platform.OS === 'web' ? null : Linking.addEventListener('url', ({ url }) => {
      const expectedCallback = callbackEpoch.current;
      authTask.receiveNative(url);
      void receiveNativeLink(url)?.catch(() => {
        if (active && expectedCallback === callbackEpoch.current) setLinkError(LINK_FAILED);
      });
    });
    return () => {
      active = false;
      clearTimeout(restoreTimer);
      clearTimeout(startupTimer);
      clearTimeout(reconcileTimer);
      if (Platform.OS === 'web' && typeof window !== 'undefined') {
        window.removeEventListener('storage', onStorage);
        window.removeEventListener('pageshow', reconcileBrowserSession);
      }
      if (receiveSession.current === receive) receiveSession.current = null;
      links?.remove();
      stopReconnect?.();
      void stopRenewal?.();
      subscription.subscription.unsubscribe();
    };
  }, [authTask, boundary, client, exchangeStoredCode, finishLink, handleNativeLink, nativeReturns, receiveNativeLink, runAuthCommand]);

  const leaveSession = useCallback((keepInvite?: FamilySwitch, isActive: () => boolean = () => true, retryInvite?: string) => {
    const changed = () => new AuthActionError('Your session changed. Try again.');
    const initial = boundary.snapshot();
    const preservingInvite = Boolean(keepInvite || retryInvite);
    if (initial.scope !== dataScope || preservingInvite && (!initial.session || !isActive())) {
      return initial.session || preservingInvite ? Promise.reject(changed()) : Promise.resolve();
    }
    if (passwordWrite.current === dataScope) {
      return Promise.reject(new AuthActionError('Wait until your password finishes saving.'));
    }
    // Invalidate a queued callback as soon as the user confirms sign-out.
    nativeLinkSession.current += 1;
    callbackEpoch.current++;
    // An old return can still be waiting on the network. Its completion must
    // not hold the sign-in screen or release a newer return's loading state.
    setPendingNativeLinks(null);
    nativeReturns.cancel();
    androidAuthReturn.current?.cancel();
    clearWebOAuthAttempt();
    if (Platform.OS === 'web') {
      takeInitialPlaidWebReturn();
      void clearPlaidWebAttempt();
    }
    const isCurrent = () => boundary.snapshot().scope === dataScope;
    let abandoned = false;
    const shared = Platform.OS === 'web' && initial.session
      ? browserExitWarning(window, authSessionKey, localSessionId(initial.session)) : null;
    const endSession = async () => {
      if (nativeExitWarning) await nativeExitWarning.ready;
      // The email's Family continuation must end with its verifier. A later
      // visit to the expired link can still read that continuation on failure.
      const related = [EMAIL_LINK_KEY, EMAIL_LINK_SENT_KEY, EMAIL_RETRY_KEY, INTENT_KEY,
        ...(Platform.OS === 'web' ? [WEB_EXCHANGE_KEY, WEB_OAUTH_DEADLINE] : [NATIVE_OAUTH_KEY])];
      const onCommit = () => {
        shared?.clear();
        if (initial.session) boundary.retire(initial.session);
        if (!isCurrent()) return;
        void nativeExitWarning?.clear();
        authTask.suppress();
        void writeAuthTaskIntent(null);
        void revokeNativePushForSignOut().catch(() => {});
        if (initial.session) {
          // The invitation may lose focus while SecureStore acknowledges the
          // commit. The active-input check belongs before that commit.
          const resumed = retryInvite && isActive() ? retryInvite : null;
          receiveSession.current?.('SIGNED_OUT', null);
          if (!boundary.snapshot().session) {
            if (keepInvite) setFamilySwitch(keepInvite);
            if (resumed) setResumedInvite(resumed);
          }
        }
      };
      const removed = authSessionKey ? await forgetLocalSession(sessionStorage, authSessionKey, initial.session, related,
        () => isCurrent() && isActive(), onCommit) : null;
      if (!removed) {
        abandoned = preservingInvite;
        throw changed();
      }
      if (removed.accessToken && onlineManager.isOnline()) void revokeCurrentDeviceSession(client, removed.accessToken);
    };
    // A Family handoff must keep verifying its focused invitation up to the
    // storage commit. Ordinary exits can cover all financial scenes immediately.
    const cover = initial.session && !preservingInvite ? { scope: dataScope } : null;
    if (cover) {
      departingReader.current = dataScope;
      setClosing(cover);
    }
    const switching = !keepInvite && authTask.switchingAccount();
    const cancelCheck: VerificationExit | null = initial.session && mfaStatus === 'checking' && !retainingSession
      ? { scope: dataScope, phase: 'pending', switching } : null;
    let warningAttempt: typeof pendingExitWarning.current = null;
    if (initial.session) {
      const prior = pendingExitWarning.current;
      const hadWarning = rememberExitWarning(initial.session, switching);
      // Losing focus can withdraw an invitation handoff before it commits.
      // Warn sibling tabs about that case only if a real failure persists.
      if (!preservingInvite) shared?.mark(switching ? 'switch-account' : 'signed-out');
      // An earlier in-flight exit may have written the marker. Only a warning
      // that predated both attempts survives if their replacement is abandoned.
      warningAttempt = { scope: dataScope, hadWarning: prior?.scope === dataScope ? prior.hadWarning : hadWarning };
      pendingExitWarning.current = warningAttempt;
    }
    if (cancelCheck) {
      setAssurance(null);
      setVerificationExit(cancelCheck);
    }
    const leaving = Platform.OS === 'web' ? endSession() : homeShortcutInbox.duringSignOut(endSession);
    return leaving.catch((error) => {
      if (preservingInvite && (!isCurrent() || !isActive())) abandoned = true;
      throw error;
    }).finally(() => {
      if (warningAttempt && pendingExitWarning.current === warningAttempt) {
        pendingExitWarning.current = null;
        if (abandoned && !warningAttempt.hadWarning && isCurrent()) rememberExitWarning(null);
        if (preservingInvite && !abandoned && isCurrent()) {
          departingReader.current = dataScope;
          shared?.mark(switching ? 'switch-account' : 'signed-out');
        }
        if (!cancelCheck && !abandoned && isCurrent()) {
          // Even after showing an inline error, browser Back could reveal a
          // balance from the login we failed to remove. Gate every route until
          // the reader finishes signing out.
          setAssurance(null);
          setVerificationExit({ scope: dataScope, phase: 'failed', switching });
        }
      }
      // A successful sign-out already changed scope. Only a failed attempt
      // in this same sign-in can still own the paused verification.
      if (cancelCheck) {
        const previousWarning = pausedExit?.phase === 'failed' ? pausedExit : null;
        setVerificationExit((current) => {
          if (current !== cancelCheck) return current;
          return abandoned ? previousWarning : { scope: dataScope, phase: 'failed', switching };
        });
      }
      if (cover) setClosing((current) => current === cover ? null : current);
    });
  }, [authTask, boundary, client, dataScope, mfaStatus, nativeReturns, pausedExit, retainingSession]);

  const requestMfa = useCallback(async <T,>(purpose: 'sign-in' | 'settings', operation: MfaOperation, signal: AbortSignal,
    run: (auth: Pick<MinteaClient['auth'], 'getUser' | 'mfa'>, session: Session) => Promise<T>) => {
    const changed = () => new AuthActionError('Your sign-in changed. Check your sign-in again.');
    const sessionId = session && localSessionId(session);
    const settings = purpose === 'settings';
    const allowed = settings ? mfaStatus === 'ready' && !isRecoveringPassword : mfaStatus === 'required';
    if (!session || !sessionId || !authSessionKey || !allowed || signal.aborted) throw changed();
    if (!onlineManager.isOnline()) throw new AuthActionError(settings
      ? 'Connect to the internet to manage your authenticators.' : 'Connect to the internet to verify your sign-in.');
    const epoch = callbackEpoch.current;
    const controller = new AbortController();
    const isSameSignIn = () => {
      const current = boundary.snapshot();
      return current.scope === dataScope && epoch === callbackEpoch.current &&
        current.session?.access_token === session.access_token && current.recovering === isRecoveringPassword;
    };
    const isCurrent = () => !signal.aborted && !controller.signal.aborted && isSameSignIn();
    // A native transport can ignore abort after receiving headers. Stop waiting
    // independently. The losing request only has access to its private store.
    const cancel = () => controller.abort();
    signal.addEventListener('abort', cancel);
    const timeout = setTimeout(cancel, 15_000);
    try {
      const stopped = new Promise<never>((_, reject) => {
        controller.signal.addEventListener('abort', () => reject(signal.aborted ? changed()
          : new AuthActionError(settings ? 'The request timed out. Reopen Authenticator app to check for changes.'
            : 'Verification timed out. Check your connection and try again.')), { once: true });
      });
      const read = async () => {
        if (!isCurrent()) throw changed();
        const raw = await sessionStorage.getItem(authSessionKey);
        if (!raw || !isCurrent() || !matchesStoredSession(raw, session) || storedAccessToken(raw) !== session.access_token) throw changed();
        const matches = (value: string | null) => isCurrent() && matchesSessionSnapshot(value, raw);
        const result = await withSignInMfaClient(session, operation, controller.signal,
          async () => matches(await sessionStorage.getItem(authSessionKey)), (auth) => run(auth, session));
        if (!matches(await sessionStorage.getItem(authSessionKey))) throw changed();
        return { result, matches, isSameSignIn, sessionId };
      };
      return await Promise.race([read(), stopped]);
    } catch (error) {
      if (error instanceof AuthActionError) throw error;
      throw new AuthActionError(settings ? 'Could not confirm the change. Reopen Authenticator app to check.'
        : 'Could not verify your sign-in. Try again.');
    } finally {
      clearTimeout(timeout);
      signal.removeEventListener('abort', cancel);
    }
  }, [boundary, dataScope, isRecoveringPassword, mfaStatus, session]);

  const readAuthenticators = useCallback(async (purpose: 'sign-in' | 'settings', signal: AbortSignal) => {
    const { result } = await requestMfa(purpose, null, signal, async (auth, original) => {
      const { data, error } = await auth.getUser(original.access_token);
      if (error || !data.user || data.user.id !== original.user.id) throw new AuthActionError('Could not load your authenticators.');
      return (data.user.factors ?? []).filter((factor) =>
        factor.factor_type === 'totp' && (purpose === 'settings' || factor.status === 'verified'));
    });
    return result;
  }, [requestMfa]);

  const verifyAuthenticator = useCallback(async (purpose: 'sign-in' | 'settings', factorId: string, code: string, signal: AbortSignal) => {
    if (!isAuthenticatorCode(code)) throw new AuthActionError('Enter the six-digit code from your authenticator app.');
    const { result, matches, isSameSignIn, sessionId } = await requestMfa(purpose, factorId, signal, async (auth, original) => {
      const { data, error } = await auth.mfa.challengeAndVerify({ factorId, code });
      if (error) throw new AuthActionError(authenticatorErrorMessage(error.code));
      if (!data?.access_token || !data.refresh_token || data.token_type !== 'bearer' || !Number.isFinite(data.expires_in) ||
          data.expires_in <= 0 || data.user?.id !== original.user.id || data.access_token === original.access_token) {
        throw new AuthActionError('Could not confirm this sign-in. Try again.');
      }
      return withoutProviderTokens({ ...data, expires_at: Math.round(Date.now() / 1000) + data.expires_in });
    });
    if (localSessionId(result) !== sessionId) throw new AuthActionError('Your sign-in changed. Check your sign-in again.');
    const published = await sessionStorage.updateIfCurrent(authSessionKey, matches,
      (raw) => [[authSessionKey, withPasswordRecovery(JSON.stringify(result), storedPasswordRecovery(raw))]], [], () => {
        // SecureStore can finish the commit after the verification screen closes.
        // Reconcile the saved credentials if the original sign-in is still active.
        if (isSameSignIn()) receiveSession.current?.('MFA_CHALLENGE_VERIFIED', result);
      }).catch(() => { throw new AuthActionError('Could not save the verified sign-in on this device. Try again.'); });
    if (!published) throw new AuthActionError('Your sign-in changed. Check your sign-in again.');
  }, [requestMfa]);

  const listSignInAuthenticators = useCallback((signal: AbortSignal) =>
    readAuthenticators('sign-in', signal), [readAuthenticators]);
  const verifySignInAuthenticator = useCallback((id: string, code: string, signal: AbortSignal) =>
    verifyAuthenticator('sign-in', id, code, signal), [verifyAuthenticator]);

  // Closing settings doesn't undo a submitted change. Let the request finish
  // for its owner, but never let it read or update a replacement sign-in.
  const authenticatorSettings = useMemo<AuthenticatorSettings>(() => ({
    list: () => readAuthenticators('settings', new AbortController().signal),
    verify: (id, code) => verifyAuthenticator('settings', id, code, new AbortController().signal),
    async enroll(input) {
      const name = input.trim();
      if (!name) throw new AuthActionError('Enter an authenticator name.');
      const { result } = await requestMfa('settings', { kind: 'enroll', name }, new AbortController().signal, async (auth) => {
        const { data, error } = await auth.mfa.enroll({ factorType: 'totp', issuer: 'Mintea', friendlyName: name });
        if (error) throw new AuthActionError(authenticatorErrorMessage(error.code));
        return data;
      });
      return result;
    },
    async remove(id) {
      await requestMfa('settings', { kind: 'remove', id }, new AbortController().signal, async (auth) => {
        const { error } = await auth.mfa.unenroll({ factorId: id });
        if (error) throw new AuthActionError(authenticatorErrorMessage(error.code));
      });
    },
  }), [readAuthenticators, requestMfa, verifyAuthenticator]);

  const signOutOtherSessions = useCallback(() => {
    const changed = () => new AuthActionError('Your sign-in changed. Open this review again.');
    if (boundary.snapshot().scope !== dataScope) return Promise.reject(changed());
    const pending = signingOutOtherSessions.current;
    if (pending?.scope === dataScope) return pending.request;

    const request = (async () => {
      if (!session || !authSessionKey || mfaStatus !== 'ready' || isRecoveringPassword) {
        throw new AuthActionError('Verify your sign-in before signing out other devices.');
      }
      if (!onlineManager.isOnline()) throw new AuthActionError('Connect to the internet to sign out other devices.');

      const expectedCallback = callbackEpoch.current;
      const isCurrent = () => {
        const current = boundary.snapshot();
        return current.scope === dataScope && !current.recovering && callbackEpoch.current === expectedCallback;
      };
      const raw = await sessionStorage.getItem(authSessionKey);
      if (!isCurrent() || boundary.snapshot().session?.access_token !== session.access_token ||
          !matchesStoredSession(raw, session) || storedAccessToken(raw) !== session.access_token) throw changed();

      // Use the reviewed bearer directly. The SDK's regular sign-out may read
      // a different login from shared storage and swallow authorization errors.
      const failed = () => new AuthActionError('Couldn’t confirm that other devices signed out. Try again.');
      // A lost reply is inconclusive. Stop waiting without ending this login
      // or reporting success, even if the original request later completes.
      const response = await waitForPrivateAuth(() => client.auth.admin.signOut(session.access_token, 'others'))
        .catch(() => { throw failed(); });
      if (!response || response.error) {
        if (response?.error?.code === 'insufficient_aal' && isCurrent()) recheckMfa();
        throw failed();
      }
      const latest = await sessionStorage.getItem(authSessionKey);
      if (!isCurrent() || !matchesStoredSession(latest, session)) throw changed();
    })().finally(() => {
      if (signingOutOtherSessions.current?.request === request) signingOutOtherSessions.current = null;
    });
    signingOutOtherSessions.current = { scope: dataScope, request };
    return request;
  }, [boundary, client, dataScope, isRecoveringPassword, mfaStatus, recheckMfa, session]);

  const readOrChangeEmail = useCallback(async (nextEmail?: string, reviewed?: SignInEmailStatus): Promise<SignInEmailStatus> => {
    const changed = () => new AuthActionError('Your session changed. Try again.');
    if (!canChangeSignInEmail || !emailChangeRedirect || !session || !authSessionKey) {
      throw new AuthActionError('Verify your sign-in before changing your email.');
    }
    if (!onlineManager.isOnline()) throw new AuthActionError('Connect to the internet to check or change your sign-in email.');
    const address = nextEmail === undefined ? undefined : normalizeEmail(nextEmail);
    if (address !== undefined && validateAuthEmail(address)) throw new AuthActionError('Enter a valid new email address.');
    const isCurrent = () => {
      const current = boundary.snapshot();
      return current.scope === dataScope && !current.recovering && current.session?.access_token === session.access_token;
    };
    const readCurrentStorage = async () => {
      if (!isCurrent()) return null;
      const raw = await sessionStorage.getItem(authSessionKey);
      return isCurrent() && storedAccessToken(raw) === session.access_token ? raw : null;
    };
    // Another check may confirm a new address without rotating the token.
    // Only removal of unused provider fields may differ from the original record.
    const raw = await readCurrentStorage();
    if (!raw) throw changed();
    const matchesSnapshot = async () => matchesSessionSnapshot(await readCurrentStorage(), raw);

    let throttled = false;
    const status = await withSignInEmailClient(session, matchesSnapshot, async (auth) => {
      const { data, error } = await auth.getUser(session.access_token);
      if (error || !data.user || data.user.id !== session.user.id || !data.user.email) {
        throw new AuthActionError('Could not check your sign-in email. Try again.');
      }
      if (!emailChangeEligible(data.user)) throw new AuthActionError('This sign-in method does not support changing your email in Mintea.');
      if (address === undefined) return data.user;
      if (!reviewed || data.user.email !== reviewed.email || (data.user.new_email || null) !== reviewed.pendingEmail) {
        throw new AuthActionError('Your sign-in email details changed. Check email status before trying again.');
      }
      if (address === normalizeEmail(data.user.email)) throw new AuthActionError('Enter an email different from your current sign-in email.');
      const updated = await auth.updateUser({ email: address }, { emailRedirectTo: emailChangeRedirect });
      if (updated.error?.code === 'insufficient_aal') {
        if (isCurrent()) recheckMfa();
        throw new AuthActionError('Verify your authenticator before changing your sign-in email.');
      }
      if (throttled || (updated.error && emailRequestThrottled(updated.error))) {
        throw new AuthActionError('Too many email change requests. Check both inboxes and spam for confirmation links, '
          + 'then choose Check email status. If you still need new links, wait before requesting them.');
      }
      if (updated.error || !updated.data.user || updated.data.user.id !== session.user.id) {
        throw new AuthActionError('Couldn’t confirm your email change request. Check both inboxes and spam, '
          + 'then choose Check email status before requesting new links.');
      }
      return updated.data.user;
    }, () => { throttled = true; });

    // Update only server-confirmed identity metadata on the exact credential
    // being displayed. The pending address stays out of shared storage.
    if (!status.email || !status.email_confirmed_at || !await matchesSnapshot()) throw changed();
    const stored = withoutProviderTokens(JSON.parse(raw) as Session);
    if (stored.user.email !== status.email) {
      const next = { ...stored, user: { ...stored.user, email: status.email, email_confirmed_at: status.email_confirmed_at } };
      if (!await sessionStorage.setIfCurrent(authSessionKey, JSON.stringify(next), (candidate) => isCurrent() && matchesSessionSnapshot(candidate, raw)) ||
          !isCurrent()) throw changed();
      receiveSession.current?.('USER_UPDATED', next);
    }
    return { email: status.email, pendingEmail: status.new_email || null };
  }, [boundary, canChangeSignInEmail, dataScope, emailChangeRedirect, recheckMfa, session]);

  const value = useMemo<AuthState>(() => ({
    client: dataClient,
    session,
    sessionScope: dataScope,
    isCurrentSession: () => {
      const active = boundary.snapshot();
      if (!session || !queryViewer || !active.session || active.scope !== dataScope || active.recovering ||
          closing?.scope === dataScope || pausedExit || priorPause.current?.scope === dataScope ||
          pendingExitWarning.current?.scope === dataScope || departingReader.current === dataScope) return false;
      const login = localSessionId(active.session);
      if (login && hasExitWarning(login)) return false;
      if (Platform.OS !== 'web') return true;
      if (!('readSessionSnapshot' in sessionStorage)) return false;
      const saved = sessionStorage.readSessionSnapshot(authSessionKey, RECOVERY_KEY);
      return !!saved && !saved.recoveryUnavailable && matchesStoredSession(saved.session, active.session) &&
        !storedPasswordRecovery(saved.session) && !pendingRecovery(saved.session, saved.recovery, active.session);
    },
    isSigningOut: closing?.scope === dataScope,
    verificationExit: pausedExit?.phase ?? null,
    retryingAccountSwitch: pausedExit?.phase === 'failed' && pausedExit.switching,
    dismissExitWarning: () => {
      if (!pausedExit && !closing && pendingExitWarning.current?.scope !== dataScope &&
          departingReader.current !== dataScope && boundary.snapshot().scope === dataScope) {
        rememberExitWarning(null);
      }
    },
    credentialScope,
    isLoading: isLoading || pendingNativeLinks !== null,
    signInRestore: signInRestore ?? (isLoading ? nativeStartupRestore : null),
    isRecoveringPassword,
    isUpdatingPassword: passwordWriteScope === dataScope,
    mfaStatus,
    retainingSession,
    queryViewer,
    recheckMfa,
    authenticatorSettings,
    listSignInAuthenticators,
    verifySignInAuthenticator,
    authReturn,
    authTask,
    finishAuthTask: (expectedUser) => {
      if (!authTask.isUser(expectedUser)) return null;
      const path = authTask.take(expectedUser);
      void writeAuthTaskIntent(null);
      return { path };
    },
    resumedInvite: familyInvitationsOpen ? resumedInvite : null,
    familySwitch: familyInvitationsOpen ? familySwitch : null,
    switchFamilyAccount: (invite, isActive) => {
      if (!familyInvitationsOpen) return Promise.reject(new AuthActionError('Family invitations are paused.'));
      if (!normalizeInviteToken(invite.token)) return Promise.reject(new AuthActionError('Enter a valid family invitation.'));
      return authTask.endSession('switch-account', () => leaveSession(invite, isActive));
    },
    retryAccountSwitchWithInvite: async (invite, isActive) => {
      if (!familyInvitationsOpen) throw new AuthActionError('Family invitations are paused.');
      const token = normalizeInviteToken(invite);
      if (!token) throw new AuthActionError('Enter a valid family invitation.');
      await authTask.endSession('switch-account', () => leaveSession(undefined, isActive, token));
    },
    passwordResetDraft,
    setPasswordResetDraft,
    resumeInvite: familyInvitationsOpen ? setResumedInvite : () => {},
    linkError,
    clearLinkError: () => setLinkError(null),
    cancelWebSignIn: preferencesId => {
      if (Platform.OS !== 'web') return null;
      if (launchedWebOAuth.current) {
        clearWebOAuthAttempt(launchedWebOAuth.current);
        void releaseWebExchange([WEB_EXCHANGE_KEY, launchedWebOAuth.current]);
      }
      launchedWebOAuth.current = null;
      void writeAuthTaskIntent(null);
      return authTask.closeWebSignIn(window.location, preferencesId);
    },

    signIn: (email, password, reviewFamily, webPasswordForm, signal) => {
      if (!familyInvitationsOpen && reviewFamily) return Promise.reject(new AuthActionError('Family invitations are paused.'));
      const location = Platform.OS === 'web' ? window.location.href : null;
      const epoch = callbackEpoch.current;
      const isCurrent = () => !signal?.aborted && receiveSession.current !== null &&
        epoch === callbackEpoch.current && boundary.snapshot().scope === dataScope;
      const attempt: WebPasswordAttempt | undefined = location === null ? undefined : {
        form: webPasswordForm, outcome: 'discard',
        isCurrent: () => isCurrent() && location === window.location.href,
      };
      return runSignInCommand(async (canClaimPasswordTask) => {
        if (!isCurrent()) throw new AuthActionError('Your sign-in changed. Try again.');
        await clearNativeOAuth();
        const credentials = { email: normalizeEmail(email), password };
        const publish = (next: Session) => {
          if (Platform.OS !== 'web') {
            setAuthReturn(null);
            setLinkError(null);
            setPasswordResetDraft('');
          }
          receiveSession.current?.('SIGNED_IN', next);
        };
        const { data, error } = attempt ? await requestWebPasswordSignIn(credentials, attempt.isCurrent, publish, signal)
          : await requestNativePasswordSignIn(credentials, isCurrent, publish, signal);
        if (error) {
          if (attempt && invalidCredentials(error)) attempt.outcome = 'retry';
          throw friendlyAuthError(error, 'Could not sign in. Try again.');
        }
        if (attempt && canClaimPasswordTask && data.session) {
          const { access_token: token } = data.session;
          const stored = await sessionStorage.getItem(authSessionKey).catch(() => null);
          if (token === storedAccessToken(stored) && token === boundary.snapshot().session?.access_token) {
            attempt.outcome = 'accepted';
          }
        }
      }, reviewFamily, attempt, undefined, signal);
    },

    signUp: sendConfirmation,
    resendConfirmation: async (email, invite, signal) => { await sendConfirmation(email, null, null, invite, false, signal); },

    providers: PROVIDERS,
    signInWithProvider: async (provider, invite, switching, reviewFamily, signal) => {
      if (!familyInvitationsOpen && (invite || reviewFamily)) throw new AuthActionError('Family invitations are paused.');
      if (!PROVIDERS.includes(provider)) throw new AuthActionError('This sign-in option is unavailable.');
      const queryParams = provider === 'google' ? { prompt: 'select_account' } : undefined;
      if (Platform.OS === 'web') {
        if (signal?.aborted) return false;
        clearWebSignInRecovery();
        const id = Crypto.randomUUID();
        const location = window.location.href;
        const expectedCallback = callbackEpoch.current;
        const controller = new AbortController();
        const cancelPreparation = () => controller.abort();
        signal?.addEventListener('abort', cancelPreparation, { once: true });
        launchedWebOAuth.current = id;
        const isCurrent = () => !signal?.aborted && receiveSession.current !== null && launchedWebOAuth.current === id &&
          window.location.href === location && callbackEpoch.current === expectedCallback && boundary.snapshot().scope === dataScope;
        const vacant = (raw: string | null) => raw === null && !boundary.snapshot().session && isCurrent();
        const reservation: AuthStorageEntry = [WEB_EXCHANGE_KEY, id];
        const changed = () => new AuthActionError('Your session changed. Try again.');
        let cancelTask: (() => void) | undefined;
        let reserved = false;
        let navigating = false;
        try {
          const start = await runAuthCommand(async () => {
            if (!isCurrent()) return null;
            clearWebOAuthAttempt();
            void writeAuthTaskIntent(null);
            cancelTask = authTask.beginWebSignIn(window.location);
            if (switching) authTask.discardPublicTask();
            // Reserve this exact attempt before releasing the queue. A newer
            // sign-in or chooser can retire it even if the browser is still signed out.
            reserved = await sessionStorage.updateIfCurrent(authSessionKey, vacant, [reservation, clearChooserDeadline]);
            if (!isCurrent()) return null;
            if (!reserved) throw changed();
            const providerInvite = reviewFamily ? null : invite;
            return { providerInvite, ...prepareAuthRedirect('oauth', providerInvite, authTask, { webOAuthAttempt: id }) };
          }, signal);
          if (!start || !isCurrent()) return false;
          const { redirectTo, taskIntent, providerInvite } = start;
          const prepared = await waitForPrivateAuth(() => withWebOAuthClient(null, async (auth, readVerifier) => {
            const { data, error } = await auth.signInWithOAuth({ provider, options: {
              redirectTo, skipBrowserRedirect: true, ...(queryParams && { queryParams }),
            } });
            if (error) throw friendlyAuthError(error, 'Could not reach Google. Try again.');
            return { url: data.url, verifier: readVerifier() };
          }, undefined, controller.signal), controller.signal);
          if (!isCurrent()) return false;
          if (!prepared) throw new AuthActionError('Google sign-in timed out. Check your connection and try again.');
          const { url, verifier } = prepared;
          if (!url || !verifier) throw new AuthActionError('Could not reach Google. Try again.');

          return await runAuthCommand(async () => {
            // Wait for earlier task writes, then recheck the exact reservation
            // before publishing this tab’s verifier and navigating.
            await taskStorage;
            if (!isCurrent()) return false;
            const expiresAt = Date.now() + WEB_OAUTH_TTL_MS;
            const deadline: AuthStorageEntry = [WEB_OAUTH_DEADLINE, JSON.stringify({ id, expiresAt })];
            const started = await sessionStorage.updateIfCurrent(authSessionKey, vacant, [deadline], [reservation], () => {
              try {
                window.sessionStorage.setItem(WEB_OAUTH_KEY, JSON.stringify({
                  id, verifier, expiresAt, invite: normalizeInviteToken(providerInvite), launchEntry: webLaunchEntry(),
                  ...(reviewFamily ? { reviewFamily: true } : {}),
                  ...(switching ? { switching: true } : {}),
                } satisfies WebOAuthAttempt));
                writeTaskStorage(taskIntent && JSON.stringify(taskIntent));
                window.location.assign(url);
                navigating = true;
              } catch {
                clearWebOAuthAttempt(id);
                writeTaskStorage(null);
              }
            });
            if (navigating) return;
            if (!isCurrent()) return false;
            if (!started) throw changed();
            throw new AuthActionError('Could not open Google sign-in. Allow site data for Mintea and try again.');
          }, signal);
        } catch (error) {
          if (!isCurrent()) return false;
          throw error;
        } finally {
          signal?.removeEventListener('abort', cancelPreparation);
          controller.abort();
          if (!navigating) {
            if (reserved) void releaseWebExchange(reservation);
            if (launchedWebOAuth.current === id) {
              cancelTask?.();
              launchedWebOAuth.current = null;
            }
          }
        }
      }

      const providerName = provider === 'apple' ? 'Apple' : 'Google';
      const failed = `Could not open ${providerName} sign-in. Try again.`;
      if (signal?.aborted) return;
      const id = Crypto.randomUUID();
      const expectedCallback = callbackEpoch.current;
      const launch = { id, accepted: false };
      nativeOAuthLaunch.current = launch;
      const androidReturn = Platform.OS === 'android' ? watchAndroidAuthReturn(id, Linking.getLinkingURL) : null;
      const inScope = () => !signal?.aborted && expectedCallback === callbackEpoch.current && nativeOAuthLaunch.current === launch;
      const canLaunch = () => {
        const current = boundary.snapshot();
        return inScope() && current.scope === dataScope && !current.session;
      };
      const token = normalizeInviteToken(invite);
      const pending = authTask.peekForExternalFlow();
      const expiresAt = Date.now() + NATIVE_OAUTH_TTL_MS;
      const attempt = JSON.stringify({
        id, provider, switching, expiresAt, invite: token,
        destination: token ? null : nativeAuthTaskDestination(pending),
      } satisfies NativeOAuthAttempt);
      let ownedStorage: AuthStorageEntry[] | undefined;
      let cleanup: Promise<void> | undefined;
      let stopBrowserWait: (() => void) | undefined;
      const clearAttempt = () => {
        const owned = ownedStorage;
        if (!owned) return;
        return cleanup ??= runAuthCommand(async () => {
          if (await sessionStorage.updateIfCurrent(authSessionKey, () => true,
            [[NATIVE_OAUTH_KEY, null], [NATIVE_VERIFIER_KEY, null]], owned)) return;
          // Retire the old attempt if its marker remains but a new flow owns the verifier.
          await sessionStorage.updateIfCurrent(authSessionKey, () => true, [[NATIVE_OAUTH_KEY, null]], [[NATIVE_OAUTH_KEY, attempt]]);
        }).catch(() => {});
      };
      const cancelAttempt = () => {
        const time = Date.now();
        for (const [prior, until] of canceledNativeOAuth.current) {
          if (until <= time) canceledNativeOAuth.current.delete(prior);
        }
        canceledNativeOAuth.current.set(id, expiresAt);
        androidReturn?.cancel();
        nativeReturns.cancel(id);
      };
      const leave = () => {
        // A committed sign-in may unmount the form before its continuation settles.
        if (launch.accepted) return;
        cancelAttempt();
        if (stopBrowserWait && nativeOAuthLaunch.current === launch && Platform.OS === 'ios') {
          try { WebBrowser.dismissAuthSession(); } catch { /* The system browser may already have closed. */ }
        }
        stopBrowserWait?.();
        void clearAttempt();
      };
      signal?.addEventListener('abort', leave, { once: true });
      try {
        if (!authSessionKey || !canLaunch()) throw new AuthActionError('Your session changed. Try again.');
        const redirectTo = `${NATIVE_OAUTH_CALLBACK}?flow=oauth&attempt=${id}`;
        const expected = await Promise.all([NATIVE_OAUTH_KEY, NATIVE_VERIFIER_KEY]
          .map(async (key): Promise<AuthStorageEntry> => [key, await sessionStorage.getItem(key)]));
        if (!canLaunch()) return;
        // Generating the verifier can stall. Keep the SDK's writes private and
        // leave the auth queue free until the exact launch can be published.
        const prepared = await waitForPrivateAuth(() => withWebOAuthClient(null, async (auth, readVerifier) => {
          const { data, error } = await auth.signInWithOAuth({ provider, options: {
            redirectTo,
            skipBrowserRedirect: true,
            ...(queryParams && { queryParams }),
          } });
          if (error) throw friendlyAuthError(error, failed);
          return { url: data.url, verifier: readVerifier() };
        }, undefined, signal), signal);
        if (!inScope()) return;
        if (!prepared?.url || !prepared.verifier) throw new AuthActionError(failed);
        const url = new URL(prepared.url);
        const backend = new URL(process.env.EXPO_PUBLIC_SUPABASE_URL ?? '');
        if (url.protocol !== 'https:' || url.origin !== backend.origin || url.pathname !== '/auth/v1/authorize' ||
            url.username || url.password || url.searchParams.get('redirect_to') !== redirectTo ||
            url.searchParams.get('provider') !== provider || url.searchParams.get('code_challenge_method') !== 's256' ||
            !/^[a-zA-Z0-9_-]{43}$/.test(url.searchParams.get('code_challenge') ?? '')) {
          throw new AuthActionError(failed);
        }
        const saved: AuthStorageEntry[] = [[NATIVE_VERIFIER_KEY, prepared.verifier], [NATIVE_OAUTH_KEY, attempt]];
        const published = await runAuthCommand(async () => {
          if (!canLaunch()) return false;
          nativeReturns.cancel();
          ownedStorage = saved;
          return sessionStorage.updateIfCurrent(authSessionKey, (raw) => raw === null && canLaunch(), saved, expected);
        });
        if (!inScope()) return;
        if (!published || !canLaunch()) throw new AuthActionError('Your session changed. Try again.');
        if (androidReturn) androidAuthReturn.current = androidReturn;

        // A dismissed form can exit before the system browser settles. Its
        // abandoned result must never feed the live callback exchange.
        const stopped = new Promise<null>((resolve) => { stopBrowserWait = () => resolve(null); });
        const result = await Promise.race([WebBrowser.openAuthSessionAsync(url.href, NATIVE_OAUTH_CALLBACK, {
          preferEphemeralSession: switching,
        }), stopped]);
        stopBrowserWait = undefined;
        if (!result || !inScope()) return;
        const matchingUrl = result.type === 'success' && readNativeOAuthReturn(result.url)?.attempt === id ? result.url : null;
        if (matchingUrl) {
          await receiveNativeLink(matchingUrl);
        } else if (androidReturn && (result.type === 'dismiss' || result.type === 'success')) {
          // Expo's Android prefix check can report an older attempt as a
          // success. Keep waiting for this attempt's URL as on Activity resume.
          const callback = await androidReturn.afterDismiss();
          if (!inScope()) return;
          if (callback) await receiveNativeLink(callback);
          else if (!boundary.snapshot().session) {
            throw new AuthActionError('Google sign-in didn’t finish. Try again and wait for Mintea to reopen.');
          }
        } else if (result.type === 'cancel' || result.type === 'dismiss') {
          cancelAttempt();
        } else {
          throw new AuthActionError(failed);
        }
      } catch (error) {
        if (!inScope()) return;
        cancelAttempt();
        throw error instanceof AuthActionError ? error : new AuthActionError(failed);
      } finally {
        signal?.removeEventListener('abort', leave);
        androidReturn?.cancel();
        if (androidAuthReturn.current === androidReturn) androidAuthReturn.current = null;
        if (nativeOAuthLaunch.current === launch) nativeOAuthLaunch.current = null;
        await clearAttempt();
      }
    },

    signOut: () => leaveSession(),
    signOutOtherSessions,
    canChangeSignInEmail,
    checkSignInEmail: () => readOrChangeEmail(),
    requestSignInEmailChange: readOrChangeEmail,

    requestPasswordReset: async (email, invite, signal) => {
      const changed = () => new AuthActionError('Your session changed. Open password reset again.');
      const unconfirmed = () => new AuthActionError('Couldn’t confirm the reset email. Check your inbox and spam before requesting another link.');
      const address = normalizeEmail(email);
      const expectedCallback = callbackEpoch.current;
      const controller = new AbortController();
      const stop = () => controller.abort();
      if (signal?.aborted) stop();
      else signal?.addEventListener('abort', stop, { once: true });
      const sameContext = () => callbackEpoch.current === expectedCallback && boundary.snapshot().scope === dataScope;
      const isCurrent = () => !controller.signal.aborted && sameContext();
      const sameLogin = (raw: string | null) => sameContext() && matchesStoredSession(raw, session);
      function matches(raw: string | null) {
        if (controller.signal.aborted || !sameLogin(raw)) return false;
        if (!session) return true;
        if (!raw) return false;
        // A confirmed address can change without rotating the login.
        const stored = JSON.parse(raw) as Session;
        return typeof stored.user.email === 'string' && normalizeEmail(stored.user.email) === normalizeEmail(session.user.email ?? '');
      }
      let verifiedBeforeSend = false;
      let restoreRejectedRequest: (() => Promise<void>) | undefined;
      let finishRetry: (() => Promise<void>) | undefined;
      async function verifyReader() {
        if (!authSessionKey || !matches(await sessionStorage.getItem(authSessionKey))) throw changed();
      }
      async function send() {
        await verifyReader();
        const returnKey = Platform.OS === 'web' ? WEB_EXCHANGE_KEY : NATIVE_OAUTH_KEY;
        const expected = await readEmailAttemptState();
        let resetSessionId: string | undefined;
        if (session) {
          if (mfaStatus !== 'ready' || isRecoveringPassword || !session.user.email || normalizeEmail(session.user.email) !== address) {
            throw new AuthActionError('Verify your session and use the email address on your Mintea account.');
          }
          resetSessionId = await authSessionId(client, session) ?? undefined;
          if (!resetSessionId) throw new AuthActionError('Could not verify your session. Try again.');
        }
        if (!isCurrent()) throw changed();
        const previous = await issuedEmailAttempt(expected, 'recovery', address, resetSessionId);
        const { redirectTo, attempt, emailRecord, inviteRecord, taskIntent } = prepareAuthRedirect(
          'recovery', session ? null : invite ?? null, authTask, { resetSessionId });
        const sent = await emailSendMarker('recovery', attempt, address).catch(() => null);
        let pendingReceipt: string | null = null;
        const retry = pendingEmailRetry(attempt, previous, null);
        finishRetry = () => finishPendingEmailRetry(sameLogin, emailRecord, retry);
        let published: string | null = null;
        const changedRequest = () => new AuthActionError('Your reset request changed. Open password reset again.');
        const publishedAttempt = (): AuthStorageEntry[] => [[NATIVE_VERIFIER_KEY, published], [EMAIL_LINK_KEY, emailRecord],
          [EMAIL_LINK_SENT_KEY, pendingReceipt], [returnKey, null]];
        async function verifyBeforeSend() {
          // The SDK derives its PKCE challenge after publishing the verifier.
          // Confirm the attempt still owns that verifier immediately before sending.
          if (!published || !isCurrent() ||
              !await sessionStorage.updateIfCurrent(authSessionKey, matches, [], publishedAttempt()).catch(() => false) || !isCurrent()) {
            throw changedRequest();
          }
          verifiedBeforeSend = true;
        }
        restoreRejectedRequest = async () => {
          if (published) await finishRejectedEmailAttempt(sameLogin,
            [...publishedAttempt(), [INTENT_KEY, inviteRecord]], taskIntent, previous);
        };
        // The isolated client awaits the local verifier write before sending
        // the email. Only the local preparation needs the auth command lock.
        let emailThrottled = false;
        const { error: sdkError } = await withWebOAuthClient(null, (auth) => auth.resetPasswordForEmail(address, { redirectTo }),
          (verifier) => runAuthCommand(async () => {
            pendingReceipt = emailSendReceipt(sent, false);
            const updates = [[returnKey, null], ...(Platform.OS === 'web' ? [clearChooserDeadline] : []),
              [NATIVE_VERIFIER_KEY, null], [EMAIL_LINK_SENT_KEY, pendingReceipt], [EMAIL_LINK_KEY, emailRecord],
              [INTENT_KEY, inviteRecord], [EMAIL_RETRY_KEY, retry], [NATIVE_VERIFIER_KEY, verifier]] as const;
            if (!isCurrent() || !await sessionStorage.updateIfCurrent(authSessionKey, matches, updates, expected)) throw changed();
            published = verifier;
            await verifyReader();
            if (!isCurrent()) throw changed();
            if (Platform.OS === 'web') {
              clearWebOAuthAttempt();
              authTask.retireWebSignInForReset(window.location);
            } else nativeReturns.cancel();
            await writeAuthTaskIntent(taskIntent, isCurrent);
            if (!isCurrent()) throw changed();
          }), controller.signal, verifyBeforeSend, {
            endpoint: 'recover', onThrottle: () => { emailThrottled = true; },
          }).catch(async (error: unknown) => {
          if (verifiedBeforeSend) throw unconfirmed();
          await restoreRejectedRequest?.();
          throw error;
        });
        const error = emailThrottled ? { status: 429, message: EMAIL_REQUEST_THROTTLED } : sdkError;
        if (error) {
          const rejected = !verifiedBeforeSend || emailRequestRejected(error);
          if (rejected) await restoreRejectedRequest?.();
          if (!isCurrent()) throw changed();
          // The SDK reports a failed preflight as a fetch error. No request was sent.
          if (!verifiedBeforeSend) throw changedRequest();
          // The service can send the email before the response is lost.
          if (!rejected) throw unconfirmed();
          throw accountEmailError(error, 'Could not send the reset link. Try again.');
        }
        await verifyReader();
        if (published && authSessionKey) {
          await sessionStorage.updateIfCurrent(authSessionKey, matches,
            [[EMAIL_LINK_SENT_KEY, emailSendReceipt(sent, true)], [EMAIL_RETRY_KEY, null]], publishedAttempt()).catch(() => {});
        }
        return true;
      }
      try {
        if (!await waitForPrivateAuth(send, controller.signal)) {
          throw signal?.aborted ? new AuthActionError('Stopped waiting for the reset link.') : unconfirmed();
        }
      } finally {
        stop();
        signal?.removeEventListener('abort', stop);
        if (!verifiedBeforeSend) await restoreRejectedRequest?.();
        await finishRetry?.();
      }
    },

    updatePassword: async (password) => {
      const resetRequired = 'Request a new password reset link.';
      const changed = () => new AuthActionError('Your session changed. Sign in again.');
      const sessionId = session && localSessionId(session);
      if (!session || !sessionId || !isRecoveringPassword || !authSessionKey) throw new AuthActionError(resetRequired);
      if (mfaStatus !== 'ready') throw new AuthActionError('Verify your authenticator before changing your password.');
      const userId = session.user.id;
      const sameLogin = (candidate: Session) => candidate.user.id === userId && localSessionId(candidate) === sessionId;
      const isCurrent = () => {
        const current = boundary.snapshot();
        return !!receiveSession.current && current.scope === dataScope && current.recovering && !!current.session && sameLogin(current.session) &&
          !closing && !pausedExit && priorPause.current?.scope !== dataScope && pendingExitWarning.current?.scope !== dataScope &&
          departingReader.current !== dataScope && !hasExitWarning(sessionId);
      };
      if (!isCurrent()) throw changed();
      if (passwordWrite.current === dataScope) {
        throw new AuthActionError('Wait until your password finishes saving.');
      }
      async function readRecovery() {
        await recoveryStorage;
        const snapshot = Platform.OS === 'web' && 'readSessionSnapshot' in sessionStorage
          ? sessionStorage.readSessionSnapshot(authSessionKey, RECOVERY_KEY)
          : { recovery: await readFlowStorage(RECOVERY_KEY), session: await sessionStorage.getItem(authSessionKey) };
        const raw = snapshot?.session;
        if (!isCurrent() || !raw || !matchesStoredSession(raw, session)) throw changed();
        const recovery = withoutProviderTokens(JSON.parse(raw) as Session);
        if (!pendingRecovery(raw, snapshot?.recovery ?? null, recovery)) throw changed();
        return { raw, recovery };
      }
      passwordWrite.current = dataScope;
      setPasswordWriteScope(dataScope);
      try {
        await runAuthCommand(async () => {
          const reviewed = await readRecovery();
          let { recovery } = reviewed;
          if (recovery.expires_at !== undefined && recovery.expires_at * 1000 - Date.now() < 30_000) {
            const result = await checkPrivateRecovery((auth) => auth.refreshSession({ refresh_token: recovery.refresh_token }));
            const refreshed = result?.data.session;
            if (!isCurrent() || (refreshed && !sameLogin(refreshed))) throw changed();
            if (refreshed) {
              const credential = withPasswordRecovery(JSON.stringify(withoutProviderTokens(refreshed)), true);
              await writeRecovery(async () => {
                // The invitation and destination belong to this recovery, not the bearer.
                const marker = await sessionStorage.getItem(RECOVERY_KEY);
                await sessionStorage.updateIfCurrent(authSessionKey,
                  (stored) => isCurrent() && matchesSessionSnapshot(stored, reviewed.raw) && Boolean(pendingRecovery(stored, marker, reviewed.recovery)),
                  [[authSessionKey, credential]], [[RECOVERY_KEY, marker]]);
              });
            }
            // Another tab may have renewed the same recovery first.
            recovery = (await readRecovery()).recovery;
            if (recovery.expires_at !== undefined && recovery.expires_at * 1000 <= Date.now()) {
              throw new AuthActionError('Could not renew your password reset session. Check your connection or request a new reset link.');
            }
          }
          if (recovery.access_token !== session.access_token) {
            const renewedToken = recovery.access_token;
            const status = await checkPrivateRecovery((auth) => readMfaStatus(() => auth.mfa.getAuthenticatorAssuranceLevel(renewedToken)));
            recovery = (await readRecovery()).recovery;
            if (recovery.access_token !== renewedToken) throw changed();
            if (!status || status === 'unavailable') throw new AuthActionError('Could not verify your sign-in. Try saving again.');
            if (boundary.snapshot().session?.access_token !== renewedToken) receiveSession.current?.('TOKEN_REFRESHED', recovery);
            if (!isCurrent() || boundary.snapshot().session?.access_token !== renewedToken) throw changed();
            setAssurance({ userId, token: renewedToken, status });
            if (status !== 'ready') throw new AuthActionError('Verify your authenticator before changing your password.');
          }
          if (!isCurrent() || boundary.snapshot().session?.access_token !== recovery.access_token) throw changed();
          await updateRecoveryPassword(recovery, password);

          // Commit the confirmation against the same login. A token renewal
          // after the request began does not change the password's owner.
          const completed = await writeRecovery(async () => {
            // Link processing may have added an invitation or destination in
            // the meantime. Only the recovery login must still match.
            const pending = await sessionStorage.getItem(RECOVERY_KEY);
            return sessionStorage.updateIfCurrent(authSessionKey,
              (current) => isCurrent() && matchesStoredSession(current, recovery) && Boolean(pendingRecovery(current, pending, recovery)),
              (current) => {
                const updates: AuthStorageEntry[] = [[RECOVERY_KEY, JSON.stringify({ completed: { userId, sessionId } })]];
                if (storedPasswordRecovery(current)) updates.push([authSessionKey, withPasswordRecovery(restoredSignIn(current!).raw, false)]);
                return updates;
              }, [[RECOVERY_KEY, pending]]);
          }).catch(() => {
            throw new AuthActionError('Your password was saved. Sign out and sign in with your new password to finish.');
          });
          if (!completed || boundary.snapshot().scope !== dataScope) throw changed();
          boundary.completeRecovery(dataScope);
          setRecoveryScope((current) => current === dataScope ? null : current);
          setAuthReturn((current) => current?.flow === 'recovery' && current.userId === userId ? null : current);
        });
      } finally {
        if (passwordWrite.current === dataScope) {
          passwordWrite.current = null;
          setPasswordWriteScope(null);
        }
      }
    },
  }), [authenticatorSettings, authReturn, authTask, boundary, canChangeSignInEmail, client, closing, credentialScope, dataClient, dataScope, familySwitch, isLoading, isRecoveringPassword, leaveSession, linkError, listSignInAuthenticators, mfaStatus, nativeReturns, nativeStartupRestore, passwordResetDraft, passwordWriteScope, pausedExit, pendingNativeLinks, queryViewer, readOrChangeEmail, receiveNativeLink, recheckMfa, resumedInvite, retainingSession, runAuthCommand, runSignInCommand, sendConfirmation, session, signInRestore, signOutOtherSessions, verifySignInAuthenticator]);

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}

// The SDK's updateUser selects a session from shared storage, saves the
// response there and can remove a different flow's verifier on error.
// A password-only update needs no client-side session write. Send the same
// GoTrue request with the exact recovery credential the reader verified.
async function updateRecoveryPassword(session: Session, password: string) {
  const origin = process.env.EXPO_PUBLIC_SUPABASE_URL;
  const apikey = process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const failed = 'Could not save your password. Try again.';
  if (!origin || !apikey || !session.access_token) throw new AuthActionError(failed);
  const abort = new AbortController();
  const timeout = setTimeout(() => abort.abort(), 20_000);
  try {
    const response = await globalThis.fetch(origin.replace(/\/$/, '') + '/auth/v1/user', {
      method: 'PUT', redirect: 'error', cache: 'no-store', credentials: 'omit', signal: abort.signal,
      headers: {
        apikey, Authorization: `Bearer ${session.access_token}`, 'Content-Type': 'application/json',
        'X-Supabase-Api-Version': '2024-01-01',
      },
      body: JSON.stringify({ password }),
    });
    const result = await response.json().catch(() => null);
    if (!response.ok) {
      const code = typeof result?.error_code === 'string' ? result.error_code
        : typeof result?.code === 'string' ? result.code : undefined;
      throw friendlyAuthError({ code, message: '' }, failed);
    }
    if (result?.id !== session.user.id) throw new AuthActionError(failed);
  } catch (error) {
    if (error instanceof AuthActionError) throw error;
    throw new AuthActionError('Check your internet connection and try again.');
  } finally {
    clearTimeout(timeout);
  }
}

function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}

function invalidCredentials({ code, message }: { code?: string; message: string }) {
  return code === 'invalid_credentials' || message.toLowerCase().includes('invalid login credentials');
}

function friendlyAuthError({ code, message }: { code?: string; message: string }, fallback: string, checkRegistration = false): AuthActionError {
  const lower = message.toLowerCase();
  if (invalidCredentials({ code, message })) {
    return new AuthActionError('That email and password combination is not right.');
  }
  if (code === 'email_not_confirmed' || lower.includes('email not confirmed')) {
    return new AuthActionError('Confirm your email address before signing in.', true);
  }
  if (code === 'email_address_not_authorized') {
    return new AuthActionError('Mintea can’t send account email right now. Open Help for sign-in options.');
  }
  if (code === 'email_provider_disabled') {
    return new AuthActionError('Email sign-in is unavailable. Open Help for other sign-in options.');
  }
  if (code === 'signup_disabled') {
    return new AuthActionError('New accounts are unavailable. If you already have an account, sign in instead.');
  }
  if (code === 'over_email_send_rate_limit') {
    return new AuthActionError(EMAIL_REQUEST_THROTTLED);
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
  return new AuthActionError(fallback, false, checkRegistration);
}

/** Public routes also render in a demo-only build without an auth provider. */
export function useOptionalAuth(): AuthState | null {
  return useContext(AuthContext);
}

export function useAuth(): AuthState {
  const context = useOptionalAuth();
  if (!context) throw new Error('useAuth must be used inside <AuthProvider>');
  return context;
}

export function useClient(): MinteaClient {
  return useAuth().client;
}
