import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as accounts from '../packages/core/src/domain/accounts.ts';
import { filterAccountsForList } from '../packages/core/src/domain/accountList.ts';
import { assessConnectionForLaunch } from '../packages/core/src/domain/connectionHealth.ts';
import { visibleCreditCards } from '../packages/core/src/domain/cardUsage.ts';
import { reportCurrencyCode } from '../packages/core/src/domain/reports.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import * as segmentStyles from '../apps/mintea/lib/segmentStyles.ts';
import * as searchStyles from '../apps/mintea/lib/searchFieldStyles.ts';
import * as overview from '../apps/mintea/lib/overview.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { verifiedOutcomeAccount } from '../apps/mintea/lib/accountAccess.ts';
import { reviewRemovedAccountsCommand, searchWorkspaceCommands } from '../apps/mintea/lib/workspaceCommands.ts';

const file = new URL('../apps/mintea/app/(tabs)/accounts.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});

function account(id, currency = 'USD', overrides = {}) {
  return {
    id, currency, name: id, household_id: 'home', owner_user_id: 'reader', visibility: 'private',
    type: 'depository', current_balance_cents: 100, is_manual: true, is_hidden: false, deleted_at: null, ...overrides,
  };
}

function accountsPage(rows, width = 390, fontScale = 1) {
  const states = [];
  const visits = [];
  const scrolls = [];
  const layoutEffects = [];
  const refetches = [];
  const refreshActions = [];
  const reads = {};
  let receipt = { outcome: null, revision: 0 };
  let enrollmentPaused = false;
  let exchangeReview = null;
  let online = true;
  let slot = 0;
  let focused = true;
  let params = { currency: 'USD' };
  const data = { accounts: rows, profile: { id: 'reader', household_id: 'home', currency: 'USD', timezone: 'UTC' } };
  const types = (names) => Object.fromEntries(names.split(' ').map((name) => [name, name]));
  const jsx = (type, props) => ({ type, props });
  const query = (key) => () => ({ queryKey: [key] });
  const navigation = {
    setParams: (patch) => { visits.push(patch); params = { ...params, ...patch }; },
    navigate: (route) => visits.push(route),
  };
  const modules = {
    react: {
      Fragment: 'Fragment', useCallback: (fn) => fn, useRef: (current) => ({ current }),
      useLayoutEffect: (effect) => layoutEffects.push(effect),
      useSyncExternalStore: (_subscribe, read) => read(),
      useState(initial) {
        const index = slot++;
        if (!(index in states)) states[index] = initial;
        return [states[index], (value) => { states[index] = value; }];
      },
    },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    '@expo/vector-icons/Ionicons': { default: 'Icon' },
    'react-native': {
      ...types('Pressable RefreshControl ScrollView Text TextInput View'), Platform: { OS: 'web' },
      useWindowDimensions: () => ({ width, fontScale }),
    },
    'react-native-safe-area-context': types('SafeAreaView'),
    'expo-router': {
      useIsFocused: () => focused, useLocalSearchParams: () => params,
      useNavigation: () => navigation, useRouter: () => navigation,
    },
    '@tanstack/react-query': {
      useQuery: ({ queryKey: [key] }) => ({ data: data[key] ?? [], isSuccess: true, isFetched: true,
        refetch: (options) => refetches.push({ key, options }), ...reads[key] }),
      onlineManager: { isOnline: () => online },
    },
    '@mintea/core': {
      ...accounts, assessConnectionForLaunch, filterAccountsForList, reportCurrencyCode, isValidTimeZone: () => true, visibleCreditCards,
      attachInstitutions: (rows) => rows.map((row) => ({ ...row, institution: null })),
      accountsQuery: query('accounts'), profileQuery: query('profile'), propertiesQuery: query('properties'), bankStatusItemsQuery: query('institutions'),
    },
    '../../lib/choiceKeyboard': {},
    '../../lib/segmentStyles': segmentStyles,
    '../../lib/searchFieldStyles': searchStyles,
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, mfaStatus: 'ready' }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/breakpoints': { useBreakpoint: () => ({ width, isCompact: width < 768 }) },
    '../../lib/bankConnectionLabels': { bankConnectionLabels: () => new Map() },
    '../../lib/bankConnectionNavigation': {
      bankConnectionsHref: { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } },
      bankConnectionIntent: { remember: (scope, itemId) => visits.push({ scope, itemId }) },
    },
    '../../lib/useEvidenceFocus': { useEvidenceFocus: () => ({}) },
    '../../lib/usePlaidConnect': { usePlaidExchangeReview: () => ({ enrollmentPaused, review: exchangeReview,
      store: { isEnrollmentPaused: () => enrollmentPaused, read: () => exchangeReview } }) },
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: () => new Map() },
    '../../lib/accountAccess': { verifiedOutcomeAccount },
    '../../lib/accountAccessBoundary': { useAccountOutcome: () => receipt },
    '../../lib/routeModal': { useRouteModal: () => (route) => visits.push(route) },
    '../../lib/overview': overview,
    '../../components/AppNavigation': types('ProfileShortcut'),
    '../../components/ui': types('Badge Button Card Divider ErrorNotice IconBadge IconButton Loading Money PageHeader Row Screen'),
    '../../components/AccountRefresh': { ...types('RefreshFeedback'), useAccountRefresh: () => ({
      reload: () => refreshActions.push('saved'), refresh: () => refreshActions.push('banks'),
    }) },
    '../../components/RecentManualAccountRecovery': types('RecentManualAccountRecovery'),
    '../../components/accounts/AccountOutcomeNotice': types('AccountOutcomeNotice'),
    '../../components/accounts/CardUsageSummary': types('CardUsageSummary'),
    '../../components/accounts/FittedAccountBalance': types('FittedAccountBalance'),
    '../../components/AccountRow': types('AccountRow'),
    '../../components/overview/Welcome': types('Welcome'),
  };
  const loaded = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? {}, loaded);
  function nodes(node) {
    if (Array.isArray(node)) return node.flatMap(nodes);
    return node?.props ? [node, ...nodes(node.props.children)] : [];
  }
  function render() {
    slot = 0;
    const tree = nodes(loaded.default());
    const scrollRef = tree.find(({ type }) => type === 'ScrollView')?.props.ref;
    if (scrollRef) scrollRef.current = { scrollTo: (offset) => scrolls.push(offset) };
    for (const effect of layoutEffects.splice(0)) effect();
    return {
      tree,
      profile: tree.find(({ type }) => type === 'PageHeader')?.props.action,
      rows: tree.filter(({ props }) => props.account && props.label).map(({ props }) => props),
      addAction: (label) => {
        const add = tree.find(({ type }) => type?.name === 'AddAccounts');
        return add && nodes(add.type(add.props)).find(({ props }) => props.label === label)?.props;
      },
      input: tree.find(({ type }) => type === 'TextInput')?.props,
      summary: tree.find(({ type }) => type?.name === 'AccountsSummary')?.props,
      balances: () => {
        const summary = tree.find(({ type }) => type?.name === 'AccountsSummary');
        return nodes(summary.type(summary.props)).filter(({ type }) => type === 'FittedAccountBalance').map(({ props }) => props);
      },
      checked: tree.find(({ props }) => props['aria-checked'])?.props.children[1].props.children,
      status: tree.find(({ props }) => props.accessibilityLiveRegion === 'polite')?.props.children.join(''),
      hidden: tree.find(({ props }) => props.accessibilityLabel?.includes('hidden accounts ('))?.props,
      zeroBalances: tree.find(({ props }) => props.accessibilityLabel?.includes('zero balances ('))?.props,
      clear: tree.find(({ props }) => props.accessibilityLabel === 'Clear account search')?.props.onPress,
      recovery: tree.find(({ type }) => type === 'RecentManualAccountRecovery')?.props,
      welcome: tree.find(({ type }) => type === 'Welcome')?.props,
      accountOutcome: tree.find(({ type }) => type === 'AccountOutcomeNotice')?.props,
    };
  }
  return {
    data, render, visits, scrolls, reads, refetches, refreshActions,
    setEnrollmentPause(review) { enrollmentPaused = true; exchangeReview = review; },
    confirm(outcome, revision) { receipt = { outcome, revision }; },
    setOnline(value) { online = value; },
    setFocused(value) { focused = value; },
    openFromOverview(currency) { params = { currency, fromOverview: '1' }; },
    openRecovery(request) { params = { ...params, ...request }; },
  };
}

test('Accounts can request bank sync explicitly while the pull gesture reloads saved data', () => {
  for (const owner of ['reader', 'family-reader']) {
    const page = accountsPage([account('checking', 'USD', {
      is_manual: false, plaid_item_id: 'bank', owner_user_id: owner, visibility: 'family',
    })]);
    const { tree } = page.render();
    const scroll = tree.find(({ type }) => type === 'ScrollView');
    scroll.props.refreshControl.props.onRefresh();
    assert.deepEqual(page.refreshActions, ['saved']);
    const hasOwner = owner === 'reader';
    const action = tree.find(({ props }) => props.label === (hasOwner ? 'Refresh banks' : 'Refresh accounts'));
    assert.ok(action);
    action.props.onPress();
    assert.deepEqual(page.refreshActions, ['saved', hasOwner ? 'banks' : 'saved']);
  }
});

test('Accounts tells owners which saved connections can be repaired during the launch hold', () => {
  const page = accountsPage([account('checking')]);
  const live = { id: 'live', owner_user_id: 'reader', household_id: 'home', status: 'revoked',
    error_code: 'USER_PERMISSION_REVOKED', plaid_environment: 'production', institution_name: 'Live bank' };
  page.data.institutions = [
    live,
    { ...live, id: 'sandbox', plaid_environment: 'sandbox', institution_name: 'Test bank' },
    { ...live, id: 'previous', household_id: 'previous', institution_name: 'Previous household bank' },
    { ...live, id: 'shared', owner_user_id: 'another', institution_name: 'Another member’s bank' },
  ];
  const { tree } = page.render();
  const text = tree.filter(({ type }) => type === 'Text').map(({ props }) => String(props.children));
  assert.ok(text.some((value) => value.includes('Reconnecting live banks is paused. Review or disconnect')));
  assert.ok(text.includes('Access was revoked at the bank. Reconnect to restore it.'));
  assert.ok(!text.includes('Previous household bank'));
  assert.ok(!text.includes('Another member’s bank'));
  const liveRow = tree.find(({ type, props }) => type === 'Row' && props.children?.[0]?.props.children?.[0]?.props.children === 'Live bank');
  liveRow.props.onPress();
  assert.deepEqual(page.visits, [
    { scope: { userId: 'reader', householdId: 'home' }, itemId: 'live' },
    { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } },
  ]);
});

test('Accounts uses the fitted balance for signed net worth and both subtotals', () => {
  const page = accountsPage([
    account('Cash', 'USD', { is_asset: true, include_in_net_worth: true, current_balance_cents: 432198 }),
    account('Loan', 'USD', { is_asset: false, include_in_net_worth: true, current_balance_cents: -987654 }),
  ], 320, 2);
  assert.deepEqual(page.render().balances(), [
    { cents: -555456, currency: 'USD' },
    { cents: 432198, currency: 'USD', size: 'detail' },
    { cents: 987654, currency: 'USD', size: 'detail' },
  ]);
});

function fittedBalance(os, fontScale = 1, width = 320, height = 530) {
  const file = new URL('../apps/mintea/components/accounts/FittedAccountBalance.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const slots = [];
  let next = 0;
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useState(initial) {
      const index = next++;
      return [slots[index] ?? initial, (value) => { slots[index] = value; }];
    } },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'react-native': { Text: 'Text', View: 'View', Platform: { OS: os }, useWindowDimensions: () => ({ width, height, fontScale }) },
    '@mintea/core': { formatMoney },
    '../ui': { Money: 'Money' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  return (props) => {
    next = 0;
    return exports.FittedAccountBalance(props);
  };
}

test('the measured balance fits ordinary text and preserves exact sign, currency and decimals when it reflows', () => {
  const layout = (width) => ({ nativeEvent: { layout: { width } } });
  for (const os of ['web', 'ios', 'android']) {
    const render = fittedBalance(os, os === 'web' ? 1 : 2);
    const ordinary = { cents: 432198, currency: 'USD' };
    let tree = render(ordinary);
    tree.props.onLayout(layout(254));
    if (os === 'web') {
      assert.match(render(ordinary).props.children[1].props.className, /text-4xl/);
      assert.equal(tree.props.children[0].props['aria-hidden'], true);
      tree.props.children[0].props.onLayout(layout(32));
    }
    tree.props.onLayout(layout(190));
    assert.match(render(ordinary).props.children[1].props.className, /text-xl/);

    const cents = -1234567890;
    const amount = formatMoney(cents, { currency: 'CHF' });
    const text = render({ cents, currency: 'CHF' }).props.children[1];
    assert.equal(text.props.accessibilityLabel, amount);
    assert.equal(text.props.numberOfLines, undefined);
    assert.equal(text.props.maxFontSizeMultiplier, undefined);
    const children = text.props.children;
    const visible = typeof children === 'string' ? children.replaceAll('\u200B', '') : children.filter((part) => typeof part === 'string').join('');
    assert.equal(visible, amount);
    const finalGroup = typeof children === 'string' ? children.split('\u200B').at(-1) : children.at(-1);
    assert.equal(finalGroup, '678.90');

    const unavailable = render({ cents: null, currency: 'CHF' });
    assert.equal(unavailable.type, 'Money');
    assert.equal(unavailable.props.cents, null);
  }
});

test('a short landscape window uses a scalable 24-point balance at double text size', () => {
  for (const os of ['web', 'ios', 'android']) {
    const render = fittedBalance(os, os === 'web' ? 1 : 2, 660, 340);
    const total = { cents: 432198, currency: 'USD' };
    if (os === 'web') render(total).props.children[0].props.onLayout({ nativeEvent: { layout: { width: 32 } } });
    const amount = render(total).props.children[1].props;
    assert.match(amount.className, /text-2xl/);
    assert.equal(amount.accessibilityLabel, '$4,321.98');
  }
});

test('phone Accounts offers Profile during setup, loading, recovery and everyday use', () => {
  const page = accountsPage([]);
  const check = (link) => {
    assert.equal(link.type, 'ProfileShortcut');
    assert.deepEqual(link.props, { placement: 'header', current: 'accounts' });
  };
  check(page.render().recovery.renderEmptyAccounts(null, true).props.headerAction);
  for (const state of [{ isPending: true }, { isError: true }, { isPaused: true }]) {
    page.reads.accounts = state;
    check(page.render().profile);
  }
  page.reads.accounts = {};
  page.confirm({ kind: 'recovery', accountId: 'restored', householdId: 'home', viewer: 'reader', revision: 4 }, 4);
  check(page.render().welcome.headerAction);
  page.data.accounts = [account('restored')];
  check(page.render().profile);
});

test('compact Accounts puts its searchable balances before the credit tools and keeps the Credit center reachable', () => {
  const cash = account('Everyday checking', 'USD', { current_balance_cents: 300_000 });
  const card = account('Everyday card', 'USD', { type: 'credit', is_asset: false, limit_cents: 450_000 });
  for (const width of [320, 390, 768, 1280]) {
    const page = accountsPage([cash, card], width);
    const { tree, summary, rows, input } = page.render();
    const search = tree.findIndex(({ props }) => props === input);
    const firstAccount = tree.findIndex(({ type }) => type === 'AccountRow');
    const creditCenters = tree.filter(({ type }) => type?.name === 'CreditCenterLink');
    const cardUsage = tree.findIndex(({ type }) => type === 'CardUsageSummary');
    const creditCenter = tree.indexOf(creditCenters[0]);
    assert.equal(creditCenters.length, 1, 'one link is exposed to touch and keyboard readers');
    assert.ok(search < firstAccount);
    assert.equal(rows[0].account.id, cash.id);
    assert.equal(rows[0].account.current_balance_cents, 300_000);
    assert.equal(summary.currency, 'USD');
    assert.equal(tree.find(({ type }) => type === 'PageHeader').props.compact, width < 768);
    assert.deepEqual(tree[cardUsage].props.cards.map(({ id }) => id), [card.id]);
    if (width < 768) {
      assert.ok(firstAccount < creditCenter && creditCenter < cardUsage);
    } else {
      assert.ok(cardUsage < search, 'the wide layout keeps the card usage summary above the list');
      assert.ok(width >= 1160 ? firstAccount < creditCenter : creditCenter < cardUsage);
    }
    creditCenters[0].props.onPress();
    assert.deepEqual(page.visits, ['/credit']);
  }
});

test('empty Accounts renders recovery only for the current verified reader and household', () => {
  const page = accountsPage([]);
  const { recovery } = page.render();
  assert.equal(recovery.readerId, 'reader');
  assert.equal(recovery.householdId, 'home');
  assert.equal(typeof recovery.renderEmptyAccounts, 'function');
  page.data.profile.id = 'another-reader';
  assert.equal(page.render().recovery, undefined);
});

test('search opens the existing account recovery review once without clearing account filters', () => {
  const page = accountsPage([account('Checking'), account('Canadian savings', 'CAD')]);
  page.render().input.onChangeText('Canadian');
  page.openRecovery(searchWorkspaceCommands('Review removed accounts')[0].href.params);
  page.setFocused(false);
  assert.equal(page.render().recovery.onOpenFromSearch, undefined);
  page.setFocused(true);
  const opened = page.render();
  opened.recovery.onOpenFromSearch();
  const after = page.render();
  assert.deepEqual(page.visits, [{ reviewRemoved: undefined }]);
  assert.equal(after.recovery.onOpenFromSearch, undefined);
  assert.equal(after.input.value, 'Canadian');
  assert.equal(after.checked, opened.checked);
  assert.deepEqual(after.rows.map(({ account }) => account.id), ['Canadian savings']);
});

test('Overview and an authenticated deep link request the same one-time review in empty Accounts', () => {
  const page = accountsPage([]);
  const direct = new URL('https://example.test/accounts?reviewRemoved=1');
  for (const request of [reviewRemovedAccountsCommand.href.params, Object.fromEntries(direct.searchParams)]) {
    page.openRecovery(request);
    const opened = page.render().recovery;
    assert.equal(opened.readerId, 'reader');
    assert.equal(opened.householdId, 'home');
    opened.onOpenFromSearch();
    assert.equal(page.render().recovery.onOpenFromSearch, undefined);
  }
  assert.deepEqual(page.visits, [{ reviewRemoved: undefined }, { reviewRemoved: undefined }]);
  for (const value of ['0', 'true', ['1', '1']]) {
    page.openRecovery({ reviewRemoved: value });
    assert.equal(page.render().recovery.onOpenFromSearch, undefined);
  }
  assert.equal(page.visits.length, 2);
});

test('the removed-account review waits for verified household access and can retry a failed check', () => {
  for (const accounts of [[], [account('Checking')]]) {
    const page = accountsPage(accounts);
    page.openRecovery(reviewRemovedAccountsCommand.href.params);
    for (const profile of [{ isPlaceholderData: true }, { isPaused: true }, {
      data: { ...page.data.profile, id: 'previous-reader' },
    }]) {
      page.reads.profile = profile;
      assert.equal(page.render().recovery, undefined);
      assert.deepEqual(page.visits, []);
    }
    page.reads.profile = { isError: true };
    const failed = page.render();
    assert.equal(failed.recovery, undefined);
    assert.equal(failed.rows.length, 0);
    assert.deepEqual(page.visits, []);
    const error = failed.tree.find(({ type }) => type === 'ErrorNotice');
    assert.match(error.props.message, /Could not verify household access/);
    error.props.onRetry();
    assert.deepEqual(page.refetches, [{ key: 'profile', options: undefined }]);
    page.reads.profile = {};
    const recovery = page.render().recovery;
    assert.equal(recovery.householdId, 'home');
    recovery.onOpenFromSearch();
    assert.equal(page.render().recovery.onOpenFromSearch, undefined);
  }
});

test('Accounts retains the restored receipt while the account reloads, with retry and setup available', () => {
  const page = accountsPage([]);
  const outcome = { kind: 'recovery', accountId: 'restored', householdId: 'home', viewer: 'reader', revision: 4 };
  page.confirm(outcome, 4);
  page.reads.accounts = { isFetching: true };
  let current = page.render();
  assert.equal(current.recovery, undefined);
  assert.equal(current.welcome.firstAccount, false);
  assert.equal(current.welcome.showSetup, false);
  assert.equal(current.welcome.recovery.props.recoveryCheck.checking, true);
  current.welcome.recovery.props.recoveryCheck.setup.toggle();
  assert.equal(page.render().welcome.showSetup, true);

  page.reads.accounts = { isFetching: false, isPaused: true };
  page.setOnline(false);
  assert.equal(page.render().welcome.recovery.props.recoveryCheck.offline, true);
  page.reads.accounts = { isFetching: false };
  page.setOnline(true);
  current = page.render();
  assert.equal(current.welcome.recovery.props.recoveryCheck.checking, false);
  current.welcome.recovery.props.recoveryCheck.retry();
  assert.deepEqual(page.refetches, [{ key: 'accounts', options: { cancelRefetch: false } }]);

  page.data.accounts = [account('restored')];
  page.confirm(outcome, 5);
  current = page.render();
  assert.equal(current.welcome, undefined);
  assert.equal(current.accountOutcome.recoveryCheck, undefined);
  assert.equal(current.accountOutcome.accounts[0].id, 'restored');
});

test('a recovery in another household, reader or access revision cannot replace empty Accounts', () => {
  const page = accountsPage([]);
  const receipt = { kind: 'recovery', accountId: 'restored', householdId: 'home', viewer: 'reader', revision: 4 };
  for (const [outcome, revision] of [[{ ...receipt, householdId: 'old-home' }, 4],
    [{ ...receipt, viewer: 'another-reader' }, 4], [receipt, 3], [receipt, 6]]) {
    page.confirm(outcome, revision);
    const current = page.render();
    assert.ok(current.recovery);
    assert.equal(current.welcome, undefined);
  }
});

test('search finds other-currency accounts without changing the currency or net-worth inputs', () => {
  const usd = [account('Cash'), account('Debit'), account('Card'), account('Savings')];
  const canadian = account('Canadian savings', 'CAD');
  const page = accountsPage([...usd, canadian]);
  const normal = page.render();
  assert.equal(normal.input.accessibilityLabel, 'Search accounts');
  assert.ok(normal.input.className.includes(searchStyles.searchInputFocus));
  assert.deepEqual(normal.rows.map(({ account }) => account.id).sort(), usd.map(({ id }) => id).sort());
  normal.input.onChangeText('canadian');
  const matches = page.render();
  assert.deepEqual(matches.rows.map(({ account }) => account.id), [canadian.id]);
  assert.equal(matches.summary.currency, 'USD');
  assert.deepEqual(matches.summary.accounts, normal.summary.accounts);
  assert.equal(matches.checked, 'USD');
  assert.match(matches.status, /1 matching account.*All currencies searched/);
  matches.rows[0].onPress({ currentTarget: {} });
  assert.deepEqual(page.visits, [{ pathname: '/account/[id]', params: { id: canadian.id } }]);
  matches.clear();
  assert.equal(page.render().input.value, '');
  assert.equal(page.render().rows.length, usd.length);
});

test('cross-currency search excludes hidden, private and stale household records', () => {
  const page = accountsPage([
    account('Cash'),
    account('French savings', 'EUR', { visibility: 'family', owner_user_id: 'family' }),
    account('Hidden savings', 'EUR', { is_hidden: true }),
    account('Private savings', 'EUR', { owner_user_id: 'family' }),
    account('Stale savings', 'EUR', { household_id: 'old-home' }),
  ]);
  page.render().input.onChangeText('savings');
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), ['French savings']);
  page.data.profile.id = 'old-reader';
  assert.deepEqual(page.render().rows, []);
  assert.match(page.render().status, /^No visible matches/);
});

test('Overview balance shortcuts clear the retained search and return to the requested account summary', () => {
  const usd = account('Everyday checking');
  const cad = account('Canadian savings', 'CAD');
  const page = accountsPage([usd, cad]);
  page.render().input.onChangeText('Canadian');
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), [cad.id]);

  page.setFocused(false);
  page.render();
  page.setFocused(true);
  assert.equal(page.render().input.value, 'Canadian', 'an ordinary tab visit retains the query');
  assert.deepEqual(page.scrolls, []);

  page.setFocused(false);
  page.openFromOverview('USD');
  assert.equal(page.render().input.value, 'Canadian', 'the shortcut waits for Accounts to become active');
  page.setFocused(true);
  page.render();
  const usdView = page.render();
  assert.equal(usdView.input.value, '');
  assert.equal(usdView.summary.currency, 'USD');
  assert.deepEqual(usdView.rows.map(({ account }) => account.id), [usd.id]);
  assert.deepEqual(page.visits, [{ fromOverview: undefined }]);
  assert.deepEqual(page.scrolls, [{ y: 0, animated: false }]);

  usdView.input.onChangeText('Everyday');
  page.openFromOverview('combined');
  page.render();
  const combined = page.render();
  assert.equal(combined.input.value, '');
  assert.equal(combined.checked, 'All currencies');
  assert.deepEqual(combined.rows.map(({ account }) => account.id).sort(), [usd.id, cad.id].sort());
  assert.equal(page.scrolls.length, 2);
});

test('show hidden uses the authorized search scope and returns to the selected currency on clear', () => {
  const page = accountsPage([
    account('Cash'),
    account('Canadian savings', 'CAD', { is_hidden: true }),
    account('Shared savings', 'EUR', { is_hidden: true, visibility: 'family', owner_user_id: 'family' }),
    account('Private savings', 'CAD', { is_hidden: true, owner_user_id: 'family' }),
    account('Stale savings', 'CAD', { is_hidden: true, household_id: 'old-home' }),
  ]);
  const initial = page.render();
  assert.equal(initial.hidden, undefined);
  initial.input.onChangeText('savings');
  const concealed = page.render();
  assert.deepEqual(concealed.rows, []);
  assert.match(concealed.status, /2 hidden/);
  assert.equal(concealed.hidden.accessibilityLabel, 'Show hidden accounts (2)');
  concealed.hidden.onPress();
  const shown = page.render();
  assert.deepEqual(shown.rows.map(({ account }) => account.id), ['Canadian savings', 'Shared savings']);
  assert.match(shown.status, /2 matching accounts.*All currencies searched/);
  assert.deepEqual(shown.summary.accounts, initial.summary.accounts);
  assert.equal(shown.checked, 'USD');
  shown.hidden.onPress();
  assert.deepEqual(page.render().rows, []);
  page.render().hidden.onPress();
  page.render().clear();
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), ['Cash']);
  assert.equal(page.render().hidden, undefined);
});

test('the hidden-account shortcut reveals verified accounts across currencies and keeps manual creation available', () => {
  const usd = account('Stored wallet', 'USD', { is_hidden: true });
  const cad = account('Canadian savings', 'CAD', { is_hidden: true });
  const page = accountsPage([usd, cad]);
  page.render().input.onChangeText('yesterday’s search');
  page.openRecovery({ currency: 'combined', reviewHidden: '1' });
  page.reads.accounts = { isFetching: true };
  assert.deepEqual(page.render().rows, []);
  assert.deepEqual(page.visits, []);
  page.reads.accounts = {};
  page.data.profile = { ...page.data.profile, id: 'another-reader' };
  assert.deepEqual(page.render().rows, []);
  assert.deepEqual(page.visits, []);
  page.data.profile = { ...page.data.profile, id: 'reader' };
  page.render();
  const shown = page.render();
  assert.equal(shown.input.value, '');
  assert.equal(shown.hidden['aria-expanded'], true);
  assert.deepEqual(shown.rows.map(({ account }) => account.id).sort(), [usd.id, cad.id].sort());
  assert.deepEqual(page.visits, [{ fromOverview: undefined, reviewHidden: undefined }]);
  shown.tree.find(({ props }) => props.label === 'Add account').props.onPress();
  page.render().addAction('Add manual account').onPress();
  assert.equal(page.visits.at(-1), '/account/new');
});

test('Accounts keeps manual entry and statement review available during a paused Link review', () => {
  const page = accountsPage([account('Cash')]);
  page.render().tree.find(({ props }) => props.label === 'Add account').props.onPress();
  const labels = ['Add manual account', 'Import statements'];
  page.setEnrollmentPause(null);
  const actions = labels.map(label => page.render().addAction(label));
  assert.ok(actions.every(action => !action.disabled));
  page.setEnrollmentPause({ phase: 'unconfirmed' });
  for (const old of actions) old.onPress();
  assert.deepEqual(page.visits, []);
  for (const label of labels) {
    const action = page.render().addAction(label);
    assert.ok(!action.disabled);
    action.onPress();
  }
  assert.deepEqual(page.visits, ['/account/new', '/import']);
});

test('a single account has the same search and clear path', () => {
  const page = accountsPage([account('Cash')]);
  page.render().input.onChangeText('Card');
  assert.equal(page.render().rows.length, 0);
  assert.match(page.render().status, /^No visible matches/);
  page.render().clear();
  assert.equal(page.render().rows.length, 1);
});

test('an empty filtered list explains how to review hidden and zero-balance accounts', () => {
  const zero = account('New cash account', 'USD', { current_balance_cents: 0 });
  const hidden = account('Hidden account', 'USD', { is_hidden: true });
  const page = accountsPage([zero, hidden]);
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), [zero.id]);
  assert.equal(page.render().status, undefined);
  page.render().zeroBalances.onPress();

  const filtered = page.render();
  assert.deepEqual(filtered.rows, []);
  assert.match(filtered.status, /Select Hidden.*Select Show zero balances/);
  filtered.hidden.onPress();
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), [hidden.id]);
  assert.equal(page.render().status, undefined);
  page.render().zeroBalances.onPress();
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), [hidden.id, zero.id]);
});

test('the only hidden account can be revealed from the unsearched list', () => {
  const hidden = account('Hidden savings', 'USD', { is_hidden: true });
  const page = accountsPage([hidden]);
  const filtered = page.render();
  assert.deepEqual(filtered.rows, []);
  assert.match(filtered.status, /Select Hidden/);
  filtered.hidden.onPress();
  assert.deepEqual(page.render().rows.map(({ account }) => account.id), [hidden.id]);
  assert.equal(page.render().status, undefined);
});
