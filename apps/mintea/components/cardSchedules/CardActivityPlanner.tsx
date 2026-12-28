import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { randomUUID } from 'expo-crypto';
import { AccessibilityInfo, AppState, Platform, Text, View } from 'react-native';
import {
  addBillDays, cardCadence, cardIntervals, cardReminderDays, formatFullDate, isCardDay, latestCardReminderDay, todayIso,
  type CardInterval,
} from '@mintea/core';

import { personalCheckInCalendar } from '../../lib/creditCheckInCalendar';
import { watchBrowserFileHandoff } from '../../lib/fileHandoff';
import { saveTextFile } from '../../lib/saveFile';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { CreditOptions, detail, emphasis, Section } from '../credit/CreditParts';
import { DateInput } from '../DateInput';
import { Button, Card, DecorativeIcon } from '../ui';

export function IntervalPicker({ months, change, disabled }: {
  months: CardInterval; change: (months: CardInterval) => void; disabled?: boolean;
}) {
  return <CreditOptions label="Frequency" options={cardIntervals.map(m => ({ id: String(m), name: cardCadence(m) }))}
    current={String(months)} change={value => change(Number(value) as CardInterval)} disabled={disabled} />;
}

export type CardActivityDraft = {
  expanded: boolean;
  months: CardInterval;
  first: string;
  feedback: string;
  prepared?: { key: string; content: string };
  handoff?: symbol;
};
export type CardActivityDraftState = [CardActivityDraft | null, Dispatch<SetStateAction<CardActivityDraft | null>>];

function initialDraft(today: string): CardActivityDraft {
  return { expanded: false, months: 3, first: addBillDays(today, 7), feedback: '' };
}

/** Personal calendar only. No bank connection, payment method, notification service or card identity. */
export function CardActivityPlanner({ prepareHandoff, draftState }: {
  prepareHandoff?: () => () => boolean;
  draftState?: CardActivityDraftState;
}) {
  const localDraft = useState<CardActivityDraft | null>(null);
  const [draft, setDraft] = draftState ?? localDraft;
  const today = todayIso();
  const { expanded, months, first, feedback, prepared, handoff } = draft ?? initialDraft(today);
  const [preparing, setPreparing] = useState(false);
  const busy = preparing || handoff !== undefined;
  const operation = useRef<{ controller: AbortController; started: boolean } | null>(null);
  const focus = useInlineFocus<'heading' | 'trigger'>();
  const days = cardReminderDays(first, months, today);
  const earliest = addBillDays(today, 1);
  const latest = latestCardReminderDay(months);
  const dateError = earliest > latest ? 'No future dates fit this frequency.'
    : days.length || first.length < 10 ? undefined
    : !isCardDay(first) ? 'Enter a valid date in YYYY-MM-DD format.'
    : first > latest ? `Choose ${formatFullDate(latest)} or earlier for this frequency.` : 'Choose a date after today.';
  useLayoutEffect(() => {
    const changes = Platform.OS === 'web' ? null : AppState.addEventListener('change', state => {
      if (state !== 'active' && !operation.current?.started) operation.current?.controller.abort();
    });
    return () => {
      changes?.remove();
      if (!operation.current?.started) operation.current?.controller.abort();
      operation.current = null;
    };
  }, []);

  useEffect(() => {
    if (Platform.OS === 'ios' && AppState.currentState === 'active' && feedback) {
      AccessibilityInfo.announceForAccessibilityWithOptions(feedback, { queue: true });
    }
  }, [feedback]);

  function updateDraft(next: Partial<CardActivityDraft>) {
    setDraft(previous => ({ ...(previous ?? initialDraft(today)), ...next }));
  }

  function toggle() {
    if (busy || operation.current) return;
    focus.request(expanded ? 'trigger' : 'heading');
    updateDraft({ expanded: !expanded });
  }

  async function save() {
    if (busy || operation.current || !days.length) return;
    const isCurrent = prepareHandoff?.();
    if (isCurrent?.() === false) return;
    const latestToday = todayIso();
    if (first <= latestToday) {
      updateDraft({ feedback: '' });
      return;
    }
    const controller = new AbortController();
    const current = { controller, started: false };
    const attempt = Symbol();
    operation.current = current;
    const isPending = () => operation.current === current && !controller.signal.aborted && isCurrent?.() !== false;
    const ready = () => isPending() && first > todayIso();
    const stopWatching = Platform.OS === 'web' ? watchBrowserFileHandoff(controller) : undefined;
    function finish(message: string) {
      if (current.started) {
        // The original workspace can be gone when the system share sheet closes.
        setDraft(previous => previous?.handoff === attempt
          ? { ...previous, handoff: undefined, feedback: message }
          : previous);
      } else if (isPending()) updateDraft({ feedback: ready() ? message : '' });
    }
    setPreparing(true);
    try {
      if (!ready()) {
        if (isPending()) updateDraft({ feedback: '' });
        return;
      }
      // Keep event UIDs stable if the same reviewed calendar needs another handoff.
      const key = days.join(',');
      const file = prepared?.key === key ? prepared : {
        key, content: personalCheckInCalendar(days.map(day => ({ day, uid: randomUUID() })), latestToday, new Date()),
      };
      updateDraft({ prepared: file, feedback: '' });
      const opened = await saveTextFile('mintea-personal-check-ins.ics', file.content, 'text/calendar',
        ready, undefined, { signal: controller.signal, timeoutMs: 15_000, onHandoff() {
          current.started = true;
          stopWatching?.();
          setDraft(previous => previous?.prepared === file ? { ...previous, handoff: attempt } : previous);
        } });
      if (!opened || !current.started) finish('The calendar file didn’t open. Try saving it again.');
      else finish(Platform.OS === 'web'
        ? 'Download started. Import the file once and choose alerts in your calendar.'
        : 'If you saved a copy, import it once and choose alerts in your calendar. If your phone can’t import the file, open it on a computer.');
    } catch {
      finish(Platform.OS === 'web'
        ? 'Couldn’t download the calendar file. Try again.'
        : 'Couldn’t share the calendar file. Close any open share sheet and try again.');
    } finally {
      stopWatching?.();
      if (operation.current === current) { operation.current = null; setPreparing(false); }
    }
  }

  return <Card className="gap-3 p-4 sm:p-5">
    <View className="flex-row items-center gap-3">
      <View className="rounded-2xl bg-mint-50 p-3 dark:bg-mint-950">
        <DecorativeIcon name="calendar-outline" size={22} color="#159971" />
      </View>
      <View className="flex-1 gap-0.5">
        <Section>Card check-ins</Section>
        <Text className="text-sm font-medium text-mint-800 dark:text-mint-300">Free calendar export</Text>
      </View>
    </View>
    <Text className={detail}>Set a reminder to review a rarely used card, check issuer autopay or rotate a purchase you already planned. No payment is made.</Text>
    {expanded ? <View {...inlineEscape(toggle)} className="gap-3">
      <Text ref={focus.target('heading')} tabIndex={-1} accessibilityRole="header" aria-level={3} className={emphasis}>
        Choose your check-ins
      </Text>
      <IntervalPicker months={months} disabled={busy} change={value => updateDraft({ months: value, feedback: '' })} />
      <Text className={detail}>The earliest reminder is tomorrow on this device.</Text>
      <DateInput label="First reminder" today={today} min={earliest} max={latest} value={first} editable={!busy}
        onChange={day => updateDraft({ first: day, feedback: '' })} error={dateError} />
      {days.length ? <View className="gap-1">
        <Text className={emphasis}>{days.length === 1 ? 'One calendar event. Export again for next year.' : `${days.length} calendar events over one year`}</Text>
        <Text className={detail}>{days.map(formatFullDate).join(' · ')}</Text>
        <Text className={detail}>Each all-day event is named “Personal check-in”. Check who can see your calendar before importing. Your calendar controls the imported events and alerts.</Text>
      </View> : null}
      <Button label={Platform.OS === 'web' ? 'Download reminders' : 'Save or share reminders'} loading={busy}
        disabled={!days.length || busy} onPress={() => void save()} />
      <Text role="status" accessibilityLiveRegion="polite" aria-live="polite" aria-atomic
        className={feedback ? detail : undefined}>{feedback}</Text>
    </View> : null}
    <Button ref={focus.target('trigger')} label={expanded ? 'Close planner' : 'Plan free reminders'} variant={expanded ? 'ghost' : 'secondary'}
      expanded={expanded} disabled={busy} onPress={toggle} />
  </Card>;
}
