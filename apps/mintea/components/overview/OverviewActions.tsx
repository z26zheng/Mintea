import type { ReactNode, Ref } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../../lib/theme';
import { Button } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const action = 'min-w-0 max-w-full flex-row items-center justify-center rounded-xl py-2 active:opacity-80';
const label = 'min-w-0 shrink text-center font-semibold web:[overflow-wrap:anywhere]';
const compactGap = 8;

export const weeklyReviewLabels = {
  full: { label: 'Weekly review', accessibilityLabel: 'Weekly review' },
  compact: { label: 'Week recap', accessibilityLabel: 'Week recap, weekly review' },
};

export function OverviewActions({ add, addRef, weekly, review, queue, issue, retry, width, fontScale, firstTransaction = false, needsAccount = false, controls, phoneToolbar = false }: {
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
  controls?: ReactNode;
  phoneToolbar?: boolean;
}) {
  const { colors } = useTheme();
  const count = review?.count ?? 0;
  const hasReview = count > 0;
  const visibleCount = `${count}${review?.more ? '+' : ''}`;
  const queueLabel = `${visibleCount} ${count === 1 && !review?.more ? 'transaction to review' : 'transactions to review'}`;
  const scale = Math.max(1, fontScale);
  const readableWidth = width / scale;
  const addLabel = needsAccount ? 'Add manual account' : firstTransaction ? 'Add your first transaction' : 'Add transaction';
  const reviewError = !review && issue ? (
    <View className="min-w-0 max-w-full flex-row flex-wrap items-center gap-x-2">
      <Text accessibilityLiveRegion="polite" className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300">{issue}</Text>
      <Button label="Check review queue" variant="ghost" onPress={retry} />
    </View>
  ) : null;
  if (phoneToolbar) {
    const wrap = readableWidth < 274 || ((firstTransaction || needsAccount) && readableWidth < 350);
    const showIcon = readableWidth >= 405;
    const compactLabels = !wrap && readableWidth < 320;
    const touch = 'min-h-11 min-w-11 android:min-h-[48px] android:min-w-[48px] flex-row items-center justify-center rounded-xl px-0.5 py-1';
    const text = `${label} text-sm leading-[17px] ${compactLabels ? 'tracking-tight' : ''}`;
    const quiet = 'hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-900 dark:active:bg-ink-800';
    return (
      <View className="min-w-0 max-w-full gap-1.5">
        <View accessibilityLabel="Quick actions" className={`max-w-full flex-row flex-wrap items-stretch ${showIcon ? 'gap-2' : 'gap-0.5'}`}>
          <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={addLabel} onPress={add}
            className={`${touch} ${wrap ? 'basis-[46%] grow' : 'min-w-[86px] max-w-[168px] flex-[1.28]'} gap-1 bg-mint-600 hover:bg-mint-700 active:bg-mint-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
            {showIcon ? <Ionicons name="add" size={18} color="#FFFFFF" accessible={false} aria-hidden /> : null}
            <Text className={`${text} text-white`}>{addLabel}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" accessibilityLabel={weeklyReviewLabels.full.accessibilityLabel} onPress={weekly}
            className={`${touch} ${wrap ? 'basis-[46%] grow' : 'min-w-[50px] max-w-[132px] flex-1'} gap-1 ${quiet} ${focus}`}>
            {showIcon ? <Ionicons name="calendar-outline" size={16} color={colors.accent} accessible={false} aria-hidden /> : null}
            <Text className={`${text} text-ink-900 dark:text-ink-50`}>{compactLabels ? 'This week' : weeklyReviewLabels.full.label}</Text>
          </Pressable>
          {hasReview ? <Pressable accessibilityRole="button" accessibilityLabel={queueLabel}
            accessibilityHint="Opens transactions marked for review" onPress={queue}
            className={`${touch} ${wrap ? 'grow' : compactLabels ? 'w-11 shrink-0' : 'min-w-[58px] max-w-[110px] shrink-0'} hover:bg-mint-50 active:bg-mint-100 dark:hover:bg-mint-950 dark:active:bg-mint-900 ${focus}`}>
            <Text className={`${text} text-mint-700 dark:text-mint-300`}>{compactLabels ? `To do\n${visibleCount}` : `${visibleCount} to review`}</Text>
          </Pressable> : null}
          {controls}
        </View>
        {reviewError}
      </View>
    );
  }

  // Keep the two primary tasks named. A narrow phone has room for two
  // short lines per button alongside three immediately accessible controls.
  const controlsAndGaps = 3 * 44 + 2 * 4 + 4 + 8;
  const available = width - controlsAndGaps;
  const inlineControls = !!controls && !needsAccount && !firstTransaction &&
    available >= Math.ceil(76 * scale) + Math.ceil(60 * scale);
  const singleLine = available >= Math.ceil(109 * scale) + Math.ceil(96 * scale);
  const roomForPlus = available >= Math.ceil(109 * scale) + Math.ceil(96 * scale) + 22;
  const toolbarAddWidth = Math.ceil((singleLine ? 109 : 76) * scale) + (roomForPlus ? 22 : 0);
  const toolbarWeeklyWidth = Math.ceil((singleLine ? 96 : 60) * scale);
  const stacked = readableWidth < 272;
  const short = !stacked && readableWidth < (hasReview ? 588 : 368);
  const target = controls ? 'min-h-[44px]' : 'min-h-11';
  const size = short || inlineControls ? 'px-1' : 'px-3.5';
  // Use definite widths for the compact row. Percentage flex bases in a
  // wrapping Yoga row can squeeze the review label into a narrow column.
  const compactWidth = width - compactGap * (hasReview ? 2 : 1);
  const addWidth = Math.floor(compactWidth * (hasReview ? 0.26 : 0.44));
  const weeklyWidth = hasReview ? Math.floor(compactWidth * 0.33) : compactWidth - addWidth;
  const icon = !inlineControls && (!short || readableWidth >= 366);
  // On Android an intrinsic text width rounded down during the transition
  // from two actions to three can wrap the review label below its measured row.
  // Give the label its own space without pushing the icon to the edge.
  // The inline toolbar always has 4px horizontal padding and a 1px border
  // on both sides. Keep that text width stable while the review count loads.
  const weeklyLabelWidth = inlineControls ? toolbarWeeklyWidth - 10
    : short ? Math.min(Math.ceil(74 * scale), weeklyWidth - (icon ? 32 : 10)) : undefined;
  const brief = short && !inlineControls;
  const weeklyLabels = brief ? weeklyReviewLabels.compact : weeklyReviewLabels.full;
  const primaryActions = (
    <>
      <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={addLabel} onPress={add}
        style={inlineControls ? { width: toolbarAddWidth } : short ? { width: addWidth } : undefined}
        className={`${action} ${target} ${size} ${inlineControls ? 'gap-1' : 'gap-1.5'} bg-mint-600 hover:bg-mint-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
        {!inlineControls || roomForPlus ? <Ionicons name="add" size={18} color="#FFFFFF" accessible={false} aria-hidden /> : null}
        <Text style={inlineControls ? { width: toolbarAddWidth - (roomForPlus ? 30 : 8) } : undefined}
          className={`${label} ${inlineControls ? 'text-xs leading-[14px]' : 'text-sm'} text-white`}>{brief && needsAccount ? 'Add account' : brief && !firstTransaction ? 'Add' : addLabel}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={weeklyLabels.accessibilityLabel} onPress={weekly}
        style={inlineControls ? { width: toolbarWeeklyWidth } : short ? { width: weeklyWidth } : undefined}
        className={`${action} ${target} ${size} gap-1.5 border border-ink-200 bg-white hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${focus}`}>
        {icon ? <Ionicons name="calendar-outline" size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
        <Text style={weeklyLabelWidth !== undefined ? { width: weeklyLabelWidth } : undefined}
          className={`${label} ${inlineControls ? 'text-xs leading-[14px]' : brief ? 'text-xs' : 'text-sm'} text-ink-900 dark:text-ink-50`}>{weeklyLabels.label}</Text>
      </Pressable>
    </>
  );
  const reviewAction = hasReview ? (
    <Pressable accessibilityRole="button" accessibilityLabel={short && !inlineControls ? `${visibleCount} to review, transactions marked for review` : queueLabel}
      accessibilityHint="Opens transactions marked for review" onPress={queue}
      style={short && !inlineControls ? { width: compactWidth - addWidth - weeklyWidth } : undefined}
      className={`${action} ${target} ${inlineControls ? 'self-start px-3.5' : size} gap-1.5 bg-mint-100 hover:bg-mint-200 dark:bg-mint-950 dark:hover:bg-mint-900 ${focus}`}>
      {icon || inlineControls ? <Ionicons name="file-tray-outline" size={17} color={colors.accent} accessible={false} aria-hidden /> : null}
      <Text className={`${label} text-sm text-mint-900 dark:text-mint-100`}>
        {short && !inlineControls ? `${visibleCount} to review` : queueLabel}
      </Text>
    </Pressable>
  ) : null;
  return (
    <View className="min-w-0 max-w-full gap-1.5">
      {inlineControls ? (
        <>
          <View className="flex-row items-center justify-between gap-[8px]">
            <View className="shrink-0 flex-row items-center gap-[4px]">{primaryActions}</View>
            {controls}
          </View>
          {reviewAction}
        </>
      ) : (
        <>
          <View className={stacked ? 'gap-1.5' : short ? 'min-w-0 max-w-full flex-row' : 'min-w-0 max-w-full flex-row flex-wrap gap-2'}
            style={short ? { columnGap: compactGap } : undefined}>
            {primaryActions}
            {reviewAction}
          </View>
          {controls}
        </>
      )}
      {reviewError}
    </View>
  );
}
