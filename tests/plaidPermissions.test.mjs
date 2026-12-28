import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const later = '2099-04-23T00:00:00Z';
const earlier = '2098-01-01T00:00:00Z';
const past = '2020-01-01T00:00:00Z';
const paused = error => error?.code === 'MPC01';
const forbidden = error => error?.code === '42501';
const ids = ['still-shared', 'withdrawn'];
const quote = (plaid_account_id, current_cents) => ({ plaid_account_id, current_cents, currency: 'USD' });

async function seed(db, { setup = false, production = false, history = false } = {}) {
  const item = randomUUID();
  const provider = 'bank-' + item;
  const environment = production ? 'production' : 'sandbox';
  const query = (sql, args) => rows(db, sql, args);
  const read = async (sql, args) => (await query(sql, args))[0];
  const scalar = async (sql, args) => Object.values(await read(sql, args))[0];
  await query('update households set plaid_environment=$1 where id=$2', [environment, home]);
  await query(`insert into plaid_items(id,household_id,owner_user_id,plaid_item_id,plaid_environment,setup_pending,consent_expires_at)
    values ($1,$2,$3,$4,$5,$6,$7)`, [item, home, owner, provider, environment, setup, later]);
  await query("insert into plaid_item_secrets(item_id,access_token) values ($1,'synthetic-token')", [item]);
  if (!setup) {
    await query(`insert into accounts(household_id,owner_user_id,plaid_item_id,plaid_account_id,name,visibility,currency,current_balance_cents)
      values ($1,$2,$3,'still-shared','Shared','family','USD',700),($1,$2,$3,'withdrawn','Private','private','USD',800)`, [home, owner, item]);
    if (history) await query(`insert into transactions(household_id,account_id,plaid_transaction_id,date,description,amount_cents)
      select household_id,id,'old-'||plaid_account_id,'2026-12-01','Original transaction',-25 from accounts where plaid_item_id=$1`, [item]);
  }
  const start = ({ reason = 'USER_ACCOUNT_REVOKED', revoked = null, household = home, expected = null,
    actor = null, lease = null, bank = provider, env = environment } = {}) =>
    scalar('select begin_plaid_permission_review($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [item, household, bank, env, reason, revoked, actor, expected, lease]);
  const finish = (claim, { allowed = ids, expiry = later, outcome = 'verified', transactions = true, balances = true,
    household = home } = {}) => scalar('select finish_plaid_permission_review($1,$2,$3,$4,$5,$6,$7,$8)',
      [item, household, claim.review_id, outcome, expiry, allowed, transactions, balances]);
  const dispatch = (kind = 'transactions', request = null, observation = null, expiry = null) =>
    scalar('select read_plaid_permission_dispatch($1,$2,$3,$4,$5,$6)', [item, home, kind, request, observation, expiry]);
  const sync = (revision, { start = null, next = 'first', changes = [], accounts = [], removed = [] } = {}) =>
    read(`select * from apply_scoped_plaid_transaction_sync($1,$2,$3,$4,clock_timestamp(),$5,$6,$7,true,$8)`,
      [item, home, start, next, JSON.stringify(accounts), JSON.stringify(changes), removed, revision]);
  const observe = (realtime = false) => scalar('select begin_plaid_balance_observation($1,$2,$3)::text', [item, home, realtime]);
  const balances = (time, values, realtime = false) => read('select * from apply_plaid_' + (realtime ? 'realtime' : 'cached') +
    '_balance_observation($1,$2,$3,$4)', [item, home, time, JSON.stringify(values)]);
  const health = (reader) => asUser(db, reader, () => read(
    'select status,error_code,plaid_phone_number from get_visible_bank_connections_with_history() where id=$1', [item]));
  const state = () => read(`select status,updated_at::text as revision,transactions_cursor,initial_history_complete,consent_expires_at,
    balance_health_started_at, balance_refresh_claimed_at from plaid_items where id=$1`, [item]);
  const beginRepair = async () => {
    const lease = randomUUID();
    const claim = await read('select * from claim_manual_plaid_refresh($1,$2,$3,$4,true)', [item, home, owner, lease]);
    assert.equal(claim.outcome, 'granted');
    return { reason: 'RECONNECT', actor: owner, expected: (await state()).revision, lease };
  };
  return { item, provider, start, finish, dispatch, sync, observe, balances, health, state, beginRepair, query, read, scalar };
}

test('a scoped withdrawal closes pending reads, preserves history and refreshes only still-authorized accounts', () =>
  scenario(async db => {
    const bank = await seed(db, { history: true });
    const { item, query, read, scalar, dispatch, observe, balances, health, start, finish, state, sync } = bank;
    const other = await seed(db);
    const before = await observe();
    assert.ok(before);
    assert.equal((await dispatch()).revision, null);
    await query(`insert into plaid_activity_reviews (item_id,household_id,account_id,source_id,owner_user_id,kind,provider_id,
      old_amount,old_currency,old_date,bank_amount,bank_currency,bank_date,source_revision,allocation_snapshot)
      select a.plaid_item_id,a.household_id,a.id,t.id,a.owner_user_id,'split_currency',t.plaid_transaction_id,
      -25,'USD',t.date,-40,'CAD',t.date,t.updated_at,'[]' from accounts a join transactions t on t.account_id=a.id
      where a.plaid_item_id=$1`, [item]);
    const claim = await start({ revoked: 'withdrawn' });
    assert.equal(claim.access_token, 'synthetic-token');
    assert.equal((await state()).balance_health_started_at, null);
    assert.deepEqual(await dispatch(), { budget_ms: 0 });
    assert.ok((await other.dispatch()).budget_ms > 0);
    assert.equal((await health(owner)).error_code, 'BANK_PERMISSION_REVIEW');
    assert.equal((await health(member)).error_code, null);
    assert.equal(await health(outsider), undefined);
    assert.equal(await observe(), null);
    await assert.rejects(sync(null), paused);
    assert.equal(await finish(claim), 'active'); // provider still returns the withdrawn ID
    assert.equal(await finish(claim), 'superseded');
    const scope = await dispatch();
    assert.deepEqual(scope.account_ids, ['still-shared']);
    assert.equal(scope.revision, claim.review_id);
    assert.equal((await health(owner)).error_code, 'BANK_ACCESS_CHANGED');
    assert.equal((await health(member)).error_code, null); // no hint of the private withdrawal
    assert.equal(await scalar('select read_plaid_automation_budget_v1($1,$2)', [item, home]), 0);
    assert.deepEqual(await query(`select provider_id,obsolete_at is not null as closed
      from plaid_activity_reviews where item_id=$1 order by provider_id`, [item]), [
      { provider_id: 'old-still-shared', closed: false }, { provider_id: 'old-withdrawn', closed: true },
    ]);

    await assert.rejects(sync(null), paused);
    for (const writer of ['apply_plaid_transaction_sync','apply_reviewed_plaid_transaction_sync',
      'apply_reviewed_plaid_transaction_sync_with_history']) {
      const extra = writer.endsWith('history') ? ',true' : '';
      await assert.rejects(query(`select * from ${writer}($1,$2,null,'late',now(),'[]','[]','{}'${extra})`, [item, home]), paused);
    }
    assert.equal((await state()).transactions_cursor, null);
    const observation = await observe();
    assert.ok(observation);
    assert.equal((await balances(before, [quote('withdrawn', 9999)])).applied, false);
    const saved = await balances(observation, [quote('withdrawn', 9999), quote('still-shared', 1234)]);
    assert.equal(saved.accounts_updated, 1);
    assert.equal(saved.accounts_expected, 1);
    const live = await observe(true);
    assert.ok(live);
    assert.deepEqual(await balances(live, [quote('withdrawn', 222), quote('still-shared', 1456)], true),
      { applied: true, accounts_updated: 1, accounts_expected: 1 });
    assert.deepEqual(await query('select plaid_account_id,current_balance_cents from accounts where plaid_item_id=$1 order by 1', [item]), [
      { plaid_account_id: 'still-shared', current_balance_cents: 1456 }, { plaid_account_id: 'withdrawn', current_balance_cents: 800 },
    ]);
    const change = id => ({ operation: 'added', plaid_account_id: id, plaid_transaction_id: 'new-' + id, amount_cents: -50,
      currency: 'USD', date: '2026-12-02', original_description: 'Fixture', merchant_name: 'Fixture', is_pending: false });
    const applied = await sync(scope.revision, {
      accounts: [{ plaid_account_id: 'unknown-bank-account' }],
      changes: [change('withdrawn'), change('still-shared'), change('unknown-bank-account')],
      removed: ['old-withdrawn', 'old-still-shared'],
    });
    assert.deepEqual(applied, { applied: true, added: 1, modified: 0, removed: 1, accounts_imported: 0, review_required: false });
    assert.deepEqual(await query(`select t.plaid_transaction_id, t.deleted_at is not null as hidden from transactions t
      join accounts a on a.id = t.account_id where a.plaid_item_id=$1 order by 1`, [item]), [
      { plaid_transaction_id: 'new-still-shared', hidden: false },
      { plaid_transaction_id: 'old-still-shared', hidden: true }, { plaid_transaction_id: 'old-withdrawn', hidden: false },
    ]);
    assert.equal((await health(owner)).error_code, 'BANK_ACCESS_CHANGED');
    assert.equal((await other.state()).transactions_cursor, null);
    assert.equal((await read('select count(*)::int as n from accounts where plaid_item_id=$1', [item])).n, 2);
  }));

test('scope claims reject mismatches, event races, stale grants and full withdrawal during a verified repair', () =>
  scenario(async db => {
    const { item, query, scalar, start, finish, state, dispatch, health, beginRepair, sync } = await seed(db);
    assert.equal(await start({ household: otherHome }), null);
    assert.equal(await start({ bank: 'wrong-bank' }), null);
    assert.equal(await start({ env: 'production' }), null);
    for (const reader of [owner, member, outsider]) {
      await asUser(db, reader, async () => {
        await assert.rejects(start(), forbidden);
        await assert.rejects(dispatch(), forbidden);
        await assert.rejects(finish({ review_id: randomUUID() }), forbidden);
        await assert.rejects(sync(null), forbidden);
        await assert.rejects(query('select * from mintea_plaid_permissions.scopes'), forbidden);
      });
    }
    for (const role of ['anon','service_role']) {
      await db.exec('set role ' + role);
      try {
        await assert.rejects(query('select * from mintea_plaid_permissions.scopes'), forbidden);
        if (role === 'anon') await assert.rejects(start(), forbidden);
      } finally { await db.exec('reset role'); }
    }
    const first = await start({ revoked: 'withdrawn' });
    const second = await start({ reason: 'CONSENT_UPDATED' });
    assert.equal(await finish(first), 'superseded');
    assert.equal(await finish(second, { household: otherHome }), 'superseded');
    assert.equal((await dispatch('review', first.review_id, null, later)).budget_ms, 0);
    assert.ok((await dispatch('review', second.review_id, null, earlier)).budget_ms > 0);
    await assert.rejects(finish(second, { allowed: ['duplicate', 'duplicate'] }), /Invalid bank permission scope/);
    assert.equal(await finish(second, { expiry: earlier }), 'active');
    assert.deepEqual((await dispatch()).account_ids, ['still-shared']);
    assert.equal((await state()).consent_expires_at.toISOString(), new Date(earlier).toISOString());
    const replay = await start({ revoked: 'withdrawn' });
    assert.equal(await finish(replay, { expiry: later }), 'active');
    assert.equal((await state()).consent_expires_at.toISOString(), new Date(earlier).toISOString());
    await assert.rejects(sync(second.review_id), paused);
    const renewal = await start({ reason: 'CONSENT_UPDATED' });
    assert.equal(await finish(renewal, { expiry: later }), 'active');
    assert.equal((await state()).consent_expires_at.toISOString(), new Date(later).toISOString());
    assert.deepEqual((await dispatch()).account_ids, ['still-shared']);

    const repair = await beginRepair();
    assert.equal(await start({ ...repair, lease: randomUUID() }), null);
    assert.equal(await start({ ...repair, actor: member }), null);
    assert.equal(await start({ ...repair, expected: past }), null);
    const repairing = await start(repair);
    assert.equal(await finish(repairing), 'active');
    assert.deepEqual((await dispatch()).account_ids, ids);
    assert.equal((await health(owner)).error_code, null);
    const late = await start({ ...repair, expected: (await state()).revision });
    await query("update plaid_items set status='revoked' where id=$1", [item]);
    assert.equal(await finish(late), 'superseded');
    assert.equal(await start(), null);
    assert.equal(await scalar(`select count(*)::int from mintea_plaid_permissions.scopes where item_id=$1
      and account_ids='{}' and excluded_ids='{}' and not transactions_allowed and not balances_allowed
      and review is null and repair_lease is null`, [item]), 1);
    assert.equal((await health(owner)).status, 'revoked');
    assert.equal((await dispatch()).budget_ms, 0);
    await assert.rejects(sync(null), error => error.code === 'MTS01');
    assert.equal((await state()).initial_history_complete, false);
    // A legacy status write or later consent event cannot reopen a full withdrawal.
    await query("update plaid_items set status='good', error_code=null where id=$1", [item]);
    assert.equal((await dispatch()).budget_ms, 0);
    assert.equal(await finish(await start({ reason: 'CONSENT_UPDATED' })), 'restricted');
    assert.equal((await dispatch()).budget_ms, 0);
    await assert.rejects(sync(null), paused);
  }));

test('changed expiry, product scope, empty snapshots, setup and deletion stay fail-closed in both environments', () =>
  scenario(async db => {
    for (const production of [false, true]) {
      const { item, start, finish, observe, dispatch, state, sync, health, query, scalar } = await seed(db, { production });
      const expiry = await start({ reason: 'CONSENT_UPDATED' });
      assert.equal(await finish(expiry, { outcome: 'expired', expiry: past, allowed: null }), 'expired');
      assert.equal((await state()).status, 'good');
      assert.equal((await dispatch()).budget_ms, 0);
      assert.equal(await observe(), null);
      assert.equal((await dispatch('balance')).budget_ms, 0);
      await assert.rejects(sync(null), paused);
      const renewal = await start({ reason: 'CONSENT_UPDATED' });
      assert.equal(await finish(renewal, { balances: false }), 'active');
      assert.equal((await dispatch('balance')).budget_ms, 0);
      assert.ok((await dispatch('transactions')).budget_ms > 0);
      assert.equal(await observe(), null);
      assert.equal((await health(owner)).error_code, 'BANK_ACCESS_CHANGED');
      assert.equal((await health(member)).error_code, 'BANK_UPDATES_INCOMPLETE');
      const none = await start();
      assert.equal(await finish(none, { allowed: [] }), 'restricted');
      assert.equal((await dispatch()).budget_ms, 0);
      assert.equal((await state()).status, 'good');
      assert.equal((await health(owner)).error_code, 'BANK_PERMISSION_REVIEW');
      assert.equal(await scalar('select count(*)::int from accounts where plaid_item_id=$1 and deleted_at is null', [item]), 2);
      await query('delete from plaid_items where id=$1', [item]);
      assert.equal(await scalar('select count(*)::int from mintea_plaid_permissions.scopes where item_id=$1', [item]), 0);
    }
    const { item, query, read, start, finish, state } = await seed(db, { setup: true, production: true });
    const imported = ids.map(plaid_account_id => ({ plaid_account_id, name: 'Synthetic checking', type: 'depository',
      currency: 'USD', current_balance_cents: 120, is_asset: true, display_order: 1 }));
    const setup = stamp => read("select * from finish_plaid_setup($1,$2,$3,$4,null,'Example bank',null,$5)",
      [item, home, owner, JSON.stringify(imported), stamp]);
    const original = (await state()).revision;
    const pending = await start({ revoked: 'withdrawn' });
    await assert.rejects(setup(original), paused);
    assert.equal(await finish(pending), 'active');
    await assert.rejects(setup(original), error => error.code === 'MTS03');
    const saved = await setup((await state()).revision);
    assert.equal(saved.accounts_imported, 1);
    assert.deepEqual(await query('select plaid_account_id from accounts where plaid_item_id=$1', [item]), [{ plaid_account_id: 'still-shared' }]);
  }));
