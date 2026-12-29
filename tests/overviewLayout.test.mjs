import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { createOverviewPrivacy } from '../apps/mintea/lib/overviewPrivacy.ts';
import {
  DEFAULT_OVERVIEW, OVERVIEW_CARDS, isShortOverviewPhone, isShortOverviewLandscape, moveOverviewCard, overviewBalanceFooter, overviewCardsForActivity, overviewRowLayout, overviewRows,
  overviewStorageKey, parseOverviewLayout, toggleOverviewCard, fitOverviewCards, fitsDefaultOverviewGrid, revealOverviewChart, visibleOverviewCards,
} from '../apps/mintea/lib/overviewLayout.ts';

test('the short Overview spacing is reserved for narrow portrait phones at ordinary text sizes', () => {
  assert.equal(isShortOverviewPhone(320, 568, 1), true);
  assert.equal(isShortOverviewPhone(340, 620, 1.25), true);
  assert.equal(isShortOverviewPhone(320, 621, 1), false);
  assert.equal(isShortOverviewPhone(390, 568, 1), false);
  assert.equal(isShortOverviewPhone(390, 844, 1), false);
  assert.equal(isShortOverviewPhone(340, 300, 1), false);
  assert.equal(isShortOverviewPhone(320, 568, 1.5), false);
});

test('short landscape can use a shallower chart at ordinary and enlarged text sizes', () => {
  assert.equal(isShortOverviewLandscape(667, 375, 1), true);
  assert.equal(isShortOverviewLandscape(740, 360, 2), true);
  assert.equal(isShortOverviewLandscape(740, 440, 1), false);
  assert.equal(isShortOverviewLandscape(390, 844, 2), false);
});

test('chart reveals keep the visible control in the actual scroll viewport', () => {
  function open({ offset = 0, available = 310, controlTop = 255, retire = false, replace = false } = {}) {
    const moves = [];
    let active = true;
    const viewport = { measureInWindow: (done) => done(0, 37, 667, available) };
    let current = viewport;
    const panel = { getNativeScrollRef: () => current, scrollTo: (action) => moves.push(action) };
    const content = { measureInWindow(done) {
      if (retire) active = false;
      if (replace) current = {};
      done(0, 37 - offset, 667, 1200);
    } };
    const row = (y, height) => ({ measureLayout(parent, done) {
      assert.equal(parent, content);
      done(0, y, 600, height);
    } });
    revealOverviewChart(row(controlTop, 44), row(376, 183), panel, content, () => active);
    return moves;
  }
  assert.deepEqual(open(), [{ y: 247, animated: false }]);
  assert.deepEqual(open({ available: 390, offset: 50 }), [{ y: 177, animated: false }]);
  assert.deepEqual(open({ available: 390, offset: 185 }), []);
  assert.deepEqual(open({ available: 0 }), []);
  assert.deepEqual(open({ controlTop: 340 }), []);
  assert.deepEqual(open({ retire: true }), []);
  assert.deepEqual(open({ replace: true }), []);
});

test('Overview gives account figures room before bringing the footer actions inline', () => {
  const actionWidth = 264;
  assert.deepEqual(overviewBalanceFooter(462, 1, '$4,321.98'.length, actionWidth), {
    columns: true, inlineActions: false, fontSize: 20,
  });
  assert.deepEqual(overviewBalanceFooter(634, 1, '$4,321.98'.length, actionWidth), {
    columns: true, inlineActions: true, fontSize: 20,
  });
  assert.deepEqual(overviewBalanceFooter(252, 1, '$4,321.98'.length, actionWidth), {
    columns: true, inlineActions: false, fontSize: 14,
  });
  const maxCadAmount = 'CA$90,071,992,547,409.91';
  assert.deepEqual(overviewBalanceFooter(252, 1, maxCadAmount.length, actionWidth), {
    columns: false, inlineActions: false, fontSize: 14,
  });
  assert.deepEqual(overviewBalanceFooter(252, 1.8, maxCadAmount.length, actionWidth), {
    columns: false, inlineActions: false, fontSize: 14,
  });
  assert.equal(overviewBalanceFooter(180, 2.5, maxCadAmount.length, actionWidth).fontSize, 14);
});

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
    { first: ['trend'], second: ['activity', 'budget'], weight: 'first' });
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

test('the default layout aligns the balance and cash flow rows, and stacks at narrower widths', () => {
  const [hero, monthly] = overviewRows(visibleOverviewCards(DEFAULT_OVERVIEW), true);
  assert.deepEqual(overviewRowLayout(hero, 972), { horizontal: true, pairSummaries: false });
  assert.deepEqual(overviewRowLayout(hero, 724), { horizontal: false, pairSummaries: false });
  assert.deepEqual(overviewRowLayout(hero, 288), { horizontal: false, pairSummaries: false });
  assert.deepEqual(monthly, { first: ['cash'], second: ['bills', 'goal'], weight: 'first' });
  assert.deepEqual(overviewRowLayout(monthly, 930), { horizontal: true, pairSummaries: false });
  assert.deepEqual(overviewRowLayout(monthly, 724), { horizontal: false, pairSummaries: true });
  assert.equal(overviewRowLayout(monthly, 288).horizontal, false);
  const noBudget = overviewRows(visibleOverviewCards(DEFAULT_OVERVIEW, false), true);
  assert.deepEqual(noBudget[0], { first: ['trend'], second: ['activity', 'cash'], weight: 'first' });
  const [shortSummaries] = overviewRows(['cash', 'budget', 'activity'], true);
  assert.deepEqual(overviewRowLayout(shortSummaries, 724), { horizontal: false, pairSummaries: true });
});

test('a saved pair of monthly summaries shares space beside the chart without moving activity', () => {
  const previousOrder = ['trend', 'budget', 'cash', 'activity', 'bills', 'goal', 'spending', 'balances'];
  const saved = parseOverviewLayout(JSON.stringify({ order: previousOrder, hidden: ['balances'] }));
  assert.deepEqual(saved.order, previousOrder);
  assert.deepEqual(overviewRows(visibleOverviewCards(saved), true).slice(0, 2), [
    { first: ['trend'], second: ['budget', 'cash'], weight: 'first' },
    { first: ['activity'], second: ['bills', 'goal'], weight: 'first' },
  ]);
  const [reverse] = overviewRows(['trend', 'cash', 'budget', 'activity'], true);
  assert.deepEqual(reverse, { first: ['trend'], second: ['cash', 'budget'], weight: 'first' });
  assert.deepEqual(overviewRowLayout(reverse, 930), { horizontal: true, pairSummaries: false });
  assert.deepEqual(overviewRowLayout(reverse, 700), { horizontal: false, pairSummaries: true });
  assert.deepEqual(overviewRowLayout(reverse, 320), { horizontal: false, pairSummaries: false });
  assert.deepEqual(overviewRows(['trend', 'budget', 'bills', 'cash'], true)[0].second, ['budget']);
  assert.deepEqual(overviewRows(['cash', 'budget', 'trend'], true), [
    { first: ['cash'], second: ['budget'], weight: 'equal' },
    { first: ['trend'], second: [], weight: 'equal' },
  ]);
});

test('web card tracks follow measured height and release when leaving Overview', (t) => {
  const observed = new Set();
  let resize;
  const mock = class {
    constructor(callback) { resize = callback; }
    observe(card, options) { assert.equal(options.box, 'border-box'); observed.add(card); }
    disconnect() { observed.clear(); }
  };
  const previous = globalThis.ResizeObserver;
  const queued = new Map();
  const raf = globalThis.requestAnimationFrame;
  const caf = globalThis.cancelAnimationFrame;
  globalThis.requestAnimationFrame = callback => {
    const id = queued.size;
    queued.set(id, callback);
    return id;
  };
  globalThis.cancelAnimationFrame = id => queued.delete(id);
  t.after(() => {
    if (raf === undefined) delete globalThis.requestAnimationFrame;
    else globalThis.requestAnimationFrame = raf;
    if (caf === undefined) delete globalThis.cancelAnimationFrame;
    else globalThis.cancelAnimationFrame = caf;
    if (previous === undefined) delete globalThis.ResizeObserver;
    else globalThis.ResizeObserver = previous;
  });
  const cards = [318.25, 440].map((height) => ({
    getBoundingClientRect: () => ({ height }),
    style: {
      setProperty(name, value) { this[name] = value; },
      removeProperty(name) { delete this[name]; },
    },
  }));
  const root = { querySelectorAll: (selector) => {
    assert.equal(selector, '[data-overview-card]');
    return cards;
  }, dataset: {} };
  delete globalThis.ResizeObserver;
  assert.equal(fitOverviewCards(root), undefined);
  assert.deepEqual(root.dataset, {});
  globalThis.ResizeObserver = mock;
  const leave = fitOverviewCards(root);
  assert.equal(root.dataset.overviewFit, 'true');
  assert.deepEqual([...observed], cards);
  assert.deepEqual(cards.map(({ style }) => style['--overview-rows']), ['160', '220']);
  resize([{ target: cards[0], borderBoxSize: [{ blockSize: 354 }] }]);
  resize([{ target: cards[0], borderBoxSize: [{ blockSize: 403 }] }, { target: cards[1] }]);
  assert.equal(queued.size, 1);
  assert.equal(cards[0].style['--overview-rows'], '160');
  queued.get(0)();
  queued.clear();
  assert.deepEqual(cards.map(({ style }) => style['--overview-rows']), ['202', '220']);
  resize([{ target: cards[0] }]);
  assert.equal(queued.size, 1);
  leave();
  assert.equal(queued.size, 0);
  assert.deepEqual(root.dataset, {});
  assert.equal(observed.size, 0);
  assert.ok(cards.every(({ style }) => !('--overview-rows' in style)));
});

test('the default grid still fits when a wider sidebar replaces the navigation rail', () => {
  const visible = visibleOverviewCards(DEFAULT_OVERVIEW);
  assert.equal(fitsDefaultOverviewGrid(visible, 723), false);
  assert.equal(fitsDefaultOverviewGrid(visible, 724), true);
  for (const [window, sidebar] of [[1024, 100], [1059, 100], [1060, 236], [1188, 236]]) {
    assert.equal(fitsDefaultOverviewGrid(visible, window - sidebar - 72), true);
  }
  assert.equal(fitsDefaultOverviewGrid(visible, (1060 - 236 - 72) / 1.3), false);
});

test('wide Overview keeps visual grid placement in card reading order', () => {
  const css = readFileSync(new URL('../apps/mintea/global.css', import.meta.url), 'utf8');
  const gridStyles = css.match(/@supports \(display: grid\) and \(display: contents\) \{([\s\S]*?)\n\}/)?.[1] ?? '';
  assert.match(gridStyles, /grid-auto-flow: row;/);
  assert.doesNotMatch(gridStyles, /\border:|\bgrid-row-start:/);
  assert.match(gridStyles, /data-overview-grid="summary"[^\n]*data-overview-card="spending"[\s\S]*?grid-column: 1 \/ -1;/);
});

test('the default desktop grid stacks Goal and Top spending below Cash flow and ends the right column with Bills', () => {
  const css = readFileSync(new URL('../apps/mintea/global.css', import.meta.url), 'utf8');
  const rightColumn = css.match(/([^{}]+)\{ grid-column: 2; \}/)?.[1] ?? '';
  assert.match(rightColumn, /\[data-overview-grid\] :is\([^\n]*data-overview-card="bills"/);
  assert.match(rightColumn, /\[data-overview-grid="summary"\] \[data-overview-card="goal"\]/);
  assert.doesNotMatch(rightColumn, /(?:data-overview-grid\]|data-overview-grid="default"\])[^\n]*data-overview-card="(?:cash|goal|spending)"/);
  assert.match(css, /\[data-overview-grid="default"\] :is\(\[data-overview-card="spending"\], \[data-overview-card="bills"\]\) \{ padding-block-end: 0; \}/);
});

test('only a complete default Overview uses the web grid', () => {
  const visible = visibleOverviewCards(DEFAULT_OVERVIEW);
  const customized = moveOverviewCard(DEFAULT_OVERVIEW, 'cash', -1);
  assert.equal(fitsDefaultOverviewGrid(visibleOverviewCards(customized), 1100), false);
  assert.equal(fitsDefaultOverviewGrid(visibleOverviewCards(DEFAULT_OVERVIEW, false), 1100), false);
  assert.equal(fitsDefaultOverviewGrid(overviewCardsForActivity(visible, true), 1100), false);
  for (const card of OVERVIEW_CARDS) {
    assert.equal(fitsDefaultOverviewGrid(visibleOverviewCards(toggleOverviewCard(DEFAULT_OVERVIEW, card)), 1100), false);
  }
});

test('a single monthly error retains the default trend and activity pairing', () => {
  const visible = overviewCardsForActivity(visibleOverviewCards(DEFAULT_OVERVIEW), true);
  const [hero] = overviewRows(visible, true);
  assert.deepEqual(hero, { first: ['trend'], second: ['activity', 'budget'], weight: 'first' });
  assert.deepEqual(visible, ['trend', 'activity', 'budget', 'bills', 'goal']);
});
