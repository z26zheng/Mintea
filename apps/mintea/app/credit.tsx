import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AccessibilityInfo, AppState, Platform, ScrollView, Text, View } from 'react-native';
import { onlineManager, useQuery } from '@tanstack/react-query';
import { useIsFocused, useNavigation } from 'expo-router';
import {
  changeCreditJournal, CreditJournalError, creditJournalExport, fetchProfile, getCreditJournal, profileQuery, tryToIsoDateInTimeZone, type CreditBureau,
  type CreditJournal, type JournalChange,
} from '@mintea/core';
import { CardPaymentWhatIf } from '../components/accounts/CardPaymentWhatIf';
import { CardActivityPlanner, type CardActivityDraft, type CardActivityDraftState } from '../components/cardSchedules/CardActivityPlanner';
import { CreditReportSession } from '../components/credit/CreditReportSession';
import { CreditReports } from '../components/credit/CreditReports';
import { CreditScoreHelp, CreditScores } from '../components/credit/CreditScores';
import { createCreditDraft, type CreditManualDraft } from '../components/credit/creditDraft';
import { RequireAuth } from '../components/RequireAuth';
import { Button, ErrorNotice, Loading, ModalHeader, Screen } from '../components/ui';
import { useAccountAccess } from '../lib/accountAccessBoundary';
import { useAuth } from '../lib/auth';
import { useBreakpoint } from '../lib/breakpoints';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';
import { watchBrowserFileHandoff } from '../lib/fileHandoff';
import { withQueryDeadline, withRequestDeadline } from '../lib/requestDeadline';
import { saveTextFile } from '../lib/saveFile';
import { useDismiss } from '../lib/useDismiss';
import { reportingProfileRefresh } from '../lib/useReportingDate';

type CreditNavigation = { y: number; expanded: CreditBureau | null; choice: string; limit: number };
type ReportingDayCheck = { zone: string; day: string; startedAt: number };

const REPORTING_DAY_RETRY_MS = 5 * 60_000;

function needsReportingDayCheck(last: ReportingDayCheck | null, zone: string, day: string, serverDay: string) {
  return day !== serverDay && (last?.zone !== zone || last.day !== day ||
    performance.now() - last.startedAt >= REPORTING_DAY_RETRY_MS);
}

function creditScene(scope: object, generation = 0) {
  const navigation: CreditNavigation = { y: 0, expanded: null, choice: '', limit: 8 };
  return { scope, generation, navigation, draft: createCreditDraft() };
}

function isCreditForeground() {
  return Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible'
    : AppState.currentState === 'active';
}

function CreditWorkspace({ viewer, navigation, helpTarget, draft, calendarDraft, calendarVisit }: {
  viewer: string; navigation: CreditNavigation; helpTarget: React.RefObject<View | null>;
  draft: ReturnType<typeof createCreditDraft>;
  calendarDraft: CardActivityDraftState;
  calendarVisit: React.RefObject<number>;
}) {
  const { client, isCurrentSession } = useAuth();
  const access = useAccountAccess();
  const route = useNavigation();
  const device = useDeviceLock();
  const dismiss = useDismiss('/(tabs)/accounts');
  const { width, fontScale } = useBreakpoint();
  const twoColumns = width / Math.max(1, fontScale) >= 930;
  const [journal, setJournal] = useState<CreditJournal | null>(null);
  const [restored, setRestored] = useState<CreditManualDraft | null>(null);
  const [readState, setReadState] = useState<'loading' | 'ready' | 'stale' | 'unavailable'>('loading');
  const [reading, setReading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState('');
  const active = useRef(false);
  const ready = useRef(false);
  const pendingRead = useRef<AbortController>(null);
  const lastDayCheck = useRef<ReportingDayCheck | null>(null);
  const reportingCalendar = useRef<{ zone: string; profileUpdatedAt: number } | null>(null);
  const refreshAfterProfile = useRef(false);
  const pendingWrite = useRef<AbortController>(null);
  const handedOffExport = useRef<AbortController>(null);
  const currentSession = useRef(isCurrentSession);
  const scroll = useRef<ScrollView>(null);
  const content = useRef<View>(null);
  const reportHeading = useRef<Text>(null);
  const restoreY = useRef(navigation.y);
  // This workspace is mounted only while focused and visible.
  const profile = useQuery({ ...profileQuery(client), ...reportingProfileRefresh(true), refetchOnMount: 'always', retry: false,
    queryFn: ({ signal }) => withQueryDeadline(signal, (current) => fetchProfile(client, current), 'Couldn’t verify your reporting time zone.'),
  });
  const zone = profile.data?.id === viewer ? profile.data.timezone : null;
  const deviceDay = zone && tryToIsoDateInTimeZone(new Date(), zone);
  const verifiedZone = zone && deviceDay && profile.isSuccess && !profile.isFetching &&
    !profile.isPaused && !profile.isStale && !profile.isPlaceholderData ? zone : null;
  const profileUpdatedAt = profile.dataUpdatedAt;
  useLayoutEffect(() => {
    reportingCalendar.current = verifiedZone ? { zone: verifiedZone, profileUpdatedAt } : null;
    const obsolete = pendingRead.current;
    if (obsolete) {
      pendingRead.current = null;
      obsolete.abort();
      lastDayCheck.current = null;
      setReading(false);
    }
  }, [profileUpdatedAt, verifiedZone]);
  useLayoutEffect(() => { currentSession.current = isCurrentSession; }, [isCurrentSession]);
  const isCurrent = useCallback(() => active.current && currentSession.current(), []);
  function prepareCalendarHandoff() {
    // A pending file must still belong to this visit after waiting to open it.
    const visit = calendarVisit.current;
    const resume = device?.getSnapshot().nativeResumeGeneration;
    return () => {
      const lock = device?.getSnapshot();
      return calendarVisit.current === visit && isCurrent() && route.isFocused() && isCreditForeground() &&
        (!lock || (lock.appState === 'active' && lock.nativeResumeGeneration === resume &&
          !deviceLockCoversSession(lock, viewer)));
    };
  }
  const reveal = useCallback((element: Text | null, focus = false) => {
    if (Platform.OS === 'web' || !element || !content.current) return;
    element.measureLayout(content.current, (_left, top) => {
      if (!isCurrent()) return;
      scroll.current?.scrollTo({ y: Math.max(0, top), animated: false });
      if (focus) AccessibilityInfo.sendAccessibilityEvent(element, 'focus');
    });
  }, [isCurrent]);

  function jumpToReports() {
    const heading = reportHeading.current;
    if (!heading || !isCurrent()) return;
    if (Platform.OS === 'web') {
      const target = heading as unknown as HTMLElement;
      target.focus({ preventScroll: true });
      target.scrollIntoView({ block: 'start', behavior: 'instant' });
    } else {
      reveal(heading, true);
    }
  }

  const acceptJournal = useCallback((latest: CreditJournal) => {
    ready.current = true;
    setJournal(latest);
    setReadState('ready');
  }, []);

  const markReadFailure = useCallback((transient: boolean) => {
    draft.clear();
    setRestored(null);
    ready.current = false;
    if (!transient) setJournal(null);
    setReadState(transient ? 'stale' : 'unavailable');
  }, [draft]);

  const reload = useCallback(async (rechecking = false) => {
    const calendar = reportingCalendar.current;
    if (!isCurrent() || !calendar || pendingRead.current) return null;
    const day = tryToIsoDateInTimeZone(new Date(), calendar.zone);
    if (day) lastDayCheck.current = { zone: calendar.zone, day, startedAt: performance.now() };
    const controller = new AbortController();
    const restore = draft.prepareRestore();
    pendingRead.current = controller;
    ready.current = false;
    setReading(true);
    try {
      if (!onlineManager.isOnline()) throw new CreditJournalError('transient', 'Reconnect to check your credit history.');
      const data = await withRequestDeadline((signal) => getCreditJournal(client, viewer, signal),
        'Couldn’t check your latest history. Try again.', 12_000, controller);
      if (!isCurrent() || pendingRead.current !== controller || reportingCalendar.current !== calendar) return null;
      const resumed = restore?.(data);
      if (resumed) setRestored(resumed);
      acceptJournal(data);
      return data;
    } catch (problem) {
      if (!isCurrent() || pendingRead.current !== controller) return null;
      // Only a transport failure or a local timeout can leave the last verified
      // snapshot visible. Permission failures and unverified data clear it.
      const transient = problem instanceof CreditJournalError ? problem.kind === 'transient' : controller.signal.aborted;
      markReadFailure(transient);
      if (rechecking && transient) throw new Error('Couldn’t check your latest history. Try again.');
      return null;
    } finally {
      if (pendingRead.current === controller) {
        pendingRead.current = null;
        if (isCurrent()) setReading(false);
      }
    }
  }, [acceptJournal, client, draft, isCurrent, markReadFailure, viewer]);

  useLayoutEffect(() => {
    active.current = true;
    setJournal(null);
    setRestored(null);
    setReadState('loading');
    setBusy(false);
    void reload();
    return () => {
      active.current = false;
      ready.current = false;
      pendingRead.current?.abort();
      if (pendingWrite.current !== handedOffExport.current) pendingWrite.current?.abort();
      handedOffExport.current = null;
      pendingRead.current = null;
      pendingWrite.current = null;
    };
  }, [reload]);

  useEffect(() => {
    if (!verifiedZone || reading || busy) return;
    if (refreshAfterProfile.current || readState === 'loading' || (readState === 'ready' && !ready.current)) {
      refreshAfterProfile.current = false;
      void reload();
      return;
    }
    if (!journal || readState !== 'ready') return;
    // A changed profile can cross midnight without the local clock moving.
    // The server can also cross midnight later than the device. Recheck a
    // persistent difference at a bounded rate while keeping the editor open.
    function checkDay() {
      if (!verifiedZone || !journal || !isCurrent() || pendingWrite.current || pendingRead.current) return;
      const day = tryToIsoDateInTimeZone(new Date(), verifiedZone);
      if (day && needsReportingDayCheck(lastDayCheck.current, verifiedZone, day, journal.today)) void reload();
    }
    checkDay();
    const timer = setInterval(checkDay, 30_000);
    return () => clearInterval(timer);
  }, [busy, isCurrent, journal, reading, readState, reload, verifiedZone]);

  useLayoutEffect(() => {
    if (!journal || restoreY.current <= 0) return;
    const frame = requestAnimationFrame(() => {
      scroll.current?.scrollTo({ y: restoreY.current, animated: false });
      restoreY.current = 0;
    });
    return () => cancelAnimationFrame(frame);
  }, [journal]);

  async function checkLatest() {
    if (!isCurrent() || pendingWrite.current || pendingRead.current) return null;
    if (!reportingCalendar.current) {
      void profile.refetch();
      throw new Error('Couldn’t verify your reporting time zone. Try checking again.');
    }
    const controller = new AbortController();
    pendingWrite.current = controller;
    setBusy(true);
    try {
      return await reload(true);
    } finally {
      if (pendingWrite.current === controller) {
        pendingWrite.current = null;
        if (isCurrent()) setBusy(false);
      }
    }
  }

  async function run(change: JournalChange | null, usesToday?: true) {
    const calendar = reportingCalendar.current;
    if (!journal || !calendar || !isCurrent() || !isCurrentSession() || !ready.current || pendingWrite.current || pendingRead.current) {
      throw new Error('Check your latest credit history before continuing.');
    }
    const selectedDate = change?.action === 'save' ? change.input.asOf : change?.action === 'review' ? change.date : null;
    let keepDateDraft = false;
    draft.clear();
    setRestored(null);
    if (!onlineManager.isOnline()) {
      markReadFailure(true);
      throw new Error('Reconnect and check your latest credit history before continuing.');
    }
    const controller = new AbortController();
    pendingWrite.current = controller;
    // Keep the starting session's check even if a later render has installed
    // another session callback while this operation is waiting for a reply.
    const stillWorking = () => isCurrent() && isCurrentSession() && pendingWrite.current === controller;
    setBusy(true);
    setNotice('');
    let stopWatchingBrowser: (() => void) | undefined;
    try {
      if (change) {
        let checkedJournal = journal;
        if (usesToday && selectedDate) {
          // The device clock only schedules refreshes. Today's date comes from
          // the server, including during the background retry interval.
          const latest = await reload(true);
          if (!latest || !stillWorking() || reportingCalendar.current !== calendar) {
            throw new Error('Couldn’t check today’s date. Review the selected date and try again.');
          }
          if (latest.today !== selectedDate) {
            keepDateDraft = true;
            throw new Error('Today’s date changed. Select Today again or choose the date you want to save.');
          }
          checkedJournal = latest;
        }
        try {
          await withRequestDeadline((signal) => changeCreditJournal(client, checkedJournal, change, signal),
            'Couldn’t confirm the change. Check your latest history before trying again.', 15_000, controller);
        } catch (problem) {
          if (stillWorking()) markReadFailure(!(problem instanceof CreditJournalError && problem.kind === 'unavailable'));
          throw problem instanceof CreditJournalError ? problem : new Error('Couldn’t confirm the change. Check your latest history before trying again.');
        }
        if (stillWorking()) {
          ready.current = false;
          setNotice(change.action === 'remove' ? 'Score removed.' : change.action === 'save' ? 'Score saved.' :
            change.date === null ? 'Review date cleared.' : 'Review date saved.');
          await reload();
        }
      } else {
        if (Platform.OS === 'web') stopWatchingBrowser = watchBrowserFileHandoff(controller);
        const contents = creditJournalExport(journal);
        const resumeGeneration = device?.getSnapshot().nativeResumeGeneration;
        // Refocusing after a failed live check must never revive a file
        // whose final verification was skipped while this screen was hidden.
        let retired = false;
        const canExport = () => {
          if (retired || controller.signal.aborted) return false;
          const lock = device?.getSnapshot();
          retired = reportingCalendar.current !== calendar || !stillWorking() || !isCreditForeground() || !route.isFocused() || Boolean(lock &&
            (lock.appState !== 'active' || lock.nativeResumeGeneration !== resumeGeneration ||
              deviceLockCoversSession(lock, viewer)));
          return !retired;
        };
        const exported = await saveTextFile('mintea-credit-history.json', contents, 'application/json', canExport, async (signal) => {
          if (signal.aborted || !canExport()) return;
          let current: CreditJournal;
          try {
            current = await getCreditJournal(client, viewer, signal);
          } catch (problem) {
            if (!signal.aborted && stillWorking()) markReadFailure(problem instanceof CreditJournalError && problem.kind === 'transient');
            throw new Error('Couldn’t verify your latest credit history. Refresh and try again.');
          }
          if (signal.aborted || !canExport()) return;
          if (contents !== creditJournalExport(current)) {
            acceptJournal(current);
            throw new Error('Your history changed. Check the updated entries and export again.');
          }
        }, { signal: controller.signal, timeoutMs: 15_000, onHandoff() {
          stopWatchingBrowser?.();
          handedOffExport.current = controller;
        } });
        if (!exported && stillWorking() && reportingCalendar.current !== calendar) {
          throw new Error('Your reporting time zone was rechecked during export. Try again.');
        }
      }
    } finally {
      stopWatchingBrowser?.();
      if (handedOffExport.current === controller) handedOffExport.current = null;
      if (pendingWrite.current === controller) {
        pendingWrite.current = null;
        if (isCurrent()) {
          setBusy(false);
          if (keepDateDraft && change?.action === 'save') {
            const { bureau, model, score, asOf } = change.input;
            const original = change.original && { id: change.original.id, revision: change.original.revision };
            rememberDraft({ kind: 'score', original, fields: { bureau, model, score: String(score), date: asOf, usesToday: true } });
          } else if (keepDateDraft && change?.action === 'review' && change.date) {
            rememberDraft({ kind: 'review', bureau: change.bureau, date: change.date, revision: change.expectedRevision, usesToday: true });
          }
        }
      }
    }
  }

  function refresh() {
    if (!isCurrent() || pendingWrite.current || pendingRead.current) return;
    setNotice('');
    if (!reportingCalendar.current) {
      refreshAfterProfile.current = true;
      void profile.refetch();
      return;
    }
    void reload();
  }

  function rememberDraft(value: CreditManualDraft | null) {
    if (Platform.OS !== 'web' || !isCreditForeground() || !route.isFocused() || !isCurrent()) return;
    setRestored(null);
    if (!value) { draft.clear(); return; }
    const verified = access?.monitor.getSnapshot();
    if (readState === 'ready' && !pendingWrite.current && access?.managed &&
        verified?.status === 'ready' && verified.revision === access.revision) {
      draft.remember(value, access.monitor, verified.revision);
    } else draft.clear();
  }

  const dayNeedsCheck = !!(journal && verifiedZone && deviceDay &&
    needsReportingDayCheck(lastDayCheck.current, verifiedZone, deviceDay, journal.today));
  const refreshNeeded = !verifiedZone || dayNeedsCheck || reading || readState === 'stale'
    ? { pending: reading || profile.isFetching, retry: refresh } : null;
  return (
    <Screen maxWidth="5xl">
      <ModalHeader title="Credit center" subtitle="Private to you" onClose={dismiss} closeDisabled={busy}
        action={{ label: 'Refresh saved history', disabled: busy || reading || profile.isFetching, onPress: refresh }} />
      <ScrollView ref={scroll} keyboardShouldPersistTaps="handled" scrollEventThrottle={48}
        onScroll={event => { if (!restoreY.current && active.current) navigation.y = Math.max(0, event.nativeEvent.contentOffset.y); }}
        contentContainerClassName="gap-4 p-4 pb-20 sm:p-6">
        {notice ? <Text accessibilityRole="alert" className="text-sm font-medium text-mint-800 dark:text-mint-300">{notice}</Text> : null}
        {/* Keep the return target mounted even while the private journal reloads. */}
        <View className="flex-row flex-wrap items-center justify-between gap-x-2">
          <CreditScoreHelp target={helpTarget} />
          {!twoColumns ? <Button label="Free reports and disputes" className="!px-2" variant="ghost" onPress={jumpToReports} /> : null}
        </View>
        {journal && readState === 'stale' ? <ErrorNotice message="Showing your last checked history. Refresh before changing or exporting your saved history."
          onRetry={!busy && !reading ? refresh : undefined} /> : null}
        {!verifiedZone && !profile.isFetching && !profile.isPending ? <ErrorNotice message="Couldn’t verify your reporting time zone. Refresh before changing or exporting your saved history."
          onRetry={!busy && !reading ? refresh : undefined} /> : null}
        <View ref={content} collapsable={false} className={twoColumns ? 'flex-row items-start gap-5' : 'gap-4'}>
          <View className={twoColumns ? 'min-w-0 flex-[1.35] gap-4' : 'gap-4'}>
            {journal ? <CreditScores journal={journal} navigation={navigation} busy={busy} commit={run} download={() => run(null)} checkLatest={checkLatest}
                restored={restored?.kind === 'score' ? restored : undefined} rememberDraft={rememberDraft}
                refreshNeeded={refreshNeeded} />
              : readState !== 'loading' && !reading
                ? <ErrorNotice message="Your score history couldn’t load. The score guide and official report links are still available." onRetry={refresh} />
                : verifiedZone || profile.isFetching || profile.isPending ? <Loading label="Opening your credit history…" /> : null}
            <CardPaymentWhatIf key={viewer} />
            <CardActivityPlanner draftState={calendarDraft} prepareHandoff={prepareCalendarHandoff} />
          </View>
          <View className={twoColumns ? 'min-w-0 flex-1 gap-4' : 'gap-4'}>
            <CreditReports key={journal ? 'private' : 'public'} journal={journal} navigation={navigation} commit={run} checkLatest={checkLatest} busy={busy}
              restored={restored?.kind === 'review' ? restored : undefined} rememberDraft={rememberDraft}
              heading={reportHeading} refreshNeeded={refreshNeeded} />
            <CreditReportSession viewer={viewer} reveal={reveal} />
          </View>
        </View>
      </ScrollView>
    </Screen>
  );
}

function CreditAccess() {
  const focused = useIsFocused();
  const route = useNavigation();
  const helpTarget = useRef<View>(null);
  const { isCurrentSession, queryViewer, retainingSession, session, sessionScope } = useAuth();
  const [scene, setScene] = useState(() => creditScene(sessionScope));
  // The Credit workspace is remounted after backgrounding, including when an OS share target opens.
  const calendarDraft = useState<CardActivityDraft | null>(null);
  const [calendar, setCalendar] = calendarDraft;
  const calendarVisit = useRef(0);
  const device = useDeviceLock();
  const access = useAccountAccess();
  const monitor = access?.managed ? access.monitor : undefined;
  const [foreground, setForeground] = useState(isCreditForeground);
  const [tabGeneration, setTabGeneration] = useState(0);
  const { draft } = scene;
  useLayoutEffect(() => {
    const discard = () => {
      calendarVisit.current++;
      draft.clear();
      setCalendar(null);
    };
    const blur = route.addListener('blur', discard);
    if (Platform.OS !== 'web' || typeof document === 'undefined') return blur;
    const visibility = () => {
      const visible = isCreditForeground();
      if (!visible) {
        setTabGeneration((generation) => generation + 1);
        const revision = monitor?.getSnapshot().revision;
        const unlocked = () => {
          const lock = device?.getSnapshot();
          return !lock || (lock.appState === 'active' && !deviceLockCoversSession(lock, queryViewer ?? null));
        };
        const current = () => route.isFocused() && isCurrentSession() && unlocked() &&
          monitor?.getSnapshot().status === 'ready' && monitor.getSnapshot().revision === revision;
        if (monitor && revision !== undefined && queryViewer === session?.user.id && !retainingSession && current()) {
          draft.hold(monitor, revision, () => isCreditForeground() && current(), (discard) => {
            const stop = monitor.subscribe(() => {
              const next = monitor.getSnapshot();
              if (next.revision !== revision || next.status === 'unavailable') discard();
            });
            const blur = route.addListener('blur', discard);
            window.addEventListener('pagehide', discard);
            return () => { stop(); blur(); window.removeEventListener('pagehide', discard); };
          });
        } else draft.clear();
      }
      setForeground(visible);
    };
    // Capture the last verified revision before the account boundary pauses on hide.
    document.addEventListener('visibilitychange', visibility, true);
    setForeground(isCreditForeground());
    window.addEventListener('pagehide', discard);
    return () => {
      blur();
      document.removeEventListener('visibilitychange', visibility, true);
      window.removeEventListener('pagehide', discard);
    };
  }, [device, draft, isCurrentSession, monitor, queryViewer, retainingSession, route, session?.user.id, setCalendar]);

  useEffect(() => {
    if (Platform.OS === 'web') return;
    const listener = AppState.addEventListener('change', state => setForeground(state === 'active'));
    setForeground(AppState.currentState === 'active');
    return () => listener.remove();
  }, []);
  if (scene.scope !== sessionScope) {
    draft.clear();
    setCalendar(null);
    setScene(creditScene(sessionScope, scene.generation + 1));
    return null;
  }
  if (!focused && calendar) setCalendar(null);
  const locked = device && (device.appState !== 'active' || deviceLockCoversSession(device, session?.user.id ?? null));
  if (!focused || locked || retainingSession || !queryViewer || queryViewer !== session?.user.id || !isCurrentSession() ||
      access?.status === 'unavailable') draft.clear();
  return focused && foreground && !locked && queryViewer && !retainingSession && queryViewer === session?.user.id && isCurrentSession()
    ? <CreditWorkspace viewer={queryViewer} navigation={scene.navigation} helpTarget={helpTarget} draft={draft}
      calendarDraft={calendarDraft} calendarVisit={calendarVisit}
      key={`${scene.generation}:${tabGeneration}:${device?.nativeResumeGeneration ?? 0}`} /> : null;
}

export default function Credit() {
  const { session } = useAuth();
  return <RequireAuth><CreditAccess key={session?.user.id} /></RequireAuth>;
}
