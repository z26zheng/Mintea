import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applyNotificationStates,
  buildAccountAlerts,
  buildBillDueAlerts,
  buildBudgetReminder,
  isAlertEnabled,
  buildBudgetNotifications,
  buildDerivedNotifications,
  buildFamilyMembershipNotification,
  countUnreadNotifications,
} from '../packages/core/src/domain/notifications.ts';
import { parseBudgetReminderTarget, resolveBudgetReminderTarget } from '../packages/core/src/domain/budget.ts';
import { assessConnection, assessConnectionForLaunch } from '../packages/core/src/domain/connectionHealth.ts';

const healthy = {
  severity: 'ok',
  label: 'Connected',
  detail: 'Synced today.',
  action: null,
};

const reconnect = {
  severity: 'critical',
  label: 'Needs sign-in',
  detail: 'Your bank needs you to sign in again before it will share new data.',
  action: 'reconnect',
};

const stale = {
  severity: 'warning',
  label: 'Out of date',
  detail: 'No new data for 5 days. Balances and totals may be behind.',
  action: null,
};

const source = (id, institutionName, health) => ({
  id,
  institutionName,
  health,
});

test('groups current connection conditions and duplicate review into one centre', () => {
  const notifications = buildDerivedNotifications(
    [
      source('item-stale-a', 'Chase', stale),
      source('item-stale-b', 'PNC', stale),
      source('item-login', 'Wells Fargo', reconnect),
      source('item-good', 'Ally', healthy),
    ],
    2,
  );

  assert.deepEqual(
    notifications.map(({ key }) => key),
    [
      'condition:connection-reconnect',
      'condition:duplicate-accounts',
      'condition:connection-stale',
    ],
  );
  assert.match(
    notifications.find(({ key }) => key === 'condition:connection-stale').message,
    /five days/,
  );
  assert.match(
    notifications.find(({ key }) => key === 'condition:connection-reconnect').title,
    /Wells Fargo/,
  );
  assert.equal(
    notifications.find(({ key }) => key === 'condition:duplicate-accounts').severity,
    'critical',
  );
});

test('healthy and informational connections do not create attention rows', () => {
  assert.deepEqual(
    buildDerivedNotifications(
      [source('item-good', 'Ally', healthy)],
      0,
    ),
    [],
  );
});

test('an unsupported connection keeps its alert and opens statement import', () => {
  const now = new Date('2026-08-09T12:00:00Z');
  const health = assessConnection({ status: 'error', error_code: 'ITEM_NOT_SUPPORTED' }, now);
  const bank = source('item-unsupported', 'Fictional Bank', health);
  const [notification] = buildDerivedNotifications([bank], 0);
  const [earlier] = buildDerivedNotifications([{ ...bank, health: reconnect }], 0);
  assert.equal(earlier.actionLabel, 'Review connections');
  assert.equal(earlier.href, '/(tabs)/settings?section=banks&task=connections');
  assert.equal(notification.key, earlier.key);
  assert.equal(notification.kind, earlier.kind);
  assert.equal(notification.severity, 'critical');
  assert.match(notification.title, /Fictional Bank/);
  assert.match(notification.message, /no longer supports syncing.*matching existing account/);
  assert.doesNotMatch(notification.message, /reconnect|sign in/i);
  assert.equal(notification.actionLabel, 'Import statements');
  assert.equal(notification.href, '/import');

  const state = { notification_key: earlier.key, read_at: '2026-08-09T11:00:00Z', dismissed_until: null };
  assert.equal(applyNotificationStates([notification], [state], now)[0].isUnread, false);
  assert.deepEqual(applyNotificationStates([notification], [{ ...state, dismissed_until: '2026-08-10T12:00:00Z' }], now), []);

  const [allUnsupported] = buildDerivedNotifications([bank, source('another-bank', null, health)], 0);
  assert.equal(allUnsupported.href, '/import');
  assert.match(allUnsupported.message, /matching existing account/);
});

test('one alert takes owners with both sign-in and unsupported bank connections to Bank settings', () => {
  const unsupported = assessConnection({ status: 'error', error_code: 'ITEM_NOT_SUPPORTED' }, new Date('2026-08-09'));
  const alerts = buildDerivedNotifications([
    source('item-unsupported', 'Fictional Bank', unsupported),
    source('item-login', 'Another Bank', reconnect),
    source('item-stale', 'Third Bank', stale),
  ], 0);
  assert.deepEqual(alerts.map(({ key }) => key), ['condition:connection-reconnect', 'condition:connection-stale']);
  assert.equal(alerts[0].title, '2 connections need attention');
  assert.match(alerts[0].message, /Some banks need a new sign-in.*no longer support syncing, import statements/);
  assert.doesNotMatch(alerts[0].message, /reconnect/i);
  assert.equal(alerts[0].actionLabel, 'Review connections');
  assert.equal(alerts[0].href, '/(tabs)/settings?section=banks&task=connections');
  assert.equal(alerts[1].href, '/(tabs)/settings?section=banks&task=connections');
});

test('held live repairs keep their alert state and direct owners to Bank connections', () => {
  const now = new Date('2026-12-28T10:00:00Z');
  const live = source('live-item', 'Fictional Bank', assessConnectionForLaunch({
    status: 'revoked', error_code: 'USER_PERMISSION_REVOKED', plaid_environment: 'production',
  }, now));
  const sandbox = source('sandbox-item', 'Test Bank', reconnect);
  const unsupported = source('unsupported-item', null, assessConnection({ status: 'error', error_code: 'ITEM_NOT_SUPPORTED' }, now));
  const [held] = buildDerivedNotifications([live], 0);
  const [existing] = buildDerivedNotifications([sandbox], 0);
  for (const key of ['key', 'kind', 'severity', 'actionLabel', 'href']) assert.equal(held[key], existing[key]);
  assert.match(held.message, /withdrawn.*Reconnecting live banks is paused/);
  assert.match(existing.message, /sign in again/);
  assert.equal(held.href, '/(tabs)/settings?section=banks&task=connections');
  const [mixed] = buildDerivedNotifications([sandbox, live, unsupported], 0);
  assert.match(mixed.message, /Reconnecting live banks is paused.*import statements into the matching existing accounts/);
  assert.equal(mixed.href, held.href);
  assert.equal(applyNotificationStates([held], [{ notification_key: existing.key, read_at: now.toISOString(), dismissed_until: null }], now)[0].isUnread, false);
});

test('read state is per key, while dismissal hides a condition until reminder time', () => {
  const [notification] = buildDerivedNotifications(
    [source('item-login', 'Wells Fargo', reconnect)],
    0,
  );
  const now = new Date('2026-08-09T12:00:00Z');

  const read = applyNotificationStates(
    [notification],
    [
      {
        notification_key: notification.key,
        read_at: '2026-08-09T11:00:00Z',
        dismissed_until: null,
      },
    ],
    now,
  );
  assert.equal(read.length, 1);
  assert.equal(read[0].isUnread, false);

  const dismissed = applyNotificationStates(
    [notification],
    [
      {
        notification_key: notification.key,
        read_at: null,
        dismissed_until: '2026-08-10T12:00:00Z',
      },
    ],
    now,
  );
  assert.deepEqual(dismissed, []);

  const returned = applyNotificationStates(
    [notification],
    [
      {
        notification_key: notification.key,
        read_at: null,
        dismissed_until: '2026-08-09T11:00:00Z',
      },
    ],
    now,
  );
  assert.equal(returned[0].isUnread, true);
  assert.equal(countUnreadNotifications(returned), 1);
});

test('budget conditions keep over-budget and unallocated income distinct', () => {
  const notifications = buildBudgetNotifications(
    [
      {
        categoryId: 'dining',
        categoryName: 'Dining out',
        month: '2026-08-01',
        plannedCents: 30000,
        spentCents: 38750,
      },
    ],
    { month: '2026-08-01', unallocatedCents: 142500 },
  );

  assert.deepEqual(
    notifications.map(({ key }) => key),
    [
      'condition:budget-over:2026-08-01:dining',
      'condition:budget-unallocated-income:2026-08-01',
    ],
  );
  assert.match(notifications[0].message, /\$87\.50/);
  assert.match(notifications[1].message, /\$1425\.00/);
});

test('family events are durable-looking records with stable, distinct keys', () => {
  const joined = buildFamilyMembershipNotification('joined', 'event-1');
  const left = buildFamilyMembershipNotification('left', 'event-2');

  assert.equal(joined.class, 'event');
  assert.equal(joined.kind, 'family-membership');
  assert.match(joined.title, /joined/);
  assert.match(left.title, /left/);
  assert.notEqual(joined.key, left.key);
});

test('Family access stays enabled and shared account updates respect their independent in-app preference', () => {
  const preferences = ['family-membership', 'family-access', 'family-sharing'].map((kind) => ({
    notification_kind: kind, in_app_enabled: false, email_enabled: false,
  }));
  assert.equal(isAlertEnabled('family-access', preferences), true);
  assert.equal(isAlertEnabled('family-sharing', preferences.slice(0, 2)), true);
  assert.equal(isAlertEnabled('family-sharing', preferences), false);
  assert.equal(isAlertEnabled('family-membership', preferences), false);
});


test('bill reminders are opt-in and only reflect tracked expected occurrences in the due window', () => {
  assert.equal(isAlertEnabled('bill-due', []), false);
  assert.equal(isAlertEnabled('connection-health', []), true);
  const preferences = [
    { notification_kind: 'bill-due', in_app_enabled: true, email_enabled: false },
    { notification_kind: 'connection-health', in_app_enabled: false, email_enabled: true },
  ];
  assert.equal(isAlertEnabled('bill-due', preferences), true);
  assert.equal(isAlertEnabled('connection-health', preferences), false);

  const today = '2026-12-21';
  const occurrence = (id, date, status = 'expected', state = 'tracked', nominalDate = date) => ({
    bill: { name: 'Private payee', plan: { id, state } },
    date, nominalDate, status, amountCents: 5200,
  });
  const alerts = buildBillDueAlerts([
    occurrence('today', today),
    occurrence('moved', '2026-12-23', 'expected', 'tracked', '2026-12-19'),
    occurrence('paid', today, 'paid'), occurrence('posted', today, 'posted'), occurrence('skipped', today, 'skipped'),
    occurrence('hidden', today, 'expected', 'hidden'), occurrence('past', '2026-12-20'), occurrence('late', '2026-12-25'),
  ], today, '2026-12-24');
  assert.deepEqual(alerts.map(({ key, title }) => [key, title]), [
    ['condition:bill-due:today:2026-12-21:2026-12-21', 'Bill due today'],
    ['condition:bill-due:moved:2026-12-19:2026-12-23', 'Bill due soon'],
  ]);
  assert.ok(alerts.every(({ message }) => !message.includes('Private payee') && !message.includes('52')));
});

test('bill alerts display each plan currency and omit settled or canceled occurrences', () => {
  const today = '2026-12-21';
  const occurrence = (id, currency, extra = {}) => ({
    bill: { plan: { id, name: 'Planned payment', state: 'tracked', currency, amount_cents: 5200 } },
    date: today, nominalDate: today, status: 'expected', amountCents: 5200, ...extra,
  });
  const canceled = occurrence('canceled', 'USD');
  canceled.bill.plan.cancellation_effective_date = today;
  const alerts = buildBillDueAlerts([
    occurrence('manual', 'USD'), occurrence('card', 'CAD'),
    occurrence('settled', 'CAD', { paymentId: 'paired-payment' }), canceled,
  ], today, '2026-12-24');
  assert.deepEqual(alerts.map(({ details }) => [details.currency, details.amountCents, details.date]), [
    ['USD', 5200, today], ['CAD', 5200, today],
  ]);
  const [ambiguous] = buildBillDueAlerts([occurrence('changed', 'USD', { hasPossibleMatch: true })], today, '2026-12-24');
  assert.equal(ambiguous.title, 'Check a possible bill payment');
  assert.equal(ambiguous.message, 'A posted charge could match this due date.');
  assert.equal(ambiguous.details.amountCents, 5200);
  assert.equal(ambiguous.possibleBillPayment, true);
});

test('threshold cards include only explicitly authorized display fields', () => {
  const alerts = buildAccountAlerts([
    { kind: 'low-balance', source_id: 'account-id', name: 'Private bank', cents: 123 },
    { kind: 'large-transaction', source_id: 'transaction-id', name: 'Private shop', cents: 321 },
  ]);
  assert.deepEqual(alerts.map(({ href }) => href), ['/account/account-id', '/transaction/transaction-id']);
  assert.ok(!JSON.stringify(alerts).includes('Private'));
  assert.ok(!JSON.stringify(alerts).includes('123'));
  assert.ok(!JSON.stringify(alerts).includes('321'));
});

test('an event stays dismissed while a snoozed condition returns', () => {
  const event = buildFamilyMembershipNotification('left');
  const [condition] = buildAccountAlerts([{ kind: 'low-balance', source_id: 'account' }]);
  const included = applyNotificationStates([event, condition], [
    { notification_key: event.key, read_at: null, dismissed_until: null, dismissed_at: '2026-08-09T12:00:00Z' },
    { notification_key: condition.key, read_at: null, dismissed_until: '2026-08-10T12:00:00Z' },
  ], new Date('2026-09-01T12:00:00Z'));
  assert.deepEqual(included.map(({ key }) => key), [condition.key]);
});

test('Budget reminders opt in separately and keep read and snooze state when the topic changes', () => {
  const funding = 'budget-funding-due';
  const expense = 'budget-expense-due';
  const fundingOnly = [{ notification_kind: funding, in_app_enabled: true, email_enabled: false }];
  assert.equal(isAlertEnabled(funding, []), false);
  assert.equal(isAlertEnabled(expense, []), false);
  assert.equal(isAlertEnabled(funding, fundingOnly), true);
  assert.equal(isAlertEnabled(expense, fundingOnly), false);
  assert.equal(isAlertEnabled(funding, [{ ...fundingOnly[0], in_app_enabled: false }]), false);

  const target = {
    targetId: '10000000-0000-4000-8000-000000000001',
    categoryId: '10000000-0000-4000-8000-000000000002',
    dueOn: '2028-02-29',
  };
  const review = buildBudgetReminder(funding, target, 'Car insurance', 'February 29, 2028');
  const scheduled = buildBudgetReminder(expense, target, 'Car insurance', 'February 29, 2028');
  const rescheduled = buildBudgetReminder(expense, { ...target, dueOn: '2028-02-28' }, 'Car insurance', 'February 28, 2028');
  const nextCycle = buildBudgetReminder(expense, { ...target, targetId: '10000000-0000-4000-8000-000000000003' },
    'Car insurance', 'February 28, 2029');
  assert.deepEqual(review.budgetTarget, target);
  assert.equal(scheduled.href, '/(tabs)/budget');
  assert.equal(scheduled.message, 'Car insurance is due by February 29, 2028 in your Budget plan.');
  assert.equal(review.key, scheduled.key);
  assert.equal(review.key, rescheduled.key);
  assert.notEqual(scheduled.key, nextCycle.key);

  const now = new Date('2028-02-27T10:00:00Z');
  const state = { notification_key: review.key, read_at: '2028-02-26T09:00:00Z', dismissed_until: null };
  assert.equal(applyNotificationStates([scheduled], [state], now)[0].isUnread, false);
  const snoozed = applyNotificationStates([scheduled], [{ ...state, dismissed_until: '2028-02-28T09:00:00Z' }], now);
  assert.equal(snoozed.length, 0);
});

test('Budget reminder links require a valid date and the current household target and category', () => {
  const targetId = '10000000-0000-4000-8000-000000000001';
  const categoryId = '10000000-0000-4000-8000-000000000002';
  const household = 'current-home';
  const link = { targetId, categoryId, dueOn: '2028-02-29' };
  const legacyTarget = { id: targetId, category_id: categoryId, household_id: household, due_month: '2028-02-01', due_date: null };
  const eligible = new Set([categoryId]);
  assert.deepEqual(parseBudgetReminderTarget(link), link);
  assert.equal(parseBudgetReminderTarget({ ...link, dueOn: '2027-02-29' }), null);
  assert.equal(parseBudgetReminderTarget({ ...link, dueOn: '2028-02-29T00:00:00Z' }), null);
  assert.equal(parseBudgetReminderTarget({ ...link, categoryId: [categoryId] }), null);
  assert.equal(parseBudgetReminderTarget({ ...link, targetId: '/(tabs)/bills' }), null);
  assert.equal(resolveBudgetReminderTarget(link, household, [legacyTarget], eligible), legacyTarget);
  assert.equal(resolveBudgetReminderTarget(link, household, [], eligible), undefined);
  assert.equal(resolveBudgetReminderTarget(link, 'other-home', [legacyTarget], eligible), undefined);
  assert.equal(resolveBudgetReminderTarget(link, household, [legacyTarget], new Set()), undefined);
  assert.equal(resolveBudgetReminderTarget(link, household, [{ ...legacyTarget, category_id: 'moved-category' }], eligible), undefined);

  const exactTarget = { ...legacyTarget, due_date: '2028-02-20' };
  assert.equal(resolveBudgetReminderTarget(link, household, [exactTarget], eligible), undefined);
  assert.equal(resolveBudgetReminderTarget({ ...link, dueOn: '2028-02-20' }, household, [exactTarget], eligible), exactTarget);
});
