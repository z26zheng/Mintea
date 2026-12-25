import { useState, type Ref } from 'react';
import { Pressable, Text, View } from 'react-native';
import { csvSourceAccountLabel, type AccountRow, type CsvSourceAccount } from '@mintea/core';

import { csvSourceProgressStatus, type CsvSourceProgress } from '../lib/csvImportChecklist';
import { accountChoiceLabel, type AccountQualifiers } from '../lib/accountDisambiguation';
import { Button, Card } from './ui';

const PAGE_SIZE = 6;
const muted = 'max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';
const statuses = {
  unmapped: 'Choose a destination', mapped: 'Preview still needed', unavailable: 'Verify the previous destination again',
  review: 'Review remaining rows', imported: 'Imported', matched: 'Already in the destination',
};

export function CsvImportChecklist({ groups, mappings, accounts, unassigned, unassignedGuidance, selected, onSelect, busy, headingRef, qualifiers }: {
  groups: readonly CsvSourceAccount[];
  mappings: ReadonlyMap<string, CsvSourceProgress>;
  accounts: readonly AccountRow[];
  unassigned: number;
  unassignedGuidance?: string;
  selected?: string;
  onSelect: (group: CsvSourceAccount) => void;
  busy: boolean;
  headingRef?: Ref<Text>;
  qualifiers?: AccountQualifiers;
}) {
  const [page, setPage] = useState(0);
  const eligible = new Map(accounts.map((account) => [account.id, account]));
  const labels = new Map<string, number>();
  const rows = groups.map((group) => {
    const label = csvSourceAccountLabel(group);
    labels.set(label, (labels.get(label) ?? 0) + 1);
    const progress = mappings.get(group.value);
    const status = csvSourceProgressStatus(progress, progress ? eligible.get(progress.destination.id) : undefined);
    return { group, label, progress, status };
  });
  const completed = rows.filter(({ group, status }) => !group.ambiguous && (status === 'imported' || status === 'matched')).length;
  const start = Math.min(page, Math.floor((rows.length - 1) / PAGE_SIZE)) * PAGE_SIZE;

  return (
    <Card className="gap-3 p-4 sm:p-5">
      <View className="flex-row flex-wrap items-baseline justify-between gap-2">
        <Text ref={headingRef} tabIndex={-1} accessibilityRole="header" aria-level={2}
          className="max-w-full text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50">Migration checklist</Text>
        <Text accessibilityLiveRegion="polite" className={muted}>{completed.toLocaleString()} of {rows.length.toLocaleString()} sources complete</Text>
      </View>
      <Text className={muted}>Preview and confirm each account separately. This checklist clears when you close Import or change files.</Text>
      {unassigned > 0 ? <Text className={muted}>
        {unassigned.toLocaleString()} {unassigned === 1 ? 'line is' : 'lines are'} excluded because the source account is unclear.
        {unassignedGuidance ? ` ${unassignedGuidance}` : ''}
      </Text> : null}
      <View className="gap-2">
        {rows.slice(start, start + PAGE_SIZE).map(({ group, label, progress, status }, index) => {
          const active = group.value === selected;
          const caption = group.ambiguous ? 'Source values overlap. Change the source column or split the CSV by account.' : statuses[status];
          const outcome = status === 'unavailable' ? undefined : progress?.outcome;
          const destinationLabel = progress ? accountChoiceLabel(progress.destination, qualifiers) : undefined;
          const details = outcome ? [
            outcome.imported ? `${outcome.imported.toLocaleString()} imported` : '',
            outcome.exact ? `${outcome.exact.toLocaleString()} exact ${outcome.exact === 1 ? 'match' : 'matches'}` : '',
            outcome.possible ? `${outcome.possible.toLocaleString()} possible ${outcome.possible === 1 ? 'match' : 'matches'}` : '',
            outcome.pendingBank ? `${outcome.pendingBank.toLocaleString()} awaiting bank posting` : '',
            outcome.pending ? `${outcome.pending.toLocaleString()} ready to import` : '',
            outcome.skipped ? `${outcome.skipped.toLocaleString()} skipped` : '',
          ].filter(Boolean).join(' · ') : '';
          return (
            <Pressable key={group.value} accessibilityRole="button"
              accessibilityState={{ selected: active, disabled: busy || group.ambiguous }}
              aria-current={active ? 'step' : undefined}
              accessibilityLabel={[`Source ${start + index + 1}`, label, caption, destinationLabel, details].filter(Boolean).join(', ')}
              disabled={busy || group.ambiguous} onPress={() => onSelect(group)}
              className={`min-h-12 gap-0.5 rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${active
                ? 'border-mint-300 bg-mint-50 dark:border-mint-800 dark:bg-mint-950'
                : 'border-ink-200 bg-white hover:bg-ink-50 dark:border-ink-800 dark:bg-ink-900'}`}>
              <View className="flex-row flex-wrap items-baseline justify-between gap-x-2">
                <Text className="min-w-0 max-w-full shrink text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                  {label}{(labels.get(label) ?? 0) > 1 ? ` · Source ${start + index + 1}` : ''}
                </Text>
                <Text className="text-xs font-medium text-mint-800 dark:text-mint-300">{active ? 'Selected' : caption}</Text>
              </View>
              {active ? <Text className={muted}>{caption}</Text> : null}
              {progress ? <Text className={muted}>
                {status === 'unavailable' ? 'Previous destination' : 'Destination'}: {destinationLabel} · {progress.destination.currency}
              </Text> : null}
              {details ? <Text className="text-xs text-ink-600 dark:text-ink-300">{details}</Text> : null}
            </Pressable>
          );
        })}
      </View>
      {rows.length > PAGE_SIZE ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityLiveRegion="polite" className={muted}>{start + 1}–{Math.min(start + PAGE_SIZE, rows.length)} of {rows.length}</Text>
          <View className="max-w-full flex-row flex-wrap gap-1">
            <Button label="Previous sources" variant="ghost" disabled={busy || start === 0} onPress={() => setPage(start / PAGE_SIZE - 1)} />
            <Button label="More sources" variant="ghost" disabled={busy || start + PAGE_SIZE >= rows.length} onPress={() => setPage(start / PAGE_SIZE + 1)} />
          </View>
        </View>
      ) : null}
    </Card>
  );
}
