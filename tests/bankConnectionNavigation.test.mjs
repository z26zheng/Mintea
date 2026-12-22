import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { bankConnectionsHref, createBankConnectionIntent } from '../apps/mintea/lib/bankConnectionNavigation.ts';

const reader = { userId: 'reader', householdId: 'current-home' };
const source = readFileSync(new URL('../apps/mintea/components/settings/BankSettings.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const second = { id: 'private-second-bank', owner_user_id: reader.userId, household_id: reader.householdId };
const first = { ...second, id: 'private-first-bank' };

test('bank routing keeps the destination generic and scopes each in-memory request to its viewer', () => {
  let time = 0;
  const transition = createBankConnectionIntent(() => time);
  transition.remember(reader, first.id);
  const earlier = transition.read(reader.userId);
  assert.equal(transition.read('another-reader'), undefined);
  transition.remember(reader, second.id);
  transition.consume(earlier);
  assert.equal(transition.read(reader.userId).itemId, second.id);
  assert.deepEqual(bankConnectionsHref, { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } });
  time = 30_000;
  assert.equal(transition.read(reader.userId), undefined);
  transition.remember(reader, second.id);
  transition.clear();
  assert.equal(transition.read(reader.userId), undefined);
});

function bankPanel() {
  const state = [];
  let cursor = 0;
  let layout;
  const node = (type, props) => ({ type, props });
  const targetRef = () => {};
  const bankConnectionIntent = createBankConnectionIntent();
  const data = {
    focused: true, items: { data: [first, second], isSuccess: true },
    profile: { data: { id: reader.userId, household_id: reader.householdId }, isSuccess: true },
    userId: reader.userId,
  };
  const modules = {
    react: { Fragment: 'Fragment', useRef: () => ({ current: null }), useLayoutEffect: (effect) => { layout = effect; },
      useState(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = next; }];
      } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View' }, 'expo-router': { useIsFocused: () => data.focused },
    '@tanstack/react-query': { useIsMutating: () => 0, useQuery: ({ queryKey }) =>
      queryKey[0] === 'items' ? data.items : queryKey[0] === 'profile' ? data.profile : {} },
    '@mintea/core': { plaidItemsQuery: () => ({ queryKey: ['items'] }), profileQuery: () => ({ queryKey: ['profile'] }) },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: data.userId } } }) },
    '../../lib/bankConnectionNavigation': { bankConnectionIntent },
    '../ui': { Button: 'Button', Card: 'Card', Divider: 'Divider', ErrorNotice: 'ErrorNotice', Skeleton: 'Skeleton' },
    '../AccountRefresh': { useAccountRefresh: () => ({ refreshing: false }), RefreshFeedback: 'RefreshFeedback' },
    './SettingsLinks': { SettingsDisclosure: 'SettingsDisclosure', SettingsHeading: 'SettingsHeading' },
    './settingsCatalog': { settingsTopics: { connect: { label: 'Connect a bank', icon: 'add' } } },
    './settingsDrafts': {}, './DisconnectBank': {}, './PlaidActivityReviews': { PlaidActivityReviews: 'ActivityReviews' },
    '../PlaidConnectOptions': { PlaidConnectOptions: 'PlaidConnectOptions', PlaidConnectionFeedback: 'ConnectionFeedback' },
    '../PlaidLink': {}, '../ConnectionHealth': {},
  };
  const loaded = {};
  new Function('exports', 'require', outputText)(loaded, (name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  });
  return {
    data, bankConnectionIntent,
    render() {
      cursor = 0;
      const tree = loaded.BankSettings({ topic: 'connections', targetRef, onTopic: () => {}, phoneDrafts: {}, onPhoneDraft: () => {} });
      const rows = [];
      let headingTarget = false;
      function visit(child) {
        if (Array.isArray(child)) return child.forEach(visit);
        if (!child?.props) return;
        if (child.type.name === 'Bank') rows.push(child.props);
        if (child.type === 'View' && child.props.ref === targetRef) headingTarget = true;
        visit(child.props.children);
      }
      visit(tree);
      layout();
      return { headingTarget, rows };
    },
  };
}

test('a verified bank handoff opens and targets the selected row after a pending read', () => {
  const panel = bankPanel();
  panel.bankConnectionIntent.remember(reader, second.id);
  panel.data.items.isFetching = true;
  assert.equal(panel.render().headingTarget, false);
  assert.equal(panel.bankConnectionIntent.read(reader.userId).itemId, second.id);

  panel.data.items.isFetching = false;
  const verified = panel.render();
  assert.deepEqual(verified.rows.map(({ expanded, targetRef }) => [expanded, Boolean(targetRef)]), [[false, false], [true, true]]);
  assert.equal(verified.headingTarget, false);
  assert.equal(panel.bankConnectionIntent.read(reader.userId), undefined);
  assert.equal(panel.render().rows[1].expanded, true);
});

test('an unavailable or unowned bank falls back to Connections without expanding any row', () => {
  for (const item of [{ ...second, owner_user_id: 'other' }, { ...second, household_id: 'old-home' }]) {
    const panel = bankPanel();
    panel.data.items.data = [first, item];
    panel.bankConnectionIntent.remember(reader, second.id);
    const fallback = panel.render();
    assert.equal(fallback.headingTarget, true);
    assert.ok(fallback.rows.every(({ expanded, targetRef }) => !expanded && !targetRef));
    assert.equal(panel.bankConnectionIntent.read(reader.userId), undefined);
  }
});
