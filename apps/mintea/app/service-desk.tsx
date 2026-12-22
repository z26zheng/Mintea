import { useCallback, useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useIsFocused } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { randomUUID } from 'expo-crypto';
import { formatFullDate } from '@mintea/core';

import { BudgetDialog } from '../components/budget/BudgetDialog';
import { DialogFocusReturn } from '../components/DialogFocusReturn';
import { RequireAuth } from '../components/RequireAuth';
import { DeskRequestDialog, type DeskTask } from '../components/serviceDesk/DeskRequestDialog';
import { Button, Card, ErrorNotice, IconButton, Loading } from '../components/ui';
import { useAuth } from '../lib/auth';
import {
  deskCanWork, deskDeadline, prepareBillDeskContact, readBillDesk, setBillDeskShift, updateBillDeskCase,
  type DeskAction, type DeskCase, type DeskSnapshot,
} from '../lib/assistedBillDesk';
import { useDismiss } from '../lib/useDismiss';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';

function utcLabel(timestamp: string) {
  const utc = new Date(timestamp).toISOString();
  return `${formatFullDate(utc.slice(0, 10))} · ${utc.slice(11, 16)} UTC`;
}

type ActiveTask = { task: DeskTask; id: string; revision: number };

function DeskRequestCard({ item, busy, claim, task }: {
  item: DeskCase; busy: boolean; claim?: () => void; task?: (value: DeskTask) => void;
}) {
  const kind = item.kind === 'cancel' ? 'Cancellation' : 'Negotiation';
  const request = `${item.provider.name} ${item.provider.market} ${kind.toLowerCase()} request`;
  const resultAction = item.kind === 'cancel' ? 'Post cancellation steps' : 'Enter offer';
  return (
    <Card className="gap-3 rounded-2xl p-4">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={heading}>{item.provider.name}</Text>
        <Text className={detail}>{item.provider.market} · {kind} · {item.currency}</Text>
        <Text className={detail}>Owner authorization through {utcLabel(item.expires_at)}</Text>
        {claim ? <Text className={detail}>Received {utcLabel(item.created_at)}</Text> : null}
        {task && item.assigned_until ? <Text className={detail}>Assignment through {utcLabel(item.assigned_until)}</Text> : null}
        {task && item.contacted ? <Text className={detail}>Provider contact recorded</Text> : null}
      </View>
      {claim ? <Button label="Claim request" variant="secondary" className="self-start" disabled={busy} onPress={claim}
        accessibilityLabel={`Claim ${request}`} /> : null}
      {task ? (
        <View className="gap-2">
          <View className="flex-row flex-wrap gap-2">
            <Button label="Check contact permission" accessibilityLabel={`Check contact permission for ${request}`}
              variant="secondary" disabled={busy} onPress={() => task('check-contact')} />
            {!item.contacted ? <Button label="Record contact" accessibilityLabel={`Record contact for ${request}`}
              variant="secondary" disabled={busy} onPress={() => task('record-contact')} /> : null}
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button label={resultAction} accessibilityLabel={`${resultAction} for ${request}`} disabled={busy}
              onPress={() => task(item.kind === 'cancel' ? 'cancel' : 'quote')} />
            <Button label="Report limitation" accessibilityLabel={`Report limitation for ${request}`}
              variant="ghost" disabled={busy} onPress={() => task('unavailable')} />
            <Button label="Release request" accessibilityLabel={`Release ${request}`}
              variant="ghost" disabled={busy} onPress={() => task('release')} />
          </View>
        </View>
      ) : null}
    </Card>
  );
}

function DeskWorkspace() {
  const { client } = useAuth();
  const dismiss = useDismiss('/(tabs)/settings?section=tools');
  const titleRef = useRef<Text>(null);
  const dialogWasOpen = useRef(false);
  const { width, fontScale } = useWindowDimensions();
  const wide = width / Math.max(1, fontScale) >= 960;
  const [snapshot, setSnapshot] = useState<DeskSnapshot | null>(null);
  const [task, setTask] = useState<ActiveTask | null>(null);
  const [now, setNow] = useState(Date.now);
  const [busy, setBusy] = useState(false);
  const [refreshing, setRefreshing] = useState(false);
  const [loadError, setLoadError] = useState('');
  const [actionError, setActionError] = useState('');
  const [feedback, setFeedback] = useState('');
  const active = useRef(false);
  const action = useRef(false);
  const load = useRef<AbortController | null>(null);
  const intent = useRef<{ body: string; key: string } | null>(null);

  const refresh = useCallback(async () => {
    if (!active.current || action.current) return;
    load.current?.abort();
    const controller = new AbortController();
    load.current = controller;
    setRefreshing(true);
    try {
      const state = await readBillDesk(client, controller.signal);
      if (active.current && !controller.signal.aborted) {
        setSnapshot(state);
        setLoadError('');
        setNow(Date.now());
      }
    } catch (failure) {
      if (active.current && !controller.signal.aborted) {
        setSnapshot(null);
        setLoadError(failure instanceof Error ? failure.message : 'Could not load the service desk.');
      }
    } finally {
      if (active.current && !controller.signal.aborted) setRefreshing(false);
    }
  }, [client]);

  useEffect(() => {
    active.current = true;
    void refresh();
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(() => void refresh(), 15_000);
    return () => {
      active.current = false;
      load.current?.abort();
      clearInterval(timer);
      clearInterval(poll);
    };
  }, [refresh]);

  const dialogOpen = Boolean(task);
  useEffect(() => {
    if (Platform.OS === 'web') return;
    if (dialogOpen) {
      dialogWasOpen.current = true;
      return;
    }
    if (!dialogWasOpen.current) return;
    dialogWasOpen.current = false;
    const frame = requestAnimationFrame(() => {
      if (titleRef.current) AccessibilityInfo.sendAccessibilityEvent(titleRef.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [dialogOpen]);

  const shiftActive = Boolean(snapshot && deskDeadline(snapshot.available_until, now));
  const working = snapshot?.intake_enabled && shiftActive;
  const available = working ? snapshot.queue.filter((item) => deskDeadline(item.expires_at, now)) : [];
  const assigned = working ? snapshot.assigned.filter((item) => deskCanWork(item, snapshot, now)) : [];
  const item = assigned.find((candidate) => candidate.id === task?.id && candidate.revision === task.revision);

  async function run<T>(fn: () => Promise<T>, onSuccess?: (result: T) => void) {
    if (action.current || !active.current) return;
    action.current = true;
    load.current?.abort();
    setRefreshing(false);
    setBusy(true);
    setActionError('');
    setFeedback('');
    let result: T | undefined;
    try {
      result = await fn();
      if (active.current) onSuccess?.(result);
      return result;
    } catch (failure) {
      if (active.current) setActionError(failure instanceof Error ? failure.message : 'Could not confirm that action.');
    } finally {
      action.current = false;
      if (active.current) {
        setBusy(false);
        void refresh();
      }
    }
  }

  function changeShift(onDuty: boolean) {
    if (!snapshot) return;
    void run(() => setBillDeskShift(client, onDuty), () => {
      setTask(null);
      setSnapshot(null);
      setFeedback(onDuty ? 'Shift updated.' : 'Shift ended.');
    });
  }

  function save(entry: DeskCase, command: DeskAction) {
    if (!snapshot || action.current) return;
    const currentTime = Date.now();
    const current = command.action === 'claim'
      ? snapshot.intake_enabled && deskDeadline(snapshot.available_until, currentTime) && deskDeadline(entry.expires_at, currentTime)
        && snapshot.queue.some((candidate) => candidate.id === entry.id && candidate.revision === entry.revision)
      : deskCanWork(entry, snapshot, currentTime);
    if (!current) {
      setActionError('This request is no longer available. Refresh the desk.');
      void refresh();
      return;
    }
    const body = JSON.stringify([entry.id, entry.revision, command]);
    if (intent.current?.body !== body) intent.current = { body, key: randomUUID() };
    const key = intent.current.key;
    void run(() => updateBillDeskCase(client, entry, key, command), () => {
      setTask(null);
      setSnapshot(null);
      setFeedback(command.action === 'claim' ? 'Request assigned to you.'
        : command.action === 'release' ? 'Request returned to the queue.'
          : command.action === 'provider_contacted' ? 'Provider contact recorded.' : 'Result published for the owner.');
    });
  }

  return (
    <SafeAreaView edges={['top', 'left', 'right', 'bottom']} className="flex-1 bg-ink-50 dark:bg-ink-950">
      <View className="w-full max-w-[1100px] flex-row items-center gap-3 self-center px-4 py-3 sm:px-7">
        <IconButton name="close" label="Close service desk" disabled={busy} onPress={dismiss} />
        <Text ref={titleRef} tabIndex={-1} accessibilityRole="header" aria-level={1}
          className="min-w-0 flex-1 text-3xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Service desk</Text>
        <IconButton name="refresh-outline" label="Refresh service desk" disabled={busy || refreshing} onPress={() => void refresh()} />
      </View>
      <ScrollView className="flex-1" keyboardShouldPersistTaps="handled" contentContainerClassName="pb-8">
        <View className="w-full max-w-[1100px] self-center gap-4 px-4 sm:px-7">
          {loadError ? <ErrorNotice message={loadError} onRetry={() => void refresh()} /> : null}
          {actionError && !task ? <ErrorNotice message={actionError} onRetry={() => void refresh()} /> : null}
          {feedback ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={heading}>{feedback}</Text> : null}
          {!snapshot && !loadError ? <Loading label="Checking verified staff access…" /> : null}
          {snapshot ? (
            <Card className={`gap-3 rounded-2xl p-4 ${wide ? 'flex-row items-center justify-between' : ''}`}>
              <View className="min-w-0 shrink gap-1">
                <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
                  className={heading}>{snapshot.intake_enabled ? shiftActive ? 'On duty' : 'Off duty' : 'Service paused'}</Text>
                <Text className={detail}>{!snapshot.intake_enabled ? 'Case work resumes when the maintainer enables the service.'
                  : shiftActive && snapshot.available_until ? `Shift ends ${utcLabel(snapshot.available_until)}.`
                    : 'Start a four-hour shift to handle requests and make intake available.'}</Text>
              </View>
              <View className="flex-row flex-wrap gap-2">
                <Button label={shiftActive ? 'Renew shift' : 'Start shift'} disabled={busy || !snapshot.intake_enabled} onPress={() => changeShift(true)} />
                {shiftActive ? <Button label="End shift" variant="secondary" disabled={busy} onPress={() => changeShift(false)} /> : null}
              </View>
            </Card>
          ) : null}
          {working ? (
            <View className={`gap-5 ${wide ? 'flex-row items-start' : ''}`}>
              <View className={`min-w-0 gap-2 ${wide ? 'flex-1' : ''}`}>
                <Text accessibilityRole="header" aria-level={2} className={heading}>Assigned to you</Text>
                {assigned.length ? assigned.map((entry) => <DeskRequestCard key={entry.id} item={entry} busy={busy}
                  task={(next) => { setActionError(''); setTask({ task: next, id: entry.id, revision: entry.revision }); }} />)
                  : <Text className={detail}>Claim a request when you’re ready to work on it.</Text>}
              </View>
              <View className={`min-w-0 gap-2 ${wide ? 'flex-1' : ''}`}>
                <Text accessibilityRole="header" aria-level={2} className={heading}>Available requests</Text>
                {available.length ? available.map((entry) => <DeskRequestCard key={entry.id} item={entry} busy={busy} claim={() => save(entry, { action: 'claim' })} />)
                  : <Text className={detail}>The queue is clear.</Text>}
              </View>
            </View>
          ) : null}
        </View>
      </ScrollView>
      {task ? <DialogFocusReturn fallback={titleRef} /> : null}
      {task && item && snapshot ? (
        <DeskRequestDialog task={task.task} item={item} snapshot={snapshot} now={now} busy={busy} error={actionError}
          close={() => { if (!action.current) { setTask(null); setActionError(''); } }}
          save={(command) => save(item, command)}
          verify={() => deskCanWork(item, snapshot, Date.now())
            ? run(() => prepareBillDeskContact(client, item))
            : Promise.resolve(undefined)} />
      ) : task ? (
        <BudgetDialog title="Request changed" close={() => setTask(null)}>
          <Text className={detail}>The assignment or permission changed. Review the latest desk before continuing.</Text>
          <Button label="Return to service desk" onPress={() => { setTask(null); setActionError(''); }} />
        </BudgetDialog>
      ) : null}
    </SafeAreaView>
  );
}

function DeskPresence() {
  const visible = () => Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible' : AppState.currentState === 'active';
  const [foreground, setForeground] = useState(visible);
  useEffect(() => {
    const update = () => setForeground(visible());
    update();
    if (Platform.OS === 'web') {
      document.addEventListener('visibilitychange', update);
      return () => document.removeEventListener('visibilitychange', update);
    }
    const listener = AppState.addEventListener('change', update);
    return () => listener.remove();
  }, []);
  return foreground ? <DeskWorkspace /> : null;
}

function StaffDeskRoute() {
  const focused = useIsFocused();
  const { queryViewer, retainingSession, session } = useAuth();
  const device = useDeviceLock();
  const deviceReady = !device || (device.appState === 'active' && !deviceLockCoversSession(device, session?.user.id ?? null));
  return focused && queryViewer && !retainingSession && deviceReady
    ? <DeskPresence key={`${queryViewer}:${device?.nativeResumeGeneration ?? 0}`} /> : null;
}

export default function ServiceDesk() {
  return <RequireAuth><StaffDeskRoute /></RequireAuth>;
}
