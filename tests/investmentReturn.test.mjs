import assert from 'node:assert/strict';
import test from 'node:test';
import {
  defaultInvestmentComparisonPeriod, defaultInvestmentReturnPeriod, estimateInvestmentReturn, investmentBenchmarkDifference, investmentReturnPeriodInputs,
  parseInvestmentBenchmarkReturn, selectableInvestmentReturnBalances, timeWeightedInvestmentReturn,
} from '../packages/core/src/domain/investmentReturn.ts';

const balance = (date, balanceCents, currency = 'USD') => ({ date, balanceCents, currency });
const flow = (flow_date, direction, amount_cents, currency = 'USD') => ({ flow_date, direction, amount_cents, currency });
const estimate = (params = {}) => estimateInvestmentReturn({
  opening: balance('2025-01-01', 100_000), closing: balance('2025-01-31', 120_000),
  today: '2025-02-01', currency: 'USD', flows: [], observations: [], ...params,
});

test('Modified Dietz weights dated external cash flows, excludes opening-day money and gives closing-day money zero weight', () => {
  const result = estimate({ flows: [
    flow('2025-01-01', 'deposit', 444_000), flow('2025-01-16', 'deposit', 10_000),
    flow('2025-01-31', 'deposit', 5_000), flow('2025-02-01', 'withdrawal', 999_000),
  ] });
  assert.deepEqual(result, { kind: 'ready', basisPoints: 476, depositsCents: 15_000, withdrawalsCents: 0, investmentChangeCents: 5_000 });
  assert.equal(estimate({ flows: [flow('2025-01-31', 'deposit', 20_000)] }).basisPoints, 0);
  assert.equal(estimate({ closing: balance('2025-01-31', 70_000), flows: [flow('2025-01-16', 'withdrawal', 20_000)] }).basisPoints, -1111);
  assert.equal(estimate({ closing: balance('2025-01-31', 0) }).basisPoints, -10_000);
});

test('only defined periods with known same-currency valuations and positive weighted capital produce estimates', () => {
  assert.deepEqual(estimate({ flows: [flow('2025-01-10', 'deposit', 100, 'CAD')] }), { kind: 'mixed-currency' });
  assert.deepEqual(estimate({ closing: balance('2025-01-31', 120_000, null) }), { kind: 'mixed-currency' });
  assert.deepEqual(estimate({ observations: [balance('2025-01-20', 3000, 'EUR')] }), { kind: 'mixed-currency' });
  assert.deepEqual(estimate({ today: '2025-01-31' }), { kind: 'invalid-period' });
  assert.deepEqual(estimate({ closing: balance('2025-02-30', 100), today: '2025-04-01' }), { kind: 'invalid-period' });
  assert.deepEqual(estimate({ closing: balance('2025-01-01', 100) }), { kind: 'invalid-period' });
  assert.deepEqual(estimate({ closing: balance('2025-01-31', -1) }), { kind: 'invalid-balance' });
  assert.deepEqual(estimate({ flows: [flow('2025-01-10', 'deposit', 0)] }), { kind: 'invalid-flow' });
  assert.deepEqual(estimate({ opening: balance('2025-01-01', 0), flows: [flow('2025-01-31', 'deposit', 120_000)] }), { kind: 'nonpositive-capital' });
  assert.equal(estimate({ opening: balance('2025-01-01', 0), flows: [flow('2025-01-16', 'deposit', 120_000)] }).basisPoints, 0);
  assert.deepEqual(estimate({ flows: [flow('2025-01-02', 'withdrawal', 110_000)] }), { kind: 'nonpositive-capital' });
});

test('cent sums and weighted products stay exact at the safe-integer boundary and round signed ties away from zero', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const result = estimate({ opening: balance('2025-01-01', max - 1), closing: balance('2025-01-31', max), flows: [
    flow('2025-01-16', 'deposit', max), flow('2025-01-16', 'withdrawal', max - 1),
  ] });
  assert.deepEqual(result, { kind: 'ready', basisPoints: 0, depositsCents: max, withdrawalsCents: max - 1, investmentChangeCents: 0 });
  assert.equal(estimate({ opening: balance('2025-01-01', 20_000), closing: balance('2025-01-31', 20_001) }).basisPoints, 1);
  assert.equal(estimate({ opening: balance('2025-01-01', 20_000), closing: balance('2025-01-31', 19_999) }).basisPoints, -1);
  assert.deepEqual(estimate({ opening: balance('2025-01-01', 1), closing: balance('2025-01-31', max) }), { kind: 'out-of-range' });
});

test('the suggested interval uses recorded dates in a continuous run of verified account currency', () => {
  const observations = [balance('2025-01-01', 1, null), balance('2025-02-01', 2), balance('2025-02-20', 3),
    balance('2025-03-02', 4), balance('2025-03-03', 5)];
  assert.deepEqual(defaultInvestmentReturnPeriod(observations, '2025-03-03', 'USD'), { start: '2025-02-01', end: '2025-03-02' });
  assert.deepEqual(defaultInvestmentReturnPeriod([
    balance('2026-06-01', 100_000), balance('2026-11-21', 110_000), balance('2026-12-20', 120_000),
  ], '2026-12-21', 'USD'), { start: '2026-11-21', end: '2026-12-20' });
  assert.equal(defaultInvestmentReturnPeriod([balance('2025-02-01', 1), balance('2025-02-02', 1, 'CAD'), balance('2025-02-03', 1)], '2025-03-03', 'USD'), null);
  assert.deepEqual(defaultInvestmentReturnPeriod([
    balance('2025-02-01', 1), balance('2025-02-02', 1), balance('2025-02-03', 1, 'CAD'), balance('2025-02-04', 1),
  ], '2025-03-03', 'USD'), { start: '2025-02-01', end: '2025-02-02' });
});

test('suggested and selectable endpoints withhold malformed, duplicate, negative and current-day observations', () => {
  const opening = balance('2025-02-01', 0);
  const closing = balance('2025-03-02', 10_000);
  const observations = [balance('2025-03-03', 2), balance('2025-02-30', 1), balance('2025-03-01', -1),
    balance('2025-02-28', Number.NaN), balance('2025-02-27', Number.MAX_SAFE_INTEGER + 1),
    balance('2025-02-26', 100), balance('2025-02-26', 101), opening, closing];
  assert.deepEqual(selectableInvestmentReturnBalances(observations, '2025-03-03', 'USD'), [closing, opening]);
  assert.deepEqual(defaultInvestmentReturnPeriod(observations, '2025-03-03', 'USD'), { start: opening.date, end: closing.date });
  assert.equal(defaultInvestmentReturnPeriod([...observations, balance(opening.date, 100, 'CAD')], '2025-03-03', 'USD'), null);
});

test('account comparisons suggest shared completed dates within the same recorded currency', () => {
  const first = [balance('2025-01-28', 100), balance('2025-02-01', 101), balance('2025-02-14', 102),
    balance('2025-03-02', 103), balance('2025-03-03', 104)];
  const second = [balance('2025-02-01', 150), balance('2025-02-16', 151), balance('2025-03-02', 159), balance('2025-03-03', 160)];
  assert.deepEqual(defaultInvestmentComparisonPeriod(first, second, '2025-03-03', 'USD'),
    { start: '2025-02-01', end: '2025-03-02' });
  assert.equal(defaultInvestmentComparisonPeriod(first, [...second, balance('2025-02-20', 200, 'EUR')], '2025-03-03', 'USD'), null);
  assert.equal(defaultInvestmentComparisonPeriod(first, second.slice(1), '2025-03-03', 'USD'), null);
});

const timeWeighted = (params = {}) => timeWeightedInvestmentReturn({
  opening: balance('2025-01-01', 100_000), closing: balance('2025-01-31', 120_000),
  today: '2025-02-01', currency: 'USD', flows: [], observations: [], ...params,
});

test('a recorded $1,300 after a $200 midpoint deposit links two 10% gains', () => {
  const observations = [balance('2025-01-16', 130_000)];
  const params = {
    closing: balance('2025-01-31', 143_000), observations,
    flows: [flow('2025-01-16', 'deposit', 20_000)],
  };
  assert.deepEqual(timeWeighted(params), { kind: 'ready', basisPoints: 2100, flowValuations: observations });
  assert.equal(estimate(params).basisPoints, 2091);
  assert.deepEqual(timeWeighted({ ...params, observations: [balance('2025-01-15', 110_000), balance('2025-01-17', 132_000)] }),
    { kind: 'missing-flow-valuation', date: '2025-01-16' });
  assert.equal(estimate({ ...params, observations: [] }).basisPoints, 2091);
});

test('time weighting compounds gains and losses and nets cash on each recorded boundary', () => {
  const midpoint = balance('2025-01-12', 130_000);
  const later = balance('2025-01-25', 109_000);
  const closing = balance('2025-01-31', 131_900);
  assert.deepEqual(timeWeighted({
    closing, observations: [later, midpoint],
    flows: [
      flow('2025-01-01', 'deposit', 1_000_000), flow('2025-01-12', 'deposit', 20_000),
      flow('2025-01-31', 'deposit', 1100), flow('2025-02-02', 'withdrawal', 1_000_000),
      flow('2025-01-25', 'withdrawal', 15_000), flow('2025-01-25', 'deposit', 7000),
    ],
  }), { kind: 'ready', basisPoints: 1880, flowValuations: [midpoint, later, closing] });

  const offsetting = [flow('2025-01-12', 'deposit', 20_000), flow('2025-01-12', 'withdrawal', 20_000)];
  assert.deepEqual(timeWeighted({ flows: offsetting }), { kind: 'missing-flow-valuation', date: '2025-01-12' });
  assert.equal(timeWeighted({ flows: offsetting, observations: [midpoint] }).basisPoints, 2000);
});

test('a closing withdrawal can leave zero without erasing the preceding return', () => {
  assert.equal(timeWeighted({ flows: [flow('2025-01-31', 'withdrawal', 20_000)],
    closing: balance('2025-01-31', 80_000) }).basisPoints, 0);
  assert.equal(timeWeighted({ flows: [flow('2025-01-31', 'withdrawal', 110_000)],
    closing: balance('2025-01-31', 0) }).basisPoints, 1000);
  assert.equal(timeWeighted({ flows: [], closing: balance('2025-01-31', 0) }).basisPoints, -10_000);
  assert.equal(timeWeighted({ flows: [], closing: balance('2025-01-31', 90_000) }).basisPoints, -1000);
  assert.equal(timeWeighted({
    flows: [flow('2025-01-16', 'deposit', 100_000)], observations: [balance('2025-01-16', 100_000)],
  }).basisPoints, -10_000, 'a full loss before a same-day cash deposit remains a full loss in the linked return');
});

test('time weighting needs positive invested capital and valid account valuations', () => {
  assert.deepEqual(timeWeighted({ opening: balance('2025-01-01', 0), flows: [flow('2025-01-16', 'deposit', 120_000)],
    observations: [balance('2025-01-16', 120_000)] }), { kind: 'nonpositive-capital' });
  assert.deepEqual(timeWeighted({ flows: [flow('2025-01-12', 'withdrawal', 100_000)], observations: [balance('2025-01-12', 0)] }),
    { kind: 'nonpositive-capital' });
  assert.deepEqual(timeWeighted({ closing: balance('2025-01-31', -5) }), { kind: 'invalid-balance' });
  assert.deepEqual(timeWeighted({ observations: [balance('2025-01-12', -5)] }),
    { kind: 'invalid-valuation', date: '2025-01-12' });
  assert.deepEqual(timeWeighted({ observations: [balance('2025-01-12', Number.MAX_SAFE_INTEGER + 1)] }),
    { kind: 'invalid-valuation', date: '2025-01-12' });
  assert.deepEqual(timeWeighted({ observations: [balance('2025-01-12', 101), balance('2025-01-12', 100)] }),
    { kind: 'invalid-valuation', date: '2025-01-12' });
  assert.deepEqual(timeWeighted({
    flows: [flow('2025-01-12', 'deposit', 50_000)], observations: [balance('2025-01-12', 45_000)],
  }), { kind: 'negative-adjusted-value', date: '2025-01-12' });
  assert.deepEqual(timeWeighted({ observations: [balance('2025-01-12', 101, null)] }), { kind: 'mixed-currency' });
  assert.deepEqual(timeWeighted({ flows: [flow('2025-01-31', 'withdrawal', 200, 'CAD')] }), { kind: 'mixed-currency' });
  assert.deepEqual(timeWeighted({ flows: [flow('2025-01-31', 'deposit', 0)] }), { kind: 'invalid-flow' });
  assert.deepEqual(timeWeighted({ today: '2025-01-31' }), { kind: 'invalid-period' });
});

test('time weighting can be available when a large early withdrawal leaves no Dietz weighted capital', () => {
  const params = {
    closing: balance('2025-01-31', 110_000), observations: [balance('2025-01-02', 100_000)],
    flows: [flow('2025-01-02', 'withdrawal', 200_000)],
  };
  assert.deepEqual(estimate(params), { kind: 'nonpositive-capital' });
  assert.equal(timeWeighted(params).basisPoints, 23_000);
});

test('time weighting compounds extreme recorded amounts exactly and rounds only once', () => {
  const max = Number.MAX_SAFE_INTEGER;
  assert.equal(timeWeighted({
    opening: balance('2025-01-01', max), closing: balance('2025-01-31', max),
    flows: [flow('2025-01-31', 'withdrawal', max)],
  }).basisPoints, 10_000);
  assert.equal(timeWeighted({
    opening: balance('2025-01-01', max), closing: balance('2025-01-31', max - 1),
    flows: [flow('2025-01-15', 'withdrawal', 1)], observations: [balance('2025-01-15', max - 1)],
  }).basisPoints, 0);
  assert.equal(timeWeighted({ opening: balance('2025-01-01', 20_000), closing: balance('2025-01-31', 20_001) }).basisPoints, 1);
  assert.equal(timeWeighted({ opening: balance('2025-01-01', 20_000), closing: balance('2025-01-31', 19_999) }).basisPoints, -1);
  assert.deepEqual(timeWeighted({ opening: balance('2025-01-01', 1), closing: balance('2025-01-31', max) }), { kind: 'out-of-range' });
});

test('a cash-flow-day balance correction expires the confirmed return inputs', () => {
  const period = { start: '2025-01-01', end: '2025-01-31' };
  const opening = balance(period.start, 100_000);
  const closing = balance(period.end, 143_000);
  const midpoint = balance('2025-01-16', 130_000);
  const flows = [{ ...flow('2025-01-16', 'deposit', 20_000), id: 'cash-flow' }];
  const original = investmentReturnPeriodInputs({ snapshots: [opening, midpoint, closing], flows }, period);
  const corrected = investmentReturnPeriodInputs({ snapshots: [opening, { ...midpoint, balanceCents: 129_000 }, closing], flows }, period);
  assert.notEqual(corrected.key, original.key);
  const outsidePeriod = investmentReturnPeriodInputs({
    snapshots: [opening, midpoint, closing, balance('2025-02-01', 500_000)], flows,
  }, period);
  assert.equal(outsidePeriod.key, original.key);
});

test('duplicate opening or closing snapshots cannot form reviewed return inputs', () => {
  const period = { start: '2025-01-01', end: '2025-01-31' };
  const opening = balance(period.start, 100_000);
  const closing = balance(period.end, 120_000);
  const duplicate = investmentReturnPeriodInputs({ snapshots: [opening, { ...opening, balanceCents: 2000 }, closing], flows: [] }, period);
  assert.equal(duplicate.opening, undefined);
  assert.equal(duplicate.key, null);
});

test('a long recorded journal compounds without rounding the individual periods', () => {
  const start = Date.UTC(2010, 0, 1);
  const offsetDate = (offset) => new Date(start + offset * 86_400_000).toISOString().slice(0, 10);
  const days = 2000;
  const observations = Array.from({ length: days - 1 }, (_, index) => balance(offsetDate(index + 1), 100_001 + index));
  const flows = Array.from({ length: days }, (_, index) => flow(offsetDate(index + 1), 'deposit', 1));
  const result = timeWeighted({
    opening: balance(offsetDate(0), 100_000), closing: balance(offsetDate(days), 100_000 + days),
    today: offsetDate(days + 1), observations, flows,
  });
  assert.equal(result.basisPoints, 0);
  assert.equal(result.flowValuations.length, days);
});

test('benchmark percentages accept signed native decimals and reject invalid losses and precision', () => {
  for (const [input, expected] of [
    ['0', 0], ['−8,25%', -825], [' -100.00 % ', -10_000], ['+7.40', 740], ['.55', 55], ['90071992547409.91', Number.MAX_SAFE_INTEGER],
  ]) assert.equal(parseInvestmentBenchmarkReturn(input), expected, input);
  for (const input of ['', '-', '%', '-100.01', '1.234', '1,234', '1e5', '$25', '90071992547409.92']) {
    assert.equal(parseInvestmentBenchmarkReturn(input), null, input);
  }
});

test('the benchmark difference subtracts the displayed returns in exact basis points', () => {
  assert.equal(investmentBenchmarkDifference(2100, 1750), 350n);
  assert.equal(investmentBenchmarkDifference(2100, 2100), 0n);
  assert.equal(investmentBenchmarkDifference(-500, -325), -175n);
  assert.equal(investmentBenchmarkDifference(Number.MAX_SAFE_INTEGER, -10_000), 9_007_199_254_750_991n);
});
