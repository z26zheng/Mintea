import assert from 'node:assert/strict';
import test from 'node:test';

import {
  balanceTrendComparison,
  buildFinancialChartSeries,
  chartGranularityForPreset,
  financialChartChange,
  financialMetricHeadline,
  financialMetricValue,
} from '../packages/core/src/domain/financialCharts.ts';

const point = (
  date,
  {
    assets = 100_000,
    liabilities = -25_000,
    cash = 40_000,
    net = 75_000,
    cashFlow = 0,
  } = {},
) => ({
  date,
  assetsCents: assets,
  liabilitiesCents: liabilities,
  cashCents: cash,
  netCents: net,
  cashFlowCents: cashFlow,
});

test('one-month charts stay daily while longer ranges are monthly', () => {
  assert.equal(chartGranularityForPreset('1M'), 'daily');
  assert.equal(chartGranularityForPreset('3M'), 'monthly');
  assert.equal(chartGranularityForPreset('ALL'), 'monthly');
});

test('balance charts preserve the range start and later month-end values', () => {
  const series = [
    point('2026-04-27', { net: 75_000 }),
    point('2026-04-30', { net: 77_000 }),
    point('2026-05-01', { net: 78_000 }),
    point('2026-05-31', { net: 82_000 }),
    point('2026-06-30', { net: 86_000 }),
  ];

  assert.deepEqual(
    buildFinancialChartSeries(series, 'netWorth', 'monthly'),
    [
      { date: '2026-04-27', valueCents: 75_000 },
      { date: '2026-05-31', valueCents: 82_000 },
      { date: '2026-06-30', valueCents: 86_000 },
    ],
  );
});

test('cash flow charts sum daily activity into monthly net flow', () => {
  const series = [
    point('2026-04-27', { cashFlow: 100_000 }),
    point('2026-04-28', { cashFlow: -25_000 }),
    point('2026-05-01', { cashFlow: 200_000 }),
    point('2026-05-15', { cashFlow: -80_000 }),
  ];

  const chart = buildFinancialChartSeries(series, 'cashFlow', 'monthly');

  assert.deepEqual(chart, [
    { date: '2026-04-28', valueCents: 75_000 },
    { date: '2026-05-15', valueCents: 120_000 },
  ]);
  assert.equal(financialMetricHeadline(chart, 'cashFlow'), 195_000);
});

test('liabilities are charted as a positive amount owed', () => {
  const record = point('2026-07-27', { liabilities: -42_500 });

  assert.equal(financialMetricValue(record, 'liabilities'), 42_500);
  assert.deepEqual(
    buildFinancialChartSeries([record], 'liabilities', 'daily'),
    [{ date: '2026-07-27', valueCents: 42_500 }],
  );
});

test('balance charts omit pre-snapshot nulls instead of inventing zero', () => {
  const series = [
    point('2026-07-25', {
      assets: null,
      liabilities: null,
      cash: null,
      net: null,
      cashFlow: -2_500,
    }),
    point('2026-07-26', { net: 75_000, cashFlow: 0 }),
  ];

  assert.deepEqual(
    buildFinancialChartSeries(series, 'netWorth', 'daily'),
    [{ date: '2026-07-26', valueCents: 75_000 }],
  );
  assert.deepEqual(
    buildFinancialChartSeries(series, 'cashFlow', 'daily'),
    [
      { date: '2026-07-25', valueCents: -2_500 },
      { date: '2026-07-26', valueCents: 0 },
    ],
  );
});

test('financialChartChange compares the first and latest plotted values', () => {
  assert.deepEqual(
    financialChartChange([
      { date: '2026-05-01', valueCents: 50_000 },
      { date: '2026-07-01', valueCents: 62_500 },
    ]),
    { changeCents: 12_500, changeRatio: 0.25 },
  );

  assert.deepEqual(
    financialChartChange([
      { date: '2026-05-01', valueCents: -5_000 },
      { date: '2026-07-01', valueCents: 10_000 },
    ]),
    { changeCents: 15_000, changeRatio: null },
  );
});

test('an overpayment is a net credit, not an increase in debt', () => {
  const rows = [-150, 0, 300].map((liabilities, index) =>
    point(`2026-07-2${index}`, { liabilities }),
  );
  assert.deepEqual(buildFinancialChartSeries(rows, 'liabilities', 'daily').map((p) => p.valueCents), [150, 0, -300]);
});

test('chart totals preserve cancelling cents and reject amounts outside the display range', () => {
  const max = Number.MAX_SAFE_INTEGER;
  const source = [
    point('2026-01-01', { cashFlow: max }),
    point('2026-01-02', { cashFlow: 2 }),
    point('2026-01-03', { cashFlow: -max }),
  ];
  const daily = buildFinancialChartSeries(source, 'cashFlow', 'daily');
  assert.equal(financialMetricHeadline(daily, 'cashFlow'), 2);
  assert.deepEqual(buildFinancialChartSeries(source, 'cashFlow', 'monthly'), [{ date: '2026-01-03', valueCents: 2 }]);
  assert.throws(() => financialMetricHeadline(daily.slice(0, 2), 'cashFlow'), RangeError);
  assert.throws(() => financialChartChange(daily), RangeError);
  assert.throws(() => buildFinancialChartSeries([point('2026-01-01', { net: max + 1 })], 'netWorth', 'daily'), RangeError);
});

test('a single recorded balance remains a single observation after daily carry-forward', () => {
  const coverage = { eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 0, lastRecordedDate: '2026-04-01' };
  const points = ['2026-04-05', '2026-04-06', '2026-04-07'].map((date) => ({
    ...point(date), balanceCoverage: { netWorth: coverage },
  }));
  const series = buildFinancialChartSeries(points, 'netWorth', 'daily');
  assert.equal(series.length, 3);
  assert.deepEqual(balanceTrendComparison(series), { observations: 1, scopeChanged: false, change: null });
  assert.equal(series[2].coverage.lastRecordedDate, '2026-04-01');
});

test('first snapshots expand the portfolio without counting their balances as a gain', () => {
  const series = [
    { ...point('2026-05-01', { net: 500 }), balanceCoverage: { netWorth: {
      eligibleAccounts: 2, coveredAccounts: 1, recordedAccounts: 1, lastRecordedDate: '2026-05-01',
    }, liabilities: { eligibleAccounts: 1, coveredAccounts: 0, recordedAccounts: 0, lastRecordedDate: null } } },
    { ...point('2026-05-03', { net: 2000 }), balanceCoverage: { netWorth: {
      eligibleAccounts: 2, coveredAccounts: 2, recordedAccounts: 1, lastRecordedDate: '2026-05-03',
    } } },
  ];
  assert.deepEqual(buildFinancialChartSeries(series.slice(0, 1), 'liabilities', 'daily'), []);
  const balances = buildFinancialChartSeries(series, 'netWorth', 'daily');
  assert.deepEqual(balanceTrendComparison(balances), { observations: 2, scopeChanged: true, change: null });
  const matchedScope = [balances[0], { ...balances[1], coverage: { ...balances[1].coverage, coveredAccounts: 1 } }];
  assert.deepEqual(balanceTrendComparison(matchedScope), {
    observations: 2, scopeChanged: false, change: { changeCents: 1500, changeRatio: 3 },
  });
});
