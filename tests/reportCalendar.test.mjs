import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import * as React from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

import { tryToIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import * as reports from '../packages/core/src/domain/reports.ts';
import { manualActivityAccounts } from '../packages/core/src/domain/manualAccounts.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';

const require = createRequire(import.meta.url);
const fileName = 'reports.tsx';
const source = readFileSync(new URL('../apps/mintea/app/(tabs)/reports.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  fileName, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const accountsFile = new URL('../apps/mintea/components/reports/reportAccounts.ts', import.meta.url);
const reportAccounts = {};
new Function('require', 'exports', ts.transpileModule(readFileSync(accountsFile, 'utf8'), {
  fileName: accountsFile.pathname, compilerOptions: { module: ts.ModuleKind.CommonJS },
}).outputText)((id) => id === '../../lib/accountDisambiguation' ? accountDisambiguation : require(id), reportAccounts);
const profile = { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles', currency: 'CAD' };
function render(reader, params = {}, viewport = { width: 1200 }, visit) {
  const views = [];
  const clocks = [];
  const controls = new Map();
  const focus = [];
  let toolPanel;
  let measureText;
  let dismissTools;
  let filterBar;
  let cashFlow;
  let breakdown;
  const wrap = ({ children }) => children;
  const skip = () => null;
  const button = (props) => {
    const label = props.accessibilityLabel ?? props.label;
    controls.set(label, props);
    if (props.ref) props.ref.current = label;
    return props.children ?? props.label;
  };
  const modules = {
    ...(visit ? { react: visit.react } : {}),
    'expo-router': {
      useRouter: () => ({ navigate: visit?.navigate }), useIsFocused: () => visit?.focused ?? true, useNavigation: () => ({}),
      useLocalSearchParams: () => params, useFocusEffect: visit?.onFocus ?? skip,
    },
    'react-native': { Platform: { OS: 'web' }, Text: wrap, ScrollView: wrap, Pressable: button,
      View: (props) => {
        if (props.testID === 'reports-text-scale') measureText = props.onLayout;
        if (props.accessibilityLabel === 'Report tools') toolPanel = props;
        if (props.onKeyUp) dismissTools = props.onKeyUp;
        return props.children;
      } },
    'react-native-safe-area-context': { SafeAreaView: wrap },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: skip },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true, subscribe: () => skip },
      useQuery(options) {
        views.push(options);
        return options.queryKey[0] === 'profile' ? reader : visit?.query(options.queryKey) ?? { isPending: true };
      },
    },
    '@mintea/core': { ...reports, manualActivityAccounts, queryKeys: { profile: ['profile'], accounts: ['accounts'] } },
    '../../lib/auth': { useAuth: () => ({ session: { user: { id: 'reader' } }, mfaStatus: 'ready' }) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useInlineFocus': { inlineEscape: (close) => ({
      onKeyUp: (event) => { if (event.key === 'Escape') close(); },
    }) },
    '../../lib/breakpoints': { useBreakpoint: () => viewport },
    '../../lib/useReportingDate': {
      reportingProfileRefresh: (focused) => ({ refetchInterval: focused ? 300000 : false }),
      useReportingDate: (zone) => {
        clocks.push(zone);
        return tryToIsoDateInTimeZone(new Date('2027-01-01T02:05:00Z'), zone);
      },
    },
    '../../components/AppNavigation': { ProfileShortcut: () => viewport.isCompact ? 'Profile & sign out' : null },
    '../../components/ui': {
      Card: wrap, Skeleton: () => 'Loading', Button: button, IconButton: button,
      EmptyState: ({ title, message, action }) => React.createElement(React.Fragment, null, title, message, action),
      SegmentedControl: ({ options, columns }) => `Choose view (${columns ?? options.length} columns)`, ErrorNotice: ({ message }) => message,
    },
    '../../components/UncategorizedIncomeReview': {
      savingsRateNeedsReview: () => false,
      UncategorizedIncomeReview: visit ? skip : () => assert.fail('Cannot offer an inflow review before the period data arrives'),
    },
    '../../components/SpendingTransactions': { SpendingEvidenceAccounts: ({ accounts, children }) => {
      if (!visit) assert.equal(accounts, undefined, 'Unverified report accounts cannot label evidence');
      return children;
    } },
    '../../components/reports/ReportControls': {
      reportRangeLabel: ({ start, end }) => start + ' to ' + end,
      ReportChoice: ({ title }) => title, REPORT_PERIODS: [],
      ReportFilterBar: (props) => { filterBar = props; return null; },
    },
    '../../components/reports/reportAccounts': reportAccounts,
    '../../components/reports/ReportSummary': { ReportSummary: ({ activity }) =>
      [...activity.income, ...activity.spending].map(({ description }) => description).join(', ') },
    '../../components/reports/ReportCashFlow': { ReportCashFlow: (props) => { cashFlow = props; return null; } },
    '../../components/reports/ReportBreakdown': { ReportBreakdown: (props) => { breakdown = props.breakdown; return null; } },
    '../../components/reports/ReportImageAction': { ReportImageAction: (props) =>
      button({ ...props, accessibilityLabel: 'Share report image', label: 'Share image' }) },
    '../../components/reports/SavedReports': { SavedReports: (props) => {
      controls.set('Close saved reports', { onPress: props.close });
      return 'Saved reports dialog';
    } },
    '../../components/reports/reportFocus': { focusReportControl: (ref) => focus.push(ref.current) },
    '../../components/reports/AskMintea': { AskMintea: skip },
  };
  const dependencies = (id) => modules[id] ?? (id.startsWith('../../components/reports/') ? {} : require(id));
  const exports = {};
  new Function('require', 'exports', outputText)(dependencies, exports);
  const html = renderToStaticMarkup(React.createElement(exports.default));
  return { html, views, clocks, controls, focus, toolPanel, dismissTools, filterBar, cashFlow, breakdown, measureText };
}

test('a direct report visit cannot open a temporary UTC month or currency', () => {
  for (const reader of [
    { isPending: true }, { isPaused: true }, { isError: true }, { data: profile, isPaused: true, isSuccess: true },
    { data: profile, isError: true }, { data: profile, isSuccess: true, isPlaceholderData: true },
    { data: { ...profile, id: 'other' }, isSuccess: true },
    { data: { ...profile, household_id: '' }, isSuccess: true }, { data: { ...profile, timezone: null }, isSuccess: true },
  ]) {
    const { html, views, clocks } = render(reader);
    assert.match(html, /Reports.*(calendar|Loading)/);
    assert.doesNotMatch(html, /202[67]|USD|CAD|Report period|Choose view/);
    assert.deepEqual(views.map((query) => query.queryKey), [['profile', 'reader']]);
    assert.deepEqual(clocks, []);
  }
});

test('report account labels use only the visible catalog and Family readers never receive mask qualifiers', () => {
  const scope = { viewerId: 'reader', householdId: 'home' };
  const shared = { id: 'shared-a', name: 'Willow Checking', household_id: 'home', owner_user_id: 'reader',
    visibility: 'family', type: 'depository', currency: 'USD', plaid_item_id: 'link-a', mask: '1234' };
  const other = { ...shared, id: 'shared-b', owner_user_id: 'partner', plaid_item_id: 'link-b', mask: '5678' };
  const privateAccount = { ...shared, id: 'private', plaid_item_id: 'link-private', visibility: 'private', mask: '3456', is_hidden: true };
  const accounts = [privateAccount, shared, other];
  const personal = reportAccounts.reportAccountCatalog(accounts, scope);
  assert.deepEqual(reportAccounts.reportAccountOptions(personal).map(({ label }) => label), [
    'Willow Checking · Ending in 3456', 'Willow Checking · Ending in 1234', 'Willow Checking · Ending in 5678',
  ]);
  const family = reportAccounts.reportAccountCatalog(accounts, { ...scope, viewerId: 'partner' }, true);
  assert.deepEqual([...family.labels.values()], ['Willow Checking · Account 1', 'Willow Checking · Account 2']);
  assert.ok(family.accounts.every(({ mask, plaid_item_id }) => mask === null && plaid_item_id === null));
  assert.deepEqual([...reportAccounts.reportAccountCatalog([shared], scope, true).labels.values()], ['Willow Checking']);
  assert.equal(reportAccounts.reportAccountCatalog([privateAccount], { ...scope, viewerId: 'partner' }), null);
  assert.deepEqual(reportAccounts.reportAccountOptions(null), []);

  assert.deepEqual(reportAccounts.familyPublishingAccountOptions(accounts, scope, new Set([shared.id, privateAccount.id])), [
    { id: shared.id, label: 'Willow Checking', sublabel: 'USD' },
  ]);
  assert.deepEqual(reportAccounts.familyPublishingAccountOptions(accounts, scope, null).map(({ label }) => label), [
    'Willow Checking · Ending in 1234', 'Willow Checking · Ending in 5678',
  ]);
});

test('account breakdown and cash-flow labels change without changing their contributing transactions or totals', () => {
  const expense = { id: 'groceries', group_id: 'expense', name: 'Groceries' };
  const income = { id: 'paycheck', group_id: 'income', name: 'Paycheck' };
  const groups = [{ id: 'expense', type: 'expense' }, { id: 'income', type: 'income' }];
  const categories = [expense, income];
  function entry(id, accountId, category, amount_cents) {
    return { id, account_id: accountId, account: { id: accountId, name: 'Checking' }, category,
      category_id: category.id, amount_cents, date: '2026-12-21' };
  }
  const entries = [entry('salary', 'first', income, 1500), entry('food-first', 'first', expense, -500),
    entry('food-second', 'second', expense, -300), entry('refund', 'second', expense, 50)];
  const labels = new Map([['first', 'Checking · Ending in 1234'], ['second', 'Checking · Ending in 5678']]);
  const breakdown = reports.breakdownByAccount(entries, reports.buildGroupTypeByCategoryId(categories, groups));
  const shown = reportAccounts.labelReportBreakdown(breakdown, labels);
  assert.deepEqual(shown.rows.map(({ label }) => label), [...labels.values()]);
  assert.equal(shown.totalCents, breakdown.totalCents);
  assert.equal(shown.rows[1].transactions, breakdown.rows[1].transactions);

  const flow = reports.buildReportCashFlow(entries, categories, groups, 'account');
  const chart = reportAccounts.labelReportFlow(flow, labels, 'account');
  assert.deepEqual(chart.inflows.map(({ label }) => label), [labels.get('first'), 'Expense credits']);
  assert.deepEqual(chart.outflows.map(({ label }) => label), [...labels.values(), 'Cash flow surplus']);
  assert.equal(chart.outflows[1].transactions, flow.outflows[1].transactions);
  assert.equal(chart.volumeCents, flow.volumeCents);
  assert.ok(entries.every(({ account }) => account.name === 'Checking'));
});

test('Reports distinguishes same-name merchants across account filters, cash flow, and breakdown', async () => {
  const account = (id) => ({ id, household_id: 'home', owner_user_id: 'reader', visibility: 'private',
    name: 'Checking', currency: 'CAD', type: 'depository', mask: '9300' });
  const accounts = [account('checking-a'), account('checking-b')];
  const entry = (id, name, account, amount_cents, date = '2026-12-20') => ({
    id, household_id: 'home', account_id: account.id, account, date, currency: 'CAD', amount_cents,
    description: id, merchant: { id: `merchant-${id}`, name, account_id: account.id }, merchant_id: `merchant-${id}`, tags: [],
  });
  const current = [entry('a', 'Cove Coffee', accounts[0], -700), entry('b', 'Cove Coffee', accounts[1], -1300),
    entry('outside', 'Outside Merchant', account('outside'), -900)];
  const previous = [entry('past', 'Old Market', accounts[0], -200, '2026-11-20')];
  const slots = [];
  let cursor = 0;
  let verifyScope;
  const visit = {
    onFocus(effect) { verifyScope = effect; },
    query(key) {
      if (key[0] === 'accounts') return { isSuccess: true, data: accounts, refetch: async () => ({ isSuccess: true }) };
      if (key[1] === 'view') return { isSuccess: true, fetchStatus: 'idle', data: {
        categories: [], groups: [], truncated: false, transactions: key.at(-2) === '2026-12-01' ? current : previous,
      } };
      return { isPending: true };
    },
    react: {
      ...React,
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useEffect() {},
    },
  };
  function renderVisit() {
    cursor = 0;
    return render({ isSuccess: true, data: profile }, {}, { width: 1200 }, visit);
  }

  renderVisit();
  verifyScope();
  await Promise.resolve();
  let screen = renderVisit();
  screen.controls.get('Report filters').onPress();
  screen.cashFlow.groupPicker.props.children[1].props.onChange('merchant');
  screen = renderVisit();

  const labels = ['Cove Coffee · Checking · Account 2', 'Cove Coffee · Checking · Account 1'];
  assert.deepEqual(screen.filterBar.options.merchantIds, [
    { id: 'merchant-a', label: 'Cove Coffee', sublabel: 'Checking · Account 1' },
    { id: 'merchant-b', label: 'Cove Coffee', sublabel: 'Checking · Account 2' },
    { id: 'merchant-past', label: 'Old Market', sublabel: undefined },
  ]);
  assert.deepEqual(screen.cashFlow.flow.outflows.map(({ id, label, amountCents }) => [id, label, amountCents]), [
    ['expense:merchant-b', labels[0], 1300], ['expense:merchant-a', labels[1], 700],
  ]);
  assert.deepEqual(screen.breakdown.rows.map(({ id, label }) => [id, label]), [
    ['merchant-b', labels[0]], ['merchant-a', labels[1]],
  ]);
  assert.equal(screen.breakdown.totalCents, 2000);
  screen.filterBar.changeFilters({ ...screen.filterBar.filters, merchantIds: ['merchant-a'] });
  screen = renderVisit();
  assert.deepEqual(screen.cashFlow.flow.outflows.map(({ label, amountCents }) => [label, amountCents]), [[labels[1], 700]]);
  assert.equal(screen.breakdown.totalCents, 700);
});

test('a verified report keeps household dates across New Year even when UTC is in January', () => {
  const { html, views, clocks } = render({ isSuccess: true, data: profile });
  assert.deepEqual(clocks, [profile.timezone]);
  assert.match(html, /2026-12-01 to 2026-12-31 · CAD.*Choose view.*Report period/);
  assert.match(html, /Loading cash flow…/);
  assert.doesNotMatch(html, /2027-01/);
  assert.equal(views[0].refetchInterval, 300000);
  assert.deepEqual(views[1].queryKey, ['accounts', 'reports', 'reader', 'home']);
  for (const query of views.slice(2)) assert.equal(query.enabled, false);
  const east = render({ isSuccess: true, data: { ...profile, timezone: 'Pacific/Kiritimati' } });
  assert.match(east.html, /2027-01-01 to 2027-01-01 · CAD/);
});

test('returning to a personal report keeps its evidence mounted behind the account check', async () => {
  const account = {
    id: 'checking', household_id: 'home', owner_user_id: 'reader', visibility: 'private', is_hidden: true,
    name: 'Checking', currency: 'CAD', type: 'depository',
  };
  const row = {
    id: 'purchase', household_id: 'home', account_id: account.id, account, date: '2026-12-20', currency: 'CAD',
    amount_cents: -2000, description: 'Fir workshop', category: null, tags: [],
  };
  const slots = [];
  const effects = [];
  const evidence = [];
  let cursor;
  let focusEffect;
  let accounts = [account];
  let scopeError = null;
  let checkingAccounts = false;
  let finishCheck;
  const refreshed = [];
  const refetch = () => new Promise((resolve) => { finishCheck = () => resolve({ isSuccess: !scopeError }); });
  const visit = {
    focused: true,
    onFocus(effect) { focusEffect = effect; },
    query(key) {
      if (key[0] === 'accounts') return { isSuccess: !scopeError, error: scopeError, isFetching: checkingAccounts, data: accounts, refetch };
      if (key[1] === 'currencies') return { isSuccess: true, data: ['CAD'], refetch: () => refreshed.push('currencies') };
      if (key[1] === 'view') {
        return { isSuccess: true, refetch: () => refreshed.push('view'), fetchStatus: 'idle', data: { categories: [], groups: [], truncated: false,
          transactions: key[5] && key.at(-2) === '2026-12-01' ? [row, { ...row, id: 'hidden', description: 'Hidden purchase', is_hidden: true }] : [],
        } };
      }
      return { isPending: true };
    },
    react: {
      ...React,
      Activity({ mode, children }) {
        if (children?.type === React.Fragment) {
          evidence.push({ mode, key: children.props.children[0]?.key });
        }
        return React.createElement(React.Activity, { mode }, children);
      },
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useEffect(effect) { effects.push(effect); },
    },
  };
  function renderVisit(viewport) {
    cursor = 0;
    effects.length = evidence.length = 0;
    const result = render({ isSuccess: true, data: profile }, {}, viewport, visit);
    effects.forEach((effect) => effect());
    return { ...result, body: evidence[0] };
  }
  renderVisit();
  const leaveFirstVisit = focusEffect();
  finishCheck();
  await Promise.resolve();
  const original = renderVisit();
  assert.match(original.html, /Fir workshop/);
  assert.doesNotMatch(original.html, /Hidden purchase/);
  assert.equal(original.controls.has('Report tools'), false);
  assert.equal(original.controls.has('Refresh reports'), true);
  assert.equal(original.controls.has('Saved reports'), true);
  checkingAccounts = true;
  const periodic = renderVisit();
  const preview = periodic.controls.get('Share report image');
  assert.ok(preview, 'a periodic account check keeps the privacy-aware dialog mounted');
  assert.deepEqual(preview.sources.map(({ queryKey }) => queryKey[0]), ['profile', 'accounts', 'reports']);
  assert.equal(preview.sources[1].data, accounts);
  checkingAccounts = false;

  const phone = () => renderVisit({ width: 320, isCompact: true, fontScale: 1 });
  const textZoom = (scale) => original.measureText({ nativeEvent: { layout: { width: 16 * scale } } });
  textZoom(2);
  assert.match(phone().html, /Choose view \(1 columns\)/);
  const zoomed = renderVisit({ width: 390, isCompact: true, fontScale: 1 });
  assert.match(zoomed.html, /Choose view \(2 columns\)/);
  assert.equal(zoomed.cashFlow.webTextScale, 2);
  textZoom(1);
  const closedTools = phone();
  assert.match(closedTools.html, /Choose view \(4 columns\)/);
  assert.match(closedTools.html, /Profile &amp; sign outTools.*Choose view.*Report period.*Filters/);
  assert.equal(closedTools.controls.get('Report tools')['aria-expanded'], false);
  assert.match(closedTools.controls.get('Report tools').className, /ios:min-h-\[44px\] ios:min-w-\[44px\]/);
  assert.match(closedTools.controls.get('Report tools').className, /android:min-h-\[48px\] android:min-w-\[48px\]/);
  assert.equal(closedTools.controls.has('Saved reports'), false);
  assert.equal(closedTools.controls.has('Refresh reports'), false);
  closedTools.controls.get('Report tools').onPress();
  const openedTools = phone();
  assert.equal(openedTools.controls.get('Report tools')['aria-controls'], openedTools.toolPanel.nativeID);
  assert.equal(openedTools.controls.get('Share report image').compact, false);
  assert.match(openedTools.html, /ToolsRefreshShare imageSaved reports/);
  openedTools.controls.get('Saved reports').onPress();
  const saved = phone();
  assert.match(saved.html, /Saved reports dialog/);
  saved.controls.get('Close saved reports').onPress();
  assert.deepEqual(saved.focus, ['Saved reports']);
  const escaped = phone();
  assert.equal(escaped.controls.get('Report tools')['aria-expanded'], true);
  escaped.dismissTools({ key: 'Escape' });
  assert.deepEqual(escaped.focus, ['Report tools']);
  const refreshedTools = phone();
  assert.equal(refreshedTools.toolPanel, undefined);
  refreshedTools.controls.get('Report tools').onPress();
  const refreshAction = phone();
  refreshAction.controls.get('Refresh reports').onPress();
  assert.deepEqual(refreshAction.focus, ['Report tools']);
  assert.ok(refreshed.includes('view'));
  assert.equal(phone().controls.get('Report tools')['aria-expanded'], false);
  finishCheck();
  await Promise.resolve();

  leaveFirstVisit();
  visit.focused = false;
  const blurred = renderVisit();
  assert.equal(blurred.body?.mode, 'hidden', 'the evidence must stay mounted while its transaction is open');
  assert.equal(original.body?.mode, 'visible');
  assert.ok(original.body?.key);
  assert.deepEqual(blurred.body, { mode: 'hidden', key: original.body.key });
  assert.doesNotMatch(blurred.html, /Fir workshop/);
  assert.equal(blurred.views.find(({ queryKey }) => queryKey[1] === 'view').enabled, false);

  visit.focused = true;
  const checking = renderVisit();
  assert.deepEqual(checking.body, blurred.body);
  assert.doesNotMatch(checking.html, /Fir workshop/);
  const leaveSecondVisit = focusEffect();
  finishCheck();
  await Promise.resolve();
  const returned = renderVisit();
  assert.deepEqual(returned.body, original.body);
  assert.match(returned.html, /Fir workshop/);

  leaveSecondVisit();
  visit.focused = false;
  renderVisit();
  scopeError = new Error('Account access changed');
  visit.focused = true;
  const denied = renderVisit();
  assert.equal(denied.body, undefined);
  assert.equal(denied.controls.has('Share report image'), false);
  assert.doesNotMatch(denied.html, /Fir workshop/);
  assert.match(denied.html, /The report couldn’t load/);

  scopeError = null;
  accounts = [];
  renderVisit();
  focusEffect();
  finishCheck();
  await Promise.resolve();
  const revoked = renderVisit();
  assert.equal(revoked.body, undefined);
  assert.doesNotMatch(revoked.html, /Fir workshop/);
  assert.match(revoked.html, /Start with an account/);
});

test('an empty manual account can start Activity from Reports and retains the usual date and filter controls', async () => {
  const account = { id: 'manual', name: 'Cash', household_id: 'home', owner_user_id: 'reader', visibility: 'private',
    is_manual: true, type: 'depository', currency: 'CAD' };
  const slots = [];
  const destinations = [];
  let cursor;
  let verify;
  let previous = [];
  const visit = {
    onFocus: (effect) => { verify = effect; },
    navigate: (href) => destinations.push(href),
    query(key) {
      if (key[0] === 'accounts') return { isSuccess: true, data: [account], refetch: async () => ({ isSuccess: true }) };
      if (key[1] === 'view') return { isSuccess: true, fetchStatus: 'idle', data: {
        categories: [], groups: [], truncated: false, transactions: key.at(-2) === '2026-12-01' ? [] : previous,
      } };
      return { isPending: true };
    },
    react: {
      ...React,
      useState(initial) {
        const index = cursor++;
        if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
        return [slots[index], (value) => { slots[index] = typeof value === 'function' ? value(slots[index]) : value; }];
      },
      useEffect() {},
    },
  };
  function renderVisit() {
    cursor = 0;
    return render({ isSuccess: true, data: profile }, {}, { width: 1200 }, visit);
  }

  renderVisit();
  verify();
  await Promise.resolve();
  let screen = renderVisit();
  assert.match(screen.html, /Record a purchase or deposit, or import a statement/);
  assert.ok(screen.controls.has('Choose dates'));
  screen.controls.get('Open Activity').onPress();
  assert.deepEqual(destinations, ['/(tabs)/transactions']);

  screen.controls.get('Report filters').onPress();
  screen = renderVisit();
  screen.filterBar.changeFilters({ ...screen.filterBar.filters, accountIds: [account.id] });
  screen = renderVisit();
  assert.equal(screen.controls.has('Open Activity'), false);
  screen.controls.get('Clear filters').onPress();
  previous = [{ id: 'past', household_id: 'home', account_id: account.id, account, date: '2026-11-20', currency: 'CAD',
    amount_cents: -500, description: 'Past purchase', tags: [] }];
  screen = renderVisit();
  assert.ok(screen.controls.has('View previous period'));
  assert.equal(screen.controls.has('Open Activity'), false);
});

test('a Weekly review link never displays the old period before applying its dates', () => {
  const { html, views } = render({ isSuccess: true, data: profile }, {
    reportStart: '2026-12-20', reportEnd: '2026-12-26', currency: 'CAD',
  });
  assert.match(html, /Reports.*Loading/);
  assert.doesNotMatch(html, /2026-12-01|Report period/);
  for (const query of views.slice(2)) assert.equal(query.enabled, false);
});

test('compact report navigation has balanced rows at larger system text sizes', () => {
  for (const [width, fontScale, columns] of [[320, 1, 4], [320, 1.35, 2], [375, 2.5, 1], [430, 1.15, 4], [1024, 1.9, 2]]) {
    const { html } = render({ isSuccess: true, data: profile }, {}, { width, fontScale });
    assert.ok(html.includes(`Choose view (${columns} columns)`), `${width}px with ${fontScale}× text`);
  }
});
