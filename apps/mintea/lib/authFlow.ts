import type { MinteaClient } from '@mintea/core';
import type { SocialProvider } from './nativeAuth';
import { isProductionMinteaAuth, loopbackSiteOrigin, publishedMinteaOrigin, trustedMinteaWebOrigin } from './siteUrl.js';

export type SignInStatus = 'signed-out' | 'switch-account';
export type AuthMode = 'sign-in' | 'sign-up';
export const FAMILY_SWITCH_RESUME = 'family-switch';

export function normalizeAuthMode(value: string | string[] | undefined): AuthMode {
  return (Array.isArray(value) ? value[0] : value) === 'sign-up' ? 'sign-up' : 'sign-in';
}

// React Native Web still schedules an input blur unless blurOnSubmit is false.
// Native uses submitBehavior; valid requests dismiss the keyboard explicitly.
export function authKeyboardSubmission(platform: string) {
  return platform === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const };
}

export function authenticatorCodeInput(value: string): string {
  return value.replace(/\D/g, '').slice(0, 6);
}

export function googlePasswordSetupLabel(platform: string): string {
  return platform === 'web' ? 'Previously used Google?' : 'Used Google on the web?';
}

// Shared by Profile, Access, lock and recovery. Do not read or reveal
// whether the current account actually has a goal on a covered screen.
export function sessionExitCopy(platform: string, drafts: 'unsaved' | 'settings' | 'password' | 'none' = 'unsaved') {
  const web = platform === 'web';
  const loss = drafts === 'settings' ? 'unsaved settings drafts and '
    : drafts === 'password' ? 'your password draft and '
    : drafts === 'unsaved' ? 'unsaved drafts and ' : '';
  return {
    scope: web ? 'You’ll sign out in all tabs at this Mintea web address.' : 'You’ll sign out on this device.',
    warning: `You’ll lose ${loss}any savings goals or scenarios kept only for this session.`,
    retained: web ? 'You’ll keep synced goals.' : 'You’ll keep synced goals and plans saved on this device.',
  };
}

export type SignInStatusCopy = {
  googleLabel: string;
  notice: string;
  subtitle: string;
};

export function normalizeSignInStatus(
  value: string | string[] | undefined,
): SignInStatus | null {
  const status = Array.isArray(value) ? value[0] : value;

  if (status === 'signed-out' || status === 'switch-account') return status;
  return null;
}

export function signInStatusCopy(
  status: SignInStatus | null,
  { googleAvailable, appleAvailable, scope }: { googleAvailable: boolean; appleAvailable?: boolean; scope: 'browser' | 'device' },
): SignInStatusCopy | null {
  if (!status) return null;
  const notice = `You’re signed out of Mintea ${scope === 'browser' ? 'in this browser' : 'on this device'}.`;
  if (status === 'switch-account') {
    const subtitle = appleAvailable
      ? (googleAvailable ? 'Choose a Google account, sign in with Apple, or use email.' : 'Sign in with Apple or use email.')
      : (googleAvailable ? 'Use a different Google account or enter another email.' : 'Enter the email and password for the other account.');
    return { googleLabel: 'Choose a Google account', notice, subtitle };
  }

  return {
    googleLabel: 'Continue with Google',
    notice,
    subtitle: 'Sign in whenever you’re ready.',
  };
}

/** Revoke the departing server session without changing local credentials. */
export async function revokeCurrentDeviceSession(client: MinteaClient, accessToken: string): Promise<void> {
  try {
    await client.auth.admin.signOut(accessToken, 'local');
  } catch {
    // Local sign-out has already committed. Remote revocation is best effort.
  }
}

export const MIN_PASSWORD_LENGTH = 8;
export const CONFIRMATION_RESEND_DELAY_MS = 60_000;
export const AUTH_INTENT_TTL_MS = 60 * 60 * 1000;
export const WEB_TASK_TTL_MS = 15 * 60 * 1000;
export const RECOVERY_INVITE_TTL_MS = 15 * 60 * 1000;
export const SIGNED_IN_RESET_PREFIX = 'signed-in.';

export type AuthFlow = 'signup' | 'oauth' | 'recovery';

export function authReturnFailureMessage(flow: AuthFlow | null): string {
  return flow === 'oauth' ? 'You can return to sign in and try Google again.'
    : 'Mintea couldn’t finish opening this link. It may have expired, been used already, or been opened on another device.';
}

/** The reset screen can reuse a valid sign-in email without putting it in a URL. */
export function passwordResetPrefill(email: string): string {
  return validateAuthEmail(email) ? '' : email.trim();
}

export type PasswordResetCompletion = { userId: string; epoch: number; invite: string | null };

export function completedPasswordReset(result: PasswordResetCompletion | null, userId: string | undefined, epoch: number, recovering: boolean) {
  return result && result.userId === userId && result.epoch === epoch && !recovering ? result : null;
}
type Param = string | string[] | null | undefined;

type AuthReturn = {
  flow: AuthFlow | null;
  attempt: string | null;
  hasCode: boolean;
  hasTokens: boolean;
  hasError: boolean;
};

function firstParam(value: Param): string | null {
  return (Array.isArray(value) ? value[0] : value) ?? null;
}

export function normalizeInviteToken(value: Param): string | null {
  const token = firstParam(value);
  return token && /^[a-f0-9]{64}$/i.test(token) ? token : null;
}

export function familyInviteFromFragment(fragment: Param): string | null {
  return firstParam(fragment)?.match(/^#?token=([a-f0-9]{64})$/i)?.[1] ?? null;
}

export function familyInviteFromLinkParams(token: Param, fragment: Param): string | null {
  if ((Array.isArray(token) && token.length !== 1) || (Array.isArray(fragment) && fragment.length !== 1)) return null;
  if (fragment != null) return token == null ? familyInviteFromFragment(fragment) : null;
  return normalizeInviteToken(token);
}

type WebOriginSettings = NonNullable<Parameters<typeof trustedMinteaWebOrigin>[1]>;

export function readFamilyInvitationInput(input: string, {
  localBrowser, previewOrigin = process.env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN, ...settings
}: WebOriginSettings & { localBrowser?: string } = {}): string | null {
  const value = input.trim();
  const token = normalizeInviteToken(value);
  if (token) return token;
  try {
    const url = new URL(value);
    const webOrigin = /^(https?:\/\/[^/?#]+)\/family\/accept(?:[?#]|$)/i.exec(value)?.[1];
    const local = loopbackSiteOrigin(webOrigin);
    const web = url.pathname === '/family/accept' && Boolean(trustedMinteaWebOrigin(webOrigin, { ...settings, previewOrigin })) &&
      (!local || local === loopbackSiteOrigin(localBrowser) || local === loopbackSiteOrigin(previewOrigin));
    const native = url.protocol === 'mintea:' && !url.port && `${url.hostname}${url.pathname}`.replace(/^\//, '') === 'family/accept';
    if ((!web && !native) || url.username || url.password) return null;
    // Keep already-issued browser and native invitation links usable.
    const tokens = url.searchParams.getAll('token');
    return familyInviteFromLinkParams(tokens.length ? tokens : undefined, value.includes('#') ? url.hash : undefined);
  } catch {
    return null;
  }
}

export function familySwitchDestination<Path extends '/family/accept' | '/(auth)/sign-in' | '/(auth)/verify-mfa'>(pathname: Path) {
  return { pathname, params: { resume: FAMILY_SWITCH_RESUME, ...(pathname === '/(auth)/sign-in' ? { status: 'switch-account' } : {}) } };
}

export function familyInviteDestination<Path extends '/family/accept' | '/(auth)/sign-in' | '/(auth)/verify-mfa'>(
  pathname: Path, invite: string | null, web: boolean,
) {
  if (web && invite) return `${pathname}#token=${invite}` as const;
  if (pathname === '/family/accept') return { pathname, params: invite ? { token: invite } : {} };
  return { pathname, params: invite ? { invite } : {} };
}

export function productionFamilyInviteUrl(token: string, supabaseUrl: string | undefined, siteUrl?: string): string | null {
  const invite = normalizeInviteToken(token);
  if (!invite || !isProductionMinteaAuth(supabaseUrl)) return null;
  // The browser can read the invitation without including it in HTTP request URLs.
  return `${publishedMinteaOrigin(siteUrl)}/family/accept#token=${invite}`;
}

export function browserFamilyInviteUrl(token: string, webOrigin: string, settings: WebOriginSettings): string | null {
  const invite = normalizeInviteToken(token);
  const origin = trustedMinteaWebOrigin(webOrigin, settings);
  if (!invite || !origin) return null;
  return productionFamilyInviteUrl(invite, settings.authUrl, settings.siteUrl) ?? `${origin}/family/accept#token=${invite}`;
}

export const accountDeletionReviewPath = '/security/delete-account';

const accountDestinations = {
  '/review': { href: '/review', label: 'Weekly review' },
  '/notifications': { href: '/(tabs)/notifications', label: 'Alerts' },
  '/dashboard': { href: '/(tabs)/dashboard', label: 'Overview' },
  '/accounts': { href: '/(tabs)/accounts', label: 'Accounts' },
  '/transactions': { href: '/(tabs)/transactions', label: 'Transactions' },
  '/budget': { href: '/(tabs)/budget', label: 'Budget' },
  '/bills': { href: '/(tabs)/bills', label: 'Bills' },
  '/plan': { href: '/(tabs)/plan', label: 'Plan' },
  '/reports': { href: '/(tabs)/reports', label: 'Reports' },
  '/more': { href: '/(tabs)/more', label: 'More' },
  '/settings': { href: '/(tabs)/settings', label: 'Settings' },
  '/credit': { href: '/credit', label: 'Credit center' },
  '/holdings': { href: '/holdings', label: 'Investments' },
  '/family': { href: '/family', label: 'Family' },
  [accountDeletionReviewPath]: { href: accountDeletionReviewPath, label: 'your account deletion review' },
} as const;

export type AccountPath = keyof typeof accountDestinations;

const publicActions = {
  'add-transaction': { href: '/transaction/new', hint: 'Sign in to add a transaction.' },
  'add-account': { href: '/account/new', hint: 'Sign in to add an account.' },
  'import-csv': { href: '/import', hint: 'Sign in to import transactions.' },
} as const;

type PublicAction = keyof typeof publicActions;
type WebTask = { kind: PublicAction } | { kind: 'budget-month'; month: string } | { kind: 'transaction-review' };
const accountTasks = {
  'bill-subscriptions': { path: '/bills', params: { section: 'subscriptions' }, hint: 'Sign in to open Subscriptions.' },
  'bank-connections': { path: '/settings', params: { section: 'banks', task: 'connections' }, hint: 'Sign in to review bank connections.' },
  'alert-preferences': { path: '/notifications', params: { pane: 'preferences' }, hint: 'Sign in to open Alerts preferences.' },
  'email-family': { path: '/family', params: { task: 'people' }, hint: 'Sign in to review Family access.' },
  'email-budget': { path: '/budget', params: null, hint: 'Sign in to open Budget.' },
  'email-weekly-review': { path: '/review', params: null, hint: 'Sign in to open Weekly review.' },
} as const;
type AccountTaskKind = keyof typeof accountTasks;
type AccountTask = { kind: AccountTaskKind };
type AccountTaskDestination = AccountPath | AccountTask;
export type RecoveryDestination = AccountPath | { kind: 'email-family' | 'alert-preferences' };
type AuthTaskDestination = AccountTaskDestination | WebTask;

function isAccountTaskKind(value: string): value is AccountTaskKind {
  return Object.hasOwn(accountTasks, value);
}

function canPersistWebSignInTask(task: AuthTaskDestination) {
  // Among bare account paths, only the public deletion review survives a
  // sign-in reload. Parameterized tasks store their allowed kind and values.
  return typeof task !== 'string' || task === accountDeletionReviewPath;
}

export function accountReturnPath(pathname: string): AccountPath | null {
  const path = pathname.replace(/\/$/, '');
  if (path === '/billing') return '/bills';
  return Object.hasOwn(accountDestinations, path) ? path as AccountPath : null;
}

function isPublicAction(value: string): value is PublicAction {
  return Object.hasOwn(publicActions, value);
}

export function budgetMonthFromLink(value: unknown): string | null {
  return typeof value === 'string' && /^(?:19\d{2}|[2-9]\d{3})-(?:0[1-9]|1[0-2])(?:-01)?$/.test(value)
    ? value.slice(0, 7) + '-01' : null;
}

function subscriptionsFromLink(search: string): AccountTask | null {
  const params = new URLSearchParams(search);
  const [section, ...duplicates] = params.getAll('section');
  return section === 'subscriptions' && duplicates.length === 0 && !params.has('fromOverview') && !params.has('fromStatement')
    ? { kind: 'bill-subscriptions' } : null;
}

function emailTaskFromLink(path: string | null, search: string): AccountTask | null {
  // These links need only a fixed destination. Keep the email marker out of
  // the authenticated route and reject additional parameters for this task.
  if (path === '/family' && (search === '?from=email' || search === '?task=people')) return { kind: 'email-family' };
  if (search === '?from=email') {
    if (path === '/budget') return { kind: 'email-budget' };
    if (path === '/review') return { kind: 'email-weekly-review' };
  }
  if (path !== '/settings' && path !== '/notifications') return null;
  const params = new URLSearchParams(search);
  const count = Array.from(params.keys()).length;
  if (path === '/settings' && count === 2 && params.get('section') === 'banks' && params.get('task') === 'connections') {
    return { kind: 'bank-connections' };
  }
  return path === '/notifications' && count === 1 && params.get('pane') === 'preferences' ? { kind: 'alert-preferences' } : null;
}

/** Convert the current browser location into an allowlisted task and discard all other URL data. */
export function webAuthTask(pathname: string, search = ''): AuthTaskDestination | null {
  const path = pathname.replace(/\/$/, '');
  const action = (Object.keys(publicActions) as PublicAction[]).find((kind) => publicActions[kind].href === path);
  if (action) return { kind: action };
  if (path === '/budget') {
    const [value, ...duplicates] = new URLSearchParams(search).getAll('month');
    const month = budgetMonthFromLink(value);
    if (duplicates.length === 0 && month) return { kind: 'budget-month', month: month.slice(0, 7) };
  } else if (path === '/transactions') {
    const [review, ...duplicates] = new URLSearchParams(search).getAll('review');
    if (duplicates.length === 0 && review === '1') return { kind: 'transaction-review' };
  } else if (path === '/bills') {
    return subscriptionsFromLink(search) ?? '/bills';
  }
  return emailTaskFromLink(path, search) ?? accountReturnPath(pathname);
}

export function nativeAuthTaskDestination(value: unknown): AccountTaskDestination | null {
  if (typeof value === 'string') return accountReturnPath(value);
  if (!value || typeof value !== 'object' || !('kind' in value) || typeof value.kind !== 'string') return null;
  return isAccountTaskKind(value.kind) ? { kind: value.kind } : null;
}

export function passwordRecoveryDestination(value: unknown): RecoveryDestination | null {
  const task = nativeAuthTaskDestination(value);
  if (typeof task === 'string') return task;
  return task?.kind === 'email-family' || task?.kind === 'alert-preferences' ? { kind: task.kind } : null;
}

function readTaskDestination(value: unknown, web: boolean): AuthTaskDestination | null {
  const account = nativeAuthTaskDestination(value);
  if (account || !web) return account;
  if (!value || typeof value !== 'object' || !('kind' in value) || typeof value.kind !== 'string') return null;
  if (isPublicAction(value.kind)) return { kind: value.kind };
  if (value.kind === 'transaction-review') return { kind: 'transaction-review' };
  if (value.kind === 'budget-month' && 'month' in value) {
    const month = budgetMonthFromLink(value.month);
    if (month) return { kind: 'budget-month', month: month.slice(0, 7) };
  }
  return null;
}

function taskPath(task: AuthTaskDestination) {
  if (typeof task === 'string') return task;
  if (task.kind === 'budget-month') return '/budget';
  if (task.kind === 'transaction-review') return '/transactions';
  if (isAccountTaskKind(task.kind)) return accountTasks[task.kind].path;
  return publicActions[task.kind].href;
}

function nativeAccountLink(url: string | null) {
  return url?.match(/^mintea:\/\/\/?(security\/delete-account|[a-z-]+)\/?(\?[^#\r\n\u2028\u2029]*)?(?:#.*)?$/);
}

export function nativeAccountReturnPath(url: string | null): AccountPath | null {
  const match = nativeAccountLink(url);
  return match ? accountReturnPath(`/${match[1]}`) : null;
}

function nativeAuthTask(url: string | null): AccountTaskDestination | null {
  const match = nativeAccountLink(url);
  if (match?.[1] === 'bills') return subscriptionsFromLink(match[2] ?? '') ?? '/bills';
  if (!match) return null;
  const path = accountReturnPath(`/${match[1]}`);
  return emailTaskFromLink(path, match[2] ?? '') ?? path;
}

export function signedInDestination(invite: Param, destination: AuthTaskDestination | null = null, web = false) {
  const token = normalizeInviteToken(invite);
  if (token) return familyInviteDestination('/family/accept', token, web);
  const task = readTaskDestination(destination, web);
  if (!task) return accountDestinations['/dashboard'].href;
  if (typeof task === 'string') return accountDestinations[task].href;
  if (task.kind === 'budget-month') return { pathname: accountDestinations['/budget'].href, params: { month: task.month } } as const;
  if (task.kind === 'transaction-review') return { pathname: accountDestinations['/transactions'].href, params: { review: '1' } } as const;
  if (isAccountTaskKind(task.kind)) {
    const { path, params } = accountTasks[task.kind];
    const destination = accountDestinations[path].href;
    return params ? { pathname: destination, params } as const : destination;
  }
  return publicActions[task.kind].href;
}

export function signInDestinationHint(destination: AuthTaskDestination | null) {
  const task = readTaskDestination(destination, true);
  if (!task || task === '/dashboard') return undefined;
  if (typeof task === 'string') return `Sign in to open ${accountDestinations[task].label}.`;
  if (task.kind === 'budget-month') return 'Sign in to open Budget.';
  if (task.kind === 'transaction-review') return 'Sign in to review transactions.';
  if (isAccountTaskKind(task.kind)) return accountTasks[task.kind].hint;
  return publicActions[task.kind].hint;
}

type WebLocation = Pick<Location, 'pathname' | 'search'> & Partial<Pick<Location, 'hash'>>;
type WebSignIn = {
  location: WebLocation;
  storage: () => Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;
  newId: () => string;
};
export type WebPasswordOutcome = 'accepted' | 'retry' | 'discard';
const WEB_SIGN_IN_KEY = 'mintea.web-sign-in-task';
const webEntryId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;

function signInEntry(location: WebLocation) {
  if (location.pathname.replace(/\/$/, '') !== '/sign-in' || location.hash) return null;
  const params = new URLSearchParams(location.search);
  const [id, ...duplicates] = params.getAll('task');
  if (params.has('status') || params.has('invite') || params.has('resume') || duplicates.length || !id || !webEntryId.test(id)) return null;
  return id;
}

function reviewRecoveryEntry(location: WebLocation, preferences: boolean) {
  if (location.hash) return null;
  const path = location.pathname.replace(/\/$/, '');
  const params = new URLSearchParams(location.search);
  const [id, ...duplicates] = params.getAll('task');
  if (!id || duplicates.length || !webEntryId.test(id)) return null;
  const count = Array.from(params.keys()).length;
  if (path === '/help' && !preferences && count === 2 && params.get('topic') === 'sign-in') return id;
  return path === '/forgot-password' && (count === 1 || (preferences && count === 2 && params.get('setup') === 'google'))
    ? id : null;
}

export function createAuthTask(now = Date.now, initialWebTask: AuthTaskDestination | null = null, web?: WebSignIn) {
  let userId: string | null = null;
  let epoch = 0;
  let blocked = false;
  let pending: { task: AuthTaskDestination; expiresAt: number } | null = null;
  let entryId: string | null = null;
  let needsClaim = false;
  let passwordRetryForm: object | null = null;
  let receivedNativeDestination = false;
  // Session changes can unmount Settings before its signOut promise settles.
  // Keep the chosen sign-in prompt in this tab only, never the prior identity.
  let exit: { status: SignInStatus; alertSwitchUntil?: number } | null = null;

  function remember(task: AuthTaskDestination) {
    pending = { task, expiresAt: now() + AUTH_INTENT_TTL_MS };
    entryId = null;
    needsClaim = Boolean(web && !userId && typeof task !== 'string');
    passwordRetryForm = null;
  }

  // A protected tab's navigator may not have mounted when its layout
  // redirects to sign-in. Only the allowlisted task survives that transition.
  const initial = readTaskDestination(initialWebTask, true);
  if (initial) remember(initial);
  if (web) {
    const id = signInEntry(web.location);
    if (id) {
      try {
        const record = JSON.parse(web.storage().getItem(WEB_SIGN_IN_KEY) ?? 'null');
        if (record?.id === id && Number.isFinite(record.expiresAt) && record.expiresAt > now() && record.expiresAt <= now() + WEB_TASK_TTL_MS) {
          const task = readTaskDestination(record.task, true);
          if (task && canPersistWebSignInTask(task)) {
            pending = { task, expiresAt: record.expiresAt };
            entryId = id;
            needsClaim = true;
          }
        }
      } catch {
        // A browser can deny session storage. Sign-in still works in this page.
      }
    }
  }

  function clearSignInEntry() {
    try { web?.storage().removeItem(WEB_SIGN_IN_KEY); } catch { /* Storage may be unavailable. */ }
  }

  function discardPublicTask(expected = pending) {
    if (pending !== expected) return;
    clearSignInEntry();
    if (pending && (typeof pending.task !== 'string' || (web && pending.task === accountDeletionReviewPath))) pending = null;
    entryId = null;
    needsClaim = false;
    passwordRetryForm = null;
  }

  function abandon() {
    discardPublicTask();
    pending = null;
    epoch++;
  }

  function suppress() {
    abandon();
    // The old protected screen may still be focused while sign-out commits.
    blocked = true;
  }

  function peek() {
    return !exit && pending && pending.expiresAt > now() ? pending.task : null;
  }

  function matchesRecoveryEntry(location: WebLocation) {
    const task = peek();
    const preferences = typeof task === 'object' && task?.kind === 'alert-preferences';
    return entryId !== null && (preferences || task === accountDeletionReviewPath) &&
      reviewRecoveryEntry(location, preferences) === entryId;
  }

  return {
    setUser(next: string | null) {
      const changed = Boolean(userId && userId !== next);
      if (changed) suppress();
      if (next && next !== userId) exit = null;
      userId = next;
      return changed;
    },
    async endSession(status: SignInStatus, signOut: () => Promise<void>, next?: 'alert-preferences') {
      const request = { status, alertSwitchUntil: userId && status === 'switch-account' && next === 'alert-preferences'
        ? now() + WEB_TASK_TTL_MS : undefined };
      exit = request;
      try {
        await signOut();
      } catch (error) {
        if (exit === request) exit = null;
        throw error;
      }
    },
    switchingAccount: () => !!userId && exit?.status === 'switch-account',
    signInStatus: () => userId ? null : exit?.status ?? null,
    rememberGuarded(pathname: string, webLocation?: WebLocation) {
      // A confirmed switch in Alerts can start one fresh, fixed task in
      // this tab. Never carry over the previous account's task or URL.
      if (!userId && exit?.alertSwitchUntil !== undefined) {
        const deadline = exit.alertSwitchUntil;
        delete exit.alertSwitchUntil;
        if (deadline > now() && accountReturnPath(pathname) === '/notifications' &&
            (!webLocation || (accountReturnPath(webLocation.pathname) === '/notifications' &&
              emailTaskFromLink('/notifications', webLocation.search)?.kind === 'alert-preferences'))) {
          exit = null;
          blocked = false;
          remember({ kind: 'alert-preferences' });
        }
        return;
      }
      if (blocked || exit) return;
      const matchesLocation = pathname.replace(/\/$/, '') === webLocation?.pathname.replace(/\/$/, '');
      const search = matchesLocation ? webLocation?.search ?? '' : '';
      const path = accountReturnPath(pathname);
      const task = webLocation && !userId ? webAuthTask(pathname, search) : emailTaskFromLink(path, search) ?? path;
      // A guard that only knows the pathname should keep a matching task
      // already read from the initial browser address or native link.
      const current = peek();
      if (!matchesLocation && current && typeof current !== 'string' && task === taskPath(current)) return;
      if (task) remember(task);
      else if (matchesLocation && pathname !== '/' && current) abandon();
    },
    prepareWebSignIn() {
      if (!web || !pending || !peek() || !canPersistWebSignInTask(pending.task)) return null;
      if (entryId) return entryId;
      pending.expiresAt = Math.min(pending.expiresAt, now() + WEB_TASK_TTL_MS);
      try {
        entryId = web.newId();
        needsClaim = true;
        web.storage().setItem(WEB_SIGN_IN_KEY, JSON.stringify({ id: entryId, ...pending }));
      } catch { /* Refresh is optional when the browser denies storage. */ }
      return entryId;
    },
    beginWebSignIn(location: WebLocation) {
      if (passwordRetryForm || (entryId ? entryId !== signInEntry(location) : needsClaim)) discardPublicTask();
      clearSignInEntry();
      needsClaim = false;
      const attempt = pending;
      return () => discardPublicTask(attempt);
    },
    beginWebPasswordSignIn(location: WebLocation, form: object) {
      if (passwordRetryForm && passwordRetryForm !== form) discardPublicTask();
      const id = signInEntry(location);
      if (!id || id !== entryId || !pending || !canPersistWebSignInTask(pending.task)) return null;
      const attempt = pending;
      clearSignInEntry();
      // Only the local password response can claim this task. A login
      // arriving from another tab must not be able to take it while we wait.
      needsClaim = true;
      return (outcome: WebPasswordOutcome, current: WebLocation) => {
        if (pending !== attempt) return;
        if (id !== signInEntry(current) || attempt.expiresAt <= now()) discardPublicTask(attempt);
        else if (outcome === 'retry' && !userId) passwordRetryForm = form;
        else if (outcome === 'accepted' && userId) {
          needsClaim = false;
          passwordRetryForm = null;
        } else discardPublicTask(attempt);
      };
    },
    canUseDeletionRecoveryTask(id: string) {
      return !userId && entryId === id && peek() === accountDeletionReviewPath;
    },
    closeWebSignIn(location: WebLocation, preferencesId?: string) {
      const task = peek();
      // The reset form may keep this exact entry in memory for a replacement
      // link. It cannot revive the sign-in page or be claimed by another tab.
      if (!userId && preferencesId && entryId === preferencesId && signInEntry(location) === entryId &&
          typeof task === 'object' && task?.kind === 'alert-preferences') {
        clearSignInEntry();
        needsClaim = true;
        passwordRetryForm = null;
        return entryId;
      }
      discardPublicTask();
      return null;
    },
    leaveWebSignIn(id: string, location: WebLocation) {
      if (userId || entryId !== id || entryId === signInEntry(location)) return;
      if (matchesRecoveryEntry(location)) return;
      discardPublicTask();
    },
    retireWebSignInForReset(location: WebLocation) {
      const reset = location.pathname.replace(/\/$/, '') === '/forgot-password';
      if (reset && matchesRecoveryEntry(location)) {
        // Retire the reloadable sign-in entry. The visible reset page can
        // still send a replacement link until the reader leaves this flow.
        clearSignInEntry();
        return;
      }
      discardPublicTask();
    },
    clearInactiveWebSignIn() { if (!entryId) clearSignInEntry(); },
    discardPublicTask: () => discardPublicTask(),
    requestDeletionReview() {
      if (userId || !blocked) return;
      // This is a deliberate new task even after an earlier sign-out.
      exit = null;
      abandon();
      blocked = false;
    },
    requestFamilyPeopleReview() {
      if (userId) return;
      // A fresh request opens People after sign-in without reviving the
      // invitation or any earlier account's destination.
      exit = null;
      abandon();
      blocked = false;
      remember({ kind: 'email-family' });
    },
    receiveNative(url: string | null, initial = false) {
      const path = nativeAuthTask(url);
      if (!path || (initial && receivedNativeDestination)) return;
      receivedNativeDestination = true;
      if (initial || !userId) {
        exit = null;
        blocked = false;
        remember(path);
      }
    },
    arrived(pathname: string) {
      if (pending && taskPath(pending.task) === (accountReturnPath(pathname) ?? pathname.replace(/\/$/, ''))) abandon();
    },
    getEpoch: () => epoch,
    restore(destination: AuthTaskDestination | null, expectedUser: string | null, expectedEpoch: number) {
      if (blocked || exit || expectedEpoch !== epoch || (userId && userId !== expectedUser)) return false;
      const task = readTaskDestination(destination, true);
      if (task) {
        remember(task);
        needsClaim = false;
      } else pending = null;
      return true;
    },
    peek,
    peekForExternalFlow(location?: WebLocation) {
      const path = peek();
      if (userId) return null;
      if (location && entryId && (path === accountDeletionReviewPath ||
          (typeof path === 'object' && path?.kind === 'alert-preferences')) && signInEntry(location) !== entryId &&
          (location.pathname.replace(/\/$/, '') !== '/forgot-password' || !matchesRecoveryEntry(location))) return null;
      return path;
    },
    isUser: (expectedUser: string) => expectedUser === userId,
    abandon,
    suppress,
    take(expectedUser: string) {
      if (expectedUser !== userId) return null;
      const path = needsClaim ? null : peek();
      abandon();
      blocked = false;
      return path;
    },
  };
}

export function authReturnPath(flow: AuthFlow, attempt?: string): string {
  const params = new URLSearchParams({ flow });
  if (attempt) params.set('attempt', attempt);
  const path = flow === 'recovery' ? '/reset-password' : '/auth/callback';
  return `${path}?${params}`;
}

export function browserAuthReturnUrl(flow: AuthFlow, attempt: string, webOrigin: string, settings: WebOriginSettings): string | null {
  const origin = trustedMinteaWebOrigin(webOrigin, settings);
  // PKCE and local continuation data belong to the browser that initiated
  // the request. Each approved hosted origin finishes its own attempts.
  return origin ? `${origin}${authReturnPath(flow, attempt)}` : null;
}

export function nativeAuthReturnUrl(
  flow: AuthFlow, attempt: string, createURL: typeof import('expo-linking').createURL, usesDevelopmentHost: boolean,
): string {
  const [route = '', search] = authReturnPath(flow, attempt).split('?');
  // Keep the separator for Expo's development host. For a standalone app,
  // omitting it produces mintea://auth/callback or mintea://reset-password.
  return createURL(usesDevelopmentHost ? route : route.slice(1), {
    queryParams: Object.fromEntries(new URLSearchParams(search)),
  });
}

const authResponseParameters = [
  'code',
  'error',
  'error_code',
  'error_description',
  'access_token',
  'refresh_token',
  'provider_token',
  'provider_refresh_token',
  'expires_in',
  'expires_at',
  'token_type',
  'type',
];

/** Callback metadata only. Supabase handles the credentials and code verifier. */
export function readAuthReturn(href: string): AuthReturn {
  const url = new URL(href);
  const host = url.protocol === 'https:' || url.protocol === 'http:' ? '' : url.host;
  const route = `${host}/${url.pathname}`.replace(/\/+/g, '/').replace(/^\/|\/$/g, '');
  if (route !== '' && route !== 'auth/callback' && route !== 'reset-password') {
    return { flow: null, attempt: null, hasCode: false, hasTokens: false, hasError: false };
  }
  const query = url.searchParams;
  const fragment = new URLSearchParams(url.hash.slice(1));
  const has = (name: string) => query.has(name) || fragment.has(name);
  const flowParam = query.get('flow');
  const flow = route === 'reset-password' || query.get('type') === 'recovery' || fragment.get('type') === 'recovery'
    ? 'recovery'
    : route === 'auth/callback' && (flowParam === 'signup' || flowParam === 'oauth')
      ? flowParam
      : null;

  return {
    flow,
    attempt: query.get('attempt'),
    hasCode: has('code'),
    hasTokens: has('access_token') || has('refresh_token') || has('provider_token') || has('provider_refresh_token'),
    hasError: has('error') || has('error_code') || has('error_description'),
  };
}

// GoTrue marks Auth redirects with one empty "sb" field. Older returns
// omit it. It is never a credential, an identity claim or a destination.
const invitationFragmentFields = new Set(['type', 'access_token', 'refresh_token', 'expires_in', 'expires_at', 'token_type', 'sb']);

/** Recognizes a browser handoff for help only. The fragment proves no identity or outcome. */
export function webAccountInvitationReturn(href: string): 'instructions' | 'unsupported' | null {
  const url = new URL(href);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (!url.searchParams.getAll('type').includes('invite') && !fragment.getAll('type').includes('invite')) return null;
  if (url.pathname !== '/' || url.search || fragment.get('sb') ||
      Array.from(fragment.keys()).some((name) => !invitationFragmentFields.has(name) || fragment.getAll(name).length !== 1) ||
      !fragment.get('access_token')?.trim() || !fragment.get('refresh_token')?.trim()) return 'unsupported';
  return 'instructions';
}

export function webAuthCode(href: string): string | null {
  const info = readAuthReturn(href);
  if (!info.hasCode || info.hasTokens || info.hasError || webAccountInvitationReturn(href)) return null;
  const url = new URL(href);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
  const codes = url.searchParams.getAll('code');
  return codes.length === 1 && !new URLSearchParams(url.hash.slice(1)).has('code') ? codes[0] || null : null;
}

export function cleanAuthReturn(href: string): string {
  const url = new URL(href);
  for (const name of [...authResponseParameters, 'attempt']) {
    url.searchParams.delete(name);
  }
  const fragment = new URLSearchParams(url.hash.slice(1));
  if (authResponseParameters.some((name) => fragment.has(name))) url.hash = '';
  return `${url.pathname}${url.search}${url.hash}`;
}

export type AuthIntent = { flow: AuthFlow; attempt: string; invite: string; expiresAt: number };

export type AuthTaskIntent = { flow: AuthFlow; attempt: string; path: AuthTaskDestination; expiresAt: number };

export function matchesSignedInReset(raw: string | null, attempt: string, sessionId: string | null, now: number): boolean {
  if (!raw || !sessionId) return false;
  try {
    const intent: { attempt?: unknown; sessionId?: unknown; expiresAt?: unknown } | null = JSON.parse(raw);
    return intent?.attempt === attempt && intent.sessionId === sessionId &&
      typeof intent.expiresAt === 'number' && intent.expiresAt > now;
  } catch {
    return false;
  }
}

export type NativeOAuthAttempt = {
  id: string;
  provider: SocialProvider;
  switching: boolean;
  expiresAt: number;
  invite: string | null;
  destination: AccountTaskDestination | null;
};

export function readNativeOAuthAttempt(raw: string | null): NativeOAuthAttempt | null {
  if (!raw) return null;
  try {
    const record: Partial<NativeOAuthAttempt> | null = JSON.parse(raw);
    if (typeof record?.id !== 'string' || (record.provider !== 'google' && record.provider !== 'apple') ||
        typeof record.expiresAt !== 'number' || !Number.isFinite(record.expiresAt)) return null;
    return {
      id: record.id,
      provider: record.provider,
      switching: record.switching === true,
      expiresAt: record.expiresAt,
      invite: typeof record.invite === 'string' ? normalizeInviteToken(record.invite) : null,
      destination: nativeAuthTaskDestination(record.destination),
    };
  } catch {
    return null;
  }
}

export function readRecoveryRecord(raw: string | null, userId: string, sessionId: string | null, now: number):
  { invite: string | null; destination: RecoveryDestination | null } | null {
  if (!raw || !sessionId) return null;
  try {
    const record: { userId?: unknown; sessionId?: unknown; expiresAt?: unknown; invite?: unknown; destination?: unknown } | null = JSON.parse(raw);
    if (record?.userId !== userId || record.sessionId !== sessionId) return null;
    const fresh = typeof record.expiresAt === 'number' && record.expiresAt > now;
    const invite = fresh && typeof record.invite === 'string' ? normalizeInviteToken(record.invite) : null;
    const destination = fresh && !invite ? passwordRecoveryDestination(record.destination) : null;
    return { invite, destination };
  } catch {
    return null;
  }
}

export function readAuthTaskIntent(
  serialized: string | null,
  { flow, attempt }: Pick<AuthReturn, 'flow' | 'attempt'>,
  now: number,
  web = false,
): AuthTaskDestination | null {
  if (!serialized || !flow || !attempt) return null;
  try {
    const stored: Partial<AuthTaskIntent> | null = JSON.parse(serialized);
    if (stored?.flow === flow && stored.attempt === attempt && typeof stored.expiresAt === 'number' &&
        Number.isFinite(stored.expiresAt) && stored.expiresAt > now) {
      return flow === 'recovery' ? passwordRecoveryDestination(stored.path) : readTaskDestination(stored.path, web);
    }
  } catch {
    // An inaccessible or malformed record cannot prevent authentication.
  }
  return null;
}

export function readAuthIntent(
  serialized: string | null,
  { flow, attempt }: Pick<AuthReturn, 'flow' | 'attempt'>,
  now: number,
): string | null {
  if (!serialized || !flow || !attempt) return null;
  try {
    const intent: Partial<AuthIntent> | null = JSON.parse(serialized);
    if (
      intent?.flow === flow &&
      intent.attempt === attempt &&
      typeof intent.expiresAt === 'number' &&
      intent.expiresAt > now &&
      typeof intent.invite === 'string'
    ) {
      return normalizeInviteToken(intent.invite);
    }
  } catch {
    // Private browsing or corrupt local state must not block sign-in.
  }
  return null;
}

export function validateAuthEmail(email: string): string | undefined {
  if (!email.trim()) return 'Enter your email address.';
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim())) {
    return 'Enter a valid email address.';
  }
}

export function validateAuthPassword(password: string, isNew: boolean): string | undefined {
  if (!password) return 'Enter your password.';
  if (isNew && password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
}
