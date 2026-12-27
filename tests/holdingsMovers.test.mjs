import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

import { compareHoldingMovers, indexHoldingMoverHistory } from '../packages/core/src/domain/holdings.ts';

const loader = new URL('../packages/core/src/db/holdings.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL !== loader) return nextResolve(specifier, context);
  if (specifier === './client') return { url: 'data:text/javascript,export const unwrap = result => result.data;', shortCircuit: true };
  return nextResolve(`${specifier}.ts`, context);
} });
const { fetchHoldingMoverPrices } = await import(loader);
hooks.deregister();

const start = '2026-11-30';
const end = '2026-12-15';
const today = '2026-12-21';
const position = (id) => ({ id, name: id, account_id: 'broker', currency: 'USD', quantity_micros: 9_000_000, updated_at: 'latest' });
const quote = (holding, date, units, price, currency = holding.currency) => ({
  id: `${holding.id}:${date}`, holding_id: holding.id, price_as_of: date, currency,
  quantity_micros: units === null ? null : units * 1_000_000, unit_price_micros: price * 1_000_000,
});

test('movers explain changes on exact recorded dates and separate first coverage and unknowns', () => {
  const [fund, bond, first, gap, mismatched, priceOnly] = ['fund', 'bond', 'first', 'gap', 'mismatched', 'price only'].map(position);
  const history = indexHoldingMoverHistory([fund, bond, first, gap, mismatched, priceOnly], [
    quote(fund, start, 2, 10), quote(fund, end, 3, 12),
    quote(bond, start, 2, 5), quote(bond, end, 1, 4),
    quote(first, start, null, 6), quote(first, end, 1, 7),
    quote(gap, '2026-11-20', 1, 3), quote(gap, end, 2, 4),
    quote(mismatched, start, 1, 12), quote(mismatched, end, 1, 88, 'CAD'),
    quote(priceOnly, start, null, 5), quote(priceOnly, end, null, 10),
    quote(fund, '2026-12-22', 3, 99), quote(position('unscoped'), end, 9, 99),
  ], today);
  assert.deepEqual(history.suggested, { start, end });
  assert.equal(history.dates.length, 3);
  const result = compareHoldingMovers(history, start, end);
  assert.deepEqual(result.movers.map(({ holding, changeCents, quantityCents, priceCents, roundingCents }) =>
    [holding.id, changeCents, quantityCents, priceCents, roundingCents]), [
    ['fund', 1600, 1000n, 600n, 0n], ['bond', -600, -500n, -100n, 0n],
  ]);
  assert.deepEqual([result.openingCents, result.closingCents, result.changeCents, result.quantityCents, result.priceCents], [3000n, 4000n, 1000n, 500n, 500n]);
  assert.deepEqual(result.coverage.map(({ holding }) => holding.id), ['first']);
  assert.equal(result.newCoverageCents, 700n);
  assert.deepEqual(result.unknown.map(({ holding }) => holding.id), ['gap', 'mismatched', 'price only']);
  assert.equal(result.unknown.at(-1).closing.quantity_micros, null);
  assert.equal(compareHoldingMovers(history, end, start), null);
  assert.equal(compareHoldingMovers(history, start, '2026-12-16'), null);
});

test('half-cent effects preserve signs and reconcile to the two independently rounded values', () => {
  const fund = position('fund');
  for (const [oldUnits, newUnits, sign] of [[1, 2, 1n], [2, 1, -1n]]) {
    const history = indexHoldingMoverHistory([fund], [quote(fund, start, oldUnits, 0.005), quote(fund, end, newUnits, 0.005)], today);
    const result = compareHoldingMovers(history, start, end);
    assert.deepEqual([result.openingCents, result.closingCents, result.changeCents], [1n, 1n, 0n]);
    assert.equal(result.quantityCents, sign);
    assert.equal(result.roundingCents, -sign);
  }
});

test('the newest comparable pair skips later price-only records without inventing quantities', () => {
  const fund = position('fund');
  const observations = [quote(fund, start, 2, 10), quote(fund, end, 2, 11), quote(fund, today, null, 12)];
  const index = indexHoldingMoverHistory([fund], observations, today);
  assert.deepEqual(index.suggested, { start, end });
  assert.equal(compareHoldingMovers(index, start, today).unknown.length, 1);
  assert.throws(() => indexHoldingMoverHistory([fund], [...observations, observations[0]], today), /conflicting observations/);
});

test('the comparison reads all scoped pages and rejects removed grants or revised holdings', async () => {
  const fund = position('fund');
  const extra = { ...position('foreign'), account_id: 'outside' };
  const records = [quote(fund, start, 2, 10), quote(fund, end, 2, 11), quote(extra, today, 2, 12)].sort((a, b) => a.id.localeCompare(b.id));
  function mock(latest) {
    return { from(table) {
      const filters = [];
      const query = {
        select: () => query, order: () => query, limit: () => query,
        in: (field, ids) => { filters.push((row) => ids.includes(row[field])); return query; },
        eq: (field, value) => { filters.push((row) => row[field] === value); return query; },
        gt: (field, cursor) => { filters.push((row) => row[field] > cursor); return query; },
        abortSignal: (signal) => { assert.ok(signal); return query; },
        then: (resolve) => Promise.resolve({
          data: (table === 'investment_holding_prices' ? records : latest).filter((row) => filters.every((filter) => filter(row))).slice(0, 1),
        }).then(resolve),
      };
      return query;
    } };
  }
  const signal = new AbortController().signal;
  assert.deepEqual((await fetchHoldingMoverPrices(mock([fund, extra]), ['broker'], 'USD', [fund], signal)).map(({ price_as_of }) => price_as_of), [start, end]);
  await assert.rejects(fetchHoldingMoverPrices(mock([extra]), ['broker'], 'USD', [fund], signal), /unavailable/);
  await assert.rejects(fetchHoldingMoverPrices(mock([{ ...fund, updated_at: 'changed' }]), ['broker'], 'USD', [fund], signal), /changed/);
});
