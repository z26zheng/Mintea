import { useMemo, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import type { CsvSourceAccount } from '@mintea/core';

import { enterPickerResults, movePickerRadioFocus } from '../lib/choiceKeyboard';
import { DialogFocusReturn } from './DialogFocusReturn';
import { LedgerActionDialog } from './LedgerActionDialog';
import { Button, Field } from './ui';

const PAGE_SIZE = 12;

function maskedLabel(value: string) {
  const trimmed = value.trim();
  const compact = trimmed.replace(/[\s-]/g, '');
  return /^\d{8,}$/.test(compact) ? `•••• ${compact.slice(-4)}` : trimmed;
}

export function csvSourceAccountLabel(group: CsvSourceAccount) {
  const label = maskedLabel(group.label);
  const institution = group.institution !== label ? group.institution : undefined;
  const detail = group.accountNumber ? `•••• ${group.accountNumber.slice(-4)}`
    : group.label !== group.value && group.value.trim() !== institution ? maskedLabel(group.value).slice(-10)
      : group.value !== group.value.trim() ? `${group.value.length} characters, including spaces` : undefined;
  return [label, detail, institution].filter(Boolean).join(' · ');
}

export function CsvSourceAccountPicker({ groups, selected, onSelect, onClose }: {
  groups: CsvSourceAccount[];
  selected: string | undefined;
  onSelect: (group: CsvSourceAccount) => void;
  onClose: () => void;
}) {
  const [query, setQuery] = useState('');
  const [page, setPage] = useState(0);
  const options = useMemo(() => groups.map((group, index) => ({ group, label: csvSourceAccountLabel(group), index })), [groups]);
  const matches = useMemo(() => {
    const needle = query.trim().toLocaleLowerCase();
    return options.filter(({ label }) => label.toLocaleLowerCase().includes(needle));
  }, [options, query]);
  const start = page * PAGE_SIZE;
  return (
    <LedgerActionDialog title="Choose a source account" onClose={onClose}>
      <DialogFocusReturn />
      <View className="gap-2" {...(Platform.OS === 'web' ? { onKeyDownCapture: enterPickerResults } : {})}>
        {groups.length > PAGE_SIZE ? <Field label="Find a source account" value={query}
          onChangeText={(value) => { setQuery(value); setPage(0); }} /> : null}
        <View role="radiogroup" accessibilityLabel="Source accounts in the CSV" className="gap-2"
          {...(Platform.OS === 'web' ? { onKeyDown: movePickerRadioFocus } : {})}>
          {matches.slice(start, start + PAGE_SIZE).map(({ group, label, index }) => (
            <Pressable key={index} accessibilityRole="radio" aria-checked={selected === group.value}
              accessibilityState={{ checked: selected === group.value, disabled: group.ambiguous }}
              tabIndex={Platform.OS === 'web' && !group.ambiguous ? 0 : undefined}
              disabled={group.ambiguous} onPress={() => onSelect(group)}
              className="min-h-12 justify-center gap-0.5 rounded-lg border border-ink-200 px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50" numberOfLines={2}>{label}</Text>
              <Text className="text-sm text-ink-600 dark:text-ink-300">
                {group.count.toLocaleString()} {group.count === 1 ? 'row' : 'rows'} · Source {index + 1}
                {selected === group.value ? ' · Selected' : ''}
              </Text>
              {group.ambiguous ? <Text className="text-sm text-ink-600 dark:text-ink-300">
                This value combines different account details. Change the source column or split the CSV by account.
              </Text> : null}
            </Pressable>
          ))}
        </View>
      </View>
      {matches.length === 0 ? <Text className="text-sm text-ink-600 dark:text-ink-300">No source accounts match.</Text> : null}
      {matches.length > PAGE_SIZE ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text role="status" accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">
            {start + 1}–{Math.min(start + PAGE_SIZE, matches.length)} of {matches.length}
          </Text>
          <View className="flex-row flex-wrap gap-1">
            <Button label="Previous" variant="ghost" disabled={page === 0} onPress={() => setPage(page - 1)} />
            <Button label="Next" variant="ghost" disabled={start + PAGE_SIZE >= matches.length} onPress={() => setPage(page + 1)} />
          </View>
        </View>
      ) : null}
    </LedgerActionDialog>
  );
}
