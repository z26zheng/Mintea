import { useCallback, useRef, useState, useSyncExternalStore } from 'react';
import Constants from 'expo-constants';
import { Platform } from 'react-native';
import {
  useIsMutating,
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from '@tanstack/react-query';
import {
  createLinkToken,
  EdgeFunctionResponseError,
  EdgeFunctionTransportError,
  exchangePublicToken,
  fetchPlaidExchangeStatus,
  fetchPlaidItems,
  fetchPlaidLinkAvailability,
  finishSavedPlaidAuthorization,
  isPlaidSetupPending,
  plaidConnectionRefreshFeedback,
  profileQuery,
  queryKeys,
  reviewSavedPlaidAuthorization,
  syncPlaidItem,
  type ExchangeResponse,
  type LinkTokenOptions,
  type PlaidBalanceRefreshState,
  type PlaidLinkAvailability,
  type PlaidLinkPlatform,
  type PlaidStatementRecovery,
  type PlaidExchangeStatus,
  type PlaidSyncNotice,
} from '@mintea/core';

import type { useAccountAccess } from './accountAccessBoundary';
import { useAuth } from './auth';
import { localSessionId } from './authSession';
import { RequestDeadlineError, withRequestDeadline } from './requestDeadline';
import { httpsSiteOrigin, legacyMinteaOrigin } from './siteUrl.js';

const LINK_PLATFORM: PlaidLinkPlatform =
  Platform.OS === 'ios' || Platform.OS === 'android' ? Platform.OS : 'web';
const PLAID_COMPLETION_REQUEST_MS = 45_000;
const confirmationRetryWindowMs = 120_000;
const confirmationRetryLimit = 2;
const openConnectionCopy = 'Plaid Link could not open. Try again.';
const verifyConnectionCopy = 'Could not verify this bank connection. Try again.';
const checkConnectionCopy = 'Could not check the latest bank connection. Try again before connecting a bank.';
const linkIssuanceReviewCopy = 'Could not confirm this bank connection. A live attempt may have used a household connection slot. Check Bank connections before starting again.';
const enrollmentPausedCopy = 'New live bank connections are paused.';
const iosCallbackPath = '/link/ios';

function isEnrollmentPause(error: unknown) {
  return error instanceof EdgeFunctionResponseError && error.status === 503 &&
    error.code === 'PLAID_PRODUCTION_ENROLLMENT_PAUSED';
}

function isReplyUnconfirmed(error: unknown) {
  return error instanceof EdgeFunctionTransportError || error instanceof RequestDeadlineError;
}

function permitsExactLinkRetry(error: unknown) {
  return isReplyUnconfirmed(error) || isEnrollmentPause(error) ||
    (error instanceof EdgeFunctionResponseError && error.status === 409 &&
      (error.code === 'PLAID_LINK_CONFIRMATION_PENDING' || error.code === 'PLAID_LINK_EXCHANGE_BUSY'));
}

function builtInIosRedirectUri(): string | null {
  const value: unknown = Constants.expoConfig?.extra?.plaidIosLink;
  if (value === undefined) return null;

  const origin = typeof value === 'string' && value.endsWith(iosCallbackPath)
    ? httpsSiteOrigin(value.slice(0, -iosCallbackPath.length)) : null;
  if (!origin || origin === legacyMinteaOrigin || value !== origin + iosCallbackPath) {
    throw new Error('Could not verify how Plaid will return to this iOS build.');
  }
  return value;
}

export type ConnectStatus =
  | 'idle'
  | 'creating-token'
  | 'awaiting-user'
  | 'awaiting-confirmation'
  | 'exchanging'
  | 'syncing'
  | 'done'
  | 'error';

type ConnectionFeedback = PlaidBalanceRefreshState & {
  sessionScope: object;
  itemId: string;
  notice: PlaidSyncNotice;
  linked: boolean;
  afterReconnect?: boolean;
  initialImport?: boolean;
};

type PlaidLoginScope = { userId: string; householdId: string; sessionId: string };
type AccountAccess = NonNullable<ReturnType<typeof useAccountAccess>>;
type ConfirmationScope = {
  login: PlaidLoginScope;
  monitor: AccountAccess['monitor'];
  revision: number;
  expiresAt: number;
};
type LinkConfirmation = ConfirmationScope & { reviewRevision: number };
type PendingConfirmation = ConfirmationScope & { publicToken: string; phoneNumber?: string; retries: number };
type Authorize = (signal?: AbortSignal) => Promise<string>;
type BeginOptions = Omit<LinkTokenOptions, 'iosRedirectUri' | 'webRedirectMode'> & {
  onPrepared?: (
    link: { linkToken: string; expiration: string; redirectUri: string },
    isCurrent: () => boolean,
  ) => Promise<void>;
};

async function waitForConfirmationAccess(
  context: ConfirmationScope,
  matches: () => boolean,
  client: ReturnType<typeof useAuth>['client'],
) {
  const { monitor, login, expiresAt } = context;
  const status = monitor.getSnapshot().status;
  if (!matches() || status === 'unavailable') return false;
  if (status === 'ready') return true;

  const controller = new AbortController();
  const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || !matches() || session?.user.id !== login.userId ||
        localSessionId(session) !== login.sessionId) controller.abort();
  });
  try {
    return await withRequestDeadline((signal) => new Promise<boolean>((resolve) => {
      function finish(ready: boolean) {
        unsubscribe();
        signal.removeEventListener('abort', cancel);
        resolve(ready);
      }
      const cancel = () => finish(false);
      const check = () => {
        const latest = monitor.getSnapshot();
        if (signal.aborted || !matches() || latest.status === 'unavailable') finish(false);
        else if (latest.status === 'ready') finish(true);
      };
      const unsubscribe = monitor.subscribe(check);
      signal.addEventListener('abort', cancel, { once: true });
      check();
    }), verifyConnectionCopy, Math.max(0, expiresAt - Date.now()), controller);
  } catch {
    return false;
  } finally {
    subscription.unsubscribe();
  }
}

function usePlaidScope() {
  const { client, session, sessionScope, isCurrentSession, mfaStatus } = useAuth();
  const profile = useQuery({ ...profileQuery(client), enabled: Boolean(session) });
  const userId = session?.user.id;
  const householdId = profile.data?.id === userId ? profile.data?.household_id : undefined;
  return { client, sessionScope, userId, householdId, loginId: session ? localSessionId(session) : null, isCurrentSession, mfaStatus, scopeReady: Boolean(userId && householdId),
    loadingHousehold: !householdId && profile.isFetching };
}

export type PlaidExchangeReview = Readonly<{
  phase: 'exchanging' | 'recovering' | 'awaiting-confirmation' | 'link-issuance-review' | 'pending' | 'unconfirmed' | 'saved';
  differentBank?: 'pending' | 'uncertain';
}>;

export function plaidExchangeReviewBusy(review: PlaidExchangeReview | null) {
  return review?.phase === 'exchanging' || review?.phase === 'recovering';
}

function createExchangeReview() {
  let current: PlaidExchangeReview | null = null;
  let prior: PlaidExchangeReview | null = null;
  let enrollmentPaused = false;
  let enrollmentPauseRevision = 0;
  let availabilityCheck: { review: PlaidExchangeReview; unavailable: boolean } | null = null;
  // The credential stays private to the in-memory store. No status read
  // dispatches it. Each explicit retry must recheck the exact server receipt.
  let confirmation: PendingConfirmation | null = null;
  let expiryTimer: ReturnType<typeof setTimeout> | undefined;
  let unsubscribeAccess: (() => void) | undefined;
  let revision = 0;
  const listeners = new Set<() => void>();
  const notify = () => listeners.forEach((listener) => listener());
  function publish(next: PlaidExchangeReview | null) {
    availabilityCheck = null;
    current = next;
    revision++;
    notify();
  }
  function clearConfirmation() {
    confirmation = null;
    if (expiryTimer !== undefined) clearTimeout(expiryTimer);
    expiryTimer = undefined;
    unsubscribeAccess?.();
    unsubscribeAccess = undefined;
  }
  function expireConfirmation() {
    clearConfirmation();
    prior = null;
    publish({ phase: 'unconfirmed' });
  }
  function observe(expected: PlaidExchangeReview | null, outcome: PlaidExchangeStatus) {
    if (current !== expected || plaidExchangeReviewBusy(current)) return undefined;
    if (current?.phase === 'awaiting-confirmation' || current?.phase === 'link-issuance-review') {
      // A household status cannot settle this exact attempt or reveal whether it used a slot.
      return current;
    }
    const phase = outcome === 'pending' ? 'pending' : outcome === 'uncertain' || current?.phase === 'pending'
      ? 'unconfirmed' : current?.phase;
    if (phase && (phase !== current?.phase || current.differentBank)) publish({ phase });
    return current;
  }
  return {
    read: () => current,
    readUnavailableReview: () => availabilityCheck?.unavailable ? availabilityCheck : null,
    beginReviewAvailabilityCheck(expected: PlaidExchangeReview | null) {
      if (!expected || current !== expected || plaidExchangeReviewBusy(expected)) return;
      const hadUnavailable = availabilityCheck?.unavailable;
      const check = { review: expected, unavailable: false };
      availabilityCheck = check;
      if (hadUnavailable) notify();
      return (availability: PlaidLinkAvailability['availability'] | undefined) => {
        if (availabilityCheck !== check || current !== expected || availability !== 'unavailable' || check.unavailable) return;
        // Carry this result across screens for this review. A fresh check or
        // a review transition retires it without changing the Link pause.
        check.unavailable = true;
        revision++;
        notify();
      };
    },
    isEnrollmentPaused: () => enrollmentPaused,
    getEnrollmentPauseRevision: () => enrollmentPauseRevision,
    pauseEnrollment() {
      // A later denial retires earlier checks even if setup was already paused.
      enrollmentPauseRevision++;
      if (enrollmentPaused) {
        notify();
        return;
      }
      enrollmentPaused = true;
      // Suppress new Links. The original token can still check its receipt.
      publish(current);
    },
    clearEnrollmentPause(checkedRevision: number) {
      if (!enrollmentPaused || checkedRevision !== enrollmentPauseRevision) return;
      // Only a denial advances this revision. The successful check still applies after unpausing.
      enrollmentPaused = false;
      notify();
    },
    getRevision: () => revision,
    requireIssuanceReview(expectedRevision: number | undefined) {
      if (revision !== expectedRevision || plaidExchangeReviewBusy(current) || current?.phase === 'awaiting-confirmation') return false;
      publish({ phase: 'link-issuance-review' });
      return true;
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    observe,
    prepare(expected: PlaidExchangeReview | null, outcome: PlaidExchangeStatus | 'legacy') {
      if (current !== expected || plaidExchangeReviewBusy(current)) return null;
      if (outcome === 'legacy') return current ? null : { review: null };
      const approved = current?.differentBank;
      const reviewed = observe(expected, outcome);
      if (reviewed === undefined || (reviewed && (!approved || (outcome === 'pending' && approved !== 'pending')))) return null;
      return { review: reviewed };
    },
    begin(expected: PlaidExchangeReview | null, phase: 'exchanging' | 'recovering' = 'exchanging') {
      if (current !== expected || plaidExchangeReviewBusy(current) ||
        current?.phase === 'awaiting-confirmation' || current?.phase === 'link-issuance-review') return null;
      prior = current;
      const attempt = { phase } as const;
      publish(attempt);
      return attempt;
    },
    settle(attempt: PlaidExchangeReview, phase?: 'unconfirmed' | 'saved') {
      if (current !== attempt) return;
      const previous = prior;
      prior = null;
      publish(phase ? { phase } : previous);
    },
    defer(attempt: PlaidExchangeReview, pending: PendingConfirmation) {
      if (current !== attempt || pending.retries <= 0 || pending.expiresAt <= Date.now()) return false;
      clearConfirmation();
      confirmation = pending;
      unsubscribeAccess = pending.monitor.subscribe(() => {
        if (confirmation === pending && pending.monitor.getSnapshot().revision !== pending.revision) expireConfirmation();
      });
      expiryTimer = setTimeout(() => {
        if (confirmation === pending) expireConfirmation();
      }, pending.expiresAt - Date.now());
      publish({ phase: 'awaiting-confirmation' });
      return true;
    },
    retry(expected: PlaidExchangeReview) {
      if (current !== expected || current.phase !== 'awaiting-confirmation' || !confirmation) return null;
      if (confirmation.expiresAt <= Date.now()) {
        expireConfirmation();
        return null;
      }
      const pending = { ...confirmation, retries: confirmation.retries - 1 };
      clearConfirmation();
      const attempt = { phase: 'exchanging' } as const;
      publish(attempt);
      return { pending, attempt };
    },
    acknowledge(review: PlaidExchangeReview, outcome: PlaidExchangeStatus) {
      if (current !== review || plaidExchangeReviewBusy(review) || review.phase === 'awaiting-confirmation') return;
      if (review.phase === 'link-issuance-review' && outcome !== 'none') {
        publish({ phase: outcome === 'pending' ? 'pending' : 'unconfirmed', differentBank: outcome });
        return;
      }
      publish(outcome === 'none' ? null : { phase: review.phase, differentBank: outcome });
    },
  };
}

// Route changes can unmount a Link control. Keep review and its one-use
// permission in memory, scoped to this login, reader and household.
const exchangeReviews = new WeakMap<object, Map<string, ReturnType<typeof createExchangeReview>>>();
const emptyReview = () => null;
const enrollmentOpen = () => false;
const noSubscription = () => () => {};
export type PlaidExchangeStore = ReturnType<typeof createExchangeReview>;

function useExchangeReview(sessionScope?: object, userId?: string, householdId?: string) {
  let store;
  if (sessionScope && userId && householdId) {
    let households = exchangeReviews.get(sessionScope);
    if (!households) exchangeReviews.set(sessionScope, households = new Map());
    const key = JSON.stringify([userId, householdId]);
    store = households.get(key);
    if (!store) households.set(key, store = createExchangeReview());
  }
  const review = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.read ?? emptyReview, emptyReview);
  const enrollmentPaused = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.isEnrollmentPaused ?? enrollmentOpen, enrollmentOpen);
  const unavailableReview = useSyncExternalStore(store?.subscribe ?? noSubscription, store?.readUnavailableReview ?? emptyReview, emptyReview);
  return { review, enrollmentPaused, unavailableReview, store };
}

export function usePlaidExchangeReview() {
  const scope = usePlaidScope();
  const { client, sessionScope, userId, householdId } = scope;
  const readActiveToken = useActivePlaidToken(scope);
  const checkStatus = useCallback(() => withRequestDeadline(async (signal) => {
    const accessToken = await readActiveToken(true, undefined, signal);
    const outcome = await fetchPlaidExchangeStatus(client, accessToken, signal);
    await readActiveToken(true, undefined, signal);
    return outcome;
  }, checkConnectionCopy), [client, readActiveToken]);
  const checkAvailability = useCallback(() => withRequestDeadline(async (signal) => {
    const sessionId = scope.loginId;
    if (!sessionId || !userId || !householdId) throw new Error('Could not verify this bank login.');
    const login = { userId, householdId, sessionId };
    const token = await readActiveToken(true, login, signal);
    const availability = await fetchPlaidLinkAvailability(client, token, signal);
    await readActiveToken(true, login, signal);
    return availability;
  }, 'Could not check bank availability.'), [client, householdId, readActiveToken, scope.loginId, userId]);
  return { ...useExchangeReview(sessionScope, userId, householdId), checkStatus, checkAvailability, isCurrentSession: scope.isCurrentSession };
}

/** Recovery requires the same verified login. The selector stays in the review UI. */
export function useSavedPlaidAuthorization(access: ReturnType<typeof useAccountAccess>) {
  const scope = usePlaidScope();
  const { client, userId, householdId, loginId, sessionScope, isCurrentSession, mfaStatus } = scope;
  const readActiveToken = useActivePlaidToken(scope);
  const monitor = access?.monitor;
  const revision = access?.revision;
  const login = userId && householdId && loginId ? { userId, householdId, sessionId: loginId } : null;
  const canReview = !!login && mfaStatus === 'ready' && access?.status === 'ready';
  const isCurrent = () => {
    const current = monitor?.getSnapshot();
    return canReview && isCurrentSession() && current?.status === 'ready' && current.revision === revision;
  };
  async function run<T>(request: (token: string) => Promise<T>, valid: () => boolean, signal: AbortSignal, maySend = valid) {
    const requireCurrent = () => {
      if (!login || signal.aborted || !isCurrent() || !valid()) throw new Error('This saved authorization review ended.');
      return login;
    };
    const token = await readActiveToken(true, requireCurrent(), signal);
    requireCurrent();
    if (!maySend()) throw new Error('This saved authorization review ended.');
    const result = await request(token);
    await readActiveToken(true, requireCurrent(), signal);
    requireCurrent();
    return result;
  }
  return {
    canReview, isCurrent, sessionScope, userId, householdId, loginId, monitor, revision,
    review: (valid: () => boolean, signal: AbortSignal) =>
      run((token) => reviewSavedPlaidAuthorization(client, token, signal), valid, signal),
    finish: (selector: string, valid: () => boolean, signal: AbortSignal, maySend: () => boolean) =>
      run((token) => finishSavedPlaidAuthorization(client, selector, token, signal), valid, signal, maySend),
  };
}

const feedbackKey = (userId?: string, householdId?: string) =>
  ['plaid-connection-feedback', userId, householdId] as const;

const initialImports = new WeakMap<object, { itemId: string; stop: () => void }>();
const initialImportPending: PlaidSyncNotice = {
  kind: 'setup', severity: 'info', action: 'connections',
  message: 'Accounts and activity are still importing. They’ll appear here as they’re ready.',
};
const initialImportRefresh: PlaidSyncNotice = {
  kind: 'setup', severity: 'warning', action: 'refresh',
  message: 'The import may still be finishing. If your accounts or activity are missing, try syncing again.',
};

async function invalidateBankData(queryClient: QueryClient) {
  // A newly discovered account can also affect planning, saved reports,
  // alerts and recurring estimates. Include derived and viewer-scoped keys.
  await withRequestDeadline(() => queryClient.invalidateQueries({
    predicate: (query) => query.queryKey[0] !== 'plaid-connection-feedback',
  }), 'Bank data is still refreshing.').catch(() => {});
}

function observeInitialImport({
  client, itemId, initialSync, login, sessionScope, isCurrentSession, monitor, queryClient,
}: {
  client: ReturnType<typeof useAuth>['client'];
  itemId: string;
  initialSync: NonNullable<ExchangeResponse['initialSync']>;
  login: PlaidLoginScope;
  sessionScope: object;
  isCurrentSession: () => boolean;
  monitor: AccountAccess['monitor'] | undefined;
  queryClient: QueryClient;
}) {
  initialImports.get(sessionScope)?.stop();
  const controller = new AbortController();
  const observation = { itemId, stop: () => {
    if (initialImports.get(sessionScope) === observation) initialImports.delete(sessionScope);
    controller.abort();
  } };
  initialImports.set(sessionScope, observation);
  const { userId, householdId, sessionId } = login;
  const key = feedbackKey(userId, householdId);
  let cache = monitor?.getSnapshot().cache ?? queryClient;
  const pending = initialSync === 'scheduled';
  const feedback = { sessionScope, itemId, linked: true, initialImport: true, balancesUnresolved: false,
    notice: pending ? initialImportPending : initialImportRefresh };
  let published = cache.setQueryData<ConnectionFeedback | null>(key, feedback);
  const sameScope = () => isCurrentSession() && (!monitor || monitor.lastVerifiedHousehold() === householdId);
  const unsubscribe = monitor?.subscribe(() => {
    if (!sameScope()) observation.stop();
    else if (monitor.getSnapshot().status === 'ready' && published) publish(published.notice);
  });
  const { data: { subscription } } = client.auth.onAuthStateChange((event, session) => {
    if (event === 'SIGNED_OUT' || event === 'PASSWORD_RECOVERY' || session?.user.id !== userId ||
        localSessionId(session) !== sessionId) observation.stop();
  });

  function publish(notice: PlaidSyncNotice | null) {
    if (!sameScope()) return;
    const latest = monitor?.getSnapshot().cache ?? queryClient;
    // A verified account addition can replace the cache while Link is closed.
    // Preserve other feedback if a later connection or manual retry already wrote it.
    const existing = latest.getQueryData<ConnectionFeedback | null>(key);
    if (latest === cache ? existing !== published : existing != null) return;
    if (latest === cache && notice === published?.notice) return;
    cache = latest;
    published = cache.setQueryData<ConnectionFeedback | null>(key, notice ? { ...feedback, notice } : null);
  }

  let timer: ReturnType<typeof setTimeout> | undefined;
  let foundConnection = false;
  let foundAccounts = false;
  const observe = async (signal: AbortSignal) => {
    // Delays give the worker time to save accounts and transactions, with a
    // bounded fallback to the same explicit Refresh used for other connections.
    for (const delay of pending ? [1_000, 2_000, 4_000, 8_000, 12_000, 15_000] : [0]) {
      await new Promise<void>((resolve) => {
        const finish = () => {
          clearTimeout(timer);
          signal.removeEventListener('abort', finish);
          resolve();
        };
        signal.addEventListener('abort', finish, { once: true });
        timer = setTimeout(finish, delay);
      });
      if (signal.aborted || !sameScope()) return;
      if (monitor && monitor.getSnapshot().status !== 'ready') continue;
      try {
        const items = await fetchPlaidItems(client, signal, { includeInitialHistory: true });
        if (signal.aborted || !sameScope()) return;
        const item = items.find((row) => row.id === itemId && row.owner_user_id === userId && row.household_id === householdId);
        if (!item) {
          if (!foundConnection) continue;
          publish(null);
          void (monitor?.getSnapshot().cache ?? queryClient).invalidateQueries({ queryKey: queryKeys.plaidItems }).catch(() => {});
          return;
        }
        if (!foundConnection) {
          // The connection row is visible even before any account rows are saved.
          foundConnection = true;
          void (monitor?.getSnapshot().cache ?? queryClient).invalidateQueries({ queryKey: queryKeys.plaidItems }).catch(() => {});
        }
        let hasAccounts = false;
        if (!isPlaidSetupPending(item)) {
          const { data, error } = await client.from('accounts').select('id')
            .eq('plaid_item_id', itemId).eq('owner_user_id', userId).eq('household_id', householdId)
            .is('deleted_at', null).limit(1).abortSignal(signal);
          hasAccounts = !error && Boolean(data?.length);
        }
        if (signal.aborted || !sameScope()) return;
        const finished = hasAccounts && item.initial_history_complete === true;
        if (hasAccounts && (!foundAccounts || finished)) {
          await monitor?.verify();
          if (signal.aborted || !sameScope()) return;
          if (monitor && monitor.getSnapshot().status !== 'ready') continue;
          foundAccounts = true;
          publish(finished ? null : feedback.notice);
          void invalidateBankData(monitor?.getSnapshot().cache ?? queryClient);
        }
        if (finished) return;
      } catch {
        // A failed saved-data read can recover on the next check.
      }
    }
    if (!signal.aborted) publish(initialImportRefresh);
  };

  void withRequestDeadline(observe, 'Bank import is still pending.', 60_000, controller)
    .catch(() => {
      // Only a still-current observer owns the fallback notice on timeout.
      if (initialImports.get(sessionScope) === observation) publish(initialImportRefresh);
    }).finally(() => {
      subscription.unsubscribe();
      unsubscribe?.();
      if (initialImports.get(sessionScope) === observation) initialImports.delete(sessionScope);
    });
}

function stopInitialImport(feedback: ConnectionFeedback | null) {
  if (!feedback?.initialImport) return;
  const observation = initialImports.get(feedback.sessionScope);
  if (observation?.itemId !== feedback.itemId) return;
  observation.stop();
}

async function refreshConnection(
  client: ReturnType<typeof useAuth>['client'],
  itemId: string,
  previous?: PlaidBalanceRefreshState,
  transactionsOnly = false,
  afterReconnect = false,
  accessToken?: string,
) {
  try {
    const result = await withRequestDeadline((signal) => syncPlaidItem(client, itemId,
      { transactionsOnly, ...(afterReconnect ? { afterReconnect } : {}) }, accessToken, signal),
    'Could not confirm the bank sync.', PLAID_COMPLETION_REQUEST_MS);
    return plaidConnectionRefreshFeedback(result, { previous, afterReconnect });
  } catch {
    return {
      afterReconnect,
      balancesUnresolved: previous?.balancesUnresolved ?? false,
      unsupportedBalancesUnresolved: previous?.unsupportedBalancesUnresolved,
      balanceIssues: previous?.balanceIssues,
      connectionsAttempted: previous?.connectionsAttempted,
      notice: {
        kind: 'transactions', severity: 'warning', action: 'refresh',
        message: 'Transaction history could not refresh. Try again without reopening Plaid Link.',
      } satisfies PlaidSyncNotice,
    };
  }
}

/** Feedback survives navigation in the same login and household after Link. */
export function usePlaidConnectionFeedback() {
  const { client, userId, householdId, scopeReady, sessionScope, isCurrentSession } = usePlaidScope();
  const queryClient = useQueryClient();
  const queryKey = feedbackKey(userId, householdId);
  const mutationKey = ['retry-plaid-connection', userId, householdId];
  const feedback = useQuery({
    queryKey,
    queryFn: () => Promise.resolve<ConnectionFeedback | null>(null),
    initialData: null,
    enabled: false,
    structuralSharing: false, // Feedback compares the login scope by identity.
  });
  const retry = useMutation({
    mutationKey,
    mutationFn: async (current: ConnectionFeedback) => ({
      current,
      ...await refreshConnection(client, current.itemId, current, false, current.afterReconnect),
    }),
    onSuccess: async ({ current, notice, ...result }) => {
      if (!isCurrentSession()) return;
      queryClient.setQueryData<ConnectionFeedback | null>(queryKey, (existing) =>
        existing === current ? (notice ? { ...current, ...result, notice } : null) : existing,
      );
      await invalidateBankData(queryClient);
    },
  });
  const isPending = useIsMutating({ mutationKey }) > 0;
  const current = scopeReady && feedback.data?.sessionScope === sessionScope ? feedback.data : null;
  return {
    feedback: current,
    isPending,
    dismiss: () => {
      stopInitialImport(current);
      queryClient.setQueryData<ConnectionFeedback | null>(queryKey, (existing) => existing === current ? null : existing);
    },
    retry: () => {
      if (current && isCurrentSession() && !queryClient.isMutating({ mutationKey })) {
        stopInitialImport(current);
        retry.mutate(current);
      }
    },
  };
}

function useActivePlaidToken({ client, userId, householdId, loginId, isCurrentSession, mfaStatus }: ReturnType<typeof usePlaidScope>) {
  return useCallback(async (checkHousehold: boolean, expected?: PlaidLoginScope, signal?: AbortSignal) => {
    const changed = () => new Error('Your sign-in changed. Start a new bank connection.');
    if (signal?.aborted || !userId || !householdId || !isCurrentSession() ||
        (expected && (mfaStatus !== 'ready' || expected.userId !== userId || expected.householdId !== householdId))) throw changed();
    const { data, error: sessionError } = await client.auth.getSession();
    const session = data.session;
    if (signal?.aborted || !isCurrentSession() || sessionError || !session || session.user.id !== userId ||
        ((expected || loginId) && localSessionId(session) !== (expected?.sessionId ?? loginId))) throw changed();
    const accessToken = session.access_token;
    if (checkHousehold || expected) {
      const query = client.from('profiles').select('household_id').eq('id', userId).setHeader('Authorization', `Bearer ${accessToken}`);
      const { data: profile, error: profileError } = await (signal ? query.abortSignal(signal) : query).single();
      if (signal?.aborted || !isCurrentSession()) throw changed();
      if (profileError || profile?.household_id !== householdId) {
        throw new Error('Could not verify your household. Start a new bank connection.');
      }
    }
    return accessToken;
  }, [client, householdId, isCurrentSession, loginId, mfaStatus, userId]);
}

/**
 * Obtain a Link token, connect or re-authenticate the bank, and import what is
 * available. A failed first import leaves a successfully connected Item intact.
 */
export function usePlaidConnect(access?: AccountAccess | null) {
  const scope = usePlaidScope();
  const { client, sessionScope, userId, householdId, loginId, isCurrentSession, mfaStatus, scopeReady, loadingHousehold } = scope;
  const { review, enrollmentPaused, unavailableReview, store: exchange } = useExchangeReview(sessionScope, userId, householdId);
  const setupPaused = enrollmentPaused || Boolean(unavailableReview);
  const queryClient = useQueryClient();
  const setupRevision = useRef(0);
  const setupReview = useRef<PlaidExchangeReview | null>(null);
  const setupConfirmation = useRef<LinkConfirmation | null>(null);
  const [status, setStatus] = useState<ConnectStatus>('idle');
  const [failure, setFailure] = useState<{ message: string; statementRecovery?: PlaidStatementRecovery } | null>(null);
  const [notice, setNotice] = useState<PlaidSyncNotice | null>(null);
  const readActiveToken = useActivePlaidToken(scope);
  const monitor = access?.monitor;
  const accessRevision = access?.revision;
  const confirmationLoginMatches = useCallback((context: ConfirmationScope) =>
    isCurrentSession() && mfaStatus === 'ready' && context.login.userId === userId &&
      context.login.householdId === householdId && context.login.sessionId === loginId &&
      context.monitor === monitor, [householdId, isCurrentSession, loginId, mfaStatus, monitor, userId]);
  const confirmationMatches = useCallback((context: ConfirmationScope) =>
    confirmationLoginMatches(context) && context.monitor.getSnapshot().revision === context.revision &&
      context.expiresAt > Date.now(), [confirmationLoginMatches]);
  const confirmationIsCurrent = useCallback((context: ConfirmationScope) =>
    confirmationMatches(context) && context.monitor.getSnapshot().status === 'ready', [confirmationMatches]);

  const reset = useCallback(() => {
    setupRevision.current++;
    setupReview.current = null;
    setupConfirmation.current = null;
    setStatus('idle');
    setFailure(null);
    setNotice(null);
  }, []);

  const failToOpen = useCallback((message = openConnectionCopy, statementRecovery?: PlaidStatementRecovery) => {
    setupRevision.current++;
    setupReview.current = null;
    setupConfirmation.current = null;
    setStatus('error');
    setFailure({ message, statementRecovery });
  }, []);

  const begin = useCallback(async (options: BeginOptions = {}, authorize?: Authorize) => {
    const pending = exchange?.read() ?? null;
    if (!options.itemId && (exchange?.isEnrollmentPaused() || exchange?.readUnavailableReview() || (pending && !pending.differentBank))) return null;
    let reviewRevision = exchange?.getRevision();
    const revision = ++setupRevision.current;
    setupReview.current = null;
    setupConfirmation.current = null;
    setFailure(null);
    setNotice(null);
    if (!scopeReady) {
      setStatus('error');
      setFailure({ message: 'Your household could not load. Try again in a moment.' });
      return null;
    }

    setStatus('creating-token');
    const { itemId, phoneNumber, redirectUri, onPrepared } = options;
    const redirectRequested = redirectUri !== undefined || onPrepared !== undefined;
    const webRedirectMode = LINK_PLATFORM === 'web' ? (redirectRequested ? 'sandbox-resume' : 'in-page') : undefined;
    const isCurrent = () => revision === setupRevision.current && isCurrentSession() &&
      (!redirectRequested || mfaStatus === 'ready') &&
      (Boolean(itemId) || reviewRevision === exchange?.getRevision());
    const requireCurrent = () => {
      if (!isCurrent()) throw new Error('This Plaid Link setup is no longer current.');
    };
    const authorizeRequest = authorize ?? ((signal?: AbortSignal) => readActiveToken(true, undefined, signal));
    try {
      requireCurrent();
      if (redirectRequested &&
          (LINK_PLATFORM !== 'web' || !redirectUri || !onPrepared || phoneNumber !== undefined)) {
        throw new Error('This Plaid Link setup cannot use a web redirect.');
      }
      const iosRedirectUri = LINK_PLATFORM === 'ios' ? builtInIosRedirectUri() : undefined;
      const accessToken = authorize || redirectRequested || !itemId
        ? await withRequestDeadline(authorizeRequest, verifyConnectionCopy) : undefined;
      requireCurrent();
      if (!itemId && accessToken) {
        let prepared;
        try {
          const outcome = await withRequestDeadline(async (signal) => {
            const result = await fetchPlaidExchangeStatus(client, accessToken, signal);
            await authorizeRequest(signal);
            return result;
          }, checkConnectionCopy);
          requireCurrent();
          prepared = exchange?.prepare(pending, outcome);
          if (outcome === 'legacy' && !prepared) {
            failToOpen(checkConnectionCopy);
            return null;
          }
        } catch {
          if (revision === setupRevision.current) failToOpen(checkConnectionCopy);
          return null;
        }
        if (!prepared) {
          setStatus('error');
          return null;
        }
        setupReview.current = prepared.review;
        // Preparing may consume permission to connect a different bank.
        // Later transitions invalidate this preparation even if review settles back.
        reviewRevision = exchange?.getRevision();
      }
      let link;
      try {
        link = await withRequestDeadline((signal) => createLinkToken(client, {
          ...(itemId !== undefined ? { itemId } : {}),
          ...(phoneNumber !== undefined ? { phoneNumber } : {}),
          ...(redirectUri !== undefined ? { redirectUri } : {}),
          platform: LINK_PLATFORM,
          ...(iosRedirectUri !== undefined ? { iosRedirectUri } : {}),
          ...(webRedirectMode ? { webRedirectMode } : {}),
        }, accessToken, signal), openConnectionCopy);
      } catch (error) {
        // Only failures from the issuance call can hide a committed reservation.
        // The explicit web redirect is Sandbox-only. Ordinary Link may be live.
        const sameReader = () => {
          const access = monitor?.getSnapshot();
          return isCurrentSession() && mfaStatus === 'ready' &&
            (!access || (access.status === 'ready' && access.revision === accessRevision)) &&
            reviewRevision === exchange?.getRevision();
        };
        if (!itemId && !redirectRequested && accessToken && householdId && exchange && isReplyUnconfirmed(error) && sameReader()) {
          // Check the reader's household only on this error path. During an
          // outage leave the environment uncertain and protect the possible slot.
          const environment = await withRequestDeadline(async (signal) => {
            const { data, error } = await client.from('households').select('plaid_environment').eq('id', householdId)
              .setHeader('Authorization', `Bearer ${accessToken}`).abortSignal(signal).maybeSingle()
              .overrideTypes<{ plaid_environment: string }, { merge: false }>();
            return error ? null : data?.plaid_environment;
          }, checkConnectionCopy, 2_000).catch(() => null);
          if (environment !== 'sandbox' && sameReader() && exchange.requireIssuanceReview(reviewRevision)) {
            if (revision === setupRevision.current) failToOpen(linkIssuanceReviewCopy);
            return null;
          }
        }
        throw error;
      }
      requireCurrent();
      if (iosRedirectUri !== undefined && (
        !Object.hasOwn(link, 'iosRedirectUri') || link.iosRedirectUri !== iosRedirectUri ||
        Object.hasOwn(link, 'redirectUri') || Object.hasOwn(link, 'webRedirectMode')
      )) {
        throw new Error('Could not verify how Plaid will return to this iOS build.');
      }
      // A worker deployed before this mode may omit the echo. The existing
      // Sandbox redirect proof below still applies, and an unsolicited callback
      // must never be handed to ordinary Link when the worker reports one.
      if (webRedirectMode && ((link.webRedirectMode !== undefined && link.webRedirectMode !== webRedirectMode) ||
          (webRedirectMode === 'in-page' && link.redirectUri !== undefined))) {
        throw new Error('Could not verify how Plaid will return to Mintea.');
      }
      if (accessToken) {
        await withRequestDeadline(authorizeRequest, verifyConnectionCopy);
        requireCurrent();
      }
      if (redirectUri && onPrepared) {
        if (link.redirectUri !== redirectUri || typeof link.linkToken !== 'string' ||
            !/^link-sandbox-[a-zA-Z0-9_-]{1,256}$/.test(link.linkToken) ||
            typeof link.expiration !== 'string' || !(Date.parse(link.expiration) > Date.now())) {
          throw new Error('Could not verify the sandbox Link response.');
        }
        await onPrepared({ linkToken: link.linkToken, expiration: link.expiration, redirectUri }, isCurrent);
        requireCurrent();
      }
      if (!itemId && !redirectRequested && userId && householdId && loginId && monitor &&
          accessRevision !== undefined && reviewRevision !== undefined &&
          typeof link.linkToken === 'string' && link.linkToken.startsWith('link-production-') &&
          typeof link.expiration === 'string') {
        const context = { login: { userId, householdId, sessionId: loginId }, monitor, revision: accessRevision,
          expiresAt: Date.parse(link.expiration), reviewRevision };
        if (LINK_PLATFORM === 'web' ? confirmationIsCurrent(context) : confirmationMatches(context)) {
          setupConfirmation.current = context;
        }
      }
      setStatus('awaiting-user');
      return link.linkToken;
    } catch (error) {
      if (!itemId && isEnrollmentPause(error)) {
        if (isCurrent()) {
          try {
            await withRequestDeadline(authorizeRequest, verifyConnectionCopy);
            if (isCurrent()) {
              exchange?.pauseEnrollment();
              setStatus('error');
              return null;
            }
          } catch { /* The access check can retire an earlier household's response. */ }
        }
        if (revision === setupRevision.current) reset();
      } else if (itemId && error instanceof EdgeFunctionResponseError &&
          error.status === 503 && error.code === 'PLAID_PRODUCTION_REPAIR_PAUSED') {
        // A saved connection can still be on screen when a rollout pauses repair.
        // Keep this local to the attempted repair, separate from new enrollment.
        if (isCurrent()) failToOpen('Reconnecting live banks is paused. You can review or disconnect your bank, or import a statement.', 'import-first');
      } else if (revision === setupRevision.current) failToOpen();
      return null;
    }
  }, [accessRevision, client, confirmationIsCurrent, confirmationMatches, exchange, failToOpen, householdId, isCurrentSession, loginId,
    mfaStatus, monitor, readActiveToken, reset, scopeReady, userId]);

  const complete = useCallback(async (
    publicToken: string | null,
    options: { itemId?: string; phoneNumber?: string } = {},
    authorize?: Authorize,
    retry?: { expected: PlaidExchangeReview; maySend: () => boolean },
  ) => {
    const resumed = retry?.maySend() ? exchange?.retry(retry.expected) : null;
    if (retry && !resumed) return null;
    // Native OAuth can return while the original access scope is still
    // checking. Keep the candidate in memory while it is verified. Its
    // deadline starts at SDK success and includes verification and exchange.
    const started = setupConfirmation.current;
    const verifyNativeAccess = !resumed && LINK_PLATFORM !== 'web' && started !== null;
    const prepared = resumed?.pending ?? (started && (verifyNativeAccess ? confirmationMatches(started) : confirmationIsCurrent(started))
      ? { ...started, expiresAt: Date.now() + confirmationRetryWindowMs }
      : null);
    setupConfirmation.current = null;
    const revision = setupRevision.current;
    const nativeScopeMatches = () => Boolean(prepared && setupRevision.current === revision && confirmationMatches(prepared));
    const nativeScopeReady = () => nativeScopeMatches() && prepared?.monitor.getSnapshot().status === 'ready';
    const retryReady = () => Boolean(resumed && retry?.maySend() && confirmationIsCurrent(resumed.pending));
    let attempt: PlaidExchangeReview | null = resumed?.attempt ?? null;
    if (resumed) {
      publicToken = resumed.pending.publicToken;
      options = { phoneNumber: resumed.pending.phoneNumber };
      authorize = async (signal) => {
        if (!retryReady()) throw new Error('This bank connection review ended. Check Bank connections.');
        const token = await readActiveToken(true, resumed.pending.login, signal);
        if (!retryReady()) throw new Error('This bank connection review ended. Check Bank connections.');
        return token;
      };
    }
    let accessToken: string | undefined;
    try {
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Start a new bank connection.');
      accessToken = authorize ? await withRequestDeadline(authorize, verifyConnectionCopy) : undefined;
      if (!isCurrentSession()) throw new Error('Your sign-in changed. Start a new bank connection.');
      if (verifyNativeAccess && (!prepared || !await waitForConfirmationAccess(prepared, nativeScopeMatches, client))) {
        throw new Error(verifyConnectionCopy);
      }
    } catch (caught) {
      if (attempt) exchange?.settle(attempt, 'unconfirmed');
      else if (verifyNativeAccess && started && setupRevision.current === revision && confirmationLoginMatches(started) &&
          started.monitor.lastVerifiedHousehold() === started.login.householdId) {
        // Link already used a reservation. Reviewing the original household's
        // connections requires no public token and survives an expired retry.
        exchange?.requireIssuanceReview(started.reviewRevision);
      }
      setStatus('error');
      setFailure({ message: caught instanceof Error ? caught.message : 'Could not verify this bank connection.' });
      return null;
    }
    let result: ExchangeResponse;
    if (options.itemId) {
      // Plaid update mode uses the existing access token. It can return null
      // instead of a public token, and no second exchange is needed.
      result = { itemId: options.itemId, institutionName: null, accountsLinked: 0 };
    } else {
      if (!resumed && !prepared && exchange?.isEnrollmentPaused()) {
        if (attempt) exchange.settle(attempt, 'unconfirmed');
        setStatus('idle');
        return null;
      }
      if (!publicToken) {
        setStatus('error');
        setFailure({ message: 'Plaid did not finish connecting this bank. Try again.' });
        return null;
      }
      attempt = attempt ?? exchange?.begin(setupReview.current) ?? null;
      setupReview.current = null;
      if (!attempt) {
        setStatus('idle');
        return null;
      }
      const token = publicToken;
      const activeAttempt = attempt;
      const deferRetry = () => {
        if (!prepared || !confirmationIsCurrent(prepared) || !exchange?.defer(activeAttempt, {
          ...prepared, publicToken: token, phoneNumber: options.phoneNumber,
          retries: resumed?.pending.retries ?? confirmationRetryLimit,
        })) return false;
        setStatus('awaiting-confirmation');
        return true;
      };
      if (!resumed && exchange?.isEnrollmentPaused()) {
        if (!deferRetry()) exchange.settle(activeAttempt, 'unconfirmed');
        return null;
      }
      setStatus('exchanging');
      try {
        result = await withRequestDeadline((signal) => {
          if (resumed && !retryReady()) throw new Error('This bank connection review ended. Check Bank connections.');
          if (verifyNativeAccess && !nativeScopeReady()) throw new Error(verifyConnectionCopy);
          return exchangePublicToken(client, {
            ...(resumed ? { action: 'continue-link' } : { initialSync: 'background' }),
            publicToken: token,
            ...(options.phoneNumber ? { phoneNumber: options.phoneNumber } : {}),
          }, accessToken, signal);
        }, 'Could not confirm the Plaid exchange.', prepared && (resumed || verifyNativeAccess)
          ? Math.min(PLAID_COMPLETION_REQUEST_MS, Math.max(0, prepared.expiresAt - Date.now()))
          : PLAID_COMPLETION_REQUEST_MS);
        if (typeof result?.itemId !== 'string' || !result.itemId) throw new Error('Plaid exchange returned no connection.');
      } catch (error) {
        if (permitsExactLinkRetry(error) && prepared && (verifyNativeAccess
          ? await waitForConfirmationAccess(prepared, nativeScopeMatches, client) && nativeScopeReady()
          : confirmationIsCurrent(prepared))) {
          if (isEnrollmentPause(error) && exchange?.read() === attempt) exchange.pauseEnrollment();
          if (deferRetry()) return null;
        }
        if (isEnrollmentPause(error) && isCurrentSession()) {
          try {
            await withRequestDeadline(authorize ?? ((signal) => readActiveToken(true, undefined, signal)), verifyConnectionCopy);
            if (isCurrentSession() && exchange?.read() === attempt) exchange.pauseEnrollment();
          } catch { /* Keep the old attempt reviewable without publishing a pause for stale access. */ }
        }
        exchange?.settle(attempt, 'unconfirmed');
        setStatus('error');
        return null;
      }
    }

    const initialSync = !resumed && !options.itemId &&
      (result.initialSync === 'scheduled' || result.initialSync === 'needs-refresh') ? result.initialSync : undefined;
    if (!resumed && !initialSync) setStatus('syncing');
    if ((authorize || initialSync) && !options.itemId) {
      try {
        accessToken = await withRequestDeadline(authorize ?? ((signal) => readActiveToken(true, undefined, signal)), verifyConnectionCopy);
        if (!isCurrentSession()) throw new Error('Your sign-in changed. Review Bank connections.');
      } catch {
        if (attempt) exchange?.settle(attempt, 'saved');
        setStatus('error');
        return null;
      }
    }
    if (resumed) {
      // Explicit recovery only finishes the local attachment. Loading bank
      // data from Plaid remains a separate Refresh action in Connections.
      await withRequestDeadline(() => queryClient.invalidateQueries({ queryKey: queryKeys.plaidItems }),
        'Bank connections are still refreshing.').catch(() => {});
      if (!retryReady()) {
        if (attempt) exchange?.settle(attempt, 'saved');
        setStatus('idle');
        return null;
      }
      if (attempt) exchange?.settle(attempt);
      setStatus('done');
      return result;
    }
    if (initialSync) {
      if (setupRevision.current !== revision || !userId || !householdId || !loginId ||
          !isCurrentSession() || (monitor && monitor.lastVerifiedHousehold() !== householdId)) {
        if (attempt) exchange?.settle(attempt, 'saved');
        setStatus('idle');
        return null;
      }
      observeInitialImport({
        client, itemId: result.itemId, initialSync, login: { userId, householdId, sessionId: loginId },
        sessionScope, isCurrentSession, monitor, queryClient,
      });
      if (attempt) exchange?.settle(attempt);
      setStatus('done');
      return result;
    }
    // Link setup already obtained cached amounts. This sync finishes bringing
    // in transactions; reconnects also verify renewed consent.
    const queryKey = feedbackKey(userId, householdId);
    const prior = options.itemId ? queryClient.getQueryData<ConnectionFeedback | null>(queryKey) : null;
    const previous = prior?.sessionScope === sessionScope && prior.itemId === result.itemId ? prior : undefined;
    const { notice: progress, ...balanceState } = await refreshConnection(client, result.itemId, previous, true, Boolean(options.itemId), accessToken);
    if (!isCurrentSession()) {
      if (attempt) exchange?.settle(attempt, 'saved');
      setStatus('idle');
      return null;
    }
    const issue = result.setupPending && progress?.kind === 'history'
      ? { ...progress, message: 'Some accounts or activity are still being prepared. Refresh to finish importing this bank.' }
      : progress;
    setNotice(issue);
    queryClient.setQueryData<ConnectionFeedback | null>(
      queryKey,
      (current) => issue
        ? { ...balanceState, sessionScope, itemId: result.itemId, notice: issue, linked: !options.itemId }
        : current?.sessionScope === sessionScope && current.itemId === result.itemId ? null : current,
    );
    await invalidateBankData(queryClient);
    if (!isCurrentSession()) {
      if (attempt) exchange?.settle(attempt, 'saved');
      setStatus('idle');
      return null;
    }
    if (attempt) exchange?.settle(attempt);
    setStatus('done');
    return result;
  }, [client, confirmationIsCurrent, confirmationLoginMatches, confirmationMatches, exchange, householdId, isCurrentSession,
    loginId, monitor, queryClient, readActiveToken, sessionScope, userId]);

  const isBusy = status === 'creating-token' || status === 'awaiting-user' ||
    status === 'exchanging' || status === 'syncing';

  const reviewConnections = Boolean(review && !plaidExchangeReviewBusy(review));
  const error = review?.phase === 'link-issuance-review' ? linkIssuanceReviewCopy
    : review?.phase === 'awaiting-confirmation'
    ? setupPaused ? `${enrollmentPausedCopy} This connection is unconfirmed. Check your saved connections.`
      : 'This bank connection is unconfirmed. You can retry the same connection from Bank connections.'
    : review?.phase === 'pending' ? 'A bank connection may still be finishing. Check Bank connections before trying again.'
    : review?.phase === 'saved' ? 'The bank connection was saved. Review Bank connections and retry sync there.'
      : setupPaused ? enrollmentPausedCopy
        : review?.phase === 'unconfirmed' ? 'Could not confirm whether this bank connection was saved.'
          : failure?.message ?? null;
  const statementRecovery = review ? undefined : failure?.statementRecovery;
  return { error, localError: failure?.message ?? null, reviewConnections, exchangePending: plaidExchangeReviewBusy(review),
    statementRecovery, recommendStatementImport: statementRecovery === 'import-first',
    enrollmentPaused: setupPaused, differentBank: !setupPaused && Boolean(review?.differentBank), canLinkNewBank: () => {
      const pending = exchange?.read();
      return !exchange?.isEnrollmentPaused() && !exchange?.readUnavailableReview() && (!pending || Boolean(pending.differentBank));
    }, connectionSaved: status === 'done', notice, isBusy,
    begin, complete, retryConfirmation: (expected: PlaidExchangeReview, maySend: () => boolean) =>
      complete(null, {}, undefined, { expected, maySend }),
    reset, failToOpen, readActiveToken, householdId, loadingHousehold };
}
