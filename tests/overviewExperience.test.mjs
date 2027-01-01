import { loadMotionHook } from './support/motionHook.mjs';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { QueryClient, QueryObserver } from '@tanstack/react-query';
import { Activity, act, createElement, useId } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };
import { mountDomFixture } from './support/mountDomFixture.mjs';

import * as overviewReadScope from '../apps/mintea/components/overview/overviewReadScope.ts';
import * as familyLaunchScope from '../apps/mintea/lib/familyLaunchScope.ts';
import { overviewBillScopeMatches, overviewEmptyActivity, overviewHistoryScope, overviewReviewAction } from '../apps/mintea/components/overview/overviewReadScope.ts';
import { addBillDays, recurringTotals } from '../packages/core/src/domain/recurring.ts';
import * as dates from '../packages/core/src/domain/dates.ts';
import { formatCompactDate, formatFullDate, formatMonthLabel, formatShortDate } from '../packages/core/src/domain/dates.ts';
import { BUDGET_CURRENCY, isBudgetCategory, monthlyBudget } from '../packages/core/src/domain/budget.ts';
import * as financialCharts from '../packages/core/src/domain/financialCharts.ts';
import { summarizeNetWorth } from '../packages/core/src/domain/accounts.ts';
import * as manualAccounts from '../packages/core/src/domain/manualAccounts.ts';
import { formatExactMoney, formatMoney } from '../packages/core/src/domain/money.ts';
import { normalizePlaidPhoneNumber } from '../packages/core/src/domain/phone.ts';
import * as reports from '../packages/core/src/domain/reports.ts';
import { EdgeFunctionResponseError, EdgeFunctionTransportError } from '../packages/core/src/db/client.ts';
import * as overview from '../apps/mintea/lib/overview.ts';
import { cashFlowBars } from '../apps/mintea/lib/overview.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import * as overviewLayout from '../apps/mintea/lib/overviewLayout.ts';
import * as plot from '../apps/mintea/lib/plot.ts';
import { sampleDate, sampleHistory, sampleStart } from '../apps/mintea/lib/sample.ts';
import * as savingsRates from '../apps/mintea/components/reports/savingsRatePresentation.ts';
import * as modalRouteFocus from '../apps/mintea/lib/modalRouteFocus.ts';
import * as todayBalanceStatus from '../apps/mintea/lib/todayBalanceStatus.ts';
import * as deadlines from '../apps/mintea/lib/requestDeadline.ts';
import siteUrl from '../apps/mintea/lib/siteUrl.js';
import { focusNativeSetting } from '../apps/mintea/components/settings/nativeSettingsFocus.ts';
import { reviewRemovedAccountsCommand, searchWorkspaceCommands } from '../apps/mintea/lib/workspaceCommands.ts';
import { simplefinAccessLabel, simplefinImportHref } from '../apps/mintea/lib/bankConnectionNavigation.ts';
import { allowsSimplefinActivity } from '../apps/mintea/lib/simplefin.ts';

const account = (id, extra = {}) => ({ id, name: id, currency: 'USD', include_in_net_worth: true, is_asset: true, type: 'depository', ...extra });
const pass = ({ children }) => children;
const empty = () => null;

function loadOverview(file, modules, globals = {}) {
  const source = readFileSync(new URL(`../apps/mintea/components/overview/${file}`, import.meta.url), 'utf8');
  const compiled = ts.transpileModule(source, {
    fileName: file, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  }).outputText;
  const require = createRequire(import.meta.url);
  const exports = {};
  if (file === 'MonthlyCards.tsx' || file === 'PrivateOverview.tsx') {
    modules['../../lib/theme'] = { palette, ...modules['../../lib/theme'] };
  }
  if (file === 'TrendPanel.tsx') {
    modules['../accounts/FittedAccountBalance'] ??= { FittedAccountBalance: modules['../ui'].Money };
    modules['../../lib/useMotionAllowed'] ??= loadMotionHook({ react: require('react'), ...modules });
    modules['../../lib/overviewLayout'] = overviewLayout;
    modules['./MonthlyCards'] ??= { LeafContours: ({ quiet }) => quiet ? '[quiet leaf]' : null };
  }
  if (file === 'Welcome.tsx') {
    modules['react-native'] = { Pressable: pass, ...modules['react-native'] };
    modules['../ui'] = { DecorativeIcon: empty, ...modules['../ui'] };
    modules['../family/FamilyInvitationFirst'] ??= { FamilyInvitationFirst: empty };
    modules['../../lib/theme'] ??= { useTheme: () => ({ colors: {} }) };
  }
  if (file === 'Activity.tsx') {
    modules['../ActivityGlyph'] ??= { OverviewActivityGlyph: empty };
  }
  new Function('require', 'exports', ...Object.keys(globals), compiled)(
    (id) => modules[id] ?? require(id), exports, ...Object.values(globals),
  );
  return exports;
}

const removalQueries = loadOverview('../../lib/recentManualAccountRemovals.ts', {
  '@tanstack/react-query': { infiniteQueryOptions: (options) => options }, '@mintea/core': {},
});
const spendingDisplay = loadOverview('../reports/spendingDisplay.ts', { '@mintea/core': { formatMoney } });

test('balance cards and chart groups disambiguate accounts and keep the exact detail opener and history targets', () => {
  const viewerId = 'owner';
  const householdId = 'house';
  const accounts = ['a', 'b'].map((id) => account(id, { owner_user_id: viewerId, household_id: householdId,
    name: 'Maple Checking', is_manual: true, current_balance_cents: id === 'a' ? 152010 : 65000 }));
  const { labels } = accountDisambiguation.activityAccountCatalog(accounts, { viewerId, householdId });
  const first = { date: '2026-12-10' };
  const last = { date: '2026-12-22', coverage: { eligibleAccounts: 2 } };
  const scope = { viewerId, householdId, first, last, metric: 'netWorth', currency: 'USD' };
  const record = (account, changeCents) => ({ id: account.id, name: account.name, asset: true,
    start: changeCents === null ? null : { ...first, cents: 130000 },
    end: { ...last, cents: account.current_balance_cents }, changeCents });
  const accountRows = [];
  const balancesHeading = { textContent: 'Account balances' };
  const targets = new Map();
  const opened = [];
  const modules = {
    react: { ...createRequire(import.meta.url)('react'), useState: (initial) => [initial === false ? true : initial, empty] },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass,
      Pressable: (props) => {
        if (props.accessibilityLabel) targets.set(props.accessibilityLabel, props);
        else accountRows.push(props);
        return props.children;
      } },
    '@tanstack/react-query': { useQuery: () => ({ data: {
      comparable: [record(accounts[0], 22010)], newBalances: [record(accounts[1], null)], missing: [],
      changeCents: 22010, newBalanceCents: 65000,
    } }) },
    '@mintea/core': { formatMoney, formatFullDate, formatShortDate, accountDisplayBalance: (entry) => ({ cents: entry.current_balance_cents }),
      reportCurrencyCode: (currency) => currency },
    'expo-router': { useRouter: () => ({ push: empty }) },
    '@expo/vector-icons/Ionicons': { default: empty, __esModule: true },
    '../../lib/auth': { useClient: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/routeModal': { useRouteModal: () => (href, opener, fallback) => opened.push({ href, opener, fallback }) },
    '../ui': { Card: pass, Money: empty, DecorativeIcon: empty }, '../SpendingTransactions': {}, '../reports/spendingDisplay': spendingDisplay,
    './Activity': { SectionTop: ({ heading }) => { heading.current = balancesHeading; return null; } },
  };
  const { BalanceChanges } = loadOverview('BalanceChanges.tsx', modules);
  const { AccountBalances } = loadOverview('OverviewDetails.tsx', modules);
  const card = renderToStaticMarkup(createElement(AccountBalances, { accounts, labels, currency: 'USD' }));
  assert.match(card, /Maple Checking · Account 1.*Maple Checking · Account 2/);
  const accountOpener = { textContent: 'Maple Checking · Account 2' };
  assert.match(accountRows[1].className, /focus-visible:ring-2/);
  accountRows[1].onPress({ currentTarget: accountOpener });
  const accountDetail = opened.pop();
  assert.deepEqual(accountDetail.href, { pathname: '/account/[id]', params: { id: accounts[1].id } });
  assert.equal(accountDetail.opener, accountOpener);
  assert.equal(accountDetail.fallback(), balancesHeading);
  const evidence = renderToStaticMarkup(createElement(BalanceChanges, { accounts, labels, scope, chartVersion: 1, refresh: empty }));
  assert.match(evidence, /Same accounts.*Maple Checking · Account 1.*New to this chart.*Maple Checking · Account 2/);
  for (const [index, entry] of accounts.entries()) {
    const text = [...targets.keys()].find((key) => key?.startsWith('Maple Checking · Account ' + (index + 1)));
    assert.match(text, index ? /No opening balance/ : /Change \+\$220\.10/);
    targets.get(text).onPress({ currentTarget: {} });
    assert.deepEqual(opened.pop().href, { pathname: '/account/history', params: { id: entry.id, from: first.date, to: last.date } });
  }
  assert.doesNotMatch(renderToStaticMarkup(createElement(AccountBalances, { accounts, labels, stale: true, currency: 'USD' })), /Maple/);
});

test('Overview identifies offset spending and opens its posted expense and credit', () => {
  const name = 'Community garden annual maintenance and supplies';
  const category = { id: 'garden', name };
  const purchase = { id: 'purchase', category, amount_cents: -12525 };
  const refund = { id: 'refund', category, amount_cents: 12525 };
  const rows = reports.breakdownByCategory([purchase, refund], new Map()).rows;
  const buttons = new Map();
  const texts = new Map();
  let open = null;
  let evidence;
  let reportOpened = false;
  const { TopSpending } = loadOverview('OverviewDetails.tsx', {
    react: { useRef: (current) => ({ current }), useState: () => [open, (next) => { open = next; }] },
    'react-native': {
      View: ({ children, className }) => createElement('div', { className }, children),
      Text: (props) => {
        texts.set(props.children, props);
        return createElement('span', null, props.children);
      },
      Pressable: (props) => {
        buttons.set(props.accessibilityLabel ?? props.accessibilityHint, props);
        return createElement('button', { 'aria-expanded': props['aria-expanded'] }, props.children);
      },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': {},
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/routeModal': {},
    './Activity': { SectionTop: empty },
    '../ui': { Card: pass },
    '../reports/spendingDisplay': spendingDisplay,
    '../SpendingTransactions': { SpendingTransactions: (props) => { evidence = props; return 'Posted entries'; } },
  });
  const render = (entries) => {
    evidence = undefined;
    buttons.clear();
    texts.clear();
    return renderToStaticMarkup(createElement(TopSpending, {
      rows: entries, currency: 'CAD', month: 'December', overviewHeading: { current: null },
      onReport: () => { reportOpened = true; },
    }));
  };
  assert.match(render([]), /No posted expenses or credits in December yet/);
  const offsetOnly = render(rows);
  assert.match(offsetOnly, /No categories with net spending in December.*Community garden annual maintenance and supplies.*CA\$0\.00.*Offset by credits/);
  assert.doesNotMatch(offsetOnly, /No posted expenses|Share of positive net spending|Other categories/);
  assert.equal(texts.get(name).numberOfLines, undefined);
  assert.match(offsetOnly, /flex-row flex-wrap items-center justify-between/);
  const buttonName = `${name}, CA$0.00, Offset by credits`;
  assert.deepEqual(buttons.get(buttonName).accessibilityState, { expanded: false });
  buttons.get(buttonName).onPress();
  assert.match(render(rows), /aria-expanded="true".*Posted entries/);
  assert.deepEqual(evidence.transactions, [purchase, refund]);
  assert.equal(evidence.currency, 'CAD');
  assert.equal(evidence.showContext, true);
  buttons.get(buttonName).onPress();
  assert.doesNotMatch(render(rows), /Posted entries/);

  const secondOffset = { ...rows[0], id: 'other-offset', label: 'Other offset' };
  const credit = { ...rows[0], id: 'credit', label: 'Travel', amountCents: -500 };
  const expense = { ...rows[0], id: 'expense', label: 'Groceries', amountCents: 6000, share: 1 };
  const mixed = render([expense, ...rows, secondOffset, credit]);
  assert.match(mixed, /Share of positive net spending.*Groceries.*100%.*Travel.*\+CA\$5\.00.*Net credit.*Offset by credits.*Other categories/);
  assert.doesNotMatch(mixed, /Other offset/);
  buttons.get('Opens the spending breakdown in Reports').onPress();
  assert.equal(reportOpened, true);
  assert.match(render([{ ...expense, amountCents: NaN }, ...rows]), /category totals are out of range/);
  assert.equal(buttons.size, 0);
});

test('Top spending returns to live evidence or a heading after an edit removes the transaction row', async (t) => {
  const { root, visibleNodes } = mountDomFixture(t);
  const presses = new Map();
  const opened = [];
  const open = () => (href, opener, fallback) => opened.push({ href, opener, fallback });
  const native = {
    Platform: { OS: 'web' }, View: ({ children }) => createElement('div', null, children),
    Text: ({ accessibilityRole, ref, tabIndex, children }) =>
      createElement(accessibilityRole === 'header' ? 'h2' : 'span', { ref, tabIndex }, children),
    Pressable: ({ accessibilityLabel, onPress, ref, children }) => {
      presses.set(accessibilityLabel, onPress);
      return createElement('button', { ref, 'aria-label': accessibilityLabel }, children);
    },
  };
  const modules = {
    'react-native': native, '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { formatMoney, formatFullDate, formatShortDate },
    '../lib/accountDisambiguation': {}, '../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Card: pass, Money: empty }, './ui': { Money: empty },
  };
  const { SpendingTransactions } = loadOverview('../SpendingTransactions.tsx', {
    ...modules, '../lib/routeModal': { useRouteModal: open },
  });
  const { TopSpending } = loadOverview('OverviewDetails.tsx', {
    ...modules, '../../lib/theme': modules['../lib/theme'], '../../lib/routeModal': {},
    '../reports/spendingDisplay': spendingDisplay, '../SpendingTransactions': { SpendingTransactions },
    './Activity': loadOverview('Activity.tsx', modules),
  });
  const category = { id: 'groceries', name: 'Groceries' };
  const purchase = { id: 'produce', amount_cents: -1000, date: '2026-12-20', description: 'Produce', category };
  const latest = { ...purchase, id: 'bread', date: '2026-12-22', description: 'Bread' };
  const overviewHeading = { current: null };
  const render = (transactions) => act(() => root.render(createElement('section', null,
    createElement('h1', { ref: overviewHeading, tabIndex: -1 }, 'Overview'),
    transactions && createElement(TopSpending, {
      rows: reports.breakdownByCategory(transactions, new Map()).rows, currency: 'USD', month: 'December',
      onReport: empty, overviewHeading,
    }),
  )));
  const action = (prefix) => visibleNodes().find(node => node.getAttribute('aria-label')?.startsWith(prefix));

  await render([latest, purchase]);
  const heading = visibleNodes().find(node => node.tagName === 'H2');
  assert.equal(heading.getAttribute('tabindex'), '-1');
  await act(() => presses.get(action('Groceries,').getAttribute('aria-label'))());
  const opener = action('View Bread');
  presses.get(opener.getAttribute('aria-label'))({ currentTarget: opener });
  const detail = opened.at(-1);
  assert.deepEqual(detail.href, { pathname: '/transaction/[id]', params: { id: latest.id } });
  assert.equal(detail.opener, opener);

  await render([purchase]);
  assert.equal(action('View Bread'), undefined);
  assert.equal(detail.fallback(), action('View Produce'));
  await render([]);
  assert.equal(action('View Produce'), undefined);
  assert.equal(visibleNodes().find(node => node.tagName === 'H2'), heading);
  assert.equal(detail.fallback(), heading);
  await render(null);
  assert.equal(detail.fallback(), overviewHeading.current);
});

test('the Overview editor names the web dialog, focuses its heading on every platform and tracks its opener', () => {
  for (const os of ['web', 'ios', 'android']) {
    const slots = [{ key: overviewLayout.overviewStorageKey('reader'), layout: overviewLayout.DEFAULT_OVERVIEW }];
    let slot = 0;
    let attached;
    let scroll;
    let fallback;
    let section;
    let frame;
    const returnSection = { current: null };
    const focus = [];
    const title = { focus: () => focus.push('web heading') };
    const { useOverviewLayout } = loadOverview('OverviewLayoutEditor.tsx', {
      react: {
        useEffect() {}, useLayoutEffect() {}, useId: () => 'overview-editor-heading', useRef: (initial) => ({ current: initial }),
        useState(initial) {
          const index = slot++;
          slots[index] ??= initial;
          return [slots[index], (value) => { slots[index] = value; }];
        },
      },
      'react-native': {
        Platform: { OS: os }, View: pass,
        Pressable: ({ accessibilityLabel, children }) => createElement('button', { 'aria-label': accessibilityLabel }, children),
        ScrollView: (props) => { scroll = props; return props.children; },
        AccessibilityInfo: { sendAccessibilityEvent: (target, event) => focus.push([target, event]) },
        Text: ({ children, nativeID, ref, tabIndex }) => {
          if (!nativeID) return children;
          ref.current = title;
          return createElement('h2', { id: nativeID, tabIndex }, children);
        },
      },
      '@react-native-async-storage/async-storage': {},
      '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
      '../DialogFocusReturn': { DialogFocusReturn: (props) => { ({ fallback, section } = props); return null; } },
      '../PickerModal': { PickerBackdrop: empty, PickerModal: (props) => { attached = props; return props.children; } },
      '../../lib/theme': { useTheme: () => ({ colors: {} }) },
      '../../lib/overviewLayout': overviewLayout,
      '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: () => undefined }) },
      '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
      '../ui': { Button: empty, IconButton: empty },
    }, { requestAnimationFrame: (callback) => { frame = callback; } });
    const read = () => { slot = 0; return useOverviewLayout('reader', returnSection); };
    assert.equal(read().editor, null);
    read().edit();
    const { editor, trigger } = read();
    const html = renderToStaticMarkup(editor);
    assert.equal(fallback, trigger);
    assert.equal(section, returnSection);
    assert.equal(attached['aria-labelledby'], os === 'web' ? 'overview-editor-heading' : undefined);
    assert.match(html, /<h2 id="overview-editor-heading"(?: tabindex="-1")?>Edit overview<\/h2>/i);
    assert.notEqual(scroll.showsVerticalScrollIndicator, false);
    assert.match(html, /Find hidden cards at the end of the list/);
    assert.match(html, /<button aria-label="Hide Balance chart">Hide<\/button>/);
    assert.match(html, /Hidden cards.*<button aria-label="Show Account balances">Show<\/button>/);
    attached.onShow();
    frame();
    assert.deepEqual(focus, os === 'web' ? ['web heading'] : [[title, 'focus']]);
    attached.onRequestClose();
    assert.equal(read().editor, null);
  }
});

test('the Overview editor retains focus during reordering and saves hiding and restoring cards', async () => {
  for (const motion of [true, false]) {
    const slots = [];
    const effectQueue = [];
    const layouts = [];
    const returnSection = { current: null };
    let cursor, top;
    const buttons = new Map();
    const saved = [];
    const animations = [];
    const document = { visibilityState: 'visible', body: {}, activeElement: null };
    const react = {
      useId() { return 'overview-title'; },
      useCallback: (callback) => callback,
      useState(initial) {
        const slot = cursor++;
        if (!(slot in slots)) slots[slot] = initial;
        return [slots[slot], (value) => { slots[slot] = value; }];
      },
      useRef(initial) {
        const slot = cursor++;
        return slots[slot] ??= { current: initial };
      },
      useEffect(fn) { effectQueue.push(fn); },
      useLayoutEffect(fn, deps) {
        const slot = cursor++;
        const prev = slots[slot];
        if (prev && prev.deps.every((dep, i) => Object.is(dep, deps[i]))) return;
        layouts.push(() => { prev?.cleanup(); slots[slot] = { deps, cleanup: fn() }; });
      },
    };
    const native = {
      Platform: { OS: 'web' }, Text: pass, ScrollView: pass,
      View({ ref, children }) {
        if (ref) {
          const y = top;
          top += 64;
          ref({ getBoundingClientRect: () => ({ top: y }), animate(keyframes, timing) {
            const item = { keyframes, timing, canceled: false, cancel() { this.canceled = true; } };
            animations.push(item);
            return item;
          } });
        }
        return children;
      },
      Pressable({ ref, accessibilityLabel, disabled, onPress }) {
        buttons.set(accessibilityLabel, { disabled, onPress });
        ref({ focus() {
          assert.equal(disabled, false);
          document.activeElement = accessibilityLabel;
        } });
        return null;
      },
    };
    const inline = loadOverview('../../lib/useInlineFocus.ts', { react, 'react-native': native }, { document });
    const { useOverviewLayout } = loadOverview('OverviewLayoutEditor.tsx', {
      react, 'react-native': native,
      '@react-native-async-storage/async-storage': { getItem: async () => null, setItem: async (key, data) => saved.push([key, JSON.parse(data)]) },
      '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
      '../DialogFocusReturn': { DialogFocusReturn: empty },
      '../PickerModal': { PickerBackdrop: empty, PickerModal: pass },
      '../../lib/theme': { useTheme: () => ({ colors: {} }) },
      '../../lib/overviewLayout': overviewLayout, '../../lib/useInlineFocus': inline,
      '../../lib/useMotionAllowed': { useMotionAllowed: (web) => web && motion },
      '../ui': { Button: ({ label, onPress }) => { buttons.set(label, { onPress }); return null; }, IconButton: empty },
    });
    function render() {
      cursor = top = 0;
      buttons.clear();
      const state = useOverviewLayout('reader', returnSection);
      renderToStaticMarkup(state.editor);
      layouts.splice(0).forEach((run) => run());
      effectQueue.splice(0).forEach((run) => run());
      return state;
    }
    function press(label, expected) {
      const button = buttons.get(label);
      assert.equal(button.disabled, false);
      document.activeElement = label;
      button.onPress();
      document.activeElement = document.body;
      render();
      assert.equal(document.activeElement, expected);
    }
    slots[1] = { key: overviewLayout.overviewStorageKey('reader'), layout: overviewLayout.DEFAULT_OVERVIEW };
    render().edit();
    render();
    press('Move Recent activity up', 'Move Recent activity down');
    assert.equal(buttons.get('Move Recent activity up').disabled, true);
    assert.deepEqual(animations.map((animation) => animation.keyframes[0].transform),
      motion ? ['translateY(64px)', 'translateY(-64px)'] : []);
    press('Move Recent activity down', 'Move Recent activity down');
    assert.ok(animations.slice(0, 2).every(({ canceled }) => canceled));
    press('Move Savings goal down', 'Move Savings goal up');
    press('Hide Savings goal', 'Show Savings goal');
    await buttons.get('Save layout').onPress();
    const hidden = render();
    assert.equal(hidden.editor, null);
    assert.deepEqual(hidden.layout.hidden, ['balances', 'goal']);
    hidden.edit();
    slots.splice(3); // Unmount the closed editor and keep the Overview layout hook.
    render();
    press('Show Savings goal', 'Hide Savings goal');
    await buttons.get('Save layout').onPress();
    assert.deepEqual(saved.map(([key, draft]) => [key, draft.hidden]), [
      [overviewLayout.overviewStorageKey('reader'), ['balances', 'goal']],
      [overviewLayout.overviewStorageKey('reader'), ['balances']],
    ]);
    assert.ok(animations.every(({ canceled }) => canceled));
  }
});

test('Overview cash flow keeps the period cutoff and qualifies outflows above net income', () => {
  const details = loadOverview('../reports/SavingsRateDetails.tsx', {
    'react-native': { Pressable: pass, Text: pass, View: pass },
    '@mintea/core': { formatMoney, formatFullDate }, './savingsRatePresentation': savingsRates,
  });
  const { CashSnapshot } = loadOverview('MonthlyCards.tsx', {
    'react-native': { Pressable: pass, Text: pass, View: pass },
    'react-native-svg': { default: empty, Path: empty }, '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { formatMoney, formatShortDate }, '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/overview': { cashFlowBars }, '../reports/spendingDisplay': {}, '../ui': { Card: pass, Money: empty },
    '../reports/SavingsRateDetails': details, '../reports/savingsRatePresentation': savingsRates,
  });
  const render = (fields, props = {}) => renderToStaticMarkup(createElement(CashSnapshot, {
    month: 'December', currency: 'USD', variant: 'overview', range: { start: '2026-12-01', end: '2026-12-22' },
    report: { countedTransactions: 2, spendingCents: 200, netCents: -200, incomeCents: 0, savingsRate: null, ...fields },
    ...props,
  }));
  assert.match(render({}), /Posted entries2/);
  assert.doesNotMatch(render({}), /Savings rate/);
  assert.match(render({ incomeCents: 400, netCents: 200, savingsRate: 0.5 }), /Savings rate50%/);
  assert.doesNotMatch(render({ countedTransactions: 0 }), /Posted entries|Savings rate/);
  const smallIncome = { incomeCents: 113, spendingCents: 9299, netCents: -9186, savingsRate: -9186 / 113 };
  const snapshot = render(smallIncome);
  assert.match(snapshot, /-\$91\.86.*Posted net cash flow through Dec 22.*Net income.*Net spending.*Show savings rate/);
  assert.doesNotMatch(snapshot, /8,129\.2%/);
  assert.doesNotMatch(render(smallIncome, { savingsInReview: true }), /Show savings rate|Net outflow exceeded/);
  assert.match(render({ incomeCents: -113 }), /Net income reversals/);
});

test('hidden Overview summarizes only chosen cards in order and the active currency without exposing values or names', () => {
  let reveal;
  const { PrivateOverview } = loadOverview('PrivateOverview.tsx', {
    'react-native': { Text: pass, View: pass, Pressable: ({ children, onPress }) => { reveal = onPress; return children; } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty }, '../ui': { Card: pass, IconBadge: empty }, './MonthlyCards': { LeafContours: empty },
  });
  let clicks = 0;
  const props = {
    visible: ['trend', 'cash', 'bills', 'goal', 'budget', 'activity', 'balances'], month: 'December', currency: 'USD',
    budget: { basis: 'flexible', remainingCents: 483209 }, cash: { countedTransactions: 125, netCents: -23456 },
    bills: { tracked: true, estimated: true, name: 'Private example' }, width: 1000, reveal: () => { clicks++; },
  };
  const render = (more = {}) => renderToStaticMarkup(createElement(PrivateOverview, { ...props, ...more }));
  const page = render();
  assert.match(page, /Details hidden.*Other pages still show your details.*Show details/);
  assert.match(page, /December cash flow · USD.*Net outflow.*Scheduled and estimated.*December budget.*Flexible room left/);
  assert.doesNotMatch(page, /Private example|125|483|234|\$|%|[0-9][,.][0-9]/);
  reveal();
  assert.equal(clicks, 1);
  const foreign = render({ currency: 'CAD', width: 288, bills: 'checking', cash: 'unavailable' });
  assert.match(foreign, /cash flow · CAD.*Unavailable.*Checking/);
  assert.doesNotMatch(foreign, /budget|Net outflow|payments|USD/);
  assert.doesNotMatch(render({ visible: ['trend', 'spending', 'activity'] }), /December|budget|Bills|cash flow/);
  assert.match(render({ budget: { basis: 'cap', remainingCents: 0 }, cash: { countedTransactions: 0, netCents: 0 },
    bills: { tracked: false, estimated: false } }), /No posted activity.*No payments expected.*At the cap/);
  assert.match(render({ budget: { basis: 'category', remainingCents: -10 }, cash: { countedTransactions: 1, netCents: 0 },
    bills: { tracked: false, estimated: true } }), /Breaking even.*Estimated payments.*Over planned limits/);
  const unsafe = render({ budget: 'unavailable', cash: { countedTransactions: 1, netCents: Number.MAX_SAFE_INTEGER + 1 },
    bills: 'unavailable' });
  assert.equal(unsafe.match(/Unavailable/g).length, 3);
  assert.doesNotMatch(unsafe, /No payments|No posted|room left|Net inflow/);
});

test('Overview chart caches distinguish viewers, household membership, and eligible account scope', () => {
  const cash = account('cash');
  const debt = account('debt', { is_asset: false, type: 'credit' });
  const key = overviewHistoryScope('reader', 'home', [debt, cash]);
  assert.deepEqual(overviewHistoryScope('reader', 'home', [cash, debt]), key);
  assert.notDeepEqual(overviewHistoryScope('partner', 'home', [debt, cash]), key);
  assert.notDeepEqual(overviewHistoryScope('reader', 'former-home', [debt, cash]), key);
  assert.notDeepEqual(overviewHistoryScope('reader', 'home', [cash]), key);
  assert.notDeepEqual(overviewHistoryScope('reader', 'home', [cash, { ...debt, include_in_net_worth: false }]), key);
  assert.notDeepEqual(overviewHistoryScope('reader', 'home', [cash, { ...debt, currency: 'CAD' }]), key);
});

test('review actions use only a verified count and preserve an open-ended page count', () => {
  assert.equal(overviewReviewAction({ verified: false, count: 1, hasMore: false }), null);
  assert.equal(overviewReviewAction({ verified: true, count: 0, hasMore: false }), null);
  assert.deepEqual(overviewReviewAction({ verified: true, count: 20, hasMore: true }), { count: 20, more: true });
});

test('the action strip keeps each action once and sends the review count to the queue', () => {
  const actions = new Map();
  const clicked = [];
  const modules = {
    'react-native': { View: pass, Text: pass, Pressable: ({ children, accessibilityHint, accessibilityLabel, onPress }) => {
      actions.set(accessibilityLabel, onPress);
      if (accessibilityHint) actions.set(accessibilityHint, onPress);
      return children;
    } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: () => null },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: ({ label, onPress }) => { actions.set(label, onPress); return label; } },
  };
  const { OverviewActions } = loadOverview('OverviewActions.tsx', modules);
  const props = { width: 920, fontScale: 1, add: () => clicked.push('add'), weekly: () => clicked.push('weekly'), queue: () => clicked.push('queue'),
    retry: () => clicked.push('retry'), issue: null };
  const review = { count: 1, more: true };
  const markup = renderToStaticMarkup(createElement(OverviewActions, { ...props, review }));
  assert.equal(markup.match(/Add transaction/g).length, 1);
  assert.equal(markup.match(/Weekly review/g).length, 1);
  assert.match(markup, /1\+ transactions to review/);
  actions.get('Opens transactions marked for review')();
  assert.deepEqual(clicked, ['queue']);
  actions.clear();
  const offline = renderToStaticMarkup(createElement(OverviewActions, { ...props, review: null, issue: 'Review count unavailable.' }));
  assert.doesNotMatch(offline, /transactions to review/);
  actions.get('Check review queue')();
  assert.deepEqual(clicked, ['queue', 'retry']);
  for (const width of [288, 344, 512]) {
    actions.clear();
    clicked.length = 0;
    const phone = renderToStaticMarkup(createElement(OverviewActions, { ...props, review, width }));
    assert.match(phone, /Add transactionWeekly reviewActivity · 1\+/);
    actions.get('Add transaction')();
    actions.get('Weekly review')();
    actions.get('Activity, 1+ transactions to review')();
    assert.deepEqual(clicked, ['add', 'weekly', 'queue']);
  }
  const largeText = renderToStaticMarkup(createElement(OverviewActions, {
    ...props, review: { count: 1, more: false }, width: 380, fontScale: 2,
  }));
  assert.match(largeText, /Add transactionWeekly review1 transaction to review/);
  const firstRun = renderToStaticMarkup(createElement(OverviewActions, {
    ...props, review: null, firstTransaction: true, width: 280,
  }));
  assert.match(firstRun, /Add your first transaction/);
  actions.get('Add your first transaction')();
  assert.equal(clicked.at(-1), 'add');
  for (const width of [288, 920]) {
    actions.clear();
    const setup = renderToStaticMarkup(createElement(OverviewActions, { ...props, needsAccount: true, width }));
    assert.match(setup, /Add (?:manual )?account/);
    assert.doesNotMatch(setup, /Add transaction/);
    actions.get('Add account')();
    assert.equal(clicked.at(-1), 'add');
  }
});

test('compact Overview assigns definite widths to every action and stacks at large text sizes', () => {
  const rows = [];
  const buttons = [];
  const labels = [];
  const { OverviewActions } = loadOverview('OverviewActions.tsx', {
    'react-native': {
      View: (props) => { rows.push(props); return props.children; },
      Text: (props) => { labels.push(props); return props.children; },
      Pressable: (props) => { buttons.push(props); return props.children; },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: empty },
  });
  const review = { count: 3, more: false };
  const render = (width, fontScale = 1, badge = review) => {
    rows.length = 0;
    buttons.length = 0;
    labels.length = 0;
    return renderToStaticMarkup(createElement(OverviewActions, { review: badge, width, fontScale,
      add() {}, weekly() {}, queue() {}, issue: null, retry() {} }));
  };
  for (const [width, fontScale, expected] of [
    [288, 1, [70, 89, 113]], [384, 1, [95, 121, 152]], [384, 1.4, [95, 121, 152]],
  ]) {
    const markup = render(width, fontScale);
    assert.match(markup, /Add transactionWeekly reviewActivity · 3/);
    assert.deepEqual(buttons.map(({ style }) => style.width), expected);
    const weekly = labels.find(({ children }) => children === 'Weekly review');
    assert.match(weekly.className, /text-xs/);
    assert.equal(weekly.style.width, Math.ceil(74 * fontScale));
    assert.ok(weekly.style.width + (width / fontScale >= 366 ? 32 : 10) <= expected[1]);
    assert.equal(expected.reduce((sum, size) => sum + size, 0) + 2 * rows[1].style.columnGap, width);
    assert.doesNotMatch(rows[1].className, /flex-wrap/);
    assert.ok(buttons.every(({ className }) => className.includes('min-h-11')));
  }
  render(288, 1, null);
  assert.deepEqual(buttons.map(({ style }) => style.width), [123, 157]);
  render(389, 1, null);
  assert.equal(labels.find(({ children }) => children === 'Weekly review').style, undefined);
  render(389, 1);
  assert.equal(labels.find(({ children }) => children === 'Weekly review').style.width, 74);

  assert.match(render(384, 2), /Add transactionWeekly review3 transactions to review/);
  assert.doesNotMatch(rows[1].className, /flex-row/);
  assert.ok(buttons.every(({ style }) => style === undefined));
  assert.match(render(740), /Add transactionWeekly review3 transactions to review/);
  assert.match(rows[1].className, /flex-row flex-wrap/);
  assert.ok(buttons.every(({ style }) => style === undefined));
});

test('the compact toolbar shares a row with Overview controls and gives longer labels room to reflow', () => {
  const buttons = new Map();
  const { OverviewActions } = loadOverview('OverviewActions.tsx', {
    'react-native': {
      View: ({ children, className }) => createElement('div', { className }, children), Text: pass,
      Pressable: (props) => {
        buttons.set(props.accessibilityLabel, props);
        return createElement('button', { 'aria-label': props.accessibilityLabel }, props.children);
      },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: empty },
  });
  const clicks = [];
  const render = (width, options = {}) => renderToStaticMarkup(createElement(OverviewActions, {
    controls: createElement('div', { 'data-tools': true }), width, fontScale: 1,
    add: () => clicks.push('add'), weekly: () => clicks.push('week'), review: null,
    queue: () => clicks.push('queue'), issue: null, retry() {}, ...options,
  }));
  for (const width of [288, 328, 343, 358, 384, 398]) {
    const html = render(width);
    assert.match(html, /justify-between gap-\[8px\].*>Add transaction<\/button>.*>Weekly review<\/button><\/div><div data-tools="true"/);
    const add = buttons.get('Add transaction');
    const weekly = buttons.get('Weekly review');
    assert.ok([add, weekly].every(({ className }) => className.includes('min-h-[44px]')));
    assert.ok(weekly.style.width >= 60);
    const text = weekly.children[1].props;
    assert.equal(text.children, 'Weekly review');
    assert.match(text.className, /text-xs/);
    assert.equal(text.style?.width, weekly.style.width - 10, 'the text fills the space inside the border and padding');
    assert.ok(add.style.width >= 76);
    assert.equal(add.children[1].props.children, 'Add transaction');
    assert.equal(Boolean(add.children[0]), width >= 379);
    assert.ok(add.style.width + weekly.style.width + 3 * 44 + 2 * 4 + 4 + 8 <= width);
  }
  buttons.get('Add transaction').onPress();
  buttons.get('Weekly review').onPress();
  const review = render(288, { review: { count: 2, more: false } });
  assert.match(review, /data-tools="true".*<button aria-label="2 transactions to review"/);
  buttons.get('2 transactions to review').onPress();
  assert.deepEqual(clicks, ['add', 'week', 'queue']);

  // After switching accounts on Android the review queue may arrive late.
  // Neither state should leave the label to the native intrinsic measurement.
  for (const badge of [null, { count: 3, more: false }, null]) {
    render(384, { review: badge, fontScale: 1.25 });
    const weekly = buttons.get('Weekly review');
    assert.equal(weekly.style.width, 75);
    assert.equal(weekly.children[1].props.style?.width, 65);
  }
  const large = render(328, { fontScale: 1.8 });
  assert.doesNotMatch(large, /justify-between/);
  assert.match(large, />Add transaction<\/button>.*>Weekly review<\/button><\/div><div data-tools="true"/);
  assert.doesNotMatch(render(272), /justify-between/);
  const first = render(328, { firstTransaction: true });
  assert.doesNotMatch(first, /justify-between/);
  assert.match(first, />Add your first transaction<\/button>/);
  const manual = render(328, { needsAccount: true });
  assert.doesNotMatch(manual, /justify-between/);
  assert.match(manual, /aria-label="Add account">Add account<\/button>/);
});

test('phone quick actions keep their visible names and tap targets when the row wraps', () => {
  const rows = [];
  const buttons = new Map();
  const invoked = [];
  const { OverviewActions } = loadOverview('OverviewActions.tsx', {
    'react-native': {
      View: (props) => { rows.push(props); return props.children; },
      Text: (props) => { assert.equal(props.numberOfLines, undefined); return props.children; },
      Pressable: (props) => { buttons.set(props.accessibilityLabel, props); return props.children; },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: empty },
  });
  const render = (width, fontScale, options = {}) => {
    rows.length = 0;
    buttons.clear();
    return renderToStaticMarkup(createElement(OverviewActions, {
      phoneToolbar: true, controls: 'Privacy Options', width, fontScale,
      add: () => invoked.push('add'), weekly: () => invoked.push('weekly'), queue: () => invoked.push('queue'),
      issue: null, retry() {}, review: { count: 3, more: true }, ...options,
    }));
  };
  for (const [width, scale] of [[288, 1], [358, 1], [528, 1], [288, 2], [358, 2]]) {
    for (const review of [null, { count: 3, more: true }]) {
      const html = render(width, scale, { review, weeklyInToolbar: false, billsShortcut: true, controls: 'Bills Privacy Options' });
      assert.equal(html, `Add transaction${review ? '3+ to review' : ''}Bills Privacy Options`);
      const row = rows.find(({ accessibilityLabel }) => accessibilityLabel === 'Quick actions');
      assert.match(row.className, /flex-row flex-wrap.*gap-1.5/);
      assert.equal(row.children.filter(Boolean).length, review ? 3 : 2);
      assert.deepEqual([...buttons.keys()], review ? ['Add transaction', '3+ to review in Activity'] : ['Add transaction']);
      const add = buttons.get('Add transaction');
      assert.match(add.className, /max-w-full shrink-0.*grow/);
      assert.equal(add.className.includes('basis-full'), !!review && width / scale < 330);
      assert.equal(add.className.includes('basis-24'), !!review && width / scale >= 330 && width / scale < 414);
      assert.match(add.children[1].props.className, /overflow-wrap:anywhere.*web:!leading-5/);
      assert.ok([...buttons.values()].every(({ className, style }) => style === undefined &&
        /min-h-\[44px\] min-w-\[44px\].*android:min-h-\[48px\] android:min-w-\[48px\] /.test(className)));
      if (review) assert.equal(buttons.get('3+ to review in Activity').accessibilityHint, 'Opens transactions marked for review');
    }
  }
  for (const [options, name] of [
    [{ firstTransaction: true }, 'Add your first transaction'],
    [{ needsAccount: true }, 'Add account'],
    [{ needsAccount: true, reviewHiddenAccounts: true }, 'Review accounts'],
  ]) {
    assert.equal(render(288, 2, { ...options, review: null, weeklyInToolbar: false }), `${name}Privacy Options`);
    assert.deepEqual([...buttons.keys()], [name]);
  }
  const landscape = render(611, 1, { billsShortcut: true, controls: 'Bills Privacy Options', weeklyInToolbar: true });
  assert.equal(landscape, 'Add transaction3+ to reviewWeekly reviewBills Privacy Options');
  assert.equal(buttons.get('Add transaction').children[0].props.name, 'add');
  for (const button of buttons.values()) button.onPress();
  assert.deepEqual(invoked, ['add', 'queue', 'weekly']);
});

test('Overview and Accounts include file import on first use and remember each opener', () => {
  const actions = new Map();
  const manual = { current: {} };
  const property = { current: {} };
  const csv = { current: {} };
  const next = { current: {} };
  const routes = [];
  let refIndex = 0;
  let width = 0;
  let fontScale = 1;
  let webTextScale = 1;
  let layout;
  let measureWebText;
  const choices = new Map();
  const glyphs = [];
  let compactBank;
  let outsideEdges;
  const platform = { OS: 'web' };
  const { Welcome } = loadOverview('Welcome.tsx', {
    react: { useId, useRef: () => [manual, property, csv][refIndex++], useState: (initial) => initial === 0
      ? [width, (value) => { width = value; }] : [webTextScale, (value) => { webTextScale = value; }] },
    'expo-router': { useRouter: () => ({ navigate: (route) => routes.push(route) }),
      useNavigation: () => ({ navigate: (route) => routes.push(route) }) },
    'react-native': {
      Platform: platform, useWindowDimensions: () => ({ width: 320, fontScale }),
      Text: ({ children, 'aria-level': level }) => createElement(level ? 'h' + level : 'span', null, children),
      Pressable: (props) => {
        choices.set(props.accessibilityLabel, props);
        actions.set(props.accessibilityLabel, props.onPress);
        return props.children;
      },
      View: ({ children, onLayout, 'aria-hidden': hidden }) => {
        if (onLayout && hidden) measureWebText = onLayout;
        else if (onLayout) layout = onLayout;
        return children;
      },
    },
    'react-native-safe-area-context': { SafeAreaView: ({ edges, children }) => { outsideEdges = edges; return children; } },
    '../../lib/routeModal': { useRouteModal: () => (...args) => routes.push(args) },
    '../ui': { Button: ({ label, onPress }) => {
      actions.set(label, onPress);
      return label;
    }, Card: pass, Screen: pass, DecorativeIcon: ({ name }) => { glyphs.push(name); return null; } },
    '../PlaidConnectOptions': { PlaidConnectionFeedback: () => 'Bank sync status' },
    './FirstBankAction': { FirstBankAction: ({ householdId, fitContent, setupActions }) => {
      compactBank = fitContent;
      return createElement('div', null, setupActions, `Bank option for ${householdId}`);
    } },
    './WelcomeIllustration': { WelcomeIllustration: () => 'Balance illustration' },
  });
  const render = (page = 'Accounts', firstAccount = true) => {
    refIndex = 0;
    choices.clear();
    glyphs.length = 0;
    return renderToStaticMarkup(createElement(Welcome, { householdId: 'home', page, nextFocus: next, firstAccount },
      page === 'Accounts' ? 'Recently removed account' : undefined));
  };
  for (const page of ['Overview', 'Accounts']) {
    const welcome = render(page);
    assert.ok(welcome.startsWith(`<h1>${page}</h1>`));
    assert.match(welcome, /Bank sync status.*<h2>Add your first account<\/h2>.*Add manual account.*Bank option for home.*Add real estate.*Open Budget/);
    assert.equal(welcome.match(/Add manual account/g).length, 1);
    assert.equal(welcome.match(/Import statements/g)?.length, 1);
    assert.equal(welcome.includes('Recently removed account'), page === 'Accounts');
  }
  assert.deepEqual(outsideEdges, ['left', 'right']);
  for (const os of ['ios', 'android']) {
    platform.OS = os;
    render();
    assert.deepEqual(outsideEdges, ['left']);
  }
  platform.OS = 'web';

  for (const [contentWidth, scale, showArt, sideBySide] of [
    [288, 1, false, false], [288, 2, false, false], [358, 1, false, false], [358, 2, false, false],
    [470, 1, true, false], [540, 1, true, true], [540, 2, false, false], [950, 1, true, true],
  ]) {
    layout({ nativeEvent: { layout: { width: contentWidth } } });
    fontScale = scale;
    const welcome = render();
    assert.equal(welcome.includes('Start with a balance or import your transactions.'), contentWidth / scale < 320);
    assert.equal(welcome.includes('Balance illustration'), showArt);
    assert.equal(compactBank, contentWidth / scale >= 404);
    assert.match(welcome, /Add manual account.*Start with a balance.*Import statements.*Bring in transactions from a file.*Bank option for home.*Add real estate.*Open Budget/);
    assert.deepEqual([...choices.keys()], ['Add manual account', 'Import statements']);
    assert.deepEqual(glyphs.filter((name) => name !== 'chevron-forward'),
      contentWidth / scale >= 260 ? ['wallet-outline', 'document-text-outline'] : []);
    assert.equal(glyphs.includes('chevron-forward'), contentWidth / scale >= 260);
    for (const [label, choice] of choices) {
      assert.equal(choice.accessibilityRole, 'button');
      assert.equal(choice.accessibilityLabel, label);
      if (contentWidth / scale < 260) assert.match(choice.className, /p-\[12px\]/);
      assert.match(choice.className, /min-h-\[44px\].*android:min-h-\[48px\]/);
      assert.match(choice.className, /focus-visible:ring-2.*focus-visible:ring-inset/);
      assert.match(choice.className, /hover:bg-.*active:bg-/);
      assert.equal(choice.className.includes('flex-1 items-start'), sideBySide);
      assert.equal(choice.className.includes('flex-row items-center'), !sideBySide);
    }
  }

  fontScale = 1;
  layout({ nativeEvent: { layout: { width: 540 } } });
  assert.match(render(), /Balance illustration/);
  const returning = render('Accounts', false);
  assert.match(returning, /<h2>Add an account<\/h2>/);
  assert.doesNotMatch(returning, /Balance illustration/);
  measureWebText({ nativeEvent: { layout: { width: 32 } } });
  assert.doesNotMatch(render(), /Balance illustration/);
  assert.equal(compactBank, false);
  assert.match(render(), /Add manual account.*Import statements.*Add real estate/);

  actions.get('Add manual account')();
  actions.get('Add real estate')();
  actions.get('Import statements')();
  const accountSetup = { pathname: '/account/new', params: { recordActivity: '1' } };
  for (const [i, path, control] of [[0, accountSetup, manual], [1, '/account/new-property', property], [2, '/import', csv]]) {
    const [target, opener, fallback] = routes[i];
    assert.deepEqual(target, path);
    assert.equal(opener, control.current);
    assert.equal(fallback(), control.current);
    control.current = null;
    assert.equal(fallback(), next.current);
  }
  actions.get('Open Budget')();
  assert.deepEqual(routes[3], { name: 'budget', params: { fromOverview: undefined }, merge: true });
  render('Overview');
  actions.get('Open Budget')();
  assert.deepEqual(routes[4], { pathname: '/(tabs)/budget', params: { fromOverview: '1' } });
});

test('first-account setup keeps manual and budget actions available while bank access is checked', async (t) => {
  const actions = new Map();
  const routes = [];
  let retries = 0;
  let windowWidth = 320;
  let windowHeight = 640;
  let fontScale = 1;
  const platform = { OS: 'web' };
  const controls = new Map();
  const details = new Map();
  let setupTitle;
  let bankRead = {};
  let bankQuery;
  const requests = [];
  const client = {};
  const sessionScope = {};
  const draftScope = {};
  let openedScope = null;
  let exchangeReview = null;
  const profileDraft = [];
  let draftSlot = 0;
  let phoneField;
  let continued;
  const router = { navigate: (route) => routes.push(route) };
  const bankConnectionsHref = { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } };
  const ui = { Button: (props) => {
    controls.set(props.label, props);
    actions.set(props.label, props.onPress);
    return props.label;
  },
    Card: pass, Screen: pass, IconBadge: empty };
  const Saving = () => createElement('p', { 'aria-live': 'polite' }, 'Saving your bank connection…');
  const checkAvailability = async () => ({ availability: 'available', periodEndsAt: null });
  const usePlaidExchangeReview = () => ({ review: exchangeReview, checkAvailability });
  function LinkAccountButton({ label, beforeLink, bankStatus, description, statementHelp, disabled, phoneNumber }) {
    if (['exchanging', 'recovering'].includes(exchangeReview?.phase)) return createElement('div', null, createElement(Saving), bankStatus);
    if (exchangeReview) return 'Review the interrupted link';
    if (label === 'Continue with this number') continued = { phoneNumber, disabled };
    if (bankStatus !== undefined) return createElement('div', null, beforeLink, bankStatus);
    return createElement('div', null, beforeLink, description, label, statementHelp ? 'Can’t find your bank?' : null);
  }
  const { PlaidConnectOptions } = loadOverview('../PlaidConnectOptions.tsx', {
    react: { ...createRequire(import.meta.url)('react'), useState(initial) {
      const index = draftSlot++;
      if (!(index in profileDraft)) profileDraft[index] = initial;
      return [profileDraft[index], (value) => {
        profileDraft[index] = typeof value === 'function' ? value(profileDraft[index]) : value;
      }];
    } },
    '@mintea/core': { normalizePlaidPhoneNumber },
    'expo-router': { useRouter: () => router, useNavigation: () => router },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, Pressable: ({ children, onPress, ref }) => {
      actions.set(children.props.children, onPress);
      if (ref) ref.current = { focus() {} };
      return children;
    } },
    '../lib/usePlaidConnect': { usePlaidExchangeReview },
    '../lib/bankConnectionNavigation': {},
    '../lib/routeModal': { useRouteModal: () => (route) => routes.push(route) },
    './BankAvailability': { BankAvailability: ({ check, showCheck, renderSetup }) => {
      const available = !!check && showCheck;
      return renderSetup(available, null, () => available);
    } },
    './PlaidLink': { LinkAccountButton },
    './ui': { ...ui, Field: (props) => { phoneField = props; return props.label; } },
  });
  const { FirstBankAction } = loadOverview('FirstBankAction.tsx', {
    react: { useMemo: () => draftScope, useState: () => [openedScope, (next) => { openedScope = next; }] },
    '@tanstack/react-query': { useQuery(options) {
      bankQuery = options;
      return { isFetchedAfterMount: true, refetch: () => { retries++; }, ...bankRead };
    } },
    '@mintea/core': { queryKeys: { plaidItems: ['plaid-items'] }, fetchPlaidItems: (current, signal) => {
      assert.equal(current, client);
      const request = Promise.withResolvers();
      requests.push({ ...request, signal });
      return request.promise;
    } },
    'expo-router': { useRouter: () => router }, 'react-native': { Platform: platform, Text: pass, View: pass },
    '../../lib/auth': { useAuth: () => ({ client, session: { user: { id: 'self' } }, queryViewer: 'self', sessionScope }) },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ status: 'ready', monitor: { lastVerifiedHousehold: () => 'home' } }) },
    '../../lib/bankConnectionNavigation': { bankConnectionsHref, bankConnectionIntent: { clear: empty } },
    '../../lib/requestDeadline': deadlines,
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ request: empty, target: () => empty }) },
    '../../lib/usePlaidConnect': { plaidExchangeReviewBusy: (review) => ['exchanging', 'recovering'].includes(review?.phase),
      usePlaidExchangeReview },
    '../PlaidConnectOptions': { PlaidConnectOptions }, '../PlaidLink': { LinkAccountButton }, '../ui': ui,
    '../PlaidLinkFailure': { PlaidConnectionSaving: Saving },
  });
  let offerInvite = true;
  let currentInviteSession = true;
  let inviteScreenFocused = true;
  const familyFixture = { familyInvitationsOpen: true };
  const { FamilyInvitationFirst } = loadOverview('../family/FamilyInvitationFirst.tsx', {
    '../../lib/familyLaunchScope': familyFixture,
    'expo-router': { useNavigation: () => ({ isFocused: () => inviteScreenFocused }) },
    'react-native': {
      Platform: platform, View: pass,
      Pressable: (props) => { controls.set(props.accessibilityLabel, props); return props.children; },
      Text: ({ children, nativeID }) => { if (nativeID) details.set(nativeID, children); return children; },
    },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({ monitor: {
      getSnapshot: () => ({ recoveryExit: null }), isSoloOwnerWithNoAccounts: (viewer, home) => offerInvite && viewer === 'self' && home === 'home',
    } }) },
    '../../lib/auth': { useAuth: () => ({ queryViewer: 'self', sessionScope, isCurrentSession: () => currentInviteSession }) },
    '../../lib/routeModal': { useRouteModal: () => (route) => routes.push(route) },
  });
  const { Welcome, AccountSetupCard } = loadOverview('Welcome.tsx', {
    'expo-router': { useRouter: () => router, useNavigation: () => router }, 'react-native': {
      Platform: platform, View: pass, useWindowDimensions: () => ({ width: windowWidth, height: windowHeight, fontScale }),
      Pressable: (props) => {
        controls.set(props.accessibilityLabel, props);
        actions.set(props.accessibilityLabel, props.onPress);
        return props.children;
      },
      Text: ({ children, nativeID, className, 'aria-level': level }) => {
        if (nativeID) details.set(nativeID, children);
        if (level === 2) setupTitle = className;
        return children;
      },
    },
    'react-native-safe-area-context': { SafeAreaView: pass },
    '../../lib/routeModal': { useRouteModal: () => (route) => routes.push(route) },
    '../family/FamilyInvitationFirst': { FamilyInvitationFirst },
    '../PlaidConnectOptions': { PlaidConnectionFeedback: empty },
    './FirstBankAction': { FirstBankAction }, './WelcomeIllustration': { WelcomeIllustration: empty }, '../ui': ui,
  });
  const render = (read) => {
    bankRead = read;
    draftSlot = 0;
    continued = undefined;
    actions.clear();
    return renderToStaticMarkup(createElement(Welcome, { householdId: 'home', page: 'Accounts' }, 'Credit center shortcut'));
  };
  const initial = render({ data: [], isFetching: true });
  assert.match(initial, /Add manual account.*Import statements.*Bank linking \(optional\).*Open Budget/);
  assert.doesNotMatch(initial, /Checking bank connections|Connect a bank with Plaid|Use a different Plaid profile/);
  assert.equal(bankQuery.enabled, false);
  actions.get('Bank linking (optional)')();
  assert.match(render({ data: [], isSuccess: true, isFetching: true }), /Add manual account.*Optional bank connection.*Checking bank connections.*Open Budget/);
  assert.equal(bankQuery.enabled, true);
  const failed = render({ data: [], isError: true });
  assert.match(failed, /Add manual account.*Import statements.*Couldn’t check bank connections.*Retry bank connections.*Open Budget/);
  assert.equal(failed.match(/Add manual account/g)?.length, 1);
  assert.equal(failed.match(/Import statements/g)?.length, 1);
  assert.doesNotMatch(failed, /Connect a bank with Plaid|Use a different Plaid profile/);
  actions.get('Retry bank connections')();
  assert.equal(retries, 1);
  actions.get('Add manual account')();
  actions.get('Import statements')();
  actions.get('Open Budget')();
  assert.deepEqual(routes, [{ pathname: '/account/new', params: { recordActivity: '1' } }, '/import',
    { name: 'budget', params: { fromOverview: undefined }, merge: true }]);
  assert.match(render({ isPaused: true }), /Reconnect to check bank connections/);
  const connected = render({ data: [{ household_id: 'home', owner_user_id: 'self' }], isSuccess: true });
  assert.match(connected, /Review bank connections/);
  assert.doesNotMatch(connected, /Connect a bank with Plaid|Use a different Plaid profile/);
  actions.get('Review bank connections')();
  assert.deepEqual(routes.at(-1), bankConnectionsHref);
  assert.doesNotMatch(render({ data: [{ household_id: 'old-home', owner_user_id: 'self' }], isSuccess: true }), /Connect a bank with Plaid/);
  const ready = { data: [], isSuccess: true };
  assert.match(render({ ...ready, isFetchedAfterMount: false }), /Checking bank connections/);
  assert.doesNotMatch(render({ ...ready, isFetchedAfterMount: false }), /Connect a bank with Plaid|Use a different Plaid profile/);
  assert.match(render(ready), /Add manual account.*Approve read-only access to balances and transactions through Plaid and your bank.*You don’t need a separate Plaid account.*Connect a bank with Plaid.*Can’t find your bank\?.*Use a different Plaid profile.*Open Budget/);
  actions.get('Use a different Plaid profile')();
  assert.match(render(ready), /Different Plaid account.*Plaid phone number.*Continue with this number.*Cancel/);
  assert.deepEqual(continued, { phoneNumber: undefined, disabled: true });
  phoneField.onChangeText('202');
  render(ready);
  assert.ok(phoneField.error);
  assert.equal(continued.disabled, true);
  phoneField.onChangeText('(202) 555-0100');
  render(ready);
  assert.deepEqual(continued, { phoneNumber: '+12025550100', disabled: false });
  actions.get('Cancel')();
  assert.doesNotMatch(render(ready), /Different Plaid account|202.*555.*0100/);
  actions.get('Use a different Plaid profile')();
  render(ready);
  assert.equal(phoneField.value, '');
  actions.get('Cancel')();
  assert.match(render({ data: [], isSuccess: true }), /Add your first account.*Import statements.*Credit center shortcut/);
  assert.doesNotMatch(render({ data: [], isSuccess: true }), /Skip for now/);

  for (const phase of ['exchanging', 'recovering']) {
    exchangeReview = { phase };
    for (const [bankRead, stillAvailable] of [
      [{ data: [], isSuccess: true, isFetching: true }, 'Open Budget'],
      [ready, 'Open Budget'],
      [{ isError: true }, 'Retry bank connections'],
      [{ isPaused: true }, 'Retry bank connections'],
      [{ data: [{ household_id: 'home', owner_user_id: 'self' }], isSuccess: true }, 'Review bank connections'],
      [{ data: [{ household_id: 'old-home', owner_user_id: 'self' }], isSuccess: true }, 'Retry bank connections'],
    ]) {
      const saving = render(bankRead);
      assert.match(saving, /aria-live="polite">Saving your bank connection…/);
      assert.doesNotMatch(saving, /Add manual account|Import statements|You can continue without linking a bank|Use a different Plaid profile/);
      assert.equal(actions.has('Add manual account'), false);
      assert.equal(actions.has('Import statements'), false);
      assert.equal(actions.has(stillAvailable), true);
    }
  }
  for (const phase of ['pending', 'unconfirmed', 'saved']) {
    exchangeReview = { phase };
    for (const read of [{ isPaused: true }, { isError: true }, { isFetching: true },
      { isSuccess: true, data: [] }, { isSuccess: true, data: [{ household_id: 'home', owner_user_id: 'self' }] },
      { isSuccess: true, data: [{ household_id: 'old-home', owner_user_id: 'self' }] }]) {
      const interrupted = render(read);
      assert.match(interrupted, /Review the interrupted link.*Open Budget/);
      assert.doesNotMatch(interrupted, /Add manual account|Import statements|Can’t find your bank|Connect a bank with Plaid|Use a different Plaid profile/);
    }
  }
  exchangeReview = null;
  assert.match(render({ isError: true }), /Add manual account.*Import statements/);

  let skipped = 0;
  const renderSetup = (read, recoveryAction) => {
    bankRead = read;
    draftSlot = 0;
    controls.clear();
    details.clear();
    return renderToStaticMarkup(createElement(AccountSetupCard, {
      householdId: 'home', onSkip: () => { skipped++; },
      firstAccount: !recoveryAction, recoveryAction,
    }));
  };
  for (const [width, scale] of [[320, 1], [390, 1], [320, 2], [390, 2]]) {
    windowWidth = width;
    fontScale = scale;
    const phone = renderSetup(ready);
    assert.match(phone, /Account setup.*Add manual accountStart with a balance\..*Import statementsBring in transactions from a file\..*Optional bank connection.*Connect a bank with Plaid/);
    assert.match(phone, /Join a family.*Use your invitation before adding accounts or saving a budget.*Add manual account/);
    const invitation = controls.get('Join a family');
    assert.match(invitation.className, /min-h-\[44px\].*android:min-h-\[48px\]/s);
    assert.equal(details.get(invitation['aria-describedby']), 'Use your invitation before adding accounts or saving a budget.');
    assert.match(setupTitle, /text-lg leading-6/);
    assert.equal(phone.indexOf('Skip for now') < phone.indexOf('Add manual account'), scale === 1);
    for (const [label, description] of [['Add manual account', 'Start with a balance.'], ['Import statements', 'Bring in transactions from a file.']]) {
      const control = controls.get(label);
      assert.equal(details.get(control['aria-describedby']), description);
      assert.equal(control.accessibilityHint, undefined);
      assert.equal(control.children[1].props.children[1].props.nativeID, control['aria-describedby']);
      assert.equal(control.children[1].props.children[1].props.children, description);
    }
    for (const action of [/Skip for now/g, /Add manual account/g, /Import statements/g, /Connect a bank with Plaid/g, /Use a different Plaid profile/g]) {
      assert.equal(phone.match(action)?.length, 1);
    }
  }
  windowWidth = 667;
  windowHeight = 375;
  fontScale = 1;
  const landscapeSetup = renderSetup(ready);
  assert.match(landscapeSetup, /Account setup.*Skip for now.*Add manual account.*Import statements/);
  assert.doesNotMatch(landscapeSetup, /Enter a balance or bring your transaction history/);
  windowWidth = 320;
  windowHeight = 568;
  fontScale = 2;
  for (const os of ['ios', 'android']) {
    platform.OS = os;
    openedScope = null;
    assert.match(renderSetup(ready), /Add manual account.*Import statements.*Bank linking \(optional\)/);
    assert.equal(bankQuery.enabled, false);
    controls.get('Bank linking (optional)').onPress();
    assert.match(renderSetup(ready), /Optional bank connection.*Connect a bank with Plaid/);
    assert.equal(bankQuery.enabled, true);
    assert.equal(controls.get('Add manual account').accessibilityHint, 'Start with a balance.');
    assert.equal(controls.get('Import statements').accessibilityHint, 'Bring in transactions from a file.');
    assert.equal(controls.get('Import statements')['aria-describedby'], undefined);
    assert.equal(controls.get('Join a family').accessibilityHint, 'Use your invitation before adding accounts or saving a budget.');
  }
  actions.get('Skip for now')();
  assert.equal(skipped, 1);
  platform.OS = 'web';
  fontScale = 1;
  const recovery = renderSetup({ data: [{ household_id: 'home', owner_user_id: 'self' }], isSuccess: true }, 'Review removed accounts');
  assert.match(recovery, /Account setup.*Skip for now.*Review removed accounts.*Add manual account.*Import statements.*Review bank connections/);
  assert.doesNotMatch(recovery, /Join a family/);
  const retry = renderSetup({ isError: true });
  assert.match(retry, /Skip for now.*Add manual account.*Import statements.*Couldn’t check bank connections.*Retry bank connections/);
  fontScale = 2;
  exchangeReview = { phase: 'unconfirmed' };
  const interrupted = renderSetup(ready);
  assert.match(interrupted, /Review the interrupted link.*Skip for now/);
  assert.doesNotMatch(interrupted, /Add manual account|Import statements/);
  fontScale = 1;
  exchangeReview = null;
  windowWidth = 1260;
  assert.match(renderSetup({ data: [], isSuccess: true }), /Add manual account.*Import statements.*Connect a bank with Plaid.*Add real estate.*Skip for now/);
  const openInvitation = controls.get('Join a family').onPress;
  const routeCount = routes.length;
  currentInviteSession = false;
  openInvitation();
  currentInviteSession = true;
  inviteScreenFocused = false;
  openInvitation();
  inviteScreenFocused = true;
  offerInvite = false;
  openInvitation();
  assert.equal(routes.length, routeCount);
  assert.doesNotMatch(renderSetup(ready), /Join a family/);
  offerInvite = true;
  renderSetup(ready);
  controls.get('Join a family').onPress();
  assert.deepEqual(routes.slice(routeCount), ['/family/accept']);
  familyFixture.familyInvitationsOpen = familyLaunchScope.familyInvitationsOpen;
  assert.doesNotMatch(renderSetup(ready), /Join a family/);
  openInvitation();
  assert.equal(routes.length, routeCount + 1);

  t.mock.timers.enable({ apis: ['setTimeout'] });
  const queries = new QueryClient();
  openedScope = null;
  render(ready);
  const observer = new QueryObserver(queries, bankQuery);
  const unsubscribe = observer.subscribe(() => {});
  t.after(() => { unsubscribe(); queries.clear(); });
  const renderLive = () => render(observer.getCurrentResult());
  assert.equal(requests.length, 0);
  assert.match(renderLive(), /Bank linking \(optional\)/);
  actions.get('Bank linking (optional)')();
  renderLive();
  observer.setOptions(bankQuery);
  assert.equal(requests.length, 1);
  assert.match(renderLive(), /Add manual account.*Import statements.*Checking bank connections/);
  t.mock.timers.tick(15_000);
  await new Promise(setImmediate);

  assert.equal(requests[0].signal.aborted, true);
  assert.match(renderLive(), /Add manual account.*Import statements.*Couldn’t check bank connections.*Retry bank connections/);
  assert.doesNotMatch(renderLive(), /Connect a bank with Plaid|Use a different Plaid profile/);
  actions.get('Retry bank connections')();
  assert.equal(requests.length, 2);
  requests[1].resolve([{ household_id: 'home', owner_user_id: 'self' }]);
  await new Promise(setImmediate);
  assert.match(renderLive(), /Review bank connections/);

  requests[0].resolve([]);
  await new Promise(setImmediate);
  assert.match(renderLive(), /Review bank connections/);
  assert.doesNotMatch(renderLive(), /Connect a bank with Plaid|Use a different Plaid profile/);
  exchangeReview = { phase: 'unconfirmed' };
  assert.match(renderLive(), /Review the interrupted link/);
});

test('first-account bank checks keep setup controls and an open Plaid profile draft focused', async (t) => {
  const { root, document, visibleNodes } = mountDomFixture(t);
  document.visibilityState = 'visible';
  const actions = ['Add manual account', 'Import statements'];
  const presses = new Map();
  const starts = [];
  const navigation = { addListener(_event, callback) { this.blur = callback; return () => { delete this.blur; }; } };
  const Text = ({ children, ref, tabIndex }) => createElement('span', { ref, tabIndex }, children);
  const Button = ({ label, ref, onPress, disabled, children }) => {
    presses.set(label ?? children.props.children, onPress);
    return createElement('button', { ref, onClick: onPress, disabled }, label ?? children);
  };
  const views = { View: 'div', Text, Platform: { OS: 'web' }, Pressable: Button };
  let field;
  const inline = loadOverview('../../lib/useInlineFocus.ts', { 'react-native': views }, { document });
  const ui = { Button, Field: (props) => {
    field = props;
    return createElement('input', { 'aria-label': props.label, autoFocus: props.autoFocus });
  } };
  let bankRead;
  let review = null;
  let householdId = 'home';
  let verifiedAvailability = false;
  let access = { status: 'ready', revision: 0, monitor: { lastVerifiedHousehold: () => householdId } };
  let auth = { session: { user: { id: 'reader' } }, queryViewer: 'reader', sessionScope: {} };
  const checkAvailability = async () => ({ availability: 'available', periodEndsAt: null });
  const usePlaidExchangeReview = () => ({ review, checkAvailability });
  const { LinkAccountButton } = loadOverview('../PlaidLink.web.tsx', {
    'react-native': views, './ui': ui,
    '../lib/useWebPlaidFlow': { useWebPlaidFlow: () => ({ phase: 'idle', start: (options) => starts.push(options) }) },
    './PlaidLinkFailure': { PlaidLinkFailure: empty, PlaidConnectionSaving: empty, PlaidStatementHelp: empty },
  });
  const { PlaidConnectOptions } = loadOverview('../PlaidConnectOptions.tsx', {
    'react-native': views, './ui': ui, './PlaidLink': { LinkAccountButton },
    './BankAvailability': { BankAvailability: ({ check, showCheck, renderSetup }) => {
      const canStartSetup = () => !!check && showCheck && verifiedAvailability;
      return renderSetup(canStartSetup(), null, canStartSetup);
    } },
    'expo-router': { useRouter: empty, useNavigation: () => navigation }, '@mintea/core': { normalizePlaidPhoneNumber },
    '../lib/usePlaidConnect': { usePlaidExchangeReview }, '../lib/bankConnectionNavigation': {},
    '../lib/routeModal': { useRouteModal: () => empty },
  });
  const { FirstBankAction } = loadOverview('FirstBankAction.tsx', {
    'react-native': views, '../ui': ui, '../PlaidConnectOptions': { PlaidConnectOptions },
    '@tanstack/react-query': { useQuery: () => bankRead },
    '@mintea/core': { queryKeys: { plaidItems: ['plaid-items'] } },
    'expo-router': { useRouter: empty }, '../../lib/auth': { useAuth: () => auth },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => access },
    '../../lib/bankConnectionNavigation': {}, '../../lib/requestDeadline': deadlines,
    '../../lib/useInlineFocus': inline,
    '../../lib/usePlaidConnect': { usePlaidExchangeReview, plaidExchangeReviewBusy: () => false },
  });
  const button = (label) => visibleNodes().find(node => node.tagName === 'BUTTON' && node.textContent === label);
  const render = async (read, mode = 'visible') => {
    bankRead = read;
    await act(() => root.render(createElement(Activity, { mode }, createElement(FirstBankAction, {
      householdId,
      setupActions: createElement('div', null, actions.map(label => createElement(Button, { label, key: label }))),
    }))));
  };
  const ready = { data: [], isSuccess: true, isFetchedAfterMount: true };
  await render({ ...ready, isFetching: true });
  const [manual, importer] = actions.map(button);
  const openBankOptions = () => act(() => presses.get('Bank linking (optional)')());
  const bankOptions = button('Bank linking (optional)');
  bankOptions.focus();
  await openBankOptions();
  assert.equal(document.activeElement.textContent, 'Optional bank connection');
  assert.deepEqual(starts, []);
  manual.focus();
  assert.equal(button('Connect a bank with Plaid'), undefined);
  await render(ready);
  assert.equal(document.activeElement, manual);
  assert.equal(button(actions[0]), manual);
  assert.equal(button('Connect a bank with Plaid').getAttribute('disabled'), '');
  assert.equal(button('Use a different Plaid profile'), undefined);
  await act(() => presses.get('Connect a bank with Plaid')());
  assert.deepEqual(starts, []);
  verifiedAvailability = true;
  await render(ready);
  assert.ok(button('Use a different Plaid profile'));
  assert.deepEqual(starts, []);
  verifiedAvailability = false;
  await act(() => presses.get('Connect a bank with Plaid')());
  await act(() => presses.get('Use a different Plaid profile')());
  assert.deepEqual(starts, []);
  assert.equal(visibleNodes().some((node) => node.tagName === 'INPUT'), false);
  verifiedAvailability = true;
  await act(() => presses.get('Connect a bank with Plaid')());
  assert.deepEqual(starts.map(({ phoneNumber }) => phoneNumber), [undefined]);
  starts.length = 0;

  importer.focus();
  for (const status of [
    { ...ready, isFetching: true }, { isError: true },
    { ...ready, data: [{ household_id: 'home', owner_user_id: 'reader' }] },
    ready,
  ]) {
    await render(status);
    assert.equal(document.activeElement, importer);
    assert.equal(button(actions[1]), importer);
  }

  const profile = 'Use a different Plaid profile';
  const continueLabel = 'Continue with this number';
  const phoneField = () => visibleNodes().find((node) => node.tagName === 'INPUT');
  const press = (label) => act(() => presses.get(label)());
  async function enterNumber() {
    if (button('Bank linking (optional)')) await openBankOptions();
    await press(profile);
    assert.equal(field.value, '');
    await act(() => field.onChangeText('(202) 555-0100'));
  }

  await enterNumber();
  const phone = phoneField();
  phone.focus();
  await render({ ...ready, isFetching: true });
  assert.equal(field.value, '(202) 555-0100');
  assert.equal(phoneField(), phone);
  assert.equal(document.activeElement, phone);
  assert.equal(button(continueLabel).getAttribute('disabled'), '');
  await press(continueLabel);
  assert.deepEqual(starts, []);
  await render(ready);
  assert.equal(button(continueLabel).getAttribute('disabled'), null);
  await press(continueLabel);
  assert.deepEqual(starts.map(({ phoneNumber }) => phoneNumber), ['+12025550100']);
  await press('Cancel');
  assert.equal(document.activeElement, button(profile));

  for (const retire of [
    () => act(() => navigation.blur()),
    () => render(ready, 'hidden'),
    async () => { access = { ...access, status: 'checking' }; await render(ready); access = { ...access, status: 'ready' }; },
    async () => { auth = { ...auth, sessionScope: {} }; await render(ready); },
    async () => { auth = { ...auth, isSigningOut: true }; await render(ready); auth = { ...auth, isSigningOut: false }; },
    async () => { auth = { ...auth, session: { user: { id: 'second' } }, queryViewer: 'second' }; await render(ready); },
    async () => { householdId = 'second-home'; await render(ready); },
    async () => { review = { phase: 'exchanging' }; await render(ready); review = null; },
    () => render({ ...ready, data: [{ household_id: householdId, owner_user_id: auth.queryViewer }] }),
    () => render({ data: [], isError: true }),
  ]) {
    await enterNumber();
    await retire();
    await render(ready);
    assert.equal(phoneField(), undefined);
    assert.equal(button(continueLabel), undefined);
  }
});

test('Plaid offers a free statement route and gates setup while an exchange saves or needs review', async () => {
  for (const [platform, nativeSimplefin] of [['web', false], ['ios', false], ['android', false], ['ios', true]]) {
    const actions = new Map();
    const modals = [];
    const setupRoutes = [];
    const navigation = [];
    const slots = [];
    let slot = 0;
    let phase = 'idle';
    let persisted = false;
    let currentSession = true;
    let waitingExchange;
    let sessionScope = {};
    const heading = { focus() {} };
    const manualHref = { pathname: '/account/new', params: { recordActivity: '1' } };
    const connectionsHref = { pathname: '/(tabs)/settings', params: { section: 'banks', task: 'connections' } };
    const modules = {
      react: {
        useCallback: (callback) => callback, useEffect: empty, useLayoutEffect: empty, useMemo: (factory) => factory(),
        useId, useRef: (current) => ({ current }),
        useState(initial) {
          const index = slot++;
          if (!(index in slots)) slots[index] = initial;
          return [slots[index], (value) => { slots[index] = value; }];
        },
        useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
      },
      'react-native': { Platform: { OS: platform }, View: pass, Text: ({ children, ref, nativeID,
        'aria-hidden': hidden, accessibilityElementsHidden, importantForAccessibility }) => {
        if (ref) ref.current = heading;
        if (nativeID || accessibilityElementsHidden) return createElement('span', {
          id: nativeID, 'aria-hidden': hidden,
          'data-native-hidden': accessibilityElementsHidden && importantForAccessibility === 'no-hide-descendants' ? 'true' : undefined,
        }, children);
        return children;
      } },
      'expo-router': {
        useRouter: () => ({ navigate: (href) => navigation.push(href) }),
        useNavigation: empty,
      },
      '@tanstack/react-query': { useQueryClient: empty, useQuery: () => ({ data: { id: 'reader', household_id: 'home' } }) },
      '@mintea/core': { EdgeFunctionResponseError, EdgeFunctionTransportError, profileQuery: empty, exchangePublicToken: async () => {
        if (waitingExchange) return waitingExchange.promise;
        if (!persisted) throw new EdgeFunctionTransportError('Exchange response lost');
        return { itemId: 'existing-bank' };
      } },
      './auth': { useAuth: () => {
        const login = sessionScope;
        return { session: { user: { id: 'reader' } }, sessionScope, isCurrentSession: () => currentSession && sessionScope === login };
      } },
      './authSession': { localSessionId: empty },
      './requestDeadline': deadlines,
      'expo-constants': { __esModule: true, default: { expoConfig: { extra: { nativeSimplefin } } } },
      './siteUrl.js': siteUrl,
      './ui': { Button: ({ label, ...props }) => { actions.set(label, props); return createElement('button', null, label); } },
      '../lib/accountAccessBoundary': { useAccountAccess: () => ({ monitor: {} }) },
      '../lib/bankConnectionNavigation': { bankConnectionsHref: connectionsHref, simplefinImportHref, simplefinAccessLabel,
        bankConnectionIntent: { clear: () => navigation.push('clear') } },
      '../lib/deviceLock': { useDeviceLock: empty },
      '../lib/deviceLockState': { deviceLockCoversSession: empty },
      '../lib/routeModal': { useRouteModal: () => (...args) => modals.push(args) },
      '../lib/simplefin': { allowsSimplefinActivity },
      '../lib/publicResources': { getPublicSupportContact: () => ({ email: 'support@example.test', href: 'mailto:support@example.test' }) },
      '../lib/nativePlaidLink': {
        createNativePlaidLauncher: () => ({ getSnapshot: () => phase }),
        PLAID_RESTART_REQUIRED: 'Restart Mintea to connect a bank.',
      },
      'react-native-plaid-link-sdk': {},
    };
    const connect = loadOverview('../../lib/usePlaidConnect.ts', modules);
    const { LinkAccountButton } = loadOverview(platform === 'web' ? '../PlaidLink.web.tsx' : '../PlaidLink.tsx', {
      ...modules, '../lib/auth': modules['./auth'], '../lib/usePlaidConnect': connect,
      '../lib/useWebPlaidFlow': { useWebPlaidFlow: () => ({ ...connect.usePlaidConnect(), phase }) },
      './PlaidLinkFailure': loadOverview('../PlaidLinkFailure.tsx', modules),
    });
    const { PlaidConnectOptions } = loadOverview('../PlaidConnectOptions.tsx', {
      ...modules, '@mintea/core': { normalizePlaidPhoneNumber }, '../lib/usePlaidConnect': connect,
      './BankAvailability': { BankAvailability: ({ showCheck, renderSetup }) =>
        renderSetup(false, showCheck ? 'Check bank linking availability' : null, () => false) },
      './PlaidLink': { LinkAccountButton },
    });
    const { FirstBankAction } = loadOverview('FirstBankAction.tsx', {
      ...modules, '@tanstack/react-query': { useQuery: () => ({ data: [], isSuccess: true, isFetchedAfterMount: true }) },
      '@mintea/core': { queryKeys: { plaidItems: ['plaid-items'] } }, '../../lib/auth': modules['./auth'],
      '../../lib/accountAccessBoundary': modules['../lib/accountAccessBoundary'],
      '../../lib/bankConnectionNavigation': modules['../lib/bankConnectionNavigation'],
      '../../lib/requestDeadline': deadlines, '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: empty }) },
      '../../lib/usePlaidConnect': connect, '../PlaidConnectOptions': { PlaidConnectOptions }, '../ui': modules['./ui'],
    });
    const { Welcome, AccountSetupCard } = loadOverview('Welcome.tsx', {
      ...modules, 'react-native': { ...modules['react-native'], useWindowDimensions: () => ({ width: 390, height: 700, fontScale: 1 }) },
      'react-native-safe-area-context': { SafeAreaView: pass }, '../../lib/routeModal': modules['../lib/routeModal'],
      '../ui': { ...modules['./ui'], Card: pass, Screen: pass }, '../PlaidConnectOptions': { PlaidConnectionFeedback: empty },
      './FirstBankAction': { FirstBankAction }, './WelcomeIllustration': { WelcomeIllustration: empty },
    });
    function renderEmptySetup(page) {
      slots.length = 0;
      slot = 0;
      actions.clear();
      return renderToStaticMarkup(createElement(page === 'Accounts' ? Welcome : AccountSetupCard, { householdId: 'home', page }));
    }
    const alternatives = { manualHref, importCsv: true };
    const setupActions = [['Add manual account', manualHref], ['Import statements', '/import']];
    const beforeLink = createElement('div', null, setupActions.map(([label, href]) =>
      createElement(modules['./ui'].Button, { key: label, label, onPress: () => setupRoutes.push(href) })));
    const render = (props) => {
      slot = 0;
      actions.clear();
      return renderToStaticMarkup(createElement(LinkAccountButton, { alternatives, canStartSetup: () => true, ...props }));
    };
    const hook = connect.usePlaidConnect();
    const description = 'Approve read-only access to balances and transactions through Plaid and your bank. You don’t need a separate Plaid account.';
    const discover = render({ beforeLink, description, statementHelp: true });
    assert.match(discover, /Add manual account.*Import statements.*Approve read-only access to balances and transactions through Plaid and your bank.*You don’t need a separate Plaid account.*Connect an account.*Can’t find your bank\?/);
    const connectAction = actions.get('Connect an account');
    assert.equal(connectAction.accessibilityHint, undefined);
    if (platform === 'web') {
      assert.ok(connectAction.describedBy);
      assert.ok(discover.includes(`id="${connectAction.describedBy}" aria-hidden="true">${description}</span>`));
      assert.equal(connectAction.accessibilityLabel, undefined);
    } else {
      assert.equal(connectAction.describedBy, undefined);
      assert.equal(connectAction.accessibilityLabel, `Connect an account. ${description}`);
      assert.ok(discover.includes(`data-native-hidden="true">${description}</span>`));
    }
    assert.equal(actions.get('Can’t find your bank?').expanded, false);
    assert.equal(actions.has('Import a statement'), false);
    assert.equal(actions.has(simplefinAccessLabel), false);
    actions.get('Can’t find your bank?').onPress();
    const expanded = render({ beforeLink, statementHelp: true });
    assert.match(expanded, /Use Import statements to review a CSV, OFX, QFX, QBO or CAMT\.053.*for free.*existing account that matches the statement/);
    assert.equal(actions.get('Can’t find your bank?').expanded, true);
    assert.equal(actions.has('Import a statement'), false, 'first setup already offers statement import');
    render({ statementHelp: true, hasStatementImport: true });
    assert.equal(actions.has('Import a statement'), false, 'Accounts already offers statement import');
    render({ statementHelp: true });
    const statementOpener = {};
    actions.get('Import a statement').onPress({ currentTarget: statementOpener });
    assert.deepEqual(modals.pop().slice(0, 2), ['/import', statementOpener]);
    assert.match(expanded, /New SimpleFIN setup is paused.*review or forget saved access/);
    assert.doesNotMatch(expanded, /existing paid SimpleFIN Bridge subscription|browser setup/);
    const bridgeAction = simplefinAccessLabel;
    actions.get(bridgeAction).onPress({ currentTarget: statementOpener });
    assert.deepEqual(modals.pop().slice(0, 2), [simplefinImportHref, statementOpener]);
    actions.get('Can’t find your bank?').onPress();
    hook.failToOpen();
    const failed = render({ beforeLink, description });
    assert.match(failed, /Add manual account.*Import statements.*Connect an account.*Plaid Link could not open.*You can continue without a bank connection/);
    assert.ok(!failed.includes(description));
    assert.equal(actions.get('Connect an account').describedBy, undefined);
    assert.equal(actions.get('Connect an account').accessibilityLabel, undefined);
    assert.doesNotMatch(failed, /Review bank connections|Prepare bank coverage email/);
    assert.equal(failed.match(/Add manual account/g)?.length, 1);
    assert.equal(failed.match(/Import statements/g)?.length, 1);
    for (const [label] of setupActions) actions.get(label).onPress();
    assert.deepEqual(setupRoutes, [manualHref, '/import']);
    assert.deepEqual(modals, []);

    const recoveryLabel = 'Other ways to add activity';
    const failedWithHelp = render({ beforeLink, statementHelp: true });
    assert.match(failedWithHelp, /Plaid Link could not open.*Other ways to add activity/);
    assert.equal(actions.has('Can’t find your bank?'), false);
    assert.equal(actions.get(recoveryLabel).expanded, false);
    assert.equal(actions.has(simplefinAccessLabel), false);
    actions.get(recoveryLabel).onPress();
    assert.match(render({ beforeLink, statementHelp: true }), /Other ways to add activity.*Use Import statements/);
    assert.equal(actions.has('Import a statement'), false);
    assert.equal(actions.has(simplefinAccessLabel), true);
    render({ statementHelp: true });
    assert.equal(actions.has('Import statements'), true, 'the failure panel offers import without first setup');
    assert.equal(actions.has('Import a statement'), false);
    actions.get(bridgeAction).onPress({ currentTarget: statementOpener });
    assert.deepEqual(modals.pop().slice(0, 2), [simplefinImportHref, statementOpener]);

    assert.match(render({}), /Plaid Link could not open.*You can continue without a bank connection.*Add manual account.*Import statements/);
    for (const [label, href] of setupActions) {
      const opener = {};
      actions.get(label).onPress({ currentTarget: opener });
      const [destination, target, fallback] = modals.pop();
      assert.deepEqual(destination, href);
      assert.equal(target, opener);
      assert.equal(fallback(), heading);
    }
    assert.doesNotMatch(render({ itemId: 'existing-bank' }), /Add manual account|Import statements|Review bank connections/);

    hook.failToOpen('Plaid couldn’t find an eligible account for this connection. You can import a statement from your bank.', 'import-first');
    const unsupported = render({ beforeLink, statementHelp: true });
    assert.match(unsupported, /Plaid couldn’t find an eligible account.*File imports are free.*existing account that matches the statement.*Import statements.*Add manual account.*Connect an account/);
    assert.equal(unsupported.match(/Import statements/g)?.length, 1);
    assert.match(unsupported, /Import statements.*Prepare bank coverage email.*support@example\.test/);
    assert.equal(unsupported.match(/Prepare bank coverage email/g)?.length, 1);
    assert.equal(actions.has(recoveryLabel), false, 'unsupported-bank recovery already shows alternatives');
    assert.equal(actions.get('Import statements').variant, 'primary');
    assert.equal(actions.get('Connect an account').variant, 'secondary');
    const importOpener = {};
    actions.get('Import statements').onPress({ currentTarget: importOpener });
    assert.deepEqual(modals.pop().slice(0, 2), ['/import', importOpener]);
    actions.get('Add manual account').onPress({ currentTarget: importOpener });
    assert.deepEqual(modals.pop().slice(0, 2), [manualHref, importOpener]);
    assert.match(render({ alternatives: undefined }), /Import statements.*Record activity.*Connect an account/);
    assert.match(render({ alternatives: undefined, hasStatementImport: true }), /File imports are free.*Record activity.*Connect an account/);
    assert.equal(actions.has('Import statements'), false, 'the existing Accounts import action remains the only import button');
    const reconnectImports = [];
    const reconnect = { itemId: 'existing-bank', alternatives: undefined, label: 'Reconnect',
      variant: 'secondary', onImportStatement: (opener) => reconnectImports.push(opener) };
    const unsupportedReconnect = render(reconnect);
    assert.match(unsupportedReconnect, /Plaid couldn’t find an eligible account.*File imports are free.*Import statements.*Record activity/);
    assert.equal(actions.get('Import statements').variant, 'primary');
    assert.equal(actions.has('Add manual account'), false);
    actions.get('Import statements').onPress({ currentTarget: importOpener });
    assert.deepEqual(reconnectImports, [importOpener]);
    assert.deepEqual(modals, []);
    actions.get('Record activity').onPress({ currentTarget: importOpener });
    assert.deepEqual(modals.pop().slice(0, 2), ['/transaction/new', importOpener]);
    actions.get(simplefinAccessLabel).onPress({ currentTarget: importOpener });
    const [bridgeDestination, bridgeOpener, bridgeFallback] = modals.pop();
    assert.deepEqual(bridgeDestination, simplefinImportHref);
    assert.equal(bridgeOpener, importOpener);
    assert.equal(bridgeFallback(), heading);

    hook.failToOpen('Your bank is unavailable through Plaid right now. Try again later or import a statement.', 'retry-first');
    assert.match(render(reconnect), /Reconnect.*Your bank is unavailable.*File imports are free.*Import statements/);
    assert.equal(actions.get('Reconnect').variant, 'primary');
    assert.equal(actions.get('Import statements').variant, 'secondary');
    actions.get('Import statements').onPress({ currentTarget: importOpener });
    assert.deepEqual(reconnectImports, [importOpener, importOpener]);
    assert.deepEqual(modals, []);
    render({ ...reconnect, onImportStatement: undefined });
    assert.equal(actions.has('Import statements'), false);
    render({ ...reconnect, disabled: true });
    assert.equal(actions.has('Import statements'), false);
    hook.failToOpen('Your bank sign-in couldn’t be verified.');
    render(reconnect);
    assert.equal(actions.has('Import statements'), false);

    waitingExchange = Promise.withResolvers();
    const savingExchange = hook.complete('test-public-token');
    assert.equal(connect.usePlaidExchangeReview().review.phase, 'exchanging');
    for (const remount of [false, true]) {
      if (remount) slots.length = 0;
      const saving = render({ beforeLink, description, statementHelp: true });
      assert.match(saving, /Saving your bank connection…/);
      assert.equal(actions.get('Connect an account').disabled, true);
      assert.ok(!saving.includes(description));
      assert.equal(actions.get('Connect an account').describedBy, undefined);
      assert.equal(actions.get('Connect an account').accessibilityLabel, undefined);
      if (remount) assert.equal(actions.get('Connect an account').loading, false);
      assert.doesNotMatch(saving, /Add manual account|Import statements|Import a statement|Can’t find your bank|Other ways to add activity|Prepare bank coverage email/);
      assert.equal(actions.has(simplefinAccessLabel), false);
    }
    if (platform !== 'web') {
      phase = 'restart';
      const restarting = render({ beforeLink });
      assert.match(restarting, /Restart Mintea to connect a bank/);
      assert.doesNotMatch(restarting, /Add manual account|Import statements|You can continue without a bank connection/);
      phase = 'idle';
    }
    waitingExchange.reject(new EdgeFunctionTransportError('Exchange response lost'));
    assert.equal(await savingExchange, null);
    waitingExchange = undefined;
    const unconfirmed = render({ beforeLink, description, statementHelp: true });
    assert.match(unconfirmed, /Could not confirm whether this bank connection was saved.*Review bank connections.*Check for a saved connection/);
    assert.ok(!unconfirmed.includes(description));
    assert.doesNotMatch(unconfirmed, /Add manual account|Import a statement|Import statements|Can’t find your bank|Other ways to add activity|Connect an account/);
    assert.equal(actions.has(simplefinAccessLabel), false);
    const accounts = render({ alternatives: undefined });
    assert.match(accounts, /Review bank connections.*Check for a saved connection/);
    assert.doesNotMatch(accounts, /Add manual account|Import statements/);
    actions.get('Review bank connections').onPress();
    assert.deepEqual(navigation, ['clear', connectionsHref]);

    const uncertain = connect.usePlaidExchangeReview();
    uncertain.store.acknowledge(uncertain.review, 'none');
    persisted = true;
    let authorizations = 0;
    assert.equal(await hook.complete('test-public-token', {}, async () => {
      if (authorizations++) throw new Error('Access changed');
      return 'test-access-token';
    }), null);
    const saved = render({ beforeLink, statementHelp: true });
    assert.match(saved, /The bank connection was saved.*Review bank connections/);
    assert.doesNotMatch(saved, /Add manual account|Import a statement|Import statements|Can’t find your bank|Connect an account/);

    if (platform !== 'web') {
      hook.reset();
      assert.match(render({ beforeLink }), /The bank connection was saved.*Review bank connections/);
      const savedReview = connect.usePlaidExchangeReview();
      savedReview.store.acknowledge(savedReview.review, 'none');
      phase = 'restart';
      assert.match(render({ beforeLink }), /Add manual account.*Import statements.*Connect an account.*Restart Mintea to connect a bank/);
      assert.equal(actions.get('Connect an account').disabled, true);
    }

    phase = 'idle';
    hook.reset();
    const known = connect.usePlaidExchangeReview();
    if (known.review) known.store.acknowledge(known.review, 'none');
    known.store.pauseEnrollment();
    const paused = render({ beforeLink, statementHelp: true });
    assert.match(paused, /New live bank connections are paused.*File imports are free.*Import statements.*Add manual account/);
    assert.match(paused, /existing account that matches the statement/);
    const pausedFirst = render({ beforeLink, alternatives: { ...alternatives, firstAccount: true }, statementHelp: true });
    assert.match(pausedFirst, /Continue without a bank connection.*New live bank connections are paused.*Choose a statement first, then add an account/);
    assert.doesNotMatch(pausedFirst, /existing account|needs attention|Connect an account|Use a different Plaid profile/);
    assert.equal(actions.get('Import statements').variant, 'primary');
    assert.doesNotMatch(paused, /Connect an account|Record activity|Other ways to add activity|Prepare bank coverage email|SimpleFIN/);
    actions.get('Import statements').onPress({ currentTarget: importOpener });
    assert.deepEqual(modals.pop().slice(0, 2), ['/import', importOpener]);
    assert.equal(actions.has('Add manual account'), true);
    assert.match(render(reconnect), /Reconnect/);
    assert.doesNotMatch(render(reconnect), /New live bank connections are paused/);

    const finishing = known.store.begin(null);
    known.store.settle(finishing, 'unconfirmed');
    const reviewPause = render({ beforeLink, statementHelp: true });
    assert.match(reviewPause, /New live bank connections are paused.*Review bank connections.*Check for a saved connection/);
    assert.doesNotMatch(reviewPause, /Connect an account|Import statements|Add manual account|SimpleFIN/);

    const noNewBankActions = /Connect a bank with Plaid|Connect a different bank|Use a different Plaid profile|Check bank linking availability|Bank linking \(optional\)|SimpleFIN|Prepare bank coverage email/;
    const uncertainReview = known.store.read();
    for (const page of ['Accounts', 'Overview']) {
      const firstReview = renderEmptySetup(page);
      assert.match(firstReview, /New live bank connections are paused.*Review bank connections.*Check for a saved connection before adding or importing the same account.*For other accounts.*Add manual account.*Import statements/);
      assert.doesNotMatch(firstReview, noNewBankActions);
      assert.equal(firstReview.match(/Add manual account/g)?.length, 1);
      assert.equal(firstReview.match(/Import statements/g)?.length, 1);
      assert.equal(actions.get('Review bank connections').variant, 'secondary');
      actions.get('Review bank connections').onPress();
      assert.deepEqual(navigation.slice(-2), ['clear', connectionsHref]);
      actions.get('Add manual account').onPress({ currentTarget: importOpener });
      actions.get('Import statements').onPress({ currentTarget: importOpener });
      assert.deepEqual(modals.splice(-2).map(([href, opener, fallback]) => [href, opener, fallback()]), [
        [manualHref, importOpener, heading], ['/import', importOpener, heading],
      ]);
      assert.equal(known.store.read(), uncertainReview);
      assert.equal(known.store.isEnrollmentPaused(), true);
    }

    const oldManual = actions.get('Add manual account').onPress;
    const oldImport = actions.get('Import statements').onPress;
    const opens = modals.length;
    currentSession = false;
    oldManual({ currentTarget: importOpener });
    oldImport({ currentTarget: importOpener });
    currentSession = true;
    assert.equal(modals.length, opens);
    const recovery = known.store.begin(uncertainReview, 'recovering');
    oldManual({ currentTarget: importOpener });
    oldImport({ currentTarget: importOpener });
    assert.equal(modals.length, opens);
    const pausedSaving = renderEmptySetup('Overview');
    assert.match(pausedSaving, /Saving your bank connection…/);
    assert.doesNotMatch(pausedSaving, /Add manual account|Import statements/);

    known.store.settle(recovery, 'saved');
    known.store.acknowledge(known.store.read(), 'uncertain');
    oldManual({ currentTarget: importOpener });
    oldImport({ currentTarget: importOpener });
    assert.equal(modals.length, opens);
    phase = 'open';
    assert.doesNotMatch(renderEmptySetup('Overview'), /Add manual account|Import statements/);
    phase = 'idle';
    const pausedSaved = renderEmptySetup('Overview');
    assert.match(pausedSaved, /The bank connection was saved.*Review bank connections.*Check for a saved connection.*Add manual account.*Import statements/);
    assert.doesNotMatch(pausedSaved, noNewBankActions);
    const pausedImport = actions.get('Import statements').onPress;
    known.store.clearEnrollmentPause(known.store.getEnrollmentPauseRevision());
    pausedImport({ currentTarget: importOpener });
    assert.equal(modals.length, opens);
    const unpausedSaved = renderEmptySetup('Overview');
    assert.match(unpausedSaved, /Connect a different bank.*The bank connection was saved.*Review bank connections/);
    assert.doesNotMatch(unpausedSaved, /Add manual account|Import statements/);

    known.store.acknowledge(known.store.read(), 'none');
    // The return page reconstructs the review from the status read. No Link
    // request has failed in this login to set the original enrollment flag.
    const returnedReview = known.store.observe(null, 'pending');
    assert.doesNotMatch(renderEmptySetup('Accounts'), /Add manual account|Import statements/);
    known.store.beginReviewAvailabilityCheck(returnedReview)('unavailable');
    assert.equal(known.store.isEnrollmentPaused(), false);
    for (const page of ['Accounts', 'Overview']) {
      const afterSettings = renderEmptySetup(page);
      assert.match(afterSettings, /Review bank connections.*Check for a saved connection.*For other accounts.*Add manual account.*Import statements/);
      assert.doesNotMatch(afterSettings, noNewBankActions);
      actions.get('Import statements').onPress({ currentTarget: importOpener });
      assert.deepEqual(modals.pop().slice(0, 2), ['/import', importOpener]);
    }
    const checkedImport = actions.get('Import statements').onPress;
    const completeRecheck = known.store.beginReviewAvailabilityCheck(returnedReview);
    checkedImport({ currentTarget: importOpener });
    assert.equal(modals.length, opens);
    completeRecheck('unknown');
    assert.doesNotMatch(renderEmptySetup('Overview'), /Add manual account|Import statements/);
    const outdatedCheck = known.store.beginReviewAvailabilityCheck(returnedReview);
    const currentCheck = known.store.beginReviewAvailabilityCheck(returnedReview);
    outdatedCheck('unavailable');
    currentCheck('available');
    assert.doesNotMatch(renderEmptySetup('Accounts'), /Add manual account|Import statements/);
    known.store.beginReviewAvailabilityCheck(returnedReview)('unavailable');
    assert.match(renderEmptySetup('Accounts'), /Add manual account.*Import statements/);
    checkedImport({ currentTarget: importOpener });
    assert.equal(modals.length, opens);

    const previousLoginImport = actions.get('Import statements').onPress;
    sessionScope = {};
    previousLoginImport({ currentTarget: importOpener });
    assert.equal(modals.length, opens);
    const nextStore = connect.usePlaidExchangeReview().store;
    assert.notEqual(nextStore, known.store);
    nextStore.observe(null, 'pending');
    assert.doesNotMatch(renderEmptySetup('Accounts'), /Add manual account|Import statements/);
  }
});

test('empty Accounts shows private recovery ahead of creation only when removals are available', () => {
  const actions = new Map();
  const slots = [];
  const effects = [];
  let slot = 0;
  let read;
  let listKey;
  let previewEnabled;
  let retry = 0;
  const ui = {
    Button: ({ label, onPress }) => { actions.set(label, onPress); return label; },
    ErrorNotice: ({ message, onRetry }) => { actions.set('Retry', onRetry); return message; },
    Card: pass, Screen: pass, Loading: ({ label }) => label,
  };
  const native = {
    Platform: { OS: 'web' }, View: pass, useWindowDimensions: () => ({ fontScale: 1 }),
    Text: ({ children, 'aria-level': level }) => createElement(level ? 'h' + level : 'span', null, children),
  };
  const { Welcome } = loadOverview('Welcome.tsx', {
    'react-native': native, 'react-native-safe-area-context': { SafeAreaView: pass },
    'expo-router': { useRouter: () => ({}), useNavigation: () => ({}) }, '../../lib/routeModal': { useRouteModal: empty },
    '../ui': ui, '../PlaidConnectOptions': { PlaidConnectionFeedback: empty }, './WelcomeIllustration': { WelcomeIllustration: empty },
    './FirstBankAction': { FirstBankAction: ({ setupActions }) => createElement('div', null, setupActions, 'Connect a bank') },
  });
  const { RecentManualAccountRecovery } = loadOverview('../RecentManualAccountRecovery.tsx', {
    react: {
      useCallback: (callback) => callback,
      useEffect: (effect) => effects.push(effect),
      useRef(current) {
        const index = slot++;
        if (!(index in slots)) slots[index] = { current };
        return slots[index];
      },
      useState(initial) {
        const index = slot++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => { slots[index] = value; }];
      },
    },
    'react-native': native,
    '@tanstack/react-query': {
      useQueryClient: empty,
      useInfiniteQuery: ({ queryKey }) => { listKey = queryKey; return { refetch: () => { retry++; }, ...read }; },
      useQuery: ({ enabled }) => { previewEnabled = enabled; return {}; },
      useMutation: () => ({ reset: empty }),
    },
    '@mintea/core': {}, '../lib/accountAccessBoundary': { useAccountOutcome: () => ({ report: empty }) },
    '../lib/recentManualAccountRemovals': removalQueries,
    '../lib/useInlineFocus': { useInlineFocus: () => ({ target: empty, request: empty, cancel: empty }) },
    './LedgerActionDialog': { LedgerActionDialog: ({ title, visible, onClose, children }) => {
      if (!visible) return null;
      actions.set('Close review', onClose);
      return createElement('dialog', null, title, children);
    } },
    './PickerModal': { usePickerReturnFocus: empty }, './ui': ui,
  });
  const client = {};
  const render = (state, onOpenFromSearch) => {
    read = state;
    slot = 0;
    actions.clear();
    const markup = renderToStaticMarkup(createElement(RecentManualAccountRecovery, {
      client, readerId: 'reader', householdId: 'home', onOpenFromSearch, renderEmptyAccounts: (recovery, firstAccount) => createElement(Welcome, {
        householdId: 'home', page: 'Accounts', recovery, firstAccount,
      }, 'Credit center shortcut'),
    }));
    for (const effect of effects.splice(0)) effect();
    return markup;
  };
  const ready = (removals) => ({ isSuccess: true, data: { pages: [{ removals }] } });
  const recovery = ready([{ id: 'checking', name: 'Private checking', currency: 'USD', removed_at: '2026-12-23T15:00:00Z' }]);

  const first = render(ready([]));
  assert.match(first, /<h2>Add your first account<\/h2>.*Add manual account.*Import statements.*Open Budget.*Credit center shortcut/);
  assert.doesNotMatch(first, /Recover an account|Review removed accounts/);
  const returning = render(recovery);
  assert.match(returning, /<h1>Accounts<\/h1>.*<h2>Recover an account<\/h2>.*restore it privately.*Review removed accounts.*<h2>Add an account<\/h2>.*Add manual account/);
  assert.doesNotMatch(returning, /Add your first account|Private checking/);
  assert.deepEqual(listKey, ['recent-manual-account-removals', 'reader', 'home']);
  assert.equal(previewEnabled, false);
  actions.get('Review removed accounts')();
  assert.equal(retry, 1);
  assert.match(render({ ...recovery, isFetching: true }), /Checking recent removals/);
  render(recovery);
  actions.get('Review recovery for Private checking')();
  render(recovery);
  assert.equal(previewEnabled, true);

  for (const state of [{ isPending: true }, { ...recovery, isPlaceholderData: true },
    { ...recovery, isError: true }, { ...recovery, isPaused: true }]) {
    slots.length = 0;
    const unavailable = render(state);
    assert.doesNotMatch(unavailable, /Review removed accounts|Private checking|Add your first account/);
    assert.match(unavailable, /Add an account.*Add manual account.*Import statements.*Open Budget/);
    if (state.isError || state.isPaused) assert.match(unavailable, /Couldn’t check for recently removed accounts/);
  }

  slots.length = 0;
  let consumed = 0;
  const consume = () => { consumed++; };
  const placeholder = { ...recovery, isPlaceholderData: true };
  render(placeholder, consume);
  const pendingReview = render(placeholder, consume);
  assert.match(pendingReview, /Recently removed accounts.*Checking recent removals/);
  assert.doesNotMatch(pendingReview, /Private checking|Restore privately/);
  assert.equal(consumed, 1);
  assert.match(render({ ...recovery, isError: true }), /Recently removed accounts.*Could not load recent removals/);
  assert.match(render(ready([])), /No accounts are available for recovery/);
  assert.match(render(recovery), /Review recovery for Private checking/);
  assert.equal(previewEnabled, false);
  assert.equal(actions.has('Restore privately'), false);
  actions.get('Close review')();
  assert.doesNotMatch(render(recovery), /Recently removed accounts.*Private checking/);
});

test('the empty Overview shows the monthly budget, lets the reader skip and reopen setup, then guides first entry', async (context) => {
  const actions = new Map();
  const buttons = new Map();
  const controlRows = [];
  let accountFreeHeaderControls;
  const routes = [];
  const calls = new Map();
  const slots = [];
  const effects = [];
  const focused = [];
  const scrolled = [];
  const routeFocus = [];
  const historyFrames = new Map();
  const navigationBlur = new Set();
  let activityHeading;
  let frameId = 0;
  let historyPicker;
  let historyDismissal;
  let dismissOptions;
  let refreshing = false;
  let syncNotice;
  let reloadCalls = 0;
  let bankSyncCalls = 0;
  let pullRefresh;
  let editCalls = 0;
  let editorReturnSection;
  let slot = 0;
  let width = 390;
  let height = 844;
  let fontScale = 1;
  let measureContent;
  let measureTextScale;
  let cardGroups;
  let overviewHeader;
  let chartReveal;
  const descriptions = new Map();
  let reportingDate = '2026-12-21';
  let dashboardFocused = true;
  let session = {};
  let verifiedHousehold = 'home';
  let dashboardTask;
  let online = true;
  let privacyReady = true;
  let overviewCards = overviewLayout.DEFAULT_OVERVIEW;
  let toolbarOffset = 140;
  const privacyWrites = [];
  const document = { visibilityState: 'visible', querySelectorAll: () => [] };
  class Control {
    constructor(name, id = '') { this.name = name; this.id = id; }
    ownerDocument = document;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus() { document.activeElement = this; focused.push(this.name); }
    scrollIntoView() { scrolled.push(this.name); }
    measureLayout(_content, callback) { callback(0, toolbarOffset); }
  }
  document.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
  document.body = new Control('body');
  document.activeElement = document.body;
  const setFocus = (name) => new Control(name);
  const attach = (ref, name) => {
    if (typeof ref === 'function') ref(setFocus(name));
    else if (ref) ref.current = setFocus(name);
  };
  const successful = (data) => ({ data, isSuccess: true, refetch: empty });
  const query = (name) => () => ({ queryKey: [name] });
  const reads = {
    profile: successful({ id: 'reader', household_id: 'home', timezone: 'UTC', currency: 'USD' }),
    accounts: successful([]), plans: successful([]), cap: successful(null), targets: successful([]),
    reports: successful({ transactions: [], categories: [], groups: [] }), categories: successful([]),
    activity: successful({ pages: [{ transactions: [], nextPage: null }] }),
    review: successful({ pages: [{ transactions: [], nextPage: null }] }),
    'recent-manual-account-removals': successful({ pages: [{ removals: [] }] }),
  };
  const ui = {
    Button: (props) => {
      const { label, accessibilityLabel = label, onPress, ref } = props;
      buttons.set(label, { ...props, accessibilityLabel });
      actions.set(label, onPress);
      attach(ref, label);
      return label;
    },
    Card: pass, IconBadge: empty, ErrorNotice: ({ message, onRetry }) => onRetry ? `${message} Try again` : message,
    IconButton: ({ label, className, ref, onPress }) => {
      actions.set(label, onPress);
      attach(ref, label);
      return createElement('button', { 'aria-label': label, className });
    },
    PageHeader: ({ title, action }) => createElement('header', null, createElement('h1', null, title), action),
    Money: ({ cents }) => formatMoney(cents), Screen: pass, Skeleton: empty,
  };
  const react = {
    useId,
    useState(initial) {
      const index = slot++;
      if (!(index in slots)) slots[index] = initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef(initial) { return react.useState({ current: initial })[0]; },
    useCallback: (callback) => callback,
    useEffect(effect) { effects.push(effect); },
    useLayoutEffect(effect) { effects.push(effect); },
    useMemo: (calculate) => calculate(),
    useSyncExternalStore: (_subscribe, getSnapshot) => getSnapshot(),
  };
  const native = {
    Platform: { OS: 'web' }, AppState: { currentState: 'active' }, Keyboard: { dismiss: empty },
    View: ({ className, onLayout, onKeyUp, children, ref, dataSet, testID }) => {
      if (testID === 'overview-account-setup') return createElement('section', {
        'data-overview-setup': className.includes('flex-row') ? 'side-by-side' : 'stacked',
      }, children);
      if (ref) ref.current = { measureInWindow: (complete) => complete(0, 0, width, 1200) };
      if (onKeyUp && className === 'gap-2 pb-3 sm:pb-5') dismissOptions = onKeyUp;
      if (className === 'absolute h-px w-4 opacity-0') measureTextScale = onLayout;
      if (className?.includes('justify-between gap-[4px]')) controlRows.push(children.filter(Boolean));
      if (Array.isArray(children) && children.some((child) => child?.props?.accessibilityLabel === 'Overview controls')) {
        accountFreeHeaderControls = children;
      }
      if (className?.includes('gap-y-3 pt-4')) {
        overviewHeader = children;
        return createElement('header', { 'data-overview-toolbar': true }, children);
      }
      if (className === 'gap-3 sm:gap-5' && onLayout) {
        measureContent = onLayout;
        cardGroups = children.flat().filter((row) => row?.props?.dataSet?.overviewCardGroup).map((row) => [
          row.key, row.props.children.filter(Boolean).map((column) => [
            column.key, column.props.children.map((card) => card.key),
          ]),
        ]);
      }
      if (dataSet?.overviewGrid) return createElement('section', { 'data-overview-grid': dataSet.overviewGrid }, children);
      if (dataSet?.overviewCard) return createElement('div', { 'data-overview-card': dataSet.overviewCard }, children);
      if (className?.startsWith('gap-3 sm:gap-5 flex-row items-')) return createElement('section', {
        'data-overview-row': 'side-by-side', 'data-overview-stretch': className.endsWith('items-stretch'),
      }, children);
      if (className === 'gap-3 sm:gap-5 ') return createElement('section', { 'data-overview-row': 'stacked' }, children);
      return children;
    },
    ScrollView: ({ children, ref, refreshControl }) => {
      const viewport = { measureInWindow: (complete) => complete(0, 0, width, height - 56) };
      if (ref) ref.current = { getNativeScrollRef: () => viewport, scrollTo: (options) => scrolled.push(options) };
      if (refreshControl) pullRefresh = refreshControl.props.onRefresh;
      return children;
    }, RefreshControl: empty,
    AccessibilityInfo: { sendAccessibilityEvent: (target, event) => focused.push([target.name, event]) },
    Text: ({ children, ref, nativeID, className, 'aria-hidden': hidden }) => {
      if (children === 'Recent activity') activityHeading = ref;
      attach(ref, children);
      if (nativeID && className === 'sr-only') {
        descriptions.set(nativeID, { text: children, hidden });
        return null;
      }
      return children;
    },
    Pressable: (props) => {
      if (props.accessibilityLabel) {
        actions.set(props.accessibilityLabel, props.onPress);
        buttons.set(props.accessibilityLabel, props);
        attach(props.ref, props.accessibilityLabel);
      }
      return props.children;
    },
    useWindowDimensions: () => ({ width, height, fontScale }),
  };
  const inline = loadOverview('../../lib/useInlineFocus.ts', { react, 'react-native': native },
    { document: { visibilityState: 'visible', activeElement: null, body: null } });
  const core = {
    ...dates, ...reports, ...manualAccounts, BUDGET_CURRENCY, isBudgetCategory, monthlyBudget, formatMoney, addBillDays, recurringTotals,
    accountsQuery: query('accounts'), profileQuery: query('profile'), budgetMonthCapQuery: query('cap'),
    budgetPlansQuery: query('plans'), budgetIrregularTargetsQuery: query('targets'), categoriesQuery: query('categories'),
    transactionsQuery: (_client, options) => ({ queryKey: [options.needsReview ? 'review' : 'activity'] }),
    queryKeys: { earliestFinancialActivity: [], financialChart: () => ['chart'] },
    summarizeNetWorth: () => ({}), hydrateTransactions: (rows) => rows,
  };
  let profileRefresh;
  const read = ({ queryKey: [name], enabled, refetchInterval }) => {
    if (name === 'profile') profileRefresh = refetchInterval;
    calls.set(name, enabled);
    return reads[name] ?? successful(undefined);
  };
  const router = { navigate: (href) => routes.push(href), setParams: ({ task }) => { dashboardTask = task; } };
  const navigation = {
    isFocused: () => dashboardFocused,
    addListener(event, callback) {
      assert.equal(event, 'blur');
      navigationBlur.add(callback);
      return () => navigationBlur.delete(callback);
    },
  };
  const shared = {
    react, 'react-native': native, 'react-native-safe-area-context': { SafeAreaView: pass },
    'expo-router': { useRouter: () => router, useNavigation: () => navigation, useIsFocused: () => dashboardFocused,
      useLocalSearchParams: () => ({ task: dashboardTask }),
      useFocusEffect: (effect) => { if (dashboardFocused) effects.push(effect); } },
    '../../lib/routeModal': { useRouteModal: () => (href, opener, fallback) => {
      routeFocus.push({ opener, fallback });
      routes.push(href);
    } },
    '@mintea/core': core, '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) }, '../ui': ui,
  };
  const setup = loadOverview('Welcome.tsx', {
    ...shared, '../PlaidConnectOptions': { PlaidConnectionFeedback: empty },
    './FirstBankAction': { FirstBankAction: ({ setupActions }) => setupActions },
    './WelcomeIllustration': { WelcomeIllustration: empty },
  });
  const monthly = loadOverview('MonthlyCards.tsx', {
    ...shared, 'react-native-svg': { __esModule: true, default: empty, Path: empty }, '../../lib/overview': overview,
    '../reports/spendingDisplay': {}, '../reports/savingsRatePresentation': savingsRates,
    '../reports/SavingsRateDetails': { SavingsRateDetails: () => 'Show savings rate' },
  });
  const actualActions = loadOverview('OverviewActions.tsx', shared);
  const actualActivity = loadOverview('Activity.tsx', shared);
  const incomeReview = loadOverview('../UncategorizedIncomeReview.tsx', {
    '@mintea/core': core, 'react-native': native, './SpendingTransactions': { SpendingTransactions: empty },
    './reports/savingsRatePresentation': savingsRates,
  });
  const breakpoints = loadOverview('../../lib/breakpoints.ts', shared);
  let evidenceAccounts;
  let noBalanceHistory;
  let chartAllowsPreview;
  let mountedBalanceTriggers = [];
  let hideDetails = false;
  let recurringBills = {};
  let verifyBillHistory;
  let checkingBillsForOverview;
  let privateBillsStatus;
  const frames = {
    requestAnimationFrame: (callback) => { historyFrames.set(++frameId, callback); return frameId; },
    cancelAnimationFrame: (frame) => historyFrames.delete(frame),
  };
  const { default: Dashboard } = loadOverview('../../app/(tabs)/dashboard.tsx', {
    ...shared, '@tanstack/react-query': { useQuery: read, useInfiniteQuery: read, onlineManager: { isOnline: () => online } },
    '../../lib/auth': { useAuth: () => {
      const scope = session;
      return { queryViewer: 'reader', isCurrentSession: () => scope === session };
    }, useClient: empty },
    '../../lib/breakpoints': breakpoints,
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({
      managed: true, monitor: { lastVerifiedHousehold: () => verifiedHousehold },
    }) },
    '../../lib/useEvidenceFocus': loadOverview('../../lib/useEvidenceFocus.ts', {
      ...shared, './modalRouteFocus': modalRouteFocus,
    }, { ...frames, setTimeout: empty }),
    '../../lib/modalRouteFocus': modalRouteFocus,
    '../../components/settings/nativeSettingsFocus': { focusNativeSetting },
    '../../lib/recentManualAccountRemovals': removalQueries,
    '../../lib/todayBalanceStatus': todayBalanceStatus,
    '../../lib/workspaceCommands': { reviewRemovedAccountsCommand },
    '../../lib/overview': overview, '../../lib/overviewLayout': overviewLayout, '../../lib/useInlineFocus': inline,
    '../../lib/useIosDismissalRecovery': { useIosDismissalRecovery: (attempt, cancel) => {
      historyDismissal = attempt ? () => cancel(attempt) : null;
    } },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useAccountDisambiguation': loadOverview('../../lib/useAccountDisambiguation.ts', {
      react, '@tanstack/react-query': { useQuery: () => ({}) }, '@mintea/core': { plaidItemsQuery: empty },
      './accountDisambiguation': accountDisambiguation, './auth': { useAuth: () => ({ queryViewer: 'reader' }) },
      './bankConnectionLabels': {},
    }),
    '../../lib/useReportingDate': {
      ...loadOverview('../../lib/useReportingDate.ts', shared),
      useReportingDate: () => reportingDate,
    },
    '../../lib/recurringBills': { useRecurringBills: (_review, _comparison, verifyHistory, focused) => {
      verifyBillHistory = verifyHistory;
      checkingBillsForOverview = focused;
      return recurringBills;
    } },
    '../../lib/usePlanningWorkspace': { usePlanningWorkspace: () => ({ sync: { goals: [] }, localGoals: [] }) },
    '../../lib/choiceKeyboard': {}, '../../components/transactionPresentation': { transactionCategoryLabel: () => 'Uncategorized' },
    '../../components/overview/TrendControls': {}, '../../components/ui': ui,
    '../../components/AppNavigation': { ProfileShortcut: ({ placement, current, compact }) =>
      createElement('a', { 'data-placement': placement, 'data-source': current }, compact ? 'Profile icon' : 'Profile') },
    '../../components/navigation/WorkspaceSearch': { WorkspaceSearchButton: ({ placement, short }) =>
      createElement('button', { 'data-placement': placement }, short ? 'Search icon' : 'Search') },
    '../../components/planning/planNavigation': { initialGoalLocation: () => 'local' },
    '../../components/overview/OverviewLayoutEditor': { useOverviewLayout: (_user, section) => {
      editorReturnSection = section;
      return { ready: true, layout: overviewCards, edit: () => { editCalls++; } };
    } },
    '../../components/overview/OverviewPrivacyProvider': { useOverviewPrivacy: () => ({ ready: privacyReady, hidden: hideDetails,
      setHidden: (next) => { hideDetails = next; privacyWrites.push(next); } }) },
    '../../components/overview/PrivateOverview': { PrivateOverview: ({ bills }) => {
      privateBillsStatus = bills;
      return 'Details hidden';
    } },
    '../../components/overview/OverviewActions': actualActions, '../../components/overview/overviewReadScope': overviewReadScope,
    '../../components/overview/BalanceChanges': {}, '../../components/overview/OverviewDetails': { TopSpending: empty, AccountBalances: empty },
    '../../components/overview/TrendPanel': { DEFAULT_TREND_DISPLAY: { metric: 'netWorth' }, TrendPanel: ({
      noBalanceHistory: emptyHistory, todayBalance, updateBalance, earlierBalances, onCurrency, openAccounts, openCombined, allowPreview, revealChart,
    }) => {
      noBalanceHistory = emptyHistory;
      chartAllowsPreview = allowPreview;
      chartReveal = revealChart;
      actions.set('View accounts in selected currency', openAccounts);
      actions.set('All currencies in Accounts', openCombined);
      actions.set('Select trend currency', onCurrency);
      const balanceAction = todayBalance ?? earlierBalances;
      const balanceActions = [balanceAction,
        todayBalance && earlierBalances?.showAlongsideToday ? earlierBalances : null, updateBalance].filter(Boolean);
      const triggers = balanceActions.map(({ trigger }) => trigger);
      for (const trigger of mountedBalanceTriggers) if (!triggers.includes(trigger)) trigger.current = null;
      mountedBalanceTriggers = triggers;
      for (const action of balanceActions) {
        attach(action.trigger, action.label);
        actions.set(action.label, action.open);
      }
      return 'Balance chart';
    } },
    '../../components/AccountPicker': { AccountPicker: (props) => { historyPicker = props; return null; } },
    '../../components/overview/MonthlyCards': monthly,
    '../../components/UncategorizedIncomeReview': incomeReview,
    '../../components/SpendingTransactions': { SpendingEvidenceAccounts: ({ accounts, children }) => { evidenceAccounts = accounts; return children; } },
    '../../components/overview/Activity': actualActivity,
    '../../components/AccountRefresh': { useAccountRefresh: () => ({
      refreshing, reloading: refreshing, syncingBanks: refreshing, reload: () => { reloadCalls++; }, refresh: () => { bankSyncCalls++; },
      notice: syncNotice,
    }), RefreshFeedback: empty },
    '../../components/PlaidConnectOptions': { PlaidConnectionFeedback: empty }, '../../components/overview/Welcome': setup,
  }, { ...frames, document, HTMLElement: Control });
  function render() {
    slot = 0;
    actions.clear();
    const priorImportRef = (buttons.get('Import statement') ?? buttons.get('Import transactions'))?.ref;
    if (priorImportRef) priorImportRef.current = null;
    if (activityHeading) activityHeading.current = null;
    buttons.clear();
    descriptions.clear();
    controlRows.length = 0;
    accountFreeHeaderControls = undefined;
    calls.clear();
    const html = renderToStaticMarkup(createElement(Dashboard));
    for (const effect of effects.splice(0)) effect();
    return html;
  }

  reads.accounts = { isPending: true };
  assert.match(render(), /<h1>Overview<\/h1><button data-placement="overview">Search<\/button>.*data-source="dashboard">Profile<\/a>.*Loading overview/);
  reads.accounts = { isError: true };
  assert.match(render(), /data-source="dashboard">Profile<\/a>.*accounts couldn’t load/);
  reads.accounts = { isPending: true };
  width = 768;
  assert.doesNotMatch(render(), /data-placement/);
  width = 390;
  reads.accounts = successful([]);
  recurringBills = { data: { accounts: [], tracked: [], upcoming: [], today: reportingDate },
    verifiedScope: { userId: 'reader', householdId: 'home' }, historyStatus: 'ready', hasSavedBillSchedules: true };
  const first = render();
  assert.match(first, /Overview.*<button data-placement="overview">Search<\/button>.*data-source="dashboard">Profile<\/a>.*Account setup/);
  assert.match(first, /Account setup.*Add manual account.*December budget.*Set your first monthly cap/);
  actions.get('Set your first monthly cap for December')();
  assert.deepEqual(routes.pop(), { pathname: '/(tabs)/budget', params: { fromOverview: 'starter' } });
  assert.doesNotMatch(first, /Balance chart|Recent activity|December cash flow|Review removed accounts|Open Budget|Weekly review/);
  assert.equal(calls.get('chart'), false);
  assert.equal(calls.get('activity'), false);
  assert.equal(calls.get('review'), false);
  assert.equal(calls.get('recent-manual-account-removals'), true);
  await context.test('verified empty phones place the date with the existing controls when it fits', () => {
    for (const phoneWidth of [320, 390]) {
      width = phoneWidth;
      measureContent({ nativeEvent: { layout: { width: width - 32 } } });
      const normal = render();
      const [date, weekly, settings] = accountFreeHeaderControls;
      assert.equal(date.props.children, formatCompactDate(reportingDate));
      assert.ok(!weekly);
      assert.equal(settings.props.accessibilityLabel, 'Overview controls');
      assert.equal(normal.split(formatCompactDate(reportingDate)).length, 2);
      assert.match(normal, /Overview.*Profile.*Hide overview details.*Tools.*Account setup/);
      assert.equal(normal.match(/>Tools/g)?.length, 1);
      assert.equal(buttons.get('Tools').accessibilityState.expanded, false);
      fontScale = 2;
      const enlarged = render();
      assert.equal(accountFreeHeaderControls[0], null);
      assert.equal(enlarged.split(formatShortDate(reportingDate)).length, 2);
      assert.match(enlarged, /Profile.*Hide overview details.*Tools.*Account setup/);
      fontScale = 1;
    }

    actions.get('Tools')();
    assert.match(render(), /ToolsEdit overviewRefresh overview/);
    dismissOptions({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
    assert.doesNotMatch(render(), /Edit overview|Refresh overview/);
    assert.equal(focused.at(-1), 'Tools');

    actions.get('Hide overview details')();
    assert.match(render(), /Show overview details.*Tools.*Details hidden/);
    assert.doesNotMatch(render(), /Account setup/);
    actions.get('Show overview details')();

    privacyReady = false;
    assert.match(render(), /Loading overview preferences/);
    assert.equal(accountFreeHeaderControls[0], null);
    privacyReady = true;

    width = 667;
    height = 230;
    measureContent({ nativeEvent: { layout: { width: 635 } } });
    const shallow = render();
    assert.equal(accountFreeHeaderControls[0], null);
    assert.doesNotMatch(shallow, /Dec 21/);
    assert.match(shallow, /Overview.*Profile icon.*Hide overview details.*Tools.*Add manual account/);
    width = 390;
    height = 844;
    measureContent({ nativeEvent: { layout: { width: 358 } } });
    render();
  });
  await context.test('returning to Overview replaces a background read that predates a calendar edit', async () => {
    const previous = reads.profile;
    const cache = new QueryClient();
    const key = ['profile'];
    const old = Promise.withResolvers();
    const updated = { ...previous.data, timezone: 'America/Los_Angeles' };
    cache.setQueryData(key, previous.data);
    let requests = 0;
    const observer = new QueryObserver(cache, {
      queryKey: key, retry: false, staleTime: 300_000,
      queryFn: () => ++requests === 1 ? old.promise : updated,
    });
    const stop = observer.subscribe(() => {});
    try {
      reads.profile = { ...previous, refetch: observer.refetch };
      dashboardFocused = false;
      const pending = observer.refetch();
      render();
      assert.equal(requests, 1);
      dashboardFocused = true;
      render();
      assert.equal(requests, 2);
      old.resolve(previous.data);
      await pending;
      assert.deepEqual(cache.getQueryData(key), updated);
      assert.equal(bankSyncCalls, 0);
    } finally {
      old.resolve(previous.data);
      stop();
      cache.clear();
      reads.profile = previous;
      dashboardFocused = true;
    }
  });
  const unlinkedPlan = { state: 'tracked', user_id: 'reader', household_id: 'home', currency: 'USD' };
  recurringBills.data.tracked = [{ plan: { ...unlinkedPlan, account_id: 'removed-account' } }];
  assert.doesNotMatch(render(), /Weekly review/);
  recurringBills.data.tracked = [{ plan: unlinkedPlan }];
  await context.test('bill-only Weekly review waits for verified schedules and hides stale links in Tools', () => {
    const ready = recurringBills;
    fontScale = 2;
    render();
    assert.equal(verifyBillHistory, true);
    assert.equal(checkingBillsForOverview, true);
    actions.get('Tools')();
    assert.match(render(), /Weekly review/);
    for (const unresolved of [
      { hasSavedBillSchedules: undefined }, { historyStatus: 'checking' }, { isRefreshing: true },
      { historyStatus: 'partial' }, { historyStatus: 'unavailable' }, { offline: true },
      { verifiedScope: { userId: 'reader', householdId: 'former-household' } },
      { data: { ...ready.data, today: '2026-12-20' } },
    ]) {
      recurringBills = { ...ready, ...unresolved };
      assert.doesNotMatch(render(), /Weekly review/);
      assert.equal(actions.has('Weekly review'), false);
      assert.equal(buttons.get('Tools').accessibilityHint, undefined);
    }
    recurringBills = ready;
    dashboardFocused = false;
    assert.doesNotMatch(render(), /Weekly review/);
    assert.equal(checkingBillsForOverview, false);
    assert.equal(profileRefresh, undefined);
    dashboardFocused = true;
    online = false;
    assert.doesNotMatch(render(), /Weekly review/);
    assert.equal(checkingBillsForOverview, false);
    assert.equal(profileRefresh, 300_000);
    online = true;
    assert.match(render(), /Weekly review/);
    actions.get('Tools')();
    fontScale = 1;
  });
  for (const [phoneWidth, scale] of [[320, 1], [360, 1], [375, 1], [390, 1], [320, 2], [390, 2]]) {
    width = phoneWidth;
    fontScale = scale;
    measureContent({ nativeEvent: { layout: { width: phoneWidth - 32 } } });
    const collapsed = render();
    if (scale === 2) {
      assert.equal(controlRows.length, 0);
      assert.doesNotMatch(collapsed, /Weekly review/);
      actions.get('Tools')();
      assert.match(render(), /ToolsWeekly reviewEdit overviewRefresh overview/);
      actions.get('Weekly review')();
      assert.equal(routes.pop(), '/review');
      assert.equal(routeFocus.pop().opener.name, 'Tools');
      assert.doesNotMatch(render(), /Weekly review/);
      continue;
    }
    assert.equal(controlRows.length, 1);
    const [review, group] = controlRows[0];
    assert.equal(review.props.label, 'Weekly review');
    assert.equal(buttons.get('Weekly review').accessibilityLabel, 'Weekly review');
    assert.match(review.props.className, /min-h-11/);
    assert.match(group.props.className, /shrink-0 flex-row/);
    assert.match(group.props.className, /rounded-xl bg-ink-100\/75 dark:bg-ink-900/);
    assert.equal(group.props.accessibilityLabel, 'Overview controls');
    const [privacy, options] = group.props.children.filter(Boolean);
    assert.equal(privacy.props.label, 'Hide overview details');
    assert.equal(options.props.accessibilityLabel, 'Tools');
    assert.equal(options.props.children[0].props.children, 'Tools');
    assert.match(options.props.className, /min-h-\[44px\] min-w-\[48px\]/);
    assert.equal(options.props.accessibilityState.expanded, false);
  }
  fontScale = 1;
  measureContent({ nativeEvent: { layout: { width: 0 } } });
  width = 1200;
  const desktopEmpty = render();
  assert.match(desktopEmpty, /Overview.*Weekly review.*Add your first account/);
  assert.doesNotMatch(desktopEmpty, /data-placement|Add transaction/);
  const reviewOpener = setFocus('Weekly review');
  actions.get('Weekly review')({ currentTarget: reviewOpener });
  assert.equal(routes.pop(), '/review');
  const reviewFocus = routeFocus.pop();
  assert.equal(reviewFocus.opener, reviewOpener);
  reviewFocus.fallback().focus();
  assert.equal(focused.at(-1), 'Overview');
  recurringBills.data.tracked = [];
  assert.doesNotMatch(render(), /Open Budget|Weekly review/);
  await context.test('wide empty Overview puts one ready Budget card alongside setup and reflows it in place', () => {
    measureContent({ nativeEvent: { layout: { width: 914 } } });
    const wide = render();
    assert.match(wide, /data-overview-setup="side-by-side".*Add manual account.*data-overview-card="budget".*Set your first monthly cap/);
    assert.equal(wide.match(/data-overview-card="budget"/g)?.length, 1);
    const cap = reads.cap;
    reads.cap = successful({ cap_cents: 15_000 });
    assert.match(render(), /data-overview-setup="side-by-side".*December budget.*\$150\.00.*Left under the cap/);

    fontScale = 2;
    assert.match(render(), /data-overview-setup="stacked".*Add manual account.*data-overview-card="budget".*\$150\.00/);
    fontScale = 1;
    measureContent({ nativeEvent: { layout: { width: 860 } } });
    assert.match(render(), /data-overview-setup="stacked".*data-overview-card="budget"/);
    measureContent({ nativeEvent: { layout: { width: 914 } } });
    render();

    actions.get('Skip for now')();
    assert.match(render(), /data-overview-setup="stacked".*Show account setup.*data-overview-card="budget".*\$150\.00/);
    assert.equal(focused.at(-1), 'Show account setup');
    actions.get('Show account setup')();
    assert.match(render(), /data-overview-setup="side-by-side".*Add manual account.*\$150\.00/);
    assert.equal(focused.at(-1), 'Add your first account');

    hideDetails = true;
    assert.doesNotMatch(render(), /data-overview-setup|Add manual account|\$150\.00/);
    hideDetails = false;
    overviewCards = { ...overviewCards, hidden: [...overviewCards.hidden, 'budget'] };
    const hiddenBudget = render();
    assert.match(hiddenBudget, /data-overview-setup="stacked".*Open Budget/);
    assert.doesNotMatch(hiddenBudget, /data-overview-card="budget"|\$150\.00/);
    overviewCards = overviewLayout.DEFAULT_OVERVIEW;

    reads.cap = { isPending: true };
    assert.match(render(), /data-overview-setup="stacked".*data-overview-card="budget"/);
    reads.cap = { isError: true };
    assert.match(render(), /data-overview-setup="stacked".*Open Budget.*Your budget couldn’t load/);
    reads.cap = cap;
    measureContent({ nativeEvent: { layout: { width: 0 } } });
    render();
  });
  recurringBills = {};
  width = 390;
  const emptyRemovals = reads['recent-manual-account-removals'];
  const returning = successful({ pages: [{ removals: [{ name: 'Private recovered checking' }] }] });
  reads['recent-manual-account-removals'] = returning;
  const recovery = render();
  assert.match(recovery, /Account setup.*Review removed accounts.*Add manual account/);
  assert.doesNotMatch(recovery, /Private recovered checking|Add your first account/);
  actions.get('Review removed accounts')();
  const reviewRoute = routes.pop();
  assert.deepEqual(reviewRoute, { pathname: '/(tabs)/accounts', params: { reviewRemoved: '1' } });
  assert.deepEqual(reviewRoute, searchWorkspaceCommands('Review removed accounts')[0]?.href);
  for (const unconfirmed of [{ isPending: true }, { ...returning, isPaused: true }, { ...returning, isPlaceholderData: true }]) {
    reads['recent-manual-account-removals'] = unconfirmed;
    const pending = render();
    assert.match(pending, /Account setup.*Add manual account/);
    assert.doesNotMatch(pending, /Review removed accounts|Private recovered checking/);
  }
  reads['recent-manual-account-removals'] = emptyRemovals;
  const completeCap = reads.cap;
  reads.cap = { isError: true };
  assert.match(render(), /Open Budget.*Your budget couldn’t load/);
  actions.get('Open Budget')();
  assert.deepEqual(routes.pop(), { pathname: '/(tabs)/budget', params: { fromOverview: '1' } });
  reads.cap = completeCap;
  width = 320;
  assert.match(render(), /Account setup.*Skip for now.*Add manual account.*Import statements/);
  reads.cap = successful({ cap_cents: 15_000 });
  actions.get('Skip for now')();
  const skipped = render();
  assert.doesNotMatch(skipped, /Account setup|Add manual account|Review removed accounts|Set your first monthly cap/);
  assert.equal(calls.get('recent-manual-account-removals'), false);
  assert.match(skipped, /Show account setup.*December budget.*\$150\.00.*Left under the cap/);
  assert.doesNotMatch(skipped, /Open Budget|Weekly review/);
  assert.equal(focused.at(-1), 'Show account setup');
  actions.get('Show account setup')();
  assert.match(render(), /Account setup.*December budget.*\$150\.00/);
  assert.equal(focused.at(-1), 'Account setup');
  width = 390;
  actions.get('Add manual account')();
  assert.deepEqual(routes.pop(), { pathname: '/account/new', params: { recordActivity: '1' } });
  hideDetails = true;
  assert.doesNotMatch(render(), /Account setup|Add manual account|Import statements|\$150\.00|Weekly review/);
  hideDetails = false;
  reads.accounts = { ...successful([]), isPaused: true };
  const paused = render();
  assert.doesNotMatch(paused, /Account setup|Review removed accounts|December budget/);
  assert.match(paused, /Search<\/button>.*Reconnect to load your overview/);

  const hiddenLedger = account('hidden-cash', { household_id: 'home', owner_user_id: 'reader',
    visibility: 'private', is_manual: true, is_hidden: true, currency: 'CAD' });
  reads.accounts = successful([hiddenLedger]);
  assert.match(render(), /Review accounts/);
  assert.equal(actions.has('Add manual account'), false);
  actions.get('Review accounts')();
  assert.deepEqual(routes.pop(), { pathname: '/(tabs)/accounts', params: { currency: 'combined', reviewHidden: '1' } });
  hideDetails = true;
  assert.doesNotMatch(render(), /Review accounts|hidden-cash/);
  hideDetails = false;

  const cash = account('cash', { household_id: 'home', owner_user_id: 'reader',
    visibility: 'private', is_manual: true, current_balance_cents: 0 });
  reads.accounts = successful([cash, hiddenLedger]);
  assert.match(render(), /Add your first transaction/);
  assert.equal(actions.has('Review accounts'), false);
  reads.accounts = successful([cash]);
  const opened = render();
  assert.match(opened, /Search<\/button>.*Add your first transaction/);
  assert.match(opened, /Add your first transaction.*Balance chart.*Recent activity.*No activity yet.*Opening balances are tracked separately.*Import statement/);
  await context.test('Overview supplies a chart reveal at 320 × 568 and keeps it scoped to the current route', () => {
    const previousSize = { width, height };
    const control = { measureLayout: (_parent, done) => done(0, 210, 144, 44) };
    const plot = { measureLayout: (_parent, done) => done(0, 460, 288, 108) };
    const startingScrolls = scrolled.length;
    try {
      width = 320;
      height = 568;
      render();
      chartReveal(control, plot, () => true);
      assert.deepEqual(scrolled.slice(startingScrolls), [{ y: 64, animated: false }]);
      chartReveal(control, plot, () => false);
      dashboardFocused = false;
      chartReveal(control, plot, () => true);
      assert.equal(scrolled.length, startingScrolls + 1);
      dashboardFocused = true;
      width = 1280;
      height = 720;
      render();
      assert.equal(chartReveal, undefined);
    } finally {
      ({ width, height } = previousSize);
      dashboardFocused = true;
      render();
    }
  });
  assert.equal(buttons.get('Import statement').variant, 'ghost');
  assert.equal(buttons.get('Import statement').describedBy, undefined);
  assert.equal(actions.has('Weekly review'), false);
  assert.equal(buttons.get('Tools').accessibilityHint, 'Includes Weekly review');
  actions.get('Tools')();
  assert.match(render(), /ToolsWeekly reviewEdit overviewRefresh overview/);
  actions.get('Tools')();
  assert.doesNotMatch(opened, /Add your first account|Review removed accounts|Show account setup/);
  // Landscape still needs phone controls when the reader enlarges text.
  width = 660;
  height = 340;
  fontScale = 2;
  measureContent({ nativeEvent: { layout: { width: 548 } } });
  const landscape = render();
  assert.match(landscape, /Profile icon<\/a>.*Add.*Hide overview details.*Tools/);
  assert.doesNotMatch(landscape, /Weekly review/);
  assert.equal(buttons.get('Tools').accessibilityHint, 'Includes Weekly review');
  assert.equal(buttons.has('Add your first transaction'), true);
  assert.equal(chartAllowsPreview, true);
  fontScale = 1;
  width = 667;
  height = 375;
  render();
  assert.equal(chartAllowsPreview, true);
  width = 844;
  height = 390;
  render();
  assert.equal(chartAllowsPreview, true);
  width = 1024;
  render();
  assert.equal(chartAllowsPreview, false);
  height = 844;
  width = 390;
  fontScale = 1;
  measureContent({ nativeEvent: { layout: { width: 0 } } });
  render();
  assert.equal(calls.get('recent-manual-account-removals'), false);
  actions.get('View accounts in selected currency')();
  assert.deepEqual(routes.pop(), { pathname: '/(tabs)/accounts', params: { currency: 'USD', fromOverview: '1' } });
  actions.get('All currencies in Accounts')();
  assert.deepEqual(routes.pop(), { pathname: '/(tabs)/accounts', params: { currency: 'combined', fromOverview: '1' } });
  width = 1100;
  const desktopWithAccount = render();
  assert.doesNotMatch(desktopWithAccount, /data-placement/);
  assert.equal(desktopWithAccount.match(/Weekly review/g)?.length, 1);
  width = 390;
  render();
  actions.get('Add your first transaction')();
  assert.equal(routes.pop(), '/transaction/new');

  const purchase = { id: 'first', account_id: 'cash', household_id: 'home', date: '2026-12-21',
    currency: 'USD', amount_cents: -1_275, description: 'Groceries' };

  await context.test('Upcoming bills withholds cached rows, totals and empty claims until the current day and scope are verified', () => {
    const [source] = reads.accounts.data;
    const entry = { date: '2026-12-24', amountCents: 1972,
      bill: { id: 'utility', name: 'Utility bill', currency: 'USD', accountId: source.id, plan: {} } };
    const ready = { data: { accounts: [source], tracked: [], upcoming: [entry], today: reportingDate },
      verifiedScope: { userId: 'reader', householdId: 'home' }, historyStatus: 'ready', hasSavedBillSchedules: true };
    recurringBills = ready;
    assert.match(render(), /Upcoming bills.*Utility bill.*30-day totals.*19\.72/);
    for (const [unresolved, status] of [
      [{ isRefreshing: true }, /Checking upcoming bills/],
      [{ hasSavedBillSchedules: undefined }, /Checking upcoming bills/],
      [{ historyStatus: 'checking', data: { ...ready.data, truncated: true } }, /Checking upcoming bills/],
      [{ historyStatus: 'partial', isRefreshing: true }, /Some history is unavailable/],
      [{ historyStatus: 'unavailable', isRefreshing: true }, /Bill estimates couldn’t load/],
      [{ offline: true, historyStatus: 'partial' }, /Reconnect to check upcoming bills/],
      [{ verifiedScope: { userId: 'previous-reader', householdId: 'home' } }, /Refresh to verify the upcoming bill schedule/],
      [{ data: { ...ready.data, today: '2026-12-20' } }, /Checking upcoming bills/],
      [{ data: { ...ready.data, accounts: [] } }, /Refresh to verify the upcoming bill schedule/],
    ]) {
      recurringBills = { ...ready, ...unresolved };
      const rendered = render();
      assert.match(rendered, status);
      assert.doesNotMatch(rendered, /Utility bill|19\.72|30-day totals|No tracked or estimated payments|Track a bill/);
    }
    recurringBills = ready;
    const currentAccounts = reads.accounts;
    reads.accounts = { ...currentAccounts, isFetching: true };
    assert.match(render(), /Checking upcoming bills/);
    assert.doesNotMatch(render(), /Utility bill|19\.72/);
    reads.accounts = currentAccounts;
    refreshing = true;
    assert.match(render(), /Checking upcoming bills/);
    assert.doesNotMatch(render(), /Utility bill|19\.72/);
    refreshing = false;
    online = false;
    assert.match(render(), /Reconnect to check upcoming bills/);
    assert.doesNotMatch(render(), /Utility bill|19\.72/);
    online = true;
    reportingDate = '2026-12-22';
    assert.match(render(), /Checking upcoming bills/);
    assert.doesNotMatch(render(), /Utility bill|19\.72/);
    recurringBills = { ...ready, data: { ...ready.data, today: reportingDate, upcoming: [] }, hasSavedBillSchedules: undefined };
    assert.match(render(), /Checking upcoming bills/);
    assert.doesNotMatch(render(), /No tracked or estimated payments|Track a bill/);
    hideDetails = true;
    render();
    assert.equal(privateBillsStatus, 'checking');
    hideDetails = false;
    recurringBills = { ...recurringBills, hasSavedBillSchedules: true };
    assert.match(render(), /No tracked or estimated payments in the next 30 days/);
    recurringBills = { ...recurringBills, hasSavedBillSchedules: false };
    assert.match(render(), /Track a bill to see its next payment here/);
    recurringBills = {};
    reportingDate = '2026-12-21';
  });

  await context.test('phone Bills shortcut stays available during reads and follows section and privacy preferences', () => {
    const layout = overviewCards;
    const savedWidth = width;
    const savedScale = fontScale;
    for (const viewport of [320, 390]) {
      width = viewport;
      for (const scale of [1, 2]) {
        fontScale = scale;
        const markup = render();
        assert.match(markup, /Bills.*Hide overview details.*Tools.*Recent activity.*Upcoming bills/);
        assert.equal(checkingBillsForOverview, true);
        assert.match(buttons.get('Bills').className, /min-h-\[44px\] min-w-\[44px\] android:min-h-\[48px\]/);
        actions.get('Bills')();
        assert.deepEqual(routes.pop(), { pathname: '/(tabs)/bills', params: { fromOverview: 'upcoming' } });
      }
    }
    online = false;
    assert.match(render(), /Bills.*Upcoming bills.*Reconnect to check upcoming bills/);
    assert.equal(actions.has('Bills'), true);
    assert.equal(checkingBillsForOverview, false);
    online = true;

    overviewCards = { ...layout, hidden: [...layout.hidden, 'bills'] };
    assert.doesNotMatch(render(), /Upcoming bills/);
    assert.equal(actions.has('Bills'), false);
    assert.equal(checkingBillsForOverview, false);
    overviewCards = { ...layout, hidden: [...layout.hidden, 'activity'] };
    assert.doesNotMatch(render(), /Recent activity/);
    assert.equal(actions.has('Bills'), true);

    overviewCards = layout;
    hideDetails = true;
    assert.match(render(), /Show overview details/);
    assert.equal(actions.has('Bills'), false);
    hideDetails = false;
    width = 1100;
    assert.match(render(), /Upcoming bills/);
    assert.equal(actions.has('Bills'), false);
    width = savedWidth;
    fontScale = savedScale;
  });

  await context.test('first-day desktop keeps recent activity beside balances before, during, and after a read', () => {
    const hero = () => render().match(/<section data-overview-row="side-by-side"[^>]*>(.*?)<\/section>/)?.[1];
    const emptyRead = reads.activity;
    width = 1280;
    render();
    measureContent({ nativeEvent: { layout: { width: 972 } } });
    assert.match(hero(), /Balance chart.*Recent activity.*No activity yet.*Import statement.*December budget/);
    assert.doesNotMatch(hero(), /December cash flow|See all/);
    reads.activity = { isPending: true };
    assert.match(hero(), /Balance chart.*Recent activity.*Checking recent activity.*December budget/);
    assert.doesNotMatch(hero(), /No activity yet|Import (?:transactions|statement)|See all/);
    reads.activity = successful({ pages: [{ transactions: [purchase], nextPage: null }] });
    assert.match(hero(), /Balance chart.*Recent activity.*See all.*Groceries.*-\$12\.75.*December budget/);
    assert.doesNotMatch(hero(), /December cash flow|Checking recent activity/);

    fontScale = 1.5;
    assert.match(render(), /<section data-overview-row="stacked">.*Balance chart.*Recent activity.*Groceries.*<\/section>/);
    fontScale = 1;
    width = 390;
    measureContent({ nativeEvent: { layout: { width: 358 } } });
    assert.match(render(), /Balance chart.*Recent activity.*Groceries.*December budget.*December cash flow/);
    reads.activity = emptyRead;
  });

  await context.test('the first default non-USD Overview omits empty reports without moving the remaining cards', () => {
    const prior = { accounts: reads.accounts, activity: reads.activity, reports: reads.reports, chart: reads.chart };
    const [account] = prior.accounts.data;
    const manual = { ...account, currency: 'CAD' };
    const linked = { ...manual, id: 'linked-cad', plaid_item_id: 'bank', is_manual: false };
    const order = (markup) => [...markup.matchAll(/data-overview-card="([^"]+)"/g)].map(([, name]) => name);
    const compactOrder = ['trend', 'activity', 'bills', 'goal'];
    const standardOrder = overviewLayout.visibleOverviewCards(overviewLayout.DEFAULT_OVERVIEW, false);
    const compactGroups = [
      ['trend', [['first', ['trend']], ['second', ['activity']]]],
      ['bills', [['first', ['bills', 'goal']]]],
    ];
    reads.chart = successful([{ date: reportingDate, balanceCoverage: null }]);

    for (const ledger of [manual, linked]) {
      reads.accounts = successful([ledger]);
      width = 1240;
      render();
      measureContent({ nativeEvent: { layout: { width: 932 } } });
      const desktop = render();
      assert.deepEqual(order(desktop), compactOrder);
      assert.deepEqual(cardGroups, compactGroups);
      assert.match(desktop, /data-overview-stretch="false".*Balance chart.*Recent activity.*Import statement/);
      assert.match(desktop, /Add (?:your first )?transaction.*Weekly review/);
      assert.match(desktop, /Upcoming bills.*Set a savings goal/);
      width = 390;
      measureContent({ nativeEvent: { layout: { width: 358 } } });
      const phone = render();
      assert.deepEqual(order(phone), compactOrder);
      assert.match(phone, /Recent activity.*Import statement.*Upcoming bills/);
    }

    actions.get('Import statement')();
    assert.equal(routes.pop(), '/import');
    const returning = routeFocus.pop();
    assert.equal(returning.fallback(), returning.opener);
    reads.accounts = { ...reads.accounts, isFetching: true };
    reads.activity = { ...prior.activity, isFetching: true };
    reads.reports = { ...prior.reports, isFetching: true };
    const refreshingMarkup = render();
    assert.deepEqual(order(refreshingMarkup), compactOrder);
    assert.match(refreshingMarkup, /Checking recent activity/);
    assert.doesNotMatch(refreshingMarkup, /No bank activity yet|Import statement/);
    assert.equal(returning.fallback().name, 'Recent activity');
    reads.accounts = successful([{ ...linked, id: 'another-ledger' }]);
    assert.deepEqual(order(render()), standardOrder);
    reads.accounts = successful([linked]);

    const cadPurchase = { ...purchase, account_id: linked.id, currency: 'CAD' };
    for (const entries of [[cadPurchase], [{ ...cadPurchase, is_pending: true }]]) {
      reads.activity = successful({ pages: [{ transactions: entries, nextPage: null }] });
      assert.deepEqual(order(render()), standardOrder);
      assert.equal(returning.fallback().name, 'Recent activity');
    }
    reads.activity = prior.activity;
    for (const transactions of [[cadPurchase], [cadPurchase, { ...cadPurchase, id: 'refund', amount_cents: -cadPurchase.amount_cents }]]) {
      reads.reports = successful({ ...prior.reports.data, transactions });
      assert.deepEqual(order(render()), standardOrder);
      assert.match(render(), /Posted entries/);
    }

    for (const period of [
      { isPending: true }, { ...prior.reports, isPlaceholderData: true },
      { ...prior.reports, data: { ...prior.reports.data, truncated: true } }, { isError: true }, { isPaused: true },
    ]) {
      reads.reports = period;
      assert.ok(order(render()).includes('cash'));
    }
    assert.match(render(), /Reconnect to check this month’s activity/);
    reads.reports = prior.reports;
    reads.activity = { isError: true };
    assert.match(render(), /Recent transactions couldn’t load.*December cash flow/);
    reads.activity = prior.activity;
    overviewCards = { ...overviewLayout.DEFAULT_OVERVIEW, hidden: ['balances', 'goal'] };
    assert.deepEqual(order(render()), standardOrder.filter((id) => id !== 'goal'));
    overviewCards = overviewLayout.DEFAULT_OVERVIEW;
    hideDetails = true;
    assert.match(render(), /Details hidden/);
    assert.deepEqual(order(render()), []);
    hideDetails = false;

    Object.assign(reads, prior);
    const usd = render();
    assert.deepEqual(order(usd), overviewLayout.visibleOverviewCards(overviewLayout.DEFAULT_OVERVIEW));
    assert.match(usd, /December budget.*December cash flow/);
  });

  await context.test('responsive Overview keeps the same keyed card tree and reading order across grid layouts', () => {
    const previousActivity = reads.activity;
    const previousChart = reads.chart;
    const previousReports = reads.reports;
    const closingDay = { date: reportingDate, balanceCoverage: null };
    const purchases = Array.from({ length: 5 }, (_, index) => ({
      ...purchase, id: `row-${index}`, description: `Purchase ${index + 1}`,
    }));
    reads.activity = successful({ pages: [{ transactions: purchases, nextPage: null }] });
    reads.reports = successful({ transactions: purchases, categories: [], groups: [] });
    reads.chart = successful([closingDay]);
    width = 1240;
    render();
    measureContent({ nativeEvent: { layout: { width: 932 } } });
    const cardOrder = (markup) => [...markup.matchAll(/data-overview-card="([^"]+)"/g)].map(([, name]) => name);
    const defaultOrder = overviewLayout.visibleOverviewCards(overviewLayout.DEFAULT_OVERVIEW);
    const summary = render();
    assert.match(summary, /data-overview-grid="summary"/);
    assert.deepEqual(cardOrder(summary), defaultOrder);
    const defaultGroups = [
      ['trend', [['first', ['trend']], ['second', ['activity', 'budget']]]],
      ['cash', [['first', ['cash']], ['second', ['bills', 'goal']]]],
      ['spending', [['first', ['spending']]]],
    ];
    assert.deepEqual(cardGroups, defaultGroups);
    assert.match(summary, /Purchase 3/);
    assert.doesNotMatch(summary, /Purchase 4|Purchase 5/);
    assert.equal(actions.has('See all, Recent activity'), true);

    const header = (markup) => markup.match(/<header data-overview-toolbar="true">(.*?)<\/header>/s)?.[1] ?? '';
    const toolbarPath = () => {
      const [, toolbar] = overviewHeader;
      assert.equal(toolbar.props.testID, 'overview-actions');
      const [primary, controls] = toolbar.props.children;
      return { className: toolbar.props.className, elements: [toolbar, primary, controls].map(({ type, key }) => [type, key]) };
    };
    const inlineToolbar = toolbarPath();
    assert.match(inlineToolbar.className, /justify-end/);
    assert.equal(inlineToolbar.className.split(' ').includes('w-full'), false);
    assert.match(header(summary), /Add transaction.*Weekly review.*Hide overview details/);
    measureTextScale({ nativeEvent: { layout: { width: 32 } } });
    const browserLargeText = render();
    assert.doesNotMatch(browserLargeText, /data-overview-grid=|data-overview-row="side-by-side"/);
    const wrappedToolbar = toolbarPath();
    assert.match(wrappedToolbar.className, /\bw-full justify-between/);
    assert.deepEqual(wrappedToolbar.elements, inlineToolbar.elements);
    assert.match(header(browserLargeText), /Add transaction.*Weekly review.*Hide overview details/);
    assert.deepEqual(cardOrder(browserLargeText), defaultOrder);
    assert.deepEqual(cardGroups, defaultGroups);
    measureTextScale({ nativeEvent: { layout: { width: 16 } } });
    assert.match(render(), /data-overview-grid="summary"/);
    assert.deepEqual(toolbarPath(), inlineToolbar);
    assert.deepEqual(cardGroups, defaultGroups);

    reads.chart = successful([{ ...closingDay, balanceCoverage: { netWorth: { coveredAccounts: 1, recordedAccounts: 1 } } }]);
    const recorded = render();
    assert.match(recorded, /data-overview-grid="default"/);
    assert.deepEqual(cardOrder(recorded), defaultOrder);
    assert.deepEqual(cardGroups, defaultGroups);
    assert.match(recorded, /data-overview-card="goal">.*Set a savings goal/);
    assert.match(recorded, /Purchase 5/);

    const populated = { activity: reads.activity, reports: reads.reports };
    reads.activity = successful({ pages: [{ transactions: [], nextPage: null }] });
    reads.reports = successful({ transactions: [], categories: [], groups: [] });
    const balancesOnly = render();
    assert.match(balancesOnly, /data-overview-grid="no-activity"/);
    assert.deepEqual(cardOrder(balancesOnly), defaultOrder);
    assert.deepEqual(cardGroups, defaultGroups);
    for (const activity of [{ isError: true }, { ...reads.activity, isPlaceholderData: true },
      successful({ pages: [{ transactions: [], nextPage: 1 }] }), populated.activity]) {
      reads.activity = activity;
      assert.doesNotMatch(render(), /data-overview-grid="no-activity"/);
    }
    reads.activity = successful({ pages: [{ transactions: [], nextPage: null }] });
    reads.reports = populated.reports;
    assert.doesNotMatch(render(), /data-overview-grid="no-activity"/);
    reads.activity = populated.activity;

    reads.chart = { ...successful([closingDay]), isPlaceholderData: true };
    assert.doesNotMatch(render(), /data-overview-grid="summary"/);
    reads.chart = successful([closingDay]);
    fontScale = 2;
    assert.doesNotMatch(render(), /data-overview-grid=/);
    fontScale = 1;
    width = 390;
    measureContent({ nativeEvent: { layout: { width: 358 } } });
    assert.doesNotMatch(render(), /data-overview-grid=/);
    reads.activity = previousActivity;
    reads.chart = previousChart;
    reads.reports = previousReports;
  });

  await context.test('the layout editor has a live return target after its responsive or empty-state opener disappears', () => {
    const previousAccounts = reads.accounts;
    const previousCards = overviewCards;
    try {
      buttons.get('Tools').ref(null);
      width = 1240;
      assert.match(render(), /aria-label="Edit overview"/);
      const section = editorReturnSection;
      assert.equal(section.current.name, 'Overview');

      width = 390;
      const phone = render();
      assert.doesNotMatch(phone, /Edit overview/);
      assert.equal(buttons.get('Tools').accessibilityState.expanded, false);
      assert.equal(section.current.name, 'Tools');

      reads.accounts = successful([{ ...previousAccounts.data[0], currency: 'CAD' }]);
      overviewCards = { ...previousCards, hidden: overviewLayout.OVERVIEW_CARDS.filter(id => id !== 'budget') };
      assert.match(render(), /Budgets are in USD.*Edit overview/);
      overviewCards = previousCards;
      assert.doesNotMatch(render(), /Budgets are in USD|Edit overview/);
      assert.equal(section.current.name, 'Tools');
    } finally {
      reads.accounts = previousAccounts;
      overviewCards = previousCards;
      width = 390;
      render();
    }
  });

  await context.test('an empty linked bank offers reviewed Import only for a verified usable destination', () => {
    const previousAccounts = reads.accounts;
    const previousActivity = reads.activity;
    const [manual] = previousAccounts.data;
    const linked = { ...manual, id: 'linked-checking', is_manual: false, plaid_item_id: 'bank' };
    const emptyRead = successful({ pages: [{ transactions: [], nextPage: null }] });
    reads.accounts = successful([linked]);
    reads.activity = emptyRead;
    assert.match(render(), /Add transactionWeekly reviewBills.*Recent activity.*No bank activity yet.*Let any bank sync finish before importing the same dates.*Import statement/);
    assert.equal(actions.has('Add transaction'), true);
    assert.equal(buttons.get('Import statement').variant, 'ghost');
    assert.ok(buttons.get('Import statement').describedBy);
    assert.equal(buttons.get('Import statement').disabled, false);
    actions.get('Import statement')();
    assert.equal(routes.pop(), '/import');
    const returnFocus = routeFocus.pop();
    assert.equal(returnFocus.opener.name, 'Import statement');
    assert.equal(navigationBlur.size, 0);
    assert.equal(returnFocus.fallback(), returnFocus.opener);
    refreshing = true;
    assert.match(render(), /No bank activity yet.*Let any bank sync finish before importing the same dates.*Import statement/);
    assert.equal(buttons.get('Import statement').disabled, true);
    assert.equal(returnFocus.fallback().name, 'Recent activity');
    actions.get('Import statement')();
    assert.equal(routes.includes('/import'), false);
    reads.accounts = successful([manual, linked]);
    assert.match(render(), /Wait for any bank sync to finish before importing the same dates.*existing account.*review possible duplicates.*Import transactions/);
    assert.equal(buttons.get('Import transactions').variant, 'secondary');
    assert.equal(buttons.get('Import transactions').disabled, false);
    refreshing = false;

    reads.accounts = successful([linked]);
    reads.activity = { ...emptyRead, isFetching: true };
    const revalidating = render();
    assert.match(revalidating, /Checking recent activity/);
    assert.doesNotMatch(revalidating, /No bank activity yet|Import (?:transactions|statement)/);
    reads.activity = successful({ pages: [{ transactions: [{ ...purchase, account_id: linked.id }], nextPage: null }] });
    assert.match(render(), /Recent activity.*See all.*Groceries/);
    assert.equal(returnFocus.fallback().name, 'Recent activity');

    reads.activity = emptyRead;
    hideDetails = true;
    assert.doesNotMatch(render(), /No bank activity yet|Import (?:transactions|statement)/);
    hideDetails = false;
    overviewCards = { ...overviewCards, hidden: [...overviewCards.hidden, 'activity'] };
    assert.doesNotMatch(render(), /Recent activity|Import (?:transactions|statement)/);
    assert.equal(calls.get('activity'), false);
    overviewCards = overviewLayout.DEFAULT_OVERVIEW;

    reads.accounts = successful([{ ...linked, owner_user_id: 'partner', visibility: 'family' }]);
    const sharedLedger = render();
    assert.match(sharedLedger, /No bank activity yet.*Bank activity appears here after it syncs/);
    assert.doesNotMatch(sharedLedger, /Import (?:transactions|statement)/);

    for (const unusable of [
      { ...linked, currency: 'JPY' }, { ...linked, is_hidden: true }, { ...linked, type: 'investment' },
      { ...linked, household_id: 'different-home' },
    ]) {
      reads.accounts = successful([unusable]);
      assert.doesNotMatch(render(), /Import (?:transactions|statement)|Let any bank sync finish/);
    }
    reads.accounts = successful([linked]);
    reads.activity = { ...emptyRead, isPlaceholderData: true };
    assert.doesNotMatch(render(), /No bank activity yet|Import (?:transactions|statement)/);
    reads.accounts = previousAccounts;
    reads.activity = previousActivity;
  });

  await context.test('Overview labels an explicit bank sync separately from the pull gesture', () => {
    const previousAccounts = reads.accounts;
    const previousWidth = width;
    const [manual] = previousAccounts.data;
    reads.accounts = successful([{ ...manual, id: 'linked-checking', is_manual: false, plaid_item_id: 'bank' }]);
    const initialReloads = reloadCalls;
    const initialSyncs = bankSyncCalls;
    try {
      width = 390;
      render();
      pullRefresh();
      assert.equal(reloadCalls, initialReloads + 1);
      assert.equal(bankSyncCalls, initialSyncs);
      actions.get('Tools')();
      assert.match(render(), /Refresh banks/);
      assert.ok(!actions.has('Refresh overview'));
      actions.get('Refresh banks')();
      assert.equal(bankSyncCalls, initialSyncs + 1);
      actions.get('Tools')();

      width = 1100;
      assert.match(render(), /Refresh banks/);
      actions.get('Refresh banks')();
      assert.equal(bankSyncCalls, initialSyncs + 2);
      assert.equal(reloadCalls, initialReloads + 1);
    } finally {
      reads.accounts = previousAccounts;
      width = previousWidth;
      render();
    }
  });

  await context.test('Overview with details hidden shows the bank pause without a retry', () => {
    const previousAccounts = reads.accounts;
    const previousVisibility = hideDetails;
    const [manual] = previousAccounts.data;
    reads.accounts = successful([{ ...manual, id: 'linked-checking', is_manual: false, plaid_item_id: 'bank' }]);
    hideDetails = true;
    try {
      syncNotice = { kind: 'paused', severity: 'warning', action: 'connections' };
      const page = render();
      assert.match(page, /Bank refresh is paused/);
      assert.doesNotMatch(page, /Try again/);
      syncNotice = { kind: 'transactions', severity: 'warning', action: 'refresh' };
      assert.match(render(), /Bank activity may be out of date\. Try again/);
    } finally {
      syncNotice = undefined;
      hideDetails = previousVisibility;
      reads.accounts = previousAccounts;
      render();
    }
  });

  await context.test('native statement import restores focus to the verified Overview return target', () => {
    const previous = { ...reads };
    const [manual] = previous.accounts.data;
    const emptyActivity = successful({ pages: [{ transactions: [], nextPage: null }] });
    const importedActivity = successful({ pages: [{ transactions: [purchase], nextPage: null }] });
    function paint() {
      for (const [id, callback] of [...historyFrames]) if (historyFrames.delete(id)) callback();
    }
    function openImport() {
      reads.activity = emptyActivity;
      dashboardFocused = true;
      render();
      actions.get('Import statement')();
      assert.equal(routes.pop(), '/import');
      routeFocus.pop();
      assert.equal(navigationBlur.size, 1);
      paint();
      dashboardFocused = false;
      for (const listener of navigationBlur) listener();
      assert.equal(navigationBlur.size, 0);
    }
    function returnToOverview() {
      dashboardFocused = true;
      const html = render();
      paint();
      return html;
    }

    for (const platform of ['ios', 'android']) {
      native.Platform.OS = platform;
      reads.accounts = previous.accounts;
      let firstFocus = focused.length;
      openImport();
      render();
      paint();
      assert.deepEqual(focused.slice(firstFocus), []);
      assert.match(returnToOverview(), /No activity yet.*Import statement/);
      assert.deepEqual(focused.slice(firstFocus), [['Import statement', 'focus']]);
      render();
      paint();
      assert.equal(focused.length, firstFocus + 1);

      firstFocus = focused.length;
      openImport();
      reads.activity = { ...emptyActivity, isFetching: true };
      assert.match(returnToOverview(), /Checking recent activity/);
      reads.activity = importedActivity;
      reads.categories = { ...previous.categories, isFetching: true };
      assert.match(returnToOverview(), /Recent activity.*Groceries/);
      assert.deepEqual(focused.slice(firstFocus), []);
      reads.categories = previous.categories;
      assert.match(returnToOverview(), /Recent activity.*Groceries/);
      assert.deepEqual(focused.slice(firstFocus), [['Recent activity', 'focus']]);

      firstFocus = focused.length;
      openImport();
      reads.accounts = successful([{ ...manual, is_hidden: true }]);
      assert.doesNotMatch(returnToOverview(), /Import statement/);
      assert.deepEqual(focused.slice(firstFocus), [['Recent activity', 'focus']]);
      reads.accounts = previous.accounts;

      firstFocus = focused.length;
      openImport();
      reads.activity = { ...emptyActivity, isPaused: true };
      assert.match(returnToOverview(), /Reconnect to load recent activity/);
      assert.deepEqual(focused.slice(firstFocus), [['Recent activity', 'focus']]);

      firstFocus = focused.length;
      openImport();
      hideDetails = true;
      assert.doesNotMatch(returnToOverview(), /Recent activity|Import statement/);
      assert.deepEqual(focused.slice(firstFocus), [['Overview', 'focus']]);
      hideDetails = false;

      firstFocus = focused.length;
      openImport();
      dashboardFocused = true;
      render();
      // Another native route can take focus before React commits its blurred state.
      dashboardFocused = false;
      paint();
      assert.deepEqual(focused.slice(firstFocus), []);
      returnToOverview();
      assert.deepEqual(focused.slice(firstFocus), []);

      openImport();
      native.AppState.currentState = 'background';
      returnToOverview();
      native.AppState.currentState = 'active';
      assert.deepEqual(focused.slice(firstFocus), []);

      openImport();
      session = {};
      returnToOverview();
      assert.deepEqual(focused.slice(firstFocus), []);

      openImport();
      dashboardFocused = true;
      render();
      verifiedHousehold = 'different-household';
      paint();
      assert.deepEqual(focused.slice(firstFocus), []);
      verifiedHousehold = 'home';

      openImport();
      reads.profile = successful({ ...previous.profile.data, household_id: 'different-household' });
      reads.accounts = successful([{ ...manual, household_id: 'different-household' }]);
      assert.match(returnToOverview(), /No activity yet.*Import statement/);
      assert.deepEqual(focused.slice(firstFocus), []);
      reads.profile = previous.profile;
      reads.accounts = previous.accounts;
      returnToOverview();
      assert.deepEqual(focused.slice(firstFocus), []);
    }
    native.Platform.OS = 'web';
    Object.assign(reads, previous);
  });

  reads.activity = successful({ pages: [{ transactions: [purchase], nextPage: null }] });
  reads.reports = successful({ transactions: [purchase], categories: [], groups: [] });
  const posted = render();
  assert.match(posted, /December budget.*\$137\.25.*\$12\.75 spent.*December cash flow.*Posted entries1/);
  assert.doesNotMatch(posted, /Review uncategorized inflows/);
  await context.test('an overspent category stays visible with money left under the cap and clears after a refund', () => {
    const prior = { ...reads };
    const food = { id: 'food', group_id: 'expenses', household_id: 'home', name: 'Groceries', system_key: null, exclude_from_budget: false };
    const group = { id: 'expenses', type: 'expense', household_id: 'home' };
    const entry = { ...purchase, category_id: food.id, category: food };
    const report = { transactions: [entry], categories: [food], groups: [group] };
    reads.plans = successful([{ category_id: food.id, month: '2026-12-01', planned_cents: 1_000, bucket_type: 'fixed' }]);
    reads.reports = successful(report);
    assert.match(render(), /\$137\.25.*Left under the cap.*1 category over its limit/);
    reads.reports = successful({ ...report, truncated: true });
    assert.doesNotMatch(render(), /category over its limit/);
    reads.reports = successful({ ...report, transactions: [entry, { ...entry, id: 'credit', amount_cents: 275 }] });
    assert.doesNotMatch(render(), /category over its limit/);
    reads.reports = successful({ ...report, categories: [{ ...food, exclude_from_budget: true }] });
    assert.doesNotMatch(render(), /category over its limit/);
    Object.assign(reads, prior);
  });
  await context.test('667px landscape keeps the review queue and Weekly review beside the phone tools', () => {
    const previousQueue = reads.review;
    width = 667;
    height = 375;
    measureContent({ nativeEvent: { layout: { width: 611 } } });
    reads.review = successful({ pages: [{ transactions: [{ ...purchase, needs_review: true }], nextPage: null }] });
    const landscape = render();
    assert.match(landscape, /Profile<\/a>.*Add transaction1 to reviewWeekly reviewBills.*Hide overview details.*Tools.*Balance chart/);
    actions.get('1 to review in Activity')();
    assert.deepEqual(routes.pop(), { pathname: '/(tabs)/transactions', params: { review: '1', fromOverview: '1' } });
    assert.equal(landscape.match(/Weekly review/g)?.length, 1);
    assert.equal(buttons.get('Tools').accessibilityHint, undefined);
    assert.equal(chartAllowsPreview, true);

    const opener = setFocus('Weekly review');
    actions.get('Weekly review')({ currentTarget: opener });
    assert.deepEqual(routes.pop(), { pathname: '/review', params: { currency: 'USD' } });
    assert.equal(routeFocus.pop().opener, opener);

    fontScale = 2;
    const enlarged = render();
    assert.match(enlarged, /Recent activity.*Weekly review/);
    assert.equal(enlarged.match(/Weekly review/g)?.length, 1);
    assert.ok(actions.has('Hide overview details'));
    assert.ok(actions.has('Bills'));

    width = 390;
    height = 844;
    fontScale = 1;
    measureContent({ nativeEvent: { layout: { width: 358 } } });
    reads.review = previousQueue;
    document.activeElement = document.body;
    render();
  });
  await context.test('390px keeps Weekly review in Recent activity as the review count changes', () => {
    const verifiedEmptyQueue = reads.review;
    assert.match(render(), /Add transactionBills.*Hide overview details.*Tools.*Recent activity.*Weekly review/);
    assert.match(buttons.get('Weekly review').className, /min-h-\[44px\].*focus-visible:ring-2/);
    assert.match(buttons.get('Tools').className, /min-h-\[44px\] min-w-\[48px\]/);
    assert.equal(buttons.get('Tools').accessibilityHint, undefined);
    assert.equal(buttons.get('Tools')['aria-describedby'], undefined);
    actions.get('Tools')();
    const tools = render();
    assert.equal(tools.match(/Weekly review/g)?.length, 1);
    assert.match(tools, /ToolsEdit overviewRefresh overview.*Recent activity.*Weekly review/);
    actions.get('Tools')();
    render();
    const opener = setFocus('Weekly review');
    actions.get('Weekly review')({ currentTarget: opener });
    assert.deepEqual(routes.pop(), { pathname: '/review', params: { currency: 'USD' } });
    const fromActivity = routeFocus.pop();
    assert.equal(fromActivity.opener, opener);

    reads.review = successful({ pages: [{ transactions: [{ ...purchase, needs_review: true }], nextPage: null }] });
    const withQueue = render();
    assert.match(withQueue, /Add transaction1 to reviewBills.*Hide overview details.*Tools.*Recent activity.*Weekly review/);
    assert.equal(buttons.get('Tools').accessibilityHint, undefined);
    assert.equal(fromActivity.fallback().name, 'Weekly review');
    actions.get('Tools')();
    const withTools = render();
    assert.equal(withTools.match(/Weekly review/g)?.length, 1);
    assert.match(withTools, /ToolsEdit overviewRefresh overview.*Recent activity.*Weekly review/);
    actions.get('Tools')();
    const queue = buttons.get('1 to review in Activity');
    const focusedQueue = setFocus('1 to review in Activity');
    document.activeElement = focusedQueue;
    queue.ref(focusedQueue);
    queue.ref(null);
    focusedQueue.isConnected = false;
    document.activeElement = document.body;
    reads.review = verifiedEmptyQueue;
    assert.match(render(), /Add transactionBills.*Recent activity.*Weekly review/);
    assert.equal(document.activeElement.name, 'Add transaction');

    const weekly = buttons.get('Weekly review');
    const focusedWeekly = setFocus('Weekly review');
    document.activeElement = focusedWeekly;
    weekly.ref(focusedWeekly);
    weekly.ref(null);
    focusedWeekly.isConnected = false;
    document.activeElement = document.body;
    const eligible = reads.activity;
    reads.activity = { isError: true, refetch: empty };
    assert.doesNotMatch(render(), /Weekly review/);
    assert.equal(buttons.get('Tools').accessibilityHint, 'Includes Weekly review');
    assert.equal(document.activeElement.name, 'Tools');
    assert.equal(fromActivity.fallback().name, 'Tools');
    actions.get('Tools')();
    assert.match(render(), /ToolsWeekly reviewEdit overviewRefresh overview/);
    actions.get('Tools')();
    reads.activity = eligible;
    document.activeElement = document.body;

    fontScale = 2;
    const enlarged = render();
    assert.match(enlarged, /Recent activity.*Weekly review/);
    assert.equal(enlarged.match(/Weekly review/g)?.length, 1);
    assert.equal(buttons.get('Tools').accessibilityHint, undefined);
    assert.ok(actions.has('Hide overview details'));
    fontScale = 1;
    render();
  });
  const unclassified = { ...purchase, id: 'inflow', category: null, category_id: null, amount_cents: 1 };
  reads.reports = successful({ transactions: [purchase, unclassified], categories: [], groups: [] });
  const incomeReviewOnly = render();
  assert.match(incomeReviewOnly, /Posted entries2.*Your savings rate depends on \$0\.01 in uncategorized inflows.*Review inflows and savings rate/);
  assert.doesNotMatch(incomeReviewOnly, /-127,400%/);
  assert.ok(actions.has('Add transaction'));
  assert.ok(!actions.has('Add your first transaction'));
  width = 320;
  reads.review = successful({ pages: [{ transactions: [{ ...purchase, needs_review: true }], nextPage: null }] });
  const small = render();
  assert.match(small, /Search icon<\/button>.*Profile<\/a>.*Add transaction1 to reviewBills.*Hide overview details.*Tools/s);
  assert.match(small, /Recent activity.*Weekly review/);
  assert.doesNotMatch(small, /Edit overview|Refresh overview/);
  assert.equal(buttons.get('Tools')['aria-describedby'], undefined);
  overviewCards = { ...overviewCards, hidden: [...overviewCards.hidden, 'activity'] };
  assert.doesNotMatch(render(), /Weekly review|Recent activity/);
  assert.equal(buttons.get('1 to review in Activity').accessibilityHint, 'Opens transactions marked for review');
  actions.get('1 to review in Activity')();
  assert.deepEqual(routes.pop(), { pathname: '/(tabs)/transactions', params: { review: '1', fromOverview: '1' } });
  assert.equal(buttons.get('Tools').accessibilityState.expanded, false);
  const descriptionId = buttons.get('Tools')['aria-describedby'];
  assert.equal(descriptionId, 'overview-tools-description');
  assert.deepEqual(descriptions.get(descriptionId), { text: 'Includes Weekly review', hidden: true });
  actions.get('Tools')();
  const expanded = render();
  assert.match(expanded, /Hide overview details.*ToolsWeekly reviewEdit overviewRefresh overview/);
  assert.equal(buttons.get('Tools').accessibilityState.expanded, true);
  assert.equal(buttons.get('Tools')['aria-controls'], 'overview-options');
  for (const action of ['Weekly review', 'Edit overview', 'Refresh overview']) {
    const row = buttons.get(action);
    assert.equal(row.accessibilityRole, 'button');
    assert.match(row.className, /min-h-\[44px\].*android:min-h-\[48px\].*w-full/);
    assert.match(row.className, /px-\[12px\] py-\[6px\]/);
  }
  actions.get('Weekly review')();
  assert.deepEqual(routes.pop(), { pathname: '/review', params: { currency: 'USD' } });
  const phoneReviewFocus = routeFocus.pop();
  assert.equal(phoneReviewFocus.opener.name, 'Tools');
  assert.doesNotMatch(render(), /Weekly review|Edit overview|Refresh overview/);
  phoneReviewFocus.fallback().focus();
  assert.equal(focused.at(-1), 'Tools');
  actions.get('Tools')();
  render();
  actions.get('Edit overview')();
  const previousReloads = reloadCalls;
  actions.get('Refresh overview')();
  assert.equal(editCalls, 1);
  assert.equal(reloadCalls, previousReloads + 1);
  refreshing = true;
  assert.match(render(), /Refreshing overview…/);
  assert.equal(buttons.get('Refreshing overview…').disabled, true);
  refreshing = false;
  dismissOptions({ key: 'Escape', preventDefault() {}, stopPropagation() {} });
  assert.doesNotMatch(render(), /Weekly review|Edit overview|Refresh overview/);
  assert.equal(focused.at(-1), 'Tools');
  fontScale = 2;
  assert.match(render(), /Search icon<\/button>.*Profile<\/a>.*Add transaction1 to reviewBills.*Hide overview details.*Tools/s);
  assert.equal(buttons.get('1 to review in Activity').accessibilityHint, 'Opens transactions marked for review');
  fontScale = 1;
  actions.get('Hide overview details')();
  overviewCards = overviewLayout.DEFAULT_OVERVIEW;
  const privateOverview = render();
  assert.match(privateOverview, /Search icon<\/button>.*Profile<\/a>.*Show overview details.*Tools/);
  assert.doesNotMatch(privateOverview, /Add transaction|Weekly review|\$0\.01|Review uncategorized inflows|Review inflows and savings rate|Show savings rate/);
  assert.equal(focused.at(-1), 'Show overview details');
  await context.test('a privacy destination reveals and focuses the live control without changing visibility', () => {
    function nextFrame() {
      for (const [id, callback] of [...historyFrames]) if (historyFrames.delete(id)) callback();
    }
    const writes = privacyWrites.length;
    dashboardTask = 'overview-privacy';
    dashboardFocused = false;
    render();
    assert.equal(historyFrames.size, 0);
    dashboardFocused = true;
    privacyReady = false;
    render();
    assert.equal(historyFrames.size, 0);
    assert.equal(dashboardTask, 'overview-privacy');
    privacyReady = true;
    const launcher = new Control('sidebar Search', 'workspace-search-launcher');
    document.activeElement = launcher;
    render();
    assert.equal(document.activeElement, launcher);
    nextFrame();
    assert.equal(focused.at(-1), 'Show overview details');
    assert.equal(scrolled.at(-1), 'Show overview details');
    assert.equal(dashboardTask, undefined);
    assert.match(render(), /Show overview details.*Details hidden/);

    dashboardTask = 'overview-privacy';
    const unrelated = new Control('Another control');
    document.activeElement = unrelated;
    render();
    nextFrame();
    assert.equal(document.activeElement, unrelated);
    assert.equal(dashboardTask, undefined);

    for (const platform of ['ios', 'android']) {
      native.Platform.OS = platform;
      dashboardTask = 'overview-privacy';
      fontScale = 2;
      toolbarOffset = platform === 'ios' ? 350 : 520;
      render();
      nextFrame();
      assert.deepEqual(scrolled.at(-1), { y: toolbarOffset - 8, animated: false });
      assert.deepEqual(focused.at(-1), ['Show overview details', 'focus']);
      assert.equal(dashboardTask, undefined);
    }
    native.Platform.OS = 'web';
    fontScale = 1;
    assert.equal(privacyWrites.length, writes);
    assert.equal(hideDetails, true);

    hideDetails = false;
    dashboardTask = 'overview-privacy';
    document.activeElement = document.body;
    assert.match(render(), /Hide overview details/);
    nextFrame();
    assert.equal(focused.at(-1), 'Hide overview details');
    assert.equal(privacyWrites.length, writes);
    assert.equal(hideDetails, false);
    hideDetails = true;
  });
  for (const scale of [1.3, 1.8, 2.5]) {
    fontScale = scale;
    assert.match(render(), /Search icon<\/button>.*Profile<\/a>.*Show overview details/);
  }
  fontScale = 1;
  actions.get('Show overview details')();
  render();
  assert.equal(focused.at(-1), 'Hide overview details');
  width = 390;

  const checking = { ...reads.accounts.data[0], name: 'Willow Checking' };
  await context.test('the balance editor returns to Overview when adding earlier balances replaces its opener', () => {
    const originalChart = reads.chart;
    const closingDay = { date: '2026-12-21', balanceCoverage: null };
    reads.accounts = successful([checking]);
    reads.chart = successful([closingDay]);
    render();
    assert.equal(noBalanceHistory, true);
    actions.get('Update today’s balance')();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'cash', focus: 'balance' } });
    const returnFocus = routeFocus.at(-1);
    assert.ok(returnFocus.opener);
    assert.equal(returnFocus.fallback(), returnFocus.opener);
    assert.notEqual(returnFocus.opener, historyPicker.returnFocusRef.current);
    assert.equal(historyPicker.visible, false);

    reads.chart = successful([{ ...closingDay, balanceCoverage: { netWorth: { coveredAccounts: 1, recordedAccounts: 1 } } }]);
    render();
    assert.ok(actions.has('Add earlier balances to Willow Checking'));
    returnFocus.fallback().focus();
    assert.equal(focused.at(-1), 'Overview');
    historyPicker.returnFocusRef.current?.focus();
    assert.equal(focused.at(-1), 'Add earlier balances to Willow Checking');

    for (const chart of [successful([]), successful([{ ...closingDay, date: '2026-12-20' }]),
      successful([{ ...closingDay, balanceCoverage: undefined }]),
      successful([{ ...closingDay, balanceCoverage: { netWorth: { coveredAccounts: 1, recordedAccounts: 0 } } }]),
      successful([{ ...closingDay, balanceCoverage: { netWorth: { coveredAccounts: 0, unverifiedAccounts: 1 } } }]),
      { ...successful([closingDay]), isPlaceholderData: true }]) {
      reads.chart = chart;
      render();
      assert.equal(noBalanceHistory, false);
      assert.ok(!actions.has('Update today’s balance'));
    }

    reads.chart = successful([closingDay]);
    const investment = { ...checking, id: 'investment', type: 'investment' };
    reads.accounts = successful([investment]);
    render();
    assert.equal(noBalanceHistory, true);
    assert.ok(!actions.has('Update today’s balance'));
    actions.get('Add earlier balances to Willow Checking')();
    assert.deepEqual(routes.pop(), { pathname: '/account/history', params: { id: 'investment', add: '1' } });
    reads.chart = originalChart;
  });
  await context.test('today’s balance offers only eligible accounts and preserves earlier balances', () => {
    const originalChart = reads.chart;
    const emptyDay = { date: '2026-12-21', balanceCoverage: null };
    const savings = { ...checking, id: 'savings' };
    const investment = { ...checking, id: 'investment', name: 'Brokerage', type: 'investment' };
    const accountRows = [
      checking, savings, investment,
      { ...checking, id: 'family', name: 'Family checking', owner_user_id: 'another-user', visibility: 'family' },
      { ...checking, id: 'linked', name: 'Linked checking', plaid_account_id: 'bank-account' },
      { ...checking, id: 'hidden', name: 'Hidden checking', is_hidden: true },
      { ...checking, id: 'foreign', name: 'Euro checking', currency: 'EUR' },
    ];
    reads.accounts = successful(accountRows);
    reads.chart = successful([emptyDay]);
    render();
    assert.equal(calls.get('account-balance-history'), false);
    const routeCount = routes.length;
    const openToday = () => {
      actions.get('Update today’s balance')();
      render();
      assert.equal(historyPicker.visible, true);
      assert.match(historyPicker.subtitle, /today’s balance/);
    };
    assert.ok(actions.has('Add earlier balances'));
    openToday();
    assert.equal(calls.get('account-balance-history'), true);
    assert.equal(routes.length, routeCount);
    assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['cash', 'savings']);
    assert.deepEqual(historyPicker.accounts.map((row) => accountDisambiguation.accountChoiceLabel(row, historyPicker.qualifiers)),
      ['Willow Checking · Account 1', 'Willow Checking · Account 2']);
    historyPicker.returnFocusRef.current.focus();
    assert.equal(focused.at(-1), 'Update today’s balance');
    historyPicker.onClose();
    render();
    assert.match(historyPicker.subtitle, /today’s balance/);
    historyPicker.onDismiss();
    assert.equal(historyPicker.visible, false);
    assert.equal(routes.length, routeCount);

    actions.get('Add earlier balances')();
    render();
    assert.equal(historyPicker.visible, true);
    assert.match(historyPicker.subtitle, /earlier balances/);
    assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['cash', 'savings', 'investment']);
    assert.equal(calls.get('account-balance-history'), false);
    assert.equal(historyPicker.recordedToday, undefined);
    historyPicker.onClose();
    render();

    reads.accounts = successful([checking, savings]);
    render();
    openToday();
    historyPicker.onSelect(investment);
    assert.equal(routes.length, routeCount);
    historyPicker.onSelect(savings);
    historyPicker.onClose();
    render();
    assert.equal(historyPicker.visible, false);
    assert.equal(routes.length, routeCount);
    historyPicker.onDismiss();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'savings', focus: 'balance' } });
    historyPicker.onDismiss();
    assert.equal(routes.length, routeCount);
    const returnFocus = routeFocus.at(-1);
    const partialDay = { ...emptyDay, balanceCoverage: { netWorth: {
      eligibleAccounts: 2, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: emptyDay.date, unverifiedAccounts: 0,
    } } };
    reads.chart = successful([partialDay]);
    render();
    returnFocus.fallback().focus();
    assert.equal(focused.at(-1), 'Update today’s balance');
    openToday();
    const recorded = { ...successful(new Set(['cash'])), isFetchedAfterMount: true };
    for (const status of [
      { ...recorded, isFetchedAfterMount: false }, { ...recorded, isFetching: true },
      { ...recorded, isPaused: true }, { ...recorded, isPlaceholderData: true }, { isError: true },
    ]) {
      reads['account-balance-history'] = status;
      render();
      assert.equal(historyPicker.visible, true);
      assert.equal(historyPicker.recordedToday, undefined);
      assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['cash', 'savings']);
    }
    reads['account-balance-history'] = recorded;
    online = false;
    render();
    assert.equal(calls.get('account-balance-history'), false);
    assert.equal(historyPicker.recordedToday, undefined);
    online = true;
    render();
    assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['savings', 'cash']);
    assert.deepEqual(historyPicker.recordedToday, new Set(['cash']));
    historyPicker.onSelect(checking);
    historyPicker.onClose();
    render();
    historyPicker.onDismiss();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'cash', focus: 'balance' } });
    delete reads['account-balance-history'];

    const completeDay = { ...partialDay, netCents: 432198, balanceCoverage: { netWorth: {
      ...partialDay.balanceCoverage.netWorth, coveredAccounts: 2, recordedAccounts: 2,
    } } };
    reads.chart = successful([completeDay]);
    render();
    assert.ok(!actions.has('Update today’s balance'));
    assert.ok(actions.has('Add earlier balances'));
    assert.ok(actions.has('Update balance'));
    routeFocus.at(-1).fallback().focus();
    assert.equal(focused.at(-1), 'Overview');

    for (const chart of [
      successful([{ ...partialDay, date: '2026-12-20' }, partialDay]),
      successful([{ ...partialDay, balanceCoverage: { netWorth: {
        ...partialDay.balanceCoverage.netWorth, unverifiedAccounts: 1,
      } } }]),
      { ...successful([partialDay]), isPlaceholderData: true },
    ]) {
      reads.chart = chart;
      render();
      assert.ok(!actions.has('Update today’s balance'));
      assert.ok(actions.has('Add earlier balances'));
    }

    reads.accounts = successful(accountRows);
    reads.chart = successful([emptyDay]);
    render();
    openToday();
    historyPicker.onSelect(savings);
    historyPicker.onClose();
    render();
    const staleDismiss = historyPicker.onDismiss;
    reads.accounts = successful(accountRows.map((row) => row.id === savings.id ? { ...row, is_hidden: true } : row));
    render();
    staleDismiss();
    historyPicker.onDismiss();
    assert.equal(routes.length, routeCount);
    render();
    actions.get('Update today’s balance')();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'cash', focus: 'balance' } });

    reads.accounts = successful(accountRows);
    render();
    openToday();
    hideDetails = true;
    render();
    assert.equal(historyPicker.visible, false);
    assert.deepEqual(historyPicker.accounts, []);
    assert.ok(!actions.has('Update today’s balance'));
    hideDetails = false;
    render();
    assert.equal(historyPicker.visible, false);
    reads.chart = originalChart;
  });
  await context.test('ongoing balance updates require a verified account scope and keep their own picker and focus', () => {
    const originalChart = reads.chart;
    const date = reportingDate;
    const savings = { ...checking, id: 'savings' };
    const euAccount = { ...checking, id: 'eu', name: 'Euro checking', currency: 'EUR' };
    const accounts = [checking, savings, euAccount,
      { ...checking, id: 'linked', name: 'Bank checking', plaid_item_id: 'bank' },
      { ...checking, id: 'shared', name: 'Family checking', owner_user_id: 'another-user', visibility: 'family' },
      { ...checking, id: 'hidden', name: 'Hidden checking', is_hidden: true },
      { ...checking, id: 'asset', name: 'Brokerage', type: 'investment' },
      { ...checking, id: 'excluded', name: 'Excluded cash', include_in_net_worth: false }];
    const coverage = { eligibleAccounts: 6, coveredAccounts: 6, recordedAccounts: 6, lastRecordedDate: date };
    const point = { date, netCents: 432198, balanceCoverage: { netWorth: coverage } };
    width = 320;
    reads.accounts = successful(accounts);
    reads.chart = successful([point]);
    render();
    assert.ok(!actions.has('Update today’s balance'));
    assert.ok(actions.has('Add earlier balances'));
    actions.get('Update balance')();
    render();
    assert.equal(historyPicker.visible, true);
    assert.match(historyPicker.subtitle, /update a balance/);
    assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['cash', 'savings']);
    assert.deepEqual(historyPicker.accounts.map((row) => accountDisambiguation.accountChoiceLabel(row, historyPicker.qualifiers)),
      ['Willow Checking · Account 1', 'Willow Checking · Account 2']);
    const before = routes.length;
    historyPicker.onClose();
    render();
    historyPicker.onDismiss();
    historyPicker.returnFocusRef.current.focus();
    assert.equal(focused.at(-1), 'Update balance');
    assert.equal(routes.length, before);

    reportingDate = '2026-12-22';
    const carried = { ...point, date: reportingDate, balanceCoverage: { netWorth: { ...coverage, recordedAccounts: 0 } } };
    const verified = successful([point, carried]);
    reads.chart = verified;
    render();
    actions.get('Update balance')();
    render();
    reads.chart = { ...verified, isStale: true };
    render();
    assert.ok(actions.has('Update balance'), 'the cache age timer must not remove the shortcut');
    assert.equal(historyPicker.visible, true, 'the picker must stay open across the 30-second stale time');
    historyPicker.onSelect(savings);
    render();
    historyPicker.onDismiss();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'savings', focus: 'balance' } });
    routeFocus.at(-1).fallback().focus();
    assert.equal(focused.at(-1), 'Update balance');

    // An unrelated account's missing or unverified history cannot disable an
    // editor which independently checks the selected account and its balance.
    actions.get('Update balance')();
    render();
    for (const chart of [
      successful([{ ...carried, balanceCoverage: { netWorth: { ...coverage, coveredAccounts: 5 } } }]),
      successful([{ ...point, balanceCoverage: { netWorth: { ...coverage, unverifiedAccounts: 1 } } }, carried]),
      successful([{ ...point, netCents: Number.MAX_SAFE_INTEGER + 1 }, carried]),
      successful([{ ...carried, netCents: null, balanceCoverage: {
        netWorth: { ...coverage, coveredAccounts: 0, recordedAccounts: 0, lastRecordedDate: null, unverifiedAccounts: 6 },
      } }]),
    ]) {
      reads.chart = chart;
      render();
      assert.ok(actions.has('Update balance'));
      assert.equal(historyPicker.visible, true);
      assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['cash', 'savings']);
    }
    historyPicker.onSelect(checking);
    render();
    historyPicker.onDismiss();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'cash', focus: 'balance' } });

    reads.chart = verified;
    render();
    actions.get('Update balance')();
    render();
    historyPicker.onSelect(savings);
    render();
    const staleDismiss = historyPicker.onDismiss;
    for (const chart of [
      { ...verified, isFetching: true }, { ...verified, isPaused: true },
      { ...verified, isSuccess: false, isError: true }, { ...verified, isPlaceholderData: true },
      successful([]), successful([point]),
      successful([{ ...carried, balanceCoverage: null }]),
      successful([{ ...carried, balanceCoverage: { netWorth: { ...coverage, eligibleAccounts: 2, coveredAccounts: 2 } } }]),
    ]) {
      reads.chart = chart;
      render();
      assert.ok(!actions.has('Update balance'));
      assert.equal(historyPicker.visible, false);
      staleDismiss();
      historyPicker.onDismiss();
      assert.equal(routes.length, before);
    }

    reads.chart = verified;
    render();
    actions.get('Update balance')();
    render();
    historyPicker.onSelect(savings);
    render();
    const accountRefreshDismiss = historyPicker.onDismiss;
    reads.accounts = { ...successful(accounts), isFetching: true };
    render();
    assert.ok(!actions.has('Update balance'));
    assert.equal(historyPicker.visible, false);
    accountRefreshDismiss();
    assert.equal(routes.length, before);

    reads.accounts = successful(accounts.map((row) => row.id === savings.id ? { ...row, is_hidden: true } : row));
    render();
    accountRefreshDismiss();
    assert.equal(routes.length, before);
    actions.get('Update balance')();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'cash', focus: 'balance' } });
    reads.accounts = successful(accounts);

    hideDetails = true;
    render();
    assert.ok(!actions.has('Update balance'));
    hideDetails = false;
    render();
    actions.get('Select trend currency')('EUR');
    reads.chart = successful([{ ...carried, balanceCoverage: {
      netWorth: { ...coverage, eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 0 },
    } }]);
    render();
    actions.get('Update balance')();
    assert.deepEqual(routes.pop(), { pathname: '/account/[id]', params: { id: 'eu', focus: 'balance' } });
    actions.get('Select trend currency')('USD');
    reportingDate = date;
    width = 390;
    reads.chart = originalChart;
  });
  reads.accounts = successful([checking, { ...checking, id: 'savings' }]);
  const transfers = ['cash', 'savings'].map((id, index) => ({ ...purchase, id: `transfer-${index}`, account_id: id,
    transfer_pair_id: `transfer-${1 - index}`, description: 'Move the tea fund', amount_cents: index ? 1275 : -1275 }));
  reads.activity = successful({ pages: [{ transactions: transfers, nextPage: null }] });
  const transferred = render();
  assert.match(transferred, /Move the tea fund.*From · Willow Checking · Account 1.*To · Willow Checking · Account 2/);
  assert.deepEqual(evidenceAccounts, [checking, { ...checking, id: 'savings' }]);
  for (const [index, direction] of ['from', 'to'].entries()) {
    const label = [...actions.keys()].find((name) => name.startsWith(`Move the tea fund, Transfer ${direction}, Willow Checking · Account ${index + 1}`));
    const opener = {};
    actions.get(label)({ currentTarget: opener });
    assert.deepEqual(routes.pop(), { pathname: '/transaction/[id]', params: { id: `transfer-${index}` } });
    assert.equal(routeFocus.at(-1).opener, opener);
  }
  hideDetails = true;
  assert.doesNotMatch(render(), /Willow Checking|Move the tea fund/);
  assert.equal(calls.get('activity'), false);
  hideDetails = false;
  reads.accounts.isFetching = true;
  assert.doesNotMatch(render(), /Willow Checking/);
  assert.equal(evidenceAccounts, undefined);
  assert.ok(![...actions.keys()].some((label) => label.includes('Willow Checking')));

  await context.test('earlier balances disclose a single target and require a qualified choice for duplicate names', () => {
    const second = { ...checking, id: 'savings' };
    reads.accounts = successful([checking, { ...second, is_hidden: true }]);
    render();
    actions.get('Add earlier balances to Willow Checking · Account 1')();
    assert.deepEqual(routes.pop(), { pathname: '/account/history', params: { id: 'cash', add: '1' } });
    assert.equal(historyPicker.visible, false);
    routeFocus.at(-1).opener.focus();
    assert.equal(focused.at(-1), 'Add earlier balances to Willow Checking · Account 1');

    reads.accounts = successful([checking, second,
      { ...checking, id: 'family', visibility: 'family', owner_user_id: 'another-user', name: 'Family checking' },
      { ...checking, id: 'linked', plaid_account_id: 'bank-account', name: 'Bank checking' }]);
    render();
    const priorRoutes = routes.length;
    actions.get('Add earlier balances')();
    render();
    assert.equal(routes.length, priorRoutes);
    assert.equal(historyPicker.visible, true);
    assert.deepEqual(historyPicker.accounts.map(({ id }) => id), ['cash', 'savings']);
    assert.deepEqual(historyPicker.accounts.map((entry) => accountDisambiguation.accountChoiceLabel(entry, historyPicker.qualifiers)),
      ['Willow Checking · Account 1', 'Willow Checking · Account 2']);
    historyPicker.onClose();
    render();
    assert.equal(historyPicker.visible, false);
    assert.equal(routes.length, priorRoutes);

    actions.get('Add earlier balances')();
    render();
    historyPicker.onSelect(second);
    historyPicker.onClose();
    render();
    assert.equal(routes.length, priorRoutes);
    historyPicker.onDismiss();
    assert.deepEqual(routes.pop(), { pathname: '/account/history', params: { id: 'savings', add: '1' } });
    assert.equal(routeFocus.at(-1).opener, historyPicker.returnFocusRef.current);
    assert.equal(routeFocus.at(-1).fallback(), historyPicker.returnFocusRef.current);

    render();
    actions.get('Add earlier balances')();
    render();
    reads.accounts.isFetching = true;
    render();
    assert.equal(historyPicker.visible, false);
    historyPicker.onSelect(second);
    assert.equal(routes.length, priorRoutes);
    reads.accounts.isFetching = false;
    render();
    assert.equal(historyPicker.visible, false);

    native.Platform.OS = 'ios';
    actions.get('Add earlier balances')();
    render();
    historyPicker.onSelect(second);
    historyPicker.onClose();
    render();
    const dismissExpiredPicker = historyPicker.onDismiss;
    assert.equal(routes.length, priorRoutes);
    historyDismissal();
    render();
    dismissExpiredPicker();
    assert.equal(routes.length, priorRoutes);

    native.Platform.OS = 'android';
    actions.get('Add earlier balances')();
    render();
    assert.equal(historyPicker.dismissWithoutAnimation, true);
    historyPicker.onSelect(second);
    historyPicker.onClose();
    render();
    assert.equal(routes.length, priorRoutes);
    assert.equal(historyFrames.size, 1);
    const [finish] = historyFrames.values();
    historyFrames.clear();
    finish();
    assert.deepEqual(routes.pop(), { pathname: '/account/history', params: { id: 'savings', add: '1' } });
    native.Platform.OS = 'web';
  });

  await context.test('a desktop review count failure keeps Add and Weekly review mounted in the header', () => {
    width = 1440;
    render();
    measureContent({ nativeEvent: { layout: { width: 1132 } } });
    reads.review = successful({ pages: [{ transactions: [{ ...purchase, needs_review: true }], nextPage: null }] });
    const toolbar = () => render().match(/<header data-overview-toolbar="true">(.*?)<\/header>/)?.[1];
    assert.match(toolbar(), /Add transactionWeekly review.*1 transaction to review/);

    let retries = 0;
    reads.review = { isError: true, refetch: () => { retries += 1; } };
    const failed = toolbar();
    assert.match(failed, /Add transactionWeekly review.*Review count unavailable.*Check review queue/);
    assert.doesNotMatch(failed, /1 transaction to review/);
    actions.get('Check review queue')();
    assert.equal(retries, 1);
  });
});

test('the first-visit artwork is one static decorative vector with light and dark materials', () => {
  let isDark = false;
  const { WelcomeIllustration } = loadOverview('WelcomeIllustration.tsx', {
    'react-native': { View: ({ children, 'aria-hidden': hidden, pointerEvents }) =>
      createElement('div', { 'aria-hidden': hidden, 'data-pointer-events': pointerEvents }, children) },
    'react-native-svg': { __esModule: true, default: 'svg', Circle: 'circle', Defs: 'defs',
      Ellipse: 'ellipse', G: pass, LinearGradient: 'linearGradient', Path: 'path', Rect: 'rect', Stop: 'stop' },
    '../../lib/theme': { palette, useTheme: () => ({ isDark }) },
  });
  const render = () => renderToStaticMarkup(createElement('section', null, createElement(WelcomeIllustration), createElement(WelcomeIllustration)));
  const light = render();
  assert.equal((light.match(/aria-hidden="true" data-pointer-events="none"/g) ?? []).length, 2);
  assert.match(light, /viewBox="48 28 304 276"/);
  const finishes = [...light.matchAll(/<linearGradient id="([^"]+)"/g)].map(([, id]) => id);
  assert.equal(new Set(finishes).size, 2);
  for (const id of finishes) assert.ok(light.includes('fill="url(#' + id + ')"'));
  assert.doesNotMatch(light, /<image|<animate|aria-label=/);
  assert.ok(light.includes(`stop-color="${palette.ink[50]}"`));
  isDark = true;
  assert.ok(render().includes(`stop-color="${palette.mint[100]}"`));
});

test('the empty activity prompt needs a settled empty page and an owned eligible ledger for Import', () => {
  const first = account('checking', { is_manual: true, owner_user_id: 'self' });
  const input = { verified: true, page: { transactions: [], nextPage: null }, accounts: [first], viewer: 'self' };
  assert.deepEqual(overviewEmptyActivity(input), { canImportManual: true, canImportLinked: false,
    hasLinkedLedger: false, firstManualCurrency: 'USD' });
  assert.equal(overviewEmptyActivity({ ...input, verified: false }), null);
  assert.equal(overviewEmptyActivity({ ...input, page: undefined }), null);
  assert.equal(overviewEmptyActivity({ ...input, page: { transactions: [{ id: 'posted' }], nextPage: null } }), null);
  assert.equal(overviewEmptyActivity({ ...input, page: { transactions: [], nextPage: 1 } }), null);
  const linked = account('plaid', { plaid_item_id: 'connection', is_manual: false, type: 'depository', owner_user_id: 'self' });
  assert.deepEqual(overviewEmptyActivity({ ...input, accounts: [first, linked] }),
    { canImportManual: true, canImportLinked: true, hasLinkedLedger: true, firstManualCurrency: undefined });
  assert.deepEqual(overviewEmptyActivity({ ...input, accounts: [linked] }),
    { canImportManual: false, canImportLinked: true, hasLinkedLedger: true, firstManualCurrency: undefined });
  assert.deepEqual(overviewEmptyActivity({ ...input, accounts: [{ ...linked, owner_user_id: 'other' }] }),
    { canImportManual: false, canImportLinked: false, hasLinkedLedger: true, firstManualCurrency: undefined });
  for (const change of [{ type: 'real_estate' }, { owner_user_id: 'other' }, { is_hidden: true }]) {
    assert.deepEqual(overviewEmptyActivity({ ...input, accounts: [{ ...first, ...change }] }),
      { canImportManual: false, canImportLinked: false, hasLinkedLedger: false, firstManualCurrency: undefined });
  }
});

test('the recent activity card omits See all when it has no entries to open', () => {
  const actions = [];
  const opened = [];
  const { Activity } = loadOverview('Activity.tsx', {
    react: { useState: (initial) => [initial, empty] },
    'react-native': { Pressable: ({ children, onPress }) => { actions.push(onPress); return children; },
      Text: pass, View: pass, useWindowDimensions: () => ({ width: 375, fontScale: 1.8 }) },
    '@mintea/core': { formatFullDate: String, formatTransactionDate: String, fromIsoDate: String, formatMoney: String },
    '../ui': { Card: pass, Money: empty },
  });
  const props = { today: '2026-12-21', onRow: (...target) => opened.push(target) };
  const noRows = renderToStaticMarkup(createElement(Activity, { ...props, rows: [], fallback: 'No activity yet' }));
  assert.match(noRows, /Recent activity.*No activity yet/);
  assert.doesNotMatch(noRows, /See all/);
  const withRows = renderToStaticMarkup(createElement(Activity, { ...props, onAll: () => {}, rows: [
    { id: 'groceries', name: 'Groceries', category: 'Food', amountCents: -1000, currency: 'USD', date: props.today },
  ] }));
  assert.match(withRows, /Recent activity.*See all.*Groceries/);
  const opener = { name: 'Recent groceries' };
  actions.at(-1)({ currentTarget: opener });
  assert.deepEqual(opened, [['groceries', opener]]);
});

test('short Overview spacing keeps the complete transaction and the original tap targets', () => {
  const { Activity } = loadOverview('Activity.tsx', {
    react: { useState: () => [288, empty] },
    'react-native': {
      Pressable: ({ accessibilityLabel, children, className }) => createElement('button', { 'aria-label': accessibilityLabel, className }, children),
      Text: ({ children, className }) => createElement('span', { className }, children),
      View: ({ children, className }) => createElement('div', { className }, children),
      useWindowDimensions: () => ({ width: 320, height: 568, fontScale: 1 }),
    },
    '@mintea/core': { formatFullDate, formatTransactionDate: dates.formatTransactionDate, formatMoney },
    '../ui': { Card: pass, Money: pass },
  });
  const today = '2026-12-25';
  const rows = [{
    id: 'pass', name: 'Harbor transit pass', category: 'Maple transport', account: 'Maple credit card',
    amountCents: -4285, currency: 'USD', date: today,
  }];
  const render = (compactSpacing) => renderToStaticMarkup(createElement(Activity, { today, rows, onRow: empty, onAll: empty, compactSpacing }));
  const compact = render(true);
  assert.match(compact, /gap-1 px-5 sm:px-6 pt-1/);
  assert.match(compact, /See all, Recent activity" class="min-h-11 min-w-11 ios:min-h-\[44px\] ios:min-w-\[44px\] android:min-h-\[48px\] android:min-w-\[48px\]/);
  assert.match(compact, /min-h-\[56px\] flex-row items-start gap-2\.5 py-1\.5/);
  assert.match(compact, />Harbor transit pass<.*>\-\$42\.85<.*>Maple transport<\/span> · Maple credit card<\/span>.*>Today</);
  assert.match(compact, /web:\[overflow-wrap:anywhere\]/);
  const ordinary = render(false);
  assert.match(ordinary, /gap-1 px-5 sm:px-6 pb-1 pt-3/);
  assert.match(ordinary, /min-h-\[56px\] flex-row items-start gap-2\.5 py-2\.5/);
});

test('recent activity uses measured space for aligned, readable amounts and stacks narrow rows', () => {
  let cardWidth = 0;
  let fontScale = 1;
  let webTextScale = 1;
  let measureWidth;
  const { Activity } = loadOverview('Activity.tsx', {
    react: { useState: () => [cardWidth, (value) => { cardWidth = value; }] },
    'react-native': {
      Pressable: ({ children, className, accessibilityLabel }) => createElement('button', { className, 'aria-label': accessibilityLabel }, children),
      Text: ({ children, className }) => createElement('span', { className }, children),
      View: ({ onLayout, children, className, style }) => {
        if (onLayout) measureWidth = onLayout;
        return createElement('div', { className, style }, children);
      },
      useWindowDimensions: () => ({ width: 1280, fontScale }),
    },
    '@mintea/core': { formatFullDate, formatTransactionDate: dates.formatTransactionDate, formatMoney },
    '../ActivityGlyph': { OverviewActivityGlyph: ({ transfer, category }) => createElement('i', { 'data-glyph': transfer ?? category }) },
    '../ui': { Card: pass, Money: pass },
  });
  const today = '2026-12-21';
  const rows = [
    { id: 'groceries', name: 'Groceries', category: 'Food', amountCents: -1275, currency: 'USD', date: today,
      account: 'Willow Checking · Account 2', accountId: 'willow' },
    { id: 'refund', name: 'Market refund', category: 'Food', amountCents: 132, currency: 'CAD', date: today, pending: true },
    { id: 'long', name: 'Ceramics and glaze supplies', category: 'Transfer', transferPairId: 'missing',
      amountCents: -Number.MAX_SAFE_INTEGER, currency: 'CHF', date: today },
    { id: 'unsafe', name: 'Unsupported amount', category: 'Food', amountCents: Number.MAX_SAFE_INTEGER + 1, currency: 'USD', date: today },
  ];
  const render = (fallback) => renderToStaticMarkup(createElement(Activity, { today, rows, onRow: empty, fallback, textScale: webTextScale }));
  render();
  for (const width of [288, 344, 358, 510]) {
    measureWidth({ nativeEvent: { layout: { width } } });
    const regular = render();
    assert.match(regular, /Groceries, Food, Willow Checking · Account 2, -\$12\.75 USD/);
    assert.match(regular, />Groceries<.*-\$12\.75.*>Food<\/span> · Willow Checking · Account 2/);
    assert.equal(regular.match(/justify-between gap-x-2 gap-y-0\.5/g)?.length, rows.length);
    assert.equal(regular.match(/ml-auto items-end/g)?.length, rows.length);
    assert.equal(regular.match(/text-lg font-semibold leading-6 tracking-tight tabular-nums/g)?.length, rows.length);
    assert.equal(regular.match(/ml-auto text-right/g)?.length ?? 0, width >= 400 ? rows.length : 0);
    assert.match(regular, /Market refund.*\+CA\$1\.32.* CAD.*Pending.*Today/);
    assert.match(regular, /90,071,992,547,409\.91.*>Transfer out</);
    assert.match(regular, /Amount out of range/);
    assert.match(regular, /rounded-xl px-2 hover:bg-ink-50 active:bg-mint-50 dark:hover:bg-ink-800\/70 dark:active:bg-mint-950/);
    assert.match(regular, /web:motion-safe:transition-colors.*focus-visible:ring-inset/);
    assert.equal(regular.includes('data-glyph="Food"'), width >= 350);
    assert.equal(regular.includes('data-glyph="out"'), width >= 350);
  }
  measureWidth({ nativeEvent: { layout: { width: 358 } } });
  webTextScale = 2;
  const zoomed = render();
  assert.doesNotMatch(zoomed, /data-glyph|ml-auto items-end/);
  webTextScale = 1;
  fontScale = 1.8;
  const stacked = render();
  assert.doesNotMatch(stacked, /data-glyph|ml-auto items-end/);
  assert.equal(stacked.match(/max-w-full gap-0\.5 items-start/g)?.length, rows.length);
  assert.match(stacked, />Groceries<.*>Food<\/span> · Willow Checking · Account 2.*-\$12\.75/);
  assert.match(stacked, /Ceramics and glaze supplies.*Transfer out.*90,071,992,547,409\.91/);
  assert.doesNotMatch(render('Refresh to verify recent activity.'), /data-glyph|Groceries|Willow Checking|\$12\.75|Market refund/);
});

test('recent activity groups a verified transfer once, fills the preview, and opens either leg by its own target', () => {
  const targets = new Map();
  const opened = [];
  const { Activity } = loadOverview('Activity.tsx', {
    react: { useState: (initial) => [initial, empty] },
    'react-native': { Pressable: ({ children, onPress, accessibilityLabel }) => {
      targets.set(accessibilityLabel, onPress);
      return children;
    }, Text: pass, View: pass, useWindowDimensions: () => ({ width: 320, fontScale: 1.6 }) },
    '@mintea/core': { formatFullDate, formatTransactionDate: dates.formatTransactionDate, formatMoney },
    '../ui': { Card: pass, Money: empty },
  });
  const today = '2026-12-22';
  const transfer = { name: 'Move the tea fund', category: 'Transfer', date: today, currency: 'USD' };
  const from = { ...transfer, id: 'out', amountCents: -1237, transferPairId: 'in',
    accountId: 'checking-1', account: 'Willow Checking · Account 1' };
  const to = { ...transfer, id: 'in', amountCents: 1237, transferPairId: 'out', pending: true,
    accountId: 'checking-2', account: 'Willow Checking · Account 2' };
  const other = Array.from({ length: 6 }, (_, index) => ({ id: `ordinary-${index}`, name: `Ordinary ${index}`,
    accountId: 'checking-1', category: 'Food', amountCents: -700, currency: 'USD', date: today }));
  const render = (rows, fallback) => {
    targets.clear();
    return renderToStaticMarkup(createElement(Activity, { rows, fallback, today, onRow: (...target) => opened.push(target) }));
  };
  const preview = render([to, ...other.slice(0, 4), from, ...other.slice(4)]);
  assert.equal(preview.match(/Move the tea fund/g)?.length, 1);
  assert.match(preview, /Move the tea fund.*From · Willow Checking · Account 1.*-\$12\.37.*To · Willow Checking · Account 2.*Pending.*\$12\.37/);
  assert.match(preview, /Ordinary 4/);
  assert.doesNotMatch(preview, /Ordinary 5/);
  assert.equal(targets.size, 7);
  for (const [direction, entry] of [['from', from], ['to', to]]) {
    const [label, open] = [...targets].find(([key]) => key.startsWith(`Move the tea fund, Transfer ${direction}`));
    assert.ok(label.includes(entry.account));
    assert.ok(label.includes('December 22, 2026'));
    assert.equal(label.includes('Pending'), entry === to);
    const opener = {};
    open({ currentTarget: opener });
    assert.deepEqual(opened.pop(), [entry.id, opener]);
  }

  for (const change of [
    { transferPairId: undefined }, { transferPairId: 'other' }, { account: undefined },
    { date: '2026-12-21' }, { amountCents: 1300 }, { currency: 'CAD' }, { name: 'Bank transfer' },
    { accountId: from.accountId }, { accountId: undefined },
  ]) {
    const ungrouped = render([from, { ...to, ...change }]);
    assert.equal(targets.size, 2);
    assert.match(ungrouped, /Transfer out/);
    assert.doesNotMatch(ungrouped, /From ·|To ·/);
  }
  assert.doesNotMatch(render([from]), /Account 2|Transfer in/);
  assert.doesNotMatch(render([from, to], 'Refresh to verify recent activity.'), /Move the tea fund|Willow Checking/);
  const compact = (onAll) => renderToStaticMarkup(createElement(Activity, {
    rows: [other[0], other[1], to, other[2], other[3], from, other[4]], compact: true, today, onRow: empty, onAll,
  }));
  const phone = compact(empty);
  assert.match(phone, /See all.*Ordinary 0.*Ordinary 1.*From · Willow Checking · Account 1.*To · Willow Checking · Account 2/);
  assert.doesNotMatch(phone, /Ordinary 2/);
  assert.match(compact(undefined), /Ordinary 4/);
});

test('a bill total needs the same active accounts, including the card and its payment source', () => {
  const cash = account('cash', { household_id: 'family' });
  const card = account('card', { household_id: 'family' });
  const entries = [{ bill: { accountId: 'cash', plan: { card_account_id: 'card' } } }];
  assert.ok(overviewBillScopeMatches([card, cash], [cash, card], entries));
  assert.ok(overviewBillScopeMatches([], [], [{ bill: { accountId: null, plan: {} } }]));
  assert.ok(!overviewBillScopeMatches([cash], [cash], entries));
  assert.ok(!overviewBillScopeMatches([card], [card], entries));
  for (const changed of [{ is_hidden: true }, { deleted_at: 'today' }, { merged_into_account_id: 'cash' },
    { currency: 'EUR' }, { household_id: 'former' }]) {
    assert.ok(!overviewBillScopeMatches([cash, { ...card, ...changed }], [cash, card], entries));
  }
  assert.ok(!overviewBillScopeMatches([cash, card], [cash], []));
  assert.ok(!overviewBillScopeMatches([cash, card], [cash, cash], []));
  assert.ok(overviewBillScopeMatches([cash, { ...card, is_hidden: true }], [cash], []));
});

test('the 30-day bill card shows the next payments before exact totals and full-window counts', () => {
  const actions = [];
  let cardWidth = 0;
  let fontScale = 1;
  let measure;
  const { ComingUp } = loadOverview('Activity.tsx', {
    react: { useState: () => [cardWidth, (value) => { cardWidth = value; }] },
    'react-native': {
      Pressable: ({ children, onPress, accessibilityLabel }) => {
        actions.push(onPress);
        return createElement('button', { 'aria-label': accessibilityLabel }, children);
      },
      Text: ({ children, className }) => createElement('span', { className }, children), View: ({ children, className, onLayout }) => {
        if (onLayout) measure = onLayout;
        return createElement('div', { className }, children);
      },
      useWindowDimensions: () => ({ width: 1240, fontScale }),
    },
    '@mintea/core': {
      addBillDays, recurringTotals, formatFullDate: String, formatShortDate: String, formatMoney,
    },
    '../ui': { Card: pass, Money: ({ cents, currency }) => formatMoney(cents, { currency }) },
  });
  const entries = ['Cash', 'Light', 'Music', 'Holiday'].map((name, index) => ({
    date: index === 3 ? '2027-01-19' : `2026-12-2${index + 1}`, amountCents: index === 3 ? 1 : 200,
    bill: { id: name, name, currency: index === 0 ? 'EUR' : 'USD', plan: index === 3 ? null : {} },
  }));
  const visits = [];
  const props = { today: '2026-12-21', entries, onDay: (day) => visits.push(day), onPress: () => visits.push('agenda') };
  const render = (other = {}) => renderToStaticMarkup(createElement(ComingUp, { ...props, ...other }));
  const summary = render();
  assert.match(summary, /See all.*Cash.*scheduled 2026-12-21.*Light.*Music.*Showing 3 of 4.*30-day totals · 2026-12-21 – 2027-01-19/);
  assert.match(summary, />EUR<\/span><span [^>]*>2\.00<\/span><\/div>.*>USD<\/span><span [^>]*>4\.01<\/span><\/div><\/div><span [^>]*>3 tracked · 1 estimated<\/span>/);
  assert.doesNotMatch(summary, /Holiday|6\.01|may duplicate/);
  const withOverlap = entries.map((event, i) => i === 3 ? { ...event, hasPossibleScheduleOverlap: true } : event);
  const ambiguous = render({ entries: withOverlap });
  assert.match(ambiguous, /Showing 3 of 4.*EUR.*2\.00.*USD.*4\.01.*Includes \$0\.01 in estimates that may duplicate tracked bills\./);
  assert.doesNotMatch(ambiguous, /Holiday/);
  assert.equal(ambiguous.match(/may duplicate/g)?.length, 1);
  assert.doesNotMatch(render({ entries: withOverlap, fallback: 'Refresh' }), /may duplicate|0\.01/);
  actions[0]();
  actions[1]();
  actions[2]();
  assert.deepEqual(visits, ['agenda', '2026-12-21', '2026-12-22']);
  const withheld = render({ fallback: 'Refresh' });
  assert.match(withheld, /Refresh/);
  assert.doesNotMatch(withheld, /USD|EUR|Cash|estimated|30-day totals|Showing 3 of/);
  assert.match(render({ entries: [], hasTrackedBills: true }), /No tracked or estimated payments in the next 30 days/);
  const firstUse = render({ entries: [], hasTrackedBills: false, onAdd: () => visits.push('add') });
  assert.match(firstUse, /Track a bill to see its next payment here.*\+ Track a bill/);
  assert.doesNotMatch(firstUse, /No bills expected|No payments due/);
  actions.at(-1)();
  assert.equal(visits.pop(), 'add');
  assert.doesNotMatch(render({ entries: [], hasTrackedBills: false, fallback: 'Unavailable' }), /Track a bill|30-day totals/);
  assert.match(render({ entries: [{ ...entries[0], amountCents: Number.MAX_SAFE_INTEGER + 1 }] }), /EUR<\/span><span [^>]*>Out of range/);

  const rich = { ...entries[0], amountCents: Number.MAX_SAFE_INTEGER,
    bill: { ...entries[0].bill, name: 'Community garden annual membership and maintenance' } };
  measure({ nativeEvent: { layout: { width: 344 } } });
  const sidebar = render({ entries: [rich] });
  assert.match(sidebar, /aria-label="Community garden annual membership and maintenance, €90,071,992,547,409\.91, scheduled 2026-12-21/);
  assert.match(sidebar, /min-w-0 max-w-full ml-auto.*90,071,992,547,409\.91/);
  measure({ nativeEvent: { layout: { width: 286 } } });
  assert.match(render({ entries: [rich] }), /min-w-full flex-1.*maintenance.*90,071,992,547,409\.91/);
  const cad = { ...rich, bill: { ...rich.bill, id: 'cad', currency: 'CAD' }, amountCents: 123_456_789_017 };
  const usd = { ...rich, bill: { ...rich.bill, id: 'usd', currency: 'USD' } };
  const compact = render({ entries: [cad, usd] });
  const compactTotals = compact.split('30-day totals')[1];
  assert.match(compactTotals, />CAD<\/span><span [^>]*>1,234,567,890\.17<\/span>/);
  assert.match(compactTotals, />USD<\/span><span [^>]*>90,071,992,547,409\.91<\/span>/);
  assert.doesNotMatch(compact, /Showing 3 of/);
  assert.doesNotMatch(compactTotals, /\$/);
  measure({ nativeEvent: { layout: { width: 344 } } });
  fontScale = 1.6;
  assert.match(render({ entries: [rich] }), /min-w-full flex-1/);
  assert.match(render({ entries: [cad, usd] }), />CAD<\/span><span [^>]*web:\[overflow-wrap:anywhere\][^>]*>1,234,567,890\.17<\/span>/);
});

test('the Overview footer scales both web amounts with the reader’s text size and leaves native scaling to the system', () => {
  const rendered = [];
  const device = { OS: 'web' };
  const window = { width: 320, fontScale: 2 };
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    'react-native': { Platform: device, View: pass, Pressable: pass, useWindowDimensions: () => window,
      Text: ({ children, ...props }) => {
        if (props.accessibilityLabel?.startsWith('$')) rendered.push(props);
        return children;
      } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': {
      buildFinancialChartSeries: () => [], financialMetricHeadline: () => null, balanceTrendComparison: () => ({ observations: 0 }),
      FINANCIAL_METRIC_DEFINITIONS: { netWorth: { emptyMessage: 'No balance snapshots yet.' } }, RANGE_PRESETS: ['6M'], formatMoney,
    },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty },
    '../ui': { Card: pass, ErrorNotice: empty, Skeleton: empty, Money: empty },
    '../FinancialChart': { FinancialChart: empty },
    './TrendControls': { TrendControls: empty },
  });
  function amounts() {
    rendered.length = 0;
    renderToStaticMarkup(createElement(TrendPanel, {
      data: [], currency: 'USD', currencies: ['USD'], preset: '6M', openAccounts: empty,
      summary: { netCents: 354076, assetsCents: 432198, liabilitiesCents: -78122 },
    }));
    assert.deepEqual(rendered.map(({ accessibilityLabel }) => accessibilityLabel), ['$4,321.98', '$781.22']);
    return rendered;
  }
  for (const amount of amounts()) {
    assert.equal(amount.style?.fontSize, undefined);
    assert.match(amount.className, /text-sm\b/);
  }
  window.width = 1260;
  for (const amount of amounts()) {
    assert.equal(amount.style?.fontSize, undefined);
    assert.match(amount.className, /text-xl\b/);
  }
  window.width = 320;
  for (const os of ['ios', 'android']) {
    device.OS = os;
    for (const amount of amounts()) assert.equal(amount.style.fontSize, 14);
  }
});

test('no included balances is unavailable while zero is still a recorded amount', () => {
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    'react-native': { Platform: { OS: 'web' }, Pressable: pass, Text: pass, View: pass, useWindowDimensions: () => ({ fontScale: 1.8 }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': {
      buildFinancialChartSeries: () => [], financialMetricHeadline: () => null, balanceTrendComparison: () => ({ observations: 0 }),
      FINANCIAL_METRIC_DEFINITIONS: { netWorth: { emptyMessage: 'No balance snapshots yet.' } }, RANGE_PRESETS: ['6M'], formatMoney,
    },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: () => {} },
    '../ui': { Card: pass, ErrorNotice: empty, Skeleton: empty, Money: ({ cents }) => cents === 0 ? '$0.00' : `${cents}` },
    '../FinancialChart': { FinancialChart: empty },
    './TrendControls': { TrendControls: empty },
  });
  const props = { data: [], currency: 'USD', currencies: ['USD'], preset: '6M', openAccounts: () => {} };
  const excluded = renderToStaticMarkup(createElement(TrendPanel, { ...props, summary: null }));
  assert.match(excluded, /No USD accounts are included in net worth.*View accounts in USD/);
  assert.doesNotMatch(excluded, /\$0\.00/);
  const zero = renderToStaticMarkup(createElement(TrendPanel, { ...props, summary: { netCents: 0, assetsCents: 0, liabilitiesCents: 0 } }));
  assert.match(zero, /\$0\.00.*No balance snapshots yet/);
  assert.match(zero, /Latest assets.*Latest liabilities.*View accounts/);
  const multiple = renderToStaticMarkup(createElement(TrendPanel, {
    ...props, currencies: ['USD', 'CAD'], currency: 'CAD', summary: { netCents: 0, assetsCents: 0, liabilitiesCents: 0 },
  }));
  assert.match(multiple, /Latest liabilities.*View accounts in CAD/);
  const stale = renderToStaticMarkup(createElement(TrendPanel, {
    ...props, balancesStale: true, summary: { netCents: 0, assetsCents: 0, liabilitiesCents: 0 },
  }));
  assert.doesNotMatch(stale, /View accounts/);
});

test('Overview explains a shorter balance comparison within the selected range', () => {
  const reading = (date, cents, coverage = {}) => {
    const metric = {
      eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: date, ...coverage,
    };
    return { date, netCents: cents, assetsCents: cents, cashFlowCents: 0, balanceCoverage: { netWorth: metric, assets: metric } };
  };
  const june = { date: '2026-06-26', netCents: null, assetsCents: null, cashFlowCents: 0, balanceCoverage: null };
  const september = reading('2026-09-26', 25000);
  const december = reading('2026-12-26', 30000);
  for (const platform of ['web', 'ios']) {
    const { TrendPanel } = loadOverview('TrendPanel.tsx', {
      'react-native': {
        Platform: { OS: platform }, View: pass, useWindowDimensions: () => ({ width: 320, height: 568, fontScale: 2 }),
        Text: ({ children, className, accessibilityLiveRegion, 'aria-live': live }) => createElement('span', {
          className, 'aria-live': live, 'data-live-region': accessibilityLiveRegion,
        }, children),
        Pressable: ({ children, accessibilityLabel, 'aria-checked': checked }) =>
          createElement('button', { 'aria-label': accessibilityLabel, 'aria-checked': checked }, children),
      },
      '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
      '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['3M', '6M'] },
      '../../lib/theme': { useTheme: () => ({ colors: {} }) },
      '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
      '../../lib/choiceKeyboard': { moveInlineRadio: empty },
      '../ui': { Card: pass, ErrorNotice: empty, Money: empty },
      '../FinancialChart': {
        FinancialChart: ({ comparison, headlineLabel }) => createElement('div', { 'data-headline': headlineLabel }, comparison),
        balancePointStatus: (point, carriedLabel) => point.coverage?.recordedAccounts ? 'Recorded' : carriedLabel,
      },
      './TrendControls': { TrendControls: empty },
    });
    const render = (overrides = {}) => renderToStaticMarkup(createElement(TrendPanel, {
      data: [june, september, december], preset: '6M', currency: 'USD', currencies: ['USD', 'CAD'],
      summary: { netCents: 30000, assetsCents: 30000, liabilitiesCents: 0 }, openAccounts: empty,
      ...overrides,
    })).replaceAll('<!-- -->', '');
    const short = render();
    const note = 'This comparison starts at the first available balance.';
    assert.match(short, /aria-label="6M chart range" aria-checked="true"/);
    assert.match(short, /\+\$50\.00 \(20\.0%\).*Sep 26 – Dec 26/);
    assert.equal(short.split(note).length - 1, 1);
    assert.match(short, /dark:text-ink-300[^>]*aria-live="polite" data-live-region="polite">This comparison starts/);

    const carry = reading('2026-06-26', 10000, { recordedAccounts: 0, lastRecordedDate: '2026-06-18' });
    const complete = render({ data: [carry, september, december] });
    assert.match(complete, /Jun 26 – Dec 26/);
    assert.doesNotMatch(complete, /first available balance|Available balances begin/);

    const unverified = reading('2026-07-02', null, { recordedAccounts: 0, coveredAccounts: 0, lastRecordedDate: null, unverifiedAccounts: 1 });
    const asset = render({ data: [june, unverified, september, december], currency: 'CAD', display: { metric: 'assets', chart: 'bar' } });
    assert.match(asset, /Verified assets, December 26, 2026.*Available balances begin September 26, 2026.*verified CAD balances only/);
    assert.doesNotMatch(asset, /20\.0%|first available balance/);

    const lastUnverified = { ...unverified, date: '2026-12-26' };
    const endingGap = render({ data: [carry, september, lastUnverified], currency: 'CAD' });
    assert.match(endingGap, /Verified chart closing balance, September 26, 2026.*No verified CAD balance for December 26, 2026/);
    assert.doesNotMatch(endingGap, /first available balance|Available balances begin/);
    assert.doesNotMatch(render({ display: { metric: 'cashFlow', chart: 'line' } }), /first available balance|Available balances begin/);
  }
});

test('Overview shows one amount before and after the first balance date, with ranges to find earlier observations', () => {
  const actions = new Map();
  const todayTrigger = { current: null };
  const earlierTrigger = { current: null };
  const actionKeys = new Map();
  const firstViewport = { width: 320, height: 530, fontScale: 1 };
  const jsxRuntime = createRequire(import.meta.url)('react/jsx-runtime');
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    'react/jsx-runtime': { ...jsxRuntime, jsxs(type, props, key) {
      if (props.ref === todayTrigger || props.ref === earlierTrigger) actionKeys.set(props.ref, key);
      return jsxRuntime.jsxs(type, props, key);
    } },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, useWindowDimensions: () => firstViewport,
      Pressable: ({ accessibilityLabel, children, onPress }) => {
        if (accessibilityLabel) actions.set(accessibilityLabel, onPress);
        const label = (Array.isArray(children) ? children[0] : children)?.props?.children;
        if (typeof label === 'string') actions.set(label, onPress);
        return createElement('button', { 'aria-label': accessibilityLabel }, children);
      } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M', '6M', 'ALL'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty },
    '../ui': { Card: pass, ErrorNotice: empty, Money: ({ cents, currency }) => cents === null ? 'Out of range' : formatMoney(cents, { currency }) },
    '../FinancialChart': { FinancialChart: ({ headlineCents }) => createElement('div', { 'data-chart': true }, formatMoney(headlineCents)),
      balancePointStatus: () => null },
    './TrendControls': { TrendControls: ({ balanceAction }) => balanceAction },
  });
  let opens = 0;
  let earlier = 0;
  let selectedRange;
  const props = {
    data: [{ date: '2026-12-21', netCents: null, cashFlowCents: -1000, balanceCoverage: null }],
    preset: '6M', currency: 'USD', currencies: ['USD'], openAccounts() {}, onPreset: (range) => { selectedRange = range; },
    summary: { netCents: 432198, assetsCents: 432198, liabilitiesCents: 0 },
    todayBalance: { label: 'Update today’s balance', trigger: todayTrigger, open: () => { opens++; } },
    earlierBalances: { label: 'Add earlier balances', trigger: earlierTrigger, open: () => { earlier++; } },
  };
  const render = (overrides = {}) => renderToStaticMarkup(createElement(TrendPanel, { ...props, noBalanceHistory: true, ...overrides }));
  const firstBalance = render();
  assert.match(firstBalance, /Current total.*\$4,321\.98.*Record a balance.*Update today’s balance.*View accounts/);
  assert.equal(firstBalance.match(/\$4,321\.98/g).length, 1);
  firstViewport.fontScale = 2;
  const enlarged = render();
  assert.doesNotMatch(enlarged, /Current total/);
  assert.match(enlarged, /\$4,321\.98.*Record a balance.*Update today’s balance.*View accounts/);
  Object.assign(firstViewport, { width: 660, height: 340, fontScale: 1 });
  const landscape = render();
  assert.doesNotMatch(landscape, /Current total/);
  assert.match(landscape, /\$4,321\.98.*Record a balance.*Update today’s balance.*View accounts/);
  firstViewport.height = 440;
  assert.match(render(), /Current total/);
  Object.assign(firstViewport, { width: 320, height: 530 });
  assert.doesNotMatch(firstBalance, /chart range|Latest assets|Add earlier balances/);
  const withEarlier = render({ earlierBalances: { ...props.earlierBalances, showAlongsideToday: true } });
  assert.match(withEarlier, /Update today’s balance.*Add earlier balances.*View accounts/);
  actions.get('Update today’s balance')();
  assert.equal(opens, 1);
  assert.match(render({ todayBalance: undefined }), /Add earlier balances/);
  assert.match(render({ summary: { netCents: null } }), /Current total.*Out of range/);
  assert.match(render({ summary: { netCents: 0 } }), /\[quiet leaf\].*Current total.*\$0\.00/);
  assert.doesNotMatch(render({ noBalanceHistory: false }), /\[quiet leaf\]/);
  assert.doesNotMatch(render({ balancesStale: true }), /\[quiet leaf\]/);
  assert.match(render({ display: { metric: 'cashFlow', chart: 'line' } }), /1M chart range/);
  assert.match(render({ noBalanceHistory: false }), /1M chart range/);

  const firstObservation = { ...props.data[0], netCents: 432198, balanceCoverage: {
    netWorth: { eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: '2026-12-21' },
  } };
  const recorded = (data, overrides = {}) => render({ data, noBalanceHistory: false, todayBalance: undefined, ...overrides });
  const withHistory = recorded([firstObservation]);
  assert.match(withHistory, /Up to five years of history.*Recorded December 21, 2026.*\$4,321\.98.*A second balance date starts the trend.*Add earlier balances.*View accounts/);
  const fromBank = recorded([firstObservation], { includesBankBalances: true });
  assert.match(fromBank, /Recorded December 21, 2026.*Bank balance dates show when Mintea recorded the amounts/);
  assert.equal(withHistory.match(/\$4,321\.98/g).length, 1);
  assert.doesNotMatch(withHistory, /Update today’s balance|Current total|Latest assets|data-chart/);
  assert.ok(actionKeys.get(todayTrigger));
  assert.ok(actionKeys.get(earlierTrigger));
  assert.notEqual(actionKeys.get(todayTrigger), actionKeys.get(earlierTrigger));
  actions.get('Up to five years of history')();
  actions.get('Add earlier balances')();
  assert.equal(selectedRange, 'ALL');
  assert.equal(earlier, 1);

  const partialObservation = { ...firstObservation, netCents: 132198, balanceCoverage: {
    netWorth: { ...firstObservation.balanceCoverage.netWorth, eligibleAccounts: 2 },
  } };
  const partial = recorded([partialObservation], {
    todayBalance: props.todayBalance, earlierBalances: { ...props.earlierBalances, showAlongsideToday: true },
  });
  assert.match(partial, /Current total.*\$4,321\.98.*History covers 1 of 2 accounts on December 21, 2026.*Update today’s balance.*Add earlier balances/);
  assert.doesNotMatch(partial, /\$1,321\.98|data-chart/);

  const nextDate = '2026-12-22';
  const partialCarried = { ...partialObservation, date: nextDate, balanceCoverage: {
    netWorth: { ...partialObservation.balanceCoverage.netWorth, recordedAccounts: 0 },
  } };
  const carriedPartialHistory = recorded([partialObservation, partialCarried]);
  assert.match(carriedPartialHistory, /Current total.*\$4,321\.98.*History covers 1 of 2 accounts on December 21, 2026/);
  assert.doesNotMatch(carriedPartialHistory, /December 22|Update today’s balance|\$1,321\.98/);

  const carried = { ...firstObservation, date: nextDate, balanceCoverage: {
    netWorth: { ...firstObservation.balanceCoverage.netWorth, recordedAccounts: 0 },
  } };
  let updates = 0;
  const updateBalance = { label: 'Update balance', trigger: { current: null }, open: () => { updates++; } };
  const afterOneDay = recorded([firstObservation, carried], { balanceDetails: () => 'Account changes', updateBalance });
  assert.match(afterOneDay, /Recorded December 21, 2026.*Add earlier balances.*<button>View accounts<\/button><button>Update balance<\/button>/);
  actions.get('Update balance')();
  assert.equal(updates, 1);
  const updateWithPartialHistory = recorded([partialObservation, partialCarried], { updateBalance });
  assert.match(updateWithPartialHistory, /Current total.*\$4,321\.98.*History covers 1 of 2 accounts on December 21, 2026.*Update balance/);
  assert.doesNotMatch(updateWithPartialHistory, /\$1,321\.98|data-chart/);
  assert.doesNotMatch(recorded([firstObservation, carried], { updateBalance, balancesStale: true }), /Update balance/);
  assert.doesNotMatch(afterOneDay, /December 22|data-chart|Account changes/);

  const nextObservation = { ...carried, netCents: 433000, balanceCoverage: {
    netWorth: { ...firstObservation.balanceCoverage.netWorth, lastRecordedDate: nextDate },
  } };
  const afterTwoDays = recorded([firstObservation, nextObservation], { balanceDetails: () => 'Account changes', updateBalance });
  assert.match(afterTwoDays, /Update balance.*data-chart="true">\$4,330\.00.*Account changes.*View accounts/);
  assert.equal(afterTwoDays.match(/Update balance/g)?.length, 1);
  actions.get('Update balance')();
  assert.equal(updates, 2);
  assert.doesNotMatch(afterTwoDays, /A second balance date starts the trend|Add earlier balances/);

  const debt = recorded([firstObservation], { currency: 'CAD', currencies: ['USD', 'CAD'],
    summary: { netCents: 433000, assetsCents: 443000, liabilitiesCents: -10000 } });
  assert.match(debt, /Recorded December 21, 2026.*CA\$4,321\.98.*Current account totals.*Assets.*CA\$4,430\.00.*Liabilities.*CA\$100\.00.*View accounts in CAD/);
});

test('Overview keeps one balance update above the chart with several currencies or larger text', () => {
  const actions = new Map();
  const actionStyles = new Map();
  const calls = [];
  let window = { width: 390, fontScale: 1 };
  let picker = null;
  let currency = 'CAD';
  let measureHeading;
  let slot = 0;
  const state = [];
  const react = createRequire(import.meta.url)('react');
  const modules = {
    'react-native': { Platform: { OS: 'web' }, Text: pass, useWindowDimensions: () => window,
      View: ({ accessibilityRole, accessibilityLabel, className, children, onLayout, 'aria-level': level }) => {
        if (onLayout && className.startsWith('flex-row flex-wrap')) measureHeading = onLayout;
        if (accessibilityRole === 'header') return createElement('h' + level, { 'aria-label': accessibilityLabel }, children);
        return createElement('div', { className }, children);
      },
      Pressable: ({ accessibilityLabel, accessibilityHint, className, children, onPress }) => {
        const label = accessibilityLabel ?? accessibilityHint ?? (Array.isArray(children) ? children[0] : children)?.props?.children;
        actions.set(label, onPress);
        actionStyles.set(label, className);
        return createElement('button', { 'aria-label': accessibilityLabel }, children);
      },
    },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M', '6M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty, movePickerFocus: empty },
    '../ui': { Card: pass, ErrorNotice: empty, Money: empty },
    '../FinancialChart': { FinancialChart: () => createElement('div', { 'data-chart': true }), balancePointStatus: () => null },
  };
  const { TrendControls } = loadOverview('TrendControls.tsx', {
    ...modules, react: { ...react, useState: () => [picker, (change) => {
      picker = typeof change === 'function' ? change(picker) : change;
    }] },
  });
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    ...modules, './TrendControls': { TrendControls },
    react: { ...react, useState(initial) {
      const index = slot++;
      if (!(index in state)) state[index] = typeof initial === 'function' ? initial() : initial;
      return [state[index], (value) => { state[index] = value; }];
    } },
  });
  const render = (currencies) => {
    actions.clear();
    actionStyles.clear();
    slot = 0;
    return renderToStaticMarkup(createElement(TrendPanel, {
      data: [{ date: '2026-12-20', netCents: 1250 }, { date: '2026-12-21', netCents: 1300 }],
      summary: { netCents: 1300, assetsCents: 1300, liabilitiesCents: 0 },
      currency, currencies, onCurrency: (next) => { currency = next; }, preset: '1M', onPreset: empty,
      openAccounts: () => calls.push(`accounts in ${currency}`), openCombined: () => calls.push('all currencies'),
      updateBalance: { label: 'Update balance', trigger: null, open: () => calls.push(`update in ${currency}`) },
    }));
  };

  const multiple = render(['USD', 'CAD']);
  assert.match(multiple, /flex-wrap[^>]*>.*Chart options, Net worth.*Overview currency, CAD.*<button>Update balance<\/button>.*1M chart range.*data-chart="true".*View accounts in CAD/);
  assert.match(multiple, /<h2 aria-label="Net worth"><button aria-label="Chart options, Net worth">Net worth<\/button><\/h2>/);
  assert.equal(multiple.match(/Update balance/g)?.length, 1);
  actions.get('Overview currency, CAD')();
  assert.match(render(['USD', 'CAD']), /Choose a currency.*All currencies in Accounts/);
  actions.get('All currencies in Accounts')();
  render(['USD', 'CAD']);
  actions.get('Overview currency, CAD')();
  render(['USD', 'CAD']);
  actions.get('USD')();
  assert.match(render(['USD', 'CAD']), /Overview currency, USD.*Update balance.*View accounts in USD/);
  actions.get('Update balance')();
  actions.get('Open account balances in USD.')();
  assert.deepEqual(calls, ['all currencies', 'update in USD', 'accounts in USD']);

  window = { width: 320, fontScale: 1.8 };
  const largeText = render(['USD']);
  assert.match(largeText, /flex-wrap[^>]*>.*Chart options, Net worth.*<button>Update balance<\/button>.*data-chart="true".*View accounts/);
  assert.match(actionStyles.get('Update balance'), /\bself-start\b/);
  assert.equal(largeText.match(/Update balance/g)?.length, 1);
  assert.doesNotMatch(largeText, /Overview currency/);

  currency = 'CAD';
  const singleNonUSD = render(['CAD']);
  assert.match(singleNonUSD, /Chart options, Net worth.*CAD<button>Update balance<\/button>.*data-chart="true"/);
  assert.doesNotMatch(singleNonUSD, /Overview currency/);

  window = { width: 1200, fontScale: 1 };
  measureHeading({ nativeEvent: { layout: { width: 720 } } });
  const wide = render(['USD', 'CAD']);
  assert.match(wide, /data-chart="true".*View accounts in CAD.*<button>Update balance<\/button>/);
  assert.match(actionStyles.get('Update balance'), /\bself-center\b/);
  assert.equal(wide.match(/Update balance/g)?.length, 1);

  window.fontScale = 2;
  const enlargedWide = render(['USD', 'CAD']);
  assert.match(enlargedWide, /Overview currency, CAD.*<button>Update balance<\/button>.*1M chart range.*data-chart="true".*View accounts in CAD/);
  assert.match(actionStyles.get('Update balance'), /\bself-start\b/);
  assert.equal(enlargedWide.match(/Update balance/g)?.length, 1);
});

test('chart choices stay keyboard reachable, close after selection and return focus to the chart trigger', () => {
  const actions = new Map();
  const groups = new Map();
  const effects = [];
  const focused = [];
  const changes = [];
  const nodes = new Map();
  const movePickerFocus = () => {};
  let panel = null;
  let display = { metric: 'netWorth', chart: 'line' };
  const { TrendControls } = loadOverview('TrendControls.tsx', {
    react: { ...createRequire(import.meta.url)('react'), useEffect: (effect) => effects.push(effect),
      useState: () => [panel, (next) => { panel = typeof next === 'function' ? next(panel) : next; }] },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: (props) => {
      if (props.accessibilityLabel) groups.set(props.accessibilityLabel, props);
      return props.children;
    }, Pressable: (props) => {
      const label = props.accessibilityLabel;
      if (!nodes.has(label)) nodes.set(label, { focus: () => focused.push(label) });
      if (props.ref) props.ref.current = nodes.get(label);
      actions.set(label, props);
      return props.children;
    } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': financialCharts,
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { movePickerFocus },
  });
  const render = () => {
    actions.clear();
    groups.clear();
    renderToStaticMarkup(createElement(TrendControls, {
      display, onDisplay: (next, opener) => { display = next; changes.push({ next, opener }); },
      currency: 'USD', currencies: ['USD', 'CAD'], onWidth: empty, onCurrency: empty,
    }));
    effects.splice(0).forEach((effect) => effect());
  };

  render();
  const trigger = 'Chart options, Net worth';
  actions.get(trigger).onPress();
  render();
  assert.equal(focused.at(-1), 'Line chart');
  assert.equal(groups.get('Chart style').onKeyDown, movePickerFocus);
  assert.equal(actions.get('Bar chart').accessibilityRole, 'button');
  assert.equal(actions.get('Line chart')['aria-pressed'], true);
  actions.get('Bar chart').onPress();
  assert.deepEqual(changes, [{ next: { metric: 'netWorth', chart: 'bar' }, opener: nodes.get(trigger) }]);
  assert.equal(focused.at(-1), trigger);
  render();
  assert.equal(actions.has('Bar chart'), false);

  actions.get(trigger).onPress();
  render();
  assert.equal(focused.at(-1), 'Bar chart');
  actions.get('Bar chart').onPress();
  assert.equal(changes.length, 1);
  render();
  actions.get(trigger).onPress();
  render();
  actions.get('Cash. Balances in cash accounts').onPress();
  assert.deepEqual(display, { metric: 'cash', chart: 'bar' });
  assert.equal(focused.at(-1), trigger);
  render();
  assert.equal(actions.get('Chart options, Cash')['aria-expanded'], false);
  assert.ok(actions.has('Overview currency, USD'));
});

test('chart choices reveal the updated plot on short screens while the opener still has focus', () => {
  const opener = {};
  const dateAxis = {};
  let axisReady;
  const document = { activeElement: opener };
  const viewport = { width: 320, height: 568, fontScale: 1 };
  const states = [];
  const effects = [];
  const frames = [];
  const reveals = [];
  let slot = 0;
  let options;
  let display = { metric: 'netWorth', chart: 'line' };
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    react: { ...createRequire(import.meta.url)('react'), useState(initial) {
      const index = slot++;
      if (!(index in states)) states[index] = initial;
      return [states[index], (value) => { states[index] = value; }];
    }, useRef(initial) { return states[slot++] ??= { current: initial }; },
    useLayoutEffect: (effect) => effects.push(effect) },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, Pressable: pass, useWindowDimensions: () => viewport },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M', '6M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => false },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty },
    '../ui': { Card: pass, ErrorNotice: empty, Money: empty },
    '../FinancialChart': { FinancialChart: (props) => { axisReady = props.onOverviewAxisReady; return null; }, balancePointStatus: empty },
    './TrendControls': { TrendControls: (props) => { options = props; return null; } },
  }, { document, requestAnimationFrame: (callback) => frames.push(callback), cancelAnimationFrame: empty });
  const render = () => {
    slot = 0;
    renderToStaticMarkup(createElement(TrendPanel, {
      data: [{ date: '2026-12-20', netCents: 1000 }, { date: '2026-12-21', netCents: 2000 }],
      summary: { netCents: 2000, assetsCents: 2000, liabilitiesCents: 0 },
      currency: 'USD', currencies: ['USD'], onCurrency: empty, preset: '1M', onPreset: empty, openAccounts: empty,
      display, onDisplay: (next) => { display = next; },
      revealChart: (control, target, current) => reveals.push([control, target, current()]),
    }));
    effects.splice(0).forEach((effect) => effect());
  };

  render();
  options.onDisplay({ metric: 'netWorth', chart: 'bar' }, opener);
  render();
  assert.equal(frames.length, 0, 'a new chart can still be waiting for its width');
  axisReady(dateAxis);
  axisReady(dateAxis);
  frames.splice(0).forEach((frame) => frame());
  assert.deepEqual(reveals, [[opener, dateAxis, true]]);
  options.onDisplay({ metric: 'netWorth', chart: 'line' }, opener);
  render();
  axisReady(dateAxis);
  document.activeElement = {};
  frames.splice(0).forEach((frame) => frame());
  assert.equal(reveals.length, 1);
  document.activeElement = opener;
  document.hidden = true;
  options.onDisplay({ metric: 'netWorth', chart: 'bar' }, opener);
  render();
  axisReady(dateAxis);
  frames.splice(0).forEach((frame) => frame());
  assert.equal(reveals.length, 1);
  document.hidden = false;
  Object.assign(viewport, { width: 1200, height: 900 });
  render();
  options.onDisplay({ metric: 'netWorth', chart: 'line' }, opener);
  render();
  axisReady(dateAxis);
  assert.equal(frames.length, 0);
});

test('a phone trend preview keeps verified dates and amounts and expands in the current reader and currency only', () => {
  const Platform = { OS: 'web' };
  const readings = [];
  let slot;
  let evidence;
  let chart;
  let toggle;
  let accountsLink;
  let controlledChart;
  let motion = true;
  const window = { width: 320, height: 568, fontScale: 1 };
  const states = [];
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    react: { ...createRequire(import.meta.url)('react'), useState(initial) {
      const i = slot++;
      if (!(i in states)) states[i] = initial;
      return [states[i], (value) => { states[i] = value; }];
    }, useRef(initial) { return states[slot++] ??= { current: initial }; } },
    'react-native': { Platform, Text: pass, View: (props) => {
      if (props.accessible) readings.push(props.accessibilityLabel);
      if (props.nativeID) controlledChart = props;
      return props.children;
    }, useWindowDimensions: () => window,
      Pressable: (props) => {
        if (props.accessibilityState?.expanded !== undefined) toggle = props;
        if (props.accessibilityHint?.startsWith('Open account balances')) accountsLink = props;
        return props.children;
      } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M', '6M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useMotionAllowed': { useMotionAllowed: () => motion },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty },
    '../ui': { Card: pass, ErrorNotice: empty, Money: ({ cents, currency }) => cents === null ? 'Out of range' : formatMoney(cents, { currency }) },
    '../FinancialChart': { FinancialChart: (props) => {
      chart = props;
      const disclosure = props.overviewDisclosure;
      controlledChart = disclosure ? { nativeID: disclosure.id, children: props.overviewPreview ? null : disclosure.ranges } : undefined;
      return createElement('div', null, formatMoney(props.headlineCents, { currency: props.currency }), props.comparison, disclosure?.trigger, controlledChart?.children);
    }, balancePointStatus: (point, carriedLabel) => point.coverage?.recordedAccounts ? 'Recorded' : carriedLabel },
    './TrendControls': { TrendControls: ({ balanceAction }) => balanceAction },
  });
  const reading = (date, netCents, coverage = {}) => ({ date, netCents, balanceCoverage: { netWorth: {
    eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: date, ...coverage,
  } } });
  const first = reading('2026-12-01', 10000);
  const last = reading('2026-12-20', 15010);
  const props = {
    allowPreview: true, data: [first, last], preset: '6M', currency: 'USD', currencies: ['USD', 'CAD'],
    summary: { netCents: 15010, assetsCents: 15010, liabilitiesCents: 0 }, historyScope: ['reader', 'home', [['bank']]],
    updateBalance: { label: 'Update balance', trigger: null, open: empty },
    openAccounts: empty, balanceDetails: () => { evidence++; return 'Balance details'; },
  };
  const render = (overrides = {}) => {
    slot = evidence = 0;
    readings.length = 0;
    toggle = chart = controlledChart = undefined;
    return renderToStaticMarkup(createElement(TrendPanel, { ...props, ...overrides }));
  };
  const preview = render();
  assert.deepEqual(readings, []);
  assert.match(preview, /Update balance.*\$150\.10.*\+\$50\.10.*since Dec 1 · as of Dec 20.*Explore chart.*View accounts in USD/);
  assert.doesNotMatch(preview, /1M6M|Latest assets|Balance details/);
  assert.equal(chart.overviewPreview, true);
  assert.equal(chart.height, 50);
  window.height = 503;
  render();
  assert.equal(chart.height, 40);
  const carried = reading('2026-12-23', 15010, { recordedAccounts: 0, lastRecordedDate: last.date });
  assert.match(render({ data: [first, last, carried] }), /\+\$50\.10.*since Dec 1 · last recorded Dec 20.*Explore chart/);
  for (const os of ['ios', 'android']) {
    Platform.OS = os;
    render({ data: [first, last, carried] });
    assert.deepEqual(readings, ['Net worth change, +$50.10, since Dec 1 · last recorded Dec 20']);
    render({ data: [reading('2026-12-01', 30020), last], allowPreview: false, currency: 'CAD' });
    assert.deepEqual(readings, ['Net worth change, -CA$150.10 (50.0%), Dec 1 – Dec 20']);
  }
  Platform.OS = 'web';
  render({ data: [first, last, carried] });
  assert.equal(chart.height, 40);
  assert.match(chart.headlineLabel, /December 23, 2026/);
  render();
  assert.equal(toggle.accessibilityState.expanded, false);
  assert.equal(chart.headlineCents, 15010);
  assert.match(chart.headlineLabel, /December 20, 2026/);
  assert.equal(evidence, 0);
  assert.equal(toggle.accessibilityState.expanded, false);
  for (const action of [toggle, accountsLink]) {
    assert.match(action.className, /min-h-\[44px\] min-w-\[44px\] android:min-h-\[48px\] android:min-w-\[48px\]/);
  }
  Object.assign(window, { width: 390, height: 844 });
  render();
  assert.equal(chart.height, 76);
  Object.assign(window, { width: 667, height: 375 });
  render();
  assert.equal(chart.height, 50);
  Object.assign(window, { width: 320, height: 568, fontScale: 2 });
  assert.match(render(), /since Dec 1 · as of Dec 20.*Explore chart.*View accounts in USD/);
  assert.equal(chart.height, 76);
  window.fontScale = 1;
  render();
  const chartId = toggle['aria-controls'];
  assert.ok(chartId);
  assert.equal(chartId, controlledChart.nativeID);
  assert.equal(controlledChart.children, null);
  assert.equal(chart.onExplorePreview, toggle.onPress);
  chart.onExplorePreview();
  const expanded = render();
  assert.match(expanded, /Update balance.*\$150\.10.*\+\$50\.10 \(50\.1%\).*Dec 1 – Dec 20.*Collapse chart.*1M6M.*Balance details.*Latest assets.*View accounts in USD/);
  assert.equal(toggle.accessibilityState.expanded, true);
  assert.equal(toggle['aria-controls'], chartId);
  assert.equal(controlledChart.nativeID, chartId);
  assert.equal(controlledChart.children.props.accessibilityRole, 'radiogroup');
  assert.equal(chart.overviewPreview, false);
  assert.equal(chart.height, 108);
  assert.equal(chart.onExplorePreview, undefined);
  assert.equal(chart.takeTransition(), true);
  assert.equal(chart.takeTransition(), false);
  assert.equal(evidence, 1);
  Object.assign(window, { width: 667, height: 375 });
  render();
  assert.equal(chart.height, 120);
  render({ revealChart: empty });
  assert.equal(typeof chart.onOverviewAxisReady, 'function');
  Object.assign(window, { width: 320, height: 568 });
  assert.match(render({ historyScope: ['second', 'home', [['bank']]] }), /Explore chart/);
  assert.match(render({ currency: 'CAD' }), /Explore chart.*View accounts in CAD/);
  render();
  toggle.onPress();
  assert.match(render(), /Explore chart/);
  motion = false;
  toggle.onPress();
  assert.match(render(), /Collapse chart/);
  assert.equal(chart.takeTransition, undefined);
  for (const overrides of [
    { allowPreview: false }, { balancesStale: true }, { error: true }, { data: undefined }, { data: [last] },
    { summary: { ...props.summary, netCents: 15011 } }, { display: { metric: 'netWorth', chart: 'bar' } },
    { data: [first, reading(last.date, last.netCents, { eligibleAccounts: 2 })] },
    { data: [reading(first.date, 10000, { eligibleAccounts: 2 }), reading(last.date, 15010, { eligibleAccounts: 2 })] },
    { data: [first, reading('2026-12-10', null, { coveredAccounts: 0, unverifiedAccounts: 1 }), last] },
  ]) {
    assert.doesNotMatch(render(overrides), /Explore chart|Collapse chart/);
    assert.notEqual(chart?.overviewPreview, true);
  }

  const partial = (date, cents) => reading(date, cents, { eligibleAccounts: 3, coveredAccounts: 2, recordedAccounts: 2 });
  const history = [partial(first.date, 384677), partial(last.date, 432198)];
  const accounts = [
    account('cash', { currency: 'CAD', deleted_at: null, current_balance_cents: 300000 }),
    account('hidden-savings', { currency: 'CAD', is_hidden: true, deleted_at: null, current_balance_cents: 132198 }),
    account('linked-card', { currency: 'CAD', is_asset: false, deleted_at: null, current_balance_cents: 3813 }),
    account('excluded', { currency: 'CAD', include_in_net_worth: false, deleted_at: null, current_balance_cents: 100000 }),
  ];
  const summary = summarizeNetWorth(accounts);
  let openedAccounts = false;
  const mixed = { data: history, summary, currency: 'CAD', openAccounts: () => { openedAccounts = true; } };
  assert.match(render(mixed), /Current net worth.*CA\$4,360\.11.*CA\$4,321\.98.*Chart change.*\+CA\$475\.21.*Net credit.*CA\$38\.13.*View accounts in CAD/);
  assert.equal(chart.headlineCents, 432198);
  assert.equal(chart.secondaryBalanceHeadline, true);
  assert.deepEqual(chart.series.map(({ date, valueCents }) => [date, valueCents]), [[first.date, 384677], [last.date, 432198]]);
  accountsLink.onPress();
  assert.equal(openedAccounts, true);
  assert.match(render({ ...mixed, balancesStale: true }), /Last loaded net worth.*CA\$4,360\.11/);
  assert.doesNotMatch(render({ ...mixed, balancesStale: true }), /Current net worth|Chart change/);
  assert.match(render({ ...mixed, summary: { ...summary, netCents: null } }), /Current net worth.*Out of range.*CA\$4,321\.98/);
  assert.match(render({ ...mixed, data: undefined }), /Current net worth.*CA\$4,360\.11.*Loading history/);
});

function renderBalanceChart(platform, options = {}, fontScale = 1) {
  const states = [];
  const refs = [];
  const frames = [];
  const effects = [];
  let stateSlot;
  let refSlot;
  let views;
  let buttons;
  let texts;
  let focusMoves = 0;
  let readingProps;
  const moves = [];
  const doc = { visibilityState: 'visible', body: {}, documentElement: {}, querySelectorAll: () => [] };
  doc.activeElement = doc.body;
  class Control {
    constructor(name) { this.name = name; }
    ownerDocument = doc;
    isConnected = true;
    closest() { return null; }
    getClientRects() { return [{}]; }
    focus(options) {
      doc.activeElement = this;
      moves.push(['focus', this.name, options]);
    }
    scrollIntoView(options) { moves.push(['scroll', this.name, options]); }
  }
  doc.defaultView = { HTMLElement: Control, getComputedStyle: () => ({ visibility: 'visible' }) };
  const reading = new Control('reading');
  const row = new Control('row');
  const nextControl = new Control('next');
  const focus = () => { focusMoves++; };
  const React = createRequire(import.meta.url)('react');
  const { FinancialChart } = loadOverview('../FinancialChart.tsx', {
    react: { ...React, useState(initial) {
      const index = stateSlot++;
      if (!(index in states)) states[index] = typeof initial === 'function' ? initial() : initial;
      return [states[index], (next) => { states[index] = typeof next === 'function' ? next(states[index]) : next; }];
    }, useRef(initial) { return refs[refSlot++] ??= { current: initial }; },
    useLayoutEffect: options.onOverviewAxisReady ? (effect) => effects.push(effect) : React.useLayoutEffect },
    'react-native': {
      Platform: { OS: platform }, useWindowDimensions: () => ({ fontScale }),
      Animated: { View: pass, Value: class {} },
      AccessibilityInfo: { sendAccessibilityEvent: focus },
      View: (props) => {
        views.push(props);
        if (props.ref && props.collapsable === false && props.className === 'flex-row justify-between px-4') {
          props.ref.current = new Control('date labels');
        }
        if (props.role === 'group' && props.tabIndex === -1 && props.ref) {
          props.ref.current = reading;
          readingProps = props;
        }
        return props.children;
      },
      Text: (props) => {
        texts.push(props);
        if (props.ref && props.accessibilityRole === 'header') props.ref.current = { focus };
        if (props['aria-hidden']) return null;
        return props.children;
      },
      Pressable: (props) => { buttons.set(props.accessibilityLabel, props); return props.children; },
    },
    '@mintea/core': { formatMoney, formatCompactDate, formatFullDate, formatMonthLabel, formatShortDate },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    'react-native-svg': { __esModule: true, default: pass,
      ...Object.fromEntries(['Circle', 'ClipPath', 'Defs', 'Line', 'LinearGradient', 'Path', 'Rect', 'Stop'].map((name) => [name, empty])) },
    '../lib/theme': { useTheme: () => ({ colors: { textMuted: '#536663' } }) }, '../lib/plot': plot,
    '../lib/modalRouteFocus': modalRouteFocus,
  }, { requestAnimationFrame: (callback) => frames.push(callback) });
  const balance = (date, valueCents, recordedAccounts, lastRecordedDate = date, eligibleAccounts = 2) => ({
    date, valueCents, coverage: { eligibleAccounts, coveredAccounts: 2, recordedAccounts, lastRecordedDate },
  });
  const series = [balance('2026-12-01', 10010, 2), balance('2026-12-02', 10010, 0, '2026-12-01'),
    balance('2026-12-03', 15010, 1, '2026-12-03', 3)];
  return () => {
    stateSlot = refSlot = 0;
    views = [];
    buttons = new Map();
    texts = [];
    const html = renderToStaticMarkup(createElement(FinancialChart, {
      series, label: 'Net worth', headlineLabel: 'Latest net worth', headlineCents: 15010,
      chartType: 'line', granularity: 'daily', featured: true, ...options,
    }));
    effects.splice(0).forEach((effect) => effect());
    frames.splice(0).forEach((callback) => callback());
    return { html, buttons, texts, focusMoves, readingProps, moves: [...moves], focusRow: () => { doc.activeElement = row; },
      focusNext: () => { doc.activeElement = nextControl; }, layout: views[0].onLayout, chart: views.find(({ onPointerDown }) => onPointerDown),
      carrySwatch: views.find(({ className }) => className?.includes('w-4 border-t-2 border-dashed')),
      comparison: views.find(({ className }) => className === 'mt-1 justify-center'),
      title: views[0].children[0].props.children[0] };
  };
}

test('a remounted overview waits for the measured axis, including without an expandable preview', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const targets = [];
    const render = renderBalanceChart(platform, { onOverviewAxisReady: (target) => { targets.push(target.name); } });
    const initial = render();
    assert.deepEqual(targets, []);
    initial.layout({ nativeEvent: { layout: { width: 278 } } });
    render();
    assert.deepEqual(targets, ['date labels']);
  }
});

test('an enlarged web balance keeps its exact cents and reserves the widest chart amount before interaction', () => {
  const valueCents = Number.MAX_SAFE_INTEGER;
  const currency = 'CAD';
  const largest = formatMoney(valueCents, { currency });
  const smallest = formatMoney(-valueCents, { currency });
  const closing = formatMoney(42_257, { currency });
  const render = renderBalanceChart('web', { webTextScale: 2, currency, headlineCents: 42_257,
    series: [
      { date: '2026-12-01', valueCents },
      { date: '2026-12-02', valueCents: -valueCents },
      { date: '2026-12-03', valueCents: 42_257 },
    ] });
  render().layout({ nativeEvent: { layout: { width: 244 } } });
  const samples = ({ texts }) => texts.filter(({ className }) => className?.includes('web:invisible'));
  const amount = ({ texts }, label) => texts.find(({ accessibilityLabel }) => accessibilityLabel?.endsWith(label));
  const initial = render();
  assert.deepEqual(samples(initial).map(({ children }) => children), [closing, smallest, largest]);
  assert.ok(samples(initial).every((sample) => sample['aria-hidden'] && sample.accessible === false && sample.selectable === false));
  assert.equal(amount(initial, closing).style.fontSize, 32);
  assert.equal(amount(initial, closing).numberOfLines, undefined);
  for (const [key, label] of [['Home', largest], ['ArrowRight', smallest], ['End', closing]]) {
    render().chart.onKeyDown({ key, preventDefault() {} });
    const selected = render();
    assert.deepEqual(samples(selected), samples(initial));
    assert.equal(amount(selected, label).children, label);
    assert.equal(amount(selected, label).numberOfLines, undefined);
    assert.deepEqual(amount(selected, label).style, amount(initial, closing).style);
  }

  const ordinary = renderBalanceChart('web', { webTextScale: 2, headlineCents: 219_425 });
  ordinary().layout({ nativeEvent: { layout: { width: 244 } } });
  const fitted = amount(ordinary(), '$2,194.25');
  assert.equal(fitted.style.fontSize, plot.chartHeadlineSize(244, '$2,194.25'.length, true, 1, 68).size);
  assert.ok(fitted.style.fontSize >= 32);
  assert.equal(fitted.numberOfLines, undefined);
});

test('tapping the compact plot opens it while dragging, cancelling, and multitouch leave it closed', () => {
  for (const platform of ['web', 'ios', 'android']) {
    let opened = 0;
    const render = renderBalanceChart(platform, { overviewPreview: true, onExplorePreview: () => { opened++; } });
    const { chart } = render();
    assert.equal(chart['aria-hidden'], true);
    assert.equal(chart.accessible, false);
    assert.equal(chart.tabIndex, undefined);
    assert.equal(chart.accessibilityRole, undefined);
    assert.equal(chart.onStartShouldSetResponder, undefined);
    if (platform === 'web') assert.equal(chart.style.touchAction, 'pan-y pinch-zoom');
    const event = (kind, x, y, extra = {}) => {
      if (platform === 'web') {
        chart[`onPointer${kind}`]({ nativeEvent: { pointerId: 1, isPrimary: true, button: 0, clientX: x, clientY: y, ...extra } });
      } else {
        const type = { Down: 'Start', Move: 'Move', Up: 'End', Cancel: 'Cancel' }[kind];
        chart[`onTouch${type}`]({ nativeEvent: { identifier: '1', pageX: x, pageY: y, touches: kind === 'Up' ? [] : [{}], ...extra } });
      }
    };
    event('Down', 20, 20);
    event('Move', 21, 45);
    event('Up', 21, 45);
    event('Down', 20, 20);
    event('Move', 42, 21);
    event('Up', 20, 20);
    event('Down', 20, 20);
    event('Cancel', 20, 20);
    event('Up', 20, 20);
    event('Down', 20, 20);
    event('Down', 24, 25, platform === 'web' ? { pointerId: 2, isPrimary: false } : { touches: [{}, {}] });
    event('Up', 20, 20);
    if (platform === 'web') {
      event('Down', 20, 20, { button: 2 });
      event('Up', 20, 20, { button: 2 });
    }
    assert.equal(opened, 0, platform);
    event('Down', 20, 20);
    event('Move', 22, 21);
    event('Up', 22, 21);
    assert.equal(opened, 1, platform);
  }
});

test('compact balance dates and status leave the plot in place at large text sizes', () => {
  const zoomed = renderBalanceChart('web', { webTextScale: 2 });
  zoomed().layout({ nativeEvent: { layout: { width: 308 } } });
  const before = zoomed();
  assert.match(before.title.props.className, /web:min-h-10/);
  assert.equal(before.comparison.style.minHeight, 48);
  zoomed().chart.onKeyDown({ key: 'End', preventDefault() {} });
  const selected = zoomed();
  assert.equal(selected.title.props.className, before.title.props.className);
  assert.deepEqual(selected.comparison.style, before.comparison.style);
  assert.equal(selected.title.props.children, 'Dec 3, 2026 · 2 of 3 accounts');
  assert.equal(selected.title.props.accessibilityLabel, 'December 3, 2026 · 2 of 3 accounts');
  for (const [platform, fontScale] of [['web', 1], ['android', 1], ['ios', 2]]) {
    const render = renderBalanceChart(platform, {}, fontScale);
    render().layout({ nativeEvent: { layout: { width: 278 } } });
    const closing = render().title.props;
    if (platform === 'web') assert.match(closing.className, /web:min-h-10/);
    else assert.ok(closing.style.minHeight >= 40 * fontScale);
    for (const [key, actionName] of [['Home', 'decrement'], ['ArrowRight', 'decrement'], ['End', 'increment']]) {
      if (platform === 'web') render().chart.onKeyDown({ key, preventDefault() {} });
      else render().chart.onAccessibilityAction({ nativeEvent: { actionName } });
      const point = render().title.props;
      assert.equal(point.className, closing.className);
      assert.deepEqual(point.style, closing.style);
      assert.doesNotMatch(point.children, /balances updated|Recorded|Carried/);
    }
  }
});

test('selected balance dates show their provenance and selecting a value focuses the chart reading', () => {
  const render = renderBalanceChart('web');
  render().layout({ nativeEvent: { layout: { width: 320 } } });
  const key = (key) => render().chart.onKeyDown({ key, preventDefault() {} });
  const clear = render().buttons.get('Clear point');
  assert.equal(clear.disabled, true);
  assert.equal(clear['aria-hidden'], true);
  assert.match(clear.className, /min-h-\[44px\] min-w-\[44px\]/);
  key('Home');
  const recorded = render();
  assert.match(recorded.html, /Dec 1, 2026\$100\.10Recorded/);
  assert.equal(recorded.buttons.get('Clear point').disabled, false);
  assert.equal(recorded.buttons.get('Clear point')['aria-hidden'], false);
  assert.match(recorded.buttons.get('View values').className, /min-h-\[44px\] min-w-\[44px\]/);
  key('ArrowRight');
  const carried = render();
  assert.equal(carried.carrySwatch.style.borderColor, '#536663');
  assert.equal(carried.buttons.get('View values').accessibilityHint, 'Open the list of net worth values by date.');
  assert.match(carried.html, /Dec 2, 2026\$100\.10Carried forward.*View values.*Last recorded Dec 1, 2026/);
  assert.match(carried.chart.accessibilityValue.text, /December 2, 2026 · Carried from December 1, 2026, \$100\.10/);
  carried.buttons.get('View values').onPress();
  const evidence = render();
  assert.equal(evidence.focusMoves, 1);
  assert.equal(evidence.buttons.get('December 2, 2026 · Carried from December 1, 2026, $100.10').accessibilityState.selected, true);
  const mixed = 'December 3, 2026 · 1 of 2 balances updated · 2 of 3 accounts represented, $150.10';
  evidence.focusRow();
  evidence.buttons.get(mixed).onPress();
  const inspected = render();
  assert.equal(inspected.focusMoves, 1);
  assert.deepEqual(inspected.moves, [
    ['focus', 'reading', { preventScroll: true }],
    ['scroll', 'reading', { block: 'start', inline: 'nearest', behavior: 'instant' }],
  ]);
  assert.equal(inspected.buttons.get(mixed).accessibilityState.selected, true);
  assert.match(inspected.html, /Dec 3, 2026 · 2 of 3 accounts\$150\.10Partly updated.*1 of 2 balances updated/);
});

test('a June 8 selection on the earlier 1M values page reveals the headline without losing the page', () => {
  const { start } = dates.resolveRange('1M', { todayIso: sampleDate, earliest: sampleStart });
  const series = financialCharts.buildFinancialChartSeries(sampleHistory().filter(({ date }) => date >= start), 'netWorth', 'daily');
  for (const options of [
    {},
    { overviewDisclosure: { id: 'overview', view: 'netWorth-line-1M', trigger: null, ranges: null }, webTextScale: 2 },
  ]) {
    const render = renderBalanceChart('web', { ...options, series, headlineCents: series.at(-1).valueCents });
    render().layout({ nativeEvent: { layout: { width: 288 } } });
    render().buttons.get('View values').onPress();
    render().buttons.get('Show earlier values').onPress();
    const earlier = render();
    const name = 'June 8, 2026, $72,694.10';
    earlier.focusRow();
    earlier.buttons.get(name).onPress();
    const selected = render();
    assert.equal(selected.readingProps.accessibilityLabel, name);
    assert.equal(selected.readingProps.tabIndex, -1);
    assert.match(selected.readingProps.className, /web:scroll-mt-2/);
    assert.match(selected.html, /June 8, 2026\$72,694\.10|\$72,694\.10June 8, 2026/);
    assert.equal(selected.buttons.get(name).accessibilityState.selected, true);
    assert.ok(selected.buttons.has('Show newer values'));
    assert.deepEqual(selected.moves, [
      ['focus', 'reading', { preventScroll: true }],
      ['scroll', 'reading', { block: 'start', inline: 'nearest', behavior: 'instant' }],
    ]);

    selected.focusRow();
    selected.buttons.get(name).onPress();
    selected.focusNext();
    assert.deepEqual(render().moves, selected.moves, 'leave focus alone if the reader moved to another control');
  }
});

test('wide Overview gives a sparse balance trend a shorter stage and keeps its real dates and amounts', () => {
  const chartProps = [];
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    'react-native': { Platform: { OS: 'web' }, Pressable: pass, Text: pass, View: pass,
      useWindowDimensions: () => ({ width: 1440, height: 900, fontScale: 1 }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty },
    '../ui': { Card: ({ children, className }) => createElement('div', { className }, children),
      ErrorNotice: empty, Money: ({ cents, currency }) => formatMoney(cents, { currency }) },
    '../FinancialChart': { FinancialChart: (props) => { chartProps.push(props); return props.comparison; }, balancePointStatus: () => null },
    './TrendControls': { TrendControls: empty },
  });
  const data = Array.from({ length: 12 }, (_, index) => {
    const date = `2026-12-${String(index + 1).padStart(2, '0')}`;
    return { date, netCents: index < 6 ? 123456 : 129876,
      balanceCoverage: { netWorth: { coveredAccounts: 1, eligibleAccounts: 1, recordedAccounts: index % 6 === 0 ? 1 : 0,
        lastRecordedDate: index < 6 ? '2026-12-01' : '2026-12-07' } } };
  });
  const render = (overrides) => renderToStaticMarkup(createElement(TrendPanel, {
    data, wideLayout: true, preset: '1M', currency: 'USD', currencies: ['USD'], openAccounts: empty,
    summary: { netCents: 129876, assetsCents: 150000, liabilitiesCents: -20124 }, ...overrides,
  }));
  assert.match(render(), /border-mint-200.*Latest assets\$1,500\.00.*Latest liabilities\$201\.24.*View accounts/);
  const sparse = chartProps.at(-1);
  render({ wideLayout: false });
  const regular = chartProps.at(-1);
  assert.ok(sparse.height < regular.height);
  assert.equal(sparse.headlineCents, 129876);
  assert.match(sparse.headlineLabel, /December 12, 2026/);
  assert.deepEqual(sparse.series, regular.series);
  const dense = data.map((point) => ({ ...point, balanceCoverage: { netWorth: { ...point.balanceCoverage.netWorth,
    recordedAccounts: 1, lastRecordedDate: point.date } } }));
  render({ data: dense });
  assert.equal(chartProps.at(-1).height, regular.height);
});

test('Overview retains the unverified closing date for evidence without drawing a zero or a loss', () => {
  const charts = [];
  const evidence = [];
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    'react-native': { Platform: { OS: 'web' }, Pressable: pass, Text: pass, View: pass, useWindowDimensions: () => ({ fontScale: 1 }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: () => {} },
    '../ui': { Card: pass, ErrorNotice: empty, Skeleton: empty, Money: ({ cents, currency }) => formatMoney(cents, { currency }) },
    '../FinancialChart': { FinancialChart: (props) => { charts.push(props); return props.comparison; }, balancePointStatus: () => null },
    './TrendControls': { TrendControls: empty },
  });
  const row = (date, netCents, coveredAccounts, unverifiedAccounts) => ({
    date, netCents, balanceCoverage: { netWorth: { eligibleAccounts: 1, coveredAccounts, unverifiedAccounts,
      recordedAccounts: coveredAccounts, lastRecordedDate: coveredAccounts ? date : null } },
  });
  const first = row('2026-12-17', 1250, 1, 0);
  const last = row('2026-12-20', null, 0, 1);
  const render = (data) => renderToStaticMarkup(createElement(TrendPanel, {
    data, preset: '1M', currency: 'USD', currencies: ['USD'], openAccounts() {},
    summary: { netCents: 888, assetsCents: 888, liabilitiesCents: 5 },
    earlierBalances: { label: 'Add earlier balances to Willow Checking · Account 1', trigger: null, open() {} },
    updateBalance: { label: 'Update balance', trigger: null, open() {} },
    balanceDetails: (scope) => { evidence.push(scope); return null; },
  }));

  const incomplete = render([first, last]);
  assert.match(incomplete, /No verified USD balance for December 20, 2026/);
  assert.match(incomplete, /Add earlier balances to Willow Checking · Account 1/);
  assert.match(incomplete, /Update balance/);
  assert.match(charts[0].headlineLabel, /December 17, 2026/);
  assert.deepEqual(charts[0].series.map(({ date, valueCents }) => [date, valueCents]), [[first.date, 1250]]);
  assert.equal(evidence[0].last.date, last.date);
  assert.equal(evidence[0].last.valueCents, null);
  const unknown = render([last]);
  assert.match(unknown, /No verified USD balance for December 20, 2026.*Update balance/);
  assert.doesNotMatch(unknown, /\$0\.00/);
  assert.equal(charts.length, 1);
  assert.doesNotMatch(render([first, row(last.date, 1290, 1, 0)]), /Add earlier balances/);
});

test('Overview separates current account totals from the partial chart and keeps freshness details', () => {
  const { balancePointStatus } = loadOverview('../FinancialChart.tsx', {
    'react-native': {}, 'react-native-svg': {}, 'd3-shape': {}, '@expo/vector-icons/Ionicons': {},
    '@mintea/core': { formatFullDate }, '../lib/plot': {}, '../lib/theme': {}, '../lib/modalRouteFocus': modalRouteFocus,
  });
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    'react-native': { Platform: { OS: 'web' }, Pressable: pass, Text: pass, View: pass, useWindowDimensions: () => ({ fontScale: 1 }) },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: empty },
    '../ui': { Card: pass, ErrorNotice: empty, Skeleton: empty, Money: ({ cents }) => formatMoney(cents) },
    '../FinancialChart': { FinancialChart: (props) => props.comparison, balancePointStatus },
    './TrendControls': { TrendControls: empty },
  });
  const render = (recordedAccounts, eligibleAccounts = 5) => renderToStaticMarkup(createElement(TrendPanel, {
    preset: '1M', currency: 'USD', currencies: ['USD'], openAccounts() {},
    summary: { netCents: 20000, assetsCents: 21500, liabilitiesCents: -1500 },
    data: [{ date: '2026-12-22', netCents: 10000, balanceCoverage: {
      netWorth: { eligibleAccounts, coveredAccounts: 2, recordedAccounts,
        lastRecordedDate: recordedAccounts ? '2026-12-22' : '2026-12-21' },
    } }],
  }));
  for (const recorded of [0, 1, 2]) {
    assert.match(render(recorded), /Current account totals.*Assets.*\$215\.00.*Liabilities.*\$15\.00.*View accounts/);
  }
  assert.doesNotMatch(render(0), /2 of 5 accounts/);
  assert.doesNotMatch(render(1), /2 of 5 accounts/);
  assert.match(render(2), /Current total.*\$200\.00.*History covers 2 of 5 accounts on December 22, 2026/);
  for (const recorded of [0, 1, 2]) {
    assert.match(render(recorded, 2), /Current net worth.*\$200\.00.*Current account totals.*Assets.*\$215\.00.*Liabilities.*\$15\.00/);
    assert.doesNotMatch(render(recorded, 2), /2 of 2 accounts/);
  }
  assert.match(render(2, 2), /Current net worth.*\$200\.00.*Recorded December 22, 2026.*\$100\.00/);
  assert.match(render(1), /1 of 2 balances updated/);
  assert.match(render(0), /Latest reading Dec 21/);
});

test('Overview fades only the next requested chart in the same account scope with motion allowed', (context) => {
  let changed;
  const preference = {
    matches: false,
    addEventListener: (_event, listener) => { changed = listener; },
    removeEventListener() {},
  };
  const previousWindow = globalThis.window;
  globalThis.window = { matchMedia: () => preference };
  context.after(() => { globalThis.window = previousWindow; });
  const slots = [];
  const effects = [];
  let hook = 0;
  let chart;
  let options;
  const press = new Map();
  const { TrendPanel } = loadOverview('TrendPanel.tsx', {
    react: {
      useState(initial) {
        const index = hook++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => { slots[index] = value; }];
      },
      useRef(initial) { const index = hook++; return slots[index] ??= { current: initial }; },
      useMemo: (read) => read(), useCallback: (callback) => callback,
      useId: () => 'overview-chart',
      useEffect(effect) { if (!changed) effects.push(effect); },
      useLayoutEffect(effect) { effects.push(effect); },
    },
    'react-native': { Platform: { OS: 'web' }, Text: pass, View: pass, useWindowDimensions: () => ({ width: 400, fontScale: 1 }),
      Pressable: ({ children, accessibilityLabel, onPress }) => { if (accessibilityLabel) press.set(accessibilityLabel, onPress); return children; } },
    '@expo/vector-icons/Ionicons': { __esModule: true, default: empty },
    '@mintea/core': { ...financialCharts, formatFullDate, formatShortDate, formatMoney, RANGE_PRESETS: ['1M', '3M'] },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/choiceKeyboard': { moveInlineRadio: () => {} },
    '../ui': { Card: pass, ErrorNotice: empty, Money: empty },
    '../FinancialChart': { FinancialChart: (props) => { chart = props; return formatMoney(props.headlineCents); }, balancePointStatus: () => null },
    './TrendControls': { TrendControls: (props) => { options = props; return null; } },
  });
  const data = [{ date: '2026-11-26', netCents: 1200 }, { date: '2026-12-26', netCents: 4500 }];
  const props = {
    data, preset: '1M', currency: 'USD', currencies: ['USD', 'CAD'], summary: { netCents: 4500 },
    historyScope: ['viewer', 'household', [['checking']]], display: { metric: 'netWorth', chart: 'line' },
    onPreset: (preset) => { props.preset = preset; }, onDisplay: (display) => { props.display = display; },
    onCurrency: (currency) => { props.currency = currency; }, openAccounts() {},
  };
  const render = (overrides = {}) => {
    hook = 0;
    chart = undefined;
    const html = renderToStaticMarkup(createElement(TrendPanel, { ...props, ...overrides }));
    effects.splice(0).forEach((effect) => effect());
    return html;
  };

  render();
  render();
  assert.equal(chart.takeTransition(), false);
  press.get('3M chart range')();
  const loading = render({ data: undefined });
  assert.match(loading, /1M3MLoading history/);
  assert.doesNotMatch(loading, /\$45\.00/);
  render();
  assert.equal(chart.takeTransition(), true);
  assert.equal(chart.takeTransition(), false);
  render({ data: [...data] });
  assert.equal(chart.takeTransition(), false);

  options.onDisplay({ metric: 'netWorth', chart: 'bar' });
  render({ data: undefined });
  props.historyScope = ['viewer', 'household', [['savings']]];
  render();
  assert.equal(chart.takeTransition(), false);

  press.get('1M chart range')();
  render({ error: true });
  assert.equal(chart.takeTransition, undefined);
  render();
  assert.equal(chart.takeTransition(), false);

  options.onDisplay({ metric: 'netWorth', chart: 'line' });
  preference.matches = true;
  changed();
  render();
  assert.equal(chart.takeTransition, undefined);
  preference.matches = false;
  changed();
  render();
  assert.equal(chart.takeTransition(), false);

  options.onDisplay({ metric: 'netWorth', chart: 'bar' });
  options.onCurrency('CAD');
  render();
  assert.equal(chart.takeTransition(), false);
});

test('dated account snapshots carry their own currency and unknown amounts have no denomination', () => {
  const { BalanceSnapshotValue } = loadOverview('../accounts/BalanceSnapshotValue.tsx', {
    'react-native': { Text: ({ children }) => createElement('span', null, children), View: pass },
    '@mintea/core': { formatExactMoney },
  });
  const render = (row, isAsset = true) => renderToStaticMarkup(createElement(BalanceSnapshotValue, { row, isAsset }));
  const raw = render({ currency: null, balanceCents: -9007199254740992, exactBalanceCents: '-9007199254740993' }, false);
  assert.match(raw, /90,071,992,547,409\.93.*Currency unverified/);
  assert.doesNotMatch(raw, /\$|USD|CAD/);
  assert.match(render({ currency: 'CAD', balanceCents: 500, exactBalanceCents: '500' }), /5\.00.*CAD/);
});
