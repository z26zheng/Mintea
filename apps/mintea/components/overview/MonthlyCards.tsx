import type { ReactNode } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import Svg, { Path } from 'react-native-svg';
import {
  formatMoney,
  formatShortDate,
  type budgetHeadline,
  type BudgetProgress,
  type DateRange,
  type PeriodSummary,
} from '@mintea/core';
import { palette, useTheme } from '../../lib/theme';
import { cashFlowBars } from '../../lib/overview';
import { spendingDisplay } from '../reports/spendingDisplay';
import { SavingsRateDetails } from '../reports/SavingsRateDetails';
import { displayableSavingsRate, formatSavingsRate, savingsRateNeedsContext } from '../reports/savingsRatePresentation';
import { Card, Money } from '../ui';

/** Fine arcs echo the leaf on the welcome page. They carry no data. */
export function LeafContours({ quiet = false }: { quiet?: boolean } = {}) {
  return (
    <View style={{ pointerEvents: 'none' }} accessible={false} aria-hidden
      className={quiet ? 'absolute -right-2 -top-8 opacity-[0.14] dark:opacity-[0.22]' : 'absolute bottom-0 right-0 opacity-20'}>
      <Svg width={quiet ? 152 : 240} height={quiet ? 133 : 210} viewBox="0 0 240 210" aria-hidden={true}>
        {Array.from({ length: 15 }, (_, i) => (
          <Path key={i} d={quiet
            ? `M 78 170 Q ${209 - i * 7} ${164 - i * 8}, 264 -24`
            : `M ${-90 + i * 14} 254 Q ${178 + i * 6} ${272 - i * 9}, 272 ${-80 + i * 15}`}
            stroke={quiet ? '#52804C' : '#DEEDAA'} fill="none" strokeWidth={quiet ? 1.35 : 0.85} />
        ))}
      </Svg>
    </View>
  );
}

export function BudgetSnapshot({ total, month, summary, irregularCents, overLimitCount = 0, onPress, onStart, variant = 'preview', navigationHint = 'Opens this month in Budget' }: {
  total: BudgetProgress; month: string; summary?: ReturnType<typeof budgetHeadline>; irregularCents?: number; overLimitCount?: number;
  onPress?: (event: GestureResponderEvent) => void; onStart?: () => void; navigationHint?: string;
  variant?: 'overview' | 'preview';
}) {
  const hasPlan = !!summary || total.status !== 'unplanned';
  const start = !hasPlan && irregularCents === undefined ? onStart : undefined;
  const open = start ?? onPress;
  const remaining = summary?.remainingCents ?? total.remainingCents;
  const over = remaining < 0;
  const planned = summary?.limitCents ?? total.plannedCents;
  const posted = summary?.postedCents ?? total.spentCents;
  const reserved = (summary?.fixedCents ?? 0) + (summary?.irregularCents ?? 0);
  const basis = summary?.basis;
  const caption = basis === 'cap' ? `${over ? 'Over the cap' : 'Left under the cap'}${reserved > 0 ? ' after reserves' : ''}`
    : basis === 'flexible' ? over ? 'Over flexible limits' : 'Left for flexible spending'
      : over ? 'Over planned limits' : 'Left in planned categories';
  const used = planned ? Math.max(0, (posted + reserved) / planned) : 0;
  const overview = variant === 'overview';
  const heading = overview || open ? { accessibilityRole: 'header' as const, 'aria-level': 2 } : {};
  return (
    <View className={`relative min-w-0 grow justify-between gap-3 overflow-hidden rounded-[24px] bg-mint-800 dark:bg-mint-900 sm:p-6 ${overview ? 'p-5' : 'min-h-[160px] p-4'}`}>
      <LeafContours />
      <View className="flex-row items-center justify-between gap-2">
        <Text {...heading} className="flex-1 text-lg font-display web:font-bold tracking-tight text-white">{month} budget</Text>
        {open ? <Ionicons name="arrow-forward" size={18} color={palette.mint[200]} accessible={false} aria-hidden /> : null}
      </View>
      {hasPlan ? (
        <>
          <View className="gap-1">
              <Text className={`max-w-full text-[30px] font-semibold leading-10 tracking-[-1px] tabular-nums web:[overflow-wrap:anywhere] ${over ? 'text-orange-200' : 'text-white'}`}>
                {formatMoney(Math.abs(remaining))}
              </Text>
              <Text className="text-sm leading-5 text-mint-100">{caption}</Text>
              {overLimitCount > 0 ? (
                <Text className="text-sm font-semibold leading-5 text-orange-200">
                  {overLimitCount === 1 ? '1 category over its limit' : `${overLimitCount.toLocaleString()} categories over their limits`}
                </Text>
              ) : null}
          </View>
          <View className="gap-2">
            {planned > 0 ? <View aria-hidden className="h-1.5 overflow-hidden rounded-full bg-white/20">
              <View className={`h-full rounded-full ${over ? 'bg-orange-200' : 'bg-mint-300'}`} style={{ width: `${Math.min(used, 1) * 100}%` }} />
            </View> : null}
            <View className="flex-row flex-wrap gap-x-3 gap-y-0.5">
              <Text className="text-xs leading-5 tabular-nums text-mint-100 sm:text-sm">{posted < 0 ? `${formatMoney(-posted)} net credit` : `${formatMoney(posted)} spent`}</Text>
              {reserved > 0 ? <Text className="text-xs leading-5 tabular-nums text-mint-100 sm:text-sm">{formatMoney(reserved)} reserved</Text> : null}
              <Text className="text-xs leading-5 tabular-nums text-mint-100 sm:text-sm">{formatMoney(planned)} limit</Text>
            </View>
          </View>
        </>
      ) : irregularCents !== undefined ? (
        <View className={`gap-1 ${overview ? '' : 'my-4'}`}>
          <Text className="max-w-full text-[30px] font-semibold tracking-[-1px] tabular-nums text-white web:[overflow-wrap:anywhere]">{formatMoney(irregularCents)}</Text>
          <Text className="text-sm leading-5 text-mint-100">Planned for irregular expenses this month</Text>
        </View>
      ) : (
        <View className={overview ? 'gap-1' : 'mt-6 gap-2'}>
          <Text className={`${overview ? 'text-xl' : 'text-2xl'} font-semibold tracking-tight text-white`}>
            {start ? 'Set your first monthly cap' : 'Set your first limit'}
          </Text>
          <Text className="max-w-xs text-sm leading-5 text-mint-100">
            {start ? 'Choose a total spending limit for this month.' : 'Pick a category and decide how much you want to spend this month.'}
          </Text>
        </View>
      )}
      {/* Keep the heading and figures outside the full-card button for heading navigation. */}
      {open ? (
        <Pressable onPress={open} accessibilityRole="button"
          accessibilityLabel={start ? `Set your first monthly cap for ${month}` : `Open ${month} budget`}
          accessibilityHint={start ? 'Opens the monthly cap editor in Budget' : navigationHint}
          className="absolute inset-0 rounded-[22px] hover:bg-white/[0.03] active:bg-white/[0.06] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-300" />
      ) : null}
    </View>
  );
}

export function CashSnapshot({ month, report, range, currency, onPress, variant = 'preview', savingsInReview = false, incomeReview,
  wideLayout = false, navigationHint = 'Opens this month in Reports' }: {
  month: string; report: PeriodSummary; currency: string; onPress?: (event: GestureResponderEvent) => void; variant?: 'overview' | 'preview'; navigationHint?: string;
  range?: DateRange;
  savingsInReview?: boolean;
  incomeReview?: ReactNode;
  wideLayout?: boolean;
}) {
  const { colors } = useTheme();
  const overview = variant === 'overview';
  const bars = report.countedTransactions ? cashFlowBars(report) : [];
  const visibleBars = bars.filter(({ width }) => width !== null && width > 0).length;
  const showBaseline = visibleBars >= (overview ? 2 : 1);
  const compactFlow = overview && bars.length > 0 && !showBaseline && bars.every(({ width }) => width !== null);
  const denseFlow = overview && wideLayout;
  const validNet = Number.isSafeInteger(report.netCents);
  const explainRate = overview && !savingsInReview && savingsRateNeedsContext(report);
  const rate = compactFlow || savingsInReview || explainRate ? null : displayableSavingsRate(report);
  const savings = rate === null ? null : formatSavingsRate(rate);
  const net = overview ? (
    <View className="gap-1">
      {validNet ? (
        <Text
          className="max-w-full text-[30px] font-semibold leading-10 tracking-[-1px] tabular-nums text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]"
        >
          {formatMoney(report.netCents, { currency, signDisplay: 'exceptZero' })}
        </Text>
      ) : <Money cents={report.netCents} currency={currency} />}
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
        {range ? `Posted net cash flow through ${formatShortDate(range.end)}` : 'Net from posted income and spending'}
      </Text>
    </View>
  ) : (
    <View className="flex-row flex-wrap items-center justify-between gap-1 border-t border-ink-100 pt-3 dark:border-ink-800">
      <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">Net cash flow</Text>
      <Money cents={report.netCents} currency={currency} colorize={report.netCents === 0 ? 'none' : 'both'} />
    </View>
  );
  return (
    <Card className="min-w-0 grow overflow-hidden">
      <View className={`grow p-4 ${denseFlow ? 'gap-3 sm:px-6 sm:pb-5 sm:pt-3' : `justify-between ${compactFlow ? 'gap-2 sm:p-5' : 'gap-4 sm:p-6'}`}`}>
        <View className={denseFlow ? 'gap-1' : 'gap-2'}>
          <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
            <Text accessibilityRole="header" aria-level={2}
              className="min-w-0 max-w-full basis-28 grow text-lg font-display web:font-bold tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
              {month} cash flow
            </Text>
            {onPress ? (
              <Pressable accessibilityRole="button" accessibilityHint={navigationHint} onPress={onPress}
                className="min-h-[44px] min-w-[44px] max-w-full flex-row items-center justify-end gap-1.5 rounded-lg px-2 py-1 hover:bg-ink-50 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:active:bg-ink-700 dark:focus-visible:ring-mint-300 android:min-h-[48px] android:min-w-[48px]">
                <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200 web:[overflow-wrap:anywhere]">View report</Text>
                <Ionicons name="arrow-forward" size={16} color={colors.accent} accessible={false} aria-hidden />
              </Pressable>
            ) : null}
          </View>
          {overview && report.countedTransactions ? net : null}
        </View>
        {report.countedTransactions ? (
          <>
            <View className={compactFlow
              ? 'flex-row flex-wrap gap-x-4 gap-y-1.5 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-950'
              : `relative ${overview && !denseFlow ? 'gap-3.5' : 'gap-3'}`}>
              {showBaseline ? <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                className="absolute inset-y-0 left-0 w-px bg-ink-300 dark:bg-ink-600" /> : null}
              {bars.map(({ kind, label, amount, width }) => (
                <View key={kind} className={compactFlow ? 'min-w-0 max-w-full grow basis-[6.5rem]' : 'gap-1.5'}>
                  <View className={compactFlow ? 'gap-0.5' : `flex-row flex-wrap items-center justify-between gap-1 ${showBaseline ? 'pl-2' : ''}`}>
                    <Text className="max-w-full text-sm text-ink-600 dark:text-ink-400">
                      {amount < 0 ? label : overview ? `Net ${label.toLowerCase()}` : label}
                    </Text>
                    {kind === 'spending' && amount < 0 && Number.isSafeInteger(amount) ? (
                      <Text className="max-w-full text-sm font-semibold tabular-nums text-sky-700 dark:text-sky-300 web:[overflow-wrap:anywhere]">
                        {spendingDisplay(amount, currency).amount}
                      </Text>
                    ) : <Money size="sm" cents={amount} currency={currency} />}
                  </View>
                  {showBaseline && width !== null && width > 0 ? (
                    <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
                      className={`h-2 rounded-r-full ${kind === 'income' ? (amount < 0 ? 'bg-negative dark:bg-red-400' : 'bg-mint-600 dark:bg-mint-400')
                        : amount < 0 ? 'bg-sky-600 dark:bg-sky-300' : 'bg-[#7A89DE] dark:bg-[#9BAAF9]'}`}
                      style={{ width: `${width}%` }} />
                  ) : null}
                </View>
              ))}
            </View>
            {overview ? (
              <View className={`flex-row flex-wrap items-center justify-between gap-1 ${compactFlow ? '' : 'border-t border-ink-100 pt-3 dark:border-ink-800'}`}>
                <Text className="text-sm font-medium text-ink-600 dark:text-ink-300">{savings ? 'Savings rate' : 'Posted entries'}</Text>
                <Text className="max-w-full text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                  {savings ?? report.countedTransactions.toLocaleString()}
                </Text>
              </View>
            ) : net}
          </>
        ) : overview ? (
          <View className="grow justify-center gap-2 py-1">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">No posted activity yet</Text>
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Posted income and expenses appear here.</Text>
          </View>
        ) : <Text className="py-5 text-sm leading-5 text-ink-500 dark:text-ink-400">No posted income or spending yet. Pending charges and transfers stay out of these totals.</Text>}
      </View>
      {report.countedTransactions > 0 && explainRate ? <SavingsRateDetails period={report} range={range} currency={currency} /> : null}
      {incomeReview}
    </Card>
  );
}
