import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../supabase/migrations/', import.meta.url);
const id = (n) => `78000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, member, other, household, outsiderHousehold, property, linked, item] = Array.from({ length: 8 }, (_, index) => id(index + 1));
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function seed(db) {
  await db.exec(`
    alter table auth.users disable trigger on_auth_user_created;
    insert into auth.users (id, email) values ('${owner}', 'owner@example.test'), ('${member}', 'member@example.test'), ('${other}', 'other@example.test');
    alter table auth.users enable trigger on_auth_user_created;
    insert into public.households (id, name, timezone) values
      ('${household}', 'Shared', 'Etc/GMT+12'), ('${outsiderHousehold}', 'Outside', 'UTC');
    insert into public.household_members (household_id, user_id, role) values
      ('${household}', '${owner}', 'owner'), ('${household}', '${member}', 'member'), ('${outsiderHousehold}', '${other}', 'owner');
    insert into public.profiles (id, household_id, currency) values
      ('${owner}', '${household}', 'CAD'), ('${member}', '${household}', 'USD'), ('${other}', '${outsiderHousehold}', 'JPY');
    insert into public.plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_institution_id)
      values ('${item}', '${household}', '${owner}', 'fake-item', 'fake-bank');
    insert into public.accounts (id, household_id, owner_user_id, name, type, is_manual, visibility, plaid_item_id)
      values ('${property}', '${household}', '${owner}', 'Property', 'real_estate', true, 'private', null),
             ('${linked}', '${household}', '${owner}', 'Linked', 'depository', false, 'private', '${item}');
  `);
}

async function withDb(run, { sharedCard = false } = {}) {
  let existing;
  const db = new PGlite();
  try {
    await db.exec(`create role anon; create role authenticated; create role service_role bypassrls; create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;`);
    for (const path of (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort()) {
      let sql = await readFile(new URL(path, dir), 'utf8');
      if (path === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      if (path === '20261221000800_atomic_manual_accounts.sql') await seed(db);
      if (sharedCard && path === '20261228085600_hold_new_family_access.sql') {
        // Verify the current reader can edit or limit a card already shared
        // before the pause. Creation after the pause must stay private.
        existing = await asUser(db, owner, () => create(db, { visibility: 'family' }));
      }
      await db.exec(sql);
    }
    await run(db, existing);
  } finally {
    await db.close();
  }
}

async function asUser(db, user, run) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${user}', false)`);
  try { return await run(); } finally { await db.exec('reset role'); }
}

const create = async (db, overrides = {}) => {
  const input = { household, key: 'test-manual-request-0001', name: 'Credit card', type: 'credit', isAsset: false,
    balance: 2500, currency: 'CAD', visibility: 'private', ...overrides };
  const params = [input.household, input.key, input.name, input.type, input.isAsset, input.balance, input.currency, input.visibility];
  if (input.visibility === 'family') {
    const recipients = await rows(db, 'select membership_token from public.list_family_report_recipients($1)', [input.household]);
    return (await rows(db, `select *, updated_at::text as version from public.create_manual_account_in_currency(
      $1,$2,$3,$4,$5,$6,$7,$8,$7,null,$9)`, [...params, recipients.map(({ membership_token }) => membership_token).sort()]))[0];
  }
  return (await rows(db, `select *, updated_at::text as version from public.create_manual_account($1,$2,$3,$4,$5,$6,$7,$8)`,
    params))[0];
};
const save = async (db, account, balance, name = null) => (await rows(db,
  'select *, updated_at::text as version from public.save_manual_account($1,$2,$3,$4)',
  [account.id, account.version, name, balance]))[0];
const saveCard = async (db, account, limit, { balance = null, name = null, currency = account.currency } = {}) => (await rows(db,
  'select *, updated_at::text as version, limit_cents::text as exact_limit from public.save_manual_card_account($1,$2,$3,$4,$5,$6)',
  [account.id, account.version, currency, limit, name, balance]))[0];
const snapshots = (db, account) => rows(db, 'select household_id, date::text, balance_cents from public.account_balances where account_id = $1 order by date', [account]);

test('manual creation is idempotent, household-currency scoped and writes a reporting-day snapshot', async () => {
  await withDb(async (db) => {
    const findReceipt = () => rows(db, `select id from public.accounts
      where household_id = $1 and owner_user_id = $2 and manual_create_request_id = $3`,
    [household, member, 'test-manual-request-0001']);
    await asUser(db, member, async () => {
      await assert.rejects(create(db, { visibility: 'family' }), { code: '42501', message: /sharing is paused/ });
      assert.deepEqual(await findReceipt(), []);
      await assert.rejects(create(db, { currency: 'USD' }), /currency.*changed|currency.*unavailable/i);
      const account = await create(db);
      assert.equal(account.visibility, 'private');
      const retried = await create(db);
      assert.equal(retried.id, account.id);
      assert.deepEqual(await findReceipt(), [{ id: account.id }]);
      assert.equal(account.currency, 'CAD');
      assert.equal(account.owner_user_id, member);
      assert.equal(account.current_balance_cents, 2500);
      const [{ today }] = await rows(db, "select ((now() at time zone 'Etc/GMT+12')::date)::text as today");
      assert.deepEqual(await snapshots(db, account.id), [{ household_id: household, date: today, balance_cents: 2500 }]);
      await assert.rejects(create(db, { name: 'Duplicate key different data' }), /already created/i);
      await assert.rejects(create(db, { household: outsiderHousehold, currency: 'JPY' }), /household could not be verified/i);
    });
    await asUser(db, other, async () => {
      assert.deepEqual(await findReceipt(), []);
      await assert.rejects(create(db, { household: outsiderHousehold, currency: 'JPY' }), /unavailable/i);
    });
  });
});

test('manual detail changes are atomic, reject stale overwrites and respect existing privacy and data paths', async () => {
  await withDb(async (db, shared) => {
    assert.equal(shared.visibility, 'family');
    const privateAccount = await asUser(db, owner, () => create(db, { key: 'test-manual-private-002', visibility: 'private',
      name: 'Overdrawn', type: 'depository', isAsset: true, balance: -800 }));
    const updated = await asUser(db, member, () => save(db, shared, -3200, 'Shared credit'));
    assert.equal(updated.current_balance_cents, -3200);
    assert.equal(updated.name, 'Shared credit');
    assert.equal((await snapshots(db, shared.id))[0].balance_cents, -3200);
    assert.equal((await asUser(db, member, () => save(db, shared, -3200, 'Shared credit'))).id, shared.id);
    await asUser(db, member, () => assert.rejects(save(db, shared, -9999, 'Stale'), /changed while you were editing/i));
    await asUser(db, member, () => assert.rejects(save(db, privateAccount, 0), /manual account not found/i));
    await asUser(db, other, () => assert.rejects(save(db, shared, 0), /manual account not found/i));
    await asUser(db, member, () => assert.rejects(rows(db, 'select public.soft_delete_account($1)', [shared.id]), /account not found/i));
    await asUser(db, owner, async () => {
      await assert.rejects(db.exec(`update public.accounts set current_balance_cents = 0 where id = '${shared.id}'`), /manual balance/i);
      await assert.rejects(db.exec(`update public.account_balances set balance_cents = 0 where account_id = '${shared.id}'`), /manual account history/i);
      await assert.rejects(save(db, { id: linked, version: updated.version }, 0), /manual account not found/i);
      await assert.rejects(save(db, { id: property, version: updated.version }, 0), /manual account not found/i);
      await rows(db, 'select public.save_manual_property_value($1,$2,$3)', [household, property, 5000]);
      assert.equal((await snapshots(db, property))[0].balance_cents, 5000);
      await db.exec(`insert into public.transactions (household_id,account_id,description,date,amount_cents)
        values ('${household}', '${shared.id}', 'synthetic purchase', current_date, -100)`);
      const [review] = await rows(db, 'select revision from public.preview_manual_account_removal_v2($1)', [shared.id]);
      await rows(db, 'select public.remove_reviewed_manual_account_v2($1, $2)', [shared.id, review.revision]);
    });
    assert.equal((await rows(db, 'select deleted_at is not null as removed from public.transactions where account_id = $1', [shared.id]))[0].removed, true);
    await assert.rejects(db.exec(`insert into public.account_balances (household_id,account_id,date,balance_cents)
      values ('${outsiderHousehold}', '${property}', current_date + 1, 10)`), /account_balances_same_household/);
  }, { sharedCard: true });
});

test('manual card limits require the owner, verified currency and a current account revision', async () => {
  await withDb(async (db, card) => {
    assert.equal(card.visibility, 'family');
    const cash = await asUser(db, owner, () => create(db, {
      key: 'test-manual-cash-000002', name: 'Cash', type: 'depository', isAsset: true,
    }));
    const originalHistory = await snapshots(db, card.id);
    for (const reader of [member, other]) {
      await asUser(db, reader, () => assert.rejects(saveCard(db, card, 450_000), { code: 'P0002' }));
    }
    await asUser(db, owner, async () => {
      await assert.rejects(saveCard(db, cash, 450_000), { code: 'P0002' });
      await assert.rejects(saveCard(db, { ...card, id: linked }, 450_000), { code: 'P0002' });
      await assert.rejects(saveCard(db, { ...card, version: '2000-01-01T00:00:00Z' }, 450_000), { code: '40001' });
      await assert.rejects(saveCard(db, card, 450_000, { currency: 'USD' }), { code: '40001' });
      for (const limit of [0, -1, '9007199254740992']) {
        await assert.rejects(saveCard(db, card, limit), { code: '22023' });
      }
      await assert.rejects(rows(db, 'update public.accounts set limit_cents=$1 where id=$2', [450_000, card.id]), { code: '42501' });
      await assert.rejects(rows(db, 'update public.accounts set limit_cents=$1 where id=$2', [450_000, linked]), { code: '42501' });
      await assert.rejects(rows(db,
        'select public.save_manual_account_fields($1,$2,null,null,true,$3,$4)',
        [card.id, card.version, card.currency, 450_000]), { code: '42501' });
      await assert.rejects(rows(db, `insert into public.accounts (household_id,owner_user_id,name,type,limit_cents)
        values ($1,$2,'Direct card','credit',450000)`, [household, owner]), { code: '42501' });
    });
    await asUser(db, member, () => assert.rejects(
      rows(db, 'update public.accounts set limit_cents=$1 where id=$2', [450_000, card.id]), { code: '42501' }));
    assert.deepEqual(await snapshots(db, card.id), originalHistory);

    const saved = await asUser(db, owner, () => saveCard(db, card, '9007199254740991'));
    assert.equal(saved.exact_limit, '9007199254740991');
    assert.equal(saved.current_balance_cents, card.current_balance_cents);
    assert.notEqual(saved.version, card.version);
    assert.deepEqual(await snapshots(db, card.id), originalHistory);
    assert.equal((await asUser(db, owner, () => saveCard(db, card, '9007199254740991'))).version, saved.version);

    const familyEdit = await asUser(db, member, () => save(db, saved, -1900, 'Shared card'));
    assert.equal(familyEdit.limit_cents, saved.limit_cents);
    assert.equal(familyEdit.name, 'Shared card');
    assert.equal((await snapshots(db, card.id))[0].balance_cents, -1900);
    await asUser(db, owner, () => assert.rejects(saveCard(db, saved, null), { code: '40001' }));

    const cleared = await asUser(db, owner, () => saveCard(db, familyEdit, null, { balance: -1250, name: 'Updated card' }));
    assert.equal(cleared.exact_limit, null);
    assert.equal(cleared.name, 'Updated card');
    const history = await snapshots(db, card.id);
    assert.equal(history.length, 1);
    assert.equal(history[0].balance_cents, -1250);

    await rows(db, "update public.households set timezone='Pacific/Kiritimati' where id=$1", [household]);
    const replayed = await asUser(db, owner, () => saveCard(db, familyEdit, null, { balance: -1250, name: 'Updated card' }));
    assert.equal(replayed.version, cleared.version);
    assert.deepEqual(await snapshots(db, card.id), history);

    await rows(db, "insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
    await asUser(db, owner, () => assert.rejects(saveCard(db, cleared, 59_999), { code: '42501' }));
    const session = id(19);
    await rows(db, "insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')", [session, owner]);
    await rows(db, "select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
    assert.equal((await asUser(db, owner, () => saveCard(db, cleared, 59_999))).limit_cents, 59_999);
  }, { sharedCard: true });
});

test('a failed snapshot rolls back both creation and balance edits', async () => {
  await withDb(async (db) => {
    await db.exec(`create function public.reject_test_snapshot() returns trigger language plpgsql as $$
      begin if new.balance_cents = 999 then raise exception 'synthetic snapshot failure'; end if; return new; end $$;
      create trigger reject_test_snapshot before insert or update on public.account_balances
      for each row execute function public.reject_test_snapshot();`);
    await asUser(db, owner, async () => {
      await assert.rejects(create(db, { balance: 999 }), /synthetic snapshot failure/);
      assert.deepEqual(await rows(db, "select id from public.accounts where manual_create_request_id = 'test-manual-request-0001'"), []);
      const account = await create(db);
      await assert.rejects(save(db, account, 999, 'Should roll back'), /synthetic snapshot failure/);
      assert.equal((await rows(db, 'select name, current_balance_cents from public.accounts where id = $1', [account.id]))[0].name, 'Credit card');
      assert.equal((await snapshots(db, account.id))[0].balance_cents, 2500);
      await assert.rejects(saveCard(db, account, 411_225, { balance: 999, name: 'Rollback card' }), /synthetic snapshot failure/);
      assert.deepEqual(await rows(db, 'select name,current_balance_cents,limit_cents,updated_at::text as version from public.accounts where id=$1', [account.id]),
        [{ name: account.name, current_balance_cents: account.current_balance_cents, limit_cents: null, version: account.version }]);
    });
  });
});

test('an explicit currency choice preserves native amounts, reporting date and retry safety', async () => {
  await withDb(async (db) => {
    const open = async (code, expected = 'CAD', scope = household) => (await rows(db,
      `select * from public.create_manual_account_in_currency(
        $1,'explicit-currency-00001','Travel','depository',true,74851,$2,'private',$3)`,
      [scope, code, expected]))[0];
    await asUser(db, member, async () => {
      for (const code of ['JPY', 'KWD', 'USD ', 'usd', 'XAU', null]) {
        await assert.rejects(open(code), /currency.*unavailable/i);
      }
      await assert.rejects(open('EUR', 'USD'), /currency.*changed/i);
      await assert.rejects(open('EUR', 'JPY', outsiderHousehold), /household could not be verified/i);
      const account = await open('EUR');
      assert.equal((await open('EUR')).id, account.id);
      assert.equal(account.currency, 'EUR');
      assert.equal(account.visibility, 'private');
      assert.equal(account.current_balance_cents, 74851);
      assert.deepEqual((await snapshots(db, account.id)).map((row) => row.balance_cents), [74851]);
      assert.equal((await rows(db, 'select default_currency from households where id=$1', [household]))[0].default_currency, 'CAD');
      await assert.rejects(open('GBP'), /already created/i);
      await assert.rejects(db.query("update accounts set currency='CAD' where id=$1", [account.id]), /manual balance|permission/i);
    });
    await asUser(db, owner, async () => {
      assert.equal((await rows(db, "select id from accounts where name='Travel'")).length, 0);
    });
  });
});
