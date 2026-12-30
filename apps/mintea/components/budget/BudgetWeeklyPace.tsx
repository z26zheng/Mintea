import { useState, type Ref } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  formatMoney, type TransactionView, type weeklyBudgetPace,
} from '@mintea/core';
import { useTheme } from '../../lib/theme';
import { SpendingTransactions } from '../SpendingTransactions';
import { Card, IconButton, Money } from '../ui';
import { budgetWeekLabel } from './weeklyBudgetReview';

type Weeks = NonNullable<ReturnType<typeof weeklyBudgetPace<TransactionView>>>;
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

export function BudgetWeeklyPace({ weeks, today, canPlan, openTarget, trigger, compact, monthlyRemainingCents }: {
  weeks: Weeks | null;
  today: string;
  canPlan: boolean;
  openTarget: (week: { start: string; end: string }) => void;
  trigger: Ref<View>;
  compact: boolean;
  monthlyRemainingCents: number | null;
}) {
  const { colors } = useTheme();
  const [selected, setSelected] = useState<string | null>(null);
  const [expanded, setExpanded] = useState(false);
  const [showActivity, setShowActivity] = useState(false);
  const all = weeks ?? [];
  const currentIndex = all.findIndex(({ start, end }) => start <= today && today <= end);
  const defaultIndex = currentIndex >= 0 ? currentIndex : (all[0] && today > all[0].start ? all.length - 1 : 0);
  const selectedIndex = all.findIndex(({ start }) => start === selected);
  const index = selectedIndex < 0 ? defaultIndex : selectedIndex;
  const week = all[index];
  const current = index === currentIndex;
  const open = !compact || expanded;
  const span = week ? budgetWeekLabel(week.start, week.end) : null;
  const pace = !week ? 'Totals unavailable' : week.remainingCents === null ? 'No flexible plan'
    : week.elapsed === 0 ? `${formatMoney(week.remainingCents)} allowance`
      : `${formatMoney(Math.abs(week.remainingCents))} ${week.remainingCents < 0 ? 'over this week' : current ? 'left this week' : 'unspent that week'}`;
  const monthlyConstraint = current && week && week.remainingCents !== null && monthlyRemainingCents != null &&
    (monthlyRemainingCents <= 0 || monthlyRemainingCents < week.remainingCents)
    ? monthlyRemainingCents < 0 ? `${formatMoney(-monthlyRemainingCents)} short for the month`
      : monthlyRemainingCents === 0 ? 'No flexible room left this month' : `${formatMoney(monthlyRemainingCents)} left for the month`
    : null;
  function go(next: number) {
    const period = all[next];
    if (!period) return;
    setSelected(next === defaultIndex ? null : period.start);
    setShowActivity(false);
  }

  return (
    <Card className="min-w-0 overflow-hidden lg:flex-1">
      <View className="flex-row items-center justify-between gap-2 px-3 py-1.5 sm:px-4">
        {compact ? (
          <Pressable accessibilityRole="button" accessibilityLabel={expanded ? 'Weekly pace' : ['Weekly pace', span, pace, monthlyConstraint].filter(Boolean).join(', ')}
            accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded(!expanded)}
            className={`min-h-11 min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
            <View className="min-w-0 flex-1">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Weekly pace</Text>
              {!expanded ? (
                <Text className={`text-xs leading-4 ${week && (week.remainingCents ?? 0) < 0 ? 'text-negative dark:text-red-300' : 'text-ink-600 dark:text-ink-300'}`}>
                  {span ? `${span} · ` : ''}{pace}
                </Text>
              ) : <Text className={muted}>Flexible spending · USD</Text>}
              {!expanded && monthlyConstraint ? (
                <Text className="text-xs leading-4 text-ink-600 dark:text-ink-300">{monthlyConstraint}</Text>
              ) : null}
            </View>
            <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} accessible={false} aria-hidden />
          </Pressable>
        ) : (
          <View className="min-w-0 flex-1 gap-0.5">
            <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Weekly pace</Text>
            <Text className={muted}>Flexible spending · USD</Text>
          </View>
        )}
        {week ? (
          <Pressable ref={trigger} accessibilityRole="button" accessibilityLabel="Plan from a weekly target"
            disabled={!canPlan} accessibilityState={{ disabled: !canPlan }}
            accessibilityHint={`Review a monthly cap for ${span}`} onPress={() => openTarget(week)}
            className={`min-h-11 shrink-0 justify-center rounded-lg bg-mint-50 px-2.5 dark:bg-mint-950 ${focus} ${canPlan ? 'hover:bg-mint-100 dark:hover:bg-mint-900' : 'opacity-50'}`}>
            <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">Plan target</Text>
          </Pressable>
        ) : null}
      </View>
      {open ? (
        <View className="gap-3 border-t border-ink-100 px-3 pb-3 pt-2 dark:border-ink-800 sm:px-4">
          {!week ? <Text className={muted}>Weekly totals need complete posted spending and plan details.</Text> : (
            <>
              <View className="flex-row items-center gap-2 rounded-xl bg-ink-50 p-1 dark:bg-ink-950">
                <IconButton name="chevron-back" label="Previous week" onPress={() => go(index - 1)} disabled={index === 0} />
                <View className="min-w-0 flex-1 items-center gap-0.5" accessibilityLiveRegion="polite" aria-live="polite">
                  <Text className="text-center text-sm font-semibold text-ink-900 dark:text-ink-50">
                    {span}
                  </Text>
                  <Text className="text-center text-xs text-ink-600 dark:text-ink-400">{current ? 'This week' : week.elapsed > 0 ? 'Completed week' : 'Upcoming week'}</Text>
                </View>
                <IconButton name="chevron-forward" label="Next week" onPress={() => go(index + 1)} disabled={index === all.length - 1} />
              </View>
              <View className="flex-row flex-wrap items-start justify-between gap-x-3 gap-y-2">
                <View className="min-w-0 gap-1">
                  <Text className={muted}>{week.spentCents < 0 ? 'Net credit' : 'Net posted'}</Text>
                  {week.elapsed > 0 ? <Money cents={Math.abs(week.spentCents)} size="lg" />
                    : <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">Not started</Text>}
                </View>
                <View className="min-w-0 gap-1">
                  <Text className={muted}>Week allowance</Text>
                  {week.targetCents === null ? <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">No flexible plan</Text>
                    : <Money cents={week.targetCents} size="lg" />}
                </View>
              </View>
              {week.elapsed === 0 || week.targetCents === null || week.remainingCents === null || week.throughCents === null ? null : (
                <View className="gap-2">
                  {week.targetCents > 0 ? (
                    <View className="relative h-2.5" aria-hidden>
                      <View className="h-full overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                        <View className={`h-full rounded-full ${week.remainingCents < 0 ? 'bg-orange-600 dark:bg-orange-300' : 'bg-mint-600 dark:bg-mint-400'}`}
                          style={{ width: `${100 * Math.min(1, Math.max(0, week.spentCents / week.targetCents))}%` }} />
                      </View>
                      {current && week.elapsed < week.days ? <View className="absolute -top-0.5 h-3.5 w-0.5 bg-ink-700 dark:bg-ink-100"
                        style={{ left: `${100 * week.throughCents / week.targetCents}%` }} /> : null}
                    </View>
                  ) : null}
                  <View className="flex-row flex-wrap justify-between gap-x-3 gap-y-1">
                  <Text className={muted}>{current && week.elapsed < week.days
                      ? `${formatMoney(week.throughCents)} paced through ${week.elapsed} of ${week.days} days`
                      : `${week.days} ${week.days === 1 ? 'day' : 'days'} in this month`}</Text>
                  <Text className={`text-sm font-semibold ${week.remainingCents < 0 ? 'text-negative dark:text-red-300' : 'text-mint-800 dark:text-mint-300'}`}>
                      {pace}
                  </Text>
                  </View>
                </View>
              )}
              {monthlyConstraint ? <Text className={`text-sm font-medium ${monthlyRemainingCents != null && monthlyRemainingCents < 0
                ? 'text-negative dark:text-red-300' : 'text-ink-700 dark:text-ink-200'}`}>{monthlyConstraint}</Text> : null}
              {week.transactions.length > 0 ? (
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: showActivity }} aria-expanded={showActivity}
                  accessibilityLabel={showActivity ? 'Hide weekly transactions' : `View ${week.transactions.length} weekly transactions`}
                  onPress={() => setShowActivity((shown) => !shown)} className={`min-h-11 self-start justify-center rounded-lg px-2 ${focus}`}>
                  <Text className="text-sm font-semibold text-mint-800 dark:text-mint-300">
                    {showActivity ? 'Hide transactions' : `View transactions (${week.transactions.length})`}
                  </Text>
                </Pressable>
              ) : null}
            </>
          )}
        </View>
      ) : null}
      {open && week && showActivity ? <SpendingTransactions key={week.start} transactions={week.transactions} showContext currency="USD" /> : null}
    </Card>
  );
}
