import { useMemo, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { MANUAL_ACCOUNT_CURRENCIES } from '@mintea/core';

import { enterPickerResults, movePickerFocus } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { useInlineFocus } from '../lib/useInlineFocus';
import { DecorativeIcon, Field } from './ui';

function currencyNames() {
  try {
    return new Intl.DisplayNames('en', { type: 'currency', fallback: 'code' });
  } catch {
    // Some versions of Hermes support formatting but not DisplayNames.
    return null;
  }
}

export function ManualCurrencyPicker({
  value, household, disabled, onSelect,
}: {
  value: string;
  household: string;
  disabled: boolean;
  onSelect: (code: string) => void;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(false);
  const focus = useInlineFocus<'trigger'>();
  function close() {
    focus.request('trigger');
    setOpen(false);
  }
  const label = useMemo(() => MANUAL_ACCOUNT_CURRENCIES.includes(value) ? currencyNames()?.of(value) : null, [value]);
  return (
    <View className="gap-2" {...(Platform.OS === 'web' && open ? {
      onKeyUp: (event: { key: string; stopPropagation(): void; preventDefault(): void }) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      },
    } : {})}>
      <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">Account currency</Text>
      <Pressable ref={focus.target('trigger')} accessibilityRole="button" accessibilityLabel={`Choose account currency, ${value}`}
        aria-expanded={open}
        accessibilityState={{ expanded: open, disabled }} disabled={disabled}
        onPress={() => setOpen(!open)}
        className="min-h-12 flex-row items-center gap-3 rounded-2xl border border-ink-300 px-4 py-3 hover:bg-ink-50 focus-visible:ring-2 focus-visible:ring-mint-600 dark:border-ink-700 dark:hover:bg-ink-800">
        <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-3 gap-y-1">
          <Text className="shrink-0 text-base font-semibold text-ink-900 dark:text-ink-50">{value}</Text>
          {label && label !== value ? <Text className="min-w-0 max-w-full shrink text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{label}</Text> : null}
        </View>
        <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={17} color={colors.textMuted} />
      </Pressable>
      {open ? (
        <CurrencyList value={value} household={household} disabled={disabled}
          onSelect={(code) => { onSelect(code); close(); }} />
      ) : null}
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        {value === 'USD' ? 'Currency is fixed when you save the account.' :
          'Balances stay in this currency. The monthly budget uses USD.'}
      </Text>
    </View>
  );
}

/** Keep entry and display currency choices separate while sharing search and focus behavior. */
export function CurrencyList({
  value, household, disabled = false, onSelect, currencies = MANUAL_ACCOUNT_CURRENCIES, first = [],
}: {
  value: string;
  household?: string;
  disabled?: boolean;
  currencies?: readonly string[];
  first?: readonly string[];
  onSelect: (code: string) => void;
}) {
  const { colors } = useTheme();
  const [search, setSearch] = useState('');
  const [limit, setLimit] = useState(6);
  const options = useMemo(() => {
    const names = currencyNames();
    const codes = new Set([household ?? value, ...first, 'USD', 'CAD', 'EUR', 'GBP', 'AUD', ...currencies]);
    return [...codes].filter((code) => currencies.includes(code)).map((code) => ({
      code, name: names?.of(code) ?? code,
    }));
  }, [currencies, first, household, value]);
  const text = search.trim().toLowerCase();
  const matches = options.filter(({ code, name }) => `${code} ${name}`.toLowerCase().includes(text));
  return (
    <View className="gap-1 rounded-2xl bg-ink-50 p-2 dark:bg-ink-950"
      {...(Platform.OS === 'web' ? { onKeyDownCapture: enterPickerResults } : {})}>
      <Field autoFocus={Platform.OS === 'web'} accessibilityLabel="Search currencies" placeholder="Search by name or code"
        value={search} onChangeText={(input) => { setSearch(input); setLimit(6); }} autoCorrect={false}
        autoCapitalize="none" editable={!disabled} blurOnSubmit={false} submitBehavior="submit"
        onSubmitEditing={() => {
          const exact = matches.find((item) => item.code.toLowerCase() === text);
          const selected = exact ?? (matches.length === 1 ? matches[0] : null);
          if (selected && !disabled) onSelect(selected.code);
        }} />
      {matches.length ? (
        <View role="group" accessibilityLabel="Currency options" className="gap-1"
          {...(Platform.OS === 'web' ? { onKeyDown: movePickerFocus } : {})}>
          {matches.slice(0, limit).map(({ code, name }) => {
            const selected = code === value;
            const isDefault = code === household;
            return (
              <Pressable key={code} accessibilityRole="button"
                accessibilityLabel={`${code}${name !== code ? `, ${name}` : ''}${isDefault ? ', household default' : ''}`}
                accessibilityState={{ selected, disabled }}
                aria-pressed={selected} disabled={disabled}
                onPress={() => onSelect(code)}
                className={`min-h-12 flex-row items-center gap-3 rounded-xl px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 ${
                  selected ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-white dark:hover:bg-ink-800'}`}>
                <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-3 gap-y-1">
                  <Text className="shrink-0 text-sm font-semibold text-ink-900 dark:text-ink-50">{code}</Text>
                  {name !== code || isDefault ? (
                    <View className="min-w-0 max-w-full shrink">
                      {name !== code ? <Text className="text-sm text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">{name}</Text> : null}
                      {isDefault ? <Text className="text-xs text-ink-600 dark:text-ink-400">Household default</Text> : null}
                    </View>
                  ) : null}
                </View>
                {selected ? <DecorativeIcon name="checkmark" color={colors.accent} size={18} /> : null}
              </Pressable>
            );
          })}
        </View>
      ) : null}
      {!matches.length ? (
        <Text accessibilityLiveRegion="polite" className="px-3 py-2 text-sm text-ink-600 dark:text-ink-300">
          {household ? 'No matches. Manual balances require a currency with two decimal places.'
            : 'No matching currency is available for this estimate.'}
        </Text>
      ) : matches.length > limit ? (
        <Pressable accessibilityRole="button" disabled={disabled} onPress={() => setLimit(limit + 12)}
          className="min-h-12 justify-center rounded-xl px-3 focus-visible:ring-2 focus-visible:ring-mint-600">
          <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">Show more currencies</Text>
        </Pressable>
      ) : null}
    </View>
  );
}
