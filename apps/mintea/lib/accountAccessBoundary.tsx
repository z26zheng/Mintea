import { Activity, createContext, useCallback, useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, AppState, BackHandler, Platform, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';

import { Button, ErrorNotice, Loading } from '../components/ui';
import { PublicResourceLink } from '../components/PublicResources';
import { useAuth } from './auth';
import { sessionExitCopy, type SignInStatus } from './authFlow';
import { linkTabRefresh } from './tabRefresh';
import {
  createAccountAccessMonitor, createAccountFormReceipt, createStatementDestinationSetup, createTransactionMoveRecovery, createTransferAccountSetup,
  isAccessRecovery, keepPersonalPlans, readAccountAccess, verifiedTransactionMoveRecovery,
  type AccountRecordingReceipt, type AccountRecoveryExit,
} from './accountAccess';
import { RouteFocusProvider } from './routeModal';
import { inlineEscape } from './useInlineFocus';

const FOREGROUND_CHECK_MS = 60_000;
const NAVIGATION_FRESH_MS = 10_000;

type Monitor = ReturnType<typeof createAccountAccessMonitor<QueryClient>>;
type AccessContext = {
  monitor: Monitor; managed: boolean; transferSetup: ReturnType<typeof createTransferAccountSetup>;
  statementDestination: ReturnType<typeof createStatementDestinationSetup>;
  transactionMoveRecovery: ReturnType<typeof verifiedTransactionMoveRecovery>;
} & ReturnType<Monitor['getSnapshot']>;

const AccountAccessContext = createContext<AccessContext | null>(null);

export function AccountAccessQueries({ children, makeQueryClient }: {
  children: ReactNode;
  makeQueryClient: () => QueryClient;
}) {
  const { client, queryViewer, mfaStatus, sessionScope, isSigningOut, retainingSession } = useAuth();
  const managed = Boolean(queryViewer && mfaStatus === 'ready');
  const login = useMemo(() => ({ revision: 0 }), [sessionScope]);
  const monitor = useMemo(() => createAccountAccessMonitor({
    login, viewer: queryViewer,
    initialCache: makeQueryClient(),
    read: (signal, recheck) => queryViewer
      ? readAccountAccess(client, queryViewer, signal, recheck)
      : Promise.reject(new Error('No verified viewer.')),
    replaceCache: (prior) => keepPersonalPlans(prior, makeQueryClient(), queryViewer),
  }), [client, makeQueryClient, queryViewer, login]);
  useLayoutEffect(() => monitor.attachReceipts(), [monitor]);
  const state = useSyncExternalStore(monitor.subscribe, monitor.getSnapshot, monitor.getSnapshot);
  const transferSetup = useMemo(() => createTransferAccountSetup(), [state.setupScope, state.receiptScope]);
  const statementDestination = useMemo(() => createStatementDestinationSetup(), [state.setupScope, state.receiptScope]);
  const householdId = managed && !retainingSession && !isSigningOut ? monitor.lastVerifiedHousehold() : undefined;
  // Losing the verified viewer can replace the monitor while MFA checks the
  // same login. Only a new session or a confirmed household retires its moves.
  const [moveRecovery, setMoveRecovery] = useState(() => ({
    sessionScope, householdId, store: createTransactionMoveRecovery(),
  }));
  const sameMoveScope = moveRecovery.sessionScope === sessionScope &&
    (householdId === undefined || moveRecovery.householdId === householdId);
  if (!sameMoveScope) setMoveRecovery({ sessionScope, householdId, store: createTransactionMoveRecovery() });
  const committedMoveStore = useRef(moveRecovery.store);
  useLayoutEffect(() => {
    const previous = committedMoveStore.current;
    committedMoveStore.current = moveRecovery.store;
    if (previous !== moveRecovery.store) previous.retire();
  }, [moveRecovery.store]);
  const mayReadMoves = sameMoveScope && householdId !== undefined;
  const transactionMoveRecovery = useMemo(() => verifiedTransactionMoveRecovery(moveRecovery.store, () => {
    const current = monitor.getSnapshot();
    return mayReadMoves && current.status === 'ready' && monitor.lastVerifiedHousehold() === householdId &&
      current.recoveryExit?.scope !== sessionScope;
  }), [moveRecovery.store, mayReadMoves, monitor, householdId, sessionScope]);

  useEffect(() => () => state.cache.clear(), [state.cache]);

  useEffect(() => {
    if (!managed) return;
    // A failed access check hides private screens. Resume promptly when the
    // device reconnects, including when the owner hasn't changed screens.
    return onlineManager.subscribe((online) => {
      if (online) void monitor.verify({ block: monitor.getSnapshot().status === 'unavailable', blockAfterMs: NAVIGATION_FRESH_MS });
    });
  }, [managed, monitor]);

  useEffect(() => {
    if (!managed) return;
    const timer = setInterval(() => { void monitor.verify(); }, FOREGROUND_CHECK_MS);
    if (Platform.OS === 'web' && typeof document !== 'undefined') {
      const visibilityChanged = () => {
        if (document.visibilityState === 'hidden') monitor.pause();
        else void monitor.activate();
      };
      const focused = () => {
        // A click back from the address bar, a file chooser or another window
        // can focus a page that never stopped being visible. Tearing down the
        // pressed control here loses that click. Recheck the existing scope
        // like a foreground tick, blocking if a whole tick was missed.
        if (document.visibilityState === 'visible') {
          void monitor.verify({ maxAgeMs: 1_000, blockAfterMs: FOREGROUND_CHECK_MS });
        }
      };
      const hidden = () => monitor.pause();
      document.addEventListener('visibilitychange', visibilityChanged);
      window.addEventListener('pagehide', hidden);
      window.addEventListener('pageshow', visibilityChanged);
      window.addEventListener('focus', focused);
      visibilityChanged();
      return () => {
        clearInterval(timer);
        document.removeEventListener('visibilitychange', visibilityChanged);
        window.removeEventListener('pagehide', hidden);
        window.removeEventListener('pageshow', visibilityChanged);
        window.removeEventListener('focus', focused);
        monitor.pause();
      };
    }
    const update = (status: string | null) => {
      if (status === null || status === 'active') void monitor.activate();
      else monitor.pause();
    };
    const subscription = AppState.addEventListener('change', update);
    update(AppState.currentState);
    return () => {
      clearInterval(timer);
      subscription.remove();
      monitor.pause();
    };
  }, [managed, monitor]);

  useEffect(() => {
    if (retainingSession) return monitor.waitForSessionVerification();
  }, [monitor, retainingSession]);

  useEffect(() => {
    if (!managed) return;
    return state.cache.getQueryCache().subscribe((event) => {
      // Clearing the retired cache can remove its profile before React
      // detaches this subscription. Only the current cache can request a check.
      if (monitor.getSnapshot().cache !== state.cache) return;
      const resource = event.query.queryKey[0];
      // Local sharing changes already invalidate accounts. A local household
      // join clears profiles, so check immediately even during the focus grace period.
      if ((event.type === 'updated' && event.action.type === 'invalidate' && resource === 'accounts') ||
          (event.type === 'removed' && resource === 'profile')) {
        void monitor.verify();
      }
    });
  }, [managed, monitor, state.cache]);

  useEffect(() => {
    // During same-reader token refresh the monitor pauses reads, while the
    // listener can still queue hints until the new credential passes assurance.
    if (queryViewer && Platform.OS === 'web') return linkTabRefresh(monitor);
  }, [monitor, queryViewer]);

  const access = useMemo(() => ({ ...state, managed, monitor, transferSetup, statementDestination, transactionMoveRecovery }),
    [state, managed, monitor, transferSetup, statementDestination, transactionMoveRecovery]);
  return (
    <AccountAccessContext.Provider value={access}>
      <QueryClientProvider client={state.cache}>
        <RouteFocusProvider scope={monitor} sessionScope={sessionScope} revision={state.revision}
          ready={managed && !isSigningOut && state.status === 'ready' && state.recoveryExit?.scope !== sessionScope}>
          {children}
        </RouteFocusProvider>
      </QueryClientProvider>
    </AccountAccessContext.Provider>
  );
}

export function useAccountAccess() {
  return useContext(AccountAccessContext);
}

export function useAccountAccessOnFocus() {
  const access = useContext(AccountAccessContext);
  const monitor = access?.managed ? access.monitor : undefined;
  useFocusEffect(useCallback(() => {
    void monitor?.verify({ block: true, maxAgeMs: NAVIGATION_FRESH_MS });
  }, [monitor]));
}

// Hiding a web navigator with React Activity unregisters its linking effects.
// Expo then replaces a deep link with the first tab path while its actual
// selected screen survives. Gate the screen, navigation chrome and search
// separately, keeping only the routing machinery active during verification.
const TabAccess = createContext<{ blocked: boolean; revision: number } | null>(null);

export function useTabAccess() {
  return useContext(TabAccess);
}

export function TabContent({ children }: { children: ReactNode }) {
  const gate = useTabAccess();
  if (!gate) return children;
  return <Activity key={gate.revision} mode={gate.blocked ? 'hidden' : 'visible'}>{children}</Activity>;
}

const AccountFormReceipt = createContext<ReturnType<typeof createAccountFormReceipt> | null>(null);

// Keep a draft through a verified account addition. Discard it on denial,
// a change of reader or navigation away. No file is persisted here.
export function useStatementSetup() {
  const receipt = useContext(AccountFormReceipt);
  const access = useAccountAccess();
  if (!receipt || !access) throw new Error('Statement setup requires a verified account scene.');
  return { receipt, monitor: access.monitor, revision: access.revision, scope: access.monitor.verifiedScope(),
    statementDestination: access.statementDestination };
}

export function useTransferAccountSetup() {
  const scene = useContext(AccountFormReceipt);
  const access = useAccountAccess();
  if (!scene || !access) throw new Error('Transfer account setup requires a verified account scene.');
  return { scene, handoff: access.transferSetup, monitor: access.monitor, revision: access.revision };
}

export function useAccountFormReceipt(form: string) {
  const receipt = useContext(AccountFormReceipt);
  const monitor = useAccountAccess()?.monitor;
  const { queryViewer, sessionScope } = useAuth();
  if (!receipt) throw new Error('Account editors require a verified account scene.');
  const saved = useSyncExternalStore(receipt.subscribe, receipt.getSnapshot, receipt.getSnapshot);
  return {
    completed: saved === form,
    recording: saved === form ? receipt.getRecording() : null,
    beginCreation: () => monitor && queryViewer ? receipt.beginCreation(form, monitor, queryViewer, sessionScope) : undefined,
    takeCreation: useCallback(() => receipt.takeCreation(form), [receipt, form]),
    finish: (recording?: AccountRecordingReceipt) => receipt.complete(form, recording),
    take: useCallback(() => receipt.take(form), [receipt, form]),
  };
}

export function useAccountOutcome() {
  const receipt = useContext(AccountFormReceipt);
  const revision = useAccountAccess()?.revision ?? 0;
  if (!receipt) throw new Error('Account feedback requires a verified account scene.');
  const outcome = useSyncExternalStore(receipt.subscribe, receipt.getOutcome, receipt.getOutcome);
  return { outcome, revision, report: receipt.report };
}

// Recovery must remain reachable even when a revoked session can no longer
// read household membership. Keep private data out of this fallback.
type RecoveryScope = { monitor: Monitor; scope: object };

const exitActions = ['switch-account', 'signed-out'] as const;

function AccessRecovery({ access }: { access: AccessContext }) {
  const { signOut, authTask, sessionScope, dismissExitWarning } = useAuth();
  const router = useRouter();
  const ownedReview = useRef<AccountRecoveryExit | null>(null);
  const live = useRef<RecoveryScope | null>(null);
  const { monitor, recoveryGeneration, revision } = access;
  const web = Platform.OS === 'web';
  const retrying = access.status === 'retrying';
  // A renewal can start on an existing offline recovery screen. Exits
  // remain useful, but membership reads cannot restart until it finishes.
  const slow = !access.managed || access.status === 'checking-slow';
  const heading = useRef<Text>(null);
  const switchButton = useRef<View>(null);
  const signOutButton = useRef<View>(null);
  const previous = useRef<SignInStatus | null | undefined>(undefined);
  const decision = access.recoveryExit?.scope === sessionScope ? access.recoveryExit : null;
  const action = decision?.action ?? null;
  const switching = action === 'switch-account';
  const exitCopy = sessionExitCopy(Platform.OS);
  const pending = decision?.phase === 'pending';

  const cancel = useCallback(() => {
    if (decision?.phase === 'failed' && monitor.getSnapshot().recoveryExit === decision && web) dismissExitWarning();
    if (decision) monitor.cancelRecoveryExit(decision);
  }, [decision, dismissExitWarning, monitor, web]);

  useLayoutEffect(() => {
    live.current = { monitor, scope: sessionScope };
    return () => {
      live.current = null;
      if (ownedReview.current) monitor.cancelRecoveryExit(ownedReview.current);
      ownedReview.current = null;
    };
  }, [monitor, sessionScope]);

  useEffect(() => {
    const prior = previous.current;
    previous.current = action;
    if (action === prior) return;
    const control = action ?? prior;
    const opener = control === 'switch-account' ? switchButton.current : signOutButton.current;
    const target = control && (!action || Platform.OS === 'web') ? opener : heading.current;
    if (!target) return;
    if (Platform.OS === 'web') target.focus();
    else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [action]);

  useEffect(() => {
    if (Platform.OS !== 'android' || !action) return;
    const back = BackHandler.addEventListener('hardwareBackPress', () => { cancel(); return true; });
    return () => back.remove();
  }, [action, cancel]);

  function currentAccess() {
    const reviewed = live.current;
    if (!reviewed || reviewed.scope !== sessionScope || reviewed.monitor !== monitor) return;
    const latest = monitor.getSnapshot();
    if (latest.revision === revision && latest.recoveryGeneration === recoveryGeneration) return latest;
  }

  function canReview() {
    const latest = currentAccess();
    return Boolean(latest && isAccessRecovery(latest.status) && latest.recoveryExit?.scope !== sessionScope);
  }

  async function leave(confirmed: AccountRecoveryExit) {
    const reviewed = live.current;
    if (!reviewed || reviewed.scope !== sessionScope || reviewed.monitor !== monitor || confirmed.scope !== sessionScope) return;
    const request = monitor.beginRecoveryExit(confirmed);
    if (!request) return;
    try {
      await authTask.endSession(confirmed.action, signOut);
    } catch {
      monitor.failRecoveryExit(request);
      return;
    }
    access.cache.clear();
    if (authTask.signInStatus() === confirmed.action) {
      router.replace({ pathname: '/(auth)/sign-in', params: { status: confirmed.action } });
    }
  }

  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
      <View className="w-full max-w-md self-center gap-4 px-6 py-12"
        {...(action ? inlineEscape(cancel) : {})} onAccessibilityEscape={action ? cancel : undefined}>
        <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1}
          accessibilityLiveRegion={web ? 'polite' : undefined}
          className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">
          {switching ? 'Switch accounts?' : action ? 'Sign out of Mintea?'
            : retrying || slow ? 'Checking account access…' : 'Could not verify account access.'}
        </Text>
        <Text className="mb-2 text-base leading-6 text-ink-600 dark:text-ink-300">
          {action ? <>
            {`${exitCopy.scope} ${exitCopy.warning} ${exitCopy.retained} `}
            Other devices stay signed in. Banks stay connected.
            {switching ? ' You can sign out offline. Connect to the internet to sign in with another account.' : ' You can sign out offline.'}
          </> : retrying || slow ? <>
            Your financial details are hidden while Mintea checks access. You can still switch accounts or sign out.
          </> : 'Your financial details are hidden. Check your connection and try again, or switch accounts.'}
        </Text>
        {decision?.phase === 'failed' ? <ErrorNotice message={Platform.OS === 'web'
          ? 'Couldn’t sign out. Close other tabs at this Mintea web address, allow site data, and try again.'
          : 'Couldn’t sign out on this device. Unlock your device and try again.'} /> : null}
        {!action && !slow ? <Button label={retrying ? 'Checking access…' : 'Try again'} loading={retrying}
          onPress={() => { if (canReview()) void monitor.verify({ block: true }); }} /> : null}
        <View className="gap-2">
          {/* The opener stays mounted as Cancel, retaining Android keyboard focus. */}
          {exitActions.map((entry) => action && action !== entry ? null : (
            <Button key={entry} ref={entry === 'switch-account' ? switchButton : signOutButton}
              label={action ? 'Cancel' : entry === 'switch-account' ? 'Switch account'
                : web ? 'Sign out here' : 'Sign out on this device'} variant="secondary" disabled={pending}
              className="android:focus:border-mint-700 dark:android:focus:border-mint-300"
              onPress={() => {
                if (action) cancel();
                else if (canReview()) ownedReview.current = monitor.reviewRecoveryExit(sessionScope, entry);
              }} />
          ))}
          {decision ? <Button label={switching ? 'Switch account' : 'Sign out'} loading={pending}
            onPress={() => { void leave(decision); }} /> : null}
        </View>
        {!action ? (
          <>
            {!slow ? <Button label="Check account deletion status" variant="ghost"
              onPress={() => router.push({ pathname: '/security/delete-account', params: { resume: '1' } })} /> : null}
            <View className="flex-row flex-wrap justify-center gap-x-2">
              <PublicResourceLink href="/help" label="Help" />
              <PublicResourceLink href="/privacy" label="Privacy policy" />
            </View>
          </>
        ) : null}
      </View>
    </ScrollView>
  );
}

// WebKit can still dispatch input to a hidden editor even after the body
// becomes active. Give the access notice focus once, without taking it from
// another visible control such as an open recovery dialog.
function focusChangedAccess(node: View | null) {
  const target = node as unknown as HTMLElement | null;
  if (!target?.isConnected || !target.getClientRects().length) return;
  const doc = target.ownerDocument;
  if (doc.visibilityState !== 'visible') return;
  const active = doc.activeElement;
  if (active && active !== doc.body && active !== doc.documentElement && active.getClientRects().length) return;
  target.focus({ preventScroll: true });
}

export function AccountAccessScene({ children, keepTabs = false }: { children: ReactNode; keepTabs?: boolean }) {
  const { retainingSession, sessionScope, isSigningOut } = useAuth();
  const access = useContext(AccountAccessContext);
  const focused = useIsFocused();
  useAccountAccessOnFocus();
  const exit = access?.recoveryExit;
  const leaving = Boolean(exit && exit.scope === sessionScope);
  const slowRenewal = retainingSession && Boolean(access && isAccessRecovery(access.status));
  const blocked = isSigningOut || leaving || Boolean(access?.managed && access.status !== 'ready') ||
    (keepTabs && retainingSession) || slowRenewal;
  const recoverable = slowRenewal || (access?.managed && isAccessRecovery(access.status));
  const recover = access && (leaving || (!isSigningOut && recoverable)) ? access : null;
  const focusNotice = Platform.OS === 'web' && access?.changedWhileChecking && !leaving && !isSigningOut && !retainingSession;
  const revision = access?.revision ?? 0;
  const monitor = access?.monitor;
  const setupScope = access?.setupScope;
  const receiptScope = access?.receiptScope;
  // A confirmed save or the handle for an interrupted post can survive a
  // recheck on this route. Earlier drafts and late callbacks cannot.
  const confirmations = useMemo(() => ({}), [sessionScope, receiptScope]);
  const receipt = useMemo(() => createAccountFormReceipt(confirmations, (action) =>
    Boolean(monitor && setupScope && monitor.canUseReceipt(setupScope, receiptScope, action))),
    [monitor, setupScope, receiptScope, confirmations]);
  const gate = useMemo(() => ({ blocked, revision }), [blocked, revision]);
  return (
    <>
      <AccountFormReceipt.Provider value={receipt}>
        {keepTabs ? <TabAccess.Provider value={gate}>{children}</TabAccess.Provider>
          : <Activity key={revision} mode={blocked ? 'hidden' : 'visible'}>{children}</Activity>}
      </AccountFormReceipt.Provider>
      {blocked && focused ? (
        // The web navigator stays mounted and occupies a full flex child.
        // Cover it, otherwise the status and recovery actions are pushed
        // into a second panel at the bottom of the viewport.
        <View className={keepTabs ? 'absolute inset-0 bg-ink-50 dark:bg-ink-950' : 'flex-1'}
          ref={focusNotice ? focusChangedAccess : undefined} tabIndex={focusNotice ? -1 : undefined}>
          {recover ? (
            <AccessRecovery key={recover.recoveryGeneration} access={recover} />
          ) : <Loading label={isSigningOut ? "Signing out…" : retainingSession ? "Checking your sign-in…" : "Checking account access…"} />}
        </View>
      ) : null}
    </>
  );
}
