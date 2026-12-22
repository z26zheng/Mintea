import assert from 'node:assert/strict';
import test from 'node:test';

import {
  equityGain,
  firstInvalidAddressField,
  interpolateValuationHistory,
  isValuationStale,
  parsePropertyMeasurement,
  propertyAddress,
  validUsPropertyAddress,
} from '../packages/core/src/domain/property.ts';

const TODAY = new Date('2026-07-27T12:00:00Z');

test('property history uses household days even when the device skipped a calendar date', () => {
  const original = process.env.TZ;
  try {
    process.env.TZ = 'Pacific/Apia';
    const points = interpolateValuationHistory({
      purchasePriceCents: 10_000, purchaseDate: '2011-12-30', currentValueCents: 40_000, todayIso: '2012-01-03',
    });
    assert.deepEqual(points, [
      { date: '2011-12-30', balanceCents: 10_000 },
      { date: '2012-01-01', balanceCents: 20_000 },
      { date: '2012-01-03', balanceCents: 40_000 },
    ]);
    assert.deepEqual(interpolateValuationHistory({
      purchasePriceCents: 10_000, purchaseDate: '2011-12-31', currentValueCents: 40_000, todayIso: '2011-12-30',
    }), []);
  } finally {
    if (original === undefined) delete process.env.TZ;
    else process.env.TZ = original;
  }
});

test('manual property entry supports US state and ZIP codes without a lookup', () => {
  const address = { line: '123 Example St', city: 'Austin', state: 'tx', postalCode: '78701-4444' };
  assert.equal(validUsPropertyAddress(address), true);
  assert.equal(firstInvalidAddressField(address), null);
  assert.equal(firstInvalidAddressField({ ...address, state: 'FF', postalCode: '123' }), 'state');
  for (const patch of [{ line: '' }, { postalCode: '7870' }, { city: ' ' }, { state: 'XX' }]) {
    assert.equal(validUsPropertyAddress({ ...address, ...patch }), false);
    assert.equal(firstInvalidAddressField({ ...address, ...patch }), Object.keys(patch)[0]);
  }
});

test('optional measurements distinguish blank, zero, malformed and positive values', () => {
  assert.equal(parsePropertyMeasurement(' '), undefined);
  assert.equal(parsePropertyMeasurement('0'), 0);
  assert.equal(parsePropertyMeasurement('1.5'), 1.5);
  assert.equal(parsePropertyMeasurement('1.51'), null);
  assert.equal(parsePropertyMeasurement('1e3'), null);
  assert.equal(parsePropertyMeasurement('1.5', true), null);
  assert.equal(parsePropertyMeasurement('0', true), null);
  assert.equal(parsePropertyMeasurement('2000', true), 2000);
});

test('anchors the curve to the purchase and the current value', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 40_000_000,
    purchaseDate: '2019-03-15',
    currentValueCents: 61_500_000,
    today: TODAY,
  });

  assert.equal(points.at(0).date, '2019-03-15');
  assert.equal(points.at(0).balanceCents, 40_000_000);
  assert.equal(points.at(-1).date, '2026-07-27');
  assert.equal(points.at(-1).balanceCents, 61_500_000);
});

test('rises monotonically when the property appreciated', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 40_000_000,
    purchaseDate: '2019-03-15',
    currentValueCents: 61_500_000,
    today: TODAY,
  });

  for (let i = 1; i < points.length; i += 1) {
    assert.ok(
      points[i].balanceCents >= points[i - 1].balanceCents,
      `expected ${points[i].date} >= ${points[i - 1].date}`,
    );
  }
});

test('falls monotonically when the property lost value', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 50_000_000,
    purchaseDate: '2024-01-10',
    currentValueCents: 44_000_000,
    today: TODAY,
  });

  for (let i = 1; i < points.length; i += 1) {
    assert.ok(points[i].balanceCents <= points[i - 1].balanceCents);
  }
});

test('emits one point per month plus both endpoints', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 10_000_000,
    purchaseDate: '2026-01-15',
    currentValueCents: 11_000_000,
    today: TODAY,
  });

  // Purchase, the 1st of Feb–Jul, then today.
  assert.deepEqual(
    points.map((p) => p.date),
    [
      '2026-01-15',
      '2026-02-01',
      '2026-03-01',
      '2026-04-01',
      '2026-05-01',
      '2026-06-01',
      '2026-07-01',
      '2026-07-27',
    ],
  );
});

test('produces no duplicate dates when bought on the first of a month', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 10_000_000,
    purchaseDate: '2026-02-01',
    currentValueCents: 12_000_000,
    today: TODAY,
  });

  const dates = points.map((p) => p.date);
  assert.equal(new Set(dates).size, dates.length);
  // `account_balances` is unique on (account, date); a collision would make the
  // whole upsert fail.
  assert.equal(dates.at(0), '2026-02-01');
});

test('returns nothing for a purchase date in the future', () => {
  assert.deepEqual(
    interpolateValuationHistory({
      purchasePriceCents: 10_000_000,
      purchaseDate: '2027-01-01',
      currentValueCents: 10_000_000,
      today: TODAY,
    }),
    [],
  );
});

test('returns a single point when bought today', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 10_000_000,
    purchaseDate: '2026-07-27',
    currentValueCents: 10_000_000,
    today: TODAY,
  });

  assert.equal(points.length, 1);
  assert.equal(points[0].date, '2026-07-27');
});

test('falls back to a straight line when the purchase price is zero', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 0,
    purchaseDate: '2026-05-27',
    currentValueCents: 6_000_000,
    today: TODAY,
  });

  // Compounding from zero is undefined; the line must still be finite and rise.
  for (const point of points) {
    assert.ok(Number.isFinite(point.balanceCents));
    assert.ok(Number.isInteger(point.balanceCents));
  }
  assert.equal(points.at(0).balanceCents, 0);
  assert.equal(points.at(-1).balanceCents, 6_000_000);
});

test('every balance is an exact integer number of cents', () => {
  const points = interpolateValuationHistory({
    purchasePriceCents: 33_333_333,
    purchaseDate: '2020-06-07',
    currentValueCents: 71_777_777,
    today: TODAY,
  });

  for (const point of points) {
    assert.ok(Number.isInteger(point.balanceCents), `${point.date} not integer`);
  }
});

test('equityGain compares against the purchase price', () => {
  const details = { purchase_price_cents: 40_000_000 };

  assert.deepEqual(equityGain(details, 50_000_000), {
    changeCents: 10_000_000,
    changeRatio: 0.25,
  });

  assert.equal(equityGain({ purchase_price_cents: null }, 50_000_000), null);
});

test('only automatic valuations go stale', () => {
  const now = new Date('2026-07-27T00:00:00Z');
  const old = '2026-01-01T00:00:00Z';

  assert.equal(
    isValuationStale(
      { valuation_source: 'rentcast', last_valued_at: old },
      { now },
    ),
    true,
  );

  // A number the user typed in is theirs to keep.
  assert.equal(
    isValuationStale({ valuation_source: 'manual', last_valued_at: old }, { now }),
    false,
  );

  assert.equal(
    isValuationStale(
      { valuation_source: 'rentcast', last_valued_at: '2026-07-20T00:00:00Z' },
      { now },
    ),
    false,
  );
});

test('propertyAddress prefers the provider-normalised form', () => {
  assert.equal(
    propertyAddress({
      formatted_address: '123 Elm St, Austin, TX 78701',
      address_line: '123 elm street',
      city: 'austin',
      state: 'tx',
      postal_code: '78701',
    }),
    '123 Elm St, Austin, TX 78701',
  );

  assert.equal(
    propertyAddress({
      formatted_address: null,
      address_line: '123 Elm St',
      city: 'Austin',
      state: 'TX',
      postal_code: null,
    }),
    '123 Elm St, Austin, TX',
  );
});

test('anchors the curve to the household calendar date, not the device', () => {
  // A user in the Americas late in the day: UTC has already rolled over to the
  // 29th while the household's calendar still says the 28th. The final point
  // must carry the household's date, or the snapshot lands in the future and
  // collides with the next day's Plaid sync.
  const deviceNow = new Date('2026-07-29T04:30:00Z');

  const points = interpolateValuationHistory({
    purchasePriceCents: 40_000_000,
    purchaseDate: '2026-01-15',
    currentValueCents: 44_000_000,
    todayIso: '2026-07-28',
    today: deviceNow,
  });

  assert.equal(points.at(-1).date, '2026-07-28');
  // And no generated point may sit past it.
  for (const point of points) {
    assert.ok(point.date <= '2026-07-28', `${point.date} is in the future`);
  }
});
