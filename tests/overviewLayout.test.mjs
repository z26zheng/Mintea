import assert from 'node:assert/strict';
import test from 'node:test';
import { createOverviewPrivacy } from '../apps/mintea/lib/overviewPrivacy.ts';
import {
  DEFAULT_OVERVIEW, OVERVIEW_CARDS, moveOverviewCard, overviewCardsForActivity, overviewRowLayout, overviewRows,
  overviewStorageKey, parseOverviewLayout, toggleOverviewCard, visibleOverviewCards,
} from '../apps/mintea/lib/overviewLayout.ts';

test('Overview conceals details before load, remembers only the choice and keeps each reader separate', async () => {
  const saved = new Map();
  const storage = { getItem: async (key) => saved.get(key) ?? null, setItem: async (key, value) => { saved.set(key, value); } };
  const first = createOverviewPrivacy('first', storage);
  assert.deepEqual(first.getSnapshot(), { ready: false, hidden: true, error: null });
  await first.load();
  assert.equal(first.getSnapshot().hidden, false);
  const pending = first.setHidden(true);
  assert.equal(first.getSnapshot().hidden, true);
  await pending;
  assert.deepEqual([...saved], [['mintea.overview.privacy.v1.first', 'hidden']]);
  const again = createOverviewPrivacy('first', storage);
  const second = createOverviewPrivacy('second', storage);
  await Promise.all([again.load(), second.load()]);
  assert.equal(again.getSnapshot().hidden, true);
  assert.equal(second.getSnapshot().hidden, false);
  await Promise.all([again.setHidden(false), again.setHidden(true), again.setHidden(false)]);
  assert.deepEqual([...saved.values()], ['visible']);
});

test('Overview hides for an unreadable preference and preserves a local action if the write fails', async () => {
  const denied = async () => { throw new Error('Denied'); };
  for (const getItem of [denied, async () => 'corrupt']) {
    const privacy = createOverviewPrivacy('first', { getItem, setItem: denied });
    await privacy.load();
    assert.deepEqual(privacy.getSnapshot(), { ready: true, hidden: true, error: 'read' });
    await privacy.setHidden(false);
    assert.deepEqual(privacy.getSnapshot(), { ready: true, hidden: false, error: 'write' });
    await privacy.setHidden(true);
    assert.deepEqual(privacy.getSnapshot(), { ready: true, hidden: true, error: 'write' });
  }
});

test('another tab may hide an open Overview before the first read finishes but can never reveal it', async () => {
  const { promise, resolve } = Promise.withResolvers();
  const privacy = createOverviewPrivacy('reader', { getItem: () => promise, setItem: async () => {} });
  const key = 'mintea.overview.privacy.v1.reader';
  const hidden = [];
  const unsubscribe = privacy.subscribe(() => hidden.push(privacy.getSnapshot().hidden));
  const load = privacy.load();
  privacy.receive({ key, newValue: 'hidden' });
  resolve('visible');
  await load;
  privacy.receive({ key, newValue: 'visible' });
  assert.deepEqual(hidden, [true]);
  await privacy.setHidden(false);
  privacy.receive({ key: key + '2', newValue: 'hidden' });
  assert.deepEqual(hidden, [true, false]);
  privacy.receive({ key, newValue: 'hidden' });
  privacy.receive({ key, newValue: 'visible' });
  assert.deepEqual(hidden, [true, false, true]);
  unsubscribe();
  await privacy.setHidden(false);
  assert.deepEqual(hidden, [true, false, true]);
});

test('the device layout only retains known card names, isolated by viewer', () => {
  assert.notEqual(overviewStorageKey('one'), overviewStorageKey('two'));
  const old = { order: ['activity', {}, 'trend', 'trend', 'unknown'], hidden: ['unknown'], balance: 1300 };
  const saved = parseOverviewLayout(JSON.stringify(old));
  assert.deepEqual(visibleOverviewCards(saved), ['activity', 'trend']);
  assert.deepEqual([...saved.order].sort(), [...OVERVIEW_CARDS].sort());
  assert.ok(!JSON.stringify(saved).includes('1300'));
  for (const invalid of [null, 'null', '<invalid>', '{}', '{"order":[]}', '{"order":["cash"],"hidden":["cash"]}']) {
    assert.deepEqual(parseOverviewLayout(invalid), DEFAULT_OVERVIEW);
  }
});

test('moving a panel skips hidden cards, never wraps and keeps the last visible panel', () => {
  const initial = { order: ['cash', 'spending', 'bills'], hidden: ['spending'] };
  assert.equal(moveOverviewCard(initial, 'cash', -1), initial);
  assert.equal(moveOverviewCard(initial, 'spending', 1), initial);
  const next = moveOverviewCard(initial, 'cash', 1);
  assert.deepEqual(visibleOverviewCards(next), ['bills', 'cash']);
  assert.deepEqual(visibleOverviewCards(toggleOverviewCard(next, 'spending')), ['bills', 'spending', 'cash']);
  const last = toggleOverviewCard(next, 'cash');
  assert.equal(toggleOverviewCard(last, 'bills'), last);
  assert.deepEqual(visibleOverviewCards(initial), ['cash', 'bills']);
});

test('monthly failures show once at the first affected card without changing the saved order', () => {
  const cards = ['trend', 'spending', 'bills', 'cash', 'activity', 'budget'];
  assert.deepEqual(overviewCardsForActivity(cards, true), ['trend', 'spending', 'bills', 'activity']);
  assert.deepEqual(overviewCardsForActivity(['cash', 'budget', 'balances'], true), ['cash', 'balances']);
  assert.deepEqual(overviewCardsForActivity(['bills'], true), ['bills']);
  assert.deepEqual(overviewCardsForActivity(cards, false), ['trend', 'spending', 'bills', 'cash', 'activity', 'budget']);
});

test('phone and wide layouts retain order and show each supported card exactly once', () => {
  assert.deepEqual(overviewRows(visibleOverviewCards(DEFAULT_OVERVIEW), true)[0],
    { first: ['trend'], second: ['budget', 'cash'], weight: 'first' });
  for (let mask = 1; mask < 2 ** OVERVIEW_CARDS.length; mask++) {
    const order = [...OVERVIEW_CARDS].reverse();
    const layout = { order, hidden: order.filter((_, index) => !(mask & (1 << index))) };
    for (const usd of [false, true]) {
      const visible = visibleOverviewCards(layout, usd);
      if (!usd) assert.ok(!visible.includes('budget'));
      for (const columns of [false, true]) {
        const rows = overviewRows(visible, columns);
        assert.deepEqual(rows.flatMap(({ first, second }) => [...first, ...second]), visible);
        assert.ok(rows.every((row) => row.first.length > 0 && (columns || !row.second.length)));
      }
    }
  }
});

test('Overview aligns monthly cards at desktop content widths and pairs them below the chart on tablets', () => {
  const [hero] = overviewRows(visibleOverviewCards(DEFAULT_OVERVIEW), true);
  assert.deepEqual(overviewRowLayout(hero, 972), { horizontal: true, pairSummaries: false, monthlyStack: true });
  assert.deepEqual(overviewRowLayout(hero, 724), { horizontal: false, pairSummaries: true, monthlyStack: false });
  assert.deepEqual(overviewRowLayout(hero, 288), { horizontal: false, pairSummaries: false, monthlyStack: false });
  const [reordered] = overviewRows(['cash', 'budget', 'trend'], true);
  assert.deepEqual(overviewRowLayout(reordered, 972), { horizontal: true, pairSummaries: false, monthlyStack: true });
});

test('a lone monthly card and an error fallback keep their own rows next to the chart on desktop', () => {
  const [withoutBudget] = overviewRows(['trend', 'cash'], true);
  assert.equal(overviewRowLayout(withoutBudget, 972).horizontal, false);
  const [withError] = overviewRows(overviewCardsForActivity(['trend', 'budget', 'cash'], true), true);
  assert.equal(overviewRowLayout(withError, 972).monthlyStack, false);
});

test('empty ledger cards fit in summary rows without changing the order of the cards', () => {
  const visible = visibleOverviewCards(DEFAULT_OVERVIEW);
  const rows = overviewRows(visible, true, ['activity', 'spending']);
  assert.deepEqual(rows[1], { first: ['activity'], second: ['bills'], weight: 'equal' });
  assert.deepEqual(rows[2], { first: ['goal'], second: ['spending'], weight: 'equal' });
  assert.deepEqual(rows.flatMap(({ first, second }) => [...first, ...second]), visible);
});
