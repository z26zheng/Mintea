import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { MutationObserver, QueryClient, timeoutManager } from '@tanstack/react-query';

import { parseBudgetReminderTarget } from '../packages/core/src/domain/budget.ts';
import { assessConnectionForLaunch } from '../packages/core/src/domain/connectionHealth.ts';
import { ensurePageReadActive } from '../packages/core/src/domain/exportPages.ts';
import * as notificationDomain from '../packages/core/src/domain/notifications.ts';
import { buildAlertInbox, inboxDueDate, inboxFocusAfterAction, inboxFocusTarget } from '../packages/core/src/domain/notificationInbox.ts';

const { countUnreadNotifications, isBudgetReminderKind } = notificationDomain;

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

const { outputText: notificationStore } = ts.transpileModule(
  readFileSync(new URL('../packages/core/src/db/notifications.ts', import.meta.url), 'utf8'),
  { compilerOptions: { module: ts.ModuleKind.CommonJS } },
);

test('a shared unsupported bank produces a statement import alert only for its owner in the active household', async () => {
  let reader = { id: 'owner', household_id: 'home' };
  const unsupported = { id: 'current-bank', owner_user_id: 'owner', household_id: 'home', institution_name: 'Fictional Bank',
    status: 'error', error_code: 'ITEM_NOT_SUPPORTED' };
  const items = [unsupported, { ...unsupported, id: 'other-home-bank', owner_user_id: 'member', household_id: 'other-home' }];
  const tables = {
    notification_preferences: [{ notification_kind: 'duplicate-accounts', in_app_enabled: false }],
    notification_states: [], notifications: [],
  };
  const client = {
    from(table) {
      assert.ok(Object.hasOwn(tables, table));
      const query = { select: () => query, eq: () => query, is: () => query, order: () => query,
        then: (resolve) => resolve({ data: tables[table] }) };
      return query;
    },
    rpc(name) {
      assert.equal(name, 'current_account_alert_details');
      return { abortSignal: async () => ({ data: [] }) };
    },
  };
  const modules = {
    '@tanstack/react-query': { timeoutManager },
    '../domain/exportPages': { ensurePageReadActive },
    './session': { fetchProfile: async () => reader },
    './client': { unwrap: ({ data }) => data },
    './accounts': { fetchPlaidItems: async () => items },
    '../domain/notifications': notificationDomain,
    '../domain/connectionHealth': { assessConnectionForLaunch },
  };
  const result = {};
  new Function('require', 'exports', notificationStore)((module) => modules[module] ?? {}, result);
  const ownAlerts = await result.fetchInAppNotifications(client);
  assert.equal(ownAlerts.length, 1);
  assert.match(ownAlerts[0].title, /Fictional Bank/);
  assert.equal(ownAlerts[0].href, '/import');
  reader = { id: 'member', household_id: 'home' };
  assert.deepEqual(await result.fetchInAppNotifications(client), []);
});

test('notification actions refuse to write into a new household after their original workspace changes', async () => {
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
  new Function('require', 'exports', notificationStore)((module) => modules[module] ?? {}, result);
  const now = new Date('2026-12-21T18:00:00Z');
  const key = 'condition:bill-due:2026-12-22';
  const oldScope = { userId: reader.id, householdId: 'old-home' };
  await assert.rejects(result.markNotificationRead(client, key, now, oldScope), /workspace changed/);
  await assert.rejects(result.markNotificationUnread(client, key, oldScope), /workspace changed/);
  await assert.rejects(result.dismissNotification(client, key, now, oldScope), /workspace changed/);
  await assert.rejects(result.dismissNotificationEvent(client, key, now, oldScope), /workspace changed/);
  assert.deepEqual(writes, []);
  await result.markNotificationRead(client, key, now, { userId: reader.id, householdId: reader.household_id }, 'warning');
  assert.deepEqual(writes, [['notification_states', {
    user_id: reader.id, household_id: reader.household_id, notification_key: key,
    read_at: now.toISOString(), dismissed_until: null, dismissed_at: null,
  }]]);
});

test('only current connection keys send displayed severity to the scoped read RPC', async () => {
  const owner = { id: 'owner', household_id: 'home' };
  const scope = { userId: owner.id, householdId: owner.household_id };
  const requests = [];
  const store = {};
  const client = {
    from() { assert.fail('A severity-bound read must not fall back to a direct write'); },
    async rpc(name, args) {
      requests.push([name, args]);
      if (args.p_severity === 'critical') return { data: null, error: { code: '40001' } };
      return { data: { read_at: '2026-12-22T18:00:00Z' } };
    },
  };
  new Function('require', 'exports', notificationStore)(() => ({}), store);
  assert.deepEqual(await store.markNotificationRead(client, 'condition:connection-stale', undefined, scope, 'warning'),
    { read_at: '2026-12-22T18:00:00Z' });
  await assert.rejects(store.markNotificationRead(client, 'condition:connection-reconnect', undefined, scope, 'critical'),
    /Could not confirm this bank alert/);
  await assert.rejects(store.markNotificationRead(client, 'condition:connection-stale', undefined, undefined, 'warning'),
    /workspace changed/);
  assert.deepEqual(requests, [
    ['mark_connection_notification_read', {
      p_user_id: owner.id, p_household_id: owner.household_id, p_key: 'condition:connection-stale', p_severity: 'warning',
    }],
    ['mark_connection_notification_read', {
      p_user_id: owner.id, p_household_id: owner.household_id, p_key: 'condition:connection-reconnect', p_severity: 'critical',
    }],
  ]);
});

test('a live critical reconnect does not inherit a read of its earlier warning', async () => {
  const owner = { id: 'owner', household_id: 'home' };
  const now = new Date('2026-12-22T18:00:00Z');
  const read = { household_id: owner.household_id, notification_key: 'condition:connection-reconnect',
    read_at: now.toISOString(), connection_read_severity: 'warning' };
  const items = [{ id: 'bank', owner_user_id: owner.id, household_id: owner.household_id, status: 'login_required', plaid_environment: 'production' }];
  const tables = {
    notification_preferences: [{ notification_kind: 'duplicate-accounts', in_app_enabled: false }],
    notification_states: [read], notifications: [],
  };
  const client = {
    from(table) {
      const query = { select: () => query, eq: () => query, is: () => query, order: () => query,
        then: (resolve) => resolve({ data: tables[table] }) };
      return query;
    },
    rpc(name) {
      assert.equal(name, 'current_account_alert_details');
      return { abortSignal: async () => ({ data: [] }) };
    },
  };
  const modules = {
    '@tanstack/react-query': { timeoutManager },
    '../domain/exportPages': { ensurePageReadActive },
    './session': { fetchProfile: async () => owner },
    './client': { unwrap: ({ data }) => data },
    './accounts': { fetchPlaidItems: async (_client, _signal, options) => {
      assert.deepEqual(options, { includeEnvironment: true });
      return items;
    } },
    '../domain/notifications': notificationDomain,
    '../domain/connectionHealth': { assessConnectionForLaunch },
  };
  const store = {};
  new Function('require', 'exports', notificationStore)((module) => modules[module] ?? {}, store);
  const alerts = () => store.fetchInAppNotifications(client, now);

  const [escalated] = await alerts();
  assert.equal(escalated.severity, 'critical');
  assert.equal(escalated.isUnread, true);
  assert.equal(escalated.readAt, null);
  assert.match(escalated.message, /Reconnecting live banks is paused/);
  assert.equal(escalated.href, '/(tabs)/settings?section=banks&task=connections');

  items[0].status = 'pending_expiration';
  assert.equal((await alerts())[0].isUnread, false);
  items[0].status = 'login_required';
  for (const connection_read_severity of ['critical', null]) {
    tables.notification_states = [{ ...read, connection_read_severity }];
    assert.equal((await alerts())[0].isUnread, false);
  }
  tables.notification_states = [{ ...read, dismissed_until: '2026-12-23T18:00:00Z' }];
  assert.deepEqual(await alerts(), []);
});

test('failed or stalled secondary sources leave only current alerts from verified sources', async (t) => {
  const profile = { id: 'reader', household_id: 'home', timezone: 'UTC' };
  const now = new Date('2026-12-28T13:00:00Z');
  const read = '2026-12-28T12:00:00Z';
  let failure;
  let profileReads;
  let accountReads;
  let currentReader = profile;
  let stalled;
  const personalStarted = Promise.withResolvers();
  const latePersonal = Promise.withResolvers();
  const event = (notification_key, notification_kind) => ({
    id: notification_key, notification_key, notification_kind,
    notification_class: 'event', severity: 'warning', title: notification_key,
    occurred_at: read, resolved_at: null,
  });
  const tables = {
    notification_preferences: [
      { notification_kind: 'connection-health', in_app_enabled: true },
      { notification_kind: 'duplicate-accounts', in_app_enabled: true },
      { notification_kind: 'family-access', in_app_enabled: false },
      { notification_kind: 'weekly-review', in_app_enabled: true },
      { notification_kind: 'budget-funding-due', in_app_enabled: true },
      { notification_kind: 'bill-due', in_app_enabled: true },
    ],
    notification_states: [
      { notification_key: 'role', household_id: profile.household_id, read_at: read },
      { notification_key: 'grouped', household_id: profile.household_id, dismissed_at: read },
    ],
    notifications: [event('role', 'family-access'), event('grouped', 'family-access'), event('weekly', 'weekly-review')],
  };
  const result = (source, data) => source === failure ? { error: new Error(source) } : { data };
  const client = {
    from(table) {
      const query = { select: () => query, eq: () => query, is: () => query, order: () => query,
        abortSignal: () => query, then: (resolve) => resolve(result(table, tables[table])) };
      return query;
    },
    rpc(name) {
      assert.ok(['refresh_my_weekly_review_notification', 'current_account_alert_details', 'current_irregular_budget_reminders'].includes(name));
      return { async abortSignal(signal) {
        if (stalled?.source === name) {
          stalled.started.resolve(signal);
          return new Promise(() => {}); // This transport ignores abort.
        }
        if (name === 'current_account_alert_details') {
          if (failure === 'late-personal') {
            personalStarted.resolve();
            return latePersonal.promise;
          }
          return result(name, [{ kind: 'large-transaction', source_id: 'fixture-debit' }]);
        }
        return result(name, []);
      } };
    },
  };
  const modules = {
    '@tanstack/react-query': { timeoutManager },
    '../domain/exportPages': { ensurePageReadActive },
    './session': { fetchProfile: async () => {
      if (failure === 'scope' && ++profileReads === 2) return { ...profile, household_id: 'elsewhere' };
      return currentReader;
    } },
    './client': { unwrap: ({ data, error }) => { if (error) throw error; return data; } },
    './accounts': {
      fetchAccounts: async () => {
        if (++accountReads === 2 && failure === 'duplicate-accounts') throw new Error('Accounts unavailable');
        return [];
      },
      fetchPlaidItems: async () => {
        if (failure === 'plaid-items') throw new Error('Bank status unavailable');
        return [{ id: 'fixture-bank', owner_user_id: profile.id, household_id: profile.household_id,
          status: 'login_required', institution_name: 'Fictional Bank' }];
      },
      attachInstitutions: (accounts) => accounts,
    },
    '../domain/dataTrust': { findOwnedDuplicateAccountCandidates: () => [] },
    '../domain/connectionHealth': { assessConnectionForLaunch },
    './recurring': { fetchBillTracking: async () => {
      if (failure === 'bills') throw new Error('Bills unavailable');
      return { plans: [] };
    } },
    '../domain/dates': { toIsoDateInTimeZone: () => '2026-12-28' },
    '../domain/recurring': { addBillDays: () => '2026-12-31', buildRecurringWorkspace: () => ({ events: [] }) },
    '../domain/notifications': notificationDomain,
  };
  const store = {};
  new Function('require', 'exports', notificationStore)((module) => modules[module] ?? {}, store);
  for (failure of [
    'refresh_my_weekly_review_notification', 'current_irregular_budget_reminders', 'bills',
    'duplicate-accounts', 'plaid-items', 'current_account_alert_details', undefined,
  ]) {
    accountReads = 0;
    const { incomplete, notices, scope } = await store.fetchInAppNotificationInbox(client, now);
    assert.deepEqual(scope, { userId: profile.id, householdId: profile.household_id });
    assert.equal(incomplete, Boolean(failure));
    const expected = ['role'];
    if (failure !== 'refresh_my_weekly_review_notification') expected.push('weekly');
    if (failure !== 'current_account_alert_details') expected.push('condition:large-transaction:fixture-debit');
    if (failure !== 'plaid-items') expected.push('condition:connection-reconnect');
    assert.deepEqual(notices.map(({ key }) => key).sort(), expected.sort());
    assert.equal(notices.find(({ key }) => key === 'role').readAt, read);
  }
  for (failure of ['notification_states', 'notifications', 'notification_preferences']) {
    await assert.rejects(store.fetchInAppNotificationInbox(client, now), { message: failure });
  }
  failure = 'scope';
  profileReads = 0;
  await assert.rejects(store.fetchInAppNotificationInbox(client, now), /scope changed/);

  failure = 'late-personal';
  const pending = store.fetchInAppNotificationInbox(client, now);
  await personalStarted.promise;
  currentReader = { ...profile, id: 'other-reader' };
  latePersonal.resolve({ error: new Error('Personal alerts unavailable') });
  await assert.rejects(pending, /scope changed/);

  failure = undefined;
  currentReader = profile;
  t.mock.timers.enable({ apis: ['setTimeout'] });
  for (const [source, unavailable, surviving] of [
    ['refresh_my_weekly_review_notification', 'weekly', 'condition:large-transaction:fixture-debit'],
    ['current_account_alert_details', 'condition:large-transaction:fixture-debit', 'weekly'],
  ]) {
    stalled = { source, started: Promise.withResolvers() };
    let finished = false;
    const inbox = store.fetchInAppNotificationInbox(client, now).then((result) => {
      finished = true;
      return result;
    });
    const optionalSignal = await stalled.started.promise;
    await settle();
    t.mock.timers.tick(3_999);
    await settle();
    assert.equal(finished, false);
    assert.equal(optionalSignal.aborted, false);
    t.mock.timers.tick(1);
    const { incomplete, notices } = await inbox;
    assert.equal(optionalSignal.aborted, true);
    assert.equal(incomplete, true);
    assert.ok(notices.some(({ key }) => key === 'role'));
    assert.ok(notices.some(({ key }) => key === surviving));
    assert.ok(!notices.some(({ key }) => key === unavailable));
  }

  stalled = { source: 'current_account_alert_details', started: Promise.withResolvers() };
  const revokedInbox = store.fetchInAppNotificationInbox(client, now);
  await stalled.started.promise;
  currentReader = { ...profile, household_id: 'elsewhere' };
  t.mock.timers.tick(4_000);
  await assert.rejects(revokedInbox, /scope changed/);

  currentReader = profile;
  stalled = { source: 'current_account_alert_details', started: Promise.withResolvers() };
  const controller = new AbortController();
  const retiredQuery = store.fetchInAppNotificationInbox(client, now, controller.signal);
  const optionalSignal = await stalled.started.promise;
  controller.abort();
  await assert.rejects(retiredQuery, { name: 'AbortError' });
  assert.equal(optionalSignal.aborted, true);
});

const route = new URL('../apps/mintea/app/(tabs)/notifications.tsx', import.meta.url);
const { outputText: routeModule } = ts.transpileModule(readFileSync(route, 'utf8'), {
  fileName: route.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const els = (...names) => Object.fromEntries(names.map((name) => [name, name]));
const node = (type, props) => ({ type, props });
const settle = () => new Promise(setImmediate);

function inboxScreen(initialNotices, incomplete = false) {
  let cursor;
  let effects;
  const slots = [];
  const writes = [];
  const destinations = [];
  const handoffs = [];
  const focus = [];
  const refreshes = [];
  const retries = [];
  const queryKeys = { notifications: ['notifications'], profile: ['profile'] };
  const queryClient = new QueryClient({ defaultOptions: { mutations: { gcTime: 0 } } });
  let reader = { id: 'reader', household_id: 'home' };
  let sessionScope = {};
  let currentSession = true;
  let appStateChange;
  let refetch = Promise.resolve();
  queryClient.setQueryData(queryKeys.profile, reader);
  const replaceNotices = (notices, incomplete) => queryClient.setQueryData(queryKeys.notifications, {
    scope: { userId: reader.id, householdId: reader.household_id }, notices, incomplete,
  });
  replaceNotices(initialNotices, incomplete);
  const inboxQuery = queryClient.getQueryCache().find({ queryKey: queryKeys.notifications });
  queryClient.invalidateQueries = (filters) => { refreshes.push(filters); return refetch; };
  const react = {
    useState(initial) {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
      return [slots[slot], (next) => { slots[slot] = typeof next === 'function' ? next(slots[slot]) : next; }];
    },
    useRef: (current) => react.useState(() => ({ current }))[0],
    useMemo(calculate, deps) {
      const slot = cursor++;
      const previous = slots[slot];
      if (previous && deps.every((value, index) => Object.is(value, previous.deps[index]))) return previous.value;
      const value = calculate();
      slots[slot] = { deps, value };
      return value;
    },
    useCallback: (callback, deps) => react.useMemo(() => callback, deps),
    useLayoutEffect(effect, deps) {
      const slot = cursor++;
      const previous = slots[slot];
      if (previous && deps.every((value, index) => Object.is(value, previous.deps[index]))) return;
      effects.push(() => {
        previous?.cleanup?.();
        slots[slot] = { deps, cleanup: effect() };
      });
    },
  };
  function write(action, key, scope, severity) {
    const deferred = Promise.withResolvers();
    writes.push({ action, key, scope, severity, ...deferred });
    return deferred.promise;
  }
  const modules = {
    react,
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { ...els('Text', 'View'), Platform: { OS: 'ios' }, useWindowDimensions: () => ({ width: 390, fontScale: 1 }),
      AppState: { addEventListener: (_event, listener) => {
        appStateChange = listener;
        return { remove() { appStateChange = undefined; } };
      } } },
    'expo-router': {
      useLocalSearchParams: () => ({}),
      useRouter: () => ({ push: (href) => destinations.push(href) }),
      useNavigation: () => ({ isFocused: () => true }),
      useFocusEffect: (effect) => react.useLayoutEffect(effect, [effect]),
    },
    '@tanstack/react-query': {
      useQueryClient: () => queryClient,
      useQuery: ({ queryKey }) => {
        const state = queryClient.getQueryState(queryKey);
        return { ...state, isSuccess: state.status === 'success', isError: state.status === 'error',
          isFetching: state.fetchStatus === 'fetching', isPaused: state.fetchStatus === 'paused', refetch: () => {
            retries.push(queryKey);
            inboxQuery.setState({ fetchStatus: 'fetching' });
          } };
      },
      useMutation(options) {
        const [observer] = react.useState(() => new MutationObserver(queryClient, options));
        observer.setOptions(options);
        const result = observer.getCurrentResult();
        return { ...result, mutateAsync: result.mutate };
      },
    },
    '@mintea/core': {
      buildAlertInbox, countUnreadNotifications, inboxDueDate, inboxFocusAfterAction, inboxFocusTarget,
      isBudgetReminderKind, parseBudgetReminderTarget, queryKeys, toIsoDateInTimeZone() {},
      notificationsQuery: () => ({ queryKey: queryKeys.notifications }),
      profileQuery: () => ({ queryKey: queryKeys.profile }),
      markNotificationRead: (_client, key, _now, scope, severity) => write('read', key, scope, severity),
      markNotificationUnread: (_client, key, scope) => write('unread', key, scope),
      dismissNotification: (_client, key, _now, scope) => write('snooze', key, scope),
      dismissNotificationEvent: (_client, key, _now, scope) => write('dismiss', key, scope),
    },
    '../../lib/auth': { useAuth: () => {
      const original = sessionScope;
      return { session: { user: reader }, sessionScope, isCurrentSession: () => currentSession && original === sessionScope };
    } },
    '../../lib/billAlertHandoff': { stageBillAlert: (scope, target) => {
      handoffs.push({ scope, target });
      return 'handoff';
    } },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({
      idFor: (key) => key,
      remember: (...args) => focus.push(args),
      restoreAfterUpdate: (...args) => focus.push(args),
    }) },
    '../../components/AppNavigation': els('ProfileShortcut'),
    '../../components/AlertPreferences': els('AlertPreferences'),
    '../../components/ui': els('EmptyState', 'ErrorNotice', 'IconButton', 'Loading', 'Screen', 'SegmentedControl', 'Title'),
    '../../components/Notifications': els('NotificationCard', 'NotificationGroupCard'),
  };
  const exports = {};
  new Function('require', 'exports', routeModule)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  return {
    writes, refreshes, retries, destinations, handoffs, focus,
    replaceReader(id) {
      reader = { id, household_id: id === 'reader' ? 'home' : 'other-home' };
      sessionScope = {};
      queryClient.setQueryData(queryKeys.profile, reader);
    },
    replaceNotices(next, incomplete = false) {
      replaceNotices(next, incomplete);
      inboxQuery.setState({ fetchStatus: 'idle' });
    },
    poll() { inboxQuery.setState({ fetchStatus: 'fetching' }); },
    pausePolling() { inboxQuery.setState({ fetchStatus: 'paused' }); },
    changeAppState(state) { appStateChange?.(state); },
    replaceHousehold(household_id) {
      reader = { ...reader, household_id };
      queryClient.setQueryData(queryKeys.profile, reader);
    },
    retireSession() { currentSession = false; },
    failRefresh() { inboxQuery.setState({ status: 'error', fetchStatus: 'idle' }); },
    data: () => queryClient.getQueryData(queryKeys.notifications).notices,
    delayRefresh() {
      const deferred = Promise.withResolvers();
      refetch = deferred.promise;
      return deferred;
    },
    render() {
      cursor = 0;
      effects = [];
      const nodes = [];
      function visit(value) {
        if (Array.isArray(value)) value.forEach(visit);
        else if (value?.props) {
          nodes.push(value);
          visit(value.props.children);
        }
      }
      visit(exports.default());
      effects.forEach((effect) => effect());
      const error = nodes.find(({ type }) => type === 'ErrorNotice')?.props;
      return {
        card: (key) => nodes.find(({ type, props }) => type === 'NotificationCard' && props.notification.key === key)?.props,
        error: error?.message,
        retry: error?.onRetry,
        empty: nodes.some(({ type }) => type === 'EmptyState'),
      };
    },
  };
}

const readAt = '2026-12-24T15:00:00Z';
const transactionAlert = notice('debit', 'large-transaction', 'info', { class: 'event', href: '/transaction/debit' });
const otherAlert = notice('connection', 'connection-health', 'critical', { href: '/connections' });
const billTarget = { planId: 'phone', nominalDate: '2026-12-24', date: '2026-12-24' };
const billAlert = notice('phone', 'bill-due', 'warning', { billTarget });

test('the inbox shows a current security notice during a reminder failure and retries without reviving cached notices', async () => {
  const family = notice('role', 'family-access', 'warning', { class: 'event', href: '/family', resolvedAt: null });
  const ui = inboxScreen([family, billAlert], true);
  ui.render();
  await settle();
  const partial = ui.render();
  assert.match(partial.error, /Some alerts could not be checked/);
  assert.equal(partial.card(family.key).notification, family);
  partial.card(family.key).onOpen(family);
  await settle();
  assert.deepEqual([ui.writes[0].action, ui.writes[0].key], ['read', family.key]);
  ui.writes[0].resolve({ read_at: readAt });
  await settle();
  const handled = ui.render();
  assert.deepEqual(ui.destinations, [{ pathname: '/family', params: { task: 'people' } }]);
  assert.equal(handled.card(family.key).notification.readAt, readAt);
  handled.retry();
  assert.deepEqual(ui.retries, [['notifications']]);
  assert.equal(ui.render().card(family.key).notification.readAt, readAt);
  assert.equal(ui.render().card(billAlert.key), undefined);
  assert.equal(ui.render().empty, false);

  ui.replaceNotices([family, billAlert]);
  assert.equal(ui.render().error, undefined);
  assert.ok(ui.render().card(billAlert.key));
  ui.failRefresh();
  assert.match(ui.render().error, /Could not load your alerts/);
  assert.equal(ui.render().card(family.key), undefined);
  assert.equal(ui.render().empty, false);

  ui.replaceNotices([], true);
  assert.equal(ui.render().empty, false);
  ui.replaceNotices([]);
  assert.equal(ui.render().empty, true);

  ui.replaceNotices([family], true);
  ui.replaceReader('other-reader');
  assert.equal(ui.render().card(family.key), undefined);
  await settle();
  assert.equal(ui.render().card(family.key), undefined);
});

test('background polling retains only same-scope access notices and rechecks after app resume', async () => {
  const family = notice('role', 'family-access', 'warning', { class: 'event', href: '/family', resolvedAt: null });
  const notices = [family, billAlert];
  const ui = inboxScreen(notices, true);
  assert.equal(ui.render().card(family.key), undefined);
  await settle();
  const previousBill = ui.render().card(billAlert.key);
  ui.poll();
  assert.ok(ui.render().card(family.key));
  assert.equal(ui.render().card(billAlert.key), undefined);
  previousBill.onOpen(billAlert);
  assert.equal(ui.writes.length, 0);

  ui.changeAppState('background');
  assert.equal(ui.render().card(family.key), undefined);
  const recheck = ui.delayRefresh();
  ui.changeAppState('active');
  assert.equal(ui.render().card(family.key), undefined);
  ui.replaceNotices([], true);
  recheck.resolve();
  await settle();
  assert.equal(ui.render().card(family.key), undefined);
  assert.equal(ui.render().empty, false);

  ui.replaceNotices(notices, true);
  ui.poll();
  assert.ok(ui.render().card(family.key));
  ui.pausePolling();
  assert.equal(ui.render().card(family.key), undefined);
  ui.poll();
  ui.replaceHousehold('elsewhere');
  assert.equal(ui.render().card(family.key), undefined);
  await settle();
  assert.equal(ui.render().card(family.key), undefined);

  ui.replaceNotices(notices, true);
  ui.poll();
  assert.ok(ui.render().card(family.key));
  ui.retireSession();
  assert.equal(ui.render().card(family.key), undefined);
});

test('Open and Mark read use exact connection severity and leave newer alerts unchanged on late replies', async () => {
  const key = 'condition:connection-reconnect';
  const warning = notice(key, 'connection-health', 'warning', { href: '/connections' });
  const critical = { ...warning, severity: 'critical' };
  const stale = notice('condition:connection-stale', 'connection-health', 'warning', { href: '/connections' });
  const ui = inboxScreen([warning, stale]);
  ui.render();
  await settle();
  ui.render().card(key).onOpen(warning);
  await settle();
  assert.equal(ui.writes[0].severity, 'warning');
  ui.replaceNotices([critical, stale]);
  ui.writes[0].resolve({ read_at: readAt });
  await settle();
  assert.deepEqual(ui.data(), [critical, stale]);
  assert.deepEqual(ui.destinations, []);
  assert.deepEqual(ui.refreshes.at(-1), { queryKey: ['notifications'], exact: true });

  ui.render().card(key).onToggleRead(critical);
  await settle();
  assert.equal(ui.writes[1].severity, 'critical');
  ui.writes[1].reject(new Error('Could not confirm this bank alert'));
  await settle();
  assert.equal(ui.render().error, 'Could not confirm this bank alert');
  assert.equal(ui.data()[0].isUnread, true);
  assert.equal(ui.refreshes.length, 3);

  ui.render().card(stale.key).onToggleRead(stale);
  await settle();
  assert.equal(ui.writes[2].severity, 'warning');
  ui.writes[2].resolve({ read_at: readAt });
  await settle();
  const readStale = ui.render().card(stale.key);
  assert.equal(readStale.notification.isUnread, false);
  readStale.onOpen(readStale.notification);
  await settle();
  assert.equal(ui.writes[3].severity, 'warning');
  ui.writes[3].resolve({ read_at: readAt });
  await settle();
  assert.deepEqual(ui.destinations, ['/connections']);
});

test('active Family events open the matching read-only section and resolved events stay hidden', async () => {
  const access = notice('event:family-access:change', 'family-access', 'warning', { class: 'event', href: '/family', resolvedAt: null });
  const sharing = notice('event:family-sharing:change', 'family-sharing', 'info', { class: 'event', href: '/family', resolvedAt: null });
  const roster = notice('event:family-member-left:change', 'family-membership', 'info', { class: 'event', href: '/family', resolvedAt: null });
  const resolved = { ...access, key: 'event:family-access:old', resolvedAt: readAt };
  const ui = inboxScreen([sharing, access, roster, resolved]);
  ui.render();
  await settle();

  assert.equal(ui.render().card(resolved.key), undefined);
  for (const event of [access, sharing, roster]) {
    ui.render().card(event.key).onOpen(event);
    await settle();
    const write = ui.writes.at(-1);
    assert.deepEqual([write.action, write.key], ['read', event.key]);
    write.resolve({ read_at: readAt });
    await settle();
    assert.equal(ui.render().card(event.key).notification.isUnread, false);
  }
  assert.equal(ui.writes.length, 3);
  assert.deepEqual(ui.destinations, [
    { pathname: '/family', params: { task: 'people' } },
    { pathname: '/family', params: { task: 'shared-money' } },
    { pathname: '/family', params: { task: 'people' } },
  ]);
});

test('opening an unread alert waits only for its write and disables only that card', async () => {
  const ui = inboxScreen([transactionAlert, otherAlert]);
  ui.render();
  await settle();
  const refresh = ui.delayRefresh();
  const card = ui.render().card('debit');
  card.onOpen(card.notification);
  card.onOpen(card.notification);
  await settle();
  const saving = ui.render();
  assert.equal(saving.card('debit').busy, true);
  assert.equal(saving.card('connection').busy, false);
  assert.equal(ui.writes.length, 1);
  assert.deepEqual(ui.writes[0].scope, { userId: 'reader', householdId: 'home' });
  assert.deepEqual(ui.destinations, []);
  assert.equal(ui.refreshes.length, 1);

  ui.writes[0].resolve({ read_at: readAt });
  await settle();
  assert.deepEqual(ui.destinations, ['/transaction/debit']);
  assert.deepEqual(ui.focus, [['debit', 'debit']]);
  assert.equal(ui.refreshes.length, 2);
  assert.deepEqual(ui.refreshes[1], { queryKey: ['notifications'], exact: true });
  const saved = ui.render();
  assert.equal(saved.card('debit').busy, false);
  assert.equal(saved.card('debit').notification.readAt, readAt);
  assert.equal(saved.card('connection').notification.isUnread, true);
  refresh.resolve();
});

test('a failed mark-read stays retryable and the successful retry opens the scoped bill target', async () => {
  const ui = inboxScreen([billAlert]);
  ui.render();
  await settle();
  const first = ui.render().card('phone');
  first.onOpen(first.notification);
  await settle();
  ui.writes[0].reject(new Error('Could not save this alert'));
  await settle();
  const failed = ui.render();
  assert.equal(failed.error, 'Could not save this alert');
  assert.equal(failed.card('phone').busy, false);
  assert.equal(failed.card('phone').notification.isUnread, true);
  assert.deepEqual(ui.destinations, []);
  assert.deepEqual(ui.handoffs, []);
  assert.equal(ui.refreshes.length, 1);

  const retry = failed.card('phone');
  retry.onOpen(retry.notification);
  await settle();
  ui.writes[1].resolve({ read_at: readAt });
  await settle();
  assert.equal(ui.render().error, undefined);
  assert.deepEqual(ui.handoffs, [{ scope: { userId: 'reader', householdId: 'home' }, target: billTarget }]);
  assert.deepEqual(ui.destinations, [{ pathname: '/(tabs)/bills', params: { fromOverview: 'calendar', billAlert: 'handoff' } }]);
});

test('a late write or error never updates or opens an alert after sign-in is replaced', async () => {
  for (const id of ['reader', 'other-reader']) {
    for (const succeeds of [true, false]) {
      const ui = inboxScreen([billAlert]);
      ui.render();
      await settle();
      const card = ui.render().card('phone');
      card.onOpen(card.notification);
      await settle();

      // Replace auth and cache before a subsequent React render updates the scene.
      ui.replaceReader(id);
      ui.replaceNotices([{ ...billAlert, title: 'Current login alert' }]);
      if (succeeds) ui.writes[0].resolve({ read_at: readAt });
      else ui.writes[0].reject(new Error('Old login error'));
      await settle();
      assert.equal(ui.data()[0].isUnread, true);
      assert.equal(ui.refreshes.length, 1);
      assert.deepEqual(ui.destinations, []);
      assert.deepEqual(ui.handoffs, []);
      assert.deepEqual(ui.focus, []);
      ui.render();
      await settle();
      const replacement = ui.render();
      assert.equal(replacement.error, undefined);
      assert.equal(replacement.card('phone').busy, false);
    }
  }
});

test('a newer alert open supersedes the pending navigation while both writes can succeed', async () => {
  const ui = inboxScreen([transactionAlert, otherAlert]);
  ui.render();
  await settle();
  const before = ui.render();
  before.card('debit').onOpen(transactionAlert);
  before.card('connection').onOpen(otherAlert);
  await settle();
  assert.deepEqual(ui.writes.map(({ key }) => key), ['debit', 'connection']);
  ui.writes[0].resolve({ read_at: readAt });
  ui.writes[1].resolve({ read_at: readAt });
  await settle();
  assert.deepEqual(ui.destinations, ['/connections']);
  assert.ok(ui.data().every(({ isUnread }) => !isUnread));
});

test('a pending open cannot hand off a bill or Budget target that changed in the inbox', async () => {
  const budgetTarget = {
    targetId: 'aaaaaaaa-0000-4000-8000-000000000001', categoryId: 'aaaaaaaa-0000-4000-8000-000000000002',
    dueOn: '2026-12-24',
  };
  const budgetAlert = notice('savings', 'budget-funding-due', 'info', { href: '/(tabs)/budget', budgetTarget });
  for (const [before, updated] of [
    [billAlert, { ...billAlert, billTarget: { ...billTarget, nominalDate: '2026-12-25' } }],
    [budgetAlert, { ...budgetAlert, budgetTarget: { ...budgetTarget, dueOn: '2026-12-25' } }],
  ]) {
    const ui = inboxScreen([before]);
    ui.render();
    await settle();
    ui.render().card(before.key).onOpen(before);
    await settle();
    ui.replaceNotices([updated]);
    ui.writes[0].resolve({ read_at: readAt });
    await settle();
    assert.deepEqual(ui.destinations, []);
    assert.deepEqual(ui.handoffs, []);
    assert.match(ui.render().error, /unavailable/);
  }
});

test('snoozing a bill moves focus to the surviving alert while refresh is pending', async () => {
  const ui = inboxScreen([billAlert, transactionAlert]);
  ui.render();
  await settle();
  const refresh = ui.delayRefresh();
  ui.render().card('phone').onDismiss(billAlert);
  await settle();
  assert.equal(ui.writes[0].action, 'snooze');
  ui.writes[0].resolve({ read_at: null });
  await settle();
  assert.deepEqual(ui.focus, [['debit']]);
  assert.deepEqual(ui.data(), [transactionAlert]);
  assert.equal(ui.refreshes.length, 2);
  refresh.resolve();
});
