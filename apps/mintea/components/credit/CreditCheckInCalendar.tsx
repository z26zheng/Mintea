import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { AppState, Platform, Text, View, type TextInput } from 'react-native';
import { useNavigation } from 'expo-router';
import { randomUUID } from 'expo-crypto';
import { isAvailableAsync } from 'expo-sharing';
import { useQueryClient } from '@tanstack/react-query';
import { formatFullDate, profileQuery, tryToIsoDateInTimeZone } from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { creditCheckInCalendar, creditCheckInTitle, firstCheckInDay, isFutureCheckInDay } from '../../lib/creditCheckInCalendar';
import { useDeviceLock } from '../../lib/deviceLock';
import { deviceLockCoversSession } from '../../lib/deviceLockState';
import { canSaveFiles, saveTextFile } from '../../lib/saveFile';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button } from '../ui';
import { detail, emphasis } from './CreditParts';

type Step = 'date' | 'review' | 'done';
type Handoff = { controller: AbortController; started: boolean; resumeGeneration: number | undefined };

function foreground() {
  return Platform.OS === 'web' ? typeof document !== 'undefined' && document.visibilityState === 'visible'
    : AppState.currentState === 'active';
}

export function CreditCheckInCalendar({ today, viewer, paused }: { today: string; viewer: string; paused: boolean }) {
  const { client, isCurrentSession, queryViewer, sessionScope } = useAuth();
  const queryClient = useQueryClient();
  const navigation = useNavigation();
  const device = useDeviceLock();
  const [available, setAvailable] = useState(false);
  const [step, setStep] = useState<Step | null>(null);
  const [day, setDay] = useState('');
  const [phase, setPhase] = useState<'preparing' | 'handoff' | null>(null);
  const [error, setError] = useState('');
  const active = useRef(false);
  const handoff = useRef<Handoff | null>(null);
  const trigger = useRef<View>(null);
  const dateField = useRef<TextInput>(null);
  const calendarToday = currentDay(today);
  const ready = available && queryViewer === viewer && !!calendarToday;
  const access = useRef({ sessionScope, ready, paused, today });

  const retirePreparation = useCallback(() => {
    const current = handoff.current;
    if (!current || current.started) return;
    handoff.current = null;
    current.controller.abort();
    if (active.current) setPhase(null);
  }, []);

  useLayoutEffect(() => {
    active.current = true;
    return () => {
      active.current = false;
      retirePreparation();
      handoff.current = null;
    };
  }, [retirePreparation]);

  useLayoutEffect(() => {
    const stop = navigation.addListener('blur', retirePreparation);
    if (Platform.OS === 'web') {
      const visibility = () => { if (!foreground()) retirePreparation(); };
      document.addEventListener('visibilitychange', visibility);
      return () => { stop(); document.removeEventListener('visibilitychange', visibility); };
    }
    const appState = AppState.addEventListener('change', (state) => {
      if (state !== 'active') retirePreparation();
    });
    return () => { stop(); appState.remove(); };
  }, [navigation, retirePreparation]);

  useLayoutEffect(() => {
    const scopeChanged = access.current.sessionScope !== sessionScope;
    access.current = { sessionScope, ready, paused, today };
    if (scopeChanged || !ready) {
      retirePreparation();
      handoff.current = null;
      setPhase(null);
      setStep(null);
      setDay('');
      setError('');
    } else {
      const lock = device?.getSnapshot();
      const current = handoff.current;
      if (paused || (current && (lock?.nativeResumeGeneration !== current.resumeGeneration ||
        (lock && (lock.appState !== 'active' || deviceLockCoversSession(lock, viewer)))))) retirePreparation();
    }
  }, [device, paused, ready, retirePreparation, sessionScope, today, viewer]);

  useEffect(() => {
    if (!canSaveFiles) return;
    if (Platform.OS === 'web') {
      setAvailable(typeof Blob === 'function' && typeof URL.createObjectURL === 'function');
      return;
    }
    let current = true;
    void isAvailableAsync().then(result => { if (current) setAvailable(result); }).catch(() => {});
    return () => { current = false; };
  }, []);

  function currentDay(journalDay: string) {
    // Use the profile Credit Center already loads. This reads the cache only.
    const profile = queryClient.getQueryData(profileQuery(client).queryKey);
    const reportingDay = profile?.id === viewer && profile.timezone
      ? tryToIsoDateInTimeZone(new Date(), profile.timezone) : null;
    if (!reportingDay) return null;
    return reportingDay > journalDay ? reportingDay : journalDay;
  }

  function canPresent(lock = device?.getSnapshot()) {
    const current = access.current;
    if (!active.current || !current.ready || current.paused || current.sessionScope !== sessionScope ||
        !foreground() || !navigation.isFocused() || !isCurrentSession()) return false;
    return !lock || (lock.appState === 'active' && !deviceLockCoversSession(lock, viewer));
  }

  function close() {
    if (handoff.current?.started) return;
    retirePreparation();
    setStep(null);
    setDay('');
    setError('');
  }

  const earliest = calendarToday && firstCheckInDay(calendarToday);
  const valid = !!calendarToday && isFutureCheckInDay(day, calendarToday);

  function requestReview() {
    if (!canPresent()) return;
    const latestDay = currentDay(access.current.today);
    if (!latestDay || !isFutureCheckInDay(day, latestDay)) {
      setError('Choose a future date in YYYY-MM-DD format.');
      return;
    }
    setError('');
    setStep('review');
  }

  async function save() {
    if (step !== 'review' || !canPresent() || handoff.current) return;
    const latestDay = currentDay(access.current.today);
    if (!latestDay || !isFutureCheckInDay(day, latestDay)) {
      setError('That day has passed or is today. Choose another date.');
      setStep('date');
      return;
    }
    const operation = { controller: new AbortController(), started: false, resumeGeneration: device?.getSnapshot().nativeResumeGeneration };
    handoff.current = operation;
    setPhase('preparing');
    setError('');
    const current = () => {
      if (handoff.current !== operation || operation.controller.signal.aborted) return false;
      const lock = device?.getSnapshot();
      const dayOfHandoff = currentDay(access.current.today);
      if (canPresent(lock) && lock?.nativeResumeGeneration === operation.resumeGeneration &&
          dayOfHandoff && isFutureCheckInDay(day, dayOfHandoff)) return true;
      retirePreparation();
      return false;
    };
    try {
      const contents = creditCheckInCalendar(day, latestDay, randomUUID(), new Date());
      const prepared = await saveTextFile('mintea-personal-check-in.ics', contents, 'text/calendar', current, undefined, {
        signal: operation.controller.signal,
        timeoutMs: 15_000,
        onHandoff() {
          if (handoff.current !== operation) return;
          operation.started = true;
          setPhase('handoff');
        },
      });
      if (handoff.current !== operation) return;
      if (prepared && operation.started) setStep('done');
      else setError('The calendar file wasn’t opened. Review the date and try again.');
    } catch {
      if (handoff.current === operation) setError('Could not prepare the calendar file. Try again.');
    } finally {
      if (handoff.current === operation) {
        handoff.current = null;
        setPhase(null);
      }
    }
  }

  if (!ready || !calendarToday || !earliest) return null;

  return (
    <View className="items-start">
      <Button ref={trigger} label="Plan a report check-in" variant="secondary" disabled={paused} onPress={() => {
        if (canPresent()) setStep('date');
      }} />
      {step ? (
        <>
          <DialogFocusReturn fallback={trigger} />
          <BudgetDialog title={step === 'date' ? 'Choose a check-in date' : step === 'review' ? 'Review calendar event' : 'Calendar file'}
            close={close} busy={phase === 'handoff'} focusKey={step} focusTarget={step === 'date' ? dateField : undefined}
            footer={step === 'date' ? (
              <Button label="Review check-in" disabled={paused || !valid} onPress={requestReview} />
            ) : step === 'review' ? (
              <View className="flex-row flex-wrap gap-2">
                <Button label={Platform.OS === 'web' ? 'Download calendar file' : 'Save or share calendar file'}
                  loading={phase !== null} disabled={paused || !valid || phase !== null} onPress={() => void save()} />
                {phase === 'preparing' ? <Button label="Cancel preparation" variant="ghost" onPress={close} />
                  : phase ? null : <Button label="Change date" variant="ghost" onPress={() => { setError(''); setStep('date'); }} />}
              </View>
            ) : <Button label="Done" onPress={close} />}>
            {step === 'date' ? (
              <DateInput ref={dateField} label="Check-in date" today={calendarToday} min={earliest} value={day}
                returnKeyType="done" onSubmitEditing={requestReview} onChange={value => { setDay(value); setError(''); }}
                error={error || (day.length === 10 && !valid ? 'Choose a future date in YYYY-MM-DD format.' : undefined)} />
            ) : step === 'review' ? (
              <>
                <Text className={emphasis}>{creditCheckInTitle}</Text>
                <Text className={detail}>All day on {formatFullDate(day)}</Text>
                <Text className={detail}>The file includes one event with a generic title. People with access to your destination calendar can see it.</Text>
                {phase === 'preparing' ? <Text accessibilityLiveRegion="polite" className={detail}>Preparing calendar file…</Text> : null}
                {!valid ? <Text accessibilityRole="alert" className={detail}>Choose a date after today to continue.</Text> : null}
                {error ? <Text accessibilityRole="alert" className={detail}>{error}</Text> : null}
              </>
            ) : (
              <Text accessibilityLiveRegion="polite" className={detail}>{Platform.OS === 'web'
                ? 'Download started. Open the file in your calendar to add the event.'
                : 'If you saved a copy, open it in your calendar to add the event.'}</Text>
            )}
            {paused && step !== 'done' ? <Text accessibilityLiveRegion="polite" className={detail}>
              Wait for Credit Center to finish checking your history, or close this dialog to refresh.
            </Text> : null}
          </BudgetDialog>
        </>
      ) : null}
    </View>
  );
}
