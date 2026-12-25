import { useRef, useState, useSyncExternalStore } from 'react';
import { useNavigation } from 'expo-router';

import { useAccountAccess } from './accountAccessBoundary';
import { useAuth } from './auth';
import { localSessionId } from './authSession';
import { plaidReceivedUri, plaidWebCallbackPath } from './plaidWebCallback';
import { claimPlaidWebAttempt, clearPlaidWebAttempt, readPlaidWebAttemptId, savePlaidWebAttempt } from './plaidWebReturn';
import { withRequestDeadline } from './requestDeadline';
import { httpsSiteOrigin } from './siteUrl.js';
import { usePlaidConnect } from './usePlaidConnect';
import { createWebPlaidLauncher } from './webPlaidLink';

// All buttons and the bank return share one SDK session. Only the initiating
// control may cancel it, even if a second screen mounts while Link is open.
const plaid = createWebPlaidLauncher();
let startRevision = 0;
const getStartRevision = () => startRevision;

type Start = {
  itemId?: string;
  phoneNumber?: string;
  receivedRedirectUri?: never;
  onLinked?: () => void;
} | {
  receivedRedirectUri: string;
  itemId?: never;
  phoneNumber?: never;
  onLinked: () => void;
};

export function useWebPlaidFlow() {
  const { client, session, isCurrentSession, mfaStatus } = useAuth();
  const connect = usePlaidConnect();
  const { begin, complete, reset, failToOpen, readActiveToken, householdId } = connect;
  const phase = useSyncExternalStore(plaid.subscribe, plaid.getSnapshot, plaid.getSnapshot);
  const attemptRevision = useSyncExternalStore(plaid.subscribe, getStartRevision, getStartRevision);
  const navigation = useNavigation();
  const access = useAccountAccess();
  const cancelOwner = useRef<(() => void) | null>(null);
  const [activeHere, setActiveHere] = useState(false);

  function start({ itemId, phoneNumber, receivedRedirectUri, onLinked }: Start) {
    const userId = session?.user.id;
    const monitor = access?.monitor;
    const accessRevision = access?.revision;
    if (!userId || !monitor || connect.isBusy || plaid.getSnapshot() !== 'idle') return false;

    const resuming = receivedRedirectUri !== undefined;
    if (!resuming && !itemId && !connect.canLinkNewBank()) return false;
    const origin = window.location.origin;
    const login = localSessionId(session);
    // The phone verification flow can use the original in-page Link only.
    // Never persist the phone or silently switch it to a different flow.
    const optIn = process.env.EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH === 'true' && phoneNumber === undefined;
    const scope = optIn && login && householdId && mfaStatus === 'ready' && isCurrentSession() &&
      httpsSiteOrigin(process.env.EXPO_PUBLIC_MINTEA_SITE_URL) === origin
      ? { userId, householdId, sessionId: login, origin } : undefined;
    if ((optIn && !scope) || (resuming && (!scope || !plaidReceivedUri(receivedRedirectUri, origin)))) {
      if (resuming) void clearPlaidWebAttempt();
      failToOpen('Mintea couldn’t verify this bank connection. Return to Bank connections to try again.');
      return false;
    }

    let interrupted = false;
    let ownsLink = false;
    // Starting Link queues requestToken. Cancel or blur may run even before
    // that microtask, or while another tab holds the storage lock.
    let storedId = resuming ? readPlaidWebAttemptId() : null;
    let expiresAt = Infinity;
    const options = { itemId, phoneNumber };
    const cancel = () => {
      interrupted = true;
      if (ownsLink) plaid.cancel();
    };
    const { data: { subscription } } = client.auth.onAuthStateChange((event, next) => {
      if (event !== 'SIGNED_OUT' && event !== 'PASSWORD_RECOVERY' && next?.user.id === userId &&
          (!login || localSessionId(next) === login)) return;
      cancel();
    });
    const stillHere = () => ownsLink && !interrupted && isCurrentSession() && navigation.isFocused();
    const canPresent = () => {
      const current = monitor.getSnapshot();
      return stillHere() &&
        current.revision === accessRevision && current.status === 'ready' && expiresAt > Date.now();
    };
    async function authorize(signal?: AbortSignal) {
      const changed = () => new Error('This bank connection is no longer active. Start a new connection.');
      if (!canPresent()) throw changed();
      const token = await readActiveToken(true, scope, signal);
      if (!canPresent()) throw changed();
      return token;
    }

    // Returning with Back can restore a frozen copy of the original page.
    // Dispose that SDK instance without clearing another tab's newer setup.
    const onPageShow = (event: PageTransitionEvent) => { if (event.persisted) cancel(); };
    // Navigating within Mintea ends this attempt. A full-page redirect to the
    // bank must keep the return record, so never cancel on window blur or hide.
    const stopObservingRoute = navigation.addListener('blur', cancel);
    startRevision++;
    ownsLink = plaid.start({
      receivedRedirectUri,
      async requestToken() {
        if (!scope) return begin(options, authorize);
        if (resuming) {
          const attempt = await claimPlaidWebAttempt(scope, canPresent, storedId);
          if (!attempt) {
            if (ownsLink) failToOpen('This bank connection expired or was already used. Check Bank connections before trying again.');
            return null;
          }
          expiresAt = attempt.expiresAt;
          options.itemId = attempt.itemId;
          if (!options.itemId && !connect.canLinkNewBank()) return null;
          await authorize();
          return canPresent() ? attempt.token : null;
        }
        return begin({
          itemId, redirectUri: origin + plaidWebCallbackPath,
          onPrepared: async ({ linkToken, expiration }, isCurrent) => {
            const ready = () => isCurrent() && canPresent();
            const saved = await savePlaidWebAttempt(scope, { token: linkToken, expiration, itemId }, ready);
            storedId = saved.id;
            expiresAt = saved.expiresAt;
            if (!ready()) {
              await clearPlaidWebAttempt(storedId);
              throw new Error('Bank connection was cancelled.');
            }
          },
        }, authorize);
      },
      presentation: async () => {
        if (!canPresent()) return false;
        await authorize();
        return canPresent();
      },
      complete: async (publicToken) => {
        if (interrupted) return reset();
        const result = await complete(publicToken, options, authorize);
        if (!result || !onLinked || !stillHere()) return;
        // Importing an account can itself rotate the account cache. Only the
        // completion route can follow that rotation, after checking membership
        // again. All provider requests above require the original revision.
        const current = monitor.getSnapshot();
        if (current.status !== 'ready') return;
        if (current.revision !== accessRevision) {
          try {
            await withRequestDeadline((signal) => readActiveToken(true, scope, signal), 'Could not verify the saved bank connection.');
          } catch { return; }
        }
        const latest = monitor.getSnapshot();
        if (stillHere() && latest.status === 'ready' && current.revision === latest.revision) onLinked();
      },
      reset,
      fail: (message, recommendStatementImport) => {
        if (stillHere() && monitor.getSnapshot().revision === accessRevision) failToOpen(message, recommendStatementImport);
        else reset();
      },
      settled: () => {
        ownsLink = false;
        subscription.unsubscribe();
        stopObservingRoute();
        window.removeEventListener('pageshow', onPageShow);
        if (storedId) void clearPlaidWebAttempt(storedId);
        cancelOwner.current = null;
        setActiveHere(false);
      },
    });
    if (!ownsLink) {
      subscription.unsubscribe();
      stopObservingRoute();
      return false;
    }
    cancelOwner.current = cancel;
    setActiveHere(true);
    window.addEventListener('pageshow', onPageShow);
    if (interrupted) cancel();
    return true;
  }

  return { ...connect, start, phase, activeHere, attemptRevision, getStartRevision, cancel: () => cancelOwner.current?.() };
}
