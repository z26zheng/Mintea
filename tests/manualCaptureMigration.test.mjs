import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../supabase/migrations/', import.meta.url);
const id = (value) => `d8530000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const owner = id(1);
const member = id(2);
const home = id(3);
const otherHome = id(4);
const checking = id(5);
const card = id(6);
const foreignCurrency = id(7);
const otherMember = id(8);
const connected = id(9);
const property = id(10);
const ignored = id(11);
const otherAccount = id(12);
const expenseCategory = id(15);
const transferCategory = id(16);
const tag = id(17);
const crossTag = id(18);
const jpy = id(19);

async function useIdentity(db, user) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  await db.exec('set role authenticated');
}

async function scenario(operation, { priorShare = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated;
    `);

    const files = (await readdir(dir)).filter((name) => name.endsWith('.sql')).sort();
    const hold = files.indexOf('20261228085600_hold_new_family_access.sql');
    assert.ok(hold > 0);
    for (const filename of files.slice(0, hold)) {
      let sql = await readFile(new URL(filename, dir), 'utf8');
      if (filename === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists pgcrypto;\s*/g, '')
          .replace(/create extension if not exists pg_trgm;\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }

    await db.exec(`
      alter table auth.users disable trigger on_auth_user_created;
      insert into auth.users (id, email) values
        ('${owner}', 'capture-owner@example.test'), ('${member}', 'capture-member@example.test');
      alter table auth.users enable trigger on_auth_user_created;
      insert into households (id, name, timezone, default_currency) values
        ('${home}', 'Capture home', 'America/Toronto', 'USD'), ('${otherHome}', 'Other home', 'UTC', 'USD');
      insert into profiles (id, household_id, currency) values
        ('${owner}', '${home}', 'USD'), ('${member}', '${home}', 'USD');
      insert into household_members (household_id, user_id, role) values
        ('${home}', '${owner}', 'owner'), ('${home}', '${member}', 'member');
      insert into accounts (id, household_id, owner_user_id, visibility, name, type,
        currency, current_balance_cents, is_manual, is_hidden)
      values
        ('${checking}', '${home}', '${owner}', 'private', 'Cash', 'depository', 'CAD', 62500, true, false),
        ('${card}', '${home}', '${owner}', 'family', 'Card', 'credit', 'CAD', -32000, true, false),
        ('${foreignCurrency}', '${home}', '${owner}', 'family', 'US account', 'depository', 'USD', 0, true, false),
        ('${otherMember}', '${home}', '${member}', 'family', 'Joint account', 'depository', 'CAD', 0, true, false),
        ('${connected}', '${home}', '${owner}', 'family', 'Connected CAD', 'depository', 'CAD', 10000, false, false),
        ('${property}', '${home}', '${owner}', 'family', 'Home', 'real_estate', 'CAD', 12000000, true, false),
        ('${ignored}', '${home}', '${owner}', 'family', 'Hidden account', 'depository', 'CAD', 0, true, true),
        ('${otherAccount}', '${otherHome}', '${owner}', 'family', 'Other household', 'depository', 'CAD', 0, true, false),
        ('${jpy}', '${home}', '${owner}', 'family', 'Connected JPY', 'depository', 'JPY', 10000, false, false);
      insert into account_balances (household_id, account_id, date, balance_cents) values
        ('${home}', '${checking}', '2026-12-20', 62500), ('${home}', '${card}', '2026-12-20', -32000);
      insert into category_groups (id, household_id, name, type) values
        ('${id(13)}', '${home}', 'Expenses', 'expense'), ('${id(14)}', '${home}', 'Transfers', 'transfer');
      insert into categories (id, household_id, group_id, name, system_key) values
        ('${expenseCategory}', '${home}', '${id(13)}', 'Coffee', null),
        ('${transferCategory}', '${home}', '${id(14)}', 'Transfer', 'transfer');
      insert into tags (id, household_id, name) values
        ('${tag}', '${home}', 'Needs receipt'), ('${crossTag}', '${otherHome}', 'Unrelated');
    `);

    // A reviewer may return to a capture made just before sharing paused.
    // Preserve the actual sharing change, then check recovery under the hold.
    let upgraded = false;
    async function upgrade() {
      assert.equal(upgraded, false);
      await db.exec('reset role');
      for (const filename of files.slice(hold)) await db.exec(await readFile(new URL(filename, dir), 'utf8'));
      upgraded = true;
      await useIdentity(db, owner);
    }
    if (priorShare) await useIdentity(db, owner);
    else await upgrade();
    await operation(db, upgrade);
    assert.ok(upgraded);
  } finally {
    await db.close();
  }
}

async function capture(db, overrides = {}) {
  const input = {
    householdId: home,
    requestId: 'test-capture-request-0001',
    kind: 'expense',
    accountId: connected,
    currency: 'CAD',
    date: '2024-02-29',
    amount: 105,
    description: '  Espresso  ',
    notes: ' One note. ',
    categoryId: expenseCategory,
    tagIds: [tag],
    destination: null,
    accountVisibility: overrides.accountId === checking ? 'private' : 'family',
    destinationVisibility: 'family',
    ...overrides,
  };
  const { rows } = await db.query(
    'select * from public.capture_manual_transaction($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13,$14)',
    Object.values(input),
  );
  return rows[0];
}

const transfer = { kind: 'transfer', accountId: checking, destination: card, categoryId: null, description: '' };

test('a private transfer cannot silently post a memo to a newly shared account', () => scenario(async (db, upgrade) => {
  const legacy = () => db.query(
    "select * from capture_manual_transaction($1,'test-unreviewed-transfer','transfer',$2,'CAD','2026-12-15',500,'Move','Private memo',null,'{}',$3)",
    [home, checking, card],
  );
  await assert.rejects(legacy(), { code: '22023', message: /Update Mintea/ });
  await assert.rejects(db.query(
    "select * from capture_manual_transaction($1,'test-unreviewed-expense','expense',$2,'CAD','2026-12-15',500,'Shopping')",
    [home, card],
  ), { code: '22023', message: /Update Mintea/ });
  assert.deepEqual((await db.query('select id from transactions')).rows, []);
  await db.query("update accounts set visibility='private' where id=$1", [card]);
  const pair = (await legacy()).rows[0];
  assert.ok(pair.counterpart_id);
  await db.query("update accounts set visibility='family' where id=$1", [checking]);
  await upgrade();
  assert.deepEqual((await legacy()).rows, [pair], 'a committed receipt is still safe to recheck');
  assert.equal((await db.query('select count(*)::int as n from transactions')).rows[0].n, 2);
}, { priorShare: true }));

test('both sides of a new capture must retain the reviewed sharing until commit', () => scenario(async (db, upgrade) => {
  for (const changed of [
    { accountVisibility: 'family' }, { destinationVisibility: 'private' },
    { accountVisibility: null }, { destinationVisibility: null }, { destinationVisibility: 'unknown' },
  ]) {
    await assert.rejects(capture(db, { ...transfer, ...changed }), { code: 'MT409' });
  }
  await assert.rejects(capture(db, { accountVisibility: 'private' }), { code: 'MT409' });
  assert.deepEqual((await db.query('select id from transactions')).rows, []);
  assert.deepEqual((await db.query('select tag_id from transaction_tags')).rows, []);
  await db.exec('reset role');
  assert.deepEqual((await db.query('select request_id from manual_transaction_requests')).rows, []);
  await useIdentity(db, owner);
  const recorded = await capture(db, transfer);
  assert.ok(recorded.counterpart_id);
  await db.query("update accounts set visibility='family' where id=$1", [checking]);
  await upgrade();
  assert.deepEqual(await capture(db, transfer), recorded);
  await assert.rejects(capture(db, { ...transfer, requestId: 'test-after-change-request' }), { code: 'MT409' });
  await useIdentity(db, member);
  assert.equal((await db.query('select count(*)::int as n from transactions')).rows[0].n, 2);
}, { priorShare: true }));

test('manual capture saves integer cents in the account currency and safely retries', () => scenario(async (db) => {
  await assert.rejects(db.query("update accounts set visibility='family' where id=$1", [checking]),
    { code: '42501', message: /sharing is paused/ });
  const result = await capture(db);
  assert.equal(result.counterpart_id, null);
  assert.deepEqual(await capture(db, { tagIds: [tag, tag] }), result);
  await assert.rejects(capture(db, { amount: 106 }), /already recorded activity/);
  const rows = (await db.query(`
    select id, account_id, currency, date::text, amount_cents, description, notes,
           category_id, needs_review from transactions
  `)).rows;
  assert.deepEqual(rows, [{
    id: result.transaction_id, account_id: connected, currency: 'CAD', date: '2024-02-29',
    amount_cents: -105, description: 'Espresso', notes: 'One note.', category_id: expenseCategory, needs_review: false,
  }]);
  assert.deepEqual((await db.query('select tag_id from transaction_tags')).rows, [{ tag_id: tag }]);
  assert.deepEqual(
    (await db.query('select current_balance_cents from accounts where id = $1', [connected])).rows,
    [{ current_balance_cents: 10000 }],
  );
  await assert.rejects(db.query('select payload_hash from manual_transaction_requests'), /permission denied/);

  await db.exec('reset role');
  await db.query('delete from transactions where id = $1', [result.transaction_id]);
  await useIdentity(db, owner);
  await assert.rejects(capture(db), /already recorded activity/);
  assert.deepEqual((await db.query('select id from transactions')).rows, []);
}));

test('an interrupted capture can only be confirmed in its original authorized session', () => scenario(async (db, upgrade) => {
  const original = id(20);
  const replacement = id(21);
  const familySession = id(22);
  const requestId = 'interrupted-manual-capture';
  const check = async (request = requestId, householdId = home) => (await db.query(
    'select * from check_manual_recording($1, $2)', [householdId, request],
  )).rows;
  const claim = (sessionId, aal = 'aal1') => db.query(
    "select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: sessionId, aal })],
  );
  await db.exec('reset role');
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$4,'aal2'),($2,$4,'aal1'),($3,$5,'aal1')",
    [original, replacement, familySession, owner, member]);
  await useIdentity(db, owner);
  await claim(original, 'aal2');
  assert.deepEqual(await check(), []);
  const recorded = await capture(db, { requestId, accountId: otherMember });
  const expected = [{ transaction_id: recorded.transaction_id }];
  const entries = await db.query('select id, updated_at from transactions order by id');
  assert.deepEqual(await check(), expected);
  assert.deepEqual(await check(), expected);
  assert.deepEqual(await db.query('select id, updated_at from transactions order by id'), entries);
  assert.deepEqual(await check(requestId, otherHome), []);
  assert.deepEqual(await check('unknown-recording-id'), []);
  assert.deepEqual(await check(''), []);
  const transferRequest = 'interrupted-manual-transfer';
  const pair = await capture(db, { ...transfer, requestId: transferRequest });
  assert.deepEqual(await check(transferRequest), [{ transaction_id: pair.transaction_id }]);
  await db.exec('reset role');
  await db.query('update transactions set deleted_at=statement_timestamp(), is_hidden=true where id=$1', [pair.counterpart_id]);
  await useIdentity(db, owner);
  assert.deepEqual(await check(transferRequest), []);

  await claim(replacement);
  assert.deepEqual(await check(), []);
  assert.deepEqual(await capture(db, { requestId, accountId: otherMember }), recorded);
  assert.deepEqual(await check(), []);
  await useIdentity(db, member);
  await claim(familySession);
  assert.deepEqual(await check(), []);
  await db.exec('reset role');
  for (const role of ['anon', 'service_role']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(check(), { code: '42501' });
    await db.exec('reset role');
  }
  await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [owner]);
  await useIdentity(db, owner);
  await claim(original);
  assert.deepEqual(await check(), []);
  await claim(original, 'aal2');
  assert.deepEqual(await check(), expected);

  await useIdentity(db, member);
  await claim(familySession);
  await db.query("update accounts set visibility='private' where id=$1", [otherMember]);
  await useIdentity(db, owner);
  await claim(original, 'aal2');
  assert.deepEqual(await check(), []);
  await useIdentity(db, member);
  await claim(familySession);
  await db.query("update accounts set visibility='family' where id=$1", [otherMember]);
  await upgrade();
  await claim(original, 'aal2');
  assert.deepEqual(await check(), expected);

  await db.exec('reset role');
  await db.exec(`
    do $$
    begin
      update manual_transaction_requests set created_at=statement_timestamp()-interval '24 hours'+interval '1 millisecond'
      where request_id='${requestId}';
      if not exists (select 1 from public.check_manual_recording('${home}', '${requestId}')) then
        raise exception 'a recording just inside its lookup window was omitted';
      end if;
      update manual_transaction_requests set created_at=statement_timestamp()-interval '24 hours'
      where request_id='${requestId}';
      if exists (select 1 from public.check_manual_recording('${home}', '${requestId}')) then
        raise exception 'an expired recording was disclosed';
      end if;
    end
    $$;
  `);
  await db.query("update manual_transaction_requests set created_at=clock_timestamp() where request_id=$1", [requestId]);
  await db.query('delete from auth.sessions where id=$1', [original]);
  await useIdentity(db, owner);
  assert.deepEqual(await check(), []);
}, { priorShare: true }));

test('a fresh login can find a committed purchase in Activity when its old receipt cannot be checked', () => scenario(async (db) => {
  const original = id(30);
  const replacement = id(31);
  const requestId = 'lost-purchase-reply-001';
  const check = () => db.query('select * from check_manual_recording($1,$2)', [home, requestId]);
  const signIn = async (sessionId) => {
    await useIdentity(db, owner);
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: sessionId, aal: 'aal1' })]);
  };
  await db.exec('reset role');
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$3,'aal1'),($2,$3,'aal1')", [original, replacement, owner]);
  await signIn(original);
  // The server commits the original purchase even if the form never receives this response.
  const saved = await capture(db, { requestId, accountId: checking });
  assert.deepEqual((await check()).rows, [{ transaction_id: saved.transaction_id }]);

  await db.exec('reset role');
  await db.query('delete from auth.sessions where id = $1', [original]);
  await signIn(replacement);
  assert.deepEqual((await check()).rows, []);
  const activity = () => db.query('select id, description, amount_cents from transactions where account_id = $1', [checking]);
  assert.deepEqual((await activity()).rows, [{ id: saved.transaction_id, description: 'Espresso', amount_cents: -105 }]);

  const second = await capture(db, { requestId: 'fresh-purchase-form-001', accountId: checking });
  assert.notEqual(second.transaction_id, saved.transaction_id);
  assert.deepEqual((await activity()).rows.map(({ amount_cents }) => amount_cents), [-105, -105]);
}));

test('one transfer creates two matched legs and leaves account balances and snapshots unchanged', () => scenario(async (db) => {
  const result = await capture(db, transfer);
  assert.ok(result.counterpart_id && result.counterpart_id !== result.transaction_id);
  assert.deepEqual(await capture(db, transfer), result);
  const rows = (await db.query(`
    select id, account_id, amount_cents, currency, description, category_id, transfer_pair_id
      from transactions order by amount_cents
  `)).rows;
  assert.deepEqual(rows, [
    { id: result.transaction_id, account_id: checking, amount_cents: -105, currency: 'CAD',
      description: 'Transfer', category_id: transferCategory, transfer_pair_id: result.counterpart_id },
    { id: result.counterpart_id, account_id: card, amount_cents: 105, currency: 'CAD',
      description: 'Transfer', category_id: transferCategory, transfer_pair_id: result.transaction_id },
  ]);
  assert.equal((await db.query('select count(*)::int as n from transaction_tags')).rows[0].n, 2);
  const balances = (await db.query(`
    select account.id, account.current_balance_cents,
           balance.date::text, balance.balance_cents
      from accounts account join account_balances balance on balance.account_id = account.id
     order by account.id
  `)).rows;
  assert.deepEqual(balances, [
    { id: checking, current_balance_cents: 62500, date: '2026-12-20', balance_cents: 62500 },
    { id: card, current_balance_cents: -32000, date: '2026-12-20', balance_cents: -32000 },
  ]);
}));

test('an invalid tag rolls back both legs and leaves the receipt retryable', () => scenario(async (db) => {
  await assert.rejects(capture(db, { ...transfer, tagIds: [crossTag] }), /Unknown tag/);
  assert.deepEqual((await db.query('select id from transactions')).rows, []);
  const result = await capture(db, transfer);
  assert.ok(result.counterpart_id);
  assert.equal((await db.query('select count(*)::int as n from transactions')).rows[0].n, 2);
}));

test('the transfer requires matching currencies and two visible manual accounts owned by the caller', () => scenario(async (db) => {
  for (const destination of [checking, foreignCurrency, otherMember, connected, property, ignored, otherAccount]) {
    await assert.rejects(capture(db, { ...transfer, destination }), /manual accounts/);
  }
  await useIdentity(db, member);
  await assert.rejects(capture(db, { ...transfer, accountId: otherMember, destination: card }), /manual accounts/);
  const income = await capture(db, { kind: 'income', accountId: otherMember });
  assert.deepEqual((await db.query('select amount_cents from transactions where id = $1', [income.transaction_id])).rows,
    [{ amount_cents: 105 }]);
}));

test('capture rejects unsupported currency, inaccessible accounts and invalid amounts', () => scenario(async (db) => {
  await assert.rejects(capture(db, { accountId: jpy, currency: 'JPY' }), /supported currency/);
  await assert.rejects(capture(db, { currency: 'USD' }), /supported currency/);
  await assert.rejects(capture(db, { accountId: ignored }), /available account/);
  await assert.rejects(capture(db, { accountId: otherAccount }), /available account/);
  for (const amount of [0, -1, 9007199254740992]) {
    await assert.rejects(capture(db, { amount }), /Check the date, amount/);
  }
  await assert.rejects(capture(db, { date: '1899-12-31' }), /Check the date, amount/);
  await assert.rejects(capture(db, { date: 'infinity' }), /Check the date, amount/);
  await useIdentity(db, member);
  await assert.rejects(capture(db, { accountId: checking }), /available account/);
  await assert.rejects(capture(db, { householdId: otherHome, accountId: otherAccount }), /household could not be verified/);
  assert.deepEqual((await db.query('select id from transactions')).rows, []);
}));
