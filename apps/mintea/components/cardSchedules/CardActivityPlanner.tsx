import { useEffect, useLayoutEffect, useRef, useState, type Dispatch, type SetStateAction } from 'react';
import { randomUUID } from 'expo-crypto';
import { AccessibilityInfo, AppState, Platform, Text, View } from 'react-native';
import {
  addBillDays, cardCadence, cardIntervals, cardReminderDays, formatFullDate, formatShortDate, isCardDay, latestCardReminderDay, todayIso,
  type CardInterval,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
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

type PreparedCalendar = {
  key: string;
  content: string;
  eventIds: ReadonlyMap<string, string>;
};

export type CardActivityDraft = {
  expanded: boolean;
  months: CardInterval;
  first: string;
  feedback: string;
  prepared?: PreparedCalendar;
  handoff?: symbol;
};
export type CardActivityDraftState = [CardActivityDraft | null, Dispatch<SetStateAction<CardActivityDraft | null>>];

function initialDraft(today: string): CardActivityDraft {
  return { expanded: false, months: 3, first: addBillDays(today, 7), feedback: '' };
}

function CalendarPreview({ days }: { days: string[] }) {
  const years = Array.from(new Set(days.map(day => day.slice(0, 4))));
  return <View className="gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
    <Text className={emphasis} accessibilityLiveRegion="polite">
      {days.length === 1 ? 'One calendar event. Export again for next year.' : `${days.length} calendar events over one year`}
    </Text>
    {years.map(year => <View key={year} className="gap-1.5">
      <Text className="text-xs font-semibold tracking-wide text-mint-800 dark:text-mint-300">{year}</Text>
      <View className="flex-row flex-wrap gap-x-2 gap-y-1.5">
        {days.filter(day => day.startsWith(year)).map(day =>
          <Text key={day} accessibilityLabel={formatFullDate(day)}
            className="min-w-[4rem] max-w-full text-sm font-medium tabular-nums text-ink-800 dark:text-ink-100">
            {formatShortDate(day)}
          </Text>)}
      </View>
    </View>)}
  </View>;
}

function prepareCalendar(days: string[], today: string, previous?: PreparedCalendar): PreparedCalendar {
  const key = days.join(',');
  if (previous?.key === key) return previous;

  // Keep each day's random ID when dates overlap or a prior plan is reviewed again.
  const eventIds = new Map(previous?.eventIds);
  const events = days.map(day => {
    const uid = eventIds.get(day) ?? randomUUID();
    eventIds.set(day, uid);
    return { day, uid };
  });

  return { key, content: personalCheckInCalendar(events, today, new Date()), eventIds };
}

/** Personal calendar only. No bank connection, payment method, notification service or card identity. */
export function CardActivityPlanner({ prepareHandoff, draftState }: {
  prepareHandoff?: () => () => boolean;
  draftState?: CardActivityDraftState;
}) {
  const { colors } = useTheme();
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
    // Activity preserves state while hidden, but cleanup retires the pending operation.
    // A chooser that already opened stays busy through the draft's handoff.
    setPreparing(false);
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
      const file = prepareCalendar(days, latestToday, prepared);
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
      if (Platform.OS === 'web') finish('Couldn’t download the calendar file. Try again.');
      else if (current.started) finish('Couldn’t share the calendar file. Try again or download it from Mintea on the web.');
      else finish('Couldn’t prepare the calendar file. Check available storage or download it from Mintea on the web.');
    } finally {
      stopWatching?.();
      if (operation.current === current) { operation.current = null; setPreparing(false); }
    }
  }

  return <Card className="gap-3 p-4 sm:p-5">
    <View className="flex-row items-center gap-3">
      <View className="rounded-2xl bg-mint-50 p-3 dark:bg-mint-950">
        <DecorativeIcon name="calendar-outline" size={22} color={colors.accent} />
      </View>
      <View className="flex-1 gap-0.5">
        <Section>Card check-ins</Section>
        <Text className="text-sm font-medium text-mint-800 dark:text-mint-300">Free calendar export</Text>
      </View>
    </View>
    <Text className={detail}>Plan when to review a rarely used card, check issuer autopay or revisit a purchase you already planned. No payment is made.</Text>
    {expanded ? <View {...inlineEscape(toggle)} className="gap-3">
      <Text ref={focus.target('heading')} tabIndex={-1} accessibilityRole="header" aria-level={3} className={emphasis}>
        Choose your check-ins
      </Text>
      <IntervalPicker months={months} disabled={busy} change={value => updateDraft({ months: value, feedback: '' })} />
      <Text className={detail}>The earliest reminder is tomorrow on this device.</Text>
      <DateInput label="First reminder" today={today} min={earliest} max={latest} value={first} editable={!busy}
        onChange={day => updateDraft({ first: day, feedback: '' })} error={dateError} />
      {days.length ? <View className="gap-3">
        <CalendarPreview days={days} />
        <Text className={detail}>Each all-day event is named “Personal check-in”. Mintea sends no notifications. Check who can see your calendar, then import the file once and choose alerts there. Changes here leave imported events in place.</Text>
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
