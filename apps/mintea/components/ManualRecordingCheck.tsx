import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused, useNavigation } from 'expo-router';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { checkManualRecording } from '@mintea/core';

import { useAccountAccess } from '../lib/accountAccessBoundary';
import { useAuth } from '../lib/auth';
import { manualRecordingScope, manualRecordingStore } from '../lib/manualRecording';
import { refreshRecordedActivity } from '../lib/refreshRecordedActivity';
import { withQueryDeadline } from '../lib/requestDeadline';
import { useRouteModal } from '../lib/routeModal';
import { Button } from './ui';

type Marker = NonNullable<Awaited<ReturnType<typeof manualRecordingStore.latest>>>;
type Result = { kind: 'unconfirmed' } | { kind: 'recorded'; transactionId: string };
type Scene = {
  scope: string;
  householdId: string;
  monitor: NonNullable<ReturnType<typeof useAccountAccess>>['monitor'];
  revision: number;
};
type Attachment = { scene: Scene };
const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

export function useManualRecordingCheck(householdId: string | undefined) {
  const { client, session, queryViewer } = useAuth();
  const focused = useIsFocused();
  const navigation = useNavigation();
  const access = useAccountAccess();
  const { monitor, revision, status } = access ?? {};
  const scope = manualRecordingScope(session, queryViewer, householdId);
  const scene = useMemo(() => focused && scope && householdId && status === 'ready' && monitor && revision !== undefined
    ? { scope, householdId, monitor, revision } : null, [focused, householdId, monitor, revision, scope, status]);
  const queries = useQueryClient();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const [loaded, setLoaded] = useState<{ scene: Scene; marker: Marker | null; failed?: boolean } | null>(null);
  const [checked, setChecked] = useState<{ marker: Marker; result: Result } | null>(null);
  const [busy, setBusy] = useState<Scene | null>(null);
  const [differentEntry, setDifferentEntry] = useState<Scene | null>(null);
  const [dismissError, setDismissError] = useState<Marker | null>(null);
  const attachment = useRef<Attachment | null>(null);
  const running = useRef<AbortController | null>(null);
  const current = loaded?.scene === scene ? loaded : null;
  const marker = current?.marker ?? null;
  const result = marker && checked?.marker === marker ? checked.result : null;
  const loading = Boolean(scene && !current);
  const startingDifferent = scene && differentEntry?.scope === scene.scope && differentEntry.monitor === scene.monitor &&
    differentEntry.revision === scene.revision;
  const blocksEntry = Boolean(scene && !startingDifferent && (loading || marker));

  const load = useCallback(async (target: Attachment) => {
    try {
      const next = await manualRecordingStore.latest(target.scene.scope);
      if (attachment.current === target) setLoaded({ scene: target.scene, marker: next });
    } catch {
      if (attachment.current === target) setLoaded({ scene: target.scene, marker: null, failed: true });
    }
  }, []);

  useLayoutEffect(() => {
    if (!scene) return;
    const target = { scene };
    attachment.current = target;
    setBusy(null);
    setLoaded(null);
    void load(target);
    return () => {
      attachment.current = null;
      running.current?.abort();
      running.current = null;
    };
  }, [load, scene]);

  useEffect(() => {
    const target = attachment.current;
    if (!target || target.scene !== scene || !marker) return;
    const expiry = setTimeout(() => {
      if (attachment.current !== target) return;
      running.current?.abort();
      running.current = null;
      setBusy(null);
      setLoaded(null);
      void load(target);
    }, Math.max(0, marker.expiresAt - Date.now()));
    return () => clearTimeout(expiry);
  }, [load, marker, scene]);

  function isCurrent(target: Attachment | null) {
    if (!scene || !target || target.scene !== scene || attachment.current !== target || !navigation.isFocused()) return false;
    const snapshot = scene.monitor.getSnapshot();
    return snapshot.status === 'ready' && snapshot.revision === scene.revision;
  }

  async function check() {
    const target = attachment.current;
    if (!scene || !marker || marker.expiresAt <= Date.now() || running.current || !onlineManager.isOnline() || !isCurrent(target)) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(scene);
    const stillReviewing = () => !controller.signal.aborted && marker.expiresAt > Date.now() &&
      onlineManager.isOnline() && isCurrent(target);
    try {
      const transactionId = await withQueryDeadline(controller.signal,
        (signal) => checkManualRecording(client, scene.householdId, marker.requestId, signal),
        'Couldn’t confirm this recording.');
      if (!stillReviewing()) return;
      setChecked({ marker, result: transactionId ? { kind: 'recorded', transactionId } : { kind: 'unconfirmed' } });
      if (transactionId) refreshRecordedActivity(queries);
    } catch {
      if (stillReviewing()) setChecked({ marker, result: { kind: 'unconfirmed' } });
    } finally {
      if (running.current === controller) {
        running.current = null;
        setBusy(null);
      }
    }
  }

  async function dismiss() {
    const target = attachment.current;
    if (!scene || !target || !marker || !result || running.current || !isCurrent(target)) return;
    const controller = new AbortController();
    running.current = controller;
    setBusy(scene);
    setDismissError(null);
    try {
      await manualRecordingStore.forgetReviewed(marker, () => !controller.signal.aborted && isCurrent(target));
      if (isCurrent(target)) {
        setLoaded(null);
        void load(target);
      }
    } catch {
      if (isCurrent(target)) setDismissError(marker);
    } finally {
      if (running.current === controller) {
        running.current = null;
        setBusy(null);
      }
    }
  }

  function startDifferent() {
    if (!scene || !isCurrent(attachment.current)) return false;
    setDifferentEntry(scene);
    return true;
  }

  return {
    blocksEntry, loading, marker, result, online, check, dismiss, startDifferent,
    checking: busy === scene && scene !== null,
    loadFailed: Boolean(current?.failed), dismissFailed: Boolean(marker && dismissError === marker),
    viewable: () => Boolean(marker && marker.expiresAt > Date.now() && isCurrent(attachment.current)),
  };
}

export function ManualRecordingCheck({ householdId, className }: { householdId: string; className?: string }) {
  const review = useManualRecordingCheck(householdId);
  return <ManualRecordingReview review={review} className={className} />;
}

export function ManualRecordingReview({ review, className, forEntry = false, onStartDifferent }: {
  review: ReturnType<typeof useManualRecordingCheck>; className?: string; forEntry?: boolean; onStartDifferent?: () => void;
}) {
  const openModal = useRouteModal();
  const view = useRef<View>(null);
  const { marker, result, online, checking, loading, loadFailed, dismissFailed } = review;
  if (!marker && !(forEntry && (loading || loadFailed))) return null;
  const recorded = result?.kind === 'recorded' ? result.transactionId : null;
  const status = loadFailed ? 'Couldn’t check for an earlier recording. Review Transactions before entering it again.'
    : loading ? 'Checking for an earlier recording…'
      : recorded ? 'Transaction was recorded.'
        : !online ? 'Reconnect to check your earlier recording.'
          : result?.kind === 'unconfirmed' ? 'Couldn’t confirm this recording. Check Transactions before entering it again.'
            : 'Check whether your earlier recording reached Transactions.';

  return <View className={`gap-1.5 rounded-xl bg-ink-100 p-3 dark:bg-ink-900 ${className ?? ''}`}>
    <Text role="status" accessibilityLiveRegion="polite" className={detail}>{status}</Text>
    {dismissFailed ? <Text role="status" accessibilityLiveRegion="polite" className={detail}>Couldn’t clear this check. Try again.</Text> : null}
    <View className="flex-row flex-wrap gap-2">
      {recorded ? <Button ref={view} label="View transaction" variant="secondary" disabled={checking} onPress={() => {
        if (review.viewable()) openModal({ pathname: '/transaction/[id]', params: { id: recorded } }, view.current, () => view.current);
      }} /> : marker ? <Button label={result?.kind === 'unconfirmed' ? 'Check again' : 'Check recording'}
        variant="secondary" loading={checking} disabled={!online} onPress={review.check} /> : null}
      {result ? <Button label={recorded ? 'Done' : 'Dismiss check'} variant="ghost" disabled={checking} onPress={review.dismiss} /> : null}
      {forEntry && review.blocksEntry ? (
        <Button label="Start a different entry" variant="ghost" onPress={() => {
          if (review.startDifferent()) onStartDifferent?.();
        }} />
      ) : null}
    </View>
  </View>;
}
