import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Pressable, Text, useWindowDimensions, View } from 'react-native';
import { useNavigation } from 'expo-router';
import {
  businessStatementCsv, formatMoney, formatMonthLabel,
  type BusinessCategory, type BusinessStatementData, type TransactionView,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { saveTextFile } from '../../lib/saveFile';
import { useTheme } from '../../lib/theme';
import { SpendingTransactions } from '../SpendingTransactions';
import { Button, Card, DecorativeIcon, EmptyState, ErrorNotice, Money } from '../ui';

const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const caption = 'text-xs leading-4 text-ink-500 dark:text-ink-400';
const rowStyle = 'flex-row items-center gap-3 border-t border-ink-100 px-4 py-3 dark:border-ink-800 sm:px-5';

function ActivityDisclosure({ label, transactions, currency, outsideTotals = 0, children }: {
  label: string;
  transactions: TransactionView[];
  currency: string;
  outsideTotals?: number;
  children?: ReactNode;
}) {
  const [open, setOpen] = useState(false);
  const { colors } = useTheme();
  const count = transactions.length;
  const content = (
    <>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
        <Text className={caption}>{count.toLocaleString()} {count === 1 ? 'entry' : 'entries'}</Text>
        {outsideTotals ? (
          <Text className={caption}>{outsideTotals.toLocaleString()} uncategorized {outsideTotals === 1 ? 'entry' : 'entries'} outside totals</Text>
        ) : null}
      </View>
      {children}
      {count ? <DecorativeIcon name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} /> : null}
    </>
  );
  return (
    <>
      {count ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
          onPress={() => setOpen((previous) => !previous)}
          className={`${rowStyle} min-h-12 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 dark:hover:bg-ink-800`}>
          {content}
        </Pressable>
      ) : <View className={rowStyle}>{content}</View>}
      {open ? <SpendingTransactions transactions={transactions} currency={currency} showContext /> : null}
    </>
  );
}

function CategorySection({ label, rows, currency }: { label: string; rows: BusinessCategory[]; currency: string }) {
  return (
    <Card className="min-w-0 flex-1 overflow-hidden sm:rounded-[22px]">
      <Text accessibilityRole="header" aria-level={3} className={`${heading} px-4 py-4 sm:px-5`}>{label}</Text>
      {rows.length ? rows.map((row) => (
        <ActivityDisclosure key={row.id} label={row.name} transactions={row.transactions} currency={currency}>
          <View className="max-w-[50%] shrink-0 items-end">
            <Money cents={row.cents} currency={currency} size="sm" className="text-right" />
          </View>
        </ActivityDisclosure>
      )) : <Text className={`${detail} px-4 pb-4 sm:px-5`}>No matching entries.</Text>}
    </Card>
  );
}

export function BusinessStatement({ statement, currency, filename, canExport, verifyExport }: {
  statement: BusinessStatementData;
  currency: string;
  filename: string;
  canExport: boolean;
  verifyExport: (signal: AbortSignal) => Promise<BusinessStatementData | null>;
}) {
  const { isCurrentSession } = useAuth();
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const navigation = useNavigation();
  const { fontScale } = useWindowDimensions();
  const pendingExport = useRef<AbortController | null>(null);
  useLayoutEffect(() => {
    setSaving(false);
    return () => {
      pendingExport.current?.abort();
      pendingExport.current = null;
    };
  }, [canExport, statement]);
  const count = statement.activity.length;
  const uncategorizedIds = new Set(statement.uncategorized.map(({ id }) => id));
  const tileClass = `gap-1 px-4 py-4 sm:px-5 ${fontScale <= 1.4 ? 'min-w-[142px] flex-1' : ''}`;

  async function exportCsv() {
    if (pendingExport.current || !canExport || !navigation.isFocused()) return;
    const controller = new AbortController();
    const isCurrent = () => !controller.signal.aborted && navigation.isFocused() && isCurrentSession();
    const unsubscribe = navigation.addListener('blur', () => controller.abort());
    pendingExport.current = controller;
    setSaving(true);
    setError(null);
    try {
      const reviewedCsv = businessStatementCsv(statement);
      const current = await verifyExport(controller.signal);
      if (!isCurrent()) return;
      if (!current || businessStatementCsv(current) !== reviewedCsv) {
        throw new Error('The statement changed. Refresh Reports and review the new totals before exporting.');
      }
      await saveTextFile(filename, reviewedCsv, 'text/csv', isCurrent);
    } catch (caught) {
      if (isCurrent()) setError(caught instanceof Error ? caught.message : 'The CSV couldn’t be saved.');
    } finally {
      unsubscribe();
      if (pendingExport.current === controller) {
        pendingExport.current = null;
        setSaving(false);
      }
    }
  }

  return (
    <View className="gap-4 sm:gap-5">
      <Card className="overflow-hidden sm:rounded-[22px]">
        <View className="gap-3 px-4 pb-4 pt-5 sm:px-5">
          <View className="flex-row flex-wrap items-start justify-between gap-3">
            <View className="min-w-0 flex-1 basis-52 gap-1">
              <Text accessibilityRole="header" aria-level={2} className={heading}>Business &amp; rental statement</Text>
              <Text className={detail}>{statement.tags.join(' · ')}</Text>
            </View>
            {count ? <Button label="Export statement CSV" variant="secondary" disabled={!canExport}
              loading={saving} onPress={() => { void exportCsv(); }} /> : null}
          </View>
          {error ? <ErrorNotice message={error} /> : null}
          {count ? <Text className={caption}>{count.toLocaleString()} posted {count === 1 ? 'entry' : 'entries'} · {currency}</Text> : null}
        </View>
        {count ? <>
          <View className={`border-t border-ink-100 dark:border-ink-800 ${fontScale <= 1.4 ? 'flex-row flex-wrap' : ''}`}>
            <View className={`${tileClass} bg-mint-50 dark:bg-mint-950/70`}>
              <Text className={detail}>Net income</Text>
              <Money cents={statement.netCents} currency={currency} size="lg" colorize="both" />
            </View>
            <View className={tileClass}>
              <Text className={detail}>Income</Text>
              <Money cents={statement.incomeCents} currency={currency} size="lg" />
            </View>
            <View className={tileClass}>
              <Text className={detail}>Expenses</Text>
              <Money cents={statement.expenseCents} currency={currency} size="lg" />
            </View>
          </View>
          {statement.uncategorized.length ? (
            <ActivityDisclosure label="Needs an income or expense category" transactions={statement.uncategorized} currency={currency}>
              <Text className={caption}>Outside totals</Text>
            </ActivityDisclosure>
          ) : null}
        </> : (
          <EmptyState icon="pricetag-outline" title="No matching posted activity"
            message="Review the selected tags, dates, currency, and filters to find your business or rental activity." />
        )}
      </Card>

      {count ? <>
        <View className={`gap-4 sm:gap-5 ${fontScale <= 1.4 ? 'sm:flex-row sm:items-start' : ''}`}>
          <CategorySection label="Income breakdown" rows={statement.incomeCategories} currency={currency} />
          <CategorySection label="Expense breakdown" rows={statement.expenseCategories} currency={currency} />
        </View>
        <Card className="overflow-hidden sm:rounded-[22px]">
          <Text accessibilityRole="header" aria-level={3} className={`${heading} px-4 py-4 sm:px-5`}>Months with posted activity</Text>
          {statement.months.filter((month) => month.transactions.length > 0).map((month) => {
            const transactions = month.transactions.filter(({ id }) => !uncategorizedIds.has(id));
            return (
              <ActivityDisclosure key={month.date} label={formatMonthLabel(month.date)} transactions={transactions}
                currency={currency} outsideTotals={month.transactions.length - transactions.length}>
                <View className="min-w-0 flex-[2] items-end gap-1 sm:flex-row sm:flex-wrap sm:justify-end sm:gap-x-8">
                  <Text className={`max-w-full text-right web:[overflow-wrap:anywhere] ${caption}`}>Income {formatAmount(month.incomeCents, currency)}</Text>
                  <Text className={`max-w-full text-right web:[overflow-wrap:anywhere] ${caption}`}>Expenses {formatAmount(month.expenseCents, currency)}</Text>
                  <Text className="max-w-full text-right text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">Net {formatAmount(month.netCents, currency)}</Text>
                </View>
              </ActivityDisclosure>
            );
          })}
        </Card>
      </> : null}
    </View>
  );
}

function formatAmount(cents: number, currency: string) {
  return Number.isSafeInteger(cents) ? formatMoney(cents, { currency }) : 'unavailable';
}
