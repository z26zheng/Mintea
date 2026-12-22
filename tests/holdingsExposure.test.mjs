import assert from 'node:assert/strict';
import test from 'node:test';
import {
  compareHoldingAllocation, currentHoldingTargetWeights, summarizeHoldingExposure, summarizeInvestmentHoldings,
} from '../packages/core/src/domain/holdings.ts';

const today = '2026-12-21';
const account = (id, fields = {}) => ({
  id, name: id, type: 'investment', currency: 'USD', current_balance_cents: 20_000,
  is_hidden: false, deleted_at: null, ...fields,
});
const holding = (id, account_id, cents, fields = {}) => ({
  id, account_id, name: id, ticker: null, currency: 'USD', asset_class: 'stock',
  quantity_micros: 1_000_000, unit_price_micros: cents * 10_000, price_as_of: today,
  cost_basis_cents: null, ...fields,
});

function exposure(accounts, holdings, currency = 'USD') {
  const { positions } = summarizeInvestmentHoldings(accounts, holdings, currency, today);
  return summarizeHoldingExposure(accounts, positions, holdings, currency, today);
}

test('cash is counted in the denominator and asset allocation but is never ranked as an investment', () => {
  const accounts = [account('A'), account('B')];
  const fund = { name: 'Total market', ticker: 'TTM', asset_class: 'fund' };
  const model = exposure(accounts, [
    holding('fund-a', 'A', 7_000, fund), holding('fund-b', 'B', 3_000, { ...fund, name: ' Total  Market ', ticker: ' ttm ' }),
    holding('stock', 'A', 2_000), holding('bond', 'B', 1_000, { asset_class: 'bond' }),
    holding('cash', 'B', 16_000, { asset_class: 'cash' }),
  ]);
  assert.equal(model.total, 29_000);
  assert.deepEqual(model.securities.map(({ cents }) => cents), [10_000, 2_000, 1_000]);
  assert.deepEqual(model.securities[0].positionIds, ['fund-a', 'fund-b']);
  assert.equal(model.securities[0].accountCount, 2);
  assert.equal(model.topThreeRatio, 13_000 / 29_000);
  assert.equal(model.cash.cents, 16_000);
  assert.deepEqual(model.contributors.get(model.cash.key), ['cash']);
  assert.deepEqual(model.allocation.map(({ assetClass, cents }) => [assetClass, cents]), [
    ['cash', 16_000], ['fund', 10_000], ['stock', 2_000], ['bond', 1_000],
  ]);
  assert.deepEqual(model.overlaps.map(({ positionIds }) => positionIds), [['fund-a', 'fund-b']]);
  assert.equal(model.overlapCents, 10_000);
  assert.equal(model.overlapRatio, 10_000 / 29_000);
  const breakdown = model.overlapAccounts.get(model.overlaps[0].key);
  assert.deepEqual(breakdown.map(({ label, cents }) => [label, cents]), [['A', 7_000], ['B', 3_000]]);
  assert.deepEqual(breakdown.map(({ key }) => model.contributors.get(key)), [['fund-a'], ['fund-b']]);
  assert.equal(model.accountShares[0].label, 'B');
  assert.deepEqual(model.contributors.get('account:B'), ['cash', 'fund-b', 'bond']);
});

test('same ticker does not imply same investment, and repeated entries in one account are not cross-account overlap', () => {
  const model = exposure([account('A'), account('B')], [
    holding('first', 'A', 2_000, { name: 'Direct security', ticker: 'DUAL' }),
    holding('repeat', 'A', 1_000, { name: 'Direct security', ticker: 'DUAL' }),
    holding('different', 'B', 500, { ticker: 'DUAL', asset_class: 'fund' }),
    holding('zero', 'B', 0, { ticker: 'DUAL', asset_class: 'fund' }),
  ]);
  assert.deepEqual(model.securities.map(({ cents, accountCount }) => [cents, accountCount]), [[3_000, 1], [500, 1]]);
  assert.deepEqual(model.overlaps, []);
  assert.equal(model.overlapCents, 0);
  assert.equal(model.overlapAccounts.size, 0);
  assert.deepEqual(model.aliases.map(({ ticker, accountCount }) => [ticker, accountCount]), [['DUAL', 2]]);
  assert.deepEqual(model.contributors.get('ticker:DUAL'), ['first', 'repeat', 'different', 'zero']);
  assert.deepEqual(model.contributors.get('price:zero'), ['zero']);
});

test('cross-currency symbols stay separate, balances are comparable only in their own currency, and hidden positions never contribute', () => {
  const usd = account('broker');
  const eur = account('international', { currency: 'EUR' });
  const hidden = account('hidden', { is_hidden: true, currency: 'JPY' });
  const deleted = account('deleted', { deleted_at: today });
  const fund = { name: 'Index fund', ticker: 'FND', asset_class: 'fund' };
  const rows = [
    holding('USD', usd.id, 3_000, fund), holding('EUR', eur.id, 5_000, { ...fund, currency: 'EUR' }),
    holding('USD in EUR account', eur.id, 1_000, fund),
    holding('hidden', hidden.id, 20_000, { ...fund, currency: 'JPY' }), holding('deleted', deleted.id, 10_000, fund),
  ];
  const model = exposure([usd, eur, hidden, deleted], rows);
  assert.equal(model.total, 4_000);
  assert.deepEqual(model.securities[0].positionIds, ['USD', 'USD in EUR account']);
  assert.deepEqual(model.byCurrency, [{ currency: 'EUR', count: 1 }]);
  assert.deepEqual(model.currencyOverlap, [{ ticker: 'FND', currencies: ['EUR'] }]);
  assert.equal(model.accountShares.find(({ label }) => label === eur.name).balanceCents, null);
  assert.deepEqual(model.overlapAccounts.get(model.overlaps[0].key).map(({ label, cents }) => [label, cents]),
    [[usd.name, 3_000], [eur.name, 1_000]]);
  assert.deepEqual(exposure([usd], rows).byCurrency, []);
  assert.deepEqual(exposure([usd], rows).overlaps, []);
  assert.equal(exposure([usd, eur], rows, 'EUR').total, 5_000);
});

test('recency uses value, separates zero prices, and excludes dates after today with exact drilldowns', () => {
  const accounts = [account('A', { current_balance_cents: 3_000 }), account('B'), account('C', { current_balance_cents: -10 })];
  const rows = [
    holding('stale', 'A', 6_000, { price_as_of: '2026-11-20' }),
    holding('boundary', 'A', 3_000, { price_as_of: '2026-11-21' }),
    holding('recent', 'A', 1_000), holding('future', 'A', 30_000, { price_as_of: '2026-12-22' }),
    holding('entered-zero', 'B', 0, { asset_class: 'cash' }),
  ];
  const model = exposure(accounts, rows);
  assert.equal(model.total, 10_000);
  assert.equal(model.dates.recentRatio, 0.4);
  assert.equal(model.dates.oldest, '2026-11-20');
  assert.equal(model.dates.newest, today);
  assert.deepEqual(model.contributors.get('price:older'), ['stale']);
  assert.deepEqual(model.contributors.get('price:zero'), ['entered-zero']);
  assert.deepEqual(model.contributors.get('price:excluded'), ['future']);
  assert.equal(model.cash, undefined);
  assert.equal(model.hasCashEntries, true);
  assert.equal(model.accountsWithoutValue, 1);
  assert.equal(model.accountsAboveBalance, 1);
  assert.equal(exposure([accounts[1]], rows).dates.recentRatio, null);
});

test('incomplete or unsupported valuation evidence never produces fabricated amounts', () => {
  const portfolio = [account('A')];
  const row = holding('incomplete', 'A', 3_000);
  const positions = [{ ...row, valueCents: 3_000, price_as_of: null }];
  const unavailable = summarizeHoldingExposure(portfolio, positions, [row], 'USD', today);
  assert.equal(unavailable.total, 0);
  assert.equal(unavailable.dates.recentRatio, null);
  assert.deepEqual(unavailable.contributors.get('price:excluded'), ['incomplete']);
  const overflow = [{ ...row, valueCents: Number.MAX_SAFE_INTEGER }, { ...row, id: 'extra', valueCents: 1 }];
  assert.throws(() => summarizeHoldingExposure(portfolio, overflow, [row], 'USD', today), /supported amount/);
});

test('target comparisons use the selected currency and put modeled cash in the cash class', () => {
  const scope = exposure([account('A'), account('B', { currency: 'EUR' })], [
    holding('stock', 'A', 60_000), holding('bond', 'A', 30_000, { asset_class: 'bond' }),
    holding('cash', 'A', 10_000, { asset_class: 'cash' }),
    holding('other currency', 'B', 400_000, { currency: 'EUR' }),
  ]);
  const before = structuredClone(scope.allocation);
  const scenario = compareHoldingAllocation(scope.allocation, { stock: 5000, bond: 3000, cash: 2000 }, 20_000);
  assert.deepEqual({ entered: scenario.enteredCents, modeled: scenario.modeledCents, cash: scenario.addedCashCents },
    { entered: 100_000, modeled: 120_000, cash: 20_000 });
  assert.deepEqual(scenario.rows.filter((row) => row.modeledCents || row.targetCents)
    .map(({ assetClass, currentCents, modeledCents, targetCents, gapCents }) => [assetClass, currentCents, modeledCents, targetCents, gapCents]), [
    ['stock', 60_000, 60_000, 60_000, 0], ['bond', 30_000, 30_000, 36_000, 6_000], ['cash', 10_000, 30_000, 24_000, -6_000],
  ]);
  assert.equal(scenario.rows.reduce((sum, row) => sum + row.gapCents, 0), 0);
  assert.deepEqual(scope.allocation, before);
});

test('target cent and percentage rounding reconcile deterministically, including a class without entered value', () => {
  const tiny = [{ assetClass: 'cash', cents: 2 }];
  const scenario = compareHoldingAllocation(tiny, { stock: 5000, fund: 2500, bond: 2500 }, 0);
  assert.deepEqual(scenario.rows.map(({ assetClass, targetCents }) => [assetClass, targetCents]), [
    ['stock', 1], ['fund', 1], ['bond', 0], ['cash', 0], ['crypto', 0], ['other', 0],
  ]);
  assert.equal(scenario.rows.reduce((sum, row) => sum + row.targetCents, 0), 2);
  const thirds = [{ assetClass: 'stock', cents: 1 }, { assetClass: 'fund', cents: 1 }, { assetClass: 'bond', cents: 1 }];
  const weights = currentHoldingTargetWeights(thirds);
  assert.deepEqual(weights, { stock: 3334, fund: 3333, bond: 3333, cash: 0, crypto: 0, other: 0 });
  assert.ok(compareHoldingAllocation(thirds, weights, 0).rows.every(({ gapCents }) => gapCents === 0));

  const max = [{ assetClass: 'stock', cents: Number.MAX_SAFE_INTEGER }];
  const exact = compareHoldingAllocation(max, { stock: 6000, cash: 4000 }, 0);
  assert.equal(exact.rows.reduce((sum, row) => sum + BigInt(row.targetCents), 0n), BigInt(Number.MAX_SAFE_INTEGER));
  assert.equal(exact.rows[0].targetCents, 5404319552844595);
  assert.equal(compareHoldingAllocation(max, { stock: 10_000 }, 1), null);
});

test('the allocation model withholds incomplete targets, invalid inputs and unsupported entered value', () => {
  const entered = [{ assetClass: 'cash', cents: 100 }];
  assert.equal(currentHoldingTargetWeights([]), null);
  assert.equal(compareHoldingAllocation([], { cash: 10_000 }, 10), null);
  assert.equal(compareHoldingAllocation(entered, { cash: 9_999 }, 0), null);
  assert.equal(compareHoldingAllocation(entered, { cash: 9_999.9, stock: 0.1 }, 0), null);
  assert.equal(compareHoldingAllocation(entered, { cash: 10_000 }, -1), null);
  assert.equal(compareHoldingAllocation([...entered, ...entered], { cash: 10_000 }, 0), null);
});
