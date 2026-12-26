import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { onlineManager } from '@tanstack/react-query';
import { reportingTimestampFormatter, type BankConnection, type SavedPlaidAuthorization } from '@mintea/core';

import { useAccountAccess } from '../../lib/accountAccessBoundary';
import { useDeviceLock } from '../../lib/deviceLock';
import { deviceLockCoversSession } from '../../lib/deviceLockState';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { useSavedPlaidAuthorization, type PlaidExchangeReview, type PlaidExchangeStore } from '../../lib/usePlaidConnect';
import { Button, ErrorNotice } from '../ui';

export function bankConnectionSnapshot(items: BankConnection[]) {
  return JSON.stringify([...items].sort((a, b) => a.id.localeCompare(b.id)).map((item) => [item.id, item.household_id, item.owner_user_id,
    item.plaid_institution_id, item.institution_name, item.plaid_phone_number, item.status, item.plaid_environment]));
}

export type CheckedSavedAuthorization = {
  store: PlaidExchangeStore;
  review: PlaidExchangeReview;
  revision: number;
  snapshot: string;
};

type Operation = {
  id: object;
  controller: AbortController;
  check: CheckedSavedAuthorization;
  revision: number;
  expected: PlaidExchangeReview;
  resumeGeneration: number | undefined;
  candidate: SavedPlaidAuthorization | null;
  timer?: ReturnType<typeof setTimeout>;
  sent: boolean;
};

const unavailable = 'There’s no saved authorization available to finish. Check your bank connections before trying again.';
const unconfirmed = 'Could not confirm the saved authorization. Check bank connections before trying again.';
const subscribeOnline = (callback: () => void) => onlineManager.subscribe(callback);
const isOnline = () => onlineManager.isOnline();
const offlineOnServer = () => false;

function inForeground() {
  return Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible'
    : AppState.currentState === 'active';
}

export function SavedBankAuthorization({ check, snapshot, ready, loadingConnections, timeZone, readConnections }: {
  check: CheckedSavedAuthorization | null;
  snapshot: string | undefined;
  ready: boolean;
  loadingConnections: boolean;
  timeZone?: string;
  readConnections: (signal: AbortSignal) => Promise<BankConnection[]>;
}) {
  const recovery = useSavedPlaidAuthorization(useAccountAccess());
  const route = useNavigation();
  const device = useDeviceLock();
  const online = useSyncExternalStore(subscribeOnline, isOnline, offlineOnServer);
  const [stage, setStage] = useState<'loading' | 'reviewing' | 'finishing' | null>(null);
  const [reviewed, setReviewed] = useState<{ id: object; when: string } | null>(null);
  const [message, setMessage] = useState('');
  const operation = useRef<Operation | null>(null);
  const live = useRef({ check, snapshot, ready, recovery, loadingConnections });

  function canAccess() {
    const context = live.current;
    const lock = device?.getSnapshot();
    return context.ready && context.recovery.isCurrent() && isOnline() && inForeground() && route.isFocused() &&
      (!lock || (lock.appState === 'active' && !deviceLockCoversSession(lock, context.recovery.userId ?? null)));
  }

  function isCurrent(attempt: Operation) {
    return operation.current === attempt && !attempt.controller.signal.aborted && canAccess() &&
      live.current.check === attempt.check && attempt.check.store.read() === attempt.expected &&
      attempt.check.store.getRevision() === attempt.revision && device?.getSnapshot().nativeResumeGeneration === attempt.resumeGeneration &&
      (attempt.sent || live.current.snapshot === attempt.check.snapshot);
  }

  const retire = useCallback((render = true) => {
    const attempt = operation.current;
    operation.current = null;
    if (attempt) {
      attempt.candidate = null;
      attempt.controller.abort();
      if (attempt.timer !== undefined) clearTimeout(attempt.timer);
    }
    if (render) {
      setStage(null);
      setReviewed(null);
      setMessage('');
    }
  }, []);

  useLayoutEffect(() => {
    retire();
  }, [recovery.sessionScope, recovery.householdId, recovery.loginId, recovery.monitor, recovery.revision, retire, route]);

  useLayoutEffect(() => {
    live.current = { check, snapshot, ready, recovery, loadingConnections };
    if (operation.current && !isCurrent(operation.current)) retire();
  });

  useLayoutEffect(() => {
    const onBlur = () => retire();
    const unlistenRoute = route.addListener('blur', onBlur);
    const unlistenNetwork = onlineManager.subscribe((connected) => { if (!connected) retire(); });
    const appState = Platform.OS === 'web' ? undefined : AppState.addEventListener('change', (state) => {
      if (state !== 'active') retire();
    });
    const browser = Platform.OS === 'web' && typeof window !== 'undefined' && typeof document !== 'undefined';
    const visibility = () => { if (!inForeground()) retire(); };
    if (browser) {
      window.addEventListener('blur', onBlur);
      window.addEventListener('pagehide', onBlur);
      document.addEventListener('visibilitychange', visibility);
    }
    return () => {
      retire(false);
      unlistenRoute();
      unlistenNetwork();
      appState?.remove();
      if (browser) {
        window.removeEventListener('blur', onBlur);
        window.removeEventListener('pagehide', onBlur);
        document.removeEventListener('visibilitychange', visibility);
      }
    };
  }, [retire, route]);

  function canReview() {
    const context = live.current;
    const verified = context.check;
    return !!verified && !context.loadingConnections && context.snapshot === verified.snapshot &&
      verified.store.getRevision() === verified.revision && verified.store.read() === verified.review && canAccess();
  }

  async function preview(verified: CheckedSavedAuthorization) {
    if (verified !== live.current.check || operation.current || !canReview()) return;
    const attempt: Operation = {
      id: {}, controller: new AbortController(), check: verified, revision: verified.revision, expected: verified.review,
      resumeGeneration: device?.getSnapshot().nativeResumeGeneration, candidate: null, sent: false,
    };
    operation.current = attempt;
    setMessage('');
    setStage('loading');
    try {
      const candidate = await withRequestDeadline((signal) => recovery.review(() => isCurrent(attempt), signal),
        'The saved authorization check ended.', 15_000, attempt.controller);
      if (!isCurrent(attempt)) return;
      const remaining = candidate ? Date.parse(candidate.expiresAt) - Date.now() : 0;
      if (!candidate || remaining <= 0) {
        retire();
        setMessage(unavailable);
        return;
      }
      attempt.candidate = candidate;
      attempt.timer = setTimeout(() => {
        if (operation.current === attempt && !attempt.sent) {
          retire();
          setMessage(unavailable);
        }
      }, Math.min(remaining, 2_147_483_647));
      const date = new Date(candidate.stagedAt);
      const formatted = timeZone ? reportingTimestampFormatter(timeZone)(date) : null;
      const when = formatted ?? `${date.toISOString().slice(0, 16).replace('T', ' ')} UTC`;
      setReviewed({ id: attempt.id, when });
      setStage('reviewing');
    } catch {
      if (operation.current === attempt) {
        retire();
        if (canAccess()) setMessage('Could not check the saved authorization. Try again.');
      }
    } finally {
      if (operation.current === attempt && !attempt.candidate) retire();
    }
  }

  async function finish(reviewId: object) {
    const attempt = operation.current;
    const candidate = attempt?.candidate;
    if (!attempt || attempt.id !== reviewId || !candidate || live.current.loadingConnections || !isCurrent(attempt)) return;
    attempt.candidate = null;
    const { check: verified } = attempt;
    setStage('finishing');
    let processing: PlaidExchangeReview | null = null;
    let saved = false;
    try {
      await withRequestDeadline(async (signal) => {
        const latest = await readConnections(signal);
        if (!isCurrent(attempt)) return;
        if (bankConnectionSnapshot(latest) !== verified.snapshot || Date.parse(candidate.expiresAt) <= Date.now()) {
          throw new Error('The reviewed bank connections changed.');
        }
        processing = verified.store.begin(verified.review, 'recovering');
        if (!processing) return;
        attempt.expected = processing;
        attempt.revision = verified.store.getRevision();
        const itemId = await recovery.finish(candidate.selector, () => isCurrent(attempt), signal, () => {
          if (Date.parse(candidate.expiresAt) <= Date.now()) return false;
          attempt.sent = true;
          return true;
        });
        if (!isCurrent(attempt)) return;
        const refreshed = await readConnections(signal);
        saved = isCurrent(attempt) && refreshed.some((item) => item.id === itemId &&
          item.household_id === recovery.householdId && item.owner_user_id === recovery.userId);
        if (!saved && isCurrent(attempt)) throw new Error('The connection could not be verified.');
      }, unconfirmed, 45_000, attempt.controller);
    } catch {
      if (operation.current === attempt && canAccess()) setMessage(attempt.sent ? unconfirmed : 'The review ended. Check bank connections again.');
    } finally {
      if (processing) verified.store.settle(processing, saved ? 'saved' : attempt.sent ? 'unconfirmed' : undefined);
      if (operation.current === attempt) {
        operation.current = null;
        if (attempt.timer !== undefined) clearTimeout(attempt.timer);
        setStage(null);
        setReviewed(null);
      }
    }
  }

  if (!ready || !recovery.canReview || !online) return null;
  const eligible = check && !loadingConnections && snapshot === check.snapshot &&
    check.store.getRevision() === check.revision && check.store.read() === check.review;
  return (
    <View className="gap-2">
      {message ? <ErrorNotice message={message} /> : null}
      {stage === 'reviewing' && reviewed ? <>
        <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          Authorization from {reviewed.when}. Mintea couldn’t verify which bank this was. Only finish if you recognize this attempt and a matching connection isn’t listed above.
        </Text>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          After finishing, verify the connection above and use Refresh banks to import its accounts and activity.
        </Text>
        <Button label="Finish saved authorization" disabled={loadingConnections} onPress={() => void finish(reviewed.id)} />
      </> : null}
      {!stage && eligible ? <Button label="Review saved authorization" variant="secondary" onPress={() => void preview(check)} /> : null}
      {stage === 'loading' || stage === 'finishing' ? <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
        {stage === 'loading' ? 'Checking for a saved authorization…' : 'Finishing saved authorization…'}
      </Text> : null}
      {stage === 'reviewing' || stage === 'loading' ? <Button label="Cancel" variant="ghost" onPress={() => retire()} /> : null}
    </View>
  );
}
