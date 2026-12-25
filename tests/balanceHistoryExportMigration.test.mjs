import assert from 'node:assert/strict';
import test from 'node:test';
import { asUser, card, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

test('balance export snapshots exact, ordered stored history within the current reader and account scope', () => scenario(async (db, upgrade) => {
  const [brokerage] = await rows(db, `insert into accounts (household_id, owner_user_id, name, type, currency, is_asset, is_manual)
    values ($1, $2, 'Brokerage', 'investment', 'USD', true, false) returning id, updated_at::text`, [home, owner]);
  // The legacy trigger stamped linked observations only on the household's current day.
  const [observed] = await rows(db, `insert into account_balances (household_id, account_id, date, balance_cents)
    select $1, $2, (now() at time zone timezone)::date, -9223372036854775808 from households where id = $1
    returning date::text`, [home, brokerage.id]);
  await upgrade();
  const [legacy] = await rows(db, 'select investment_currency from account_balances where account_id = $1', [brokerage.id]);
  assert.equal(legacy.investment_currency, 'USD');
  await db.query(`insert into account_balances (household_id, account_id, date, balance_cents, balance_currency)
    select $1, $2, date '2020-03-01' + day, 9007199254740993 + day, 'CAD'
    from generate_series(0, 1000) day`, [home, brokerage.id]);
  const verify = async (reader, account = brokerage, { household = home, asset = true } = {}) =>
    (await rows(db, 'select public.verify_balance_history_export($1, $2, $3, $4, $5) as history',
      [reader, household, account.id, account.updated_at, asset]))[0].history;
  const original = await asUser(db, owner, () => verify(owner));
  assert.equal(original.length, 1002);
  assert.deepEqual(original[1], { date: '2022-11-26', balance_cents: '9007199254741993', balance_currency: 'CAD' });
  assert.deepEqual(original[0], { date: observed.date, balance_cents: '-9223372036854775808', balance_currency: null });
  assert.ok(original.every(({ date }, index) => index === 0 || original[index - 1].date > date));

  await db.query(`update account_balances set balance_cents = balance_cents + 1, balance_currency = 'USD'
    where account_id = $1 and date = '2020-03-01'`, [brokerage.id]);
  const corrected = await asUser(db, owner, () => verify(owner));
  assert.equal(corrected.length, original.length);
  assert.deepEqual(corrected.at(-1), { date: '2020-03-01', balance_cents: '9007199254740994', balance_currency: 'USD' });

  const [privateCard] = await rows(db, 'select id, updated_at::text from accounts where id = $1', [card]);
  await asUser(db, member, async () => {
    assert.equal(await verify(member, privateCard, { asset: false }), null);
    assert.equal(await verify(owner), null);
  });
  await asUser(db, outsider, async () => assert.equal(await verify(outsider), null));
  await asUser(db, owner, async () => {
    assert.equal((await verify(owner, privateCard, { asset: false })).length, 1);
    assert.equal(await verify(owner, brokerage, { asset: false }), null);
    assert.equal(await verify(owner, brokerage, { household: otherHome }), null);
    assert.equal(await verify(owner, { ...brokerage, updated_at: '2000-01-01T00:00:00Z' }), null);
  });
  await db.query('update profiles set household_id = $1 where id = $2', [otherHome, owner]);
  await asUser(db, owner, async () => assert.equal(await verify(owner), null));
  await db.query('update profiles set household_id = $1 where id = $2', [home, owner]);
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
  await asUser(db, owner, async () => assert.equal(await verify(owner), null));

  const [acl] = await rows(db, `select
    has_function_privilege('authenticated', proc.oid, 'execute') as authenticated,
    has_function_privilege('anon', proc.oid, 'execute') as anon,
    has_function_privilege('service_role', proc.oid, 'execute') as service_role,
    proc.prosecdef, proc.provolatile
    from pg_proc proc where proc.oid = 'public.verify_balance_history_export(uuid,uuid,uuid,timestamptz,boolean)'::regprocedure`);
  assert.deepEqual(acl, { authenticated: true, anon: false, service_role: false, prosecdef: false, provolatile: 's' });
}, { deferFrom: '20261221044600_use_verified_currency_in_balance_consumers.sql' }));
