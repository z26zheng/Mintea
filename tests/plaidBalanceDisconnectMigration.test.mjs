import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const signupHold = '20261228085500_review_new_account_eligibility.sql';
const familyHold = '20261228085600_hold_new_family_access.sql';
const id = (n) => '81a60000-0000-4000-8000-' + String(n).padStart(12, '0');
const [owner, member, household, item, otherItem, cash, card, archived, untouched, tx, tag] =
  Array.from({ length: 11 }, (_, index) => id(index + 1));
const login = id(12);
const rows = async (db, sql, args) => (await db.query(sql, args)).rows;

async function scenario(run, { beforeFamilyHold = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role; create schema auth; grant usage on schema auth to authenticated; "
      + "create table auth.users (id uuid primary key,email text,raw_user_meta_data jsonb default '{}'); "
      + "create table auth.mfa_factors (user_id uuid not null,status text not null); "
      + "create table auth.sessions (id uuid primary key,user_id uuid not null,aal text); "
      + "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    const files = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
    for (const name of files.filter((file) => file < signupHold)) {
      let sql = await readFile(new URL(name, migrations), 'utf8');
      if (name === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }

    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id,email) values ($1,'owner@example.test'),($2,'member@example.test')", [owner, member]);
    await db.exec('alter table auth.users enable trigger on_auth_user_created');
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal1')", [login, owner]);
    await db.query("insert into households (id,name,timezone,plaid_environment) values ($1,'Home','Etc/GMT+12','sandbox')", [household]);
    await db.query('insert into profiles (id,household_id) values ($1,$3),($2,$3)', [owner, member, household]);
    await db.query("insert into household_members (user_id,household_id,role) values ($1,$3,'owner'),($2,$3,'member')", [owner, member, household]);
    await db.query("insert into plaid_items (id,household_id,owner_user_id,plaid_item_id,plaid_environment) values "
      + "($1,$3,$4,'item-A','sandbox'),($2,$3,$4,'item-B','sandbox')", [item, otherItem, household, owner]);
    await db.query("insert into plaid_item_secrets (item_id,access_token) values ($1,'synthetic-A'),($2,'synthetic-B')", [item, otherItem]);
    await db.query(
      "insert into accounts (id,household_id,owner_user_id,plaid_item_id,plaid_account_id,name,type,currency,is_asset,current_balance_cents,available_balance_cents,limit_cents,visibility,is_hidden,include_in_net_worth,deleted_at) values "
      + "($1,$7,$8,$5,'checking','Checking','depository','USD',true,20500,20000,null,'family',false,true,null),"
      + "($2,$7,$8,$5,'card','Card','credit','CAD',false,-4000,null,50000,'private',true,false,null),"
      + "($3,$7,$8,$5,'archived','Archived','depository','USD',true,2500,null,null,'private',true,false,now()),"
      + "($4,$7,$8,$6,'other','Other connection','depository','USD',true,2900,null,null,'private',false,true,null)",
      [cash, card, archived, untouched, item, otherItem, household, owner],
    );
    await db.query("insert into account_balances (household_id,account_id,date,balance_cents) values ($1,$2,'2025-01-01',20000)", [household, cash]);
    await db.query("insert into transactions (id,household_id,account_id,plaid_transaction_id,date,description,amount_cents) "
      + "values ($1,$2,$3,'synthetic-tx','2025-01-01','Original activity',-120)", [tx, household, cash]);
    await db.query("insert into tags (id,household_id,name) values ($1,$2,'Trips')", [tag, household]);
    await db.query('insert into transaction_tags (household_id,transaction_id,tag_id) values ($1,$2,$3)', [household, tx, tag]);
    for (const name of files.filter((file) => file >= signupHold && (!beforeFamilyHold || file < familyHold))) {
      await db.exec(await readFile(new URL(name, migrations), 'utf8'));
    }
    await run(db, async () => {
      await db.exec('reset request.jwt.claim.sub');
      for (const name of files.filter((file) => file >= familyHold)) {
        await db.exec(await readFile(new URL(name, migrations), 'utf8'));
      }
    });
  } finally {
    await db.close();
  }
}

async function asAccountReader(db, reader, run) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [reader]);
  await db.exec('set role authenticated');
  try { return await run(); } finally {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

const observe = async (db, realtime, atItem = item) =>
  (await rows(db, 'select begin_plaid_balance_observation($1,$2,$3)::text as started', [atItem, household, realtime]))[0].started;
const write = async (db, started, realtime, payload, atItem = item) =>
  (await rows(db, 'select * from apply_plaid_balance_observation($1,$2,$3,$4,$5::jsonb)',
    [atItem, household, started, realtime, JSON.stringify(payload)]))[0];
const writeCovered = async (db, started, payload, atItem = item) =>
  (await rows(db, 'select * from apply_plaid_realtime_balance_observation($1,$2,$3,$4::jsonb)',
    [atItem, household, started, JSON.stringify(payload)]))[0];
const writeCached = async (db, started, payload) =>
  (await rows(db, 'select * from apply_plaid_cached_balance_observation($1,$2,$3,$4::jsonb)',
    [item, household, started, JSON.stringify(payload)]))[0];
const amounts = (db) => rows(db, 'select id,current_balance_cents from accounts order by id');
const quote = (plaid_account_id, current_cents, currency = 'USD', available_cents = null, limit_cents = null) =>
  ({ plaid_account_id, current_cents, currency, available_cents, limit_cents });
const beginDisconnect = async (db, mode, user = owner, atItem = item) =>
  (await rows(db, 'select * from begin_plaid_disconnect($1,$2,$3,$4)', [atItem, household, user, mode]))[0];
const markProvider = (db, claim, atItem = item) => rows(db, 'select record_plaid_disconnect_provider($1,$2,$3,$4)', [atItem, household, owner, claim.attempt_id]);
const finishDisconnect = async (db, claim, atItem = item) =>
  (await rows(db, 'select * from finish_plaid_disconnect($1,$2,$3,$4)', [atItem, household, owner, claim.attempt_id]))[0];

test('production paid balance reservations enforce both UTC monthly limits without affecting cached or Sandbox reads', () => scenario(async (db) => {
  const productionHomes = [id(101), id(102), id(103)];
  const productionItems = [id(111), id(112), id(113), id(114)];
  const homeForItem = [productionHomes[0], ...productionHomes];
  for (const home of productionHomes) {
    await db.query("insert into households (id,name,timezone,plaid_environment) values ($1,'Fixture','Pacific/Kiritimati','production')", [home]);
  }
  for (const [index, bank] of productionItems.entries()) {
    const home = homeForItem[index];
    await db.query(`insert into plaid_items (id,household_id,owner_user_id,plaid_item_id,plaid_environment)
      values ($1,$2,$3,$4,'production')`, [bank, home, owner, `paid-fixture-${index}`]);
    await db.query(`insert into accounts (id,household_id,owner_user_id,plaid_item_id,plaid_account_id,name,type,currency,is_asset)
      values ($1,$2,$3,$4,$5,'Fixture','depository','USD',true)`, [id(121 + index), home, owner, bank, `fixture-${index}`]);
  }
  const reserve = async (index, home = homeForItem[index]) => (await rows(db,
    'select started_at::text, expires_at::text, cached_only from claim_plaid_production_balance($1,$2)', [productionItems[index], home]))[0];
  const cachedOnly = { started_at: null, expires_at: null, cached_only: true };
  const skipped = { started_at: null, expires_at: null, cached_only: false };
  const service = async (run) => {
    await db.exec('set role service_role');
    try { return await run(); } finally { await db.exec('reset role'); }
  };

  await service(async () => {
    assert.deepEqual(await reserve(0), cachedOnly);
    const [legacy] = await rows(db, 'select begin_plaid_balance_observation($1,$2,true) as paid', [productionItems[0], homeForItem[0]]);
    assert.equal(legacy.paid, null);
    const [cached] = await rows(db, 'select begin_plaid_balance_observation($1,$2,false) as observed', [productionItems[0], homeForItem[0]]);
    assert.ok(cached.observed);
    assert.ok(await observe(db, true));
    await assert.rejects(rows(db, 'select * from mintea_plaid_balance.policy'), /permission denied/);
  });
  await asAccountReader(db, owner, () => assert.rejects(reserve(0), /permission denied/));
  await db.exec('update mintea_plaid_balance.policy set enabled = true, service_monthly_limit = 2');
  await service(async () => assert.deepEqual(await reserve(0), cachedOnly));
  await db.exec('update mintea_plaid_balance.policy set household_monthly_limit = 1');
  await db.exec(`set time zone 'Pacific/Kiritimati';
    insert into mintea_plaid_balance.service_usage (month_start, requests)
      values (date_trunc('month', clock_timestamp() at time zone 'UTC') - interval '1 month', 99);`);

  const finalClaimedIndex = await service(async () => {
    assert.deepEqual(await reserve(0, productionHomes[1]), skipped);
    const sameHousehold = await Promise.all([reserve(0), reserve(1)]);
    const claimedIndex = sameHousehold.findIndex((value) => value.started_at !== null);
    assert.ok(claimedIndex >= 0);
    assert.deepEqual(sameHousehold[1 - claimedIndex], cachedOnly);
    const claim = sameHousehold[claimedIndex];
    assert.ok(Date.parse(claim.expires_at) > Date.parse(claim.started_at));
    await db.query('select release_plaid_balance_claim($1,$2,$3)', [productionItems[claimedIndex], productionHomes[0], claim.started_at]);
    assert.deepEqual(await reserve(claimedIndex), cachedOnly);

    const separateHouseholds = await Promise.all([reserve(2), reserve(3)]);
    assert.equal(separateHouseholds.filter((value) => value.started_at !== null).length, 1);
    assert.deepEqual(separateHouseholds.find((value) => value.started_at === null), cachedOnly);
    return 2 + separateHouseholds.findIndex((value) => value.started_at !== null);
  });
  await db.exec('update mintea_plaid_balance.policy set household_monthly_limit = 2, service_monthly_limit = 3');
  await service(async () => assert.deepEqual(await reserve(finalClaimedIndex), skipped));
  assert.deepEqual(await rows(db, `select requests from mintea_plaid_balance.service_usage
    where month_start = date_trunc('month', clock_timestamp() at time zone 'UTC')::date`), [{ requests: 2 }]);
  assert.deepEqual(await rows(db, 'select requests from mintea_plaid_balance.household_usage order by household_id'), [{ requests: 1 }, { requests: 1 }]);
}));

test('late cached replies cannot overwrite fresh balances, and ineligible rows stay intact', () => scenario(async (db) => {
  const cached = await observe(db, false);
  const fresh = await observe(db, true);
  assert.ok(cached && fresh);
  assert.notEqual(cached, fresh);
  assert.equal(await observe(db, true), null);
  assert.deepEqual(await write(db, cached, false, [quote('checking', 1)]), { applied: false, accounts_updated: 0 });
  const batch = [quote('checking', -125, 'USD', -300), quote('card', -100, 'CAD', null, 50000),
    quote('archived', 9999), quote('other', 9999), quote('brand-new', 9999)];
  assert.deepEqual(await write(db, fresh, true, batch), { applied: true, accounts_updated: 2 });
  assert.deepEqual(await write(db, fresh, true, batch), { applied: true, accounts_updated: 2 });
  assert.deepEqual(await write(db, cached, false, [quote('checking', 1)]), { applied: false, accounts_updated: 0 });
  assert.deepEqual(await amounts(db), [
    { id: cash, current_balance_cents: -125 }, { id: card, current_balance_cents: 100 },
    { id: archived, current_balance_cents: 2500 }, { id: untouched, current_balance_cents: 2900 },
  ]);
  const [date] = await rows(db, "select ($1::timestamptz at time zone 'Etc/GMT+12')::date::text as day", [fresh]);
  const written = await rows(db, 'select account_id,balance_cents from account_balances where date = $1 order by account_id', [date.day]);
  assert.deepEqual(written, [{ account_id: cash, balance_cents: -125 }, { account_id: card, balance_cents: 100 }]);
  assert.equal(await observe(db, false), null);
}));

test('balance refresh matches legacy codes without changing the account denomination', () => scenario(async (db) => {
  await db.query("update accounts set currency = 'uSd' where id = $1", [cash]);
  await db.query("update accounts set currency = 'cAd' where id = $1", [card]);

  const original = await observe(db, false);
  assert.deepEqual(await write(db, original, false, [
    quote('checking', -250, 'USD', -310), quote('card', -180, 'cad', null, 60000),
  ]), { applied: true, accounts_updated: 2 });

  const other = await observe(db, false);
  assert.deepEqual(await write(db, other, false, [
    quote('checking', 19_500, 'EUR'), quote('card', 12_000, null, null, 40000),
  ]), { applied: true, accounts_updated: 0 });
  assert.deepEqual(await rows(db,
    'select id, currency, current_balance_cents, available_balance_cents, limit_cents from accounts where id in ($1, $2) order by id',
    [cash, card],
  ), [
    { id: cash, currency: 'uSd', current_balance_cents: -250, available_balance_cents: -310, limit_cents: null },
    { id: card, currency: 'cAd', current_balance_cents: 180, available_balance_cents: null, limit_cents: 60000 },
  ]);
  assert.deepEqual(await rows(db, `
    select account_id, balance_cents from account_balances
    where account_id in ($1, $2) and date = ($3::timestamptz at time zone 'Etc/GMT+12')::date
    order by account_id
  `, [cash, card, original]), [{ account_id: cash, balance_cents: -250 }, { account_id: card, balance_cents: 180 }]);

  await db.exec('grant select, update (currency) on public.accounts to authenticated');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
  await db.exec('set role authenticated');
  try {
    await assert.rejects(db.query("update accounts set currency = 'EUR' where id = $1", [card]), /keeps its original currency/);
    assert.deepEqual(await rows(db, "update accounts set currency = 'CAD' where id = $1 returning currency", [card]), [{ currency: 'CAD' }]);
    await assert.rejects(write(db, original, false, [quote('checking', 42)]), /permission denied/);
  } finally {
    await db.exec('reset role');
  }
}));

test('transaction success and consent repair cannot clear a permanent balance denial', () => scenario(async (db) => {
  const visible = async (reader) => asAccountReader(db, reader, () => rows(db,
    'select status, error_code, error_message from get_visible_bank_connections() where id = $1', [item]));
  const before = await amounts(db);
  const ownerWarning = [{ status: 'error', error_code: 'BALANCE_REFRESH_UNSUPPORTED', error_message: null }];
  const hiddenReason = [{ status: 'error', error_code: null, error_message: null }];
  await db.query("update plaid_items set realtime_balance_error_code = 'ITEM_NOT_SUPPORTED' where id = $1", [item]);
  const result = await rows(db, `select applied from apply_plaid_transaction_sync(
    $1, $2, null, 'weathered', clock_timestamp(), '[]', '[]', '{}')`, [item, household]);
  assert.deepEqual(result, [{ applied: true }]);
  assert.deepEqual(await amounts(db), before);
  assert.deepEqual(await visible(owner), ownerWarning);
  assert.deepEqual(await visible(member), hiddenReason);
  await db.query("update plaid_items set status='revoked', error_code='USER_PERMISSION_REVOKED' where id=$1", [item]);
  assert.equal((await visible(owner))[0].status, 'revoked');
  const lease = id(99);
  const [claim] = await rows(db, 'select * from claim_manual_plaid_refresh($1,$2,$3,$4,true)', [item, household, owner, lease]);
  assert.equal(claim.outcome, 'granted');
  const [{ review }] = await rows(db, `select begin_plaid_permission_review(id,household_id,plaid_item_id,
    plaid_environment::text,'RECONNECT',null,owner_user_id,updated_at,$2) as review from plaid_items where id=$1`, [item, lease]);
  assert.deepEqual(await rows(db, `select finish_plaid_permission_review($1,$2,$3,'verified',null,
    array['checking','card'],true,true) as outcome`, [item, household, review.review_id]), [{ outcome: 'active' }]);
  assert.deepEqual(await visible(owner), ownerWarning);
  await asAccountReader(db, member, async () => {
    await assert.rejects(db.query('update plaid_items set realtime_balance_error_code = null where id=$1', [item]), /permission denied/);
  });
  await db.query('update accounts set deleted_at=clock_timestamp() where id=$1', [cash]);
  assert.deepEqual(await visible(member), []);
  await assert.rejects(db.query("update plaid_items set cached_balance_error_code = 'PROVIDER_TEXT' where id=$1", [item]), /check constraint/);
}));

test('an in-flight balance result survives transaction activity but loses authority on access changes', () => scenario(async (db) => {
  const state = async () => (await rows(db, `select balance_health_started_at::text as pending,
    balance_refresh_claimed_at::text as paid, cached_balance_error_code as warning
    from plaid_items where id = $1`, [item]))[0];
  const deny = async (when) => rows(db, `update plaid_items set cached_balance_error_code='ITEM_NOT_SUPPORTED',
    balance_health_started_at=null where id=$1 and household_id=$2 and balance_observation_started_at=$3
    and balance_health_started_at=$3 and not setup_pending and disconnect_requested_at is null
    and status <> 'revoked' returning id`, [item, household, when]);
  const batch = [quote('checking', 111), quote('card', 222, 'CAD')];
  const stale = await observe(db, false);
  const current = await observe(db, false);
  assert.deepEqual(await deny(stale), []);
  assert.deepEqual(await rows(db, `select applied from apply_plaid_transaction_sync(
    $1, $2, null, 'newer-cursor', clock_timestamp(), '[]', '[]', '{}')`, [item, household]), [{ applied: true }]);
  assert.equal((await state()).pending, current);
  assert.deepEqual(await deny(current), [{ id: item }]);
  assert.deepEqual(await deny(current), []);
  assert.deepEqual(await write(db, current, false, batch), { applied: false, accounts_updated: 0 });
  assert.equal((await state()).warning, 'ITEM_NOT_SUPPORTED');

  const complete = await observe(db, false);
  assert.deepEqual(await write(db, complete, false, batch), { applied: true, accounts_updated: 2 });
  assert.deepEqual(await deny(complete), []);
  assert.equal((await state()).warning, null);
  const before = await amounts(db);
  const paid = await observe(db, true);
  assert.equal((await state()).pending, paid);
  await db.query("update plaid_items set balance_health_started_at = null, status='good' where id=$1", [item]);
  assert.equal((await state()).paid, paid);
  assert.equal(await observe(db, true), null);
  assert.deepEqual(await write(db, paid, true, [quote('checking', 999)]), { applied: false, accounts_updated: 0 });
  assert.deepEqual(await amounts(db), before);
}));

test('access repair retires every outstanding cached observation even after a new request', () => scenario(async (db) => {
  const old = await observe(db, false);
  const recent = await observe(db, false);
  assert.ok(old && recent && old !== recent);
  const before = await amounts(db);
  const history = () => rows(db, 'select date::text, balance_cents from account_balances where account_id=$1 order by date', [cash]);
  const prior = await history();
  const skipped = { applied: false, accounts_updated: 0 };
  const stale = [quote('checking', 5)];
  await db.query("update plaid_items set status='good', balance_health_started_at=null where id=$1", [item]);
  for (const started of [old, recent]) assert.deepEqual(await write(db, started, false, stale), skipped);
  const fresh = await observe(db, false);
  const newer = await observe(db, false);
  for (const started of [old, recent]) assert.deepEqual(await write(db, started, false, stale), skipped);
  assert.deepEqual(await amounts(db), before);
  assert.deepEqual(await history(), prior);
  // Two observations from the new window can still finish in issue order.
  assert.deepEqual(await write(db, fresh, false, [quote('checking', 701)]), { applied: true, accounts_updated: 1 });
  assert.deepEqual(await write(db, newer, false, [quote('checking', 702)]), { applied: true, accounts_updated: 1 });
  assert.equal((await amounts(db))[0].current_balance_cents, 702);
  assert.deepEqual(await write(db, newer, false, stale), { applied: true, accounts_updated: 1 });
  assert.equal((await amounts(db))[0].current_balance_cents, 702);
}));

test('only a complete current observation clears the warning for its own endpoint', () => scenario(async (db) => {
  const warnings = async () => (await rows(db, `select cached_balance_error_code as cached, realtime_balance_error_code as paid
    from plaid_items where id=$1`, [item]))[0];
  const both = { cached: 'ITEM_NOT_SUPPORTED', paid: 'INSTITUTION_NO_LONGER_SUPPORTED' };
  await db.query('update plaid_items set cached_balance_error_code=$2, realtime_balance_error_code=$3 where id=$1',
    [item, both.cached, both.paid]);
  const batch = [quote('checking', 0), quote('card', 100, 'CAD')];
  const stale = await observe(db, false);
  const latest = await observe(db, false);
  assert.deepEqual(await write(db, stale, false, batch), { applied: true, accounts_updated: 2 });
  assert.deepEqual(await warnings(), both);
  assert.deepEqual(await write(db, latest, false, batch.slice(0, 1)), { applied: true, accounts_updated: 1 });
  assert.deepEqual(await write(db, latest, false, batch), { applied: true, accounts_updated: 1 });
  assert.deepEqual(await warnings(), both);
  await write(db, await observe(db, false), false, batch);
  assert.deepEqual(await warnings(), { ...both, cached: null });
  await writeCovered(db, await observe(db, true), batch);
  assert.deepEqual(await warnings(), { paid: null, cached: null });
  assert.deepEqual(await asAccountReader(db, owner, () => rows(db,
    'select status, error_code from get_visible_bank_connections() where id=$1', [item])), [{ status: 'good', error_code: null }]);
}));

test('paid coverage includes an unsaved hidden account and retains the receipt after removal', () => scenario(async (db) => {
  const fresh = await observe(db, true);
  const batch = [quote('checking', 0), quote('card', 1200, 'USD'), quote('archived', 3000),
    quote('other', 4000), quote('new-provider-account', 5000)];
  const receipt = { applied: true, accounts_updated: 1, accounts_expected: 2 };
  assert.deepEqual(await writeCovered(db, fresh, batch), receipt);
  assert.deepEqual(await amounts(db), [
    { id: cash, current_balance_cents: 0 }, { id: card, current_balance_cents: -4000 },
    { id: archived, current_balance_cents: 2500 }, { id: untouched, current_balance_cents: 2900 },
  ]);
  assert.deepEqual(await rows(db, `
    select account_id, balance_cents, balance_currency from account_balances
    where date = ($1::timestamptz at time zone 'Etc/GMT+12')::date
  `, [fresh]), [{ account_id: cash, balance_cents: 0, balance_currency: 'USD' }]);

  await asAccountReader(db, owner, async () => {
    await assert.rejects(writeCovered(db, fresh, batch), /permission denied/);
    assert.deepEqual(await rows(db, 'select remove_plaid_account($1,$2) as outcome', [card, item]), [{ outcome: 'removed' }]);
  });
  assert.deepEqual(await writeCovered(db, fresh, [quote('checking', 90_000)]), receipt);
  assert.deepEqual(await write(db, fresh, true, batch), { applied: true, accounts_updated: 1 });
  assert.equal((await amounts(db))[0].current_balance_cents, 0);
  assert.equal(await observe(db, true), null);
}));

test('Production coverage retains live evidence and only reports recovery from complete current cached observations', () => scenario(async (db) => {
  const visible = (reader, rpc) => asAccountReader(db, reader, () => rows(db,
    `select status, error_code from ${rpc}() where id=$1`, [item]));
  const readers = ['get_visible_bank_connections', 'get_visible_bank_connections_with_environment'];
  const complete = [quote('checking', 0), quote('card', 100, 'CAD')];
  const full = { applied: true, accounts_updated: 2, accounts_expected: 2, cached_unsupported: false };
  await db.query(`update plaid_items set plaid_environment='production', realtime_balance_error_code='ITEM_NOT_SUPPORTED' where id=$1`, [item]);
  for (const rpc of readers) assert.deepEqual(await visible(owner, rpc), [{ status: 'good', error_code: null }]);

  const noDenial = await observe(db, false);
  // The webhook uses the established generic write, while a foreground
  // refresh can read the same receipt and its account coverage.
  assert.deepEqual(await write(db, noDenial, false, [quote('checking', 0), quote('card', 100, 'USD'), quote('archived', 500)]),
    { applied: true, accounts_updated: 1 });
  assert.deepEqual(await writeCached(db, noDenial, complete), { ...full, accounts_updated: 1 });
  assert.equal((await amounts(db)).find(({ id }) => id === card).current_balance_cents, -4000);
  for (const rpc of readers) {
    assert.deepEqual(await visible(owner, rpc), [{ status: 'good', error_code: 'BALANCE_REFRESH_INCOMPLETE' }]);
    assert.deepEqual(await visible(member, rpc), [{ status: 'good', error_code: 'BANK_UPDATES_INCOMPLETE' }]);
  }
  await asAccountReader(db, member, async () => {
    assert.deepEqual(await rows(db, 'select cached_balance_incomplete from plaid_items'), []);
  });
  await asAccountReader(db, owner, () => assert.rejects(
    rows(db, 'update plaid_items set cached_balance_incomplete=false where id=$1', [item]), /permission denied/));
  const changeVisibility = (visibility, accountId = cash) => asAccountReader(db, owner, async () => {
    const [review] = await rows(db,
      'select audience_key, visibility, updated_at::text from preview_family_account_visibility($1,$2::uuid[])',
      [household, [accountId]]);
    await rows(db, 'select * from apply_family_account_visibility($1,$2,$3::jsonb)', [
      household, review.audience_key, JSON.stringify([{
        account_id: accountId, expected_visibility: review.visibility, expected_updated_at: review.updated_at, visibility,
      }]),
    ]);
  });
  await assert.rejects(changeVisibility('family', card), { code: '42501', message: /sharing is paused/i });
  // Test removing the share, then roll back to the existing shared account for the remaining balance checks.
  await db.exec('begin');
  try {
    await changeVisibility('private');
    for (const rpc of readers) assert.deepEqual(await visible(member, rpc), []);
  } finally {
    await db.exec('rollback');
  }

  await db.query("update plaid_items set status='login_required', error_code='ITEM_LOGIN_REQUIRED' where id=$1", [item]);
  assert.deepEqual(await visible(owner, readers[0]), [{ status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED' }]);
  await db.query("update plaid_items set status='good', error_code=null where id=$1", [item]);
  await db.query("update plaid_items set cached_balance_error_code='INSTITUTION_NO_LONGER_SUPPORTED' where id=$1", [item]);
  for (const rpc of readers) {
    assert.deepEqual(await visible(owner, rpc), [{ status: 'error', error_code: 'BALANCE_REFRESH_UNSUPPORTED' }]);
    assert.deepEqual(await visible(member, rpc), [{ status: 'error', error_code: null }]);
  }
  const older = await observe(db, false);
  const latest = await observe(db, false);
  assert.deepEqual(await writeCached(db, older, complete), { ...full, cached_unsupported: true });
  assert.deepEqual(await writeCached(db, latest, [quote('checking', null)]),
    { ...full, accounts_updated: 0, cached_unsupported: true });
  const repaired = await observe(db, false);
  await asAccountReader(db, owner, () => assert.rejects(writeCached(db, repaired, complete), /permission denied/));
  await db.exec('set role service_role');
  try { assert.deepEqual(await writeCached(db, repaired, complete), full); } finally { await db.exec('reset role'); }
  for (const rpc of readers) assert.deepEqual(await visible(owner, rpc), [{ status: 'good', error_code: null }]);
  assert.deepEqual(await rows(db, 'select realtime_balance_error_code, last_balance_refreshed_at from plaid_items where id=$1', [item]),
    [{ realtime_balance_error_code: 'ITEM_NOT_SUPPORTED', last_balance_refreshed_at: null }]);

  const oldComplete = await observe(db, false);
  const empty = await observe(db, false);
  assert.deepEqual(await write(db, empty, false, []), { applied: true, accounts_updated: 0 });
  assert.deepEqual(await writeCached(db, oldComplete, complete),
    { applied: false, accounts_updated: 0, accounts_expected: null, cached_unsupported: null });
  assert.deepEqual(await visible(owner, readers[0]), [{ status: 'good', error_code: 'BALANCE_REFRESH_INCOMPLETE' }]);

  // A separately granted live result uses different health evidence.
  await db.exec('update mintea_plaid_balance.policy set enabled=true, household_monthly_limit=1, service_monthly_limit=1');
  const [live] = await rows(db, 'select started_at::text from claim_plaid_production_balance($1,$2)', [item, household]);
  assert.ok(live.started_at);
  assert.deepEqual(await writeCovered(db, live.started_at, complete),
    { applied: true, accounts_updated: 2, accounts_expected: 2 });
  assert.deepEqual(await visible(owner, readers[0]), [{ status: 'good', error_code: 'BALANCE_REFRESH_INCOMPLETE' }]);
}));

test('a removal before the save is excluded from paid coverage', () => scenario(async (db) => {
  const fresh = await observe(db, true);
  await asAccountReader(db, owner, async () => {
    assert.deepEqual(await rows(db, 'select remove_plaid_account($1,$2) as outcome', [card, item]), [{ outcome: 'removed' }]);
  });
  await db.exec('set role service_role');
  try {
    assert.deepEqual(await writeCovered(db, fresh, [quote('checking', -25), quote('card', 10_000, 'CAD')]),
      { applied: true, accounts_updated: 1, accounts_expected: 1 });
  } finally {
    await db.exec('reset role');
  }
  assert.equal((await amounts(db))[1].current_balance_cents, -4000);
}));

test('paid coverage distinguishes zero usable balances from zero eligible accounts and retains the cooldown', () => scenario(async (db) => {
  const first = await observe(db, true);
  const empty = { applied: true, accounts_updated: 0, accounts_expected: 2 };
  assert.deepEqual(await writeCovered(db, first, [quote('checking', null)]), empty);
  assert.deepEqual(await writeCovered(db, first, []), empty);
  assert.deepEqual(await rows(db, 'select last_balance_refreshed_at from plaid_items where id = $1', [item]),
    [{ last_balance_refreshed_at: null }]);
  assert.equal(await observe(db, true), null);
  assert.equal(await observe(db, false), null);

  const second = await observe(db, true, otherItem);
  await db.query('update accounts set plaid_account_id = null where id = $1', [untouched]);
  const noAccounts = { applied: true, accounts_updated: 0, accounts_expected: 0 };
  assert.deepEqual(await writeCovered(db, second, [quote('other', 9900)], otherItem), noAccounts);
  assert.deepEqual(await writeCovered(db, second, [], otherItem), noAccounts);
  assert.equal((await amounts(db))[3].current_balance_cents, 2900);
  assert.equal(await observe(db, true, otherItem), null);
}));

test('balance request order survives equal or slightly regressed clocks without replaying the wrong result', () => scenario(async (db) => {
  // Make the previous issue time briefly later than the database clock.
  // This deterministically exercises the same branch as equal clock ticks.
  const [prior] = await rows(db, `update plaid_items
    set balance_observation_started_at = clock_timestamp() + interval '500 milliseconds'
    where id = $1 returning balance_observation_started_at::text as issued`, [item]);
  const first = await observe(db, false);
  const second = await observe(db, false);
  const fresh = await observe(db, true);
  const [order] = await rows(db, `select $1::timestamptz < $2::timestamptz and
    $2::timestamptz < $3::timestamptz and $3::timestamptz < $4::timestamptz as ordered`,
    [prior.issued, first, second, fresh]);
  assert.equal(order.ordered, true);
  const keep = { applied: true, accounts_updated: 1 };
  const skip = { applied: false, accounts_updated: 0 };
  assert.deepEqual(await write(db, fresh, true, [quote('checking', 999)]), keep);
  assert.deepEqual(await write(db, fresh, false, [quote('checking', 1)]), skip);
  assert.deepEqual(await write(db, fresh, true, [quote('checking', 999)]), keep);
  assert.deepEqual(await write(db, second, false, [quote('checking', 3)]), skip);
  assert.equal((await amounts(db))[0].current_balance_cents, 999);
  await assert.rejects(write(db, '2999-01-01', false, []), /Invalid balance observation/);
  assert.equal(await observe(db, true), null);
}));

test('failed snapshots roll back the batch and keep the billable claim for a response retry', () => scenario(async (db) => {
  const started = await observe(db, true);
  await db.exec("create function reject_synthetic_balance() returns trigger language plpgsql as $$ begin "
    + "if new.balance_cents = -999 then raise exception 'Synthetic snapshot failure'; end if; return new; end $$;"
    + 'create trigger reject_synthetic_balance before insert or update on account_balances for each row execute function reject_synthetic_balance()');
  await assert.rejects(write(db, started, true, [quote('checking', 1), quote('card', 999, 'CAD')]), /Synthetic snapshot failure/);
  assert.equal((await amounts(db))[0].current_balance_cents, 20500);
  assert.deepEqual(await rows(db, 'select last_balance_refreshed_at from plaid_items where id = $1', [item]), [{ last_balance_refreshed_at: null }]);
  assert.equal(await observe(db, true), null);

  assert.deepEqual(await write(db, started, true, [quote('checking', null), quote('card', 990, 'USD')]), { applied: true, accounts_updated: 0 });
  assert.equal((await amounts(db))[1].current_balance_cents, -4000);
  assert.deepEqual(await rows(db, 'select last_balance_refreshed_at from plaid_items where id = $1', [item]), [{ last_balance_refreshed_at: null }]);

  const rejected = await observe(db, true, otherItem);
  await rows(db, 'select release_plaid_balance_claim($1,$2,$3)', [otherItem, household, rejected]);
  assert.ok(await observe(db, true, otherItem));
}));

test('keep disconnect resumes after local failure without requesting provider removal again', () => scenario(async (db) => {
  await assert.rejects(beginDisconnect(db, 'keep', member), /Connection not found/);
  const beforeDisconnect = await observe(db, false);
  const first = await beginDisconnect(db, 'keep');
  assert.equal(first.state, 'provider');
  assert.equal(first.access_token, 'synthetic-A');
  assert.equal(first.environment, 'sandbox');
  assert.equal((await beginDisconnect(db, 'keep')).state, 'busy');
  await db.exec('set role authenticated');
  try {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
    assert.deepEqual(await rows(db, 'select * from get_plaid_disconnect_progress()'), [{ item_id: item, mode: 'keep' }]);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [member]);
    assert.deepEqual(await rows(db, 'select * from get_plaid_disconnect_progress()'), []);
  } finally {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }

  assert.equal(await observe(db, true), null);
  assert.deepEqual(await write(db, beforeDisconnect, false, [quote('checking', 1)]), { applied: false, accounts_updated: 0 });
  await assert.rejects(rows(db, "select * from apply_plaid_transaction_sync($1,$2,null,'after',now(),'[]','[]','{}')", [item, household]),
    /disconnecting/);
  assert.equal((await rows(db, 'select transactions_cursor from plaid_items where id = $1', [item]))[0].transactions_cursor, null);
  await assert.rejects(finishDisconnect(db, first), /disconnection is still pending/);

  await markProvider(db, first);
  assert.deepEqual(await rows(db, "select provider_confirmed from mintea_plaid_escrow.removed_items where item_digest = sha256(convert_to('item-A','UTF8'))"),
    [{ provider_confirmed: true }]);
  await db.exec("create function reject_disconnect_snapshot() returns trigger language plpgsql as $$ begin "
    + "raise exception 'Synthetic disconnect snapshot failure'; end $$;"
    + 'create trigger reject_disconnect_snapshot before insert on account_balances for each row execute function reject_disconnect_snapshot()');
  await assert.rejects(finishDisconnect(db, first), /Synthetic disconnect snapshot failure/);
  assert.equal((await rows(db, 'select is_manual from accounts where id = $1', [cash]))[0].is_manual, false);
  assert.equal((await rows(db, 'select item_id from plaid_item_secrets where item_id = $1', [item])).length, 1);
  await db.exec('drop trigger reject_disconnect_snapshot on account_balances');
  await rows(db, 'select release_plaid_disconnect_attempt($1,$2,$3,$4)', [item, household, owner, first.attempt_id]);
  assert.equal((await beginDisconnect(db, 'remove')).state, 'different_mode');
  const retry = await beginDisconnect(db, 'keep');
  assert.equal(retry.state, 'ready');
  assert.equal(retry.access_token, null);
  assert.deepEqual(await finishDisconnect(db, retry), { mode: 'keep', accounts_kept: 2, accounts_removed: 0 });
  assert.equal((await beginDisconnect(db, 'keep')).state, 'completed');
  assert.equal((await beginDisconnect(db, 'remove')).mode, 'keep');
  await assert.rejects(rows(db, "insert into plaid_items (household_id,owner_user_id,plaid_item_id,plaid_environment) values ($1,$2,'item-A','sandbox')",
    [household, owner]), /requires reconciliation/);

  assert.deepEqual(await rows(db, 'select is_manual,plaid_item_id,plaid_account_id,available_balance_cents,visibility,include_in_net_worth from accounts where id = $1', [cash]), [
    { is_manual: true, plaid_item_id: null, plaid_account_id: null, available_balance_cents: null, visibility: 'family', include_in_net_worth: true },
  ]);
  assert.equal((await rows(db, 'select is_hidden from accounts where id = $1', [card]))[0].is_hidden, true);
  assert.equal((await rows(db, 'select count(*)::int as n from account_balances where account_id = $1', [cash]))[0].n, 2);
  assert.deepEqual(await rows(db, 'select transaction_id,tag_id from transaction_tags where transaction_id = $1', [tx]), [{ transaction_id: tx, tag_id: tag }]);
  assert.deepEqual(await rows(db, 'select id from plaid_items'), [{ id: otherItem }]);
  assert.deepEqual(await rows(db, 'select item_id from plaid_item_secrets'), [{ item_id: otherItem }]);
  assert.equal((await rows(db, 'select deleted_at is not null as removed from accounts where id = $1', [archived]))[0].removed, true);
  await asAccountReader(db, member, async () => {
    assert.deepEqual(await rows(db, 'select id from accounts where id=$1', [cash]), [{ id: cash }]);
    assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1', [cash]), [{ id: tx }]);
    assert.equal((await rows(db, 'select account_id from account_balances where account_id=$1', [cash])).length, 2);
    assert.deepEqual(await rows(db, 'select id from get_visible_bank_connections()'), []);
  });
}));

test('explicit archive detaches accounts and removes their chart contribution while retaining records', () => scenario(async (db) => {
  await asAccountReader(db, member, async () => {
    assert.deepEqual(await rows(db, 'select id from accounts where id=$1', [cash]), [{ id: cash }]);
    assert.deepEqual(await rows(db, 'select id from get_visible_bank_connections()'), [{ id: item }]);
  });
  const removing = await beginDisconnect(db, 'remove');
  await markProvider(db, removing);
  assert.deepEqual(await finishDisconnect(db, removing), { mode: 'remove', accounts_kept: 0, accounts_removed: 2 });
  const active = await rows(db, 'select id from accounts where deleted_at is null');
  assert.deepEqual(active, [{ id: untouched }]);
  assert.deepEqual(await rows(db, 'select id, account_id from transactions'), [{ id: tx, account_id: cash }]);
  assert.equal((await rows(db, 'select count(*)::int as n from account_balances where account_id = $1', [cash]))[0].n, 1);

  await asAccountReader(db, member, async () => {
    assert.deepEqual(await rows(db, 'select id,current_balance_cents from accounts where id=$1', [cash]), []);
    assert.deepEqual(await rows(db, "update accounts set name='Former reader name' where id=$1 returning id", [cash]), []);
    assert.deepEqual(await rows(db, 'select id from transactions where account_id=$1', [cash]), []);
    assert.deepEqual(await rows(db, 'select id from account_balances where account_id=$1', [cash]), []);
    assert.deepEqual(await rows(db, 'select id from get_visible_bank_connections()'), []);
  });

  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
  await db.exec('set role authenticated');
  try {
    assert.deepEqual(await rows(db, 'select id,limit_cents from accounts where id in ($1,$2)', [cash,card]), []);
    await assert.rejects(rows(db, 'select * from plaid_disconnect_receipts'), /permission denied/);
    await assert.rejects(beginDisconnect(db, 'keep'), /permission denied/);
    assert.deepEqual(await rows(db, 'select id from transactions'), []);
  } finally {
    await db.exec('reset role');
  }
}));

test('initial Link receipt rejects unrelated household access and resumes one partial setup', () => scenario(async (db, upgrade) => {
  const digest = 'a'.repeat(64);
  await rows(db, "insert into auth.mfa_factors values ($1,'verified')", [owner]);
  const start = async (target = household, environment = 'sandbox', aal = 'aal2') =>
    (await rows(db, 'select * from begin_plaid_exchange($1,$2,$3,$4,$5,$6)', [owner, target, digest, environment, login, aal]))[0];
  await assert.rejects(start(), /verify the bank connection scope/);
  await rows(db, "update auth.sessions set aal = 'aal2' where id = $1", [login]);
  await assert.rejects(start(household, 'sandbox', 'aal1'), /verify the bank connection scope/);
  await assert.rejects(start(otherItem), /verify the bank connection scope/);
  await assert.rejects(start(household, 'production'), /verify the bank connection scope/);
  const claim = await start();
  assert.equal(claim.phase, 'exchange');
  assert.equal((await start()).phase, 'busy');
  await assert.rejects(rows(db, "insert into account_deletion_requests (user_id,household_id,outcome) values ($1,$2,'left-household')", [owner, household]), /bank connection is still being set up/);

  const staging = [owner, digest, claim.claim_id, 'synthetic-new-item', 'synthetic-new-token'];
  assert.deepEqual(await rows(db, 'select stage_plaid_exchange($1,$2,$3,$4,$5) as staged', staging), [{ staged: true }]);
  assert.deepEqual(await rows(db, 'select stage_plaid_exchange($1,$2,$3,$4,$5) as staged', staging), [{ staged: true }]);
  const [attached] = await rows(db, 'select * from attach_plaid_exchange($1,$2,$3,$4,$5,$6,$7,null)',
    [owner, household, 'sandbox', login, 'aal2', digest, claim.claim_id]);
  assert.equal(attached.phase, 'saved');
  assert.ok(attached.saved_item_id);
  assert.deepEqual(await rows(db, 'select provider_access_token from plaid_exchange_requests where token_fingerprint = $1', [digest]), [{ provider_access_token: null }]);
  assert.deepEqual(await start(), { phase: 'resume', claim_id: claim.claim_id });
  assert.deepEqual(await rows(db, 'select access_token from plaid_item_secrets where item_id = $1', [attached.saved_item_id]), [{ access_token: 'synthetic-new-token' }]);
  await rows(db, 'delete from auth.sessions where id = $1', [login]);
  await assert.rejects(rows(db, 'select * from attach_plaid_exchange($1,$2,$3,$4,$5,$6,$7,null)',
    [owner, household, 'sandbox', login, 'aal2', digest, claim.claim_id]), /verify the bank connection scope/);

  const first = { plaid_account_id: 'initial-checking', name: 'Initial checking', type: 'depository', currency: 'USD',
    current_balance_cents: 12005, is_asset: true, display_order: 0 };
  const second = { plaid_account_id: 'initial-card', name: 'Initial card', type: 'credit', currency: 'USD',
    current_balance_cents: null, is_asset: false, display_order: 1 };
  const finish = async (accounts) => (await rows(db, `select * from finish_plaid_setup($1,$2,$3,$4::jsonb,null,$5,null,
    (select updated_at from plaid_items where id=$1))`,
    [attached.saved_item_id, household, owner, JSON.stringify(accounts), 'Fixture Bank']))[0];

  await db.exec("create function reject_initial_snapshot() returns trigger language plpgsql as $$ begin "
    + "raise exception 'Synthetic initial snapshot failure'; end $$;"
    + 'create trigger reject_initial_snapshot before insert on account_balances for each row execute function reject_initial_snapshot()');
  await assert.rejects(finish([first, second]), /Synthetic initial snapshot failure/);
  assert.deepEqual(await rows(db, 'select id from accounts where plaid_item_id = $1', [attached.saved_item_id]), []);
  await db.exec('drop trigger reject_initial_snapshot on account_balances');

  assert.deepEqual(await finish([first, second]), {
    accounts_linked: 1, accounts_imported: 1, setup_pending: true, institution_name: 'Fixture Bank',
  });
  await assert.rejects(observe(db, true, attached.saved_item_id), /setup is still pending/);
  await assert.rejects(rows(db, "select * from apply_plaid_transaction_sync($1,$2,null,'after',now(),'[]','[]','{}')",
    [attached.saved_item_id, household]), /setup is still pending/);

  const [known] = await rows(db, "select id,visibility,current_balance_cents from accounts where plaid_account_id = 'initial-checking'");
  assert.equal(known.visibility, 'private');
  assert.equal(known.current_balance_cents, 12005);
  assert.deepEqual(await rows(db, 'select balance_currency from account_balances where account_id = $1', [known.id]),
    [{ balance_currency: 'USD' }]);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
  await db.query("update accounts set visibility = 'family', current_balance_cents = 12500 where id = $1", [known.id]);
  // The account was shared before the hold while its existing connection was still being set up.
  await upgrade();
  // A repaired login may project a good Item before setup can import all accounts.
  await db.query("update plaid_items set status='good',error_code=null where id=$1", [attached.saved_item_id]);
  const pendingStatus = async (reader) => asAccountReader(db, reader, () => rows(db,
    'select status,error_code,error_message from get_visible_bank_connections() where id=$1', [attached.saved_item_id]));
  assert.deepEqual(await pendingStatus(owner), [{ status: 'error', error_code: 'INITIAL_SETUP_PENDING', error_message: null }]);
  assert.deepEqual(await pendingStatus(member), [{ status: 'error', error_code: null, error_message: null }]);
  assert.deepEqual(await finish([first, { ...second, current_balance_cents: -2500 }]), {
    accounts_linked: 2, accounts_imported: 1, setup_pending: false, institution_name: 'Fixture Bank',
  });
  assert.deepEqual(await pendingStatus(owner), [{ status: 'good', error_code: null, error_message: null }]);
  assert.equal((await rows(db, 'select current_balance_cents from accounts where id = $1', [known.id]))[0].current_balance_cents, 12500);
  assert.equal((await rows(db, 'select visibility from accounts where id = $1', [known.id]))[0].visibility, 'family');
  assert.equal((await rows(db, 'select count(*)::int as n from account_balances where account_id = $1', [known.id]))[0].n, 1);
  assert.equal((await finish([first])).accounts_imported, 0);
}, { beforeFamilyHold: true }));

test('complete setup clears only a current setup-specific coverage rejection', () => scenario(async (db) => {
  const setupCode = 'SETUP_ACCOUNTS_UNSUPPORTED';
  const account = { plaid_account_id: 'recovered-checking', name: 'Recovered checking', type: 'depository', currency: 'USD',
    current_balance_cents: 12005, is_asset: true, display_order: 0 };
  const message = 'Fixture connection detail';
  const pendingItem = async (index, status, errorCode, disconnecting = false) => {
    const itemId = id(index);
    await db.query(`insert into plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_environment,
      setup_pending, status, error_code, error_message, disconnect_requested_at)
      values ($1,$2,$3,$4,'sandbox',true,$5,$6,$7,case when $8 then clock_timestamp() end)`,
    [itemId, household, owner, `fixture-setup-recovery-${index}`, status, errorCode, message, disconnecting]);
    return itemId;
  };
  const health = async (itemId) => (await rows(db,
    'select setup_pending, status, error_code, error_message from plaid_items where id = $1', [itemId]))[0];
  const revision = async (itemId) => (await rows(db,
    'select updated_at::text as version from plaid_items where id=$1', [itemId]))[0].version;
  const finish = async (itemId, accounts, reader = owner, expected) => (await rows(db,
    'select * from finish_plaid_setup($1,$2,$3,$4::jsonb,null,null,null,$5)',
    [itemId, household, reader, JSON.stringify(accounts), expected === undefined ? await revision(itemId) : expected]))[0];

  // Even a repeated denial with the same code advances the saved Item.
  const delayed = await pendingItem(107, 'error', setupCode);
  const issued = await revision(delayed);
  await db.query('update plaid_items set error_code=$2 where id=$1', [delayed, setupCode]);
  assert.notEqual(await revision(delayed), issued);
  for (const stale of [issued, null]) {
    await assert.rejects(finish(delayed, [account], owner, stale), { code: 'MTS03' });
    assert.deepEqual(await health(delayed), {
      setup_pending: true, status: 'error', error_code: setupCode, error_message: message,
    });
    assert.deepEqual(await rows(db, 'select id from accounts where plaid_item_id=$1', [delayed]), []);
  }
  assert.equal((await finish(delayed, [account])).accounts_imported, 1);
  assert.equal((await finish(delayed, [account], owner, issued)).accounts_imported, 0);
  assert.deepEqual(await health(delayed), { setup_pending: false, status: 'good', error_code: null, error_message: null });
  assert.equal((await rows(db, `select count(*)::int as n from account_balances b
    join accounts a on a.id=b.account_id where a.plaid_item_id=$1`, [delayed]))[0].n, 1);

  const recovering = await pendingItem(101, 'error', setupCode);
  const unavailable = { ...account, plaid_account_id: 'recovered-card', current_balance_cents: null };
  await assert.rejects(finish(recovering, [account], member), /Connection unavailable for setup/);
  assert.equal((await finish(recovering, [account, unavailable])).setup_pending, true);
  assert.deepEqual(await health(recovering), {
    setup_pending: true, status: 'error', error_code: setupCode, error_message: message,
  });
  const complete = [account, { ...unavailable, current_balance_cents: 2500 }];
  assert.equal((await finish(recovering, complete)).setup_pending, false);
  assert.deepEqual(await health(recovering), { setup_pending: false, status: 'good', error_code: null, error_message: null });
  assert.equal((await finish(recovering, complete)).accounts_imported, 0);

  const requiresLogin = await pendingItem(103, 'login_required', 'ITEM_LOGIN_REQUIRED');
  await assert.rejects(finish(requiresLogin, [account]), { code: 'MPC01' });
  assert.deepEqual(await health(requiresLogin), {
    setup_pending: true, status: 'login_required', error_code: 'ITEM_LOGIN_REQUIRED', error_message: message,
  });
  assert.deepEqual(await rows(db, 'select id from accounts where plaid_item_id = $1', [requiresLogin]), []);

  for (const [index, status, code] of [
    [102, 'error', 'INSTITUTION_NO_LONGER_SUPPORTED'],
    [104, 'pending_expiration', setupCode],
  ]) {
    const unrelated = await pendingItem(index, status, code);
    assert.equal((await finish(unrelated, [account])).setup_pending, false);
    assert.deepEqual(await health(unrelated), {
      setup_pending: false, status, error_code: code, error_message: message,
    });
  }

  for (const [index, status, code, disconnecting] of [
    [105, 'revoked', 'USER_PERMISSION_REVOKED', false],
    [106, 'error', setupCode, true],
  ]) {
    const blocked = await pendingItem(index, status, code, disconnecting);
    await assert.rejects(finish(blocked, [account]), /Connection unavailable for setup/);
    assert.deepEqual(await health(blocked), {
      setup_pending: true, status, error_code: code, error_message: message,
    });
    assert.deepEqual(await rows(db, 'select id from accounts where plaid_item_id = $1', [blocked]), []);
  }
}));

test('single account removal rechecks ownership and the last active account under the connection lock', () => scenario(async (db) => {
  async function asUser(user, run) {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
    await db.exec('set role authenticated');
    try { return await run(); } finally { await db.exec('reset role'); }
  }
  const removeOne = (account, connection = item) =>
    rows(db, 'select remove_plaid_account($1,$2) as outcome', [account, connection]);
  const disconnectLast = async (account) => (await rows(db,
    'select * from begin_guarded_plaid_disconnect($1,$2,$3,$4,$5)', [item, household, owner, 'keep', account]))[0];

  await asUser(member, () => assert.rejects(removeOne(cash), /Account not found/));
  await asUser(owner, async () => {
    await assert.rejects(removeOne(cash, otherItem), /account changed/);
    await assert.rejects(rows(db, 'update accounts set deleted_at = now() where id = $1', [cash]), /account editor/);
  });
  await assert.rejects(disconnectLast(card), /no longer has just the reviewed account/);
  assert.deepEqual(await rows(db, 'select disconnect_requested_at from plaid_items where id = $1', [item]), [{ disconnect_requested_at: null }]);
  assert.deepEqual(await rows(db, 'select access_token from plaid_item_secrets where item_id = $1', [item]), [{ access_token: 'synthetic-A' }]);

  await asUser(owner, async () => {
    assert.deepEqual(await removeOne(cash), [{ outcome: 'removed' }]);
    assert.deepEqual(await removeOne(cash), [{ outcome: 'removed' }]);
    assert.deepEqual(await removeOne(card), [{ outcome: 'requires-disconnect' }]);
    await assert.rejects(rows(db, 'select soft_delete_account($1)', [card]), /last active account/);
  });
  const [kept] = await rows(db, 'select deleted_at from accounts where id = $1', [card]);
  assert.equal(kept.deleted_at, null);
  await asUser(member, async () => {
    assert.deepEqual(await rows(db, 'select id,current_balance_cents from accounts where id=$1', [cash]), []);
    assert.deepEqual(await rows(db, 'select id from get_visible_bank_connections()'), []);
  });

  const addedLater = id(12);
  await db.query("insert into accounts (id,household_id,owner_user_id,plaid_item_id,plaid_account_id,name,type) "
    + "values ($1,$2,$3,$4,'later','Added later','depository')", [addedLater, household, owner, item]);
  await assert.rejects(disconnectLast(card), /no longer has just the reviewed account/);
  await asUser(owner, () => removeOne(addedLater));
  const confirmed = await disconnectLast(card);
  assert.equal(confirmed.state, 'provider');
  await markProvider(db, confirmed);
  assert.deepEqual(await finishDisconnect(db, confirmed), { mode: 'keep', accounts_kept: 1, accounts_removed: 0 });
  assert.deepEqual(await rows(db, 'select is_manual, plaid_item_id from accounts where id = $1', [card]), [{ is_manual: true, plaid_item_id: null }]);
  const archivedRow = (await rows(db, 'select deleted_at is not null as removed from accounts where id = $1', [cash]))[0];
  assert.equal(archivedRow.removed, true);
}));

test('a verified factor blocks removal in an insufficient session even through the guarded RPC', () => scenario(async (db) => {
  await db.query('insert into auth.mfa_factors (user_id, status) values ($1, $2)', [owner, 'verified']);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [owner]);
  await db.exec('set role authenticated');
  try {
    await assert.rejects(rows(db, 'select remove_plaid_account($1,$2)', [cash, item]), /Verify your authenticator/);
    await assert.rejects(rows(db, 'select soft_delete_account($1)', [cash]), /Verify your authenticator/);
    await assert.rejects(rows(db, "select * from begin_guarded_plaid_disconnect($1,$2,$3,'keep',$4)", [item, household, owner, cash]), /permission denied/);
  } finally {
    await db.exec('reset role');
  }
}));
