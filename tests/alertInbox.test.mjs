import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { buildAlertInbox, inboxDueDate, inboxFocusAfterAction, inboxFocusTarget } from '../packages/core/src/domain/notificationInbox.ts';

function notice(key, kind, severity, properties = {}) {
  return {
    key, kind, severity, class: 'condition', title: key, icon: 'calendar-outline', message: '',
    actionLabel: 'Review', href: '/(tabs)/bills', isUnread: true, readAt: null, dismissedUntil: null, isDismissed: false,
    ...properties,
  };
}

function evidence(key, kind, severity, date, currency = 'USD', properties) {
  return notice(key, kind, severity, { details: { label: key, date, currency, amountCents: 1_000 }, ...properties });
}

test('critical alerts stay separate at the top and section counts reflect only current notices', () => {
  const criticalUnread = notice('account-needs-review', 'connection-health', 'critical');
  const criticalRead = notice('needs-reauth', 'connection-health', 'critical', { isUnread: false });
  const warning = notice('low-account', 'low-balance', 'warning');
  const read = notice('weekly-review', 'weekly-review', 'success', { isUnread: false });
  const dismissed = notice('snoozed', 'bill-due', 'info', { isDismissed: true });
  const resolved = notice('resolved', 'duplicate-accounts', 'critical', { resolvedAt: '2026-12-19T09:00:00Z' });
  const sections = buildAlertInbox([criticalRead, read, resolved, dismissed, warning, criticalUnread]);
  assert.deepEqual(sections.map(({ id, count }) => [id, count]), [['critical', 2], ['unread', 1], ['read', 1]]);
  assert.deepEqual(sections[0].entries, [
    { type: 'notice', notice: criticalUnread }, { type: 'notice', notice: criticalRead },
  ]);
  assert.deepEqual(sections[1].entries, [{ type: 'notice', notice: warning }]);
  assert.deepEqual(sections[2].entries, [{ type: 'notice', notice: read }]);
});

test('groups preserve per-notice currencies and state while providing due and recorded date context', () => {
  const early = evidence('electric', 'bill-due', 'info', '2026-12-22');
  const late = evidence('internet', 'bill-due', 'info', '2026-12-24', 'CAD');
  const today = evidence('phone', 'bill-due', 'warning', '2026-12-21');
  const read = evidence('read-bill', 'bill-due', 'info', '2026-12-23', 'USD', { isUnread: false });
  const usd = evidence('checking', 'low-balance', 'warning', '2026-12-19');
  const cad = evidence('savings', 'low-balance', 'warning', '2026-12-20', 'CAD');
  const postedFirst = evidence('first-debit', 'large-transaction', 'info', '2026-12-18');
  const postedLater = evidence('latest-debit', 'large-transaction', 'info', '2026-12-21');
  const [unread, readSection] = buildAlertInbox([late, usd, read, today, postedFirst, early, postedLater, cad]);
  assert.equal(unread.count, 7);
  const [dueNow, balances, bills, transactions] = unread.entries;
  assert.deepEqual(dueNow, { type: 'notice', notice: today });
  assert.deepEqual([balances.label, balances.dateLabel, balances.dateRange, balances.notices], [
    'Low balances', 'Recorded', { first: '2026-12-19', last: '2026-12-20' }, [cad, usd],
  ]);
  assert.deepEqual([bills.label, bills.dateLabel, bills.dateRange, bills.notices], [
    'Bill reminders', 'Due', { first: '2026-12-22', last: '2026-12-24' }, [early, late],
  ]);
  assert.deepEqual([transactions.dateLabel, transactions.dateRange, transactions.notices], [
    'Posted', { first: '2026-12-18', last: '2026-12-21' }, [postedLater, postedFirst],
  ]);
  assert.deepEqual(readSection.entries, [{ type: 'notice', notice: read }]);
});

test('recurring budget notices keep their own destinations and malformed dates cannot represent a group', () => {
  const fund = (key, dueOn) => notice(key, 'budget-funding-due', 'info', { budgetTarget: { targetId: key, dueOn } });
  const early = fund('car-insurance', '2026-12-22');
  const later = fund('annual-fee', '2026-12-24');
  const unavailable = fund('bad-date', '2026-02-30');
  const expense = { ...later, key: 'pet-care', kind: 'budget-expense-due' };
  const [{ entries: [savings, irregular] }] = buildAlertInbox([later, expense, unavailable, early]);
  assert.deepEqual(savings.notices, [early, later, unavailable]);
  assert.equal(savings.dateRange, null);
  assert.equal(inboxDueDate(unavailable), null);
  assert.deepEqual(irregular, { type: 'notice', notice: expense });
});

test('focus follows a moved alert to its disclosure and chooses a surviving control after removal', () => {
  const bill = (key, date, isUnread) => evidence(key, 'bill-due', 'info', date, 'USD', { isUnread });
  const changed = bill('first', '2026-12-22', true);
  const next = bill('next', '2026-12-23', true);
  const read = bill('read', '2026-12-24', false);
  const before = buildAlertInbox([changed, next, read]);
  const after = buildAlertInbox([{ ...changed, isUnread: false }, next, read]);
  const expanded = new Set([before[0].entries[0].key]);
  const readGroup = after[1].entries[0].key;
  assert.equal(inboxFocusAfterAction(before, after, expanded, changed.key), readGroup);
  assert.equal(inboxFocusTarget(after, new Set([readGroup]), changed.key), changed.key);
  assert.equal(inboxFocusAfterAction(before, buildAlertInbox([next, read]), expanded, changed.key), next.key);
  assert.equal(inboxFocusAfterAction(before, [], expanded, changed.key), undefined);
});

test('notification actions refuse to write into a new household after their original workspace changes', async () => {
  const { outputText } = ts.transpileModule(
    readFileSync(new URL('../packages/core/src/db/notifications.ts', import.meta.url), 'utf8'),
    { compilerOptions: { module: ts.ModuleKind.CommonJS } },
  );
  const reader = { id: 'reader', household_id: 'new-home' };
  const writes = [];
  const result = {};
  const client = {
    auth: { getUser: async () => ({ data: { user: { id: reader.id } } }) },
    from: (table) => ({ upsert: (row) => {
      writes.push([table, row]);
      return { select: () => ({ single: async () => row }) };
    } }),
  };
  const modules = { './session': { fetchProfile: async () => reader }, './client': { unwrap: (row) => row } };
  new Function('require', 'exports', outputText)((module) => modules[module] ?? {}, result);
  const now = new Date('2026-12-21T18:00:00Z');
  const key = 'condition:bill-due:2026-12-22';
  const oldScope = { userId: reader.id, householdId: 'old-home' };
  await assert.rejects(result.markNotificationRead(client, key, now, oldScope), /workspace changed/);
  await assert.rejects(result.markNotificationUnread(client, key, oldScope), /workspace changed/);
  await assert.rejects(result.dismissNotification(client, key, now, oldScope), /workspace changed/);
  await assert.rejects(result.dismissNotificationEvent(client, key, now, oldScope), /workspace changed/);
  assert.deepEqual(writes, []);
  await result.markNotificationRead(client, key, now, { userId: reader.id, householdId: reader.household_id });
  assert.deepEqual(writes, [['notification_states', {
    user_id: reader.id, household_id: reader.household_id, notification_key: key,
    read_at: now.toISOString(), dismissed_until: null, dismissed_at: null,
  }]]);
});
