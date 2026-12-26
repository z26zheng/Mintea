import assert from 'node:assert/strict';
import test from 'node:test';
import { balancePlotPaths, recordedBalanceArea, chartHeadlineSize, chartValueOffset, chartValueWindow, forecastScale, indexAtPosition, moveCursor, nearestPlotMarker } from '../apps/mintea/lib/plot.ts';

test('chart cursor follows marker positions and bar slots, including both edges', () => {
  assert.equal(indexAtPosition(26, 100, 4, 'bar'), 1);
  assert.equal(indexAtPosition(24, 100, 4, 'bar'), 0);
  assert.equal(indexAtPosition(24, 100, 4, 'line'), 1);
  assert.equal(indexAtPosition(100, 100, 4, 'bar'), 3);
  assert.equal(indexAtPosition(-15, 100, 4, 'line'), 0);
  assert.equal(indexAtPosition(120, 100, 1, 'line'), 0);
  assert.equal(indexAtPosition(50, 0, 4, 'line'), null);
  assert.equal(indexAtPosition(50, 100, 0, 'bar'), null);
  assert.equal(indexAtPosition(NaN, 100, 4, 'line'), null);
});

test('keyboard starts at the latest value and never skips past the series', () => {
  assert.equal(moveCursor('ArrowLeft', null, 8), 6);
  assert.equal(moveCursor('ArrowRight', 7, 8), 7);
  assert.equal(moveCursor('Home', 5, 8), 0);
  assert.equal(moveCursor('End', 5, 8), 7);
  assert.equal(moveCursor('ArrowDown', 0, 8), 0);
  assert.equal(moveCursor('ArrowUp', 0, 8), 1);
  assert.equal(moveCursor('Escape', 0, 8), null);
  assert.equal(moveCursor('ArrowLeft', 9, 3), 1);
});

test('sparse plot hit testing follows calendar spacing', () => {
  const markers = [{ x: 5 }, { x: 12 }, { x: 100 }];
  assert.equal(nearestPlotMarker(10, markers), 1);
  assert.equal(nearestPlotMarker(40, markers), 1);
  assert.equal(nearestPlotMarker(60, markers), 2);
});

test('balance lines show carried intervals followed by recorded steps and omit scope jumps', () => {
  assert.deepEqual(balancePlotPaths([
    { x: 0, y: 80, date: '2026-01-01', scope: '1/2', recorded: true },
    { x: 2, y: 80, date: '2026-01-02', scope: '1/2', recorded: false },
    { x: 4, y: 30, date: '2026-01-03', scope: '2/2', recorded: true },
    { x: 50, y: 20, date: '2026-04-01', scope: '2/2', recorded: true },
    { x: 52, y: 10, date: '2026-04-02', scope: '2/2', recorded: true },
  ]), { carried: 'M0,80 H2 M4,30 H50', recorded: 'M50,30 V20 M50,20 H52 V10' });
});

test('small forecast changes keep scale context and larger changes preserve the full range', () => {
  const { low, high } = forecastScale(244133, 245082);
  assert.ok(low < 244133 && high > 245082);
  assert.ok((245082 - 244133) / (high - low) < 0.15);
  assert.deepEqual(forecastScale(1000, 3000), { low: 1000, high: 3000 });
  assert.deepEqual(forecastScale(-437, 512), { low: -437, high: 512 });
  assert.deepEqual(forecastScale(1, 2), { low: 0, high: 51.5 });
});

test('balance shading follows recorded steps and stops at each gap, carried day or coverage change', () => {
  const point = (x, day, recorded = true, scope = '2/2') => ({
    x, y: 90 - x, date: '2026-01-' + String(day).padStart(2, '0'), scope, recorded,
  });
  assert.equal(recordedBalanceArea([], 100), '');
  assert.equal(recordedBalanceArea([point(0, 1)], 100), '');
  assert.equal(recordedBalanceArea([point(0, 1), point(10, 5)], 100), '');
  assert.equal(recordedBalanceArea([
    point(0, 1), point(5, 2), point(10, 3), point(15, 4, false), point(20, 5),
    point(25, 6), point(40, 7, true, '1/2'), point(50, 8, true, '1/2'),
  ], 100), 'M0,100 V90 H5 V85 H10 V80 V100 Z M20,100 V70 H25 V65 V100 Z M40,100 V50 H50 V40 V100 Z');
});

test('dense observations connect directly while carried intervals and scope changes stay separate', () => {
  const series = [
    { x: 0, y: 20, date: '2026-01-01', scope: '1/2', recorded: true },
    { x: 2, y: 30, date: '2026-01-02', scope: '1/2', recorded: true },
    { x: 4, y: 30, date: '2026-01-03', scope: '1/2', recorded: false },
    { x: 6, y: 44, date: '2026-01-04', scope: '1/2', recorded: true },
    { x: 8, y: 49, date: '2026-01-05', scope: '2/2', recorded: true },
    { x: 16, y: 39, date: '2026-01-09', scope: '2/2', recorded: true },
  ];
  assert.deepEqual(balancePlotPaths(series, true), {
    carried: 'M2,30 H4 M8,49 H16',
    recorded: 'M0,20 L2,30 M4,30 H6 V44 M16,49 V39',
  });
  assert.equal(recordedBalanceArea(series, 100, true), 'M0,100 V20 L2,30 V100 Z');
  assert.equal(moveCursor('PageDown', null, 1827), 1643);
  assert.equal(moveCursor('PageUp', 1643, 1827), 1826);
  assert.equal(moveCursor('PageDown', 1, 100), 0);
});

test('a five-year chart uses short, reversible pages with no overlap or unbounded expansion', () => {
  const expected = Array.from({ length: 1827 }, (_, i) => i);
  const pages = [];
  let cursor = 0;
  while (cursor !== null) {
    const page = chartValueWindow(expected.length, cursor);
    pages.push(...expected.slice(page.start, page.end).reverse());
    assert.ok(page.end - page.start <= 12);
    assert.equal(page.previous, cursor ? cursor - 12 : null);
    cursor = page.next;
  }
  assert.deepEqual(pages, [...expected].reverse());
  assert.deepEqual(chartValueWindow(13, 420), { start: 0, end: 1, first: 12, previous: 0, next: null });
  assert.deepEqual(chartValueWindow(12, 12), { start: 0, end: 12, first: 0, previous: null, next: null });
  for (const index of [0, 1, 12, 99, expected.length - 1]) {
    const page = chartValueWindow(expected.length, chartValueOffset(expected.length, index));
    assert.ok(page.start <= index && index < page.end);
  }
  assert.equal(chartValueOffset(expected.length, -1), 0);
});

test('chart amounts can wrap rather than losing a currency, sign or trailing cents', () => {
  assert.deepEqual(chartHeadlineSize(732, 12, true), { size: 52, wrap: false });
  assert.deepEqual(chartHeadlineSize(320, 10, false), { size: 32, wrap: false });
  assert.deepEqual(chartHeadlineSize(246, 26, true), { size: 16, wrap: true });
  assert.ok(chartHeadlineSize(246, 20, true).size < 22);
  assert.deepEqual(chartHeadlineSize(320, 20, true, 2), { size: 16, wrap: true });
  assert.equal(chartHeadlineSize(350, 11, true, 1.5).size * 1.5, chartHeadlineSize(350, 11, true).size);
});
