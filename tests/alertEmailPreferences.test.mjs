import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import { timeoutManager } from '@tanstack/react-query';
import { webAuthTask } from '../apps/mintea/lib/authFlow.ts';
import * as alerts from '../packages/core/src/domain/notifications.ts';
import { isValidTimeZone } from '../packages/core/src/domain/dates.ts';
import { ensurePageReadActive } from '../packages/core/src/domain/exportPages.ts';

const choiceVersion = (number) => `a1000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const reviewId = choiceVersion(80);
const expectedEmail = 'first@example.test';
const emailOffer = { review_id: reviewId, legal_name: 'Fictional Sender', reply_to: 'help@example.test', postal_address: '1 Fixture Lane, Testville' };
const fixtures = [
  { user_id: 'first', notification_kind: 'connection-health', email_enabled: true, in_app_enabled: true,
    timezone: 'UTC', email_choice_version: choiceVersion(1) },
  { user_id: 'first', notification_kind: 'weekly-review', email_enabled: true, in_app_enabled: false,
    timezone: 'America/Chicago', email_choice_version: choiceVersion(2) },
  { user_id: 'first', notification_kind: 'budget', email_enabled: false, in_app_enabled: true,
    timezone: 'UTC', email_choice_version: null },
  { user_id: 'second', notification_kind: 'family-membership', email_enabled: true, in_app_enabled: true,
    timezone: 'UTC', email_choice_version: choiceVersion(3) },
];

function compile(path) {
  const file = new URL(`../${path}`, import.meta.url);
  return ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
}

function load(code, dependencies) {
  const exports = {};
  new Function('require', 'exports', code)((name) => dependencies[name] ?? {}, exports);
  return exports;
}

function fixtureClient(error = null) {
  const calls = [];
  const query = {
    upsert(values, options) { calls.push(['upsert', values, options]); return this; },
    update(values) { calls.push(['update', values]); return this; },
    eq(...condition) { calls.push(['eq', ...condition]); return this; },
    abortSignal(signal) { calls.push(['signal', signal]); return this; },
    then(resolve) {
      calls.push(['send']);
      return Promise.resolve({ error }).then(resolve);
    },
  };
  return { calls, client: {
    from(table) { calls.push(['from', table]); return query; },
    rpc(name, args) { calls.push([name, args]); return query; },
  } };
}

const notificationsCode = compile('packages/core/src/db/notifications.ts');
const clientModule = load(compile('packages/core/src/db/client.ts'), {});
const {
  fetchAlertDeliverySettings, fetchOptionalEmailConsentOffer, fetchAlertPreferences, setAlertEmailPreference, setAlertQuietHours, setInAppAlertPreference,
  turnOffAllAlertEmails, turnOffLegacyAlertEmails,
} = load(notificationsCode, { '@tanstack/react-query': { timeoutManager }, './client': clientModule, '../domain/notifications': alerts });

test('an unavailable sender disclosure cannot strand opt-out or late-enable a topic', async t => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const reply = Promise.withResolvers();
  const offer = { ...emailOffer, disclosure: 'optional-alerts-v1' };
  const reads = [];
  const client = { rpc(name) {
    assert.equal(name, 'read_optional_email_consent_offer');
    return { abortSignal(signal) { reads.push(signal); return reply.promise; } };
  } };
  const waiting = fetchOptionalEmailConsentOffer(client);
  t.mock.timers.tick(3_999);
  assert.equal(reads[0].aborted, false);
  t.mock.timers.tick(1);
  assert.equal(reads[0].aborted, true);
  assert.equal(await waiting, null);
  const controller = new AbortController();
  const switched = fetchOptionalEmailConsentOffer(client, controller.signal);
  controller.abort();
  assert.equal(await switched, null);
  assert.equal(reads[1].aborted, true);
  reply.resolve({ data: offer, error: null });
  assert.equal(await waiting, null);
  assert.deepEqual(await fetchOptionalEmailConsentOffer(client), offer);
});

test('only a successful empty sender review confirms a pause', async () => {
  const offerFor = reply => fetchOptionalEmailConsentOffer({ rpc: () => ({ abortSignal: async () => reply }) });
  assert.equal(await offerFor({ status: 200, error: null, data: null }), 'paused');
  for (const reply of [
    { status: 503, error: null, data: null }, { status: 200, error: { code: 'unavailable' }, data: null },
    { status: 200, error: null, data: [] }, { status: 200, error: null, data: 'paused' },
    { status: 200, error: null, data: {} }, { status: 200, error: null },
  ]) assert.equal(await offerFor(reply), null);
});

test('optional email saves use only the scoped RPC and expose a generic failure', async () => {
  const signal = new AbortController().signal;
  const { calls, client } = fixtureClient();
  const weekly = { userId: 'first', householdId: 'home', kind: 'weekly-review', enabled: true, expected: choiceVersion(2), reviewId, expectedEmail };
  await setAlertEmailPreference(client, weekly, signal);
  await setAlertEmailPreference(client, { ...weekly, kind: 'budget', expected: null });
  await setAlertEmailPreference(client, { ...weekly, enabled: false }, signal);
  await turnOffAllAlertEmails(client, 'first', 'home', signal);
  assert.deepEqual(calls, [
    ['consent_optional_notification_email', { p_user_id: 'first', p_household_id: 'home', p_kind: 'weekly-review',
      p_expected: choiceVersion(2), p_disclosure: 'optional-alerts-v1', p_review_id: reviewId, p_expected_email: expectedEmail }], ['signal', signal], ['send'],
    ['consent_optional_notification_email', { p_user_id: 'first', p_household_id: 'home', p_kind: 'budget',
      p_expected: null, p_disclosure: 'optional-alerts-v1', p_review_id: reviewId, p_expected_email: expectedEmail }], ['send'],
    ['set_alert_email_preference', { p_user_id: 'first', p_household_id: 'home', p_kind: 'weekly-review', p_enabled: false,
      p_expected: choiceVersion(2) }], ['signal', signal], ['send'],
    ['set_alert_email_preference', { p_user_id: 'first', p_household_id: 'home', p_kind: null, p_enabled: false,
      p_expected: null }], ['signal', signal], ['send'],
  ]);
  const invalid = fixtureClient();
  for (const kind of ['budget-funding-due', 'budget-expense-due', 'bill-due', 'family-access', 'family-sharing']) {
    await assert.rejects(setAlertEmailPreference(invalid.client, { ...weekly, kind }), /does not have an optional email setting/);
  }
  await assert.rejects(setAlertEmailPreference(invalid.client, { ...weekly, expectedEmail: undefined }), /temporarily unavailable/);
  assert.deepEqual(invalid.calls, []);

  const failed = fixtureClient({ code: '40001', message: 'private state' });
  await assert.rejects(setAlertEmailPreference(failed.client, weekly), /^Error: Could not save the alert email preference\.$/);
  await assert.rejects(turnOffAllAlertEmails(failed.client, 'first', 'home'), /^Error: Could not turn off alert emails\.$/);
  assert.deepEqual(failed.calls.map(([method]) => method), ['consent_optional_notification_email', 'send', 'set_alert_email_preference', 'send']);
});

test('legacy email opt-outs only update enabled topics for the current reader', async () => {
  const signal = new AbortController().signal;
  const { client, calls } = fixtureClient();
  await turnOffLegacyAlertEmails(client, 'first', 'weekly-review', signal);
  await turnOffLegacyAlertEmails(client, 'first', null);
  assert.deepEqual(calls, [
    ['from', 'notification_preferences'], ['update', { email_enabled: false }], ['eq', 'user_id', 'first'],
    ['eq', 'email_enabled', true], ['eq', 'notification_kind', 'weekly-review'], ['signal', signal], ['send'],
    ['from', 'notification_preferences'], ['update', { email_enabled: false }], ['eq', 'user_id', 'first'],
    ['eq', 'email_enabled', true], ['send'],
  ]);
});

test('in-app choices omit any email opt-in, including weekly and Budget reminders', async () => {
  const { calls, client } = fixtureClient();
  await setInAppAlertPreference(client, 'first', 'weekly-review', true);
  await setInAppAlertPreference(client, 'first', 'budget-funding-due', true);
  assert.deepEqual(calls, [
    ['set_weekly_review_preference', { p_in_app_enabled: true, p_email_enabled: null }], ['send'],
    ['from', 'notification_preferences'], ['upsert', { user_id: 'first', notification_kind: 'budget-funding-due',
      in_app_enabled: true }, { onConflict: 'user_id,notification_kind' }], ['send'],
  ]);
});

test('the preferences read includes scheduler fields and quiet hours sends an abortable compare-and-save RPC', async () => {
  const signal = new AbortController().signal;
  const calls = [];
  const saved = fixtures.filter(({ user_id }) => user_id === 'first');
  const query = {
    select(columns) { calls.push(['select', columns]); return this; },
    eq(...condition) { calls.push(['eq', ...condition]); return this; },
    abortSignal(current) { calls.push(['signal', current]); return this; },
    then(resolve) { return Promise.resolve({ data: saved, error: null }).then(resolve); },
  };
  const client = {
    from(table) { calls.push(['from', table]); return query; },
    rpc(name, args) { calls.push([name, args]); return query; },
  };
  assert.deepEqual(await fetchAlertPreferences(client, 'first', signal), saved);
  const scope = { userId: 'reader', householdId: 'family', timeZone: 'America/New_York' };
  const expected = { budget: [null, '07:00:00', 'America/Los_Angeles'] };
  await setAlertQuietHours(client, { ...scope, start: '22:00', end: '07:00', expected }, signal);
  await setAlertQuietHours(client, { ...scope, start: null, end: null, expected }, signal);
  assert.deepEqual(calls, [
    ['from', 'notification_preferences'],
    ['select', 'notification_kind,in_app_enabled,email_enabled,quiet_hours_start,quiet_hours_end,timezone,email_choice_version'],
    ['eq', 'user_id', 'first'], ['signal', signal],
    ['set_alert_quiet_hours', { p_user_id: 'reader', p_household_id: 'family', p_timezone: 'America/New_York',
      p_start: '22:00', p_end: '07:00', p_expected: expected }], ['signal', signal],
    ['set_alert_quiet_hours', { p_user_id: 'reader', p_household_id: 'family', p_timezone: 'America/New_York',
      p_start: null, p_end: null, p_expected: expected }], ['signal', signal],
  ]);
});

test('only a missing choice-version column falls back to reader-scoped delivery settings', async () => {
  const signal = new AbortController().signal;
  const saved = fixtures.filter(({ user_id }) => user_id === 'first');
  const baseRows = saved.map(({ email_choice_version: _version, ...row }) => row);
  function reader(versionError = null) {
    const calls = [];
    return { calls, client: { from(table) {
      assert.equal(table, 'notification_preferences');
      return {
        select(columns) { this.versioned = columns.includes('email_choice_version'); calls.push(columns); return this; },
        eq(key, value) { assert.deepEqual([key, value], ['user_id', 'first']); return this; },
        abortSignal(given) { assert.equal(given, signal); return this; },
        then(resolve) {
          return Promise.resolve({ data: this.versioned ? saved : baseRows, error: this.versioned ? versionError : null }).then(resolve);
        },
      };
    } } };
  }
  const current = reader();
  assert.deepEqual(await fetchAlertDeliverySettings(current.client, 'first', signal), { rows: saved, versionedEmailChoices: true });
  assert.equal(current.calls.length, 1);
  for (const error of [
    { code: '42703', message: 'column notification_preferences.email_choice_version does not exist' },
    { code: 'PGRST204', message: "Could not find the 'email_choice_version' column of 'notification_preferences' in the schema cache" },
  ]) {
    const legacy = reader(error);
    assert.deepEqual(await fetchAlertDeliverySettings(legacy.client, 'first', signal), {
      rows: baseRows.map((row) => ({ ...row, email_choice_version: null })), versionedEmailChoices: false,
    });
    assert.equal(legacy.calls.length, 2);
    assert.doesNotMatch(legacy.calls[1], /email_choice_version/);
  }
  for (const error of [
    { code: '42501', message: 'permission denied for email_choice_version' },
    { code: '42703', message: 'column notification_preferences.timezone does not exist' },
    { code: 'PGRST204', message: "Could not find the 'email_choice_version' column of 'other_table' in the schema cache" },
  ]) {
    const failed = reader(error);
    await assert.rejects(fetchAlertDeliverySettings(failed.client, 'first', signal), { code: error.code });
    assert.equal(failed.calls.length, 1);
  }
});

test('the inbox keeps both in-app preference reads compatible with the old schema', async () => {
  const profile = { id: 'first', household_id: 'home', timezone: 'UTC' };
  const { fetchInAppNotifications } = load(notificationsCode, {
    '@tanstack/react-query': { timeoutManager },
    '../domain/exportPages': { ensurePageReadActive },
    './client': clientModule, './session': { fetchProfile: async () => profile }, '../domain/notifications': alerts,
  });
  const preferenceReads = [];
  const data = {
    notification_preferences: [
      { notification_kind: 'connection-health', in_app_enabled: false },
      { notification_kind: 'duplicate-accounts', in_app_enabled: false },
    ],
    notification_states: [],
    notifications: [{ id: 'notice', notification_key: 'family-update', notification_kind: 'family-membership',
      title: 'Family changes', message: 'Review your Family access.', occurred_at: '2026-12-28T12:00:00Z', resolved_at: null }],
  };
  const client = {
    from(table) {
      return {
        select(columns) { if (table === 'notification_preferences') preferenceReads.push(columns); return this; },
        eq() { return this; },
        is() { return this; },
        order() { return this; },
        then(resolve) { return Promise.resolve({ data: data[table], error: null }).then(resolve); },
      };
    },
    rpc: () => ({ abortSignal: async () => ({ data: [], error: null }) }),
  };
  assert.deepEqual((await fetchInAppNotifications(client, new Date('2026-12-28T13:00:00Z'))).map(({ title }) => title), ['Family changes']);
  assert.deepEqual(preferenceReads, ['notification_kind,in_app_enabled', 'notification_kind,in_app_enabled']);
});

test('quiet hours snapshot keeps raw active fields for the optional topics and detects inconsistent or invalid windows', () => {
  const rows = [
    { notification_kind: 'budget', quiet_hours_start: '22:00:00', quiet_hours_end: '07:00:00', timezone: 'America/New_York' },
    { notification_kind: 'family-membership', quiet_hours_start: null, quiet_hours_end: '08:00:00', timezone: 'America/Chicago' },
    { notification_kind: 'weekly-review', quiet_hours_start: null, quiet_hours_end: null, timezone: 'UTC' },
    { notification_kind: 'family-access', quiet_hours_start: '22:00:00', quiet_hours_end: '07:00:00', timezone: 'UTC' },
  ];
  const snapshot = alerts.alertQuietHoursSnapshot(rows);
  assert.deepEqual(snapshot, { budget: ['22:00:00', '07:00:00', 'America/New_York'], 'family-membership': [null, '08:00:00', 'America/Chicago'] });
  assert.deepEqual(alerts.savedAlertQuietHours(snapshot), { kind: 'invalid' });
  assert.deepEqual(alerts.savedAlertQuietHours({ budget: snapshot.budget }), { kind: 'mixed' });
  assert.deepEqual(alerts.savedAlertQuietHours({}), { kind: 'off' });
  const all = Object.fromEntries(alerts.OPTIONAL_ALERT_EMAIL_KINDS.map((kind) => [kind, snapshot.budget]));
  assert.deepEqual(alerts.savedAlertQuietHours(all), { kind: 'scheduled', start: '22:00', end: '07:00', timeZone: 'America/New_York' });
  for (const entry of [['22:00:01', '07:00:00', 'UTC'], ['07:00:00', '07:00:00', 'UTC'],
    ['22:00:00', '07:00:00', 'Unknown/Zone'], ['22:00:00', '07:00:00', '+01:00']]) {
    assert.deepEqual(alerts.savedAlertQuietHours({ ...all, budget: entry }), { kind: 'invalid' });
  }
  for (const [input, expected] of [['10:00 pm', '22:00'], ['12 AM', '00:00'], ['12:06 PM', '12:06'], ['07:00', '07:00'],
    ['7:00', null], ['24:00', null], ['7:85 PM', null], ['07', null]]) {
    assert.equal(alerts.parseAlertQuietTime(input), expected);
  }
  assert.equal(alerts.formatAlertQuietTime('00:00'), '12:00 AM');
  assert.equal(alerts.formatAlertQuietTime('22:15'), '10:15 PM');
});

const node = (type, props) => ({ type, props });
const runtime = { jsx: node, jsxs: node, Fragment: 'Fragment' };
const named = (...names) => Object.fromEntries(names.map((name) => [name, name]));
const nodes = (tree) => Array.isArray(tree) ? tree.flatMap(nodes) : tree?.props ? [tree, ...nodes(tree.props.children)] : [];

function hooks() {
  const slots = [];
  let cursor = 0;
  let effects = [];
  const react = {
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef: (value) => react.useState({ current: value })[0],
    useMemo(compute, dependencies) {
      const i = cursor++;
      if (!slots[i] || dependencies.some((value, index) => !Object.is(value, slots[i].dependencies[index]))) {
        slots[i] = { dependencies, value: compute() };
      }
      return slots[i].value;
    },
    useCallback(callback, dependencies) { return react.useMemo(() => callback, dependencies); },
    useLayoutEffect(effect, dependencies) {
      const i = cursor++;
      if (!slots[i] || dependencies.some((value, index) => !Object.is(value, slots[i].dependencies[index]))) {
        effects.push(() => {
          slots[i]?.cleanup?.();
          slots[i] = { dependencies, cleanup: effect() };
        });
      }
    },
  };
  return {
    react,
    disconnectEffects() {
      for (const slot of slots) {
        if (!slot?.cleanup) continue;
        slot.cleanup();
        slot.dependencies = [];
        delete slot.cleanup;
      }
    },
    render(component, props) {
      cursor = 0;
      effects = [];
      const tree = nodes(component(props));
      effects.forEach((effect) => effect());
      return tree;
    },
  };
}

const preferencesCode = compile('apps/mintea/components/AlertPreferences.tsx');
const queryKeys = { profile: ['profile'], notifications: ['notifications'] };
function deliveryScreen(platform = 'web') {
  const ui = hooks();
  let userId = 'first';
  let shownEmail = expectedEmail;
  let householdId = 'home';
  let sessionScope = {};
  let focused = true;
  let timeZone = 'America/New_York';
  let profileZone = timeZone;
  let profileRefreshing = false;
  let readStatus = 'success';
  let busy = false;
  const focusRequests = [];
  const focus = {
    cancel() {}, captureOrigin: () => 'origin', target: key => key,
    request: (key, from) => focusRequests.push([key, from]),
  };
  let rows = fixtures.filter((row) => row.user_id === userId);
  let versionedEmailChoices = true;
  let activeOffer = emailOffer;
  let delivery = { rows, versionedEmailChoices, emailOffer: activeOffer };
  function deliverySettings() {
    if (delivery.rows !== rows || delivery.versionedEmailChoices !== versionedEmailChoices || delivery.emailOffer !== activeOffer) {
      delivery = { rows, versionedEmailChoices, emailOffer: activeOffer };
    }
    return delivery;
  }
  const writes = [];
  const refreshes = [];
  const retries = [];
  const queryClient = {
    getQueryState: (key) => ({
      status: key === queryKeys.profile ? 'success' : readStatus, fetchStatus: 'idle',
      data: key === queryKeys.profile ? { id: userId, household_id: householdId, timezone: profileZone } : deliverySettings(),
    }),
    invalidateQueries: ({ queryKey, exact }) => { refreshes.push(exact ? queryKey : ['all', ...queryKey]); return Promise.resolve(); },
    setQueryData: (_key, update) => { rows = update(rows); },
  };
  function write(change, signal) {
    const result = Promise.withResolvers();
    writes.push({ change, signal, ...result });
    return result.promise;
  }
  const { AlertPreferences } = load(preferencesCode, {
    react: ui.react, 'react/jsx-runtime': runtime, 'react-native': { ...named('Pressable', 'Text', 'View'), Platform: { OS: platform } },
    '../lib/useInlineFocus': { useInlineFocus: () => focus },
    'expo-router': { useNavigation: () => ({ isFocused: () => focused }), useIsFocused: () => focused },
    '@tanstack/react-query': {
      useQueryClient: () => queryClient, useQuery: () => ({ data: deliverySettings(), isSuccess: readStatus === 'success', isFetching: busy, refetch: () => {
        const result = Promise.withResolvers();
        retries.push({ userId, ...result });
        return result.promise;
      } }),
      useMutation: ({ mutationFn }) => ({ mutateAsync: mutationFn }),
    },
    '@mintea/core': {
      queryKeys, ...alerts, isValidTimeZone,
      turnOffAllAlertEmails: (_client, userId, householdId, signal) => write({ userId, householdId, off: true }, signal),
      turnOffLegacyAlertEmails: (_client, userId, kind, signal) => write({ userId, kind, legacyOff: true }, signal),
      setAlertEmailPreference: (_client, change, signal) => write(change, signal),
      setInAppAlertPreference: (_client, userId, kind, enabled, signal) => write({ userId, kind, inAppEnabled: enabled }, signal),
      setAlertQuietHours: (_client, change, signal) => write(change, signal),
    },
    '../lib/auth': { useAuth: () => {
      const captured = sessionScope;
      return { client: {}, queryViewer: userId, sessionScope, session: { user: { id: userId, email: shownEmail } },
        isCurrentSession: () => sessionScope === captured };
    } },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './Switch': named('Switch'), './settings/SessionSettings': named('SessionSettings'),
    './ui': named('Button', 'Card', 'ErrorNotice', 'Field', 'IconBadge', 'Skeleton'),
  });
  return {
    writes, refreshes, retries, focusRequests,
    setBusy(value) { busy = value; },
    useOldSchema() { versionedEmailChoices = false; },
    setOffer(value) { activeOffer = value; },
    changeEmail(value) { shownEmail = value; },
    switchReader() {
      userId = 'second';
      shownEmail = 'second@example.test';
      householdId = 'other';
      sessionScope = {};
      rows = fixtures.filter((row) => row.user_id === userId);
    },
    moveHousehold() { householdId = 'replacement-home'; },
    replaceSession() { sessionScope = {}; },
    setFocused(value) { focused = value; },
    reportTimeZone(value) { timeZone = value; profileZone = value; },
    changeProfileZone(value) { profileZone = value; },
    refreshProfile(value) { profileRefreshing = value; },
    savedRows: () => rows,
    replaceRows(next) { rows = next; },
    confirmBulkOff() { rows = rows.map(row => ({ ...row, email_enabled: false })); },
    failReadback() { readStatus = 'error'; },
    applyQuietHours({ start, end, timeZone: savedZone }) {
      const topics = alerts.OPTIONAL_ALERT_EMAIL_KINDS;
      rows = rows.filter(({ notification_kind }) => !topics.includes(notification_kind)).concat(topics.map((kind) => {
        const row = rows.find(({ notification_kind }) => notification_kind === kind);
        return {
          user_id: userId, notification_kind: kind, email_enabled: false, in_app_enabled: kind !== 'weekly-review', ...row,
          quiet_hours_start: start ? start + ':00' : null, quiet_hours_end: end ? end + ':00' : null,
          timezone: start ? savedZone : row?.timezone ?? savedZone,
        };
      }));
    },
    remountView: ui.disconnectEffects,
    settleRetry(index, result, replacement = rows) {
      const request = retries[index];
      if (result === 'success' && request.userId === userId) rows = replacement;
      request.resolve({ isSuccess: result === 'success', fetchStatus: 'idle', data: { rows: replacement, versionedEmailChoices } });
    },
    render() {
      const root = AlertPreferences({ userId, householdId, timeZone, profileRefreshing }).props.children[0];
      return ui.render(root.type, root.props);
    },
  };
}

const find = (tree, type, label) => tree.find((item) => item.type === type &&
  (item.props.label ?? item.props.accessibilityLabel) === label)?.props;
const bulkEmailLabel = 'Turn off optional alert emails';
const copy = (tree) => tree.filter(({ type }) => type === 'Text').map(({ props }) => [props.children].flat().join('')).join(' ');

test('alert email settings show four opt-ins, their shared cadence and independent in-app controls', async () => {
  const screen = deliveryScreen();
  const initial = screen.render();
  const switches = initial.filter(({ type }) => type === 'Switch').map(({ props }) => props.accessibilityLabel);
  assert.equal(initial.find(({ type }) => type === 'SessionSettings').props.alertPreferencesSwitch, true);
  assert.deepEqual(switches.filter((label) => label.endsWith('by email')), [
    'Connection health by email', 'Budget updates by email', 'Family membership by email', 'Weekly review reminder by email',
  ]);
  assert.equal(switches.filter((label) => label.endsWith('in app')).length, 9);
  assert.equal(switches.some((label) => label.startsWith('Family access')), false);
  assert.equal(find(initial, 'Switch', 'Shared account updates in app').value, true);
  const copy = initial.filter(({ type }) => type === 'Text').map(({ props }) => [props.children].flat().join('')).join(' ');
  assert.match(copy, /Signed in as first@example\.test/);
  assert.match(copy, /Mintea starts sending at most 1 new optional email in any 24 hours and 3 in any 7 days across all four topics\. Emails can reach your inbox later/);
  assert.match(copy, /Connection, budget and Family emails can go out at the next delivery check after an event/);
  assert.match(copy, /Quiet hours pause new optional emails, including urgent bank alerts, and new phone notifications\. Messages already on their way can still arrive\. Afterward, Mintea checks which alerts are still eligible/);
  assert.match(copy, /Security emails and messages you request are separate/);
  assert.match(copy, /Family access notices.*In-app notices are always on.*your Family role/);
  assert.match(copy, /When Family access email is available.*email your verified address even when optional alert emails are off/);
  assert.match(copy, /Family access notices are outside the optional email limits/);
  const all = find(initial, 'Button', bulkEmailLabel);
  all.onPress();
  all.onPress();
  assert.deepEqual(screen.writes.map(({ change }) => change), [{ userId: 'first', householdId: 'home', off: true }]);
  screen.confirmBulkOff();
  screen.writes[0].resolve();
  await settle();
  const saved = screen.render();
  assert.equal(saved.filter(({ type, props }) => type === 'Switch' && props.accessibilityLabel.endsWith('by email') && props.value).length, 0);
  assert.equal(find(saved, 'Switch', 'Connection health in app').value, true);
  assert.equal(find(saved, 'Switch', 'Weekly review reminder in app').value, false);
  assert.equal(find(saved, 'Switch', 'Shared account updates in app').value, true);
  assert.equal(find(saved, 'Button', bulkEmailLabel).disabled, true);
  assert.deepEqual(screen.focusRequests, [['email-result', 'origin']]);
  assert.deepEqual(screen.refreshes, [['notifications', 'preferences', 'first']]);
  find(saved, 'Switch', 'Shared account updates in app').onValueChange(false);
  assert.deepEqual(screen.writes[1].change, { userId: 'first', kind: 'family-sharing', inAppEnabled: false });
  screen.writes[1].resolve();
  await settle();
  assert.deepEqual(screen.refreshes.slice(1), [['notifications', 'preferences', 'first'], queryKeys.notifications]);
});

test('saved topics stay withdrawable during a verified pause or unavailable disclosure on every platform', async () => {
  for (const platform of ['web', 'ios', 'android']) {
    for (const state of ['paused', null]) {
      const screen = deliveryScreen(platform);
      screen.setOffer(state);
      const initial = screen.render();
      assert.match(copy(initial), /2 of 4 saved/);
      assert.match(copy(initial), /When Family access email is available.*Check Alerts for every change/);
      assert.doesNotMatch(copy(initial), /2 of 4 on|next delivery check/);
      assert.match(copy(initial), /Phone notifications use these choices when available/);
      if (state === 'paused') assert.match(copy(initial), /Optional email delivery is paused.*turn off saved topics/);
      else {
        assert.doesNotMatch(copy(initial), /delivery is paused/);
        assert.match(copy(initial), /Saved choices don’t confirm delivery/);
      }
      const unset = find(initial, 'Switch', 'Budget updates by email');
      assert.equal(unset.disabled, true);
      unset.onValueChange(true);
      assert.equal(screen.writes.length, 0);
      assert.equal(find(initial, 'Switch', 'Connection health by email').disabled, false);
      screen.setBusy(true);
      assert.doesNotMatch(copy(screen.render()), /2 of 4 saved|delivery is paused/);
      screen.setBusy(false);
      find(screen.render(), 'Button', bulkEmailLabel).onPress();
      assert.deepEqual(screen.writes[0].change, { userId: 'first', householdId: 'home', off: true });
      screen.confirmBulkOff();
      screen.writes[0].resolve();
      await settle();
      assert.match(copy(screen.render()), /Optional alert emails are off/);
    }
  }
});

test('an older schema keeps quiet hours, in-app settings and explicit opt-outs available', async () => {
  const screen = deliveryScreen();
  screen.useOldSchema();
  const initial = screen.render();
  assert.match(copy(initial), /Turning them on is temporarily unavailable/);
  for (const label of ['Budget updates by email', 'Family membership by email']) {
    const toggle = find(initial, 'Switch', label);
    assert.equal(toggle.disabled, true);
    toggle.onValueChange(true);
  }
  const weekly = find(initial, 'Switch', 'Weekly review reminder by email');
  assert.equal(weekly.disabled, false);
  weekly.onValueChange(true);
  assert.equal(screen.writes.length, 0);
  weekly.onValueChange(false);
  assert.deepEqual(screen.writes[0].change, { userId: 'first', kind: 'weekly-review', legacyOff: true });
  screen.replaceRows(screen.savedRows().map((row) => row.notification_kind === 'weekly-review' ? { ...row, email_enabled: false } : row));
  screen.writes[0].resolve();
  await settle();
  assert.equal(find(screen.render(), 'Switch', 'Weekly review reminder by email').disabled, true);

  find(screen.render(), 'Button', bulkEmailLabel).onPress();
  assert.deepEqual(screen.writes[1].change, { userId: 'first', kind: null, legacyOff: true });
  screen.confirmBulkOff();
  screen.writes[1].resolve();
  await settle();
  assert.match(copy(screen.render()), /Optional alert emails are off/);

  find(screen.render(), 'Switch', 'Connection health in app').onValueChange(false);
  assert.deepEqual(screen.writes[2].change, { userId: 'first', kind: 'connection-health', inAppEnabled: false });
  screen.writes[2].resolve();
  await settle();
  find(screen.render(), 'Button', 'Set quiet hours').onPress();
  find(screen.render(), 'Button', 'Save quiet hours').onPress();
  assert.equal(screen.writes[3].change.timeZone, 'America/New_York');
  screen.applyQuietHours(screen.writes[3].change);
  screen.writes[3].resolve();
  await settle();
  assert.match(copy(screen.render()), /Quiet hours saved/);
});

test('email and quiet hours saves read only the signed-in reader’s delivery preferences', async () => {
  const screen = deliveryScreen();
  const key = [...queryKeys.notifications, 'preferences', 'first'];
  find(screen.render(), 'Switch', 'Weekly review reminder by email').onValueChange(false);
  screen.replaceRows(screen.savedRows().map((row) => row.notification_kind === 'weekly-review' ? { ...row, email_enabled: false } : row));
  screen.writes[0].resolve();
  await settle();
  assert.deepEqual(screen.refreshes, [key]);
  find(screen.render(), 'Button', 'Set quiet hours').onPress();
  find(screen.render(), 'Button', 'Save quiet hours').onPress();
  screen.applyQuietHours(screen.writes[1].change);
  screen.writes[1].reject(new Error('Lost reply'));
  await settle();
  assert.deepEqual(screen.refreshes, [key, key]);
  assert.match(copy(screen.render()), /Quiet hours saved/);
  assert.deepEqual(screen.focusRequests, [['quiet-result', 'origin']]);
});

test('the summary reflects only verified optional choices and timing stays beside the relevant switches', () => {
  const screen = deliveryScreen();
  const initial = screen.render();
  assert.match(copy(initial), /2 of 4 on/);
  for (const [label, hint] of [
    ['Connection health by email', /bank needs attention/],
    ['Budget updates by email', /Overspending/],
    ['Family membership by email', /joins or leaves.*grants access to accounts you share.*covered by a Family access notice/],
    ['Weekly review reminder by email', /Up to one email per household week, eligible from Monday at 9 AM in your household’s time zone/],
    ['Upcoming bills in app', /three days/], ['Savings deadlines in app', /seven days/],
    ['Upcoming irregular expenses in app', /three days/],
  ]) assert.match(find(initial, 'Switch', label).accessibilityHint, hint);
  screen.replaceRows(screen.savedRows().filter(row => row.notification_kind === 'weekly-review'));
  assert.match(copy(screen.render()), /Weekly only/);
  screen.confirmBulkOff();
  assert.match(copy(screen.render()), /All topics off/);
  screen.setBusy(true);
  assert.doesNotMatch(copy(screen.render()), /All topics off/);
  screen.setBusy(false);
  screen.failReadback();
  assert.doesNotMatch(copy(screen.render()), /All topics off/);
});

test('a web switch keeps keyboard focus during readback and blocks writes until it is ready', async () => {
  const { Switch } = load(compile('apps/mintea/components/Switch.web.tsx'), { 'react/jsx-runtime': runtime });
  const label = 'Weekly review reminder by email';
  const screen = deliveryScreen();
  const input = () => Switch(find(screen.render(), 'Switch', label)).props.children[0].props;
  screen.setBusy(true);
  assert.equal(input().disabled, false);
  assert.equal(input()['aria-disabled'], true);
  assert.equal(input()['aria-busy'], true);
  assert.match(input()['aria-description'], /eligible from Monday at 9 AM/);
  input().onChange({ currentTarget: { checked: false } });
  assert.equal(screen.writes.length, 0);
  screen.setBusy(false);
  assert.equal(input()['aria-disabled'], undefined);
  input().onChange({ currentTarget: { checked: false } });
  assert.equal(screen.writes.length, 1);
  screen.confirmBulkOff();
  screen.writes[0].reject(new Error('Response lost'));
  await settle();
  assert.equal(input().checked, false);
  assert.equal(screen.render().some(({ type }) => type === 'ErrorNotice'), false);
  for (const platform of ['ios', 'android']) {
    const native = deliveryScreen(platform);
    native.setBusy(true);
    assert.equal(find(native.render(), 'Switch', label).disabled, true);
  }
});

test('a background read preserves the opt-out focus target and a newer choice replaces the confirmation', async () => {
  const screen = deliveryScreen();
  const result = () => screen.render().find(({ props }) => props.role === 'status' && props.ref === 'email-result');
  find(screen.render(), 'Button', bulkEmailLabel).onPress();
  screen.confirmBulkOff();
  screen.writes[0].resolve();
  await settle();
  assert.equal(result().props.children, 'Optional alert emails are off.');
  screen.setBusy(true);
  assert.equal(result().props['aria-busy'], true);
  assert.doesNotMatch(result().props.children, /emails are off/);
  screen.setBusy(false);
  assert.equal(result().props.children, 'Optional alert emails are off.');
  screen.replaceRows(screen.savedRows().map(row => ({ ...row, email_enabled: row.notification_kind === 'budget' })));
  assert.match(result().props.children, /choices changed/);
  assert.doesNotMatch(copy(screen.render()), /Optional alert emails are off/);
  assert.deepEqual(screen.focusRequests, [['email-result', 'origin']]);
  screen.switchReader();
  assert.equal(result(), undefined);
  assert.equal(screen.writes.length, 1);
});

test('a later choice on another device supersedes a successful individual write', async () => {
  const screen = deliveryScreen();
  const label = 'Weekly review reminder by email';
  find(screen.render(), 'Switch', label).onValueChange(false);
  screen.writes[0].resolve();
  await settle();
  const current = screen.render();
  assert.ok(find(current, 'Switch', label).value);
  assert.match(current.find(({ type }) => type === 'ErrorNotice').props.message, /Could not confirm/);
  assert.deepEqual(screen.focusRequests, [['email-retry', 'origin']]);
});

test('a delayed opt-in pins the displayed choice and a check never replays it after all-off', async () => {
  const screen = deliveryScreen();
  const label = 'Weekly review reminder by email';
  const weeklySwitch = () => find(screen.render(), 'Switch', label);
  const warning = () => screen.render().find(({ type }) => type === 'ErrorNotice');
  screen.replaceRows(screen.savedRows().map((row) => row.notification_kind === 'weekly-review' ? { ...row, email_enabled: false } : row));
  assert.equal(weeklySwitch().value, false);
  weeklySwitch().onValueChange(true);
  const choice = { userId: 'first', householdId: 'home', kind: 'weekly-review', enabled: true, expected: choiceVersion(2), reviewId, expectedEmail };
  assert.deepEqual(screen.writes[0].change, choice);

  screen.replaceRows(screen.savedRows().map((row, index) => ({
    ...row, email_enabled: false, email_choice_version: choiceVersion(index + 4),
  })));
  screen.writes[0].reject(new Error('Stale consent choice'));
  await settle();
  assert.deepEqual(screen.refreshes, [['notifications', 'preferences', 'first']]);
  assert.equal(weeklySwitch().value, false);
  warning().props.onRetry();
  screen.settleRetry(0, 'success');
  await settle();
  assert.equal(screen.writes.length, 1);
  assert.equal(warning(), undefined);
  assert.equal(weeklySwitch().value, false);

  weeklySwitch().onValueChange(true);
  assert.deepEqual(screen.writes[1].change, { ...choice, expected: choiceVersion(5) });
  screen.replaceRows(screen.savedRows().map((row) => row.notification_kind === 'weekly-review'
    ? { ...row, email_enabled: true, email_choice_version: choiceVersion(7) } : row));
  screen.writes[1].resolve();
  await settle();
  assert.equal(weeklySwitch().value, true);
  assert.deepEqual(screen.refreshes, [['notifications', 'preferences', 'first'], ['notifications', 'preferences', 'first']]);
});

test('a changed sign-in address retires open opt-in switches and missing addresses never block withdrawal', async () => {
  const screen = deliveryScreen();
  const family = () => find(screen.render(), 'Switch', 'Family membership by email');
  const old = family();
  screen.changeEmail('changed@example.test');
  assert.match(copy(screen.render()), /Changing your account email turns these topics off/);
  old.onValueChange(true);
  assert.equal(screen.writes.length, 0);
  screen.changeEmail(undefined);
  assert.equal(family().disabled, true);
  family().onValueChange(true);
  assert.equal(screen.writes.length, 0);
  find(screen.render(), 'Switch', 'Weekly review reminder by email').onValueChange(false);
  assert.equal(screen.writes[0].change.enabled, false);
  assert.equal('expectedEmail' in screen.writes[0].change, false);
  screen.writes[0].resolve();
  await settle();
});

test('an absent email topic submits a null version from the current household', async () => {
  const screen = deliveryScreen();
  const family = find(screen.render(), 'Switch', 'Family membership by email');
  assert.equal(family.value, false);
  family.onValueChange(true);
  assert.deepEqual(screen.writes[0].change, { userId: 'first', householdId: 'home', kind: 'family-membership',
    enabled: true, expected: null, reviewId, expectedEmail });
  screen.writes[0].reject(new Error('Write lost'));
  await settle();
  assert.equal(find(screen.render(), 'Switch', 'Family membership by email').value, false);
});

test('a late opt-out response cannot overwrite a newer choice or claim success after failed readback', async () => {
  for (const failed of [true, false]) {
    const screen = deliveryScreen();
    find(screen.render(), 'Button', bulkEmailLabel).onPress();
    screen.confirmBulkOff();
    const newer = screen.savedRows().map(row => ({ ...row, email_enabled: row.notification_kind === 'budget' }));
    screen.replaceRows(newer);
    if (failed) screen.failReadback();
    screen.writes[0].resolve();
    await settle();
    assert.deepEqual(screen.savedRows(), newer);
    const view = screen.render();
    assert.doesNotMatch(copy(view), /Optional alert emails are off/);
    assert.equal(find(view, 'Switch', 'Budget updates by email').value, true);
    assert.match(view.find(({ type }) => type === 'ErrorNotice').props.message, /Could not confirm/);
  }
  const screen = deliveryScreen();
  find(screen.render(), 'Button', bulkEmailLabel).onPress();
  screen.confirmBulkOff();
  screen.failReadback();
  screen.writes[0].resolve();
  await settle();
  assert.doesNotMatch(copy(screen.render()), /Optional alert emails are off/);
});

test('a successful retry clears the warning and confirms a lost bulk opt-out response from saved settings', async () => {
  const screen = deliveryScreen();
  find(screen.render(), 'Button', bulkEmailLabel).onPress();
  screen.writes[0].reject(new Error('Lost confirmation'));
  await settle();
  const warning = () => screen.render().find(({ type }) => type === 'ErrorNotice');
  warning().props.onRetry();
  warning().props.onRetry();
  assert.equal(screen.retries.length, 1);
  screen.settleRetry(0, 'error');
  await settle();
  assert.match(warning().props.message, /Could not confirm the change/);
  warning().props.onRetry();
  screen.settleRetry(1, 'success', [
    ...fixtures.filter(({ user_id }) => user_id === 'first').map((row) => ({ ...row, email_enabled: false })),
    { user_id: 'first', notification_kind: 'family-sharing', in_app_enabled: false, email_enabled: true },
  ]);
  await settle();
  const saved = screen.render();
  assert.equal(warning(), undefined);
  assert.equal(find(saved, 'Button', bulkEmailLabel).disabled, true);
  assert.equal(find(saved, 'Switch', 'Shared account updates in app').value, false);
  assert.ok(saved.some(({ props }) => props.role === 'status' && props.children === 'Optional alert emails are off.'));
  assert.deepEqual(screen.focusRequests.map(([key]) => key), ['email-retry', 'email-result']);
  assert.equal(screen.writes.length, 1);
});

test('a changed reader retires old preference actions and an unconfirmed write asks for a fresh read', async () => {
  const screen = deliveryScreen();
  const initial = screen.render();
  const old = find(initial, 'Button', bulkEmailLabel);
  old.onPress();
  screen.switchReader();
  const second = screen.render();
  assert.equal(screen.writes[0].signal.aborted, true);
  old.onPress();
  screen.writes[0].resolve();
  await settle();
  assert.equal(screen.writes.length, 1);
  assert.deepEqual(screen.refreshes, []);
  assert.equal(find(second, 'Switch', 'Family membership by email').value, true);

  find(second, 'Switch', 'Family membership by email').onValueChange(false);
  assert.deepEqual(screen.writes[1].change, { userId: 'second', householdId: 'other', kind: 'family-membership',
    enabled: false, expected: choiceVersion(3) });
  screen.writes[1].reject(new Error('private service detail'));
  await settle();
  const failed = screen.render();
  assert.equal(find(failed, 'Switch', 'Family membership by email').value, true);
  assert.match(failed.find(({ type }) => type === 'ErrorNotice').props.message, /Could not confirm the change/);
  assert.deepEqual(screen.refreshes, [['notifications', 'preferences', 'second']]);
});

test('a stale retry cannot clear a warning in another reader, household, session or mounted view', async () => {
  for (const replaceScope of ['switchReader', 'moveHousehold', 'replaceSession', 'remountView']) {
    const screen = deliveryScreen();
    const warning = () => screen.render().find(({ type }) => type === 'ErrorNotice');
    find(screen.render(), 'Button', bulkEmailLabel).onPress();
    screen.writes[0].reject(new Error('Old write lost'));
    await settle();
    const staleRetry = warning().props.onRetry;
    staleRetry();
    screen[replaceScope]();
    const switched = screen.render();
    assert.equal(warning(), undefined);
    staleRetry();
    assert.equal(screen.retries.length, 1);
    find(switched, 'Button', bulkEmailLabel).onPress();
    screen.writes[1].reject(new Error('New write lost'));
    await settle();
    screen.settleRetry(0, 'success');
    await settle();
    assert.match(warning().props.message, /Could not confirm the change/);
  }
});

test('quiet hours start off, save an explicit overnight window, and keep its saved zone when the household zone changes', async () => {
  const screen = deliveryScreen();
  assert.match(copy(screen.render()), /Quiet hours.*You can still check Alerts, and quiet hours don’t affect requested or security emails.*Off/);
  const originalPreferences = screen.savedRows().map(({ notification_kind, in_app_enabled, email_enabled }) =>
    [notification_kind, in_app_enabled, email_enabled]);
  find(screen.render(), 'Button', 'Set quiet hours').onPress();
  const view = () => screen.render();
  assert.equal(find(view(), 'Field', 'Start time').value, '10:00 PM');
  find(view(), 'Field', 'Start time').onChangeText('29:00');
  assert.match(find(view(), 'Field', 'Start time').error, /22:00/);
  assert.equal(find(view(), 'Button', 'Save quiet hours').disabled, true);
  find(view(), 'Field', 'Start time').onChangeText('07:00');
  assert.match(find(view(), 'Field', 'End time').error, /different/);
  find(view(), 'Button', '11:00 PM to 8:00 AM').onPress();
  assert.deepEqual(screen.writes, []);

  const save = find(view(), 'Button', 'Save quiet hours');
  save.onPress();
  save.onPress();
  assert.equal(screen.writes.length, 1);
  const write = screen.writes[0];
  assert.deepEqual(write.change, {
    userId: 'first', householdId: 'home', timeZone: 'America/New_York', expected: {}, start: '23:00', end: '08:00',
  });
  screen.applyQuietHours(write.change);
  write.resolve();
  await settle();
  assert.match(copy(view()), /11:00 PM to 8:00 AM the next day.*Saved time zone is America\/New_York.*Quiet hours saved/);
  for (const [kind, inApp, email] of originalPreferences) {
    const row = screen.savedRows().find(({ notification_kind }) => notification_kind === kind);
    assert.deepEqual([row.in_app_enabled, row.email_enabled], [inApp, email]);
  }

  screen.reportTimeZone('America/Chicago');
  view();
  assert.match(copy(view()), /Saved time zone is America\/New_York/);
  find(view(), 'Button', 'Edit quiet hours').onPress();
  assert.match(copy(view()), /Saving uses your household time zone, America\/Chicago/);
  assert.equal(find(view(), 'Button', 'Save quiet hours').disabled, false);
  find(view(), 'Button', 'Cancel').onPress();
  const clear = find(view(), 'Button', 'Turn off quiet hours');
  clear.onPress();
  clear.onPress();
  assert.equal(screen.writes.length, 2);
  assert.deepEqual(screen.writes[1].change, {
    userId: 'first', householdId: 'home', timeZone: 'America/Chicago', start: null, end: null,
    expected: Object.fromEntries(alerts.OPTIONAL_ALERT_EMAIL_KINDS.map((kind) => [kind, ['23:00:00', '08:00:00', 'America/New_York']])),
  });
  screen.applyQuietHours(screen.writes[1].change);
  screen.writes[1].resolve();
  await settle();
  assert.match(copy(view()), /Quiet hours are off/);
});

test('another tab can retire a saved or cleared schedule confirmation without leaving the editor disabled', async () => {
  const screen = deliveryScreen();
  find(screen.render(), 'Button', 'Set quiet hours').onPress();
  screen.refreshProfile(true);
  assert.equal(find(screen.render(), 'Button', 'Save quiet hours').disabled, true);
  screen.refreshProfile(false);
  assert.equal(find(screen.render(), 'Button', 'Save quiet hours').disabled, false);
  find(screen.render(), 'Button', 'Save quiet hours').onPress();
  const change = screen.writes[0].change;
  screen.applyQuietHours(change);
  screen.writes[0].resolve();
  await settle();
  assert.match(copy(screen.render()), /Quiet hours saved/);
  screen.applyQuietHours({ ...change, start: null, end: null });
  assert.doesNotMatch(copy(screen.render()), /Quiet hours saved/);
  screen.applyQuietHours({ ...change, start: '23:45' });
  find(screen.render(), 'Button', 'Turn off quiet hours').onPress();
  screen.applyQuietHours(screen.writes[1].change);
  screen.writes[1].resolve();
  await settle();
  assert.match(copy(screen.render()), /Quiet hours are off/);
  screen.applyQuietHours(change);
  assert.doesNotMatch(copy(screen.render()), /Quiet hours are off/);
  assert.equal(find(screen.render(), 'Button', 'Edit quiet hours').disabled, false);
});

test('mixed and invalid quiet hours are shown honestly, and a stale draft cannot replace newer saved windows', () => {
  const screen = deliveryScreen();
  const apply = (kind, fields) => screen.replaceRows(screen.savedRows().map((row) =>
    row.notification_kind === kind ? { ...row, ...fields } : row));
  apply('budget', { quiet_hours_start: '22:00:00', quiet_hours_end: '07:00:00', timezone: 'UTC' });
  assert.match(copy(screen.render()), /different saved schedules/);
  find(screen.render(), 'Button', 'Edit quiet hours').onPress();
  const old = find(screen.render(), 'Button', 'Save quiet hours');
  apply('budget', { quiet_hours_end: null });
  old.onPress();
  assert.deepEqual(screen.writes, []);
  const changed = screen.render();
  assert.match(copy(changed), /couldn’t be displayed/);
  assert.match(changed.find(({ type }) => type === 'ErrorNotice').props.message, /saved quiet hours changed/);
  assert.equal(find(changed, 'Button', 'Save quiet hours').disabled, true);
  find(changed, 'Button', 'Cancel').onPress();
  find(screen.render(), 'Button', 'Turn off quiet hours').onPress();
  assert.deepEqual(screen.writes[0].change.expected, { budget: ['22:00:00', null, 'UTC'] });
});

test('a lost quiet hours reply reconciles from the saved schedule without repeating the write', async () => {
  const screen = deliveryScreen();
  find(screen.render(), 'Button', 'Set quiet hours').onPress();
  find(screen.render(), 'Button', 'Save quiet hours').onPress();
  const write = screen.writes[0];
  screen.applyQuietHours(write.change);
  write.reject(new Error('lost reply'));
  await settle();
  assert.equal(screen.render().some(({ type }) => type === 'ErrorNotice'), false);
  assert.match(copy(screen.render()), /Quiet hours saved/);
  assert.equal(screen.writes.length, 1);
});

test('unconfirmed quiet hours can be checked without disabling a verified bulk email opt-out', async () => {
  const screen = deliveryScreen();
  find(screen.render(), 'Button', 'Set quiet hours').onPress();
  find(screen.render(), 'Button', 'Save quiet hours').onPress();
  screen.writes[0].reject(new Error('lost reply'));
  await settle();

  const pending = screen.render();
  assert.equal(find(pending, 'Button', 'Save quiet hours').disabled, true);
  assert.equal(find(pending, 'Button', bulkEmailLabel).disabled, false);
  find(pending, 'Button', bulkEmailLabel).onPress();
  assert.deepEqual(screen.writes[1].change, { userId: 'first', householdId: 'home', off: true });
  screen.confirmBulkOff();
  screen.writes[1].resolve();
  await settle();
  assert.match(copy(screen.render()), /Optional alert emails are off/);
  const retry = screen.render().find(({ type }) => type === 'ErrorNotice').props.onRetry;
  retry();
  retry();
  assert.equal(screen.retries.length, 1);
  assert.deepEqual(screen.refreshes.at(-1), queryKeys.profile);
  screen.settleRetry(0, 'success');
  await settle();
  assert.match(copy(screen.render()), /Review your saved quiet hours/);
  assert.equal(screen.render().some(({ type }) => type === 'ErrorNotice'), false);
  assert.equal(find(screen.render(), 'Field', 'Start time').value, '10:00 PM');
  assert.equal(find(screen.render(), 'Button', 'Save quiet hours').disabled, false);
  assert.equal(screen.writes.length, 2);
});

test('quiet hours retire in-flight writes on blur and use only the verified profile zone after refocus', async () => {
  const screen = deliveryScreen();
  const edit = () => find(screen.render(), 'Button', 'Set quiet hours').onPress();
  edit();
  const stale = find(screen.render(), 'Button', 'Save quiet hours');
  stale.onPress();
  screen.setFocused(false);
  screen.render();
  assert.equal(screen.writes[0].signal.aborted, true);
  screen.setFocused(true);
  screen.render();
  stale.onPress();
  screen.writes[0].resolve();
  await settle();
  assert.equal(screen.writes.length, 1);
  assert.doesNotMatch(copy(screen.render()), /Quiet hours saved/);
  assert.deepEqual(screen.refreshes, [[...queryKeys.notifications, 'preferences', 'first']]);

  edit();
  screen.changeProfileZone('America/Chicago');
  find(screen.render(), 'Button', 'Save quiet hours').onPress();
  assert.equal(screen.writes.length, 1);
});

const routeCode = compile('apps/mintea/app/(tabs)/notifications.tsx');
test('notification links select Preferences with only the known query and preserve it through the sign-in guard', () => {
  const ui = hooks();
  const reader = { id: 'first', household_id: 'home', timezone: 'America/New_York' };
  const sessionScope = {};
  let params = { pane: 'preferences' };
  const inboxReads = [];
  let refreshing = false;
  const { default: Notifications } = load(routeCode, {
    react: ui.react, 'react/jsx-runtime': runtime, 'react-native': {
      ...named('Text', 'View'), Platform: { OS: 'android' }, useWindowDimensions: () => ({ width: 390, fontScale: 2 }),
    },
    'expo-router': {
      useRouter: () => ({ setParams(next) { params = next; }, replace(next) { params = next.params; } }), useNavigation: () => ({}),
      useFocusEffect() {}, useLocalSearchParams: () => params,
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({}), useQuery: (query) => ({ data: query.data, isSuccess: true, isFetching: refreshing }), useMutation: () => ({}),
    },
    '@mintea/core': {
      queryKeys, buildAlertInbox: () => [], countUnreadNotifications: () => 0, toIsoDateInTimeZone() {},
      notificationsQuery: (_client, enabled = true) => { inboxReads.push(enabled); return {}; }, profileQuery: () => ({ data: reader }),
    },
    '../../lib/auth': { useAuth: () => ({ session: { user: reader }, sessionScope, isCurrentSession: () => true }) },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({}) },
    '../../components/AppNavigation': named('ProfileShortcut'), '../../components/AlertPreferences': named('AlertPreferences'),
    '../../components/ui': named('EmptyState', 'ErrorNotice', 'IconButton', 'Loading', 'Screen', 'SegmentedControl', 'Title'),
  });
  const link = ui.render(Notifications);
  const pane = link.find(({ type }) => type === 'SegmentedControl').props;
  assert.equal(pane.value, 'preferences');
  assert.equal(pane.columns, 1);
  assert.equal(link.find(({ type }) => type === 'AlertPreferences').props.narrow, true);
  assert.deepEqual(inboxReads, [false]);
  assert.equal(link.find(({ type }) => type === 'AlertPreferences').props.userId, 'first');
  assert.equal(link.find(({ type }) => type === 'AlertPreferences').props.timeZone, 'America/New_York');
  pane.onChange('inbox');
  assert.equal(ui.render(Notifications).find(({ type }) => type === 'SegmentedControl').props.value, 'inbox');
  assert.deepEqual(inboxReads, [false, true]);
  params = { pane: ['preferences', 'inbox'] };
  assert.equal(ui.render(Notifications).some(({ type }) => type === 'AlertPreferences'), false);
  params = { pane: 'preferences', previous: undefined };
  for (const state of [true, false]) {
    refreshing = state;
    const preferences = ui.render(Notifications).find(({ type }) => type === 'AlertPreferences').props;
    assert.equal(preferences.profileRefreshing, state);
    assert.equal(preferences.timeZone, reader.timezone);
  }
  params = { pane: 'preferences', previous: '' };
  assert.equal(ui.render(Notifications).some(({ type }) => type === 'AlertPreferences'), false);
  params = { pane: 'preferences', accountId: 'private' };
  const fallback = ui.render(Notifications);
  assert.equal(fallback.some(({ type }) => type === 'AlertPreferences'), false);
  fallback.find(({ type }) => type === 'SegmentedControl').props.onChange('preferences');
  assert.deepEqual(params, { pane: 'preferences' });
  assert.deepEqual(webAuthTask('/notifications', '?pane=preferences'), { kind: 'alert-preferences' });
});
