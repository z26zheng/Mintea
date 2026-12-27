import { Text, View } from 'react-native';
import { describeIrregularBudget, formatFullDate, formatMoney, formatMonthLabel, type IrregularBudgetSchedule } from '@mintea/core';

import { budgetFundingLabel } from './budgetFundingLabel';

type Cycle = {
  number: number;
  schedule: IrregularBudgetSchedule;
  status?: string;
};

export function BudgetRepeatCycles({ cycles, stopping = false }: { cycles: readonly Cycle[]; stopping?: boolean }) {
  return (
    <View className="overflow-hidden rounded-2xl border border-ink-200 bg-ink-50 dark:border-ink-700 dark:bg-ink-950">
      {cycles.map(({ number, schedule, status }, index) => {
        const start = formatMonthLabel(schedule.startMonth);
        const due = formatMonthLabel(schedule.dueMonth);
        return (
          <View key={number} className={`gap-1.5 p-3.5 ${index ? 'border-t border-ink-200 dark:border-ink-800' : ''}`}>
            <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5">
              <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">
                {start === due ? due : `${start} – ${due}`}
              </Text>
              <Text className="text-xs font-medium text-ink-600 dark:text-ink-400">Cycle {number}{status ? ` · ${status}` : ''}</Text>
            </View>
            <View className="gap-0.5">
              <Text className="text-sm font-medium tabular-nums text-ink-900 dark:text-ink-50">
                {formatMoney(schedule.targetCents)} {schedule.dueDate ? `due ${formatFullDate(schedule.dueDate)}` : `due in ${due}`}
              </Text>
              {!stopping ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                {budgetFundingLabel(describeIrregularBudget(schedule), formatMoney)}
                {schedule.openingCents > 0 ? ` ${formatMoney(schedule.openingCents)} already set aside.` : ''}
              </Text> : null}
            </View>
          </View>
        );
      })}
    </View>
  );
}
