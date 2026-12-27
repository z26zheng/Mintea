import type { ReactNode, Ref } from 'react';
import { Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney, inboxCalendarDate, inboxDueDate, tryToIsoDateInTimeZone,
  type InboxGroup, type InAppNotification, type NotificationSeverity } from '@mintea/core';

import { useTheme } from '../lib/theme';
import { Card, DecorativeIcon, IconBadge } from './ui';

type IconName = React.ComponentProps<typeof IconBadge>['name'];
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

function toneForSeverity(
  severity: NotificationSeverity,
): 'accent' | 'neutral' | 'warning' | 'danger' {
  switch (severity) {
    case 'critical':
      return 'danger';
    case 'warning':
      return 'warning';
    case 'success':
      return 'accent';
    default:
      return 'neutral';
  }
}

export function NotificationCard({
  notification,
  actionId,
  actionRef,
  timeZone,
  busy,
  onOpen,
  onToggleRead,
  onDismiss,
}: {
  notification: InAppNotification;
  actionId?: string;
  actionRef?: Ref<View>;
  timeZone?: string;
  busy: boolean;
  onOpen: (notification: InAppNotification) => void;
  onToggleRead: (notification: InAppNotification) => void;
  onDismiss: (notification: InAppNotification) => void;
}) {
  const tone = toneForSeverity(notification.severity);
  const { colors } = useTheme();
  const icon = notification.icon as IconName;
  const details = 'details' in notification ? notification.details : undefined;
  const isBalance = notification.kind === 'low-balance';
  const isBill = notification.kind === 'bill-due';
  const formatted = details ? formatMoney(details.amountCents, { currency: details.currency }) : null;
  const amount = formatted && isBill ? `${formatted} planned` : formatted;
  const threshold = details?.thresholdCents === undefined ? null
    : formatMoney(details.thresholdCents, { currency: details.currency });
  const calendarDate = inboxCalendarDate(details?.date);
  const date = calendarDate ? formatFullDate(calendarDate) : null;
  const occurred = 'occurredAt' in notification ? new Date(notification.occurredAt) : null;
  const occurredOn = !date && occurred && timeZone ? tryToIsoDateInTimeZone(occurred, timeZone) : null;
  const dateContext = date
    ? `${isBalance ? 'Recorded' : isBill ? 'Due' : 'Posted'} ${date}`
    : occurredOn ? formatFullDate(occurredOn) : null;
  const subtext = [threshold ? `${threshold} threshold` : null, dateContext].filter(Boolean).join(' · ');
  const due = inboxDueDate(notification);
  const subject = [notification.title, details?.label, dateContext ?? (due ? formatFullDate(due) : null), amount]
    .filter(Boolean).join(', ');
  const message = !details || ('possibleBillPayment' in notification && notification.possibleBillPayment)
    ? notification.message : null;
  const dismissLabel = notification.class === 'event' || (isBill && notification.severity === 'warning')
    ? 'Dismiss' : 'Remind tomorrow';

  return (
    <Card
      testID={`notification-${notification.key}`}
      className={`overflow-hidden ${
        notification.isUnread
          ? 'border-mint-300 dark:border-mint-700'
          : ''
      }`}
    >
      <Pressable
        nativeID={actionId}
        ref={actionRef}
        onPress={() => onOpen(notification)}
        disabled={busy}
        accessibilityRole="button"
        accessibilityLabel={[notification.actionLabel, notification.isUnread ? 'Unread' : 'Read', subject,
          threshold ? `${threshold} threshold` : null, message].filter(Boolean).join('. ')}
        accessibilityState={{ disabled: busy, busy }}
        className={`flex-row items-start gap-2.5 p-3 hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800/70 dark:active:bg-ink-800 sm:gap-3 sm:px-4 ${focus}`}
      >
        <IconBadge name={icon} size={36} tone={tone} />
        <View className="min-w-0 flex-1">
          <View className="flex-row items-start gap-2">
            <Text
              className={`min-w-0 flex-1 text-base text-ink-900 dark:text-ink-50 ${
                notification.isUnread ? 'font-bold' : 'font-semibold'
              }`}
            >
              {notification.title}
            </Text>
            {notification.isUnread ? (
              <View
                aria-hidden
                className="mt-1.5 h-2.5 w-2.5 rounded-full bg-mint-600 dark:bg-mint-400"
              />
            ) : null}
          </View>
          {details ? (
            <>
              <View className="mt-1 flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
                <Text className="min-w-0 text-sm font-medium text-ink-800 dark:text-ink-100">{details.label}</Text>
                <Text className="min-w-0 shrink text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{amount}</Text>
              </View>
            </>
          ) : null}
          {message ? <Text className="mt-1 text-sm leading-5 text-ink-600 dark:text-ink-300">{message}</Text> : null}
          {subtext ? <Text className="mt-0.5 text-xs leading-5 text-ink-600 dark:text-ink-300">{subtext}</Text> : null}
          <View className="mt-1.5 flex-row items-center gap-1.5">
            <Text className="shrink text-sm font-semibold text-mint-800 dark:text-mint-300">
              {notification.actionLabel}
            </Text>
            <DecorativeIcon
              name="arrow-forward"
              size={14}
              color={colors.textMuted}
            />
          </View>
        </View>
      </Pressable>

      <View className="flex-row flex-wrap items-center justify-end gap-x-2 border-t border-ink-100 px-2 dark:border-ink-800 sm:px-3">
        <Pressable
          onPress={() => onToggleRead(notification)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={
            `${notification.isUnread ? 'Mark read' : 'Mark unread'}, ${subject}`
          }
          accessibilityState={{ disabled: busy, busy }}
          className={`min-h-11 justify-center rounded-lg px-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}
        >
          <Text className="text-sm font-semibold text-ink-700 dark:text-ink-200">
            {notification.isUnread ? 'Mark read' : 'Mark unread'}
          </Text>
        </Pressable>
        <Pressable
          onPress={() => onDismiss(notification)}
          disabled={busy}
          accessibilityRole="button"
          accessibilityLabel={`${dismissLabel}, ${subject}`}
          accessibilityState={{ disabled: busy, busy }}
          className={`min-h-11 justify-center rounded-lg px-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}
        >
          <Text className="text-sm font-semibold text-ink-700 dark:text-ink-200">
            {dismissLabel}
          </Text>
        </Pressable>
      </View>
    </Card>
  );
}

export function NotificationGroupCard({
  group, actionId, actionRef, expanded, toggle, children,
}: {
  group: InboxGroup; actionId: string; actionRef?: Ref<View>; expanded: boolean; toggle: () => void; children: ReactNode;
}) {
  const { colors } = useTheme();
  const first = group.notices[0]!;
  const count = `${group.notices.length} alerts`;
  const range = group.dateRange;
  const dates = range ? `${group.dateLabel} ${formatFullDate(range.first)}${range.first === range.last ? '' : ` – ${formatFullDate(range.last)}`}` : null;
  const detailId = `${actionId}-notices`;
  return (
    <View className="overflow-hidden rounded-2xl border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900">
      <Pressable ref={actionRef} nativeID={actionId} accessibilityRole="button"
        accessibilityLabel={[group.label, count, dates].filter(Boolean).join('. ')}
        accessibilityState={{ expanded }} aria-expanded={expanded} aria-controls={expanded ? detailId : undefined} onPress={toggle}
        className={`min-h-14 flex-row items-center gap-3 px-3 py-3 hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 ${focus}`}>
        <IconBadge name={first.icon as IconName} size={36} tone={toneForSeverity(first.severity)} />
        <View className="min-w-0 flex-1 gap-0.5">
          <View className="flex-row flex-wrap items-baseline gap-x-2">
            <Text className="text-base font-semibold text-ink-900 dark:text-ink-50">{group.label}</Text>
            <Text className="text-sm font-medium tabular-nums text-mint-800 dark:text-mint-200">{count}</Text>
          </View>
          {dates ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{dates}</Text> : null}
        </View>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
      </Pressable>
      {expanded ? <View nativeID={detailId} className="gap-2 border-t border-ink-100 bg-ink-50 p-2 dark:border-ink-800 dark:bg-ink-950">
        {children}
      </View> : null}
    </View>
  );
}
