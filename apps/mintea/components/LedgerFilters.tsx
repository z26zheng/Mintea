import { useState } from 'react';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { Platform, Pressable, Text, View } from 'react-native';
import { isActivityCurrency, isValidActivityDate, parseManualAccountAmount, type DateRange } from '@mintea/core';
import { decimalFormAmount } from '../lib/formKeyboard';
import { BillDateInput } from './BillDateInput';
import { LedgerActionDialog } from './LedgerActionDialog';
import { formatLedgerBound, parseLedgerAmountRange, type LedgerAmountRange } from './transactionPresentation';
import { Button, Field } from './ui';

export type LedgerPeriod = 'all' | '1M' | '3M' | '6M' | 'YTD' | '1Y';
export const LEDGER_PERIODS: { value: LedgerPeriod; label: string }[] = [
  { value: 'all', label: 'Any date' }, { value: '1M', label: 'Last month' }, { value: '3M', label: 'Last 3 months' },
  { value: '6M', label: 'Last 6 months' }, { value: 'YTD', label: 'This year' }, { value: '1Y', label: 'Last 12 months' },
];

export function LedgerDateFilter({ period, range, today, close, apply }: {
  period: LedgerPeriod; range: DateRange | null; today?: string; close: () => void; apply: (period: LedgerPeriod, range: DateRange | null) => void;
}) {
  const [choice, setChoice] = useState<LedgerPeriod | 'custom'>(range ? 'custom' : period);
  const [start, setStart] = useState(range?.start ?? '');
  const [end, setEnd] = useState(range?.end ?? '');
  const validStart = isValidActivityDate(start);
  const validEnd = isValidActivityDate(end) && (!validStart || end >= start);
  const startInvalid = Boolean(start) && !validStart;
  const endInvalid = Boolean(end) && !validEnd;
  const customValid = validStart && validEnd;
  return (
    <LedgerActionDialog title="Date range" onClose={close}>
      <View accessibilityRole="radiogroup" accessibilityLabel="Date range"
        {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})} className="flex-row flex-wrap gap-2">
        {[...LEDGER_PERIODS, { value: 'custom' as const, label: 'Custom dates' }].map(({ value, label }) => (
          <Pressable key={value} accessibilityRole="radio" accessibilityState={{ checked: choice === value }}
            aria-checked={choice === value} tabIndex={Platform.OS === 'web' ? (choice === value ? 0 : -1) : undefined} onPress={() => setChoice(value)}
            className={`min-h-11 justify-center rounded-lg border px-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${choice === value
              ? 'border-mint-400 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
              : 'border-ink-200 hover:bg-ink-50 dark:border-ink-700 dark:hover:bg-ink-800'}`}>
            <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">{label}</Text>
          </Pressable>
        ))}
      </View>
      {choice === 'custom' ? (
        <View className="gap-3 pt-2">
          <BillDateInput label="From date" value={start} today={today} max={end} onChange={setStart} error={startInvalid ? 'Choose a valid start date.' : undefined} />
          <BillDateInput label="Through date" value={end} today={today} min={start} onChange={setEnd}
            error={endInvalid ? 'Choose a valid date on or after the start.' : undefined} />
        </View>
      ) : null}
      <View className="mt-2 flex-row flex-wrap gap-2">
        <Button label="Cancel" variant="secondary" onPress={close} />
        <Button label="Apply dates" disabled={choice === 'custom' && !customValid} onPress={() => {
          if (choice !== 'custom') apply(choice, null);
          else if (customValid) apply('all', { start, end });
        }} />
      </View>
    </LedgerActionDialog>
  );
}

export function LedgerAmountFilter({ range, close, apply }: {
  range: LedgerAmountRange; close: () => void; apply: (range: LedgerAmountRange) => void;
}) {
  const [draft, setDraft] = useState(() => {
    // Saved Activity searches can reopen with grouped US-formatted bounds.
    // Read those with the stored syntax before applying the keyboard locale.
    const stored = parseLedgerAmountRange(range, parseManualAccountAmount);
    return {
      min: stored.minimum === null || stored.minInvalid ? range.min : formatLedgerBound(stored.minimum, false),
      max: stored.maximum === null || stored.maxInvalid ? range.max : formatLedgerBound(stored.maximum, false),
      currency: range.currency ?? '',
    };
  });
  const { minimum, maximum, minInvalid, maxInvalid, reversed } = parseLedgerAmountRange(draft, (input) =>
    parseManualAccountAmount(decimalFormAmount(input) ?? ''));
  const currency = draft.currency.trim().toUpperCase();
  const currencyInvalid = Boolean(currency && !isActivityCurrency(currency));
  const invalid = minInvalid || maxInvalid || reversed || currencyInvalid;
  const hasSavedAmount = Boolean(range.min || range.max);
  const clearLabel = range.currency ? (hasSavedAmount ? 'Clear amount and currency' : 'Clear currency') : 'Clear amount';
  const submit = () => {
    if (invalid) return;
    apply({
      min: minimum === null ? '' : formatLedgerBound(minimum, false),
      max: maximum === null ? '' : formatLedgerBound(maximum, false),
      ...(currency ? { currency } : {}),
    });
  };
  return (
    <LedgerActionDialog title="Amount and currency" onClose={close}>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        Leave currency blank to match the amount in every currency. Use Money in or Money out to filter by direction.
      </Text>
      <View className="flex-row flex-wrap gap-3">
        <Field label="At least" value={draft.min} onChangeText={(min) => setDraft((state) => ({ ...state, min }))}
          className="min-w-[120px] flex-1" placeholder="Any" maxLength={24} inputMode="decimal" keyboardType="decimal-pad"
          submitBehavior="submit" onSubmitEditing={submit}
          error={minInvalid ? 'Enter a nonnegative amount with up to two decimals.' : undefined} />
        <Field label="At most" value={draft.max} onChangeText={(max) => setDraft((state) => ({ ...state, max }))}
          className="min-w-[120px] flex-1" placeholder="Any" maxLength={24} inputMode="decimal" keyboardType="decimal-pad"
          submitBehavior="submit" onSubmitEditing={submit}
          error={maxInvalid ? 'Enter a nonnegative amount with up to two decimals.'
            : reversed ? 'Enter at least as much as the minimum.' : undefined} />
      </View>
      <Field label="Currency code (optional)" value={draft.currency}
        onChangeText={(currency) => setDraft((state) => ({ ...state, currency }))}
        placeholder="All currencies" autoCapitalize="characters" autoCorrect={false} maxLength={16}
        submitBehavior="submit" onSubmitEditing={submit}
        error={currencyInvalid ? 'Enter a three-letter code such as CAD.' : undefined} />
      <View className="mt-2 flex-row flex-wrap gap-2">
        <Button label="Cancel" variant="secondary" onPress={close} />
        <Button label="Apply amount" disabled={invalid} onPress={submit} />
        {(hasSavedAmount || range.currency) ? <Button label={clearLabel}
          variant="ghost" onPress={() => apply({ min: '', max: '' })} /> : null}
      </View>
    </LedgerActionDialog>
  );
}
