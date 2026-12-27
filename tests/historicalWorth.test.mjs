import assert from 'node:assert/strict';
import test from 'node:test';

import {
  compareHistoricalWorth, historicalWorthFirstDate, isHistoricalWorthRange, readHistoricalWorthEntries,
} from '../packages/core/src/domain/netWorthEstimate.ts';
import { readReferenceRateRows } from '../packages/core/src/db/referenceRates.ts';
import { asUser, card, cash, home, linked, member, otherHome, outsider, owner, property, rows, scenario } from './support/household.mjs';

const scope = { viewerId: owner, householdId: home, asOf: '2026-12-21', start: '2026-12-13', end: '2026-12-20' };
const account = (id, currency, extra = {}) => ({
  id, name: id, currency, updated_at: 'current', current_balance_cents: 111111, household_id: home, owner_user_id: owner,
  visibility: 'family', include_in_net_worth: true, is_hidden: false, deleted_at: null, merged_into_account_id: null, ...extra,
});
const fx = (publishedOn, rates) => ({ publishedOn, source: 'ecb', baseCurrency: 'EUR', rates: { EUR: '1', ...rates } });
const openingRates = fx('2026-12-11', { CAD: '1.6000', USD: '1.2000' });
const closingRates = fx('2026-12-18', { CAD: '1.2000', USD: '1.2000' });
const evidence = (account, startCents, endCents, startDate = '2026-12-12', endDate = '2026-12-18') => ({
  accountId: account.id, revision: account.updated_at, currency: account.currency,
  startCurrency: startCents === null ? null : account.currency, endCurrency: endCents === null ? null : account.currency,
  startDate: startCents === null ? null : startDate, startCents: startCents === null ? null : String(startCents),
  endDate: endCents === null ? null : endDate, endCents: endCents === null ? null : String(endCents),
});

test('historical movement separates signed original changes, FX and first recorded balances', () => {
  const [cad, usd, eur] = [account('cash', 'CAD', { is_hidden: true }), account('debt', 'USD'), account('new', 'EUR')];
  const entries = readHistoricalWorthEntries([
    evidence(cad, 12000, 15000), evidence(usd, -2000, -1000), evidence(eur, null, -1000),
  ], [cad, usd, eur, account('excluded', 'GBP', { include_in_net_worth: false }), account('merged', 'CAD', { merged_into_account_id: 'cash' })], scope);
  const result = compareHistoricalWorth(entries, 'USD', scope, openingRates, closingRates);
  assert.equal(result.kind, 'ready');
  assert.equal(result.opening.cents, 7000);
  assert.equal(result.closing.cents, 12800);
  assert.deepEqual([result.changeCents, result.balanceChangeCents, result.rateChangeCents, result.newBalanceCents, result.roundingCents, result.newAccounts],
    [5800, 3250, 3750, -1200, 0, 1]);
  assert.equal(result.entries[0].opening.date, '2026-12-12');
  assert.equal(result.opening.publishedOn, '2026-12-11');
  assert.equal(result.closing.publishedOn, '2026-12-18');

  const unchanged = readHistoricalWorthEntries([evidence(cad, 12000, 12000, '1998-01-01', '1998-01-01')], [cad], scope);
  const revalued = compareHistoricalWorth(unchanged, 'USD', scope, openingRates, closingRates);
  assert.deepEqual([revalued.balanceChangeCents, revalued.rateChangeCents], [0, 3000]);
});

test('exact fractions and half-cent rounding reconcile both signs', () => {
  const cad = account('cash', 'CAD');
  for (const sign of [-1, 1]) {
    const entries = readHistoricalWorthEntries([evidence(cad, sign, 2 * sign)], [cad], scope);
    const result = compareHistoricalWorth(entries, 'USD', scope,
      fx('2026-12-11', { CAD: '3', USD: '1.5' }), fx('2026-12-18', { CAD: '2', USD: '1.5' }));
    assert.deepEqual([result.changeCents, result.balanceChangeCents, result.rateChangeCents, result.roundingCents],
      [sign, sign, sign, -sign]);
  }
});

test('missing coverage, stale rates, changed account access and invalid endpoints fail closed', () => {
  const cad = account('cash', 'CAD');
  const onlyClose = readHistoricalWorthEntries([evidence(cad, null, 1)], [cad], scope);
  assert.deepEqual(compareHistoricalWorth(onlyClose, 'USD', scope, openingRates, closingRates), { kind: 'missing-opening' });
  const missing = readHistoricalWorthEntries([evidence(cad, null, null)], [cad], scope);
  assert.deepEqual(compareHistoricalWorth(missing, 'USD', scope, openingRates, closingRates), { kind: 'missing-closing', count: 1 });
  const valid = evidence(cad, 250, 400);
  const entries = readHistoricalWorthEntries([valid], [cad], scope);
  const badRate = compareHistoricalWorth(entries, 'USD', scope, openingRates, { ...openingRates, publishedOn: '2026-12-15' });
  assert.deepEqual(badRate, { kind: 'endpoint-unavailable', date: scope.end, estimate: { kind: 'stale', publishedOn: '2026-12-15' } });
  assert.equal(compareHistoricalWorth(entries, 'USD', scope, openingRates, null).estimate.kind, 'missing');
  for (const invalid of [[], [valid, valid], ...[
    { revision: 'outdated' }, { currency: 'USD' }, { endDate: '2026-12-21' }, { startDate: '2026-12-14' },
    { endDate: valid.startDate }, { endCents: 400 }, { endDate: null, endCents: null },
  ].map((patch) => [{ ...valid, ...patch }])]) assert.throws(() => readHistoricalWorthEntries(invalid, [cad], scope));
  assert.throws(() => readHistoricalWorthEntries([valid], [account('cash', 'CAD', { visibility: 'private', owner_user_id: member })], scope));
  assert.throws(() => readHistoricalWorthEntries([{ ...valid, endCents: '9007199254740993' }], [cad], scope), RangeError);
  assert.equal(historicalWorthFirstDate(scope.asOf), '2026-09-23');
  assert.equal(isHistoricalWorthRange(scope.asOf, '2026-09-23', scope.end), true);
  for (const start of ['2026-09-22', '2026-11-31', scope.end]) assert.equal(isHistoricalWorthRange(scope.asOf, start, scope.end), false);
  assert.equal(isHistoricalWorthRange(scope.asOf, scope.start, '2026-12-22'), false);
});

test('the dated currency read keeps both endpoints scoped to current authorization', () => scenario(async (db) => {
  await db.query(`update profiles set timezone = households.timezone from households
    where profiles.household_id = households.id and households.id = $1`, [home]);
  const [period] = await rows(db, `with day as (select (now() at time zone timezone)::date as today from households where id = $1),
    weekdays as (select (today - extract(isodow from today)::int - 2) as friday, today from day)
    select friday::text, (friday + 2)::text as start, (friday + 3)::text as monday, (friday + 3)::text as end,
      today::text, (today - 90)::text as too_old, (today + 1)::text as future from weekdays`, [home]);
  const basket = Object.fromEntries('AUD BRL CAD CHF CNY CZK DKK GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR'
    .split(' ').map((code) => [code, code === 'USD' ? '1.20' : '1']));
  await db.query('select public.import_ecb_reference_rates($1::json)', [JSON.stringify([
    { published_on: period.friday, rates: basket }, { published_on: period.monday, rates: { ...basket, CAD: '1.01' } },
  ])]);
  await db.query('update accounts set include_in_net_worth = false where id = $1', [property]);
  await db.query('update accounts set is_hidden = true where id = $1', [cash]);
  await db.query(`insert into account_balances (household_id, account_id, date, balance_cents, balance_currency) values
      ($1, $2, $4, 12000, null), ($1, $2, $6, 15000, null), ($1, $3, $5, -1500, 'CAD')`,
    [home, cash, linked, period.friday, period.monday, period.future]);
  const read = async (viewer, household = home, start = period.start, end = period.end) =>
    (await rows(db, 'select public.read_historical_currency_balances($1,$2,$3,$4) as result', [viewer, household, start, end]))[0].result;

  await asUser(db, owner, async () => {
    const result = await read(owner);
    assert.deepEqual(result.balances.map(({ accountId }) => accountId), [cash, card, linked]);
    assert.deepEqual(result.balances.map(({ startCents, endCents }) => [startCents, endCents]), [
      ['12000', '12000'], ['-26000', '-26000'], [null, '-1500'],
    ]);
    assert.equal(result.balances[0].endDate, period.friday);
    assert.equal(readReferenceRateRows(result.openingRates, period.start).publishedOn, period.friday);
    assert.equal(readReferenceRateRows(result.closingRates, period.end).publishedOn, period.monday);
    assert.equal(readReferenceRateRows(result.closingRates, period.end).rates.USD, '1.20');
    const accounts = (await rows(db, 'select to_jsonb(a) as account from accounts a')).map(({ account }) => account);
    assert.equal(readHistoricalWorthEntries(result.balances, accounts, {
      viewerId: owner, householdId: home, asOf: period.today, start: period.start, end: period.end,
    }).length, 3);
    await assert.rejects(read(owner, home, period.too_old), { code: '22023' });
    await assert.rejects(read(owner, home, period.start, period.future), { code: '22023' });
    await assert.rejects(read(owner, otherHome), { code: '42501' });
    await assert.rejects(read(member), { code: '42501' });
  });
  await asUser(db, member, async () => {
    assert.deepEqual((await read(member)).balances.map(({ accountId }) => accountId), [cash, linked]);
  });
  await db.query('delete from household_members where user_id = $1 and household_id = $2', [member, home]);
  await asUser(db, member, async () => { await assert.rejects(read(member), { code: '42501' }); });
  await asUser(db, outsider, async () => { await assert.rejects(read(outsider), { code: '42501' }); });
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, async () => { await assert.rejects(read(owner), { code: '42501' }); });
}));

test('historical currency range uses the household reporting calendar across the date line', (t) => scenario(async (db) => {
  for (const [label, householdZone, profileZone] of [
    ['household day ahead of the saved profile', 'Pacific/Kiritimati', 'Etc/GMT+12'],
    ['household day behind the saved profile', 'Etc/GMT+12', 'Pacific/Kiritimati'],
  ]) {
    await t.test(label, async (side) => {
      await db.query('update households set timezone = $2 where id = $1', [home, householdZone]);
      await db.query('update profiles set timezone = $2 where id = $1', [owner, profileZone]);
      await asUser(db, owner, async () => {
        // Calculate the bounds in the same statement as the RPC to avoid any
        // dependence on the host's clock or crossing midnight between calls.
        const read = async (start, end) => (await rows(db, `
          select public.read_historical_currency_balances($1, h.id,
            (statement_timestamp() at time zone h.timezone)::date + $3::int,
            (statement_timestamp() at time zone h.timezone)::date + $4::int) as details
          from households h where h.id = $2`, [owner, home, start, end]))[0].details;
        await side.test('accepts an end date of today', async () => {
          assert.equal((await read(-1, 0)).balances.find(({ accountId }) => accountId === cash).endCents, '500');
        });
        await side.test('accepts the oldest start date', async () => {
          assert.equal((await read(-89, -1)).balances.find(({ accountId }) => accountId === cash).startCents, '500');
        });
        await side.test('rejects tomorrow', async () => { await assert.rejects(read(-1, 1), { code: '22023' }); });
        await side.test('rejects the day before the oldest start date', async () => {
          await assert.rejects(read(-90, -1), { code: '22023' });
        });
      });
    });
  }
}));

test('unverified and conflicting denominations withhold the whole comparison, even with a previous API', () => {
  const cad = account('cash', 'CAD');
  const usd = account('other', 'USD');
  const valid = evidence(cad, 500, 800);
  for (const change of [
    { startCurrency: null, startCents: null }, { startCurrency: undefined },
    { startCurrency: 'USD' }, { endCurrency: 'EUR', endCents: null },
  ]) {
    const entries = readHistoricalWorthEntries([{ ...valid, ...change }, evidence(usd, 100, 300)], [cad, usd], scope);
    assert.deepEqual(entries[0].unverifiedDates, ['endCurrency' in change ? valid.endDate : valid.startDate]);
    assert.deepEqual(compareHistoricalWorth(entries, 'USD', scope, openingRates, closingRates), { kind: 'unverified-currency', count: 1 });
  }
  const carried = readHistoricalWorthEntries([{ ...valid, startCurrency: null, endCurrency: null, endDate: valid.startDate }], [cad], scope);
  assert.deepEqual(carried[0].unverifiedDates, [valid.startDate]);
});

test('upgrading does not relabel old linked observations, including after a verified refresh at the same value', () => scenario(async (db, upgrade) => {
  await db.query("update profiles set timezone = 'Pacific/Kiritimati' where id = $1", [owner]);
  const [{ id: item }] = await rows(db, `insert into plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
    values ($1, $2, 'synthetic-bank', 'sandbox') returning id`, [home, owner]);
  await db.query("update accounts set plaid_item_id=$2, plaid_account_id='linked', current_balance_cents=7500 where id=$1", [linked, item]);
  const begin = async () => (await rows(db,
    'select public.begin_plaid_balance_observation($1, $2, false)::text as started', [item, home]))[0].started;
  const wrongCurrencyStart = await begin();
  const verifiedStart = await begin();
  // The writer uses the household calendar at the start of the provider request.
  // These zones have different calendar dates at every instant.
  const [{ today, prior, profileDay }] = await rows(db, `select
    ($3::timestamptz at time zone h.timezone)::date::text as today,
    (($3::timestamptz at time zone h.timezone)::date - 1)::text as prior,
    ($3::timestamptz at time zone p.timezone)::date::text as "profileDay"
    from households h join profiles p on p.household_id = h.id where h.id = $1 and p.id = $2`,
  [home, owner, verifiedStart]);
  assert.ok(profileDay > today);
  await db.query('insert into account_balances (household_id, account_id, date, balance_cents) values ($1, $2, $3, 7500), ($1, $2, $4, 7500)',
    [home, linked, prior, today]);
  await upgrade();
  async function endpoints() {
    return asUser(db, owner, async () => (await rows(db, 'select public.read_historical_currency_balances($1,$2,$3,$4) as details',
      [owner, home, prior, today]))[0].details.balances);
  }
  const before = await endpoints();
  assert.equal(before.find((b) => b.accountId === cash).startCurrency, 'CAD');
  const unknown = before.find((b) => b.accountId === linked);
  assert.deepEqual([unknown.startDate, unknown.startCurrency, unknown.startCents, unknown.endDate, unknown.endCurrency, unknown.endCents],
    [prior, null, null, today, null, null]);
  const observe = async (started, currency) => {
    const observation = [{ plaid_account_id: 'linked', current_cents: 7500, currency }];
    return (await rows(db, 'select * from public.apply_plaid_balance_observation($1,$2,$3,false,$4::jsonb)',
      [item, home, started, JSON.stringify(observation)]))[0].accounts_updated;
  };
  assert.equal(await observe(wrongCurrencyStart, 'USD'), 0);
  assert.equal((await endpoints()).find((b) => b.accountId === linked).endCurrency, null);
  assert.equal(await observe(verifiedStart, 'cAd'), 1);
  const verified = (await endpoints()).find((b) => b.accountId === linked);
  assert.deepEqual([verified.startCurrency, verified.startCents, verified.endCurrency, verified.endCents], [null, null, 'CAD', '7500']);
  const amounts = await rows(db, 'select date::text, balance_cents from account_balances where account_id=$1 order by date', [linked]);
  assert.deepEqual(amounts, [{ date: prior, balance_cents: 7500 }, { date: today, balance_cents: 7500 }]);
}, { deferFrom: '20261221043000' }));
