import assert from 'node:assert/strict';
import test from 'node:test';
import { summarizeCardUsage } from '../packages/core/src/domain/cardUsage.ts';
import { scenario, asUser, rows, owner, member, outsider, home, cash, card, linked, property } from './support/household.mjs';

const session = 'bc090000-0000-4000-8000-000000000001';
const memberSession = 'bc090000-0000-4000-8000-000000000002';
const outsiderSession = 'bc090000-0000-4000-8000-000000000003';
const goal = 'bc090000-0000-4000-8000-000000000004';
const savings = 'bc090000-0000-4000-8000-000000000005';
const overpaidCard = 'bc090000-0000-4000-8000-000000000006';
const claim = (db, id, aal = 'aal1') => rows(db, "select set_config('request.jwt.claims', $1, false)",
  [JSON.stringify({ session_id: id, aal })]);
const draft = async (db, id = cash) => (await rows(db, `select account.id, account.updated_at::text as revision,
  account.current_balance_cents as cents, account.currency::text as currency,
  (clock_timestamp() at time zone household.timezone)::date::text as day
  from accounts account join households household on household.id=account.household_id where account.id=$1`, [id]))[0];
const confirm = (db, account, expectedCents = null, expectedCurrency = null) => rows(db,
  'select confirmed_on::text from public.confirm_manual_account_balance($1,$2,$3,$4,$5,$6,$7)',
  [account.id, account.revision, account.cents, account.currency, account.day, expectedCents, expectedCurrency]);
const history = (db, id = cash) => rows(db,
  'select date::text, balance_cents as cents, balance_currency as currency from account_balances where account_id=$1 order by date', [id]);
const forbidden = { code: '42501' };
const conflict = { code: '40001' };

test('confirming a manual cash balance resumes funding with no history or a stale recent observation', () => scenario(async (db) => {
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
  await db.query(`insert into accounts (id,household_id,owner_user_id,name,type,subtype,is_manual,visibility,is_asset,current_balance_cents,currency)
    values ($1,$2,$3,'Savings','depository','savings',true,'private',true,271300,'USD')`, [savings, home, owner]);
  await db.query(`insert into savings_goals (id,owner_user_id,household_id,create_request_id,name,target_cents,saved_cents,monthly_cents)
    values ($1,$2,$3,'test-confirm-funding','Savings',800000,0,0)`, [goal, owner, home]);
  await db.query('insert into savings_goal_account_links (goal_id,owner_user_id,account_id) values ($1,$2,$3)', [goal, owner, savings]);
  const reviewed = await draft(db, savings);
  const activity = await rows(db, 'select id, amount_cents from transactions where account_id=$1', [savings]);
  const funding = () => rows(db, 'select funding_status, allocated_cents, observed_on::text from public.get_savings_goal_funding()');
  await claim(db, session);
  await asUser(db, owner, async () => {
    assert.deepEqual(await funding(), [{ funding_status: 'balance-unavailable', allocated_cents: null, observed_on: null }]);
    const first = await confirm(db, reviewed);
    assert.deepEqual(first, [{ confirmed_on: reviewed.day }]);
    assert.deepEqual(await confirm(db, reviewed), first);
    assert.deepEqual(await funding(), [{ funding_status: 'available', allocated_cents: 271300, observed_on: reviewed.day }]);
  });
  assert.deepEqual(await history(db, savings), [{ date: reviewed.day, cents: 271300, currency: 'USD' }]);
  assert.deepEqual(await draft(db, savings), reviewed);
  assert.deepEqual(await rows(db, 'select id, amount_cents from transactions where account_id=$1', [savings]), activity);

  await db.query('delete from account_balances where account_id=$1', [savings]);
  const [previous] = await rows(db, `insert into account_balances (account_id,household_id,date,balance_cents)
    values ($1,$2,$3::date-1,260000) returning date::text, balance_cents as cents,balance_currency as currency`, [savings, home, reviewed.day]);
  await asUser(db, owner, async () => {
    assert.deepEqual(await funding(), [{ funding_status: 'balance-unavailable', allocated_cents: null, observed_on: previous.date }]);
    await confirm(db, reviewed);
  });
  assert.deepEqual(await history(db, savings), [previous, { date: reviewed.day, cents: 271300, currency: 'USD' }]);
}));

test('a stale account, reporting day or same-day observation cannot overwrite newer evidence', () => scenario(async (db) => {
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
  await claim(db, session);
  const reviewed = await draft(db);
  const [yesterday] = await rows(db, 'select ($1::date-1)::text as day', [reviewed.day]);
  await db.query('insert into account_balances (account_id,household_id,date,balance_cents) values ($1,$2,$3,3400)', [cash, home, reviewed.day]);
  const original = await history(db);
  await asUser(db, owner, async () => {
    await assert.rejects(confirm(db, { ...reviewed, day: yesterday.day }), conflict);
    await assert.rejects(confirm(db, { ...reviewed, cents: reviewed.cents + 1 }), conflict);
    await assert.rejects(confirm(db, { ...reviewed, currency: 'USD' }), conflict);
    await assert.rejects(confirm(db, reviewed), conflict);
    await assert.rejects(confirm(db, reviewed, 3400, 'USD'), conflict);
    assert.deepEqual(await history(db), original);
    assert.deepEqual(await confirm(db, reviewed, 3400, 'CAD'), [{ confirmed_on: reviewed.day }]);
    assert.deepEqual(await confirm(db, reviewed, 3400, 'CAD'), [{ confirmed_on: reviewed.day }]);
  });
  assert.deepEqual(await history(db), [original[0], { date: reviewed.day, cents: reviewed.cents, currency: 'CAD' }]);
  await db.query("update households set timezone='Pacific/Kiritimati' where id=$1", [home]);
  assert.notEqual((await draft(db)).day, reviewed.day);
  await asUser(db, owner, () => assert.rejects(confirm(db, reviewed, 90000, 'CAD'), conflict));
  assert.deepEqual(await history(db), [original[0], { date: reviewed.day, cents: reviewed.cents, currency: 'CAD' }]);
  const latestDay = (await draft(db)).day;
  const revisions = await rows(db, 'update accounts set name=$2 where id=$1 returning updated_at::text as revision', [cash, 'Edited in another tab']);
  assert.notEqual(revisions[0].revision, reviewed.revision);
  await asUser(db, owner, () => assert.rejects(confirm(db, { ...reviewed, day: latestDay }), conflict));
}));

test('the existing confirmation RPC also dates manual card debt and overpayment after upgrade', () => scenario(async (db, upgrade) => {
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [session, owner]);
  await claim(db, session);
  await db.query('update accounts set limit_cents=100000 where id=$1', [card]);
  await db.query(`insert into accounts (id,household_id,owner_user_id,name,type,is_manual,visibility,is_asset,current_balance_cents,currency,limit_cents)
    values ($1,$2,$3,'Overpaid Card','credit',true,'private',false,1234,'CAD',100000)`, [overpaidCard, home, owner]);
  const reviewed = await draft(db, card);
  const overpaid = await draft(db, overpaidCard);
  await db.query(`insert into account_balances (household_id,account_id,date,balance_cents,balance_currency)
    values ($1,$2,$3::date-5,$4,$5)`, [home, card, reviewed.day, reviewed.cents, reviewed.currency]);
  const previous = await history(db, card);
  const accounts = await rows(db, 'select * from accounts where id in ($1,$2)', [card, overpaidCard]);
  const activity = () => rows(db, 'select id,amount_cents from transactions where account_id in ($1,$2) order by id', [card, overpaidCard]);
  const before = await activity();
  const usage = async () => summarizeCardUsage({
    accounts, scope: { householdId: home, readerId: owner }, connections: [], now: Date.now(), today: reviewed.day,
    balances: await rows(db, `select distinct on (account_id) account_id as "accountId", date::text,
      balance_cents::text as "balanceCents", balance_currency as currency
      from account_balances where account_id in ($1,$2) order by account_id,date desc`, [card, overpaidCard]),
  })[0];
  assert.deepEqual((await usage()).cards.map(({ state }) => state).sort(), ['stale-balance', 'unverified-balance']);
  await asUser(db, owner, async () => {
    await assert.rejects(confirm(db, reviewed), forbidden);
    const cashBeforeUpgrade = await draft(db);
    assert.deepEqual(await confirm(db, cashBeforeUpgrade), [{ confirmed_on: cashBeforeUpgrade.day }]);
  });
  await upgrade();
  await asUser(db, owner, async () => {
    const cashAfterUpgrade = await draft(db);
    assert.deepEqual(await confirm(db, cashAfterUpgrade), [{ confirmed_on: cashAfterUpgrade.day }]);
    for (const target of [reviewed, overpaid]) {
      await assert.rejects(confirm(db, { ...target, cents: -target.cents }), conflict);
      assert.deepEqual(await confirm(db, target), [{ confirmed_on: target.day }]);
      assert.deepEqual(await confirm(db, target), [{ confirmed_on: target.day }]);
    }
  });
  assert.deepEqual(await history(db, card), [...previous, { date: reviewed.day, cents: reviewed.cents, currency: 'CAD' }]);
  assert.deepEqual(await history(db, overpaidCard), [{ date: overpaid.day, cents: 1234, currency: 'CAD' }]);
  const group = await usage();
  assert.equal(group.included, 2);
  assert.equal(group.owedCents, 28345n);
  assert.equal(group.creditCents, 1234n);
  assert.equal(group.limitCents, 200000n);
  assert.deepEqual(await draft(db, card), reviewed);
  assert.deepEqual(await draft(db, overpaidCard), overpaid);
  assert.deepEqual(await activity(), before);
}, { deferFrom: '20261222155000' }));

test('balance confirmation requires the active owner session and an unlinked visible manual cash account or card', () => scenario(async (db) => {
  await db.exec('alter table auth.sessions add column not_after timestamptz');
  await db.query(`insert into auth.sessions (id,user_id,aal) values ($1,$4,'aal1'),($2,$5,'aal1'),($3,$6,'aal1')`,
    [session, memberSession, outsiderSession, owner, member, outsider]);
  const reviewed = await draft(db);
  const reviewedCard = await draft(db, card);
  await asUser(db, owner, () => assert.rejects(confirm(db, reviewed), forbidden));
  for (const [id, reader] of [[memberSession, member], [outsiderSession, outsider], [memberSession, owner]]) {
    await claim(db, id);
    await asUser(db, reader, () => assert.rejects(confirm(db, reviewed), forbidden));
    await asUser(db, reader, () => assert.rejects(confirm(db, reviewedCard), forbidden));
  }
  await claim(db, session);
  for (const id of [property, linked]) {
    const ineligible = await draft(db, id);
    await asUser(db, owner, () => assert.rejects(confirm(db, ineligible), forbidden));
  }
  await db.query("update auth.sessions set not_after=now()-interval '1 minute' where id=$1", [session]);
  await asUser(db, owner, () => assert.rejects(confirm(db, reviewed), forbidden));
  await db.query('update auth.sessions set not_after=null where id=$1', [session]);
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
  await asUser(db, owner, () => assert.rejects(confirm(db, reviewed), forbidden));
  await asUser(db, owner, () => assert.rejects(confirm(db, reviewedCard), forbidden));
  await claim(db, session, 'aal2');
  await asUser(db, owner, () => assert.rejects(confirm(db, reviewed), forbidden));
  await db.query("update auth.sessions set aal='aal2' where id=$1", [session]);
  await db.query('update accounts set is_hidden=true where id=$1', [card]);
  const hiddenCard = await draft(db, card);
  await asUser(db, owner, () => assert.rejects(confirm(db, hiddenCard), forbidden));
  await db.query('update accounts set is_hidden=true where id=$1', [cash]);
  const hidden = await draft(db);
  await asUser(db, owner, () => assert.rejects(confirm(db, hidden), forbidden));
  await db.query('update accounts set is_hidden=false where id=$1', [cash]);
  const visible = await draft(db);
  const approved = await asUser(db, owner, () => confirm(db, visible));
  assert.deepEqual(approved, [{ confirmed_on: visible.day }]);
  await db.query('delete from auth.sessions where id=$1', [session]);
  await asUser(db, owner, () => assert.rejects(confirm(db, visible), forbidden));
  assert.equal((await history(db)).filter(({ date }) => date === visible.day).length, 1);
}));
