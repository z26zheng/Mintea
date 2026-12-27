import assert from 'node:assert/strict';
import test from 'node:test';
import { release as currentRelease } from '../scripts/verify-production-readiness.mjs';
import { scenario, asUser, rows, owner, member, outsider, home, otherHome, cash, card, linked, property } from './support/household.mjs';

const entry = (date, cents, expected = null) => ({ date, balance_cents: cents, expected_balance_cents: expected });
const save = (db, account, entries, currency = 'CAD') => rows(db,
  'select * from public.save_manual_balance_history($1, $2, $3::jsonb)', [account, currency, JSON.stringify(entries)]);
const snapshots = (db, account) => rows(db,
  'select date::text, balance_cents from public.account_balances where account_id = $1 order by date', [account]);
const reportingToday = async (db) => (await rows(db,
  "select ((now() at time zone 'Etc/GMT+12')::date)::text as date"))[0].date;
const currencyReview = '20261221053000_review_balance_history_currency.sql';

test('balance history saves exact signed cents, keeps current balance, and safely retries', () => scenario(async (db) => {
  const today = await reportingToday(db);
  await asUser(db, owner, async () => {
    const changes = [entry('2020-02-28', -24023), entry('2020-02-29', 125, -26000)];
    assert.deepEqual(await save(db, card, changes), [{ added: 1, corrected: 1 }]);
    assert.deepEqual(await save(db, card, changes), [{ added: 0, corrected: 0 }]);
    assert.deepEqual(await snapshots(db, card), [
      { date: '2020-02-28', balance_cents: -24023 },
      { date: '2020-02-29', balance_cents: 125 },
      { date: today, balance_cents: -28345 },
    ]);
    assert.equal((await rows(db, 'select current_balance_cents from accounts where id = $1', [card]))[0].current_balance_cents, -28345);

    assert.deepEqual(await save(db, cash, [entry('2020-02-28', 100)]), [{ added: 1, corrected: 0 }]);
    assert.deepEqual(await snapshots(db, cash), [
      { date: '2020-02-28', balance_cents: 100 }, { date: '2020-02-29', balance_cents: 500 },
    ]);
  });
}));

test('a stale review or invalid date, amount, currency, or duplicate rolls back the batch', () => scenario(async (db) => {
  const today = await reportingToday(db);
  await asUser(db, owner, async () => {
    const valid = entry('2020-02-27', 201);
    await assert.rejects(save(db, cash, [valid, entry('2020-02-29', 501, 499)]), /History changed|history changed/);
    for (const bad of [entry(today, 1), entry('1899-12-31', 1), entry('2020-02-28', 12.5), entry('2020-02-28', 9007199254740992)]) {
      await assert.rejects(save(db, cash, [valid, bad]), /exact cent amounts/);
    }
    await assert.rejects(save(db, cash, [valid, entry('2020-02-30', 1)]), /out of range/);
    await assert.rejects(save(db, cash, [valid, valid]), /one balance snapshot per date/);
    await assert.rejects(save(db, cash, [valid], 'USD'), /account currency/);
    await assert.rejects(save(db, cash, { rows: [valid] }), /list of balance snapshots/);
    assert.deepEqual(await snapshots(db, cash), [{ date: '2020-02-29', balance_cents: 500 }]);
  });
}));

test('history reads honor account visibility and edits require the owner of a manual financial account', () => scenario(async (db) => {
  const correction = [entry('2020-02-28', 1)];
  await asUser(db, member, async () => {
    assert.equal((await snapshots(db, cash)).length, 1);
    assert.deepEqual(await snapshots(db, card), []);
    await assert.rejects(save(db, cash, correction), /Only the owner/);
    await assert.rejects(save(db, card, correction), /Only the owner/);
  });
  await asUser(db, outsider, async () => {
    assert.deepEqual(await snapshots(db, cash), []);
    await assert.rejects(save(db, cash, correction), /Only the owner/);
  });
  await asUser(db, owner, async () => {
    await assert.rejects(save(db, linked, correction), /Only the owner/);
    await assert.rejects(save(db, property, correction), /Only the owner/);
    await assert.rejects(db.query('update account_balances set balance_cents = 0 where account_id = $1', [cash]), /manual account history/i);
    const [review] = await rows(db, 'select revision from preview_manual_account_removal_v2($1)', [cash]);
    await db.query('select remove_reviewed_manual_account_v2($1, $2)', [cash, review.revision]);
    assert.deepEqual(await snapshots(db, cash), []);
    await assert.rejects(save(db, cash, correction), /Only the owner/);
  });
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
  await asUser(db, owner, () => assert.rejects(save(db, card, correction), /Verify your authenticator/));
  await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);
  await db.query('update profiles set household_id = $1 where id = $2', [otherHome, owner]);
  await asUser(db, owner, () => assert.rejects(save(db, card, correction), /Only the owner/));
  await db.query('update profiles set household_id = $1 where id = $2', [home, owner]);
  await db.query('update accounts set is_hidden = true where id = $1', [card]);
  await db.query('update accounts set merged_into_account_id = $1 where id = $2', [card, linked]);
  // A kept account can be archived as a merged source even when it is manual.
  await db.query('update accounts set is_manual = true where id = $1', [linked]);
  await asUser(db, owner, async () => {
    await assert.rejects(save(db, card, correction), { code: '42501' });
    await assert.rejects(save(db, linked, correction), { code: '42501' });
  });
}));

test('upgraded history of a kept bank account needs a reviewed raw currency even when cents match', () => scenario(async (db, upgrade) => {
  const [{ id: item }] = await rows(db, `insert into plaid_items (household_id, owner_user_id, plaid_item_id, plaid_environment)
    values ($1, $2, 'local-history-item', 'sandbox') returning id`, [home, owner]);
  await db.query("insert into plaid_item_secrets (item_id, access_token) values ($1, 'synthetic')", [item]);
  await db.query("update accounts set plaid_item_id = $1, plaid_account_id = 'local-history-account' where id = $2", [item, linked]);
  const unknown = '2020-01-01';
  const foreign = '2020-01-02';
  const newDate = '2020-01-03';
  await db.query(`insert into account_balances (household_id, account_id, date, balance_cents, balance_currency)
    values ($1, $2, $3, 100, null), ($1, $2, $4, 200, 'USD')`, [home, linked, unknown, foreign]);
  const [{ attempt_id: attempt }] = await rows(db, "select * from begin_plaid_disconnect($1, $2, $3, 'keep')", [item, home, owner]);
  await db.query('select record_plaid_disconnect_provider($1, $2, $3, $4)', [item, home, owner, attempt]);
  assert.deepEqual(await rows(db, 'select * from finish_plaid_disconnect($1, $2, $3, $4)', [item, home, owner, attempt]), [
    { mode: 'keep', accounts_kept: 1, accounts_removed: 0 },
  ]);
  const previous = 'a'.repeat(40);
  await db.query('update mintea_deploy.backend set revision = $1', [previous]);
  const release = () => rows(db, 'select mintea_release_version() as version');
  assert.deepEqual(await release(), [{ version: `20261221052000@${previous}` }]);
  await upgrade(async (path) => {
    if (path === currencyReview) {
      assert.deepEqual(await release(), [{ version: '20261221053000' }]);
      await db.query('update mintea_deploy.backend set revision = $1', [previous]);
    }
  });
  assert.deepEqual(await release(), [{ version: currentRelease }]);
  for (const role of ['anon', 'authenticated']) {
    const [access] = await rows(db,
      "select has_function_privilege($1, 'public.preview_manual_account_removal_base(uuid)', 'execute') as allowed", [role]);
    assert.equal(access.allowed, false);
  }

  const history = () => rows(db, 'select date::text, balance_cents, balance_currency from account_balances where account_id = $1 and date <= $2 order by date',
    [linked, newDate]);
  const original = [
    { date: unknown, balance_cents: 100, balance_currency: null },
    { date: foreign, balance_cents: 200, balance_currency: 'USD' },
  ];
  assert.deepEqual(await history(), original);

  const reviewed = (date, cents, expected, currency) => ({ ...entry(date, cents, expected), expected_currency: currency });
  const add = reviewed(newDate, 300, null, null);
  const corrections = [reviewed(unknown, 100, 100, null), reviewed(foreign, 200, 200, 'USD')];
  await asUser(db, owner, async () => {
    for (const stale of [
      entry(unknown, 100, 100), entry(unknown, 101, 100),
      entry(foreign, 200, 200), entry(foreign, 201, 200),
      reviewed(unknown, 100, 100, 'CAD'), reviewed(foreign, 200, 200, null),
      reviewed(unknown, 100, 99, null), reviewed(foreign, 200, 199, 'USD'),
    ]) {
      await assert.rejects(save(db, linked, [add, stale]), { code: '40001' });
    }
    await assert.rejects(save(db, linked, [reviewed(newDate, 300, null, 'CAD')]), { code: '40001' });
    await assert.rejects(save(db, linked, [reviewed(unknown, 100, 100, 42)]), { code: '22023' });
    assert.deepEqual(await history(), original);

    const removal = async () => (await rows(db,
      'select revision, balance_point_count from preview_manual_account_removal_v2($1)', [linked]))[0];
    const before = await removal();
    assert.deepEqual(await save(db, linked, [corrections[0]]), [{ added: 0, corrected: 1 }]);
    const after = await removal();
    assert.equal(after.balance_point_count, before.balance_point_count);
    assert.notEqual(after.revision, before.revision);
    await assert.rejects(db.query('select remove_reviewed_manual_account_v2($1, $2)', [linked, before.revision]), { code: '40001' });
    assert.deepEqual(await save(db, linked, [corrections[0]]), [{ added: 0, corrected: 0 }]);
    assert.deepEqual(await removal(), after);

    assert.deepEqual(await save(db, linked, [add, ...corrections]), [{ added: 1, corrected: 1 }]);
    assert.deepEqual(await save(db, linked, [add, ...corrections]), [{ added: 0, corrected: 0 }]);
    await assert.rejects(save(db, linked, [reviewed(foreign, 201, 200, 'USD')]), { code: '40001' });
    assert.deepEqual(await history(), [
      ...original.map((row) => ({ ...row, balance_currency: 'CAD' })),
      { date: newDate, balance_cents: 300, balance_currency: 'CAD' },
    ]);
    // Old callers can keep editing verified snapshots, with the same version check.
    assert.deepEqual(await save(db, linked, [entry(foreign, 201, 200)]), [{ added: 0, corrected: 1 }]);
    await assert.rejects(save(db, linked, [entry(foreign, 202, 200)]), { code: '40001' });
    assert.deepEqual(await save(db, linked, [entry('2020-01-04', 400)]), [{ added: 1, corrected: 0 }]);
    assert.deepEqual(await rows(db, 'select is_manual, current_balance_cents from accounts where id = $1', [linked]), [
      { is_manual: true, current_balance_cents: 0 },
    ]);
  });
}, { deferFrom: currencyReview }));
