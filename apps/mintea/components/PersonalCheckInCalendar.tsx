import { useCallback, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Text, View } from 'react-native';
import { useNavigation } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { formatFullDate, todayIso } from '@mintea/core';

import {
  creditCheckInTitle as personalCheckInTitle, personalCheckInCalendar,
  firstCheckInDay, isFutureCheckInDay, monthlyImportCheckInDays, nextMonthCheckInDay,
} from '../lib/creditCheckInCalendar';
import { useDeviceLock } from '../lib/deviceLock';
import { deviceLockCoversSession } from '../lib/deviceLockState';
import { watchBrowserFileHandoff } from '../lib/fileHandoff';
import { canSaveFiles, saveTextFile } from '../lib/saveFile';
import { inlineEscape, useInlineFocus } from '../lib/useInlineFocus';
import { DateInput } from './DateInput';
import { Button, ErrorNotice, SegmentedControl } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const filename = 'mintea-personal-check-in.ics';
type Frequency = 'once' | 'monthly';
type Draft = { day: string; frequency: Frequency } &
  ({ step: 'date' } | { step: 'review'; days: string[]; contents: string });
type Preparation = { controller: AbortController; started: boolean; resumeGeneration: number | undefined };
const frequencies: { value: Frequency; label: string }[] = [
  { value: 'once', label: 'One time' }, { value: 'monthly', label: 'Monthly for 6 months' },
];
const monthlyRangeError = 'Choose an earlier date so all six check-ins fit on the calendar.';

export function PersonalCheckInCalendar({ viewer, sessionScope, isCurrentSession, purpose = 'bill', disabled = false }: {
  viewer: string | null;
  sessionScope?: object | undefined;
  isCurrentSession?: (() => boolean) | undefined;
  purpose?: 'bill' | 'statement';
  disabled?: boolean;
}) {
  const navigation = useNavigation();
  const device = useDeviceLock();
  const [draft, setDraft] = useState<Draft | null>(null);
  const [saveStage, setSaveStage] = useState<'preparing' | 'handoff' | null>(null);
  const [feedback, setFeedback] = useState('');
  const [error, setError] = useState('');
  const currentDraft = useRef<Draft | null>(null);
  const access = useRef({ viewer, sessionScope, disabled });
  const mounted = useRef(false);
  const preparation = useRef<Preparation | null>(null);
  const focus = useInlineFocus<'trigger' | 'date' | 'review'>();
  const cancelFocus = focus.cancel;

  const show = useCallback((next: Draft | null) => {
    currentDraft.current = next;
    setDraft(next);
    setFeedback('');
    setError('');
  }, []);

  const retire = useCallback(() => {
    const current = preparation.current;
    if (!current || current.started) return;
    preparation.current = null;
    current.controller.abort();
    if (mounted.current) setSaveStage(null);
  }, []);

  useLayoutEffect(() => {
    mounted.current = true;
    // A hidden account workspace disconnects layout effects but keeps
    // state. The old operation no longer owns this review on return.
    setSaveStage(null);
    return () => {
      mounted.current = false;
      retire();
      cancelFocus();
      preparation.current = null;
    };
  }, [cancelFocus, retire]);

  useLayoutEffect(() => {
    const stop = navigation.addListener('blur', () => { retire(); cancelFocus(); show(null); });
    const appState = Platform.OS === 'web' ? null : AppState.addEventListener('change', (state) => {
      if (state !== 'active') retire();
    });
    return () => {
      stop();
      appState?.remove();
    };
  }, [cancelFocus, navigation, retire, show]);

  useLayoutEffect(() => {
    const changed = access.current.sessionScope !== sessionScope || access.current.viewer !== viewer;
    access.current = { viewer, sessionScope, disabled };
    if (changed || disabled) {
      retire();
      cancelFocus();
      show(null);
    } else if (preparation.current && device && (device.appState !== 'active' || deviceLockCoversSession(device, viewer) ||
        device.nativeResumeGeneration !== preparation.current.resumeGeneration)) retire();
  }, [cancelFocus, device, disabled, retire, sessionScope, show, viewer]);

  const today = todayIso();
  const earliest = firstCheckInDay(today);
  const valid = !!draft && isFutureCheckInDay(draft.day, today);
  const saving = saveStage !== null;
  const nextImport = purpose === 'statement';
  const monthly = nextImport && draft?.frequency === 'monthly';
  const monthlyOutOfRange = draft?.step === 'date' && monthly && valid && !monthlyImportCheckInDays(draft.day);

  function canPresent(lock = device?.getSnapshot()) {
    const foreground = Platform.OS === 'web'
      ? typeof document !== 'undefined' && document.visibilityState === 'visible'
      : AppState.currentState === 'active';
    return mounted.current && !access.current.disabled && access.current.sessionScope === sessionScope && access.current.viewer === viewer &&
      foreground && navigation.isFocused() && (isCurrentSession?.() ?? true) &&
      (!lock || (lock.appState === 'active' && !deviceLockCoversSession(lock, viewer)));
  }

  function close() {
    if (currentDraft.current !== draft || preparation.current?.started) return;
    retire();
    focus.request('trigger');
    show(null);
  }

  function review() {
    if (draft?.step !== 'date' || currentDraft.current !== draft || !canPresent()) return;
    const latestDay = todayIso();
    if (!isFutureCheckInDay(draft.day, latestDay)) {
      setError('Choose a future date in YYYY-MM-DD format.');
      return;
    }
    const days = monthly ? monthlyImportCheckInDays(draft.day) : [draft.day];
    if (!days) {
      setError(monthlyRangeError);
      return;
    }
    try {
      // Each reviewed event keeps its calendar identity across file handoffs.
      const contents = personalCheckInCalendar(days.map((day) => ({ day, uid: randomUUID() })), latestDay, new Date());
      focus.request('review');
      show({ ...draft, step: 'review', days, contents });
    } catch {
      setError('Could not prepare the calendar file. Try again.');
    }
  }

  async function save() {
    if (draft?.step !== 'review' || currentDraft.current !== draft || preparation.current || !canPresent()) return;
    if (!isFutureCheckInDay(draft.day, todayIso())) {
      focus.request('date');
      show({ step: 'date', day: draft.day, frequency: draft.frequency });
      setError('Choose a date after today.');
      return;
    }
    const controller = new AbortController();
    const operation: Preparation = { controller, started: false, resumeGeneration: device?.getSnapshot().nativeResumeGeneration };
    preparation.current = operation;
    setSaveStage('preparing');
    setError('');
    setFeedback('');
    controller.signal.addEventListener('abort', retire, { once: true });
    const stopWatching = Platform.OS === 'web' ? watchBrowserFileHandoff(controller) : undefined;
    const current = () => {
      const lock = device?.getSnapshot();
      const ready = preparation.current === operation && !controller.signal.aborted && currentDraft.current === draft &&
        canPresent(lock) && lock?.nativeResumeGeneration === operation.resumeGeneration && isFutureCheckInDay(draft.day, todayIso());
      if (!ready && preparation.current === operation) retire();
      return ready;
    };
    try {
      const prepared = await saveTextFile(filename, draft.contents, 'text/calendar', current, undefined, {
        signal: controller.signal, timeoutMs: 15_000, onHandoff() {
          if (preparation.current !== operation) return;
          operation.started = true;
          setSaveStage('handoff');
          stopWatching?.();
        },
      });
      if (preparation.current !== operation || currentDraft.current !== draft || !canPresent()) return;
      if (prepared && operation.started) {
        const events = monthly ? 'the six check-ins' : 'the event';
        setFeedback(Platform.OS === 'web'
          ? `Download started. Import the file into your calendar to add ${events}.`
          : `If you saved a copy, import it into your calendar to add ${events}.`);
      } else setError('The calendar file wasn’t opened. Review the date and try again.');
    } catch {
      if (preparation.current === operation && currentDraft.current === draft && canPresent()) {
        setError(Platform.OS === 'web'
          ? 'Could not prepare the calendar file. Try again.'
          : 'Could not share the calendar file. Close any open share sheet and try again.');
      }
    } finally {
      controller.signal.removeEventListener('abort', retire);
      stopWatching?.();
      if (preparation.current === operation) {
        preparation.current = null;
        setSaveStage(null);
      }
    }
  }

  if (!canSaveFiles || !earliest) return null;
  return (
    <View className="w-full gap-2">
      <Button ref={focus.target('trigger')} label={nextImport ? 'Plan next import' : 'Plan a calendar follow-up'}
        variant={nextImport ? 'ghost' : 'secondary'} className="self-start" expanded={!!draft} disabled={disabled || !!draft || saving} onPress={() => {
          if (!canPresent() || currentDraft.current || preparation.current) return;
          focus.request('date');
          show({ step: 'date', day: nextImport ? nextMonthCheckInDay(todayIso()) ?? '' : '', frequency: 'once' });
        }} />
      {draft ? <View {...(saveStage === 'handoff' ? {} : inlineEscape(close))}
        className="gap-3 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
        {draft.step === 'date' ? <>
          <Text ref={focus.target('date')} tabIndex={-1} accessibilityRole="header" aria-level={3}
            className="font-semibold text-ink-900 dark:text-ink-50">{nextImport ? 'Choose your next import date' : 'Choose a follow-up date'}</Text>
          <DateInput label={nextImport ? 'Next import date' : 'Follow-up date'} today={today} min={earliest} value={draft.day} returnKeyType="done"
            onSubmitEditing={review} onChange={(day) => { if (currentDraft.current === draft) show({ ...draft, day }); }}
            error={error || (monthlyOutOfRange ? monthlyRangeError
              : draft.day.length === 10 && !valid ? 'Choose a future date in YYYY-MM-DD format.' : undefined)} />
          {nextImport ? <View role="group" accessibilityLabel="Check-in frequency">
            <SegmentedControl options={frequencies} value={draft.frequency} onChange={(frequency) => {
              if (currentDraft.current === draft) show({ ...draft, frequency });
            }} />
          </View> : null}
        </> : <>
          <Text ref={focus.target('review')} tabIndex={-1} accessibilityRole="header" aria-level={3}
            className="font-semibold text-ink-900 dark:text-ink-50">{monthly ? 'Review six calendar check-ins' : 'Review calendar event'}</Text>
          {monthly ? <>
            <Text className={detail}>{`${personalCheckInTitle} · All day`}</Text>
            <View role="list" accessibilityLabel="Check-in dates" className="gap-1">
              {draft.days.map((day) => <View key={day} role="listitem"><Text className={detail}>{formatFullDate(day)}</Text></View>)}
            </View>
            <Text className={detail}>People with access to your calendar can see these generic check-ins. Import one calendar file for these dates to avoid duplicates. Download and import each statement yourself.</Text>
          </> : <>
            <Text className={detail}>{`${personalCheckInTitle} · All day on ${formatFullDate(draft.day)}`}</Text>
            <Text className={detail}>The file contains one event with a generic title. Anyone with access to the destination calendar can see the event. Import it yourself to add the check-in.</Text>
          </>}
          {!valid && !feedback ? <ErrorNotice message="Choose a date after today." /> : null}
          {error ? <ErrorNotice message={error} /> : null}
          {feedback ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{feedback}</Text> : null}
        </>}
        <View className="flex-row flex-wrap gap-2">
          {draft.step === 'date' ? <Button label={monthly ? 'Review check-ins' : 'Review check-in'} disabled={!valid || monthlyOutOfRange} onPress={review} /> : <>
            <Button label={Platform.OS === 'web' ? 'Download calendar file' : 'Save or share calendar file'}
              loading={saving} disabled={saving || !valid} onPress={() => void save()} />
            <Button label={monthly ? 'Change date or frequency' : 'Change date'} variant="ghost" disabled={saving} onPress={() => {
              if (currentDraft.current !== draft || preparation.current) return;
              focus.request('date');
              show({ step: 'date', day: draft.day, frequency: draft.frequency });
            }} />
          </>}
          <Button label={feedback ? 'Done' : nextImport ? 'Cancel check-in' : 'Cancel follow-up'}
            variant="ghost" disabled={saveStage === 'handoff'} onPress={close} />
        </View>
      </View> : null}
    </View>
  );
}
