import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import { webAuthTask } from '../apps/mintea/lib/authFlow.ts';
import * as alerts from '../packages/core/src/domain/notifications.ts';
import { isValidTimeZone } from '../packages/core/src/domain/dates.ts';

const fixtures = [
  { user_id: 'first', notification_kind: 'connection-health', email_enabled: true, in_app_enabled: true, timezone: 'UTC' },
  { user_id: 'first', notification_kind: 'weekly-review', email_enabled: true, in_app_enabled: false, timezone: 'America/Chicago' },
  { user_id: 'first', notification_kind: 'budget', email_enabled: false, in_app_enabled: true, timezone: 'UTC' },
  { user_id: 'second', notification_kind: 'family-membership', email_enabled: true, in_app_enabled: true, timezone: 'UTC' },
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

function fixtureClient(rows, user, failure) {
  const calls = [];
  const query = {
    update(values) { calls.push(['update', values]); return this; },
    eq(...filter) { calls.push(['eq', ...filter]); return this; },
    abortSignal(signal) { calls.push(['signal', signal]); return this; },
    then(resolve) {
      calls.push(['send']);
      const values = calls.find(([method]) => method === 'update')[1];
      const filters = calls.filter(([method]) => method === 'eq');
      if (!failure) for (const row of rows) {
        if (row.user_id === user && filters.every(([, key, value]) => row[key] === value)) Object.assign(row, values);
      }
      return Promise.resolve({ error: failure }).then(resolve);
    },
  };
  return { calls, client: { from(table) { calls.push(['from', table]); return query; } } };
}

const { fetchAlertPreferences, setAlertQuietHours, turnOffAllAlertEmails } = load(compile('packages/core/src/db/notifications.ts'), {
  './client': { unwrap: ({ data }) => data },
});

test('turning off alert emails uses one reader-scoped update and preserves the other settings', async () => {
  const rows = structuredClone(fixtures);
  const signal = new AbortController().signal;
  const { calls, client } = fixtureClient(rows, 'first');
  await turnOffAllAlertEmails(client, 'first', signal);
  assert.deepEqual(calls, [
    ['from', 'notification_preferences'], ['update', { email_enabled: false }],
    ['eq', 'user_id', 'first'], ['eq', 'email_enabled', true], ['signal', signal], ['send'],
  ]);
  assert.deepEqual(rows, fixtures.map((row) => row.user_id === 'first' ? { ...row, email_enabled: false } : row));

  const retry = fixtureClient(rows, 'first');
  await turnOffAllAlertEmails(retry.client, 'first');
  assert.equal(retry.calls.filter(([name]) => name === 'send').length, 1);
  assert.deepEqual(rows, fixtures.map((row) => row.user_id === 'first' ? { ...row, email_enabled: false } : row));

  const failedRows = structuredClone(fixtures);
  const failed = fixtureClient(failedRows, 'first', { message: 'provider detail' });
  await assert.rejects(turnOffAllAlertEmails(failed.client, 'first'), /^Error: Could not turn off alert emails\.$/);
  assert.deepEqual(failedRows, fixtures);
});

test('the preferences read includes scheduler fields and quiet hours sends an abortable compare-and-save RPC', async () => {
  const signal = new AbortController().signal;
  const calls = [];
  const query = {
    select(columns) { calls.push(['select', columns]); return this; },
    eq(...condition) { calls.push(['eq', ...condition]); return this; },
    abortSignal(current) { calls.push(['signal', current]); return this; },
    then(resolve) { return Promise.resolve({ data: [], error: null }).then(resolve); },
  };
  const client = {
    from(table) { calls.push(['from', table]); return query; },
    rpc(name, args) { calls.push([name, args]); return query; },
  };
  assert.deepEqual(await fetchAlertPreferences(client, 'reader', signal), []);
  const scope = { userId: 'reader', householdId: 'family', timeZone: 'America/New_York' };
  const expected = { budget: [null, '07:00:00', 'America/Los_Angeles'] };
  await setAlertQuietHours(client, { ...scope, start: '22:00', end: '07:00', expected }, signal);
  await setAlertQuietHours(client, { ...scope, start: null, end: null, expected }, signal);
  assert.deepEqual(calls, [
    ['from', 'notification_preferences'],
    ['select', 'notification_kind,in_app_enabled,email_enabled,quiet_hours_start,quiet_hours_end,timezone'],
    ['eq', 'user_id', 'reader'], ['signal', signal],
    ['set_alert_quiet_hours', { p_user_id: 'reader', p_household_id: 'family', p_timezone: 'America/New_York',
      p_start: '22:00', p_end: '07:00', p_expected: expected }], ['signal', signal],
    ['set_alert_quiet_hours', { p_user_id: 'reader', p_household_id: 'family', p_timezone: 'America/New_York',
      p_start: null, p_end: null, p_expected: expected }], ['signal', signal],
  ]);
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
  const writes = [];
  const refreshes = [];
  const retries = [];
  const queryClient = {
    getQueryState: (key) => ({
      status: key === queryKeys.profile ? 'success' : readStatus, fetchStatus: 'idle',
      data: key === queryKeys.profile ? { id: userId, household_id: householdId, timezone: profileZone } : rows,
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
      useQueryClient: () => queryClient, useQuery: () => ({ data: rows, isSuccess: readStatus === 'success', isFetching: busy, refetch: () => {
        const result = Promise.withResolvers();
        retries.push({ userId, ...result });
        return result.promise;
      } }),
      useMutation: ({ mutationFn }) => ({ mutateAsync: mutationFn }),
    },
    '@mintea/core': {
      queryKeys, ...alerts, isValidTimeZone,
      turnOffAllAlertEmails: (_client, reader, signal) => write({ reader, off: true }, signal),
      setAlertPreference: (_client, reader, kind, change, signal) => write({ reader, kind, change }, signal),
      setAlertQuietHours: (_client, change, signal) => write(change, signal),
    },
    '../lib/auth': { useAuth: () => {
      const captured = sessionScope;
      return { client: {}, queryViewer: userId, sessionScope, session: { user: { id: userId, email: `${userId}@example.test` } },
        isCurrentSession: () => sessionScope === captured };
    } },
    '../lib/theme': { useTheme: () => ({ colors: {} }) },
    './Switch': named('Switch'), './ui': named('Button', 'Card', 'ErrorNotice', 'Field', 'IconBadge', 'Skeleton'),
  });
  return {
    writes, refreshes, retries, focusRequests,
    setBusy(value) { busy = value; },
    switchReader() {
      userId = 'second';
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
      request.resolve({ isSuccess: result === 'success', fetchStatus: 'idle', data: replacement });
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
  assert.deepEqual(switches.filter((label) => label.endsWith('by email')), [
    'Connection health by email', 'Budget updates by email', 'Family membership by email', 'Weekly review reminder by email',
  ]);
  assert.equal(switches.filter((label) => label.endsWith('in app')).length, 9);
  assert.equal(switches.some((label) => label.startsWith('Family access')), false);
  assert.equal(find(initial, 'Switch', 'Shared account updates in app').value, true);
  const copy = initial.filter(({ type }) => type === 'Text').map(({ props }) => [props.children].flat().join('')).join(' ');
  assert.match(copy, /Signed in as first@example\.test/);
  assert.match(copy, /Up to 1 email in any 24 hours and 3 in any 7 days across all topics, including weekly reminders/);
  assert.match(copy, /Security emails and messages you request are separate/);
  assert.match(copy, /Family access notices.*In-app notices are always on.*your Family role/);
  assert.match(copy, /email your verified address even when optional alert emails are off/);
  assert.match(copy, /Family access notices are outside the optional email limits/);
  const all = find(initial, 'Button', bulkEmailLabel);
  all.onPress();
  all.onPress();
  assert.deepEqual(screen.writes.map(({ change }) => change), [{ reader: 'first', off: true }]);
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
  assert.deepEqual(screen.writes[1].change, { reader: 'first', kind: 'family-sharing', change: { in_app_enabled: false } });
  screen.writes[1].resolve();
  await settle();
  assert.deepEqual(screen.refreshes.slice(1), [['notifications', 'preferences', 'first'], queryKeys.notifications]);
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
    ['Family membership by email', /joins or leaves/],
    ['Weekly review reminder by email', /Mondays from 9 AM in your household’s time zone/],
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
  assert.match(input()['aria-description'], /Mondays from 9 AM/);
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
  assert.deepEqual(screen.writes[1].change, { reader: 'second', kind: 'family-membership', change: { email_enabled: false } });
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
  assert.match(copy(screen.render()), /Quiet hours.*In-app alerts and essential emails stay available.*Off/);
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
  assert.deepEqual(screen.writes[1].change, { reader: 'first', off: true });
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
    react: ui.react, 'react/jsx-runtime': runtime, 'react-native': named('Text', 'View'),
    'expo-router': {
      useRouter: () => ({ setParams(next) { params = next; }, replace(next) { params = next.params; } }), useNavigation: () => ({}),
      useFocusEffect() {}, useLocalSearchParams: () => params,
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({}), useQuery: () => ({ data: reader, isSuccess: true, isFetching: refreshing }), useMutation: () => ({}),
    },
    '@mintea/core': {
      queryKeys, buildAlertInbox: () => [], countUnreadNotifications: () => 0, toIsoDateInTimeZone() {},
      notificationsQuery: (_client, enabled = true) => { inboxReads.push(enabled); return {}; }, profileQuery: () => ({}),
    },
    '../../lib/auth': { useAuth: () => ({ session: { user: reader }, sessionScope }) },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({}) },
    '../../components/AppNavigation': named('ProfileShortcut'), '../../components/AlertPreferences': named('AlertPreferences'),
    '../../components/ui': named('EmptyState', 'ErrorNotice', 'IconButton', 'Loading', 'Screen', 'SegmentedControl', 'Title'),
  });
  const link = ui.render(Notifications);
  const pane = link.find(({ type }) => type === 'SegmentedControl').props;
  assert.equal(pane.value, 'preferences');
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
