import { useState, type ReactNode } from 'react';
import { Pressable, Text, View } from 'react-native';
import { type CategoryBreakdown } from '@mintea/core';

import { SpendingTransactions } from '../SpendingTransactions';
import { Card, DecorativeIcon, Divider, SegmentedControl } from '../ui';
import { ReportList } from './ReportList';
import { spendingDisplay } from './spendingDisplay';

type BreakdownFilter = 'all' | 'spending' | 'credit';

const modes = [
  { value: 'all', label: 'All groups' },
  { value: 'spending', label: 'Net spending' },
  { value: 'credit', label: 'Net credits' },
] as const;
const percent = new Intl.NumberFormat(undefined, { style: 'percent', maximumFractionDigits: 1 });
const supportingText = 'text-xs text-ink-600 dark:text-ink-300';

export function ReportBreakdown({ breakdown, currency, groupPicker, stacked = false }: {
  breakdown: CategoryBreakdown;
  currency: string;
  groupPicker?: ReactNode;
  stacked?: boolean;
}) {
  const [filter, setFilter] = useState<BreakdownFilter>('all');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  const total = spendingDisplay(breakdown.totalCents, currency);
  const rows = breakdown.rows;
  const hasCredits = rows.some(({ amountCents }) => amountCents < 0);
  const currentFilter = hasCredits ? filter : 'all';
  const items = rows.filter(({ amountCents }) => currentFilter === 'all' || (currentFilter === 'credit' ? amountCents < 0 : amountCents > 0));

  return (
    <Card className="min-w-0 overflow-hidden">
      <View className={`gap-3 px-4 pb-3 pt-4 sm:px-5 ${stacked ? 'web:!px-[16px]' : ''}`}>
        <View className="flex-row flex-wrap items-center justify-between gap-2">
          <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Spending breakdown</Text>
          {groupPicker}
        </View>
        {rows.length ? (
          <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-950">
            <Text className="max-w-full text-sm font-medium text-ink-700 dark:text-ink-200">{total.label} across all groups</Text>
            <Text className={`max-w-full text-lg font-semibold tabular-nums web:[overflow-wrap:anywhere] ${total.credit ? 'text-sky-700 dark:text-sky-300' : 'text-ink-900 dark:text-ink-50'}`}>
              {total.valid ? total.amount : 'Unavailable'}
            </Text>
          </View>
        ) : null}
        {hasCredits ? <SegmentedControl options={[...modes]} columns={stacked ? 1 : undefined} value={currentFilter} onChange={(mode) => {
          setFilter(mode);
          setExpandedId(null);
        }} /> : null}
      </View>
      {!items.length ? (
        <Text className="px-4 pb-4 text-sm text-ink-600 dark:text-ink-300">
          {rows.length ? 'No groups have positive net spending in this period.' : 'No posted expenses or credits in this period.'}
        </Text>
      ) : (
        <ReportList key={currentFilter} items={items.map((row) => ({ ...row, name: row.label }))} noun="group" controlsClassName="px-4 pb-2 sm:px-5">
          {(row) => {
            const expanded = expandedId === row.id;
            const value = spendingDisplay(row.amountCents, currency);
            const detail = !value.valid ? 'Exact total unavailable' : value.credit ? 'Net credit' : row.amountCents === 0
              ? 'Offset by credits' : row.share > 0 ? `${percent.format(row.share)} of positive spending` : 'Share unavailable';
            return (
              <View key={row.id}>
                <Divider />
                <Pressable onPress={() => setExpandedId(expanded ? null : row.id)} accessibilityRole="button"
                  aria-expanded={expanded} accessibilityState={{ expanded }}
                  accessibilityLabel={`${row.label}, ${value.amount} ${currency}, ${detail}, ${row.transactionCount} posted ${row.transactionCount === 1 ? 'entry' : 'entries'}`}
                  className={`min-h-14 flex-row items-center gap-2.5 px-4 py-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 sm:px-5 ${stacked ? 'flex-wrap web:!px-[16px]' : ''} ${expanded
                    ? 'bg-mint-50 dark:bg-mint-950/70' : 'hover:bg-ink-50 dark:hover:bg-ink-800/60'}`}>
                  <View className={stacked ? 'w-full gap-1' : 'min-w-0 flex-1 gap-1'}>
                    <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{row.label}</Text>
                    <Text className={supportingText}>{row.transactionCount.toLocaleString()} posted {row.transactionCount === 1 ? 'entry' : 'entries'}</Text>
                    {row.share > 0 ? (
                      <View aria-hidden className="mt-0.5 h-1.5 max-w-56 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                        <View className="h-full rounded-full bg-mint-600 dark:bg-mint-400" style={{ width: `${row.share * 100}%` }} />
                      </View>
                    ) : null}
                  </View>
                  <View className={stacked ? 'min-w-0 flex-1' : 'max-w-[46%] items-end'}>
                    <Text className={`${stacked ? '' : 'text-right'} text-sm font-semibold tabular-nums web:[overflow-wrap:anywhere] ${value.credit ? 'text-sky-700 dark:text-sky-300' : 'text-ink-900 dark:text-ink-50'}`}>{value.amount}</Text>
                    <Text className={`${stacked ? '' : 'text-right'} ${supportingText}`}>{detail}</Text>
                  </View>
                  <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color="#71877E" />
                </Pressable>
                {expanded ? <SpendingTransactions transactions={row.transactions} showContext currency={currency} /> : null}
              </View>
            );
          }}
        </ReportList>
      )}
    </Card>
  );
}
