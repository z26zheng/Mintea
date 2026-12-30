import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  buildReportImage, describeReportImage, renderReportImage, reportImageFilename, reportImageStatus,
} from '../apps/mintea/components/reports/reportImage.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import mark from '../apps/mintea/assets/mintea-mark.json' with { type: 'json' };
import palette from '../apps/mintea/lib/palette.json' with { type: 'json' };

const fixture = {
  range: { start: '2026-11-01', end: '2026-11-30' },
  currency: 'USD',
  filtered: true,
  summary: { incomeCents: 980500, spendingCents: 465010, netCents: 515490, countedTransactions: 25 },
  hasIncome: true,
  hasSpending: true,
};
const formatAmount = (cents, currency) => formatMoney(cents, { currency });

test('the default image is identical for different totals, counts, and private report metadata', () => {
  const unexpectedFormatter = () => assert.fail('A hidden amount was read for display');
  const defaultImage = buildReportImage(fixture, false, unexpectedFormatter);
  const otherInput = {
    ...fixture,
    title: 'Sensitive saved view',
    accountName: 'Sensitive account name',
    accountId: 'some-private-account-id',
    merchantName: 'Sensitive merchant name',
    tag: 'Sensitive tag',
    note: 'Sensitive note',
    source: 'https://mintea.example/activity?report=some-private-id',
    summary: { incomeCents: 1600, spendingCents: 1200, netCents: 400, countedTransactions: 2, savingsRate: 0.25 },
  };
  const otherImage = buildReportImage(otherInput, false, unexpectedFormatter);
  assert.deepEqual(defaultImage, {
    period: 'Nov 1, 2026 – Nov 30, 2026', currency: 'USD', scope: 'Filtered personal report',
    direction: 'Net inflow', incomeActivity: true, spendingActivity: true, amounts: null,
  });
  assert.deepEqual(defaultImage, otherImage);
  const markup = renderReportImage(defaultImage);
  assert.equal(markup, renderReportImage(otherImage));
  assert.match(markup, /Net inflow.*Amounts hidden/s);
  assert.doesNotMatch(markup, /Sensitive|some-private|<metadata|href=|\$|980500|465010|515490/);
  assert.match(describeReportImage(defaultImage), /Amounts hidden.*Income: Activity recorded.*Spending: Activity recorded/);
  assert.equal(reportImageFilename, 'mintea-report.png');
});

test('opt-in carries only exact, current totals with readable signed cash flow and credits', () => {
  const model = buildReportImage({
    ...fixture,
    summary: { incomeCents: -60600, spendingCents: -60500, netCents: -100, countedTransactions: 7 },
  }, true, formatAmount);
  assert.deepEqual(model.amounts, { net: '-$1.00', income: '-$606.00', spending: '$605.00 net credit' });
  assert.equal(model.direction, 'Net outflow');
  assert.match(renderReportImage(model), /-\$1\.00.*Net outflow.*-\$606\.00.*\$605\.00 net credit/s);
  assert.match(describeReportImage(model), /Net cash flow -\$1\.00.*Spending: \$605\.00 net credit/);
  const balanced = buildReportImage({
    ...fixture, filtered: false, hasSpending: false, range: { start: '2026-11-01', end: '2026-11-01' },
    summary: { incomeCents: 0, spendingCents: 0, netCents: 0, countedTransactions: 2 },
  }, false, formatAmount);
  assert.equal(balanced.period, 'Nov 1, 2026');
  assert.equal(balanced.scope, 'Personal report');
  assert.equal(balanced.direction, 'Balanced cash flow');
  assert.match(describeReportImage(balanced), /Spending: No activity/);
});

test('exact amounts preserve safe integer cents at the top of the supported range', () => {
  const large = buildReportImage({
    ...fixture, currency: 'EUR',
    summary: { incomeCents: Number.MAX_SAFE_INTEGER, spendingCents: 1, netCents: Number.MAX_SAFE_INTEGER - 1, countedTransactions: 3 },
  }, true, formatAmount);
  assert.equal(large.amounts.income, '€90,071,992,547,409.91');
  assert.equal(large.amounts.net, '€90,071,992,547,409.90');
});

test('the share card keeps the app mark and colors offline and makes room for long credits', () => {
  const largeCredit = {
    ...fixture, currency: 'CHF',
    summary: { incomeCents: 0, spendingCents: -Number.MAX_SAFE_INTEGER, netCents: Number.MAX_SAFE_INTEGER, countedTransactions: 1 },
    hasIncome: false,
  };
  const hidden = renderReportImage(buildReportImage(largeCredit, false, formatAmount));
  const visible = renderReportImage(buildReportImage(largeCredit, true, formatAmount));
  for (const svg of [hidden, visible]) {
    for (const path of [mark.monogram.path, mark.filledLeaf]) assert.ok(svg.includes(`d="${path}"`));
    for (const fill of [palette.ink[50], palette.mint[800]]) assert.ok(svg.includes(`fill="${fill}"`));
    assert.doesNotMatch(svg, /<image|<script|href=|@import|url\(/i);
  }
  assert.doesNotMatch(hidden, /90,071|net credit/);
  assert.match(hidden, /Amounts hidden.*No activity.*Activity recorded/s);
  assert.match(visible, /CHF\s90,071,992,547,409\.91<\/text>\s*<text [^>]+>net credit<\/text>/);
});

test('an empty, unrepresentable or invalid report cannot create an image', () => {
  const empty = { ...fixture, summary: { ...fixture.summary, countedTransactions: 0 } };
  const overflow = { ...fixture, summary: { ...fixture.summary, netCents: NaN } };
  const invalid = { ...fixture, range: { start: '2026-02-30', end: '2026-03-02' } };
  const backwards = { ...fixture, range: { start: '2026-12-01', end: '2026-11-01' } };
  assert.equal(buildReportImage(empty, false, formatAmount), null);
  assert.equal(buildReportImage(overflow, false, formatAmount), null);
  assert.equal(buildReportImage(invalid, false, formatAmount), null);
  assert.equal(buildReportImage(backwards, true, formatAmount), null);
  assert.equal(buildReportImage({ ...fixture, currency: 'Private currency data' }, true, formatAmount), null);
});

test('a reviewed image cannot be handed off during refresh, invalidation, or scope replacement', () => {
  const reviewed = { rows: [] };
  const current = { status: 'success', fetchStatus: 'idle', isInvalidated: false, data: reviewed };
  const ready = { state: current, reviewed };
  const checking = { state: { ...current, fetchStatus: 'fetching' }, reviewed };
  assert.equal(reportImageStatus([ready, ready]), 'current');
  assert.equal(reportImageStatus([ready, checking]), 'checking');
  assert.equal(reportImageStatus([checking, ready]), 'checking');
  assert.equal(reportImageStatus([]), 'unavailable');
  for (const state of [
    undefined, { ...current, fetchStatus: 'paused' }, { ...current, isInvalidated: true },
    { ...current, status: 'error' }, { ...current, data: { rows: [] } },
    { ...checking.state, isInvalidated: true }, { ...checking.state, data: { rows: [] } },
  ]) {
    const blocked = { state, reviewed };
    assert.equal(reportImageStatus([ready, blocked]), 'unavailable');
    assert.equal(reportImageStatus([checking, blocked]), 'unavailable');
    assert.equal(reportImageStatus([blocked, checking]), 'unavailable');
  }
  assert.equal(reportImageStatus([{ state: { ...current, data: undefined }, reviewed: undefined }]), 'unavailable');
});
