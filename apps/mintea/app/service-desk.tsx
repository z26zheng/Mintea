import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, ScrollView, Text, View, useWindowDimensions } from 'react-native';
import { useIsFocused, useNavigation } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';
import { randomUUID } from 'expo-crypto';
import { formatFullDate } from '@mintea/core';

import { AssistedBillOffer } from '../components/AssistedBillHistory';
import { BudgetDialog } from '../components/budget/BudgetDialog';
import { DialogFocusReturn } from '../components/DialogFocusReturn';
import { RequireAuth } from '../components/RequireAuth';
import { DeskRequestDialog, type DeskTask } from '../components/serviceDesk/DeskRequestDialog';
import { Button, Card, ErrorNotice, IconButton, Loading } from '../components/ui';
import { useAuth } from '../lib/auth';
import {
  DeskActionRejected, deskCanClaim, deskCanPublishQuote, deskCanWork, deskDeadline, deskReasons, handoffSteps,
  isDeskPublication, prepareBillDeskContact, quoteContactRequired, readBillDesk, readBillDeskPublication,
  setBillDeskShift, updateBillDeskCase,
  type DeskAction, type DeskCase, type DeskSnapshot,
} from '../lib/assistedBillDesk';
import { useDismiss } from '../lib/useDismiss';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';
import { withRequestDeadline } from '../lib/requestDeadline';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const publicationUnconfirmed = 'Could not confirm that the result was published. Review the current desk before continuing.';

function utcLabel(timestamp: string) {
  const utc = new Date(timestamp).toISOString();
  return `${formatFullDate(utc.slice(0, 10))} · ${utc.slice(11, 16)} UTC`;
}

type ActiveTask = { task: DeskTask; id: string; revision: number };
type CaseWrite = { kind: 'case'; target: Pick<DeskCase, 'id' | 'revision'>; key: string; command: DeskAction; receiptOnly?: boolean };
type ShiftWrite = { kind: 'shift'; onDuty: boolean; previousEnd: string | null };
type DeskWrite = CaseWrite | ShiftWrite;

// Keep only the dispatched command while the foreground workspace is gone.
// A returning view must verify staff access and the assignment before showing it.
const dispatchedDeskWrites = new WeakMap<object, { staffId: string; write: DeskWrite }>();

function deskForeground() {
  return Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible' : AppState.currentState === 'active';
}

function matchingCase(write: CaseWrite, snapshot: DeskSnapshot, now: number) {
  if (write.receiptOnly) return;
  const claim = write.command.action === 'claim';
  const entry = (claim ? snapshot.queue : snapshot.assigned).find(({ id, revision }) =>
    id === write.target.id && revision === write.target.revision);
  if (!entry || !(claim ? deskCanClaim(entry, snapshot, now) : deskCanWork(entry, snapshot, now))) return;
  const { command } = write;
  if (command.action === 'quote' &&
      (!deskCanPublishQuote(entry) || command.result.expires_on < new Date(now).toISOString().slice(0, 10))) return;
  if (command.action === 'provider_contacted' && entry.contacted) return;
  if (command.action === 'cancellation_steps' && handoffSteps[entry.provider.channel].key !== command.result.next_step) return;
  return entry;
}

function retryLabel(command: DeskAction, item: DeskCase) {
  switch (command.action) {
    case 'claim': return 'Claim request';
    case 'release': return 'Release assignment';
    case 'provider_contacted': return 'Record provider contact';
    case 'quote': return 'Publish verified offer';
    case 'unavailable': return `Publish limitation · ${deskReasons[command.result.reason]}`;
    case 'cancellation_steps': return `Publish cancellation steps · ${handoffSteps[item.provider.channel].label}`;
  }
}

function deskOutcome(write: DeskWrite, snapshot: DeskSnapshot, now: number) {
  if (write.kind === 'shift') {
    const onDuty = deskDeadline(snapshot.available_until, now);
    if (!write.onDuty && !onDuty) return 'This sign-in is off duty.';
    if (write.onDuty && onDuty && snapshot.available_until !== write.previousEnd) return 'This sign-in is on duty with an updated shift.';
    return 'Could not confirm the shift change. Review the current shift before trying again.';
  }
  const assigned = snapshot.assigned.find(({ id }) => id === write.target.id);
  if (write.command.action === 'claim' && assigned) return 'This request is now assigned to you.';
  if (write.command.action === 'provider_contacted' && assigned?.contacted) return 'Provider contact is now recorded.';
  if (write.command.action === 'release' && snapshot.queue.some(({ id, status }) => id === write.target.id && status === 'queued')) {
    return 'This request is back in the queue.';
  }
  return 'This request changed or is no longer available. Review the current desk before continuing.';
}

function DeskRequestCard({ item, busy, claim, task }: {
  item: DeskCase; busy: boolean; claim?: () => void; task?: (value: DeskTask) => void;
}) {
  const kind = item.kind === 'cancel' ? 'Cancellation' : 'Negotiation';
  const request = `${item.provider.name} ${item.provider.market} ${kind.toLowerCase()} request`;
  const resultAction = item.kind === 'cancel' ? 'Post cancellation steps' : 'Enter offer';
  const needsContact = item.kind === 'negotiate' && !deskCanPublishQuote(item);
  return (
    <Card className="gap-3 rounded-2xl p-4">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={heading}>{item.provider.name}</Text>
        <Text className={detail}>{item.provider.market} · {kind} · {item.currency}</Text>
        <Text className={detail}>Owner authorization through {utcLabel(item.expires_at)}</Text>
        {claim ? <Text className={detail}>Received {utcLabel(item.created_at)}</Text> : null}
        {task && item.assigned_until ? <Text className={detail}>Assignment through {utcLabel(item.assigned_until)}</Text> : null}
        {task && item.contacted ? <Text className={detail}>Provider contact recorded for this assignment</Text> : null}
        {task && needsContact ? <Text className={detail}>{quoteContactRequired}</Text> : null}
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
            <Button label={resultAction} accessibilityLabel={`${resultAction} for ${request}`} disabled={busy || needsContact}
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
  const { client, isCurrentSession, mfaStatus, queryViewer, retainingSession, session, sessionScope } = useAuth();
  const staffId = session?.user.id;
  const staffReady = !!staffId && queryViewer === staffId && mfaStatus === 'ready' && !retainingSession;
  const pendingWrite = useCallback(() => {
    const pending = dispatchedDeskWrites.get(sessionScope);
    return pending && pending.staffId === staffId ? pending.write : null;
  }, [sessionScope, staffId]);
  const navigation = useNavigation();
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
  const [recovery, setRecovery] = useState<DeskWrite | null>(pendingWrite);
  const currentTask = useRef(task);
  currentTask.current = task;
  const active = useRef(false);
  const action = useRef<AbortController | null>(null);
  const load = useRef<AbortController | null>(null);
  const intent = useRef<{ body: string; key: string } | null>(null);
  const desk = useRef<DeskSnapshot | null>(null);
  const sessionCheck = useRef(isCurrentSession);
  sessionCheck.current = () => staffReady && isCurrentSession();

  const canUseDesk = useCallback(() => active.current && navigation.isFocused() && deskForeground() && sessionCheck.current(), [navigation]);
  const showSnapshot = useCallback((value: DeskSnapshot | null) => {
    desk.current = value;
    setSnapshot(value);
  }, []);
  const clearRecovery = useCallback((write: DeskWrite) => {
    if (pendingWrite() !== write) return;
    dispatchedDeskWrites.delete(sessionScope);
    setRecovery(null);
  }, [pendingWrite, sessionScope]);

  const refresh = useCallback(async () => {
    if (!staffId || !canUseDesk() || action.current || load.current) return;
    const controller = new AbortController();
    load.current = controller;
    setRefreshing(true);
    const isCurrent = () => load.current === controller && canUseDesk();
    try {
      const state = await withRequestDeadline((signal) => readBillDesk(client, signal),
        'Checking staff access took too long. Try refreshing the desk.', 15_000, controller);
      if (!isCurrent()) return;
      const checkedAt = Date.now();
      showSnapshot(state);
      setLoadError('');
      setNow(checkedAt);
      const pending = pendingWrite();
      if (!pending || (pending.kind === 'case' && matchingCase(pending, state, checkedAt))) return;
      if (pending.kind === 'shift' || !isDeskPublication(pending.command)) {
        clearRecovery(pending);
        setFeedback(deskOutcome(pending, state, checkedAt));
        return;
      }
      if (!state.intake_enabled || !deskDeadline(state.available_until, checkedAt)) {
        clearRecovery(pending);
        setFeedback(publicationUnconfirmed);
        return;
      }
      // Once the original assignment no longer verifies, never show its draft
      // or offer a replay again, even if the receipt lookup is interrupted.
      const receipt = pending.receiptOnly ? pending : { ...pending, receiptOnly: true };
      if (receipt !== pending) {
        dispatchedDeskWrites.set(sessionScope, { staffId, write: receipt });
        setRecovery(receipt);
      }
      const command = pending.command;
      const published = await withRequestDeadline(
        (signal) => readBillDeskPublication(client, pending.target, pending.key, command, signal),
        'Checking the publication took too long. Check again.', 15_000, controller);
      if (!isCurrent() || pendingWrite() !== receipt) return;
      const shiftCurrent = deskDeadline(state.available_until, Date.now());
      // The interrupted write may still commit after this read.
      if (published || !shiftCurrent) clearRecovery(receipt);
      setFeedback(published && shiftCurrent ? 'Result published for the owner.' : publicationUnconfirmed);
    } catch (failure) {
      if (!isCurrent()) return;
      showSnapshot(null);
      const pending = pendingWrite();
      if (pending && failure instanceof DeskActionRejected && (failure.code === '42501' || failure.code === '55000')) {
        clearRecovery(pending);
        setFeedback(failure.code === '55000' ? publicationUnconfirmed : '');
      }
      setLoadError(failure instanceof Error ? failure.message : 'Could not load the service desk.');
    } finally {
      if (load.current === controller) {
        load.current = null;
        if (canUseDesk()) setRefreshing(false);
      }
    }
  }, [canUseDesk, clearRecovery, client, pendingWrite, sessionScope, showSnapshot, staffId]);

  useLayoutEffect(() => {
    active.current = true;
    void refresh();
    const timer = setInterval(() => setNow(Date.now()), 1_000);
    const poll = setInterval(() => void refresh(), 15_000);
    return () => {
      active.current = false;
      const reading = load.current;
      const writing = action.current;
      load.current = action.current = null;
      reading?.abort();
      writing?.abort();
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

  async function run<T>(fn: (signal: AbortSignal) => Promise<T>, write?: DeskWrite, onSuccess?: () => void) {
    const pending = pendingWrite();
    if (!staffId || action.current || !canUseDesk() || (pending && pending !== write)) return;
    const controller = new AbortController();
    action.current = controller;
    const reading = load.current;
    load.current = null;
    reading?.abort();
    setRefreshing(false);
    setBusy(true);
    setActionError('');
    setFeedback('');
    const isCurrent = () => action.current === controller && canUseDesk();
    try {
      const result = await withRequestDeadline((signal) => {
        if (write) dispatchedDeskWrites.set(sessionScope, { staffId, write });
        return fn(signal);
      }, write ? 'Could not confirm this change.'
        : 'Checking contact permission took too long. Try checking again.', 15_000, controller);
      if (!isCurrent()) return;
      if (write) clearRecovery(write);
      onSuccess?.();
      return result;
    } catch (failure) {
      if (!isCurrent()) return;
      if (write && !(failure instanceof DeskActionRejected)) {
        // Losing the reply says nothing about whether the desk changed.
        setRecovery(write);
        showSnapshot(null);
        setTask(null);
      } else {
        if (write) clearRecovery(write);
        if (failure instanceof DeskActionRejected && failure.code !== '22023') {
          showSnapshot(null);
          setTask(null);
        }
        setActionError(failure instanceof Error ? failure.message : 'Could not confirm that action.');
      }
    } finally {
      if (action.current === controller) {
        action.current = null;
        if (canUseDesk()) {
          setBusy(false);
          void refresh();
        }
      }
    }
  }

  function changeShift(onDuty: boolean) {
    if (!desk.current || action.current || pendingWrite() || !canUseDesk()) return;
    const write: ShiftWrite = { kind: 'shift', onDuty, previousEnd: desk.current.available_until };
    setTask(null);
    showSnapshot(null);
    void run((signal) => setBillDeskShift(client, onDuty, signal), write, () => {
      setFeedback(onDuty ? 'Shift updated for this sign-in.' : 'You’re off duty in this sign-in.');
    });
  }

  function submitCase(write: CaseWrite) {
    void run((signal) => updateBillDeskCase(client, write.target, write.key, write.command, signal), write, () => {
      setTask(null);
      showSnapshot(null);
      setFeedback(write.command.action === 'claim' ? 'Request assigned to you.'
        : write.command.action === 'release' ? 'Request returned to the queue.'
          : write.command.action === 'provider_contacted' ? 'Provider contact recorded.' : 'Result published for the owner.');
    });
  }

  function save(entry: DeskCase, command: DeskAction) {
    const state = desk.current;
    if (!state || action.current || pendingWrite() || !canUseDesk()) return;
    const currentTime = Date.now();
    const current = command.action === 'claim' ? deskCanClaim(entry, state, currentTime) : deskCanWork(entry, state, currentTime);
    if (!current) {
      setActionError('This request is no longer available. Refresh the desk.');
      void refresh();
      return;
    }
    if (command.action === 'quote' && !deskCanPublishQuote(entry)) {
      setActionError(quoteContactRequired);
      return;
    }
    const body = JSON.stringify([entry.id, entry.revision, command]);
    if (intent.current?.body !== body) intent.current = { body, key: randomUUID() };
    submitCase({ kind: 'case', target: { id: entry.id, revision: entry.revision }, key: intent.current.key, command });
  }

  const retry = recovery?.kind === 'case' && snapshot ? matchingCase(recovery, snapshot, now) : undefined;
  const receiptRecovery = recovery?.kind === 'case' && recovery.receiptOnly ? recovery : null;
  function leaveRetry(write: CaseWrite) {
    if (!canUseDesk() || pendingWrite() !== write || action.current || load.current) return;
    clearRecovery(write);
    setFeedback('No retry sent. An earlier update may still arrive. Check the desk before acting on this request.');
    void refresh();
  }
  function retryCase(write: CaseWrite) {
    if (pendingWrite() !== write || !desk.current || load.current || !matchingCase(write, desk.current, Date.now())) return;
    submitCase(write);
  }
  function stopChecking(write: CaseWrite) {
    if (!canUseDesk() || pendingWrite() !== write || action.current) return;
    clearRecovery(write);
    const reading = load.current;
    load.current = null;
    reading?.abort();
    setRefreshing(false);
    setFeedback('Stopped checking. The original update may still arrive.');
    void refresh();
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
          {loadError ? <ErrorNotice message={loadError} onRetry={recovery ? undefined : () => void refresh()} /> : null}
          {actionError && !task ? <ErrorNotice message={actionError} onRetry={() => void refresh()} /> : null}
          {feedback ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={heading}>{feedback}</Text> : null}
          {recovery ? (
            <Card className="gap-2 rounded-2xl p-4">
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={heading}>
                {recovery.kind === 'shift' ? 'Could not confirm the shift change.' : 'Could not confirm the request update.'}
              </Text>
              {retry && recovery.kind === 'case' ? (
                <>
                  <Text className={heading}>{retry.provider.name} · {retry.provider.market}</Text>
                  <Text className={detail}>{retryLabel(recovery.command, retry)} · Received {utcLabel(retry.created_at)}</Text>
                  {recovery.command.action === 'quote'
                    ? <AssistedBillOffer quote={{ type: 'quote', ...recovery.command.result }} currency={retry.currency}
                        baseline={null} today={new Date(now).toISOString().slice(0, 10)} />
                    : null}
                  <Text className={detail}>The same request is still available. Retrying sends the same details once more.</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Retry same action" variant="secondary" loading={busy}
                      disabled={refreshing} onPress={() => retryCase(recovery)} />
                    <Button label="Continue without retrying" variant="ghost" disabled={busy || refreshing}
                      onPress={() => leaveRetry(recovery)} />
                  </View>
                </>
              ) : (
                <>
                  <Text className={detail}>{receiptRecovery ? 'Check whether the result was published.' : 'Check the current desk before trying again.'}</Text>
                  <View className="flex-row flex-wrap gap-2">
                    <Button label={receiptRecovery ? 'Check publication' : 'Check desk status'}
                      variant="secondary" loading={refreshing} disabled={busy} onPress={() => void refresh()} />
                    {receiptRecovery ? <Button label="Stop checking" variant="ghost" disabled={busy}
                      onPress={() => stopChecking(receiptRecovery)} /> : null}
                  </View>
                </>
              )}
            </Card>
          ) : null}
          {!snapshot && !loadError ? <Loading label="Checking verified staff access…" /> : null}
          {snapshot ? (
            <Card className={`gap-3 rounded-2xl p-4 ${wide ? 'flex-row items-center justify-between' : ''}`}>
              <View className="min-w-0 shrink gap-1">
                <Text accessibilityRole="header" aria-level={2} accessibilityLiveRegion="polite" aria-live="polite"
                  className={heading}>{snapshot.intake_enabled ? shiftActive ? 'On duty' : 'Off duty in this sign-in' : 'Service paused'}</Text>
                <Text className={detail}>{!snapshot.intake_enabled ? 'Case work resumes when the maintainer enables the service.'
                  : shiftActive && snapshot.available_until ? `Shift ends ${utcLabel(snapshot.available_until)}.`
                    : 'Start a four-hour shift here to handle requests and make intake available. This moves any existing shift to this sign-in.'}</Text>
              </View>
              <View className="flex-row flex-wrap gap-2">
                <Button label={shiftActive ? 'Renew shift' : 'Start shift'} disabled={busy || Boolean(recovery) || !snapshot.intake_enabled} onPress={() => changeShift(true)} />
                {shiftActive ? <Button label="End shift" variant="secondary" disabled={busy || Boolean(recovery)} onPress={() => changeShift(false)} /> : null}
              </View>
            </Card>
          ) : null}
          {working ? (
            <View className={`gap-5 ${wide ? 'flex-row items-start' : ''}`}>
              <View className={`min-w-0 gap-2 ${wide ? 'flex-1' : ''}`}>
                <Text accessibilityRole="header" aria-level={2} className={heading}>Assigned to you</Text>
                {assigned.length ? assigned.map((entry) => <DeskRequestCard key={entry.id} item={entry} busy={busy || Boolean(recovery)}
                  task={(next) => { if (pendingWrite()) return; setActionError(''); setTask({ task: next, id: entry.id, revision: entry.revision }); }} />)
                  : <Text className={detail}>Claim a request when you’re ready to work on it.</Text>}
              </View>
              <View className={`min-w-0 gap-2 ${wide ? 'flex-1' : ''}`}>
                <Text accessibilityRole="header" aria-level={2} className={heading}>Available requests</Text>
                {available.length ? available.map((entry) => <DeskRequestCard key={entry.id} item={entry} busy={busy || Boolean(recovery)} claim={() => save(entry, { action: 'claim' })} />)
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
          save={(command) => { if (currentTask.current === task) save(item, command); }}
          verify={() => desk.current && deskCanWork(item, desk.current, Date.now())
            ? run((signal) => prepareBillDeskContact(client, item, signal))
            : Promise.resolve(undefined)} />
      ) : task ? (
        <BudgetDialog title={loadError ? 'Could not verify this request' : 'Request changed'} close={() => setTask(null)}>
          <Text className={detail}>{loadError ? 'Refresh the desk to verify the assignment and permission before continuing.'
            : 'The assignment or permission changed. Review the latest desk before continuing.'}</Text>
          <Button label="Return to service desk" onPress={() => { setTask(null); setActionError(''); }} />
        </BudgetDialog>
      ) : null}
    </SafeAreaView>
  );
}

function DeskPresence() {
  const [foreground, setForeground] = useState(deskForeground);
  useEffect(() => {
    const update = () => setForeground(deskForeground());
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
  const { isCurrentSession, mfaStatus, queryViewer, retainingSession, session, sessionScope } = useAuth();
  const device = useDeviceLock();
  const [visit, setVisit] = useState({ sessionScope, generation: 0 });
  if (visit.sessionScope !== sessionScope) {
    setVisit({ sessionScope, generation: visit.generation + 1 });
    return null;
  }
  const deviceReady = !device || (device.appState === 'active' && !deviceLockCoversSession(device, session?.user.id ?? null));
  return focused && queryViewer && !retainingSession && deviceReady &&
    queryViewer === session?.user.id && mfaStatus === 'ready' && isCurrentSession()
    ? <DeskPresence key={`${queryViewer}:${visit.generation}:${device?.nativeResumeGeneration ?? 0}`} /> : null;
}

export default function ServiceDesk() {
  return <RequireAuth><StaffDeskRoute /></RequireAuth>;
}
