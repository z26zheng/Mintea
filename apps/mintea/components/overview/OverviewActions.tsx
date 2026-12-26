import type { ReactNode, Ref } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../../lib/theme';
import { Button } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const action = 'min-w-0 max-w-full flex-row items-center justify-center rounded-xl py-2 active:opacity-80';
const label = 'min-w-0 shrink text-center font-semibold web:[overflow-wrap:anywhere]';
const compactGap = 8;

export const weeklyReviewLabel = 'Weekly review';
export const phoneWeeklyReviewMinWidth = 350;
export const landscapeWeeklyReviewMinWidth = 560;
const compactPhoneOverviewWidth = 280;

export function OverviewActions({ add, addRef, weekly, weeklyRef, review, queue, queueRef, issue, retry, width, fontScale, firstTransaction = false, needsAccount = false, reviewHiddenAccounts = false, controls, phoneToolbar = false, weeklyInToolbar = !review?.count, billsShortcut = false }: {
  add: () => void;
  addRef?: Ref<View>;
  weekly: (event: GestureResponderEvent) => void;
  weeklyRef?: Ref<View>;
  queueRef?: Ref<View>;
  review: { count: number; more: boolean } | null;
  queue: () => void;
  issue: string | null;
  retry: () => void;
  width: number;
  fontScale: number;
  firstTransaction?: boolean;
  needsAccount?: boolean;
  reviewHiddenAccounts?: boolean;
  controls?: ReactNode;
  phoneToolbar?: boolean;
  weeklyInToolbar?: boolean;
  billsShortcut?: boolean;
}) {
  const { colors } = useTheme();
  const count = review?.count ?? 0;
  const hasReview = count > 0;
  const visibleCount = `${count}${review?.more ? '+' : ''}`;
  const queueLabel = `${visibleCount} ${count === 1 && !review?.more ? 'transaction to review' : 'transactions to review'}`;
  const activityQueueLabel = `Activity, ${queueLabel}`;
  const compactQueueLabel = `${visibleCount} to review`;
  const scale = Math.max(1, fontScale);
  const readableWidth = width / scale;
  const addLabel = reviewHiddenAccounts ? 'Review accounts'
    : needsAccount ? 'Add manual account' : firstTransaction ? 'Add your first transaction' : 'Add transaction';
  const addIcon = reviewHiddenAccounts ? 'eye-outline' : 'add';
  const reviewError = !review && issue ? (
    <View className="min-w-0 max-w-full flex-row flex-wrap items-center gap-x-2">
      <Text accessibilityLiveRegion="polite" className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300">{issue}</Text>
      <Button label="Check review queue" variant="ghost" onPress={retry} />
    </View>
  ) : null;
  if (phoneToolbar) {
    const compact = readableWidth < compactPhoneOverviewWidth;
    const inlineWeekly = !hasReview && weeklyInToolbar && readableWidth >= phoneWeeklyReviewMinWidth && readableWidth < 380;
    const shortAdd = compact || (billsShortcut && (inlineWeekly || (hasReview && readableWidth < 352)));
    const showIcons = billsShortcut ? readableWidth >= 460 : readableWidth >= 380 || (!hasReview && !weeklyInToolbar && readableWidth >= 260);
    const shownAdd = reviewHiddenAccounts ? addLabel : shortAdd ? needsAccount ? 'Add account' : 'Add'
      : firstTransaction && readableWidth < 320 ? 'Add transaction' : addLabel;
    const addSizing = shortAdd || (!hasReview && !weeklyInToolbar) ? 'grow'
      : showIcons ? 'flex-[1.15] web:!min-w-[7rem]'
      : billsShortcut && hasReview ? 'flex-[1.15] web:!min-w-[7.25rem]'
      : hasReview && !billsShortcut && readableWidth < 320 ? 'flex-[1.65] web:!min-w-[5.5rem]' : 'flex-[1.15] web:!min-w-[5.5rem]';
    // Reserve space for the Bills shortcut without squeezing the text
    // or shrinking the touch targets on either mobile platform.
    const queueSizing = compact ? 'grow' : billsShortcut ? 'flex-1 web:!min-w-[5rem]' : 'flex-1 web:!min-w-[4.75rem]';
    const touch = `min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] flex-row items-center justify-center gap-1 rounded-xl py-1 ${billsShortcut ? 'px-1' : 'px-1.5'}`;
    // Web font preferences can enlarge rem units while RN's fontScale
    // stays at 1. Let the controls wrap before splitting a word.
    const text = `${label} text-sm leading-[17px] web:!leading-5`;
    return (
      <View className="min-w-0 max-w-full gap-1.5">
        <View accessibilityLabel="Quick actions" className="max-w-full flex-row flex-wrap items-stretch gap-1.5">
          <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={addLabel} onPress={add}
            style={inlineWeekly && !shortAdd ? { minWidth: Math.ceil(120 * scale) } : undefined}
            className={`${touch} max-w-[192px] web:!max-w-[12rem] ${addSizing} bg-mint-600 hover:bg-mint-700 active:bg-mint-800 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
            {showIcons || (inlineWeekly && shortAdd) ? <Ionicons name={addIcon} size={18} color="#FFFFFF" accessible={false} aria-hidden /> : null}
            <Text className={`${text} text-white`}>{shownAdd}</Text>
          </Pressable>
          {hasReview ? <Pressable key="review-queue" ref={queueRef} accessibilityRole="button"
            accessibilityLabel={weeklyInToolbar ? activityQueueLabel : compact ? queueLabel : `${compactQueueLabel} in Activity`}
            accessibilityHint="Opens transactions marked for review" onPress={queue}
            className={`${touch} max-w-[148px] ${queueSizing} bg-ink-100/75 hover:bg-ink-100 active:bg-ink-200 dark:bg-ink-900 dark:hover:bg-ink-800 dark:active:bg-ink-800 ${focus}`}>
            {compact && !weeklyInToolbar ? <Ionicons name="file-tray-outline" size={16} color={colors.accent} accessible={false} aria-hidden /> : null}
            <Text className={`${text} text-ink-800 dark:text-ink-100`}>
              {weeklyInToolbar ? 'Activity · ' : null}
              <Text className="text-mint-800 dark:text-mint-300">{visibleCount}</Text>{compact || weeklyInToolbar ? null : ' to review'}
            </Text>
          </Pressable> : null}
          {weeklyInToolbar ? (
            <Pressable key="weekly-review" ref={weeklyRef} accessibilityRole="button" accessibilityLabel={weeklyReviewLabel} onPress={weekly}
              style={inlineWeekly ? { minWidth: Math.ceil(112 * scale) } : undefined}
              className={`${touch} max-w-[148px] web:!max-w-[10rem] flex-1 ${showIcons ? 'web:!min-w-[5.5rem]' : 'web:!min-w-[4rem]'} border border-ink-200 bg-white hover:bg-ink-100 active:bg-ink-200 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 dark:active:bg-ink-800 ${focus}`}>
              {showIcons ? <Ionicons name="calendar-outline" size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
              <Text className={`${text} text-ink-800 dark:text-ink-100`}>{weeklyReviewLabel}</Text>
            </Pressable>
          ) : null}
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
  const target = `${controls ? 'min-h-[44px]' : 'min-h-11'} ios:min-h-[44px] android:min-h-[48px]`;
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
  const visibleQueueLabel = brief ? `Activity · ${visibleCount}` : queueLabel;
  const primaryActions = (
    <>
      <Pressable ref={addRef} accessibilityRole="button" accessibilityLabel={addLabel} onPress={add}
        style={inlineControls ? { width: toolbarAddWidth } : short ? { width: addWidth } : undefined}
        className={`${action} ${target} ${size} ${inlineControls ? 'gap-1' : 'gap-1.5'} bg-mint-600 hover:bg-mint-700 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200`}>
        {!inlineControls || roomForPlus ? <Ionicons name={addIcon} size={18} color="#FFFFFF" accessible={false} aria-hidden /> : null}
        <Text style={inlineControls ? { width: toolbarAddWidth - (roomForPlus ? 30 : 8) } : undefined}
          className={`${label} ${inlineControls ? 'text-xs leading-[14px]' : brief ? 'text-xs' : 'text-sm'} text-white`}>{addLabel}</Text>
      </Pressable>
      <Pressable accessibilityRole="button" accessibilityLabel={weeklyReviewLabel} onPress={weekly}
        style={inlineControls ? { width: toolbarWeeklyWidth } : short ? { width: weeklyWidth } : undefined}
        className={`${action} ${target} ${size} gap-1.5 border border-ink-200 bg-white hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${focus}`}>
        {icon ? <Ionicons name="calendar-outline" size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
        <Text style={weeklyLabelWidth !== undefined ? { width: weeklyLabelWidth } : undefined}
          className={`${label} ${inlineControls ? 'text-xs leading-[14px]' : brief ? 'text-xs' : 'text-sm'} text-ink-900 dark:text-ink-50`}>{weeklyReviewLabel}</Text>
      </Pressable>
    </>
  );
  const reviewAction = hasReview ? (
    <Pressable accessibilityRole="button" accessibilityLabel={brief ? activityQueueLabel : queueLabel}
      accessibilityHint="Opens transactions marked for review" onPress={queue}
      style={short && !inlineControls ? { width: compactWidth - addWidth - weeklyWidth } : undefined}
      className={`${action} ${target} ${inlineControls ? 'self-start px-3.5' : size} gap-1.5 bg-mint-100 hover:bg-mint-200 dark:bg-mint-950 dark:hover:bg-mint-900 ${focus}`}>
      {icon || inlineControls ? <Ionicons name="file-tray-outline" size={17} color={colors.accent} accessible={false} aria-hidden /> : null}
      <Text className={`${label} text-sm text-mint-900 dark:text-mint-100`}>
        {visibleQueueLabel}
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
