import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import { accountTypeLabels } from '../apps/mintea/lib/accountDisambiguation.ts';
import { bankConnectionLabels } from '../apps/mintea/lib/bankConnectionLabels.ts';
import { bankConnectionsHref, createBankConnectionIntent, simplefinAccessLabel, simplefinImportHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import { settingsBankDisconnectKey } from '../apps/mintea/components/settings/settingsMutations.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import { deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';

const reader = { userId: 'reader', householdId: 'current-home' };
const source = readFileSync(new URL('../apps/mintea/components/settings/BankSettings.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const second = {
  id: 'private-second-bank', owner_user_id: reader.userId, household_id: reader.householdId,
  institution_name: 'Test Bank', plaid_phone_number: '+12025550102',
};
const first = { ...second, id: 'private-first-bank', plaid_phone_number: '+12025550101' };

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

test('duplicate bank names show only unique phone suffixes and only for their owner', () => {
  const shared = { ...first, id: 'private-shared-bank', owner_user_id: 'family-member' };
  const rows = [first, second, shared];
  const labels = bankConnectionLabels(rows, reader.userId);
  assert.equal(labels.get(first.id), 'Test Bank · Phone ending in 0101');
  assert.equal(labels.get(second.id), 'Test Bank · Phone ending in 0102');
  assert.equal(labels.get(shared.id), 'Test Bank · Connection 1');
  assert.deepEqual([...bankConnectionLabels([second], reader.userId).values()], ['Test Bank']);
  for (const label of bankConnectionLabels(rows).values()) assert.doesNotMatch(label, /Phone|private/);
});

test('repeated or absent phone endings use consistent labels in either row order', () => {
  const duplicateSuffix = {
    ...second, institution_name: 'test  bank', plaid_phone_number: '+442079460101',
  };
  const noPhone = { ...first, id: 'private-other-bank', plaid_phone_number: null };
  const rows = [duplicateSuffix, noPhone, first];
  const labels = bankConnectionLabels(rows, reader.userId);
  assert.equal(labels.get(first.id), 'Test Bank · Connection 1');
  assert.equal(labels.get(noPhone.id), 'Test Bank · Connection 2');
  assert.equal(labels.get(second.id), 'test bank · Connection 3');
  assert.deepEqual(bankConnectionLabels([...rows].reverse(), reader.userId), labels);
  assert.deepEqual(rows.map(({ id }) => id), [second.id, noPhone.id, first.id]);
});

test('a real institution name cannot be mistaken for a numbered unnamed bank', () => {
  const unnamed = [first, second].map((row) => ({ ...row, institution_name: null, plaid_phone_number: null }));
  const named = { ...first, id: 'named', institution_name: 'BANK CONNECTION 1' };
  const labels = bankConnectionLabels([...unnamed, named], reader.userId);
  assert.equal(labels.get(first.id), 'Bank connection · Connection 1');
  assert.equal(labels.get(second.id), 'Bank connection 2');
  assert.equal(labels.get(named.id), named.institution_name);
});

function bankPanel() {
  const state = [];
  const modals = [];
  let cursor = 0;
  let layout;
  const node = (type, props) => ({ type, props });
  const targetRef = () => {};
  const bankConnectionIntent = createBankConnectionIntent();
  const data = {
    focused: true, items: { data: [first, second], isSuccess: true },
    profile: { data: { id: reader.userId, household_id: reader.householdId }, isSuccess: true },
    userId: reader.userId, exchangeReview: null, latestExchangeReview: null,
  };
  const exchange = { read: () => data.latestExchangeReview, isEnrollmentPaused: () => false };
  const modules = {
    react: { Fragment: 'Fragment', useId: () => 'refresh-balance-guidance', useRef: () => ({ current: null }), useLayoutEffect: (effect) => { layout = effect; },
      useState(initial) {
        const slot = cursor++;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = next; }];
      } },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View', Platform: { OS: 'web' } },
    'expo-router': { useIsFocused: () => data.focused, useNavigation: () => ({ isFocused: () => data.focused }) },
    '@tanstack/react-query': { useQueryClient: () => ({}), useIsMutating: () => 0, useQuery: ({ queryKey }) =>
      queryKey[0] === 'items' ? data.items : queryKey[0] === 'profile' ? data.profile : {} },
    '@mintea/core': { queryKeys: { plaidItems: ['items'] }, profileQuery: () => ({ queryKey: ['profile'] }) },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: data.userId } }, isCurrentSession: () => true }) },
    '../../lib/accountDisambiguation': { accountTypeLabels },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => null },
    '../../lib/deviceLock': { useDeviceLock: () => null },
    '../../lib/deviceLockState': { deviceLockCoversSession },
    '../../lib/bankConnectionLabels': { bankConnectionLabels },
    '../../lib/bankConnectionNavigation': { bankConnectionIntent, simplefinAccessLabel, simplefinImportHref },
    '../../lib/routeModal': { useRouteModal: () => (...args) => modals.push(args) },
    '../../lib/requestDeadline': deadlines,
    '../ui': { Button: 'Button', Card: 'Card', Divider: 'Divider', ErrorNotice: 'ErrorNotice', Skeleton: 'Skeleton' },
    '../AccountRefresh': { useAccountRefresh: () => ({ refreshing: false }), RefreshFeedback: 'RefreshFeedback' },
    './SettingsLinks': { SettingsDisclosure: 'SettingsDisclosure', SettingsHeading: 'SettingsHeading' },
    './settingsMutations': { settingsBankDisconnectKey },
    './ConnectBankBalance': { ConnectBankBalance: 'ConnectBankBalance' },
    './settingsCatalog': { settingsTopics: { connect: { label: 'Connect a bank', icon: 'add' } } },
    './settingsDrafts': {}, './DisconnectBank': {}, './PlaidActivityReviews': { PlaidActivityReviews: 'ActivityReviews' },
    '../PlaidConnectOptions': { PlaidConnectOptions: 'PlaidConnectOptions', PlaidConnectionFeedback: 'ConnectionFeedback' },
    '../PlaidLink': {}, '../PlaidLinkFailure': { BankCoverageRequest: 'BankCoverageRequest', SimplefinBankOption: 'SimplefinBankOption',
      statementAccountGuidance: 'Choose the matching account.' },
    '../BankAvailability': { BankAvailability: 'BankAvailability' },
    '../ConnectionHealth': {}, '../SimplefinConnection': { SimplefinConnection: 'SimplefinConnection' },
    '../../lib/usePlaidConnect': { plaidExchangeReviewBusy: (review) => ['exchanging', 'recovering'].includes(review?.phase),
      usePlaidConnect: () => ({ retryConfirmation: () => assert.fail('Navigation must not retry a bank exchange') }),
      usePlaidExchangeReview: () => ({ review: data.exchangeReview, store: exchange,
        checkAvailability: () => assert.fail('Navigation must not request another bank availability check') }) },
    './SavedBankAuthorization': { SavedBankAuthorization: 'SavedBankAuthorization', bankConnectionSnapshot: JSON.stringify },
  };
  const loaded = {};
  new Function('exports', 'require', outputText)(loaded, (name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  });
  return {
    data, bankConnectionIntent, modals,
    render(topic = 'connections') {
      cursor = 0;
      const tree = loaded.BankSettings({ topic, targetRef, onTopic: () => {}, phoneDrafts: {}, onPhoneDraft: () => {} });
      const rows = [];
      const buttons = new Map();
      let headingTarget = false;
      function visit(child) {
        if (Array.isArray(child)) return child.forEach(visit);
        if (!child?.props) return;
        if (child.type.name === 'Bank') rows.push(child.props);
        if (child.type === 'View' && child.props.ref === targetRef) headingTarget = true;
        if (child.type === 'Button') buttons.set(child.props.label, child.props);
        if (child.type === 'BankAvailability') buttons.set('Check availability', child.props);
        if (child.type === 'SimplefinBankOption') buttons.set(simplefinAccessLabel, child.props);
        if (child.type === 'SimplefinConnection') buttons.set('Manage SimpleFIN connection', child.props);
        visit(child.props.children);
      }
      visit(tree);
      layout();
      return { headingTarget, rows, buttons };
    },
  };
}

test('Bank settings opens the SimpleFIN status shortcut without overlooking an unresolved Plaid exchange', () => {
  const panel = bankPanel();
  panel.data.items.isFetchedAfterMount = true;
  const { buttons } = panel.render();
  assert.equal(buttons.has('Check availability'), false);
  const shortcut = buttons.get(simplefinAccessLabel);
  assert.equal(shortcut.disabled, false);
  const opener = {};
  shortcut.ref.current = opener;
  shortcut.onPress();
  assert.deepEqual(panel.modals.pop().slice(0, 2), [simplefinImportHref, opener]);
  buttons.get('Import statements').onPress();
  assert.equal(panel.modals.pop()[0], '/import');

  const pending = { phase: 'pending' };
  panel.data.latestExchangeReview = pending;
  shortcut.onPress();
  assert.deepEqual(panel.modals, []);
  panel.data.exchangeReview = pending;
  const review = panel.render().buttons;
  assert.equal(review.has(simplefinAccessLabel), false);
  assert.equal(review.get('Check availability').scope, pending);
  assert.equal(review.get('Check availability').reviewRequired, true);
  assert.ok(!review.get('Check availability').automatic);
  assert.equal(review.get('Manage SimpleFIN connection').managementOnly, true);
  assert.equal(review.get('Manage SimpleFIN connection').disabled, false);
  assert.deepEqual(panel.modals, []);
});

test('an unresolved Plaid decision or unavailable item list still allows scoped Bridge management', () => {
  for (const phase of ['pending', 'unconfirmed', 'saved', 'awaiting-confirmation', 'exchanging', 'recovering']) {
    const panel = bankPanel();
    panel.data.exchangeReview = panel.data.latestExchangeReview = { phase, differentBank: 'pending' };
    panel.data.items = { isError: true, isSuccess: false };
    const buttons = panel.render().buttons;
    assert.equal(buttons.has(simplefinAccessLabel), false);
    const management = buttons.get('Manage SimpleFIN connection');
    const working = ['exchanging', 'recovering'].includes(phase);
    assert.equal(management.disabled, working);
    assert.equal(management.isAccessCurrent(), !working);
    assert.equal(management.onChoose(), false);
    assert.equal(management.onAddDestination, undefined);
    panel.data.focused = false;
    assert.equal(management.isAccessCurrent(), false);
    panel.data.focused = true;
    panel.data.profile.isPlaceholderData = true;
    assert.equal(panel.render().buttons.get('Manage SimpleFIN connection').disabled, true);
    panel.data.profile.isPlaceholderData = false;
    panel.data.userId = 'another-reader';
    assert.equal(panel.render().buttons.get('Manage SimpleFIN connection').disabled, true);
    assert.deepEqual(panel.modals, []);
  }
});

test('a verified bank handoff opens and targets the selected row after a pending read', () => {
  const panel = bankPanel();
  panel.render(null).rows[0].onToggle();
  assert.equal(panel.render(null).rows[0].expanded, true);
  panel.bankConnectionIntent.remember(reader, second.id);
  panel.data.items.isFetching = true;
  const pending = panel.render();
  assert.equal(pending.headingTarget, false);
  assert.ok(pending.rows.every(({ expanded, targetRef }) => !expanded && !targetRef));
  assert.equal(panel.bankConnectionIntent.read(reader.userId).itemId, second.id);

  panel.data.items.isFetching = false;
  const verified = panel.render();
  assert.deepEqual(verified.rows.map(({ expanded, targetRef }) => [expanded, Boolean(targetRef)]), [[false, false], [true, true]]);
  assert.deepEqual(verified.rows.map(({ label }) => label), ['Test Bank · Phone ending in 0101', 'Test Bank · Phone ending in 0102']);
  assert.equal(verified.headingTarget, false);
  assert.equal(panel.bankConnectionIntent.read(reader.userId), undefined);
  assert.equal(panel.render().rows[1].expanded, true);
});

test('an unavailable or unowned bank collapses the old bank on a reused Settings route', () => {
  for (const items of [[first], [first, { ...second, owner_user_id: 'other' }], [first, { ...second, household_id: 'old-home' }]]) {
    const panel = bankPanel();
    panel.render(null).rows[0].onToggle();
    assert.equal(panel.render(null).rows[0].expanded, true);
    panel.data.focused = false;
    panel.render(null);
    panel.bankConnectionIntent.remember(reader, second.id);

    panel.data.focused = true;
    panel.data.items.isFetching = true;
    const pending = panel.render();
    assert.equal(pending.headingTarget, false);
    assert.ok(pending.rows.every(({ expanded, targetRef }) => !expanded && !targetRef));
    assert.equal(panel.bankConnectionIntent.read(reader.userId).itemId, second.id);

    panel.data.items = { data: items, isSuccess: true };
    const fallback = panel.render();
    assert.equal(fallback.headingTarget, true);
    assert.ok(fallback.rows.every(({ expanded, targetRef }) => !expanded && !targetRef));
    assert.ok(fallback.rows.every(({ label }) => !label.includes('0102')));
    assert.equal(panel.bankConnectionIntent.read(reader.userId), undefined);

    const reused = panel.render();
    assert.equal(reused.headingTarget, true);
    assert.ok(reused.rows.every(({ expanded, targetRef }) => !expanded && !targetRef));
  }
});

test('a paused household verification falls back to the heading even if the bank list is cached', () => {
  const panel = bankPanel();
  panel.render(null).rows[0].onToggle();
  panel.bankConnectionIntent.remember(reader, second.id);
  panel.data.profile.isPaused = true;
  const fallback = panel.render();
  assert.equal(fallback.headingTarget, true);
  assert.ok(fallback.rows.every(({ expanded, targetRef }) => !expanded && !targetRef));
  assert.equal(panel.bankConnectionIntent.read(reader.userId), undefined);
  assert.ok(panel.render().rows.every(({ expanded }) => !expanded));
});

test('only current, verified connections owned by the reader can show linked accounts and their environment', () => {
  const panel = bankPanel();
  const unnamed = [
    { ...first, institution_name: null, plaid_phone_number: null, plaid_environment: 'sandbox' },
    { ...second, institution_name: '   ', plaid_phone_number: null, plaid_environment: 'production' },
  ];
  panel.data.items = { data: [
    ...unnamed,
    { ...first, id: 'named', institution_name: 'Named bank' },
    { ...second, id: 'shared', owner_user_id: 'other-reader', institution_name: null, plaid_environment: 'sandbox' },
    { ...second, id: 'past-household', household_id: 'other-home', institution_name: null },
  ], isSuccess: true, isFetchedAfterMount: true };

  const eligible = () => panel.render().rows.filter(({ showOwnerDetails }) => showOwnerDetails).map(({ item }) => item.id);
  assert.deepEqual(eligible(), [first.id, second.id, 'named']);
  assert.deepEqual(panel.render().rows.slice(0, 2).map(({ label }) => label),
    ['Bank connection 1', 'Bank connection 2']);
  panel.data.items.data[0] = { ...unnamed[0], institution_name: 'Verified bank' };
  assert.deepEqual(eligible(), [first.id, second.id, 'named']);
  panel.data.items.data[0] = unnamed[0];

  for (const property of ['isFetching', 'isPaused', 'isPlaceholderData']) {
    panel.data.items[property] = true;
    assert.deepEqual(eligible(), []);
    panel.data.items[property] = false;
  }
  panel.data.items.isFetchedAfterMount = false;
  assert.deepEqual(eligible(), []);
  panel.data.items.isFetchedAfterMount = true;
  panel.data.profile.isFetching = true;
  assert.deepEqual(eligible(), []);
  panel.data.profile.isFetching = false;
  panel.data.focused = false;
  assert.deepEqual(eligible(), []);
  panel.data.focused = true;
  panel.data.profile.data = { id: reader.userId, household_id: 'other-home' };
  assert.deepEqual(eligible(), ['past-household']);
  panel.data.userId = 'different-reader';
  assert.deepEqual(eligible(), []);
});
