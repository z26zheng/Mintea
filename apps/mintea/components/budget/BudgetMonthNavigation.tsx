import { useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { shiftBudgetMonth } from '@mintea/core';

import { useBreakpoint } from '../../lib/breakpoints';
import { enterPickerResults, movePickerRadioFocus } from '../../lib/choiceKeyboard';
import { useTheme } from '../../lib/theme';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, DecorativeIcon, Field, IconButton } from '../ui';
import { BudgetDialog } from './BudgetDialog';

const longMonth = new Intl.DateTimeFormat(undefined, { month: 'long', year: 'numeric', timeZone: 'UTC' });
const shortMonth = new Intl.DateTimeFormat(undefined, { month: 'short', timeZone: 'UTC' });
const monthControl = 'min-h-11 ios:min-h-[44px] android:min-h-[48px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const monthDate = (month: string) => new Date(`${month}T00:00:00Z`);
export const budgetMonthLabel = (month: string) => longMonth.format(monthDate(month));

function YearPicker({ selected, currentMonth, close, onPick }: {
  selected: string; currentMonth: string; close: () => void; onPick: (month: string) => void;
}) {
  const [yearText, setYearText] = useState(selected.slice(0, 4));
  const selectedMonth = useRef<View>(null);
  const year = Number(yearText);
  const valid = /^\d{4}$/.test(yearText) && year >= 1900 && year <= 9999;
  return (
    <BudgetDialog title="Choose month" headingLevel={2} close={close} focusTarget={selectedMonth}>
      <View className="gap-4" {...(Platform.OS === 'web' ? { onKeyDownCapture: enterPickerResults } : {})}>
        <View className="flex-row items-end justify-center gap-3">
          <IconButton name="chevron-back" label="Previous year" disabled={!valid || year <= 1900} onPress={() => setYearText(String(year - 1))} />
          <Field label="Year" accessibilityLabel="Budget year" value={yearText} onChangeText={setYearText} className="w-28"
            keyboardType="number-pad" maxLength={4} error={valid ? undefined : 'Enter a year from 1900 to 9999.'} />
          <IconButton name="chevron-forward" label="Next year" disabled={!valid || year >= 9999} onPress={() => setYearText(String(year + 1))} />
        </View>
        {valid ? (
          <View accessibilityRole="radiogroup" accessibilityLabel={`Months in ${year}`} className="flex-row flex-wrap gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: movePickerRadioFocus } : {})}>
            {Array.from({ length: 12 }, (_, index) => {
              const month = `${year}-${String(index + 1).padStart(2, '0')}-01`;
              const checked = month === selected;
              return (
                <Pressable ref={checked ? selectedMonth : undefined} key={month} accessibilityRole="radio" accessibilityLabel={budgetMonthLabel(month)} aria-checked={checked}
                  accessibilityState={{ checked }} onPress={() => onPick(month)}
                  className={`${monthControl} min-w-0 basis-[29%] grow items-center justify-center rounded-xl border px-2 py-2 ${checked
                    ? 'border-mint-600 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
                    : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}>
                  <Text className="max-w-full shrink text-center text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{shortMonth.format(monthDate(month))}</Text>
                </Pressable>
              );
            })}
          </View>
        ) : null}
      </View>
      <Button label="Go to current month" variant="ghost" className="self-start" onPress={() => onPick(currentMonth)} />
    </BudgetDialog>
  );
}

export function BudgetMonthNavigation({ month, currentMonth, disabled, onPick }: {
  month: string; currentMonth: string; disabled: boolean; onPick: (month: string) => void;
}) {
  const [open, setOpen] = useState(false);
  const opener = useRef<View>(null);
  const { colors } = useTheme();
  const { width } = useBreakpoint();
  const compact = width < 530;
  const showArrows = width >= 360;
  return (
    <>
      <View className="flex-row items-center gap-0.5 self-start rounded-2xl border border-ink-200 bg-white p-1 dark:border-ink-800 dark:bg-ink-900">
        {showArrows ? <IconButton name="chevron-back" label="Previous month" disabled={disabled || month <= '1900-01-01'}
          onPress={() => onPick(shiftBudgetMonth(month, -1))} /> : null}
        <Pressable ref={opener} accessibilityRole="button" accessibilityLabel={`Choose a month, ${budgetMonthLabel(month)}`}
          accessibilityState={{ expanded: open, disabled }} aria-expanded={open} disabled={disabled} onPress={() => setOpen(true)}
          className={`${monthControl} min-w-[90px] flex-row items-center justify-center gap-1 rounded-xl px-1 sm:min-w-[125px] sm:gap-2 sm:px-3 hover:bg-ink-50 dark:hover:bg-ink-800`}>
          <Text className="min-w-0 shrink text-center text-sm font-semibold text-ink-900 dark:text-ink-50">{compact ? `${shortMonth.format(monthDate(month))} ${month.slice(0, 4)}` : budgetMonthLabel(month)}</Text>
          <DecorativeIcon name="chevron-down" size={14} color={colors.textMuted} />
        </Pressable>
        {showArrows ? <IconButton name="chevron-forward" label="Next month" disabled={disabled || month >= '9999-12-01'}
          onPress={() => onPick(shiftBudgetMonth(month, 1))} /> : null}
      </View>
      {open ? <>
        <DialogFocusReturn fallback={opener} />
        <YearPicker selected={month} currentMonth={currentMonth} close={() => setOpen(false)} onPick={(next) => {
          setOpen(false);
          onPick(next);
        }} />
      </> : null}
    </>
  );
}
