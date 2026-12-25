import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, ScrollView, Text, View } from 'react-native';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { useIsFocused } from 'expo-router';
import {
  changeCreditJournal, creditJournalExport, getCreditJournal, profileQuery, tryToIsoDateInTimeZone, type CreditBureau, type CreditJournal, type JournalChange,
} from '@mintea/core';
import { CreditReportSession } from '../components/credit/CreditReportSession';
import { CreditReports } from '../components/credit/CreditReports';
import { CreditScores } from '../components/credit/CreditScores';
import { RequireAuth } from '../components/RequireAuth';
import { ErrorNotice, Loading, ModalHeader, Screen } from '../components/ui';
import { useAuth } from '../lib/auth';
import { useBreakpoint } from '../lib/breakpoints';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';
import { withRequestDeadline } from '../lib/requestDeadline';
import { saveTextFile } from '../lib/saveFile';
import { useDismiss } from '../lib/useDismiss';

// Retain only navigation while away. Never keep the journal, a disclosure,
// a code, an open editor or a report outside the protected workspace.
type CreditNavigation = { y: number; expanded: CreditBureau | null; choice: string; limit: number };

function CreditWorkspace({ viewer, navigation }: { viewer: string; navigation: CreditNavigation }) {
  const { client, isCurrentSession } = useAuth();
  const dismiss = useDismiss('/(tabs)/accounts');
  const { width, fontScale } = useBreakpoint();
  const twoColumns = width / Math.max(1, fontScale) >= 930;
  const [journal, setJournal] = useState<CreditJournal | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [reviewError, setReviewError] = useState('');
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef(false);
  const writing = useRef(false);
  const generation = useRef(0);
  const pendingCheck = useRef<AbortController>(null);
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const restoreY = useRef(navigation.y);
  const profile = useQuery(profileQuery(client));
  const zone = profile.data?.id === viewer ? profile.data.timezone : null;
  const reveal = useCallback((element: Text | null) => {
    if (Platform.OS === 'web' || !element || !content.current) return;
    element.measureLayout(content.current, (_left, top) => {
      if (active.current) scroll.current?.scrollTo({ y: Math.max(0, top), animated: false });
    });
  }, []);

  const reload = useCallback(async () => {
    const request = ++generation.current;
    setLoadError(false);
    setReviewError('');
    try {
      const data = await withRequestDeadline((signal) => getCreditJournal(client, viewer, signal),
        'Couldn’t load your credit history. Try again.');
      if (active.current && generation.current === request) setJournal(data);
    } catch {
      if (active.current && generation.current === request) { setJournal(null); setLoadError(true); }
    }
  }, [client, viewer]);

  useLayoutEffect(() => {
    active.current = true;
    void reload();
    return () => {
      active.current = false;
      generation.current++;
      pendingCheck.current?.abort();
    };
  }, [reload]);

  useEffect(() => {
    if (!zone || !journal) return;
    // The server is authoritative. Ask again at a reporting-zone day change,
    // without polling the database or clobbering the date in an open editor.
    let day = tryToIsoDateInTimeZone(new Date(), zone);
    const timer = setInterval(() => {
      const next = tryToIsoDateInTimeZone(new Date(), zone);
      if (!writing.current && next && day !== next) { day = next; void reload(); }
    }, 30000);
    return () => clearInterval(timer);
  }, [journal, zone, reload]);

  useLayoutEffect(() => {
    if (!journal || restoreY.current <= 0) return;
    const frame = requestAnimationFrame(() => {
      scroll.current?.scrollTo({ y: restoreY.current, animated: false });
      restoreY.current = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [journal]);

  async function checkLatest() {
    if (!active.current || writing.current) return null;
    if (!onlineManager.isOnline()) throw new Error('Reconnect to check your credit history.');
    const request = ++generation.current;
    const controller = new AbortController();
    pendingCheck.current = controller;
    writing.current = true;
    setBusy(true);
    try {
      const latest = await withRequestDeadline((signal) => getCreditJournal(client, viewer, signal),
        'Couldn’t check your latest history. Try again.', 12_000, controller);
      if (!active.current || generation.current !== request) return null;
      setJournal(latest);
      return latest;
    } finally {
      pendingCheck.current = null;
      writing.current = false;
      if (active.current) setBusy(false);
    }
  }

  async function run(change: JournalChange | null) {
    if (!journal || !active.current || writing.current) throw new Error('Please wait for the previous change.');
    // A preceding refresh must never replace the open editor with a stale reply.
    generation.current++;
    writing.current = true;
    setBusy(true);
    setNotice('');
    setReviewError('');
    try {
      if (change) {
        await withRequestDeadline((signal) => changeCreditJournal(client, journal, change, signal),
          'Couldn’t confirm the change. Check your latest history before trying again.');
        if (active.current) {
          setNotice(change.action === 'remove' ? 'Score removed.' : change.action === 'save' ? 'Score saved.' :
            change.reviewed ? 'Review date saved.' : 'Review date cleared.');
          await reload();
        }
      } else {
        const contents = creditJournalExport(journal);
        const controller = new AbortController();
        pendingCheck.current = controller;
        const isCurrent = () => active.current && isCurrentSession();
        await saveTextFile('mintea-credit-history.json', contents, 'application/json', isCurrent, async (signal) => {
          const current = await getCreditJournal(client, viewer, signal);
          if (signal.aborted || !isCurrent()) return;
          if (contents !== creditJournalExport(current)) {
            setJournal(current);
            throw new Error('Your history changed. Check the updated entries and export again.');
          }
        }, { signal: controller.signal, timeoutMs: 15_000, onHandoff() {} });
      }
    } finally {
      pendingCheck.current = null;
      writing.current = false;
      if (active.current) setBusy(false);
    }
  }

  const review = (bureau: CreditBureau, reviewed: boolean) => {
    void run({ action: 'review', bureau, reviewed }).catch(() => {
      if (active.current) setReviewError('Couldn’t confirm that date. Refresh Credit to check your records.');
    });
  };

  const reports = <CreditReports journal={journal} navigation={navigation} changeReview={review} busy={busy} error={reviewError} />;
  return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Credit center" subtitle="Private to you" onClose={dismiss} closeDisabled={busy}
        action={{ label: 'Refresh', disabled: busy, onPress: () => { setNotice(''); void reload(); } }} />
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" scrollEventThrottle={48}
        onScroll={event => { if (!restoreY.current && active.current) navigation.y = Math.max(0, event.nativeEvent.contentOffset.y); }}
        contentContainerClassName="gap-4 p-4 pb-20 sm:p-6">
        {notice ? <Text accessibilityRole="alert" className="text-sm font-medium text-mint-800 dark:text-mint-300">{notice}</Text> : null}
        <View ref={content} collapsable={false} className={twoColumns ? 'flex-row items-start gap-5' : 'gap-4'}>
          <View className={twoColumns ? 'min-w-0 flex-[1.35] gap-4' : 'gap-4'}>
            {journal ? <CreditScores journal={journal} navigation={navigation} busy={busy} commit={run} download={() => run(null)} checkLatest={checkLatest}>
                {twoColumns ? null : reports}
              </CreditScores>
              : loadError ? <ErrorNotice message="Your score history couldn’t load. The official report links are still available." onRetry={() => void reload()} />
              : <Loading label="Opening your credit history…" />}
          </View>
          <View className={twoColumns ? 'min-w-0 flex-1 gap-4' : 'gap-4'}>
            {twoColumns || !journal ? reports : null}
            <CreditReportSession viewer={viewer} reveal={reveal} />
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

function CreditAccess() {
  const focused = useIsFocused();
  const [navigation] = useState<CreditNavigation>(() => ({ y: 0, expanded: null, choice: '', limit: 8 }));
  const { queryViewer, retainingSession, session } = useAuth();
  const device = useDeviceLock();
  const [foreground, setForeground] = useState(() => Platform.OS === 'web'
    ? typeof document !== 'undefined' && document.visibilityState === 'visible' : AppState.currentState === 'active');
  useEffect(() => {
    if (Platform.OS === 'web') {
      const visibility = () => setForeground(document.visibilityState === 'visible');
      document.addEventListener('visibilitychange', visibility);
      visibility();
      return () => document.removeEventListener('visibilitychange', visibility);
    }
    const listener = AppState.addEventListener('change', state => setForeground(state === 'active'));
    setForeground(AppState.currentState === 'active');
    return () => listener.remove();
  }, []);
  const locked = device && (device.appState !== 'active' || deviceLockCoversSession(device, session?.user.id ?? null));
  return focused && foreground && !locked && queryViewer && !retainingSession && queryViewer === session?.user.id
    ? <CreditWorkspace viewer={queryViewer} navigation={navigation} key={queryViewer + ':' + (device?.nativeResumeGeneration ?? 0)} /> : null;
}

export default function Credit() {
  const { session } = useAuth();
  return <RequireAuth><CreditAccess key={session?.user.id} /></RequireAuth>;
}
