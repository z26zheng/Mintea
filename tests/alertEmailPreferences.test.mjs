import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate as settle } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import { webAuthTask } from '../apps/mintea/lib/authFlow.ts';
import { isAlertEnabled } from '../packages/core/src/domain/notifications.ts';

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

const { turnOffAllAlertEmails } = load(compile('packages/core/src/db/notifications.ts'), {});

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
function deliveryScreen() {
  const ui = hooks();
  let userId = 'first';
  let householdId = 'home';
  let sessionScope = {};
  let rows = fixtures.filter((row) => row.user_id === userId);
  const writes = [];
  const refreshes = [];
  const retries = [];
  const queryClient = {
    getQueryState: (key) => ({
      status: 'success', fetchStatus: 'idle', data: key === queryKeys.profile ? { id: userId, household_id: householdId } : rows,
    }),
    invalidateQueries: ({ queryKey }) => { refreshes.push(queryKey); return Promise.resolve(); },
    setQueryData: (_key, update) => { rows = update(rows); },
  };
  function write(change, signal) {
    const result = Promise.withResolvers();
    writes.push({ change, signal, ...result });
    return result.promise;
  }
  const { AlertPreferences } = load(preferencesCode, {
    react: ui.react, 'react/jsx-runtime': runtime, 'react-native': named('Pressable', 'Text', 'View'),
    'expo-router': { useNavigation: () => ({ isFocused: () => true }) },
    '@tanstack/react-query': {
      useQueryClient: () => queryClient, useQuery: () => ({ data: rows, isSuccess: true, refetch: () => {
        const result = Promise.withResolvers();
        retries.push({ userId, ...result });
        return result.promise;
      } }),
      useMutation: ({ mutationFn }) => ({ mutateAsync: mutationFn }),
    },
    '@mintea/core': {
      queryKeys, isAlertEnabled,
      turnOffAllAlertEmails: (_client, reader, signal) => write({ reader, off: true }, signal),
      setAlertPreference: (_client, reader, kind, change, signal) => write({ reader, kind, change }, signal),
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
    writes, refreshes, retries,
    switchReader() {
      userId = 'second';
      householdId = 'other';
      sessionScope = {};
      rows = fixtures.filter((row) => row.user_id === userId);
    },
    moveHousehold() { householdId = 'replacement-home'; },
    replaceSession() { sessionScope = {}; },
    remountView: ui.disconnectEffects,
    settleRetry(index, result, replacement = rows) {
      const request = retries[index];
      if (result === 'success' && request.userId === userId) rows = replacement;
      request.resolve({ isSuccess: result === 'success', fetchStatus: 'idle', data: replacement });
    },
    render() {
      const root = AlertPreferences({ userId, householdId }).props.children[0];
      return ui.render(root.type, root.props);
    },
  };
}

const find = (tree, type, label) => tree.find((item) => item.type === type &&
  (item.props.label ?? item.props.accessibilityLabel) === label)?.props;
const bulkEmailLabel = 'Turn off optional alert emails';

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
  assert.match(copy, /one alert email per rolling 24 hours and three per rolling seven days, including weekly review reminders/);
  assert.match(copy, /Account security emails and emails you request follow their own delivery rules/);
  assert.match(copy, /Family access notices.*In-app notices are always on.*your Family role/);
  assert.match(copy, /email your verified address even when optional alert emails are off/);
  assert.match(copy, /Family access notices are outside the optional email limits/);
  const all = find(initial, 'Button', bulkEmailLabel);
  all.onPress();
  all.onPress();
  assert.deepEqual(screen.writes.map(({ change }) => change), [{ reader: 'first', off: true }]);
  screen.writes[0].resolve();
  await settle();
  const saved = screen.render();
  assert.equal(saved.filter(({ type, props }) => type === 'Switch' && props.accessibilityLabel.endsWith('by email') && props.value).length, 0);
  assert.equal(find(saved, 'Switch', 'Connection health in app').value, true);
  assert.equal(find(saved, 'Switch', 'Weekly review reminder in app').value, false);
  assert.equal(find(saved, 'Switch', 'Shared account updates in app').value, true);
  assert.equal(find(saved, 'Button', bulkEmailLabel).disabled, true);
  assert.deepEqual(screen.refreshes, [queryKeys.notifications]);
  find(saved, 'Switch', 'Shared account updates in app').onValueChange(false);
  assert.deepEqual(screen.writes[1].change, { reader: 'first', kind: 'family-sharing', change: { in_app_enabled: false } });
  screen.writes[1].resolve();
  await settle();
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
  assert.deepEqual(screen.refreshes, [queryKeys.notifications]);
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

const routeCode = compile('apps/mintea/app/(tabs)/notifications.tsx');
test('notification links select Preferences with only the known query and preserve it through the sign-in guard', () => {
  const ui = hooks();
  const reader = { id: 'first', household_id: 'home' };
  const sessionScope = {};
  let params = { pane: 'preferences' };
  const { default: Notifications } = load(routeCode, {
    react: ui.react, 'react/jsx-runtime': runtime, 'react-native': named('Text', 'View'),
    'expo-router': {
      useRouter: () => ({ setParams(next) { params = next; }, replace(next) { params = next.params; } }), useNavigation: () => ({}),
      useFocusEffect() {}, useLocalSearchParams: () => params,
    },
    '@tanstack/react-query': {
      useQueryClient: () => ({}), useQuery: () => ({ data: reader }), useMutation: () => ({}),
    },
    '@mintea/core': {
      queryKeys, buildAlertInbox: () => [], countUnreadNotifications: () => 0, toIsoDateInTimeZone() {},
      notificationsQuery: () => ({}), profileQuery: () => ({}),
    },
    '../../lib/auth': { useAuth: () => ({ session: { user: reader }, sessionScope }) },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({}) },
    '../../components/AppNavigation': named('ProfileShortcut'), '../../components/AlertPreferences': named('AlertPreferences'),
    '../../components/ui': named('EmptyState', 'ErrorNotice', 'IconButton', 'Loading', 'Screen', 'SegmentedControl', 'Title'),
  });
  const link = ui.render(Notifications);
  const pane = link.find(({ type }) => type === 'SegmentedControl').props;
  assert.equal(pane.value, 'preferences');
  assert.equal(link.find(({ type }) => type === 'AlertPreferences').props.userId, 'first');
  pane.onChange('inbox');
  assert.equal(ui.render(Notifications).find(({ type }) => type === 'SegmentedControl').props.value, 'inbox');
  params = { pane: ['preferences', 'inbox'] };
  assert.equal(ui.render(Notifications).some(({ type }) => type === 'AlertPreferences'), false);
  params = { pane: 'preferences', previous: undefined };
  assert.equal(ui.render(Notifications).some(({ type }) => type === 'AlertPreferences'), true);
  params = { pane: 'preferences', previous: '' };
  assert.equal(ui.render(Notifications).some(({ type }) => type === 'AlertPreferences'), false);
  params = { pane: 'preferences', accountId: 'private' };
  const fallback = ui.render(Notifications);
  assert.equal(fallback.some(({ type }) => type === 'AlertPreferences'), false);
  fallback.find(({ type }) => type === 'SegmentedControl').props.onChange('preferences');
  assert.deepEqual(params, { pane: 'preferences' });
  assert.deepEqual(webAuthTask('/notifications', '?pane=preferences'), { kind: 'alert-preferences' });
});
