import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import { jsx, jsxs } from 'react/jsx-runtime';
import ts from 'typescript';

function loadScreen(path) {
  const source = readFileSync(new URL(path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, jsx: ts.JsxEmit.ReactJSX },
  });
  const evaluate = new Function('require', 'exports', outputText);
  return (modules) => {
    const exports = {};
    evaluate((name) => {
      assert.ok(Object.hasOwn(modules, name), name);
      return modules[name];
    }, exports);
    return exports;
  };
}

const loadSettings = loadScreen('../apps/mintea/app/(tabs)/settings.tsx');
const loadProfile = loadScreen('../apps/mintea/components/ProfileAccess.tsx');
const flushMutation = () => new Promise((resolve) => setImmediate(resolve));

function hooks() {
  const slots = [];
  let index = 0;
  function useState(initial) {
    const slot = index++;
    if (!(slot in slots)) slots[slot] = typeof initial === 'function' ? initial() : initial;
    return [slots[slot], (value) => { slots[slot] = value; }];
  }
  return {
    useState,
    useRef: (current) => useState(() => ({ current }))[0],
    useCallback: (callback) => callback,
    useMemo: (read) => read(),
    useEffect() {},
    render(render) {
      index = 0;
      const elements = [];
      function visit(element) {
        if (Array.isArray(element)) return element.forEach(visit);
        if (!element?.props) return;
        elements.push(element);
        visit(element.props.children);
      }
      visit(render());
      return elements;
    },
  };
}

function settingsScreen(user = 'reader') {
  let tabPress;
  const client = { user };
  const session = { user: { id: user, email: `${user}@example.test` } };
  const signOutCalls = [];
  const queryClient = new QueryClient();
  const write = Promise.withResolvers();
  const refetch = Promise.withResolvers();
  const writes = [];
  let refetches = 0;
  let mutation;
  queryClient.invalidateQueries = () => { refetches += 1; return refetch.promise; };

  const settingsHooks = hooks();
  const profileHooks = hooks();
  const startWrite = (kind) => (requestClient) => {
    writes.push({ kind, client: requestClient });
    return write.promise;
  };
  const ui = Object.fromEntries(['Button', 'Card', 'Divider', 'ErrorNotice', 'Field', 'IconBadge', 'PageHeader', 'SettingRow']
    .map((name) => [name, name]));
  const auth = {
    useAuth: () => ({ session, signOut: async (status) => signOutCalls.push(status) }),
    useClient: () => client,
  };
  const native = { View: 'View', Text: 'Text', Pressable: 'Pressable', ScrollView: 'ScrollView' };
  const { default: Settings } = loadSettings({
    react: { ...settingsHooks, useEffect: (run) => run() }, 'react/jsx-runtime': { jsx, jsxs }, 'react-native': native,
    'expo-router': { useFocusEffect() {}, useNavigation: () => ({
      addListener(name, listener) {
        assert.equal(name, 'tabPress');
        tabPress = listener;
        return () => { tabPress = null; };
      },
    }), useLocalSearchParams: () => ({ section: 'profile' }), useRouter: () => ({}) },
    '@expo/vector-icons': { Ionicons: 'Ionicons' },
    '@tanstack/react-query': {
      useQuery: (options) => ({ data: options }),
      useQueryClient: () => queryClient,
      useMutation(options) {
        const [observer] = settingsHooks.useState(() => new MutationObserver(queryClient, options));
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), mutate: (input) => { mutation = observer.mutate(input); } };
      },
    },
    '@mintea/core': {
      assessConnection: () => ({}), getDeviceTimeZone: () => 'America/New_York',
      normalizePlaidPhoneNumber: (input) => input,
      profileQuery: () => ({ timezone: 'UTC' }), plaidItemsQuery: () => [{ id: 'bank', owner_user_id: user }],
      deleteAccount: startWrite('delete'), removePlaidItem: startWrite('disconnect'),
      setReportingTimezone: startWrite('timezone'), updatePlaidItemPhone: startWrite('phone'),
    },
    '../../lib/auth': auth, '../../lib/breakpoints': { useBreakpoint: () => ({ isLarge: true }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../components/ui': ui, '../../components/ProfileAccess': { ProfileAccess: 'ProfileAccess' },
    '../../components/ConnectionHealth': { ConnectionBadge: 'ConnectionBadge', ConnectionDetail: 'ConnectionDetail' },
    '../../components/PlaidLink': { LinkAccountButton: 'LinkAccountButton' },
    '../../components/PlaidConnectOptions': { PlaidConnectOptions: 'PlaidConnectOptions' },
  });
  const { ProfileAccess } = loadProfile({
    react: profileHooks, 'react/jsx-runtime': { jsx, jsxs },
    'react-native': { ...native, Platform: { OS: 'web' }, useWindowDimensions: () => ({ width: 1024, fontScale: 1 }) },
    'expo-router': { useIsFocused: () => true }, '../lib/auth': auth, './ui': ui,
  });
  const findLabel = (nodes, label) => nodes.find(({ props }) => props.label === label);
  const findPressable = (nodes, label) => nodes.find(({ type, props }) =>
    type === 'Pressable' && props.children?.props?.children === label);
  return {
    client, writes, write, refetch, signOutCalls, queryClient,
    selectProfileTab() {
      const [{ props }] = settingsHooks.render(Settings);
      const scrolls = [];
      props.ref.current = { scrollTo: (target) => scrolls.push(target) };
      tabPress();
      return scrolls;
    },
    get refetches() { return refetches; },
    get mutation() { return mutation; },
    control(label) { return findLabel(settingsHooks.render(Settings), label).props; },
    press(label) { findPressable(settingsHooks.render(Settings), label).props.onPress(); },
    profile(overrides) {
      const { props } = settingsHooks.render(Settings).find(({ type }) => type === 'ProfileAccess');
      const nodes = profileHooks.render(() => ProfileAccess({ ...props, ...overrides }));
      return {
        switchAccount: findPressable(nodes, 'Switch account')?.props,
        signOut: findPressable(nodes, 'Sign out')?.props,
        message: nodes.find(({ props }) => props.role === 'status')?.props,
      };
    },
  };
}

function assertExitsAvailable(screen) {
  const { signOut, switchAccount, message } = screen.profile();
  assert.equal(signOut.disabled, false);
  assert.equal(switchAccount.disabled, false);
  assert.equal(message, undefined);
}

for (const [kind, label] of [['timezone', 'Reporting time zone'], ['phone', 'Save phone']]) {
  test(`${kind} writes and their refetches leave both exits available`, async () => {
    const screen = settingsScreen();
    if (kind === 'phone') {
      screen.press('Add phone');
      screen.control('Plaid phone number').onChangeText('+14155550100');
    }
    screen.control(label).onPress();
    await flushMutation();
    assert.deepEqual(screen.writes, [{ kind, client: screen.client }]);
    assertExitsAvailable(screen);

    screen.write.resolve();
    await flushMutation();
    assert.equal(screen.refetches, 1);
    assertExitsAvailable(screen);
    screen.profile().switchAccount.onPress();
    screen.profile().switchAccount.onPress();
    assert.deepEqual(screen.signOutCalls, ['switch-account']);

    // The root remounts Settings and its query cache for the replacement login.
    screen.queryClient.clear();
    const replacement = settingsScreen('another-reader');
    screen.refetch.resolve();
    await screen.mutation;
    assert.equal(replacement.refetches, 0);
    assert.deepEqual(replacement.signOutCalls, []);
    assertExitsAvailable(replacement);
  });
}

test('a settings write that finishes after sign-out only refreshes its own query cache', async () => {
  const screen = settingsScreen();
  screen.control('Reporting time zone').onPress();
  await flushMutation();
  screen.profile().signOut.onPress();
  screen.profile().signOut.onPress();
  assert.deepEqual(screen.signOutCalls, ['signed-out']);

  screen.queryClient.clear();
  const replacement = settingsScreen('another-reader');
  screen.write.resolve();
  screen.refetch.resolve();
  await screen.mutation;
  assert.equal(screen.refetches, 1);
  assert.equal(replacement.refetches, 0);
  assert.deepEqual(replacement.signOutCalls, []);
});

test('account deletion, bank disconnection and password saving explain why exits are disabled', async () => {
  const deleting = settingsScreen();
  deleting.control('Delete account').onPress();
  deleting.control('Type DELETE to confirm').onChangeText('DELETE');
  deleting.control('Delete account').onPress();
  await flushMutation();

  const disconnecting = settingsScreen();
  disconnecting.press('Disconnect');
  const disconnect = disconnecting.control('Disconnect').onPress();

  for (const [screen, overrides, operation] of [
    [deleting, {}, /account deletion/],
    [disconnecting, {}, /bank disconnection/],
    [settingsScreen(), { busy: true, recovery: true }, /password/],
  ]) {
    const { signOut, switchAccount, message } = screen.profile(overrides);
    assert.equal(signOut.disabled, true);
    assert.equal(switchAccount.disabled, true);
    assert.equal(message.accessibilityLiveRegion, 'polite');
    assert.match(message.children, operation);
  }

  deleting.write.resolve();
  disconnecting.write.resolve();
  disconnecting.refetch.resolve();
  await Promise.all([deleting.mutation, disconnect]);
  assert.deepEqual(deleting.signOutCalls, ['signed-out']);
  assertExitsAvailable(disconnecting);
});

test('selecting the Profile tab reveals the current identity after scrolling to a bank', () => {
  const screen = settingsScreen();
  assert.deepEqual(screen.selectProfileTab(), [{ y: 0, animated: false }]);
  assertExitsAvailable(screen);
  assert.deepEqual(screen.signOutCalls, []);
});

const loadTabs = loadScreen('../apps/mintea/app/(tabs)/_layout.tsx');

for (const [width, height, position] of [[320, 568, 'bottom'], [980, 344, 'bottom'], [1024, 768, 'left']]) {
  test(`all primary tabs expose Profile and both exits at ${width} × ${height}`, () => {
    const { default: Layout } = loadTabs({
      'react/jsx-runtime': { jsx, jsxs },
      'react-native': { StyleSheet: {}, View: 'View', Text: 'Text', useWindowDimensions: () => ({ width, height, fontScale: 1 }) },
      'expo-router': { Tabs: Object.assign(() => {}, { Screen: 'Screen' }) },
      '@expo/vector-icons': { Ionicons: 'Icon' },
      'react-native-safe-area-context': { useSafeAreaInsets: () => ({ top: 0, bottom: 0 }) },
      '@tanstack/react-query': { useQuery: () => ({}) },
      '@mintea/core': { notificationsQuery: () => ({}), countUnreadNotifications: () => 3 },
      '../../lib/auth': { useAuth: () => ({ session: {} }), useClient: () => ({}) },
      '../../lib/theme': { useTheme: () => ({ colors: {} }), palette: { mint: {}, ink: {} } },
      '../../lib/breakpoints': { useBreakpoint: () => ({ isCompact: width < 768, width }) },
      '../../lib/useAdoptDeviceTimezone': { useAdoptDeviceTimezone() {} },
      '../../components/BrandMark': { MinteaLockup: 'Mark' },
    });
    const { screenOptions, children } = Layout().props;
    assert.equal(screenOptions.tabBarPosition, position);
    assert.deepEqual(children.slice(0,5).map(({ props }) => props.options.tabBarAccessibilityLabel),
      position === 'bottom' ? ['Home', 'Accounts', 'Activity', 'Budget', 'Alerts, 3 unread']
        : ['Dashboard', 'Accounts', 'Transactions', 'Budget', 'Notifications, 3 unread']);
    const { options } = children.find(({ props }) => props.name === 'settings').props;
    assert.match(options.tabBarAccessibilityLabel, /profile.*settings.*switch account.*sign out/i);
    if (position === 'bottom') assert.equal(options.tabBarLabel, 'Profile');
    else {
      const label = options.tabBarLabel({ color: 'black' });
      assert.deepEqual(label.props.children.map(({ props }) => props.children),
        ['Profile & settings', 'Switch account or sign out']);
    }
  });
}
