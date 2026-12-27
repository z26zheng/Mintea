import type { InAppNotification, NotificationKind, NotificationSeverity } from './notifications';

const groups = {
  'low-balance': { label: 'Low balances', dateLabel: 'Recorded' },
  'large-transaction': { label: 'Large transactions', dateLabel: 'Posted' },
  'bill-due': { label: 'Bill reminders', dateLabel: 'Due' },
  'budget-funding-due': { label: 'Savings deadlines', dateLabel: 'Deadlines' },
  'budget-expense-due': { label: 'Irregular expenses', dateLabel: 'Deadlines' },
} as const satisfies Partial<Record<NotificationKind, { label: string; dateLabel: string }>>;

type InboxSectionId = 'critical' | 'unread' | 'read';
export type InboxGroup = {
  type: 'group';
  key: string;
  label: string;
  dateLabel: string;
  dateRange: { first: string; last: string } | null;
  notices: InAppNotification[];
};

type InboxEntry = InboxGroup | { type: 'notice'; notice: InAppNotification };
export type InboxSection = { id: InboxSectionId; label: string; count: number; entries: InboxEntry[] };

const severity: Record<NotificationSeverity, number> = { critical: 3, warning: 2, info: 1, success: 0 };

export function inboxCalendarDate(value: string | null | undefined) {
  if (!value || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return null;
  const time = Date.parse(value);
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? value : null;
}

export function inboxDueDate(notice: InAppNotification) {
  if (notice.kind === 'bill-due' && 'details' in notice) return inboxCalendarDate(notice.details?.date);
  if ('budgetTarget' in notice) return inboxCalendarDate(notice.budgetTarget?.dueOn);
  return null;
}

function noticeDate(notice: InAppNotification) {
  return inboxDueDate(notice) ?? ('details' in notice ? inboxCalendarDate(notice.details?.date) : null);
}

function recentTimestamp(notice: InAppNotification) {
  const date = 'occurredAt' in notice ? notice.occurredAt : noticeDate(notice);
  const timestamp = date ? Date.parse(date) : NaN;
  return Number.isFinite(timestamp) ? timestamp : Number.NEGATIVE_INFINITY;
}

function compareNotices(first: InAppNotification, second: InAppNotification) {
  const rank = severity[second.severity] - severity[first.severity];
  if (rank) return rank;
  if (first.isUnread !== second.isUnread) return first.isUnread ? -1 : 1;
  const firstDue = inboxDueDate(first);
  const secondDue = inboxDueDate(second);
  if (firstDue && secondDue) return firstDue.localeCompare(secondDue) || first.key.localeCompare(second.key);
  if (firstDue || secondDue) return firstDue ? -1 : 1;
  return recentTimestamp(second) - recentTimestamp(first) || first.key.localeCompare(second.key);
}

function groupKind(kind: NotificationKind): kind is keyof typeof groups {
  return Object.hasOwn(groups, kind);
}

/** Projects current cards for display without introducing alerts or changing their state. */
export function buildAlertInbox(notices: readonly InAppNotification[]): InboxSection[] {
  const visible = notices.filter((notice) => !notice.isDismissed && (!('resolvedAt' in notice) || notice.resolvedAt === null));
  const critical = visible.filter(({ severity }) => severity === 'critical');
  const ordinary = visible.filter(({ severity }) => severity !== 'critical');
  const sections = [
    { id: 'critical', label: 'Critical alerts', notices: critical },
    { id: 'unread', label: 'Unread', notices: ordinary.filter(({ isUnread }) => isUnread) },
    { id: 'read', label: 'Read', notices: ordinary.filter(({ isUnread }) => !isUnread) },
  ] as const;

  return sections.flatMap(({ id, label, notices }) => {
    if (!notices.length) return [];
    const entries: InboxEntry[] = [];
    const collected = new Map<string, InboxGroup>();
    for (const notice of [...notices].sort(compareNotices)) {
      if (id === 'critical' || notice.class !== 'condition' || !groupKind(notice.kind)) {
        entries.push({ type: 'notice', notice });
        continue;
      }
      const key = `group:${id}:${notice.kind}:${notice.severity}`;
      const existing = collected.get(key);
      if (existing) {
        existing.notices.push(notice);
      } else {
        const group: InboxGroup = { type: 'group', key, ...groups[notice.kind], dateRange: null, notices: [notice] };
        collected.set(key, group);
        entries.push(group);
      }
    }
    return [{
      id, label, count: notices.length,
      entries: entries.map((entry): InboxEntry => {
        if (entry.type === 'notice') return entry;
        if (entry.notices.length === 1) return { type: 'notice', notice: entry.notices[0]! };
        const dates = entry.notices.map(noticeDate);
        if (dates.some((date) => date === null)) return entry;
        const ordered = dates.filter((date): date is string => date !== null).sort();
        return { ...entry, dateRange: { first: ordered[0]!, last: ordered.at(-1)! } };
      }),
    }];
  });
}

function visibleControls(sections: readonly InboxSection[], expanded: ReadonlySet<string>) {
  return sections.flatMap(({ entries }) => entries.flatMap((entry) => entry.type === 'notice' ? [entry.notice.key]
    : [entry.key, ...(expanded.has(entry.key) ? entry.notices.map(({ key }) => key) : [])]));
}

export function inboxFocusTarget(sections: readonly InboxSection[], expanded: ReadonlySet<string>, key: string) {
  for (const { entries } of sections) {
    for (const entry of entries) {
      if (entry.type === 'notice' && entry.notice.key === key) return key;
      if (entry.type === 'group' && entry.notices.some((notice) => notice.key === key)) return expanded.has(entry.key) ? key : entry.key;
    }
  }
}

export function inboxFocusAfterAction(
  before: readonly InboxSection[], after: readonly InboxSection[], expanded: ReadonlySet<string>, key: string,
) {
  const current = inboxFocusTarget(after, expanded, key);
  if (current) return current;
  const previous = visibleControls(before, expanded);
  const index = previous.indexOf(key);
  if (index < 0) return undefined;
  const remaining = new Set(visibleControls(after, expanded));
  return [...previous.slice(index + 1), ...previous.slice(0, index).reverse()].find((control) => remaining.has(control));
}
