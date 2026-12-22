import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, ScrollView, Text, View } from 'react-native';
import { useIsFocused } from 'expo-router';
import {
  changeCreditJournal, creditJournalExport, getCreditJournal, type CreditBureau, type CreditJournal, type JournalChange,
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
import { saveTextFile } from '../lib/saveFile';
import { useDismiss } from '../lib/useDismiss';

function CreditWorkspace({ viewer }: { viewer: string }) {
  const { client } = useAuth();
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

  const reload = useCallback(async () => {
    const request = ++generation.current;
    setLoadError(false);
    setReviewError('');
    try {
      const data = await getCreditJournal(client, viewer);
      if (active.current && generation.current === request) setJournal(data);
    } catch {
      if (active.current && generation.current === request) { setJournal(null); setLoadError(true); }
    }
  }, [client, viewer]);

  useLayoutEffect(() => {
    active.current = true;
    void reload();
    return () => { active.current = false; generation.current++; };
  }, [reload]);

  async function run(change: JournalChange | null) {
    if (!journal || !active.current || writing.current) throw new Error('Please wait for the previous change.');
    writing.current = true;
    setBusy(true);
    setNotice('');
    setReviewError('');
    try {
      if (change) {
        await changeCreditJournal(client, journal, change);
        if (active.current) {
          setNotice(change.action === 'remove' ? 'Score removed.' : change.action === 'save' ? 'Score saved.' :
            change.reviewed ? 'Review date saved.' : 'Review date cleared.');
          await reload();
        }
      } else {
        const current = await getCreditJournal(client, viewer);
        if (creditJournalExport(journal) !== creditJournalExport(current)) {
          if (active.current) setJournal(current);
          throw new Error('Your history changed. Check the updated entries and export again.');
        }
        if (!active.current) return;
        await saveTextFile('mintea-credit-history.json', creditJournalExport(current), 'application/json', () => active.current);
      }
    } finally {
      writing.current = false;
      if (active.current) setBusy(false);
    }
  }

  const review = (bureau: CreditBureau, reviewed: boolean) => {
    void run({ action: 'review', bureau, reviewed }).catch(() => {
      if (active.current) setReviewError('Couldn’t confirm that date. Refresh Credit to check your records.');
    });
  };

  return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Credit center" subtitle="Private to you" onClose={dismiss} closeDisabled={busy}
        action={{ label: 'Refresh', disabled: busy, onPress: () => { setNotice(''); void reload(); } }} />
      <ScrollView keyboardShouldPersistTaps="handled" contentContainerClassName="gap-4 p-4 pb-20 sm:p-6">
        {notice ? <Text accessibilityRole="alert" className="text-sm font-medium text-mint-800 dark:text-mint-300">{notice}</Text> : null}
        <View className={twoColumns ? 'flex-row items-start gap-5' : 'gap-4'}>
          <View className={twoColumns ? 'min-w-0 flex-[1.35] gap-4' : 'gap-4'}>
            {journal ? <CreditScores journal={journal} busy={busy} commit={run} download={() => run(null)} />
              : loadError ? <ErrorNotice message="Your score history couldn’t load. The official report links are still available." onRetry={() => void reload()} />
              : <Loading label="Opening your credit history…" />}
            <CreditReportSession viewer={viewer} />
          </View>
          <View className={twoColumns ? 'min-w-0 flex-1' : ''}>
            <CreditReports journal={journal} changeReview={review} busy={busy} error={reviewError} />
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

function CreditAccess() {
  const focused = useIsFocused();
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
    ? <CreditWorkspace viewer={queryViewer} key={queryViewer + ':' + (device?.nativeResumeGeneration ?? 0)} /> : null;
}

export default function Credit() {
  return <RequireAuth><CreditAccess /></RequireAuth>;
}
