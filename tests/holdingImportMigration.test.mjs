import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const directory = new URL('../supabase/migrations/', import.meta.url);
const prices = '20261221005300_manual_holding_price_history.sql';
const migration = '20261221012900_reviewed_holding_import.sql';
const assurance = '20261221013410_holding_import_receipt_assurance.sql';
const owner = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee91';
const member = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee92';
const request = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee93';
const later = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeee94';

async function asUser(db, user, run) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
  try { return await run(); } finally { await db.exec('reset role; reset request.jwt.claim.sub;'); }
}

const holding = (line, name, ticker, fields = {}) => ({
  line, name, ticker, currency: 'USD', asset_class: 'fund', quantity_micros: 1250001,
  unit_price_micros: 18012345, price_as_of: '2025-04-30', cost_basis_cents: 2001, ...fields,
});

test('reviewed holding imports are exact, additive, atomic, idempotent, owner-only and MFA-gated', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
    `);
    for (const name of (await readdir(directory)).filter((name) => name.endsWith('.sql') && (name <= prices || name === migration)).sort()) {
      const sql = await readFile(new URL(name, directory), 'utf8');
      await db.exec(name === '20260727000100_initial_schema.sql' ? sql
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : sql);
    }
    await db.query(`insert into auth.users (id,email) values ($1,'owner@example.com'),($2,'member@example.com')`, [owner, member]);
    const { rows: [profile] } = await db.query('select household_id from profiles where id=$1', [owner]);
    const { rows: [invite] } = await asUser(db, owner, () => db.query("select token from create_family_invitation('member@example.com')"));
    await asUser(db, member, () => db.query('select * from accept_family_invitation($1)', [invite.token]));
    const { rows: [account] } = await db.query(`
      insert into accounts (household_id,owner_user_id,name,type,visibility,current_balance_cents)
      values ($1,$2,'Brokerage','investment','family',40000) returning id`, [profile.household_id, owner]);
    await db.query('insert into account_balances (household_id,account_id,date,balance_cents) values ($1,$2,$3,$4)',
      [profile.household_id, account.id, '2025-05-01', 40000]);

    const invoke = async (rows, revision = null, id = null, currency = 'USD') => (await db.query(
      'select import_investment_holdings($1,$2,$3,$4,$5) as result', [account.id, currency, JSON.stringify(rows), revision, id],
    )).rows[0].result;
    const insert = (name, ticker, id) => db.query(`
      insert into investment_holdings (account_id,create_request_id,name,ticker,asset_class,quantity_micros,unit_price_micros,price_as_of,cost_basis_cents)
      values ($1,$2,$3,$4,'fund',1250001,18012345,'2025-04-30',2001)`, [account.id, id, name, ticker]);
    const rows = [
      holding(2, '  New   Fund  ', ' new '), holding(3, 'new fund', 'NEW'),
      holding(4, 'Existing', 'EXST'), holding(5, 'Existing', 'EXST', { cost_basis_cents: 2100 }),
      holding(6, 'Potential', 'POT'), holding(7, 'Potential', 'POT', { quantity_micros: 2500000 }),
      holding(8, 'Another Fund', 'NEXT', { cost_basis_cents: null }),
    ];
    await asUser(db, member, async () => {
      await assert.rejects(invoke(rows), /account you own/i);
      await assert.rejects(db.query('select * from investment_holding_import_receipts'), /permission denied/i);
    });
    await asUser(db, owner, async () => {
      await insert('Existing', 'EXST', 'holding-existing-123');
      await assert.rejects(invoke(rows, null, null, 'EUR'), /currency changed/i);
      await assert.rejects(invoke([holding(2, 'Fraction', null, { unit_price_micros: 1.5 })]), /exact quantities/i);
      await assert.rejects(invoke([holding(2, 'Future', 'FUT', { price_as_of: '9999-02-01' })]), /today or earlier/i);
      await assert.rejects(invoke([holding(2, 'Invalid', 'DATE', { price_as_of: '2025-02-30' })]), /date.*out of range/i);
      const preview = await invoke(rows);
      assert.deepEqual(preview.rows.map(({ status }) => status), ['ready', 'repeated', 'existing', 'account_match', 'file_match', 'file_match', 'ready']);
      await db.query("update investment_holdings set unit_price_micros=19000000 where ticker='EXST'");
      const stale = await invoke(rows, preview.revision, request);
      assert.equal(stale.changed, true);
      assert.equal(stale.insertedCount, 0);
      assert.equal((await db.query('select * from investment_holdings')).rows.length, 1);
      const saved = await invoke(rows, stale.revision, request);
      assert.equal(saved.insertedCount, 2);
      assert.equal((await invoke(rows, stale.revision, request)).replayed, true);
      await assert.rejects(invoke(rows.slice(0, -1), stale.revision, request), /already used/i);

      const { rows: [savedHolding] } = await db.query(`select name,ticker,quantity_micros,unit_price_micros,cost_basis_cents
        from investment_holdings where ticker='NEW'`);
      assert.deepEqual(savedHolding, { name: 'New Fund', ticker: 'NEW', quantity_micros: 1250001, unit_price_micros: 18012345, cost_basis_cents: 2001 });
      assert.equal((await db.query("select * from investment_holding_prices where unit_price_micros=18012345")).rows.length, 2);
      assert.deepEqual((await db.query("select quantity_micros from investment_holding_prices where unit_price_micros=18012345")).rows,
        [{ quantity_micros: null }, { quantity_micros: null }]);
      await db.query("delete from investment_holdings where ticker='NEW'");
      assert.equal((await invoke(rows, stale.revision, request)).replayed, true);
      assert.equal((await db.query("select * from investment_holdings where ticker='NEW'")).rows.length, 0);

      await insert('Unrelated', 'OTHER', `csv-${later}-3`);
      const batch = [holding(2, 'Would add', 'ADD'), holding(3, 'Would fail', 'FAIL')];
      const reviewed = await invoke(batch);
      await assert.rejects(invoke(batch, reviewed.revision, later), /duplicate key/i);
      assert.equal((await db.query("select 1 from investment_holdings where ticker in ('ADD', 'FAIL')")).rows.length, 0);

      await insert('Café fund', null, 'holding-unicode-123');
      const { rows: [matching] } = await invoke([holding(2, 'Cafe\u0301 fund', null)]);
      assert.deepEqual(matching, { line: 2, status: 'existing' });
      await db.query("update accounts set currency='CAD' where id=$1", [account.id]);
      await assert.rejects(invoke(batch, reviewed.revision, later), /currency changed/i);
      await db.query("update accounts set currency='USD' where id=$1", [account.id]);
    });

    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
    await asUser(db, owner, () => assert.rejects(invoke(rows), /verify your authenticator/i));
    assert.equal((await db.query('select current_balance_cents from accounts where id=$1', [account.id])).rows[0].current_balance_cents, 40000);
    assert.deepEqual((await db.query('select balance_cents from account_balances where account_id=$1', [account.id])).rows, [{ balance_cents: 40000 }]);
    // Apply the retention fix to populated data. A later owner can retain the
    // positions without retaining the departing importer's retry fingerprint.
    assert.equal((await db.query('select count(*)::int as count from investment_holding_import_receipts')).rows[0].count, 1);
    await db.query(`insert into investment_holding_import_receipts(account_id,request_id,owner_user_id,request_fingerprint,inserted_count)
      values ($1,$2,$2,decode('00','hex'),1)`, [account.id, later]);
    await db.exec(await readFile(new URL(assurance, directory), 'utf8'));
    assert.equal((await db.query('select count(*)::int as count from investment_holding_import_receipts')).rows[0].count, 1);
    await db.query('update accounts set owner_user_id=$1 where id=$2', [member, account.id]);
    await db.query('delete from auth.users where id=$1', [owner]);
    assert.equal((await db.query('select count(*)::int as count from investment_holding_import_receipts')).rows[0].count, 0);
    assert.equal((await db.query('select count(*)::int as count from investment_holdings where account_id=$1', [account.id])).rows[0].count, 4);
  } finally {
    await db.close();
  }
});
