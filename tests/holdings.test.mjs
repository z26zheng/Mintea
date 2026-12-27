import assert from 'node:assert/strict';
import test from 'node:test';

import {
  daysSinceHoldingPrice,
  formatHoldingMicros,
  formatHoldingMoney,
  holdingConcentrationKey,
  holdingValueCents,
  parseHoldingMicros,
  summarizeHoldingPriceHistory,
  summarizeHoldingExposure,
  summarizeInvestmentHoldings,
  visibleInvestmentAccounts,
} from '../packages/core/src/domain/holdings.ts';

const invest = { id: 'broker', type: 'investment', currency: 'USD', name: 'Brokerage', current_balance_cents: 25_000, deleted_at: null };
const euro = { id: 'euro', type: 'investment', currency: 'EUR', name: 'International', current_balance_cents: 10_000, deleted_at: null };
const holding = {
  id: 'lot', account_id: invest.id, name: 'Fund', currency: 'USD', asset_class: 'fund',
  quantity_micros: 1_250_000, unit_price_micros: 10_005_000, price_as_of: '2026-11-20',
  cost_basis_cents: 1_000,
};

test('fractional amounts preserve input precision and value rounds once to cents', () => {
  assert.equal(parseHoldingMicros('1,234.000009'), 1_234_000_009);
  assert.equal(formatHoldingMicros(1_234_000_009), '1234.000009');
  assert.equal(parseHoldingMicros('.000001'), 1);
  assert.equal(parseHoldingMicros('0'), 0);
  for (const invalid of ['1.0000001', '1e3', '-12.50', '12a3', '1,23', '']) {
    assert.equal(parseHoldingMicros(invalid), null);
  }
  assert.equal(holdingValueCents(1_250_000, 10_005_000), 1251);
  assert.equal(holdingValueCents(1_000_000, 5_000), 1);
  assert.equal(holdingValueCents(1_000_000, 4_999), 0);
  assert.equal(holdingValueCents(1_000_000, 0), 0);
  assert.throws(() => holdingValueCents(0, 1), /positive quantity/);
  assert.throws(() => holdingValueCents(Number.MAX_SAFE_INTEGER, Number.MAX_SAFE_INTEGER), /supported amount/);
});

test('displayed holdings amounts preserve exact cents across the supported range', () => {
  assert.equal(formatHoldingMoney(Number.MAX_SAFE_INTEGER, 'USD'), '$90,071,992,547,409.91');
  assert.equal(formatHoldingMoney(-Number.MAX_SAFE_INTEGER, 'USD', true), '-$90,071,992,547,409.91');
  assert.equal(formatHoldingMoney(1, 'USD', true), '+$0.01');
  assert.equal(formatHoldingMoney(-1, 'USD', true), '-$0.01');
  assert.equal(formatHoldingMoney(0, 'USD', true), '$0.00');
});

test('allocation, unrealized gain and coverage use only visible, same-currency holdings', () => {
  const holdings = [
    holding,
    { ...holding, id: 'cash', asset_class: 'cash', price_as_of: '2026-12-21', cost_basis_cents: null },
    { ...holding, id: 'foreign', currency: 'EUR', account_id: euro.id },
    { ...holding, id: 'nonvisible', account_id: 'missing' },
  ];
  const result = summarizeInvestmentHoldings([invest, euro], holdings, 'USD', '2026-12-21');
  assert.equal(result.currentValueCents, 2502);
  assert.equal(result.staleCount, 1);
  assert.equal(result.knownBasisCount, 1);
  assert.equal(result.knownBasisCents, 1000);
  assert.equal(result.knownGainCents, 251);
  assert.equal(result.coverage[0].coverageRatio, 2502 / 25000);
  assert.deepEqual(result.allocation.map((item) => item.ratio), [0.5, 0.5]);
  assert.equal(summarizeInvestmentHoldings([invest, euro], holdings, 'EUR', '2026-12-21').currentValueCents, 1251);
});

test('currency changes preserve original prices and suppress coverage against incompatible balances', () => {
  const renamed = { ...invest, currency: 'CAD' };
  const result = summarizeInvestmentHoldings([renamed], [holding], 'USD', '2026-12-21');
  assert.equal(result.positions[0].currency, 'USD');
  assert.equal(result.coverage[0].balanceCents, null);
  assert.equal(result.coverage[0].coverageRatio, null);
  assert.equal(summarizeInvestmentHoldings([renamed], [holding], 'CAD', '2026-12-21').currentValueCents, 0);
});

test('missing cost basis, deleted accounts, and dated prices maintain honest coverage', () => {
  const hidden = { ...invest, is_hidden: true };
  assert.deepEqual(visibleInvestmentAccounts([hidden, { ...invest, deleted_at: '2026-07-01' }, { ...invest, type: 'loan' }]), []);
  const result = summarizeInvestmentHoldings([invest], [{ ...holding, cost_basis_cents: null }], 'USD', '2026-12-21');
  assert.equal(result.knownGainCents, null);
  assert.equal(result.knownBasisCount, 0);
  assert.equal(daysSinceHoldingPrice('2026-11-21', '2026-12-21'), 30);
  assert.equal(daysSinceHoldingPrice('2026-03-07', '2026-03-09'), 2);
});

test('a price after the reporting date stays inspectable and is excluded from every comparison', () => {
  const rows = [holding, { ...holding, id: 'future', price_as_of: '2026-12-22', cost_basis_cents: 4000 }];
  const today = '2026-12-21';
  const summary = summarizeInvestmentHoldings([invest], rows, 'USD', today);
  const exposure = summarizeHoldingExposure([invest], summary.positions, rows, 'USD', today);
  assert.equal(summary.currentValueCents, exposure.total);
  assert.equal(summary.currentValueCents, 1251);
  assert.equal(summary.pricedPositionCount, 1);
  assert.equal(summary.knownGainCents, 251);
  assert.equal(summary.knownBasisCount, 1);
  assert.equal(summary.coverage[0].recordedCents, exposure.accountShares[0].cents);
  assert.deepEqual(summary.coverage[0].positions.map(({ id }) => id), ['lot', 'future']);
  assert.deepEqual(exposure.dates.excludedIds, ['future']);
  assert.deepEqual(summary.positions.map(({ id, gainCents }) => [id, gainCents]), [['lot', 251], ['future', null]]);
  const allExcluded = summarizeInvestmentHoldings([invest], [rows[1]], 'USD', today);
  assert.equal(allExcluded.coverage[0].coverageRatio, null);
  assert.equal(allExcluded.knownGainCents, null);
});

test('concentration groups matching entered securities and keeps similar or inaccessible positions separate', () => {
  const second = { ...invest, id: 'second', name: 'Second brokerage' };
  const hidden = { ...invest, id: 'hidden', is_hidden: true };
  const position = (id, value, fields = {}) => ({
    ...holding, id, quantity_micros: 1_000_000, unit_price_micros: value * 10_000, ...fields,
  });
  const rows = [
    position('first', 6000, { name: 'Broad Index Fund', ticker: 'ABC' }),
    position('same', 4000, { account_id: second.id, name: 'Broad  index fund', ticker: ' ABC ' }),
    position('other-name', 2500, { name: 'Other Index Fund', ticker: 'ABC' }),
    position('other-class', 1500, { name: 'Broad Index Fund', ticker: 'ABC', asset_class: 'stock' }),
    position('untickered', 1000), position('second-untickered', 500),
    position('foreign', 9000, { account_id: euro.id, currency: 'EUR', name: 'Broad Index Fund', ticker: 'ABC' }),
    position('hidden', 9000, { account_id: hidden.id, name: 'Broad Index Fund', ticker: 'ABC' }),
  ];
  const result = summarizeInvestmentHoldings([invest, second, euro, hidden], rows, 'USD', '2026-12-21');
  assert.equal(result.currentValueCents, 15500);
  assert.deepEqual(result.concentration.map(({ cents, positionCount }) => [cents, positionCount]), [
    [10000, 2], [2500, 1], [1500, 1], [1000, 1], [500, 1],
  ]);
  assert.equal(result.concentration[0].key, holdingConcentrationKey(rows[1]));
  assert.equal(result.topThreeRatio, 14000 / 15500);
  const scoped = summarizeInvestmentHoldings([second], rows, 'USD', '2026-12-21');
  assert.deepEqual(scoped.positions.map(({ id }) => id), ['same']);
  assert.equal(scoped.concentration[0].ratio, 1);
});

test('gains use only entered basis and position value regardless of deposits or account balance', () => {
  const position = (id, value, basis, fields = {}) => ({
    ...holding, id, quantity_micros: 1_000_000, unit_price_micros: value * 10_000, cost_basis_cents: basis, ...fields,
  });
  const rows = [position('gain', 2500, 2000), position('loss', 900, 1200), position('grant', 400, 0), position('unknown', 50000, null)];
  const before = summarizeInvestmentHoldings([invest], rows, 'USD', '2026-12-21');
  const after = summarizeInvestmentHoldings([{ ...invest, current_balance_cents: 100_000 }], rows, 'USD', '2026-12-21');
  for (const summary of [before, after]) {
    assert.equal(summary.currentValueCents, 53800);
    assert.equal(summary.knownBasisCount, 3);
    assert.equal(summary.knownValueCents, 3800);
    assert.equal(summary.knownValueRatio, 3800 / 53800);
    assert.equal(summary.knownBasisCents, 3200);
    assert.equal(summary.knownGainCents, 600);
    assert.equal(summary.knownGainRatio, 600 / 3200);
    assert.equal(summary.largestGain.id, 'gain');
    assert.equal(summary.largestLoss.id, 'loss');
  }
  assert.equal(before.coverage[0].balanceGapCents, -28800);
  assert.equal(after.coverage[0].balanceGapCents, 46200);
  const margin = summarizeInvestmentHoldings([{ ...invest, current_balance_cents: -10000 }], [rows[2]], 'USD', '2026-12-21');
  assert.equal(margin.coverage[0].coverageRatio, null);
  assert.equal(margin.coverage[0].balanceGapCents, null);
  assert.equal(margin.knownGainCents, 400);
  assert.equal(margin.knownGainRatio, null);
});

test('zero manual prices preserve a known loss without inventing allocation or basis coverage', () => {
  const result = summarizeInvestmentHoldings([invest], [{ ...holding, unit_price_micros: 0 }], 'USD', '2026-12-21');
  assert.equal(result.positions.length, 1);
  assert.equal(result.currentValueCents, 0);
  assert.deepEqual(result.allocation, []);
  assert.deepEqual(result.concentration, []);
  assert.equal(result.topThreeRatio, 0);
  assert.equal(result.knownValueRatio, null);
  assert.equal(result.knownGainCents, -1000);
  assert.equal(result.knownGainRatio, -1);
});

test('history shows value only when a quantity was recorded on the same date', () => {
  const point = (id, price_as_of, unit_price_micros, fields = {}) => ({
    id, holding_id: holding.id, currency: holding.currency, price_as_of, unit_price_micros, quantity_micros: null, ...fields,
  });
  const rows = [
    point('latest', '2026-12-21', 11005000, { quantity_micros: 1250000 }),
    point('first', '2026-11-20', 10005000),
    point('different-holding', '2026-12-20', 9990000, { holding_id: 'another' }),
    point('different-currency', '2026-12-20', 9990000, { currency: 'CAD' }),
  ];
  const history = summarizeHoldingPriceHistory(rows, holding);
  assert.deepEqual(history.observations.map(({ id, valueCents }) => [id, valueCents]), [['latest', 1376], ['first', null]]);
  assert.deepEqual(history.plotted.map(({ id }) => id), ['first', 'latest']);
  assert.equal(history.changeMicros, 1000000);
  assert.equal(history.changeRatio, 1000000 / 10005000);
  assert.equal(summarizeHoldingPriceHistory([rows[1]], holding).changeMicros, null);
  assert.equal(summarizeHoldingPriceHistory([rows[0], { ...rows[1], unit_price_micros: 0 }], holding).changeRatio, null);
  assert.equal(summarizeHoldingPriceHistory([], holding).latest, undefined);
});

test('a thin price chart uses its own date window while older observations remain available', () => {
  const rows = Array.from({ length: 30 }, (_, index) => ({
    id: String(index), holding_id: holding.id, currency: 'USD', price_as_of: `2026-11-${String(index + 1).padStart(2, '0')}`,
    unit_price_micros: index * 10000, quantity_micros: null,
  }));
  const history = summarizeHoldingPriceHistory(rows, holding);
  assert.equal(history.observations.length, 30);
  assert.equal(history.plotted.length, 24);
  assert.equal(history.first.price_as_of, '2026-11-07');
  assert.equal(history.latest.price_as_of, '2026-11-30');
  assert.equal(history.changeMicros, 230000);
  assert.equal(history.changeRatio, 230000 / 60000);
});
