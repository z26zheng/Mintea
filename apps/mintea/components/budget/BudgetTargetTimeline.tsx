import { useMemo, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  formatFullDate, formatMoney, formatMonthLabel, irregularBudgetTarget, irregularBudgetTimeline, IRREGULAR_REPEAT_CADENCES,
  type BudgetIrregularTargetRow, type CategoryRow,
} from '@mintea/core';

import { useInlineFocus } from '../../lib/useInlineFocus';
import { useTheme } from '../../lib/theme';
import { Button, Money } from '../ui';

const MONTHS_PER_PAGE = 4;
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

export function BudgetTargetTimeline({ today, targets, categoryById, eligibleIds, onOpenMonth }: {
  today: string;
  targets: readonly BudgetIrregularTargetRow[];
  categoryById: ReadonlyMap<string, CategoryRow>;
  eligibleIds: ReadonlySet<string>;
  onOpenMonth: (month: string, target: BudgetIrregularTargetRow) => void;
}) {
  const { colors } = useTheme();
  const page = useInlineFocus();
  const [count, setCount] = useState(MONTHS_PER_PAGE);
  const timeline = useMemo(() => {
    try {
      return irregularBudgetTimeline(targets.filter(({ category_id }) => eligibleIds.has(category_id))
        .map((target) => ({ target, schedule: irregularBudgetTarget(target) })), today);
    } catch {
      return null;
    }
  }, [eligibleIds, targets, today]);
  if (!timeline) return <Text accessibilityRole="alert" className={muted}>Some target dates or amounts could not be verified. Review the targets in their selected months.</Text>;
  if (!timeline.length) return <Text className={muted}>No upcoming expenses or set-asides in budget categories.</Text>;

  return (
    <View className="gap-3">
      <Text className={muted}>From {formatFullDate(today)}. Set-asides are planned reserves. Expected expenses show the full target.</Text>
      {timeline.slice(0, count).map(({ month, entries, expenseCents, hasExpenses, reserveCents }) => (
        <View key={month} className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
          <View className="gap-1 bg-ink-50 px-3 py-2.5 dark:bg-ink-800/70 sm:px-4">
            <Text ref={page.target(month)} tabIndex={-1} accessibilityRole="header" aria-level={3} className={title}>{formatMonthLabel(month)}</Text>
            <View className="flex-row flex-wrap gap-x-4 gap-y-0.5">
              {hasExpenses ? <Text className={muted}>
                Expected expenses <Text className={title}>{expenseCents === null ? 'Out of range' : formatMoney(expenseCents)}</Text>
              </Text> : null}
              {reserveCents !== 0 ? <Text className={muted}>
                Set-asides for later months <Text className={title}>{reserveCents === null ? 'Out of range' : formatMoney(reserveCents)}</Text>
              </Text> : null}
            </View>
          </View>
          {entries.map(({ target, dueOn, exactDay, setAsideCents, expenseCents }) => {
            const name = categoryById.get(target.category_id)?.name ?? 'Budget category';
            const repeat = target.repeat_cadence && target.cycle_number !== null
              ? `${IRREGULAR_REPEAT_CADENCES[target.repeat_cadence].label} · Cycle ${target.cycle_number}` : null;
            const expense = expenseCents !== null;
            const amount = expenseCents ?? setAsideCents;
            const due = exactDay ? `due ${formatFullDate(dueOn)}` : `due by month end, ${formatFullDate(dueOn)}`;
            const detail = expense ? `Expected expense · ${due}` : `Planned set-aside · expense ${due}`;
            const wrapUp = expense && setAsideCents > 0 ? `Includes ${formatMoney(setAsideCents)} in final planned funding` : null;
            return (
              <Pressable key={target.id} accessibilityRole="button" accessibilityHint={`Open the target in ${formatMonthLabel(month)} budget`}
                accessibilityLabel={[name, repeat, formatMoney(amount), detail, wrapUp].filter(Boolean).join(', ')}
                onPress={() => onOpenMonth(month, target)}
                className={`min-h-11 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 border-t border-ink-100 px-3 py-2.5 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800/50 sm:px-4 ${focus}`}>
                <View className="min-w-[140px] flex-1 gap-0.5">
                  <Text className={title}>{name}</Text>
                  <Text className={muted}>{detail}</Text>
                  {wrapUp ? <Text className={muted}>{wrapUp}</Text> : null}
                  {repeat ? <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{repeat}</Text> : null}
                </View>
                <View className="max-w-full flex-row items-center gap-2">
                  <Money cents={amount} size="sm" />
                  <Ionicons name="chevron-forward" size={16} color={colors.textMuted} accessible={false} aria-hidden />
                </View>
              </Pressable>
            );
          })}
        </View>
      ))}
      {count < timeline.length ? <Button label="Show more months" variant="secondary" className="self-start"
        onPress={() => {
          page.request(timeline[count]!.month);
          setCount((visible) => Math.min(timeline.length, visible + MONTHS_PER_PAGE));
        }} /> : null}
    </View>
  );
}
