import { useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { isCsvAccountNumberHeader, maskCsvAccountNumber, maskCsvAccountText, type ColumnMapping, type ColumnRole } from '@mintea/core';

import { movePickerRadioFocus } from '../lib/choiceKeyboard';
import { useTheme } from '../lib/theme';
import { SegmentedControl } from './ui';

type EditableRole = 'date' | 'description' | 'amount' | 'debit' | 'credit' | 'direction' | 'currency' | 'sourceAccount';
const labels: Record<EditableRole, string> = {
  date: 'Date', description: 'Description', amount: 'Amount', debit: 'Debit', credit: 'Credit',
  direction: 'Direction', currency: 'Currency', sourceAccount: 'Source account',
};
const modes = [{ value: 'signed', label: 'One amount column' }, { value: 'split', label: 'Debit and credit columns' }] as const;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';

export function CsvColumnMapping({
  header, sample, columns, disabled, lockedCurrency, protectedAccountColumn, detectedSourceAccount, directionAvailable, onChange,
}: {
  header: string[];
  sample: string[];
  columns: ColumnMapping;
  disabled: boolean;
  lockedCurrency: boolean;
  protectedAccountColumn?: number;
  detectedSourceAccount?: number;
  directionAvailable: boolean;
  onChange: (columns: ColumnMapping) => void;
}) {
  const { colors } = useTheme();
  const web = Platform.OS === 'web';
  const [mode, setMode] = useState<'signed' | 'split'>(
    columns.amount === undefined && (columns.debit !== undefined || columns.credit !== undefined) ? 'split' : 'signed',
  );
  const [choosing, setChoosing] = useState<EditableRole | null>(null);
  const [focused, setFocused] = useState<number | null>();
  const opener = useRef<View>(null);
  const amountRoles: EditableRole[] = mode === 'split' ? ['debit', 'credit'] : directionAvailable ? ['amount', 'direction'] : ['amount'];
  const roles: EditableRole[] = ['sourceAccount', 'date', 'description', ...amountRoles, 'currency'];
  const sampleNumber = sample[header.findIndex(isCsvAccountNumberHeader)];
  const title = (index: number) => maskCsvAccountText(header[index]?.trim() ?? '', sampleNumber) || `Column ${index + 1}`;

  function select(role: EditableRole, index?: number) {
    const next = { ...columns };
    if (index === undefined) delete next[role];
    else next[role] = index;
    if (web) opener.current?.focus();
    onChange(next);
    setChoosing(null);
  }

  return (
    <View className="gap-3">
      <SegmentedControl options={[...modes]} value={mode} disabled={disabled} onChange={(next) => {
        if (mode === next) return;
        setMode(next);
        setChoosing(null);
        const mapping = { ...columns };
        const remove: ColumnRole[] = next === 'signed' ? ['debit', 'credit'] : ['amount'];
        for (const role of remove) delete mapping[role];
        onChange(mapping);
      }} />
      <View className="gap-2">
        {roles.map((role) => {
          const selected = role === 'sourceAccount' ? protectedAccountColumn ?? columns[role] ?? detectedSourceAccount : columns[role];
          const open = role === choosing;
          const locked = (role === 'currency' && lockedCurrency) || (role === 'sourceAccount' && protectedAccountColumn !== undefined);
          const allowUnmapped = role !== 'sourceAccount' || detectedSourceAccount === undefined;
          const usedColumns = new Set(Object.entries(columns).filter(([other]) =>
            other !== role && !(role === 'description' && other === 'originalDescription')).map(([, column]) => column));
          const available: (number | null)[] = header.map((_, index) => index).filter((index) => !usedColumns.has(index));
          if (allowUnmapped) available.push(null);
          const current = selected ?? null;
          const initialTabStop = available.includes(current) ? current : available[0];
          const tabStop = focused !== undefined && available.includes(focused) ? focused : initialTabStop;
          return (
            <View key={role} className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
              <Pressable
                ref={web && open ? opener : undefined}
                accessibilityRole="button"
                accessibilityLabel={`${labels[role]} column, ${selected === undefined ? 'Unassigned' : title(selected)}`}
                aria-expanded={open}
                accessibilityState={{ disabled: disabled || locked, expanded: open }}
                disabled={disabled || locked}
                onPress={() => {
                  setFocused(undefined);
                  setChoosing(open ? null : role);
                }}
                className={`min-h-11 flex-row flex-wrap items-center justify-between gap-2 px-3 py-2 ${focus} ${locked ? '' : 'hover:bg-ink-50 dark:hover:bg-ink-800'}`}
              >
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{labels[role]}</Text>
                <View className="min-w-0 flex-1 flex-row items-center justify-end gap-2">
                  <Text numberOfLines={1} className="shrink text-right text-sm text-ink-600 dark:text-ink-300">
                    {selected === undefined ? (role === 'currency' ? 'Use account currency' : role === 'direction' ? 'Use amount signs'
                      : role === 'sourceAccount' ? 'Single-account file' : 'Choose column') : title(selected)}
                  </Text>
                  {!locked ? <Ionicons name={open ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
                </View>
              </Pressable>
              {open ? (
                <View accessibilityRole="radiogroup" accessibilityLabel={`Assign ${labels[role]} column`}
                  className="gap-1 border-t border-ink-200 bg-ink-50 p-2 dark:border-ink-800 dark:bg-ink-950"
                  {...(web ? { onKeyDown: movePickerRadioFocus } : {})}>
                  {header.map((_, index) => {
                    const used = usedColumns.has(index);
                    const rawSample = sample[index]?.trim();
                    const example = rawSample && (isCsvAccountNumberHeader(header[index]!)
                      ? maskCsvAccountNumber(rawSample) : maskCsvAccountText(rawSample, sampleNumber));
                    return (
                      <Pressable key={index} accessibilityRole="radio" aria-checked={selected === index}
                        accessibilityState={{ checked: selected === index, disabled: used || disabled }}
                        {...(web ? { tabIndex: !disabled && index === tabStop ? 0 : -1, onFocus: () => setFocused(index) } : {})}
                        disabled={used || disabled} onPress={() => select(role, index)}
                        className={`min-h-11 justify-center rounded-lg px-3 py-2 ${focus} ${selected === index ? 'bg-mint-100 dark:bg-mint-950' : 'hover:bg-ink-100 dark:hover:bg-ink-800'} ${used ? 'opacity-50' : ''}`}>
                        <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{title(index)}</Text>
                        {example ? <Text numberOfLines={1} className="text-xs text-ink-600 dark:text-ink-400">{example}</Text> : null}
                      </Pressable>
                    );
                  })}
                  {allowUnmapped ? <Pressable accessibilityRole="radio"
                    aria-checked={selected === undefined} accessibilityState={{ checked: selected === undefined, disabled }}
                    {...(web ? { tabIndex: !disabled && tabStop === null ? 0 : -1, onFocus: () => setFocused(null) } : {})}
                    disabled={disabled} onPress={() => select(role)}
                    className={`min-h-11 justify-center rounded-lg px-3 ${focus} hover:bg-ink-100 dark:hover:bg-ink-800`}>
                    <Text className="text-sm text-ink-700 dark:text-ink-300">Leave unmapped</Text>
                  </Pressable> : null}
                </View>
              ) : null}
            </View>
          );
        })}
      </View>
    </View>
  );
}
