import type { Ref } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../../lib/theme';
import { Button } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const action = 'min-h-11 min-w-0 max-w-full flex-row items-center justify-center gap-1.5 rounded-xl py-2 active:opacity-80';
const label = 'min-w-0 shrink text-center text-sm font-semibold web:[overflow-wrap:anywhere]';

export function OverviewActions({ add, addRef, weekly, review, queue, issue, retry, readableWidth, firstTransaction = false, needsAccount = false }: {
  add: () => void;
  addRef?: Ref<View>;
  weekly: (event: GestureResponderEvent) => void;
  review: { count: number; more: boolean } | null;
  queue: () => void;
  issue: string | null;
  retry: () => void;
  readableWidth: number;
  firstTransaction?: boolean;
  needsAccount?: boolean;
}) {
  const { colors } = useTheme();
  const count = review?.count ?? 0;
  const visibleCount = `${count}${review?.more ? '+' : ''}`;
  const queueLabel = `${visibleCount} ${count === 1 && !review?.more ? 'transaction to review' : 'transactions to review'}`;
  // Fit all three actions on small phones. At larger text sizes let each
  // label take the full width instead of shrinking type or touch targets.
  const stacked = readableWidth < 252;
  const short = !stacked && readableWidth < (review ? 588 : 368);
  const size = short ? 'flex-1 px-1' : 'px-3.5';
  const icon = !short || readableWidth >= 366;
  const addLabel = needsAccount ? 'Add manual account' : firstTransaction ? 'Add your first transaction' : 'Add transaction';
  return (
    <View className="min-w-0 max-w-full gap-1.5">
      <View className={stacked ? 'gap-1.5' : 'min-w-0 max-w-full flex-row flex-wrap gap-2'}>
        <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={addLabel} onPress={add}
          className={`${action} ${short ? 'flex-[0.8] px-1' : size} bg-mint-600 hover:bg-mint-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
          <Ionicons name="add" size={18} color="#FFFFFF" accessible={false} aria-hidden />
          <Text className={`${label} text-white`}>{short && needsAccount ? 'Add account' : short && !firstTransaction ? 'Add' : addLabel}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={short ? 'This week, weekly review' : 'Weekly review'} onPress={weekly}
          className={`${action} ${size} border border-ink-200 bg-white hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${focus}`}>
          {icon ? <Ionicons name="calendar-outline" size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
          <Text className={`${label} text-ink-900 dark:text-ink-50`}>{short ? 'This week' : 'Weekly review'}</Text>
        </Pressable>
        {review && count > 0 ? (
          <Pressable accessibilityRole="button" accessibilityLabel={short ? `${visibleCount} to review, transactions marked for review` : queueLabel}
            accessibilityHint="Opens transactions marked for review" onPress={queue}
            className={`${action} ${short ? 'flex-[1.25] px-1' : size} bg-mint-100 hover:bg-mint-200 dark:bg-mint-950 dark:hover:bg-mint-900 ${focus}`}>
            {icon ? <Ionicons name="file-tray-outline" size={17} color={colors.accent} accessible={false} aria-hidden /> : null}
            <Text className={`${label} text-mint-900 dark:text-mint-100`}>
              {short ? `${visibleCount} to review` : queueLabel}
            </Text>
          </Pressable>
        ) : null}
      </View>
      {!review && issue ? (
        <View className="min-w-0 max-w-full flex-row flex-wrap items-center gap-x-2">
          <Text accessibilityLiveRegion="polite" className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300">{issue}</Text>
          <Button label="Check review queue" variant="ghost" onPress={retry} />
        </View>
      ) : null}
    </View>
  );
}
