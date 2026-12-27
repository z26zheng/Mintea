import { Text, View } from 'react-native';

import { savingsProgressLabel } from './planNavigation';

export function GoalProgress({ name, progress }: { name: string; progress: number }) {
  const label = savingsProgressLabel(progress);
  return (
    <View accessible accessibilityRole="progressbar" accessibilityLabel={`${name} savings progress`}
      accessibilityValue={{ min: 0, max: 100, now: label === '<1%' ? 0 : Number.parseInt(label, 10), text: label === '<1%' ? 'Less than 1%' : label }}
      className="flex-row items-center gap-2">
      <View aria-hidden className="h-2 min-w-0 flex-1 overflow-hidden rounded-full bg-ink-200 dark:bg-ink-800">
        <View className="h-full rounded-full bg-mint-600 dark:bg-mint-400" style={{ width: `${progress * 100}%` }} />
      </View>
      <Text aria-hidden className="min-w-9 shrink text-right text-sm font-semibold tabular-nums text-mint-800 dark:text-mint-200">
        {label}
      </Text>
    </View>
  );
}
