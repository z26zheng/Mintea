import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { Text, View } from 'react-native';
import { useIsFocused, useNavigation } from 'expo-router';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { checkManualRecording } from '@mintea/core';

import { useAccountAccess } from '../lib/accountAccessBoundary';
import { useAuth } from '../lib/auth';
import { manualRecordingScope, manualRecordingStore } from '../lib/manualRecording';
import { useRouteModal } from '../lib/routeModal';
import { Button } from './ui';

type Marker = NonNullable<Awaited<ReturnType<typeof manualRecordingStore.latest>>>;
type Result = { kind: 'unconfirmed' } | { kind: 'recorded'; transactionId: string };
type Props = { householdId: string; className?: string };
const detail = 'text-sm leading-5 text-ink-700 dark:text-ink-200';
const subscribeOnline = (listener: () => void) => onlineManager.subscribe(listener);
const readOnline = () => onlineManager.isOnline();

export function ManualRecordingCheck(props: Props) {
  const { session, queryViewer } = useAuth();
  const focused = useIsFocused();
  const access = useAccountAccess();
  const scope = manualRecordingScope(session, queryViewer, props.householdId);
  if (!focused || !scope || access?.status !== 'ready') return null;
  return <RecordingCheck key={`${scope}:${access.revision}`} {...props} scope={scope} access={access} />;
}

function RecordingCheck({ householdId, className, scope, access }: Props & {
  scope: string; access: NonNullable<ReturnType<typeof useAccountAccess>>;
}) {
  const { client } = useAuth();
  const navigation = useNavigation();
  const openModal = useRouteModal();
  const queries = useQueryClient();
  const online = useSyncExternalStore(subscribeOnline, readOnline, readOnline);
  const [marker, setMarker] = useState<Marker | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  const [checking, setChecking] = useState(false);
  const attachment = useRef<object | null>(null);
  const running = useRef<AbortController | null>(null);
  const view = useRef<View>(null);
  const { monitor, revision } = access;

  const load = useCallback(async (scene: object) => {
    const next = await manualRecordingStore.latest(scope).catch(() => null);
    if (attachment.current === scene) setMarker(next);
  }, [scope]);

  useLayoutEffect(() => {
    const scene = {};
    attachment.current = scene;
    void load(scene);
    return () => {
      attachment.current = null;
      running.current?.abort();
      running.current = null;
    };
  }, [load, monitor]);

  useEffect(() => {
    const scene = attachment.current;
    if (!marker || !scene) return;
    const expiry = setTimeout(() => {
      running.current?.abort();
      running.current = null;
      setChecking(false);
      setMarker(null);
      setResult(null);
      void load(scene);
    }, Math.max(0, marker.expiresAt - Date.now()));
    return () => clearTimeout(expiry);
  }, [load, marker]);

  function isCurrent(scene: object) {
    const snapshot = monitor.getSnapshot();
    return attachment.current === scene && navigation.isFocused() && snapshot.status === 'ready' && snapshot.revision === revision;
  }

  async function check() {
    const scene = attachment.current;
    if (!scene || !marker || marker.expiresAt <= Date.now() || running.current || !onlineManager.isOnline() || !isCurrent(scene)) return;
    const controller = new AbortController();
    running.current = controller;
    setChecking(true);
    const stillReviewing = () => !controller.signal.aborted && marker.expiresAt > Date.now() &&
      onlineManager.isOnline() && isCurrent(scene);
    try {
      const transactionId = await checkManualRecording(client, householdId, marker.requestId, controller.signal);
      if (!stillReviewing()) return;
      if (transactionId) {
        await manualRecordingStore.forget(scope, marker.requestId).catch(() => {});
        if (!stillReviewing()) return;
        setMarker(null);
        setResult({ kind: 'recorded', transactionId });
        void queries.invalidateQueries({ queryKey: ['transactions'] });
      } else {
        setResult({ kind: 'unconfirmed' });
      }
    } catch {
      if (stillReviewing()) setResult({ kind: 'unconfirmed' });
    } finally {
      if (running.current === controller) {
        running.current = null;
        if (isCurrent(scene)) setChecking(false);
      }
    }
  }

  async function dismiss() {
    const scene = attachment.current;
    if (!scene || running.current || !isCurrent(scene)) return;
    if (marker) {
      const controller = new AbortController();
      running.current = controller;
      setChecking(true);
      await manualRecordingStore.forget(scope, marker.requestId).catch(() => {});
      if (running.current === controller) running.current = null;
      if (!isCurrent(scene)) return;
      setChecking(false);
    }
    setResult(null);
    void load(scene);
  }

  if (!marker && !result) return null;
  const recorded = result?.kind === 'recorded' ? result.transactionId : null;
  const status = recorded ? 'Transaction was recorded.'
    : result?.kind === 'unconfirmed' ? 'Couldn’t confirm this recording. Check Transactions before entering it again.'
      : 'Check whether your earlier recording reached Transactions.';

  return <View className={`gap-1.5 rounded-xl bg-ink-100 p-3 dark:bg-ink-900 ${className ?? ''}`}>
    <Text role="status" accessibilityLiveRegion="polite" className={detail}>{online || recorded ? status : 'Reconnect to check your earlier recording.'}</Text>
    <View className="flex-row flex-wrap gap-2">
      {recorded ? <Button ref={view} label="View transaction" variant="secondary" onPress={() => {
        const scene = attachment.current;
        if (scene && isCurrent(scene)) openModal({ pathname: '/transaction/[id]', params: { id: recorded } }, view.current, () => view.current);
      }} /> : <Button label={result?.kind === 'unconfirmed' ? 'Check again' : 'Check recording'}
        variant="secondary" loading={checking} disabled={!online} onPress={check} />}
      {result ? <Button label={recorded ? 'Done' : 'Dismiss check'} variant="ghost" disabled={checking} onPress={dismiss} /> : null}
    </View>
  </View>;
}
