import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { maskCsvAccountText, type CsvCategorySuggestion } from '@mintea/core';

import type { CategoryChoices } from '../lib/csvCategoryReview';
import { useInlineFocus } from '../lib/useInlineFocus';
import { Button } from './ui';

const PAGE_SIZE = 6;
const detail = 'max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]';

export function CsvImportCategories({
  suggestions, choices, selectedCount, stale, unavailable, loading, busy, sourceNumber, onToggle, onClear, onRetry,
}: {
  suggestions: readonly CsvCategorySuggestion[];
  choices: CategoryChoices;
  selectedCount: number;
  stale: boolean;
  unavailable: boolean;
  loading: boolean;
  busy: boolean;
  sourceNumber?: string;
  onToggle: (choice: CsvCategorySuggestion) => void;
  onClear: () => void;
  onRetry: () => void;
}) {
  const [page, setPage] = useState(0);
  const focus = useInlineFocus<'heading'>();
  const start = Math.min(page, Math.max(0, Math.ceil(suggestions.length / PAGE_SIZE) - 1)) * PAGE_SIZE;
  const end = Math.min(start + PAGE_SIZE, suggestions.length);
  const canChoose = !loading && !unavailable && !stale;
  const summary = loading ? 'Checking categories…'
    : unavailable ? choices.size ? 'Retry the category check or clear your choices to import without categories.'
      : 'Category matching is unavailable. You can retry or import without categories.'
    : stale ? 'The rows or categories changed. Clear your choices and review the matches again.'
    : !suggestions.length ? 'No unique category names matched. You can categorize these transactions in Activity.'
    : selectedCount ? `Keeping categories on ${selectedCount.toLocaleString()} new ${selectedCount === 1 ? 'transaction' : 'transactions'}.`
    : 'Choose which matching categories to keep on new transactions. You can also skip this step.';
  return (
    <View className="gap-2">
      <Text ref={focus.target('heading')} tabIndex={-1} accessibilityRole="header" aria-level={3}
        className="text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50">
        Matching categories
      </Text>
      <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>{summary}</Text>
      {canChoose ? suggestions.slice(start, end).map((suggestion) => {
        const { category, source, group, lines } = suggestion;
        const checked = choices.has(category.id);
        const count = `${lines.length.toLocaleString()} ${lines.length === 1 ? 'transaction' : 'transactions'}`;
        const label = maskCsvAccountText(source === category.name ? category.name : `${source} → ${category.name}`, sourceNumber);
        return (
          <Pressable key={category.id} accessibilityRole="checkbox" aria-checked={checked}
            accessibilityState={{ checked, disabled: busy }} disabled={busy}
            accessibilityLabel={`Keep ${label}, ${group.name}, ${group.type}, ${count}`}
            onPress={() => onToggle(suggestion)}
            className={`min-h-12 flex-row items-center gap-3 rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${checked
              ? 'border-mint-500 bg-mint-50 dark:border-mint-600 dark:bg-mint-950'
              : 'border-ink-200 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800'}`}>
            <View aria-hidden className={`h-5 w-5 items-center justify-center rounded-md border ${checked
              ? 'border-mint-700 bg-mint-700' : 'border-ink-400 dark:border-ink-500'}`}>
              {checked ? <Text allowFontScaling={false} className="text-sm font-semibold leading-4 text-white">✓</Text> : null}
            </View>
            <View className="min-w-0 flex-1 gap-0.5">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{label}</Text>
              <Text className={detail}>{group.name} · {group.type === 'income' ? 'Income' : 'Expense'} · {count}</Text>
            </View>
          </Pressable>
        );
      }) : null}
      {canChoose && suggestions.length > PAGE_SIZE ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityLiveRegion="polite" className={detail}>
            {start + 1}–{end} of {suggestions.length.toLocaleString()} matches
          </Text>
          <View className="max-w-full flex-row flex-wrap gap-1">
            <Button label="Previous categories" variant="ghost" disabled={!start || busy}
              onPress={() => { focus.request('heading'); setPage(start / PAGE_SIZE - 1); }} />
            <Button label="More categories" variant="ghost" disabled={end === suggestions.length || busy}
              onPress={() => { focus.request('heading'); setPage(start / PAGE_SIZE + 1); }} />
          </View>
        </View>
      ) : null}
      {unavailable || choices.size ? (
        <View className="flex-row flex-wrap gap-2">
          {unavailable ? <Button label="Retry category check" variant="secondary" disabled={busy || loading}
            onPress={() => { focus.request('heading'); onRetry(); }} /> : null}
          {choices.size ? <Button label="Clear category choices" variant="ghost" disabled={busy}
            onPress={() => { focus.request('heading'); setPage(0); onClear(); }} /> : null}
        </View>
      ) : null}
    </View>
  );
}
