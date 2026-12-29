import type { BudgetReminderKind, BudgetReminderTarget } from './budget';
import type { ConnectionHealth } from './connectionHealth';
import type { BillEvent } from './recurring';
import type { CurrentAccountAlert, CurrentAccountAlertDetail, NotificationPreferenceRow } from '../types/database';

export type NotificationClass = 'condition' | 'event';
export type NotificationSeverity = 'critical' | 'warning' | 'info' | 'success';
export type NotificationKind =
  | 'connection-health'
  | 'duplicate-accounts'
  | 'budget'
  | 'family-membership'
  | 'family-access'
  | 'family-sharing'
  | 'bill-due'
  | BudgetReminderKind
  | 'weekly-review'
  | 'low-balance'
  | 'large-transaction';

export type AlertPreferenceKind = Exclude<NotificationKind, CurrentAccountAlert['kind'] | 'family-access'>;
export type AlertPreference = Pick<NotificationPreferenceRow,
  'notification_kind' | 'in_app_enabled' | 'email_enabled' | 'email_choice_version' | 'quiet_hours_start' | 'quiet_hours_end' | 'timezone'>;

export const OPTIONAL_ALERT_EMAIL_KINDS = ['connection-health', 'budget', 'family-membership', 'weekly-review'] as const;
export type OptionalAlertEmailKind = typeof OPTIONAL_ALERT_EMAIL_KINDS[number];
export type AlertQuietHoursSnapshot = Partial<Record<OptionalAlertEmailKind,
  [start: string | null, end: string | null, timeZone: string]>>;

export function isOptionalAlertEmailKind(kind: string): kind is OptionalAlertEmailKind {
  return OPTIONAL_ALERT_EMAIL_KINDS.some((topic) => topic === kind);
}

/** Preserve the saved values for the server's compare-and-save check. */
export function alertQuietHoursSnapshot(rows: readonly AlertPreference[]): AlertQuietHoursSnapshot {
  const snapshot: AlertQuietHoursSnapshot = {};
  for (const kind of OPTIONAL_ALERT_EMAIL_KINDS) {
    const row = rows.find(({ notification_kind }) => notification_kind === kind);
    if (!row || (row.quiet_hours_start == null && row.quiet_hours_end == null)) continue;
    snapshot[kind] = [row.quiet_hours_start, row.quiet_hours_end, row.timezone];
  }
  return snapshot;
}

const quietTime24Hour = /^(?:[01][0-9]|2[0-3]):[0-5][0-9]$/;

export function parseAlertQuietTime(input: string): string | null {
  const time = input.trim();
  if (quietTime24Hour.test(time)) return time;
  const match = /^(0?[1-9]|1[0-2])(?::([0-5][0-9]))?\s*(am|pm)$/i.exec(time);
  if (!match) return null;
  const hour = Number(match[1]) % 12 + (match[3]?.toLowerCase() === 'pm' ? 12 : 0);
  return `${String(hour).padStart(2, '0')}:${match[2] ?? '00'}`;
}

export function formatAlertQuietTime(time: string): string {
  const hour = Number(time.slice(0, 2));
  return `${hour % 12 || 12}:${time.slice(3, 5)} ${hour < 12 ? 'AM' : 'PM'}`;
}

type AlertQuietHours =
  | { kind: 'off' | 'mixed' | 'invalid' }
  | { kind: 'scheduled'; start: string; end: string; timeZone: string };

function readSavedQuietTime(value: string | null): string | null {
  if (value === null) return null;
  const minute = value.replace(/:00(?:\.0+)?$/, '');
  return quietTime24Hour.test(value) ? value : quietTime24Hour.test(minute) ? minute : null;
}

function canDisplayQuietTimeZone(timeZone: string): boolean {
  if (!/^[A-Za-z][A-Za-z0-9_+/-]*$/.test(timeZone)) return false;
  try {
    new Intl.DateTimeFormat('en-US', { timeZone });
    return true;
  } catch {
    return false;
  }
}

export function savedAlertQuietHours(snapshot: AlertQuietHoursSnapshot): AlertQuietHours {
  const entries = Object.values(snapshot);
  if (!entries.length) return { kind: 'off' };
  const windows = entries.map(([rawStart, rawEnd, timeZone]) => ({
    start: readSavedQuietTime(rawStart), end: readSavedQuietTime(rawEnd), timeZone,
  }));
  const [first] = windows;
  if (!first?.start || !first.end || windows.some(({ start, end, timeZone }) => !start || !end || start === end ||
      !canDisplayQuietTimeZone(timeZone))) {
    return { kind: 'invalid' };
  }
  if (windows.length !== OPTIONAL_ALERT_EMAIL_KINDS.length ||
      windows.some(({ start, end, timeZone }) => start !== first.start || end !== first.end || timeZone !== first.timeZone)) {
    return { kind: 'mixed' };
  }
  return { kind: 'scheduled', start: first.start, end: first.end, timeZone: first.timeZone };
}

export function isBudgetReminderKind(kind: string): kind is BudgetReminderKind {
  return kind === 'budget-funding-due' || kind === 'budget-expense-due';
}

export function isAlertEnabled(kind: NotificationKind, preferences: readonly Pick<AlertPreference, 'notification_kind' | 'in_app_enabled'>[]) {
  if (kind === 'family-access') return true;
  const defaultEnabled = kind !== 'bill-due' && kind !== 'weekly-review' && !isBudgetReminderKind(kind);
  return preferences.find((preference) => preference.notification_kind === kind)?.in_app_enabled ?? defaultEnabled;
}

export function buildBudgetReminder(kind: BudgetReminderKind, target: BudgetReminderTarget, categoryName: string, dueLabel: string): DerivedNotification {
  const funding = kind === 'budget-funding-due';
  return {
    key: `condition:irregular-budget:${target.targetId}`,
    class: 'condition',
    kind,
    severity: 'info',
    icon: funding ? 'wallet-outline' : 'calendar-outline',
    title: funding ? 'Savings deadline coming up' : 'Irregular expense coming up',
    message: funding
      ? `${categoryName} is due by ${dueLabel}. Review what you’ve set aside.`
      : `${categoryName} is due by ${dueLabel} in your Budget plan.`,
    actionLabel: 'Review Budget target',
    href: '/(tabs)/budget',
    budgetTarget: target,
  };
}

export function buildAccountAlerts(source: (CurrentAccountAlert | CurrentAccountAlertDetail)[]): DerivedNotification[] {
  return source.flatMap<DerivedNotification>((alert) => {
    const details = 'account_name' in alert ? {
      label: alert.account_name,
      currency: alert.currency,
      amountCents: alert.amount_cents,
      thresholdCents: alert.threshold_cents,
      date: alert.observed_on,
    } : undefined;
    if (alert.kind === 'low-balance') {
      return [{
        key: `condition:low-balance:${alert.source_id}`,
        class: 'condition',
        kind: alert.kind,
        severity: 'warning',
        icon: 'wallet-outline',
        title: 'Low balance',
        message: 'The recorded balance is below your threshold.',
        details,
        actionLabel: 'Review account',
        href: `/account/${alert.source_id}`,
      }];
    }
    if (alert.kind === 'large-transaction') {
      return [{
        key: `condition:large-transaction:${alert.source_id}`,
        class: 'condition',
        kind: alert.kind,
        severity: 'info',
        icon: 'receipt-outline',
        title: 'Large transaction',
        message: 'A posted debit meets your threshold.',
        details,
        actionLabel: 'Review transaction',
        href: `/transaction/${alert.source_id}`,
      }];
    }
    return [];
  });
}

type BillReminderEvent = BillEvent & { bill: BillEvent['bill'] & { plan: NonNullable<BillEvent['bill']['plan']> } };
export type BillReminderTarget = { planId: string; nominalDate: string; date: string };

export function upcomingBillReminderEvents(events: BillEvent[], today: string, end: string): BillReminderEvent[] {
  return events.filter((event): event is BillReminderEvent =>
    event.bill.plan?.state === 'tracked' && event.status === 'expected' && !event.paymentId &&
    event.date >= today && event.date <= end &&
    (!event.bill.plan.cancellation_effective_date || (event.date < event.bill.plan.cancellation_effective_date &&
      event.nominalDate < event.bill.plan.cancellation_effective_date)));
}

export function buildBillDueAlerts(events: BillEvent[], today: string, end: string): DerivedNotification[] {
  return upcomingBillReminderEvents(events, today, end).map(({ bill, nominalDate, date, amountCents, hasPossibleMatch }) => ({
    key: `condition:bill-due:${bill.plan.id}:${nominalDate}:${date}`,
    class: 'condition',
    kind: 'bill-due',
    severity: date === today ? 'warning' : 'info',
    icon: 'calendar-outline',
    title: hasPossibleMatch ? 'Check a possible bill payment' : date === today ? 'Bill due today' : 'Bill due soon',
    message: hasPossibleMatch ? 'A posted charge could match this due date.' : 'A tracked bill is coming up.',
    billTarget: { planId: bill.plan.id, nominalDate, date },
    possibleBillPayment: hasPossibleMatch || undefined,
    details: bill.plan.name ? {
      label: bill.plan.name, currency: bill.plan.currency, amountCents, date,
    } : undefined,
    actionLabel: 'Review bill schedule',
    href: '/(tabs)/bills',
  }));
}

export type ConnectionNotificationSource = {
  id: string;
  institutionName: string | null;
  health: ConnectionHealth;
};

/** A notification that is true only while its current condition is true. */
export type DerivedNotification = {
  key: string;
  class: 'condition';
  kind: NotificationKind;
  severity: NotificationSeverity;
  icon: string;
  title: string;
  message: string;
  actionLabel: string;
  details?: { label: string; currency: string; amountCents: number; thresholdCents?: number; date: string | null };
  budgetTarget?: BudgetReminderTarget;
  billTarget?: BillReminderTarget;
  possibleBillPayment?: boolean;
  /** Expo Router path; kept as a string so core stays platform-agnostic. */
  href: string;
};

/** A source record returned by the durable P11 notification store. */
export type StoredNotification = {
  id: string;
  key: string;
  class: NotificationClass;
  kind: NotificationKind;
  severity: NotificationSeverity;
  icon: string;
  title: string;
  message: string;
  actionLabel: string;
  href: string;
  payload: Record<string, unknown>;
  occurredAt: string;
  resolvedAt: string | null;
  version: number;
};

export type EventNotification = Omit<DerivedNotification, 'class'> & {
  class: 'event';
};

export type NotificationDisplay =
  | DerivedNotification
  | EventNotification
  | StoredNotification;

export type NotificationState = {
  notification_key: string;
  read_at: string | null;
  dismissed_until: string | null;
  dismissed_at?: string | null;
};

export type InAppNotification = NotificationDisplay & {
  readAt: string | null;
  dismissedUntil: string | null;
  isUnread: boolean;
  isDismissed: boolean;
};

const SEVERITY_RANK: Record<NotificationSeverity, number> = {
  critical: 3,
  warning: 2,
  info: 1,
  success: 0,
};

function countLabel(count: number, singular: string, plural = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : plural}`;
}

const bankConnections = '/(tabs)/settings?section=banks&task=connections';

function connectionAttentionNotification(
  connections: ConnectionNotificationSource[],
): DerivedNotification {
  const critical = connections.some(
    ({ health }) => health.severity === 'critical',
  );
  const first = connections[0];
  const count = connections.length;
  const importCount = connections.filter(({ health }) => health.action === 'import-statement').length;
  const importOnly = importCount === count;
  const hasPausedRepair = connections.some(({ health }) => health.action === 'review-connection');
  let message = count === 1
    ? first?.health.detail ?? 'Reconnect to keep this connection updating.'
    : 'Reconnect the affected banks to keep balances and activity current.';
  if (importOnly) {
    const detail = count === 1 && first ? first.health.detail : 'These banks no longer support syncing through their connections.';
    message = `${detail} Choose the matching existing account when importing a statement.`;
  } else if (count > 1 && hasPausedRepair) {
    const importCopy = importCount > 0 ? ' For banks that no longer support syncing, import statements into the matching existing accounts.' : '';
    message = `Reconnecting live banks is paused. Review your connections to check their status or disconnect them.${importCopy}`;
  } else if (importCount > 0) {
    message = 'Some banks need a new sign-in. For banks that no longer support syncing, import statements into the matching existing accounts.';
  }

  return {
    // Keep existing read and dismissal state when the recommended action changes.
    key: 'condition:connection-reconnect',
    class: 'condition',
    kind: 'connection-health',
    severity: critical ? 'critical' : 'warning',
    icon: critical ? 'alert-circle-outline' : 'time-outline',
    title:
      count === 1
        ? `${first?.institutionName ?? 'A connection'} needs attention`
        : `${countLabel(count, 'connection')} need attention`,
    message,
    actionLabel: importOnly ? 'Import statements' : 'Review connections',
    href: importOnly ? '/import' : bankConnections,
  };
}

function connectionStaleNotification(
  connections: ConnectionNotificationSource[],
): DerivedNotification {
  const first = connections[0];
  const count = connections.length;

  return {
    key: 'condition:connection-stale',
    class: 'condition',
    kind: 'connection-health',
    severity: 'warning',
    icon: 'time-outline',
    title:
      count === 1
        ? `${first?.institutionName ?? 'A connection'} is out of date`
        : `${countLabel(count, 'connection')} are out of date`,
    message:
      count === 1
        ? first?.health.detail ?? 'Balances and totals may be behind.'
        : 'These connections have not sent new data in five days. Balances and totals may be behind.',
    actionLabel: 'Review connections',
    href: bankConnections,
  };
}

/**
 * Builds the first P11 condition set from current product state.
 *
 * The key is intentionally stable for a condition class. Read/dismiss state
 * belongs to the recipient, while the presence and copy of the condition come
 * from the latest connection/account data.
 */
export function buildDerivedNotifications(
  connections: ConnectionNotificationSource[],
  duplicateCount: number,
): DerivedNotification[] {
  const needsAttention = connections.filter(
    ({ health }) => health.action === 'reconnect' || health.action === 'review-connection' || health.action === 'import-statement',
  );
  const stale = connections.filter(
    ({ health }) => health.label === 'Out of date',
  );
  const notifications: DerivedNotification[] = [];

  if (needsAttention.length > 0) {
    notifications.push(connectionAttentionNotification(needsAttention));
  }

  if (stale.length > 0) {
    notifications.push(connectionStaleNotification(stale));
  }

  if (duplicateCount > 0) {
    notifications.push({
      key: 'condition:duplicate-accounts',
      class: 'condition',
      kind: 'duplicate-accounts',
      severity: 'critical',
      icon: 'shield-checkmark-outline',
      title: countLabel(duplicateCount, 'possible duplicate account', 'possible duplicate accounts'),
      message:
        'Review the matches before they double-count balances and transactions.',
      actionLabel: 'Review duplicates',
      href: '/account/duplicates',
    });
  }

  return notifications.sort((first, second) => {
    const severity = SEVERITY_RANK[second.severity] - SEVERITY_RANK[first.severity];
    return severity || first.key.localeCompare(second.key);
  });
}

export type BudgetNotificationSource = {
  categoryId: string;
  categoryName: string;
  month: string;
  plannedCents: number;
  spentCents: number;
};

export type UnallocatedIncomeSource = {
  month: string;
  unallocatedCents: number;
};

function dollars(cents: number): string {
  return `$${(Math.abs(cents) / 100).toFixed(2)}`;
}

/**
 * Builds the P3.2 budget conditions that are now part of P11's source set.
 * The evaluator passes positive spending and income amounts in cents; money
 * formatting here is deliberately display-only and never stored in payloads.
 */
export function buildBudgetNotifications(
  overBudget: BudgetNotificationSource[],
  unallocatedIncome?: UnallocatedIncomeSource | null,
): DerivedNotification[] {
  const notifications = overBudget
    .filter(
      (row) =>
        Number.isInteger(row.plannedCents) &&
        Number.isInteger(row.spentCents) &&
        row.spentCents > row.plannedCents,
    )
    .map<DerivedNotification>((row) => ({
      key: `condition:budget-over:${row.month}:${row.categoryId}`,
      class: 'condition',
      kind: 'budget',
      severity: 'warning',
      icon: 'trending-up-outline',
      title: `${row.categoryName} is over budget`,
      message: `${dollars(row.spentCents - row.plannedCents)} over your ${row.month.slice(0, 7)} plan.`,
      actionLabel: 'Review budget',
      href: '/(tabs)/budget',
    }));

  if (unallocatedIncome && unallocatedIncome.unallocatedCents > 0) {
    notifications.push({
      key: `condition:budget-unallocated-income:${unallocatedIncome.month}`,
      class: 'condition',
      kind: 'budget',
      severity: 'info',
      icon: 'wallet-outline',
      title: 'Income is unallocated',
      message: `${dollars(unallocatedIncome.unallocatedCents)} is not assigned to a budget this month.`,
      actionLabel: 'Plan your income',
      href: '/(tabs)/budget',
    });
  }

  return notifications.sort((first, second) => {
    const severity = SEVERITY_RANK[second.severity] - SEVERITY_RANK[first.severity];
    return severity || first.key.localeCompare(second.key);
  });
}

/** Fixture-friendly event builder used by the mock browser E2E screen. */
export function buildFamilyMembershipNotification(
  event: 'joined' | 'left',
  keySuffix = 'fixture',
): EventNotification {
  return {
    key: `event:family-member-${event}:${keySuffix}`,
    class: 'event',
    kind: 'family-membership',
    severity: 'info',
    icon: event === 'joined' ? 'people-outline' : 'person-remove-outline',
    title: event === 'joined' ? 'A family member joined' : 'A family member left',
    message:
      event === 'joined'
        ? 'Someone joined your family on Mintea.'
        : 'A member is no longer part of your family on Mintea.',
    actionLabel: 'Review family',
    href: '/family',
  };
}

/**
 * Applies recipient interaction state to current conditions. A dismissed
 * condition remains in the store conceptually but is omitted until its
 * reminder time; when it returns it is unread again.
 */
export function applyNotificationStates(
  notifications: NotificationDisplay[],
  states: NotificationState[],
  now: Date,
): InAppNotification[] {
  const stateByKey = new Map(
    states.map((state) => [state.notification_key, state]),
  );

  return notifications
    .filter(
      (notification) =>
        !('resolvedAt' in notification) || notification.resolvedAt === null,
    )
    .map((notification) => {
      const state = stateByKey.get(notification.key);
      const dismissedUntil = state?.dismissed_until ?? null;
      const isDismissed = Boolean(
        state?.dismissed_at || (dismissedUntil && new Date(dismissedUntil).getTime() > now.getTime()),
      );

      return {
        ...notification,
        readAt: state?.read_at ?? null,
        dismissedUntil,
        isUnread: !isDismissed && !state?.read_at,
        isDismissed,
      };
    })
    .filter((notification) => !notification.isDismissed)
    .sort((first, second) => {
      const severity =
        SEVERITY_RANK[second.severity] - SEVERITY_RANK[first.severity];
      if (severity) return severity;
      if (first.isUnread !== second.isUnread) return first.isUnread ? -1 : 1;
      return first.key.localeCompare(second.key);
    });
}

export function countUnreadNotifications(
  notifications: InAppNotification[],
): number {
  return notifications.filter((notification) => notification.isUnread).length;
}
