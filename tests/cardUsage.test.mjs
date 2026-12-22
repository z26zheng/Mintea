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

const require = createRequire(import.meta.url);
function load(relative, modules) {
  const src = readFileSync(new URL(relative, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(src, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), exports);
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

test('the credit row and aggregate share exact usage formatting for safe balances and limits', () => {
  const { AccountRow } = load('../apps/mintea/components/AccountRow.tsx', {
    'react-native': { Text: 'span', View: ({ children }) => children },
    '@expo/vector-icons/Ionicons': () => null,
    '@mintea/core': { ...usage, ...load('../packages/core/src/domain/accounts.ts', {}) },
    '../lib/theme': { useTheme: () => ({ isDark: false }) },
    './ui': { Badge: () => null, Money: () => null, Row: ({ children }) => children },
  });
  const render = (patch) => renderToStaticMarkup(createElement(AccountRow, {
    account: card('Travel rewards', { current_balance_cents: -186_451, limit_cents: 1_250_000, ...patch }),
  }));
  assert.match(render(), /14\.9% used/);
  assert.match(render({ current_balance_cents: 500 }), /0% used/);
  assert.match(render({ current_balance_cents: -1_250_001 }), /&gt;100% used/);
  assert.match(render({ current_balance_cents: -1 }), /&lt;0.1% used/);
  for (const invalid of [null, 0, -1, 100.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.doesNotMatch(render({ limit_cents: invalid }), /% used/);
  }
  for (const invalid of [NaN, -1.5, -Number.MAX_SAFE_INTEGER - 1]) {
    assert.doesNotMatch(render({ current_balance_cents: invalid }), /% used/);
  }
  assert.doesNotMatch(render({ type: 'loan' }), /% used/);
  assert.doesNotMatch(render({ is_asset: true }), /% used/);
});

function usageDisclosure(observations, connections = [connection]) {
  let expanded = false;
  let queryOptions;
  let queryState = {};
  let onPress;
  const links = [];
  const detailActions = [];
  const cardRefs = [];
  const controls = [];
  const returns = [];
  let hook = 0;
  const icon = ({ name }) => createElement('i', { 'data-icon': name, 'aria-hidden': true });
  const { CardUsageSummary } = load('../apps/mintea/components/accounts/CardUsageSummary.tsx', {
    react: {
      useId: () => 'usage', useRef: (initial) => controls[hook++] ??= { current: initial },
      useState: () => [expanded, (update) => { expanded = update(expanded); }],
    },
    'react-native': {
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
  });
  return {
    render(cards, ready = true) {
      hook = 0;
      return renderToStaticMarkup(createElement(CardUsageSummary, {
        client: {}, scope, cards, ready, onOpenCard: (id, _event, target) => {
          links.push(id);
          returns.push(target);
        }, onRetry() {},
      }));
    },
    toggle: () => onPress(),
    enabled: () => queryOptions.enabled,
    setQueryState: (state) => { queryState = state; },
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
  detailActions[0]({});
  assert.deepEqual(links, [linked.id]);
  assert.doesNotMatch(render(accounts, false), /Travel rewards|14\.9% used|width:/);
  assert.equal(enabled(), false);
  for (const state of [{ isPaused: true }, { isPlaceholderData: true }, { isFetching: true }]) {
    setQueryState(state);
    assert.doesNotMatch(render(accounts), /Travel rewards|14\.9% used|width:/);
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
  assert.match(shown, /Balance dates vary by card/);
  assert.deepEqual(shown.match(/December \d+, 2026/g), ['December 20, 2026', 'December 18, 2026', 'December 12, 2026']);
  assert.match(shown, /Balance out of date · December 12, 2026/);
  assert.match(render([credit]), /0% used/);
  assert.match(render([credit]), /width:0%/);
});
