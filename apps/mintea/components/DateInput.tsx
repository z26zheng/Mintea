import { useEffect, useId, useRef, useState, type Ref } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, formatMonthLabel } from '@mintea/core';

import { useTheme } from '../lib/theme';
import { billCalendarKey } from './billCalendarView';
import {
  FIRST_DATE, LAST_DATE, calendarMonth, clampDate, initialChooserDate, monthStart, shiftChooserDate, validChooserDate,
} from './dateChooser';
import { Field } from './ui';

export type DateInputProps = {
  label: string;
  value: string;
  onChange: (date: string) => void;
  onChooseToday?: (date: string) => void;
  today?: string;
  min?: string;
  max?: string;
  optional?: boolean;
  editable?: boolean;
  compact?: boolean;
  error?: string;
  ref?: Ref<TextInput>;
  accessibilityLabel?: string;
  returnKeyType?: 'next' | 'done';
  submitBehavior?: 'submit' | 'blurAndSubmit';
  onSubmitEditing?: () => void;
};

const weekdays = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const calendarButton = `shrink-0 items-center justify-center rounded-xl border border-ink-300 bg-white hover:bg-ink-100 disabled:opacity-40 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${focus}`;
type CalendarKeyEvent = { key: string; preventDefault(): void; stopPropagation(): void };

export function DateInput({
  label, value, onChange, onChooseToday, today, min, max, optional = false, editable = true, compact = false, error, ref,
  accessibilityLabel = `${label}, year month day`, returnKeyType, submitBehavior, onSubmitEditing,
}: DateInputProps) {
  const id = useId();
  const trigger = useRef<View>(null);
  const { colors } = useTheme();
  const [cursor, setCursor] = useState<string | null>(null);
  const focusDay = useRef(false);
  const lower = validChooserDate(min) ? min : FIRST_DATE;
  const upper = validChooserDate(max) ? max : LAST_DATE;
  const openingDay = initialChooserDate(value, today, lower, upper);
  const web = Platform.OS === 'web';
  const activeDay = cursor && editable && openingDay ? clampDate(cursor, lower, upper) : null;
  const month = activeDay ? monthStart(activeDay) : null;
  const { firstWeekday, days } = month ? calendarMonth(month) : { firstWeekday: 0, days: 0 };
  const compactTarget = 'h-[44px] w-[44px] android:h-[48px] android:w-[48px]';
  const monthTarget = compact ? compactTarget : 'h-11 w-11';

  useEffect(() => {
    if (!editable || !openingDay) setCursor(null);
  }, [editable, openingDay]);

  useEffect(() => {
    if (!web || !activeDay || !focusDay.current) return;
    focusDay.current = false;
    document.getElementById(`${id}-${activeDay}`)?.focus();
  }, [activeDay, id, web]);

  function close(restoreFocus: boolean) {
    setCursor(null);
    if (restoreFocus && trigger.current) {
      if (web) trigger.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(trigger.current, 'focus');
    }
  }

  function choose(date: string, change = onChange) {
    if (!editable || date < lower || date > upper) return;
    close(true);
    change(date);
  }

  function changeMonth(date: string, months: number) {
    setCursor(clampDate(shiftChooserDate(date, { months }), lower, upper));
  }

  function captureEscape(event: CalendarKeyEvent) {
    if (event.key !== 'Escape' || !activeDay) return false;
    event.preventDefault();
    event.stopPropagation();
    return true;
  }

  return (
    <View className="gap-2" {...(web ? {
      // Dialogs listen on keydown and the web Modal also handles keyup.
      onKeyDown: captureEscape,
      onKeyUp: (event: CalendarKeyEvent) => {
        if (captureEscape(event)) close(true);
      },
    } : {})}>
      <Field ref={ref} label={label} accessibilityLabel={accessibilityLabel} value={value} editable={editable} compact={compact}
        onChangeText={onChange} onFocus={() => close(false)} placeholder="YYYY-MM-DD"
        autoCapitalize="none" autoCorrect={false} maxLength={10} error={error}
        keyboardType={Platform.OS === 'ios' ? 'numbers-and-punctuation' : 'default'}
        returnKeyType={returnKeyType} submitBehavior={submitBehavior} onSubmitEditing={onSubmitEditing}
        accessory={openingDay ? (
          <Pressable ref={trigger} accessibilityRole="button"
            accessibilityLabel={`${activeDay ? 'Hide' : 'Open'} calendar for ${label.toLowerCase()}`}
            accessibilityState={{ expanded: Boolean(activeDay), disabled: !editable }}
            aria-expanded={Boolean(activeDay)} aria-controls={activeDay ? `${id}-calendar` : undefined}
            disabled={!editable} className={`${compact ? compactTarget : 'h-12 w-12'} ${calendarButton}`}
            onPress={() => {
              if (activeDay) { close(false); return; }
              if (!web) Keyboard.dismiss();
              focusDay.current = web;
              setCursor(openingDay);
            }}>
            <Ionicons name={activeDay ? 'close' : 'calendar-outline'} color={colors.text} size={20} accessible={false} aria-hidden />
          </Pressable>
        ) : undefined} />
      {activeDay && month ? (
        <View nativeID={`${id}-calendar`} role="group" accessibilityLabel={`${label} calendar`}
          className={`w-full max-w-[360px] gap-1 rounded-2xl border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900 ${compact ? 'p-[6px]' : 'p-2'}`}>
          <View className={`flex-row items-center justify-between ${compact ? 'gap-[4px]' : 'gap-1'}`}>
            <Pressable accessibilityRole="button" accessibilityLabel="Previous month" disabled={month <= monthStart(lower)}
              onPress={() => changeMonth(activeDay, -1)} className={`${monthTarget} items-center justify-center rounded-xl hover:bg-ink-100 disabled:opacity-40 dark:hover:bg-ink-800 ${focus}`}>
              <Ionicons name="chevron-back" color={colors.text} size={17} accessible={false} aria-hidden />
            </Pressable>
            <Text accessibilityLiveRegion="polite" aria-live="polite" className="min-w-0 flex-1 text-center text-base font-semibold text-ink-900 dark:text-ink-100">{formatMonthLabel(month)}</Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Next month" disabled={month >= monthStart(upper)}
              onPress={() => changeMonth(activeDay, 1)} className={`${monthTarget} items-center justify-center rounded-xl hover:bg-ink-100 disabled:opacity-40 dark:hover:bg-ink-800 ${focus}`}>
              <Ionicons name="chevron-forward" color={colors.text} size={17} accessible={false} aria-hidden />
            </Pressable>
          </View>
          <View className="flex-row" aria-hidden>
            {weekdays.map((name) => <Text key={name} className="flex-1 text-center text-[11px] text-ink-600 dark:text-ink-300">{name}</Text>)}
          </View>
          {Array.from({ length: Math.ceil((firstWeekday + days) / 7) }, (_, row) => (
            <View key={row} className="flex-row">
              {weekdays.map((weekday, column) => {
                const day = row * 7 + column - firstWeekday + 1;
                if (day < 1 || day > days) return <View key={weekday} className="flex-1" />;
                const date = `${month.slice(0, 7)}-${String(day).padStart(2, '0')}`;
                const selected = value === date;
                const current = today === date;
                const disabled = date < lower || date > upper;
                return (
                  <Pressable key={weekday} nativeID={`${id}-${date}`} accessibilityRole="button"
                    accessibilityLabel={`${formatFullDate(date)}${current ? ', today' : ''}`}
                    accessibilityState={{ selected, disabled }} aria-pressed={selected} disabled={disabled}
                    onPress={() => choose(date, current ? onChooseToday : onChange)}
                    className={`min-h-10 flex-1 items-center justify-center rounded-lg ${focus} ${selected
                      ? 'bg-mint-700 dark:bg-mint-300'
                      : disabled ? 'opacity-40' : current ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
                    {...(web ? {
                      tabIndex: (activeDay === date && !disabled ? 0 : -1) as 0 | -1,
                      'aria-current': current ? 'date' as const : undefined,
                      onFocus: () => setCursor(date),
                      onKeyDown: (event: { key: string; preventDefault(): void }) => {
                        const step = billCalendarKey(event.key, column);
                        if (!step) return;
                        event.preventDefault();
                        const next = clampDate(shiftChooserDate(date, step), lower, upper);
                        if (next === date) return;
                        focusDay.current = true;
                        setCursor(next);
                      },
                    } : {})}>
                    <Text className={`text-sm tabular-nums ${selected ? 'font-semibold text-white dark:text-ink-950'
                      : current ? 'font-semibold text-mint-800 dark:text-mint-200' : 'text-ink-800 dark:text-ink-100'}`}>{day}</Text>
                  </Pressable>
                );
              })}
            </View>
          ))}
          <View className="flex-row flex-wrap items-center justify-between gap-x-2">
            {validChooserDate(today) && today >= lower && today <= upper ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Use today for ${label.toLowerCase()}`}
                onPress={() => choose(today, onChooseToday)} className={`min-h-11 justify-center rounded-lg px-2.5 ${focus}`}>
                <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">Today</Text>
              </Pressable>
            ) : null}
            {optional && value ? (
              <Pressable accessibilityRole="button" accessibilityLabel={`Clear ${label.toLowerCase()}`}
                onPress={() => { close(true); onChange(''); }} className={`min-h-11 justify-center rounded-lg px-2.5 ${focus}`}>
                <Text className="text-sm font-semibold text-ink-700 dark:text-ink-300">Clear date</Text>
              </Pressable>
            ) : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}
