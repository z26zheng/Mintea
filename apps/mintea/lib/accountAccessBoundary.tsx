import { Activity, createContext, useCallback, useContext, useEffect, useMemo, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { AccessibilityInfo, AppState, Platform, ScrollView, Text, View } from 'react-native';
import { useFocusEffect, useIsFocused, useRouter } from 'expo-router';
import { onlineManager, QueryClientProvider, type QueryClient } from '@tanstack/react-query';

import { Button, ErrorNotice, Loading } from '../components/ui';
import { useAuth } from './auth';
import { linkTabRefresh } from './tabRefresh';
import {
  createAccountAccessMonitor, createAccountFormReceipt, createTransferAccountSetup, keepPersonalPlans, readAccountAccess,
} from './accountAccess';
import { RouteFocusProvider } from './routeModal';

const FOREGROUND_CHECK_MS = 60_000;
const NAVIGATION_FRESH_MS = 10_000;

type Monitor = ReturnType<typeof createAccountAccessMonitor<QueryClient>>;
type AccessContext = {
  monitor: Monitor; managed: boolean; transferSetup: ReturnType<typeof createTransferAccountSetup>;
} & ReturnType<Monitor['getSnapshot']>;

const AccountAccessContext = createContext<AccessContext | null>(null);

export function AccountAccessQueries({ children, makeQueryClient }: {
  children: ReactNode;
  makeQueryClient: () => QueryClient;
}) {
  const { client, queryViewer, mfaStatus } = useAuth();
  const managed = Boolean(queryViewer && mfaStatus === 'ready');
  const monitor = useMemo(() => createAccountAccessMonitor({
    initialCache: makeQueryClient(),
    read: (signal) => queryViewer ? readAccountAccess(client, queryViewer, signal) : Promise.reject(new Error('No verified viewer.')),
    replaceCache: (prior) => keepPersonalPlans(prior, makeQueryClient(), queryViewer),
  }), [client, makeQueryClient, queryViewer]);
  const transferSetup = useMemo(() => createTransferAccountSetup(), [monitor]);
  const state = useSyncExternalStore(monitor.subscribe, monitor.getSnapshot, monitor.getSnapshot);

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
    if (!managed) return;
    return state.cache.getQueryCache().subscribe((event) => {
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

  const access = useMemo(() => ({ ...state, managed, monitor, transferSetup }), [state, managed, monitor, transferSetup]);
  return (
    <AccountAccessContext.Provider value={access}>
      <QueryClientProvider client={state.cache}>
        <RouteFocusProvider scope={monitor} revision={state.revision} ready={managed && state.status === 'ready'}>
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

// The scene survives a cache rotation, but is discarded on navigation away
// or a change of authenticated reader. No statement is persisted to disk.
export function useStatementSetup() {
  const receipt = useContext(AccountFormReceipt);
  const access = useAccountAccess();
  if (!receipt || !access) throw new Error('Statement setup requires a verified account scene.');
  return { receipt, monitor: access.monitor, revision: access.revision, scope: access.monitor.verifiedScope() };
}

export function useTransferAccountSetup() {
  const scene = useContext(AccountFormReceipt);
  const access = useAccountAccess();
  if (!scene || !access) throw new Error('Transfer account setup requires a verified account scene.');
  return { scene, handoff: access.transferSetup, monitor: access.monitor, revision: access.revision };
}

export function useAccountFormReceipt(form: string) {
  const receipt = useContext(AccountFormReceipt);
  if (!receipt) throw new Error('Account editors require a verified account scene.');
  const saved = useSyncExternalStore(receipt.subscribe, receipt.getSnapshot, receipt.getSnapshot);
  return {
    completed: saved === form,
    finish: () => receipt.complete(form),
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
function AccessRecovery({ access }: { access: AccessContext }) {
  const { signOut, authTask } = useAuth();
  const router = useRouter();
  const [step, setStep] = useState<'retry' | 'confirm' | 'pending' | 'failed'>('retry');
  const leaving = useRef(false);
  const heading = useRef<Text>(null);
  const signOutButton = useRef<View>(null);
  const previous = useRef(step);
  useEffect(() => {
    const prior = previous.current;
    previous.current = step;
    if (step === prior || step === 'pending' || step === 'failed') return;
    const target = step === 'retry' ? signOutButton.current : heading.current;
    if (!target) return;
    if (Platform.OS === 'web') target.focus();
    else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [step]);

  async function leave() {
    if (leaving.current) return;
    leaving.current = true;
    setStep('pending');
    try {
      await authTask.endSession('signed-out', signOut);
    } catch {
      leaving.current = false;
      setStep('failed');
      return;
    }
    access.cache.clear();
    router.replace({ pathname: '/(auth)/sign-in', params: { status: 'signed-out' } });
  }

  const confirm = step !== 'retry';
  return (
    <ScrollView contentContainerStyle={{ flexGrow: 1, justifyContent: 'center' }}>
      <View className="w-full max-w-md self-center gap-4 px-6 py-12">
        <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1}
          className="text-2xl font-semibold tracking-tight text-ink-950 dark:text-ink-50">
          {confirm ? 'Sign out of Mintea?' : 'Could not verify account access.'}
        </Text>
        <Text className="mb-2 text-base leading-6 text-ink-600 dark:text-ink-300">
          {confirm
            ? 'Unsaved changes on this device will close. Your accounts, bank connections and other signed-in devices stay as they are.'
            : 'Your financial details are hidden. Check your connection and try again, or sign out here and sign back in.'}
        </Text>
        {confirm ? (
          <>
            {step === 'failed' ? <ErrorNotice message={Platform.OS === 'web'
              ? 'Couldn’t sign out. Close other Mintea tabs, allow site data and try again.'
              : 'Couldn’t sign out. Check your connection and try again.'} /> : null}
            <Button label="Sign out" loading={step === 'pending'} onPress={() => { void leave(); }} />
            <Button label="Cancel" variant="secondary" disabled={step === 'pending'} onPress={() => setStep('retry')} />
          </>
        ) : (
          <>
            <Button label="Try again" onPress={() => { void access.monitor.verify({ block: true }); }} />
            <Button ref={signOutButton} label="Sign out on this device" variant="secondary" onPress={() => setStep('confirm')} />
            <Button label="Check account deletion status" variant="ghost"
              onPress={() => router.push({ pathname: '/security/delete-account', params: { resume: '1' } })} />
          </>
        )}
      </View>
    </ScrollView>
  );
}

export function AccountAccessScene({ children, keepTabs = false }: { children: ReactNode; keepTabs?: boolean }) {
  const { retainingSession } = useAuth();
  const access = useContext(AccountAccessContext);
  const focused = useIsFocused();
  useAccountAccessOnFocus();
  const blocked = Boolean(access?.managed && access.status !== 'ready') || (keepTabs && retainingSession);
  const revision = access?.revision ?? 0;
  const receipt = useMemo(() => createAccountFormReceipt(), [access?.monitor]);
  const transferSetup = access?.transferSetup;
  useEffect(() => () => transferSetup?.clear(receipt), [receipt, transferSetup]);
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
        <View className={keepTabs ? 'absolute inset-0 bg-ink-50 dark:bg-ink-950' : 'flex-1'}>
          {access?.status === 'unavailable' ? (
            <AccessRecovery key={revision} access={access} />
          ) : <Loading label={retainingSession ? "Checking your sign-in…" : "Checking account access…"} />}
        </View>
      ) : null}
    </>
  );
}
