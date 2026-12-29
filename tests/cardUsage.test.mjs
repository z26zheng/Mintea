import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { createClient } from '@supabase/supabase-js';
import ts from 'typescript';

import * as usage from '../packages/core/src/domain/cardUsage.ts';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { formatFullDate } from '../packages/core/src/domain/dates.ts';
import { isManualAccountCurrency, parseManualAccountAmount } from '../packages/core/src/domain/manualAccounts.ts';
import { formatExactMoney } from '../packages/core/src/domain/money.ts';

const scope = { readerId: 'member', householdId: 'household', timezone: 'America/Los_Angeles' };
const today = '2026-12-20';
const now = Date.parse(today + 'T18:00:00Z');
const connection = { id: 'bank', owner_user_id: 'member', household_id: 'household', status: 'good', consent_expires_at: null };
const card = (id, patch = {}) => ({
  id, name: id, currency: 'USD', household_id: 'household', owner_user_id: 'member', visibility: 'private',
  plaid_item_id: 'bank', type: 'credit', is_asset: false, is_hidden: false, is_manual: false,
  deleted_at: null, merged_into_account_id: null, updated_at: '2026-12-20T12:00:00Z',
  current_balance_cents: -3_000, limit_cents: 10_000, ...patch,
});
const observation = (account, date = today) => ({
  accountId: account.id, date, currency: account.currency, balanceCents: String(account.current_balance_cents),
});
const summary = (accounts, balances, connections = [connection]) => usage.summarizeCardUsage({
  accounts, balances, connections, today, now, scope,
});

test('card use is weighted by each currency’s limits, with excess and credit tracked separately', () => {
  const accounts = [
    card('Over', { current_balance_cents: -11_234 }),
    card('Credit', { current_balance_cents: 1_235, limit_cents: 20_000 }),
    card('Zero', { current_balance_cents: 0 }),
    card('CAD', { currency: 'CAD', current_balance_cents: -5_005 }),
    card('No limit', { limit_cents: null, is_manual: true, plaid_item_id: null }),
  ];
  const [cad, usd] = summary(accounts, accounts.map((account, index) => observation(account, index === 2 ? '2026-12-18' : today)));
  assert.equal(cad.currency, 'CAD');
  assert.equal(cad.owedCents, 5_005n);
  assert.equal(usage.formatCardUsage(cad.owedCents, cad.limitCents), '50.1%');
  assert.equal(usd.currency, 'USD');
  assert.equal(usd.cards.length, 4);
  assert.equal(usd.included, 3);
  assert.equal(usd.missingLimit, 1);
  assert.equal(usd.owedCents, 11_234n);
  assert.equal(usd.limitCents, 40_000n);
  assert.equal(usd.creditCents, 1_235n);
  assert.equal(usd.excessCents, 1_234n);
  assert.equal(usd.overLimit, 1);
  assert.equal(usd.oldest, '2026-12-18');
  assert.equal(usd.newest, today);
  assert.equal(usage.formatCardUsage(usd.owedCents, usd.limitCents), '28.1%');
});

test('only visible credit liabilities in this household enter coverage', () => {
  const accounts = [
    card('Own'),
    card('Shared', { owner_user_id: 'partner', visibility: 'family', plaid_item_id: 'shared-bank' }),
    card('Hidden', { is_hidden: true }),
    card('Other private', { owner_user_id: 'partner' }),
    card('Other household', { household_id: 'elsewhere' }),
    card('Merged', { merged_into_account_id: 'Own' }),
    card('Deleted', { deleted_at: today }),
    card('Loan', { type: 'loan' }),
    card('Invalid asset', { is_asset: true }),
  ];
  const [usd] = summary(accounts, accounts.map((account) => observation(account)), [
    connection, { ...connection, id: 'shared-bank', owner_user_id: 'partner' },
  ]);
  assert.deepEqual(usd.cards.map(({ id, state }) => ({ id, state })), [
    { id: 'Own', state: 'included' }, { id: 'Shared', state: 'included' },
  ]);
});

test('stale dates, currency uncertainty, changed balances and broken connections count as uncovered', () => {
  const accounts = [
    card('Old'), card('Undated'), card('Unknown currency'), card('Future'), card('Changed'), card('Expired', { plaid_item_id: 'expired' }),
    card('Missing item', { plaid_item_id: 'missing' }), card('Manual', { plaid_item_id: null, is_manual: true }),
    card('Unknown limit', { limit_cents: 0 }), card('Out of range', { current_balance_cents: -Number.MAX_SAFE_INTEGER - 1 }),
  ];
  const [old, undated, currency, future, changed, expired, missing, manual, , outOfRange] = accounts;
  const [usd] = summary(accounts, [
    observation(old, '2026-12-15'), observation(undated, '2026-12-00'),
    { ...observation(currency), currency: null }, observation(future, '2026-12-21'),
    { ...observation(changed), balanceCents: '-3' }, observation(expired), observation(missing),
    observation(manual, '2026-12-16'), observation(outOfRange),
  ], [connection, { ...connection, id: 'expired', consent_expires_at: '2026-12-19T10:00:00Z' }]);
  assert.deepEqual(usd.cards.map(({ state }) => state), [
    'stale-balance', 'unverified-balance', 'unverified-balance', 'unverified-balance',
    'unverified-balance', 'unavailable-connection', 'unavailable-connection', 'included', 'missing-limit', 'unverified-balance',
  ]);
  assert.equal(usd.oldest, '2026-12-16');
  assert.equal(usd.cards[7].manual, true);
  assert.equal(usd.included, 1);
  assert.equal(usd.missingLimit, 1);
});

test('aggregate cents remain exact beyond a safe JS integer and the percentage does not hide a small excess', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const cards = [card('A', { limit_cents: max, current_balance_cents: -max }), card('B', { limit_cents: 2, current_balance_cents: -3 })];
  const [usd] = summary(cards, cards.map((account) => observation(account)));
  assert.equal(usd.owedCents, BigInt(max) + 3n);
  assert.equal(usd.limitCents, BigInt(max) + 2n);
  assert.equal(usage.formatCardUsage(usd.owedCents, usd.limitCents), '>100%');
  assert.equal(usage.formatCardUsage(1n, 10_000n), '<0.1%');
  assert.equal(usage.formatCardUsage(9_999n, 10_000n), '<100%');
  assert.equal(usage.formatCardUsage(12_000n, 10_000n), '120%');
});

test('a payment estimate reaches the chosen percentage using the minimum whole cents', () => {
  const estimate = usage.estimateCardUsagePayment;
  assert.deepEqual(estimate(14_001n, 10_003n, 30), { paymentCents: 11_001n, remainingCents: 3_000n });
  assert.deepEqual(estimate(14_001n, 10_003n, 100), { paymentCents: 3_998n, remainingCents: 10_003n });
  assert.deepEqual(estimate(3_000n, 10_003n, 30), { paymentCents: 0n, remainingCents: 3_000n });
  assert.deepEqual(estimate(2_900n, 10_003n, 30), { paymentCents: 0n, remainingCents: 2_900n });
  assert.deepEqual(estimate(1n, 10_003n, 0), { paymentCents: 1n, remainingCents: 0n });
  assert.deepEqual(estimate(0n, 10_003n, 0), { paymentCents: 0n, remainingCents: 0n });

  const limit = BigInt(Number.MAX_SAFE_INTEGER);
  const { paymentCents, remainingCents } = estimate(limit, limit, 17);
  assert.equal(paymentCents + remainingCents, limit);
  assert.ok(remainingCents * 100n <= limit * 17n);
  assert.ok((remainingCents + 1n) * 100n > limit * 17n);
  for (const target of [-1, 31.2, 101, Infinity, NaN]) assert.equal(estimate(1n, 1n, target), null);
  assert.equal(estimate(1n, 0n, 30), null);
  assert.equal(estimate(-1n, 1n, 30), null);
});

const require = createRequire(import.meta.url);
function load(relative, modules, browserDocument, browserWindow) {
  const src = readFileSync(new URL(relative, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', 'document', 'window', outputText)((name) => modules[name] ?? require(name), exports, browserDocument, browserWindow);
  return exports;
}

const { cardUsageBalancesQuery } = load('../packages/core/src/db/cardUsage.ts', {
  './client': { unwrap(result) { if (result.error) throw result.error; return result.data; } },
});

function database(reply) {
  const requests = [];
  const client = createClient('http://localhost.invalid', 'fixture-key', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch(input) {
      const url = new URL(String(input));
      requests.push(url);
      return Response.json(reply(url), { headers: { 'content-range': '0-0/1' } });
    } },
  });
  return { client, requests };
}

test('usage reads the newest snapshot at the same card revision and scopes the bank status read', async () => {
  const account = card('card-1');
  const { client, requests } = database((url) => url.pathname.endsWith('/accounts') ? [{
    id: account.id, updated_at: account.updated_at,
    account_balances: [{ date: today, balance_cents: '-3000', balance_currency: 'USD' }],
  }] : [connection]);

  const options = cardUsageBalancesQuery(client, scope, [account], today);
  const data = await options.queryFn({ signal: new AbortController().signal });
  assert.deepEqual(data, { observations: [observation(account)], connections: [connection] });
  assert.equal(requests.length, 2);
  const [balances, banks] = requests;
  assert.equal(balances.searchParams.get('account_balances.limit'), '1');
  assert.equal(balances.searchParams.get('account_balances.order'), 'date.desc');
  assert.equal(balances.searchParams.get('household_id'), 'eq.household');
  assert.equal(balances.searchParams.get('is_hidden'), 'eq.false');
  assert.equal(balances.searchParams.get('deleted_at'), 'is.null');
  assert.equal(balances.searchParams.get('merged_into_account_id'), 'is.null');
  assert.match(balances.searchParams.get('select'), /balance_cents::text/);
  assert.equal(banks.pathname, '/rest/v1/rpc/get_visible_bank_connections');
  assert.equal(banks.searchParams.get('id'), 'in.(bank)');
});

test('usage fails closed when the verified account revision changed or disappeared', async () => {
  const account = card('card-1');
  for (const rows of [[{ id: account.id, updated_at: 'changed', account_balances: [] }], []]) {
    const { client, requests } = database(() => rows);
    const options = cardUsageBalancesQuery(client, scope, [account], today);
    await assert.rejects(options.queryFn({ signal: new AbortController().signal }), /Your cards changed/);
    assert.equal(requests.length, 1);
  }
});

test('account rows show the recorded credit balance without an unverified usage ratio', () => {
  const { AccountRow } = load('../apps/mintea/components/AccountRow.tsx', {
    'react-native': { Text: 'span', View: ({ children }) => children },
    '@expo/vector-icons/Ionicons': () => null,
    '@mintea/core': load('../packages/core/src/domain/accounts.ts', {}),
    '../lib/theme': { useTheme: () => ({ isDark: false }) },
    './ui': {
      Badge: () => null, Money: ({ cents, currency }) => `${cents} ${currency}`, Row: ({ children }) => children,
    },
  });
  const render = (patch) => renderToStaticMarkup(createElement(AccountRow, {
    account: card('Travel rewards', { current_balance_cents: -186_451, limit_cents: 1_250_000, ...patch }),
  }));
  const owed = render();
  assert.match(owed, /Travel rewards/);
  assert.match(owed, /186451 USD/);
  assert.match(owed, />Owed</);
  assert.doesNotMatch(owed, /% used/);
  const credit = render({ current_balance_cents: 500 });
  assert.match(credit, /500 USD/);
  assert.match(credit, />Credit</);
  assert.doesNotMatch(credit, /% used/);
});

function usageDisclosure(observations, connections = [connection]) {
  let queryOptions;
  let queryState = {};
  let onPress;
  let focused = true;
  let device = null;
  let renderScope = scope;
  const links = [];
  const detailActions = [];
  const cardRefs = [];
  const controls = [];
  const returns = [];
  const payments = new Map();
  const effects = [];
  const layout = [];
  const routeEvents = new EventTarget();
  const browserDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const browserWindow = new EventTarget();
  let hook = 0;
  const icon = ({ name }) => createElement('i', { 'data-icon': name, 'aria-hidden': true });
  const route = { addListener(name, listener) {
    routeEvents.addEventListener(name, listener);
    return () => routeEvents.removeEventListener(name, listener);
  } };
  const modules = {
    react: {
      useId: () => 'usage', useRef: (initial) => controls[hook++] ??= { current: initial },
      useState(initial) {
        const index = hook++;
        if (!(index in controls)) controls[index] = initial;
        return [controls[index], value => { controls[index] = typeof value === 'function' ? value(controls[index]) : value; }];
      },
      useCallback(callback) {
        const index = hook++;
        return controls[index] ??= callback;
      },
      useLayoutEffect(effect, deps) {
        const index = hook++;
        const previous = layout[index];
        if (deps && previous?.deps && deps.every((value, index) => Object.is(value, previous.deps[index]))) return;
        effects.push(() => {
          previous?.cleanup?.();
          layout[index] = { deps, cleanup: effect() };
        });
      },
    },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => route },
    'react-native': {
      Platform: { OS: 'web' },
      Pressable: ({ children, ref, onPress: invoke, 'aria-expanded': expanded, 'aria-controls': controls }) => {
        ref.current = 'Card usage';
        onPress = invoke;
        return createElement('button', { 'aria-expanded': expanded, 'aria-controls': controls }, children);
      },
      Text: ({ children }) => createElement('span', null, children),
      View: ({ children, style, className, nativeID, 'aria-hidden': hidden }) =>
        createElement('div', { style, className, id: nativeID, 'aria-hidden': hidden }, children),
    },
    '@tanstack/react-query': { useQuery(options) {
      queryOptions = options;
      return { isSuccess: true, isFetchedAfterMount: true, data: { observations, connections }, ...queryState };
    } },
    '@mintea/core': { ...usage, formatFullDate, formatExactMoney, cardUsageBalancesQuery },
    '../../lib/accountDisambiguation': accountDisambiguation,
    '../../lib/useReportingDate': { useReportingDate: () => today },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/deviceLock': { useDeviceLock: () => device },
    '../../lib/deviceLockState': { deviceLockCoversSession: (state) => state.locked },
    '../ui': {
      Card: ({ children }) => children,
      DecorativeIcon: icon, IconBadge: icon,
      Row: ({ children, ref, onPress }) => {
        cardRefs.push(ref);
        detailActions.push(onPress);
        return createElement('div', null, children);
      },
      Loading: ({ label }) => label,
      ErrorNotice: ({ message }) => message,
    },
  };
  const { useCardPaymentAccess } = load('../apps/mintea/components/accounts/CardPaymentWhatIf.tsx', modules, browserDocument, browserWindow);
  const { CardUsageSummary } = load('../apps/mintea/components/accounts/CardUsageSummary.tsx', {
    ...modules, './CardPaymentWhatIf': { useCardPaymentAccess, CardPaymentWhatIf: ({ card: data, draft }) => {
      payments.set(data.label, draft);
      return createElement('button', null, `Payment estimate for ${data.label}`);
    } },
  });
  return {
    render(cards, ready = true) {
      hook = 0;
      payments.clear();
      const markup = renderToStaticMarkup(createElement(CardUsageSummary, {
        client: {}, scope: renderScope, cards, ready, onOpenCard: (id, _event, target) => {
          links.push(id);
          returns.push(target);
        }, onRetry() {},
      }));
      effects.splice(0).forEach(effect => effect());
      return markup;
    },
    toggle: () => onPress(),
    enabled: () => queryOptions.enabled,
    setQueryState: (state) => { queryState = state; },
    setScope: (next) => { renderScope = next; },
    setDevice: (next) => { device = { userId: scope.readerId, appState: 'active', ...next }; },
    blur() { focused = false; routeEvents.dispatchEvent(new Event('blur')); },
    focus() { focused = true; },
    visibility(visible) {
      browserDocument.visibilityState = visible ? 'visible' : 'hidden';
      browserDocument.dispatchEvent(new Event('visibilitychange'));
    },
    payment: (name) => payments.get(name),
    links, detailActions, cardRefs, returns,
  };
}

test('back from a card uses the current disclosure row or its toggle during re-verification', () => {
  const cards = [card('First'), card('Second')];
  const { render, toggle, cardRefs, detailActions, returns } = usageDisclosure(cards.map((c) => observation(c)));
  render(cards);
  toggle();
  render(cards);
  cardRefs[0]('old first');
  cardRefs[1]('old second');
  detailActions[1]({});
  assert.equal(returns[0](), 'old second');
  cardRefs[1](null);
  render(cards, false);
  assert.equal(returns[0](), 'Card usage');
  render(cards);
  cardRefs[3]('new second');
  assert.equal(returns[0](), 'new second');
});

test('the disclosure opens on demand, links cards and only meters verified usage', () => {
  const linked = card('Travel rewards', { current_balance_cents: -186_451, limit_cents: 1_250_000 });
  const manual = card('Manual card', { is_manual: true, plaid_item_id: null, limit_cents: null });
  const { render, toggle, enabled, setQueryState, links, detailActions } = usageDisclosure([observation(linked)]);
  const accounts = [linked, manual];
  const closed = render(accounts);
  assert.doesNotMatch(closed, /Travel rewards|14.9% used|width:/);
  assert.match(closed, /aria-expanded="false"/);
  assert.match(closed, /data-icon="card-outline"/);
  assert.match(closed, /data-icon="chevron-down"/);
  assert.equal(enabled(), false);
  toggle();
  const shown = render(accounts);
  assert.equal(enabled(), true);
  assert.match(shown, /aria-expanded="true" aria-controls="usage"/);
  assert.match(shown, /id="usage"/);
  assert.match(shown, /data-icon="chevron-up"/);
  assert.match(shown, /1 of 2 cards included/);
  assert.match(shown, /14\.9% used/);
  assert.match(shown, /width:14\.91%/);
  assert.deepEqual(shown.match(/\$1,864\.51/g), ['$1,864.51']);
  assert.deepEqual(shown.match(/\$12,500\.00/g), ['$12,500.00']);
  assert.deepEqual(shown.match(/December 20, 2026/g), ['December 20, 2026']);
  assert.match(shown, /No limit on file/);
  assert.match(shown, /Payment estimate for Travel rewards/);
  assert.doesNotMatch(shown, /Payment estimate for Manual card/);
  detailActions[0]({});
  assert.deepEqual(links, [linked.id]);
  assert.doesNotMatch(render(accounts, false), /Travel rewards|14\.9% used|width:/);
  assert.equal(enabled(), false);
  for (const state of [{ isPaused: true }, { isPlaceholderData: true }, { isFetching: true }]) {
    setQueryState(state);
    assert.doesNotMatch(render(accounts), /Travel rewards|14\.9% used|width:|Payment estimate/);
  }
  setQueryState({});
  assert.match(render([manual]), /No verified usage/);
  assert.doesNotMatch(render([manual]), /width:/);
  assert.equal(enabled(), false);
});

test('the disclosure caps over-limit fill and shows credit and older balance dates with their cards', () => {
  const over = card('Over', { current_balance_cents: -35_000 });
  const credit = card('Credit', { current_balance_cents: 1_250 });
  const stale = card('Stale');
  const accounts = [over, credit, stale];
  const { render, toggle } = usageDisclosure([
    observation(over), observation(credit, '2026-12-18'), observation(stale, '2026-12-12'),
  ]);
  render(accounts);
  toggle();
  const shown = render(accounts);
  assert.match(shown, /175% used/);
  assert.match(shown, /width:100%[^>]*bg-red-600 dark:bg-red-400/);
  assert.match(shown, /1 card over limit by \$250\.00/);
  assert.match(shown, /Card credits are excluded from amount owed/);
  assert.deepEqual(shown.match(/\$12\.50 credit/g), ['$12.50 credit']);
  assert.match(shown, /Recording dates vary by card/);
  assert.deepEqual(shown.match(/December \d+, 2026/g), ['December 20, 2026', 'December 18, 2026', 'December 12, 2026']);
  assert.match(shown, /Older balance · recorded December 12, 2026/);
  assert.match(shown, /Payment estimate for (?:Over|Credit)/);
  assert.doesNotMatch(shown, /Payment estimate for Stale/);
  assert.match(render([credit]), /0% used/);
  assert.match(render([credit]), /width:0%/);
});

test('a card estimate holds its target through a refresh and waits for matching evidence before reopening', () => {
  const travel = card('Travel card', { current_balance_cents: -18_000 });
  const household = card('Household card');
  const cards = [travel, household];
  const observations = cards.map(item => observation(item));
  const panel = usageDisclosure(observations);
  panel.render(cards);
  panel.toggle();
  panel.render(cards);
  panel.payment(travel.name).changeTarget('30');
  panel.payment(household.name).changeTarget('0');
  for (const queryState of [{ isFetching: true }, { isPlaceholderData: true }]) {
    panel.setQueryState(queryState);
    const pending = panel.render(cards, false);
    assert.doesNotMatch(pending, /Travel card|Household card|Payment estimate|December|\$|% used/);
    assert.equal(panel.payment(travel.name), undefined);
    assert.doesNotMatch(panel.render(cards), /Travel card|Household card|Payment estimate/);
  }
  panel.setQueryState({});
  panel.render(cards);
  assert.equal(panel.payment(travel.name).target, '30');
  assert.equal(panel.payment(household.name).target, '0');

  panel.setQueryState({ data: { observations: [observation(travel, '2026-12-19'), observations[1]], connections: [connection] } });
  panel.render(cards);
  assert.equal(panel.payment(travel.name).target, undefined);
  assert.equal(panel.payment(household.name).target, '0');
  panel.setQueryState({});
  panel.render(cards);
  assert.equal(panel.payment(travel.name).target, undefined);
  panel.payment(travel.name).changeTarget('20');
  panel.render([{ ...travel, limit_cents: 30_000 }, household], false);
  panel.render(cards);
  assert.equal(panel.payment(travel.name).target, undefined);
  assert.equal(panel.payment(household.name).target, '0');
});

test('retained card targets retire on lost verification, scope changes, dismissal and UI access changes during a refresh', () => {
  const travel = card('Travel card');
  const cards = [travel];
  const panel = usageDisclosure([observation(travel)]);
  panel.render(cards);
  panel.toggle();
  for (const [loseAccess, restoreAccess] of [
    [() => { panel.setQueryState({ isError: true }); panel.render(cards); }, () => panel.setQueryState({})],
    [() => { panel.setQueryState({ data: { observations: [observation(travel)], connections: [] } }); panel.render(cards); }, () => panel.setQueryState({})],
    [() => { panel.setScope({ ...scope, householdId: 'new-home' }); panel.render(cards, false); }, () => panel.setScope(scope)],
    [() => { panel.toggle(); panel.render(cards); }, () => panel.toggle()],
    [() => panel.blur(), () => panel.focus()],
    [() => panel.visibility(false), () => panel.visibility(true)],
    [() => { panel.setDevice({ locked: true }); panel.render(cards, false); }, () => panel.setDevice({ locked: false })],
    [() => { panel.setDevice({ nativeResumeGeneration: 1 }); panel.render(cards, false); }, () => {}],
  ]) {
    panel.render(cards);
    panel.payment(travel.name).changeTarget('30');
    panel.render(cards, false);
    loseAccess();
    restoreAccess();
    panel.render(cards);
    assert.equal(panel.payment(travel.name).target, undefined);
  }
});

function paymentControls({ card, platform = 'web' } = {}) {
  const values = [];
  const fields = new Map();
  const routeEvents = new EventTarget();
  const browserDocument = Object.assign(new EventTarget(), { visibilityState: 'visible' });
  const browserWindow = new EventTarget();
  let focused = true;
  let device = null;
  let index;
  let effect;
  let effectDependencies;
  let activeDependencies;
  let cleanup;
  let trigger;
  const route = { addListener(name, listener) {
    routeEvents.addEventListener(name, listener);
    return () => routeEvents.removeEventListener(name, listener);
  } };
  const { CardPaymentWhatIf } = load('../apps/mintea/components/accounts/CardPaymentWhatIf.tsx', {
    'expo-router': { useIsFocused: () => focused, useNavigation: () => route },
    react: {
      useCallback(callback) { return values[index++] ??= callback; },
      useLayoutEffect: (next, deps) => { effect = next; effectDependencies = deps; },
      useState(initial) {
        const slot = index++;
        if (!(slot in values)) values[slot] = initial;
        return [values[slot], value => { values[slot] = value; }];
      },
    },
    'react-native': {
      AppState: { addEventListener: () => ({ remove() {} }) }, Platform: { OS: platform },
      Text: 'span', View: ({ children, 'aria-live': live }) => createElement('div', { 'aria-live': live }, children),
    },
    '@mintea/core': { ...usage, formatExactMoney, formatFullDate, isManualAccountCurrency, parseManualAccountAmount },
    '../../lib/deviceLock': { useDeviceLock: () => device },
    '../../lib/deviceLockState': { deviceLockCoversSession: (state) => state.locked },
    '../ui': {
      Button: ({ label, accessibilityLabel, onPress, expanded }) => {
        trigger = onPress;
        return createElement('button', { 'aria-label': accessibilityLabel, 'aria-expanded': expanded }, label);
      },
      Field: (props) => {
        fields.set(props.label, props);
        return createElement('input', { value: props.value, readOnly: true, 'aria-label': props.accessibilityLabel ?? props.label });
      },
    },
  }, browserDocument, browserWindow);
  return {
    render() {
      index = 0;
      fields.clear();
      const markup = renderToStaticMarkup(createElement(CardPaymentWhatIf, { card }));
      values.length = index;
      if (!activeDependencies || effectDependencies.some((value, slot) => !Object.is(value, activeDependencies[slot]))) {
        cleanup?.();
        cleanup = effect?.();
        activeDependencies = effectDependencies;
      }
      return markup;
    },
    toggle: () => trigger(),
    enter: (label, value) => fields.get(label).onChangeText(value),
    field: label => fields.get(label),
    disconnect() { cleanup?.(); cleanup = undefined; activeDependencies = undefined; },
    blur() { focused = false; routeEvents.dispatchEvent(new Event('blur')); },
    focus() { focused = true; },
    visibility(visible) {
      browserDocument.visibilityState = visible ? 'visible' : 'hidden';
      browserDocument.dispatchEvent(new Event('visibilitychange'));
    },
    setDevice: next => { device = { userId: scope.readerId, appState: 'active', ...next }; },
  };
}

test('the estimate shows the dated card’s local results and clears the target on close or route blur', () => {
  const panel = paymentControls({ card: { label: 'Travel card', currency: 'USD', date: today, owedCents: 14_001n, limitCents: 10_003n } });
  assert.match(panel.render(), /aria-label="Payment estimate for Travel card" aria-expanded="false"/);
  panel.toggle();
  assert.match(panel.render(), /December 20, 2026 · USD/);
  panel.enter('Target usage (%)', '101');
  assert.doesNotMatch(panel.render(), /Remaining owed/);
  assert.match(panel.field('Target usage (%)').error, /0 to 100/);
  panel.enter('Target usage (%)', '30');
  const calculated = panel.render();
  assert.match(calculated, /aria-live="polite"/);
  assert.match(calculated, /Current usage · 140% of \$100\.03/);
  assert.match(calculated, /sends no payment/);
  assert.match(calculated, /Check your statement for the minimum due/);
  assert.match(calculated, /Payment to reach your target<\/span><span[^>]*>\$110\.01/);
  assert.match(calculated, /Remaining owed<\/span><span[^>]*>\$30\.00/);
  assert.match(calculated, /New usage<\/span><span[^>]*>30%/);
  panel.toggle();
  assert.doesNotMatch(panel.render(), /110\.01|Target usage/);
  panel.toggle();
  panel.render();
  assert.equal(panel.field('Target usage (%)').value, '');
  panel.enter('Target usage (%)', '20');
  panel.blur();
  assert.equal(panel.render(), '');
  panel.focus();
  assert.match(panel.render(), /aria-expanded="false"/);
});

test('the independent estimate uses entered amounts and clears them when the web tab hides', () => {
  const panel = paymentControls();
  panel.render();
  panel.toggle();
  panel.render();
  panel.enter('Amount owed', '80.01');
  panel.enter('Credit limit', '100.01');
  panel.enter('Currency code', 'cad');
  panel.enter('Target usage (%)', '30');
  assert.match(panel.render(), /CA\$50\.01/);
  panel.enter('Credit limit', '0');
  assert.doesNotMatch(panel.render(), /Remaining owed/);
  assert.match(panel.field('Credit limit').error, /positive/);
  panel.visibility(false);
  assert.doesNotMatch(panel.render(), /Amount owed|80\.01/);
  panel.visibility(true);
  panel.toggle();
  panel.render();
  for (const label of ['Amount owed', 'Credit limit', 'Currency code', 'Target usage (%)']) assert.equal(panel.field(label).value, '');
});

test('the estimate closes when native access locks or the device starts a new foreground generation', () => {
  const panel = paymentControls({ platform: 'ios', card: { label: 'Credit balance', currency: 'USD', date: today, owedCents: 0n, limitCents: 10_000n } });
  panel.setDevice({ nativeResumeGeneration: 1, locked: false });
  panel.render();
  panel.toggle();
  panel.render();
  panel.enter('Target usage (%)', '0');
  assert.match(panel.render(), /New usage<\/span><span[^>]*>0%/);
  assert.match(panel.render(), /already at or below your target/);
  panel.setDevice({ nativeResumeGeneration: 1, locked: true });
  assert.equal(panel.render(), '');
  panel.setDevice({ nativeResumeGeneration: 1, locked: false });
  assert.doesNotMatch(panel.render(), /Target usage/);
  panel.toggle();
  panel.render();
  panel.enter('Target usage (%)', '40');
  panel.setDevice({ nativeResumeGeneration: 2, locked: false });
  assert.doesNotMatch(panel.render(), /Target usage/);
  panel.toggle();
  panel.render();
  assert.equal(panel.field('Target usage (%)').value, '');
  panel.enter('Target usage (%)', '50');
  panel.disconnect();
  assert.doesNotMatch(panel.render(), /Target usage/);
});
