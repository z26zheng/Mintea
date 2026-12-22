import type { Ref } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../../lib/theme';
import { Button } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const action = 'min-h-11 min-w-0 max-w-full flex-row items-center justify-center gap-1.5 rounded-xl py-2 active:opacity-80';
const label = 'min-w-0 shrink text-center text-sm font-semibold web:[overflow-wrap:anywhere]';
const compactGap = 8;

export function OverviewActions({ add, addRef, weekly, review, queue, issue, retry, width, fontScale, firstTransaction = false, needsAccount = false }: {
  add: () => void;
  addRef?: Ref<View>;
  weekly: (event: GestureResponderEvent) => void;
  review: { count: number; more: boolean } | null;
  queue: () => void;
  issue: string | null;
  retry: () => void;
  width: number;
  fontScale: number;
  firstTransaction?: boolean;
  needsAccount?: boolean;
}) {
  const { colors } = useTheme();
  const count = review?.count ?? 0;
  const hasReview = count > 0;
  const visibleCount = `${count}${review?.more ? '+' : ''}`;
  const queueLabel = `${visibleCount} ${count === 1 && !review?.more ? 'transaction to review' : 'transactions to review'}`;
  const readableWidth = width / Math.max(1, fontScale);
  const stacked = readableWidth < 272;
  const short = !stacked && readableWidth < (hasReview ? 588 : 368);
  const size = short ? 'px-1' : 'px-3.5';
  // Use definite widths for the compact row. Percentage flex bases in a
  // wrapping Yoga row can squeeze the review label into a narrow column.
  const compactWidth = width - compactGap * (hasReview ? 2 : 1);
  const addWidth = Math.floor(compactWidth * (hasReview ? 0.26 : 0.44));
  const weeklyWidth = hasReview ? Math.floor(compactWidth * 0.33) : compactWidth - addWidth;
  const icon = !short || readableWidth >= 366;
  // On Android an intrinsic text width rounded down during the transition
  // from two actions to three can wrap "week" below a one-line measurement.
  // Give the label its own space without pushing the icon to the edge.
  const weeklyLabelWidth = short ? Math.min(Math.ceil(74 * Math.max(1, fontScale)), weeklyWidth - (icon ? 32 : 10)) : undefined;
  const addLabel = needsAccount ? 'Add manual account' : firstTransaction ? 'Add your first transaction' : 'Add transaction';
  return (
    <View className="min-w-0 max-w-full gap-1.5">
      <View className={stacked ? 'gap-1.5' : short ? 'min-w-0 max-w-full flex-row' : 'min-w-0 max-w-full flex-row flex-wrap gap-2'}
        style={short ? { columnGap: compactGap } : undefined}>
        <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={addLabel} onPress={add}
          style={short ? { width: addWidth } : undefined}
          className={`${action} ${size} bg-mint-600 hover:bg-mint-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
          <Ionicons name="add" size={18} color="#FFFFFF" accessible={false} aria-hidden />
          <Text className={`${label} text-white`}>{short && needsAccount ? 'Add account' : short && !firstTransaction ? 'Add' : addLabel}</Text>
        </Pressable>
        <Pressable accessibilityRole="button" accessibilityLabel={short ? 'This week, weekly review' : 'Weekly review'} onPress={weekly}
          style={short ? { width: weeklyWidth } : undefined}
          className={`${action} ${size} border border-ink-200 bg-white hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${focus}`}>
          {icon ? <Ionicons name="calendar-outline" size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
          <Text style={short ? { width: weeklyLabelWidth } : undefined}
            className={`${label} text-ink-900 dark:text-ink-50`}>{short ? 'This week' : 'Weekly review'}</Text>
        </Pressable>
        {hasReview ? (
          <Pressable accessibilityRole="button" accessibilityLabel={short ? `${visibleCount} to review, transactions marked for review` : queueLabel}
            accessibilityHint="Opens transactions marked for review" onPress={queue}
            style={short ? { width: compactWidth - addWidth - weeklyWidth } : undefined}
            className={`${action} ${size} bg-mint-100 hover:bg-mint-200 dark:bg-mint-950 dark:hover:bg-mint-900 ${focus}`}>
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
