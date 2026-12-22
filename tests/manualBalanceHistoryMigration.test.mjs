import assert from 'node:assert/strict';
import test from 'node:test';
import { scenario, asUser, rows, owner, member, outsider, cash, card, linked, property } from './support/household.mjs';

const entry = (date, cents, expected = null) => ({ date, balance_cents: cents, expected_balance_cents: expected });
const save = (db, account, entries, currency = 'CAD') => rows(db,
  'select * from public.save_manual_balance_history($1, $2, $3::jsonb)', [account, currency, JSON.stringify(entries)]);
const snapshots = (db, account) => rows(db,
  'select date::text, balance_cents from public.account_balances where account_id = $1 order by date', [account]);
const reportingToday = async (db) => (await rows(db,
  "select ((now() at time zone 'Etc/GMT+12')::date)::text as date"))[0].date;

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
}));
