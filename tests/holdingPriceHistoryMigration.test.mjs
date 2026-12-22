import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migration = '20261221005300_manual_holding_price_history.sql';
const owner = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeea1';
const member = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeea2';
const outsider = 'eeeeeeee-eeee-4eee-8eee-eeeeeeeeeea3';

async function asUser(db, user, run) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
  try { return await run(); } finally { await db.exec('reset role; reset request.jwt.claim.sub;'); }
}

async function withPortfolio(run) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
    `);
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql') && name < migration).sort()) {
      const sql = await readFile(new URL(file, migrations), 'utf8');
      await db.exec(file === '20260727000100_initial_schema.sql' ? sql
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : sql);
    }
    await db.query(`insert into auth.users (id, email)
      values ($1, 'owner@example.com'), ($2, 'member@example.com'), ($3, 'outsider@example.com')`, [owner, member, outsider]);
    const { rows: [profile] } = await db.query('select household_id from profiles where id = $1', [owner]);
    const { rows: [invitation] } = await asUser(db, owner, () => db.query("select token from create_family_invitation('member@example.com')"));
    await asUser(db, member, () => db.query('select * from accept_family_invitation($1)', [invitation.token]));
    const { rows: [account] } = await db.query(`
      insert into accounts (household_id, owner_user_id, name, type, visibility, current_balance_cents)
      values ($1, $2, 'Brokerage', 'investment', 'family', 25000) returning id`, [profile.household_id, owner]);
    const { rows: [holding] } = await asUser(db, owner, () => db.query(`
      insert into investment_holdings (account_id, create_request_id, name, asset_class, quantity_micros, unit_price_micros, price_as_of)
      values ($1, 'holding-earlier-release', 'Sample', 'stock', 1250000, 10005000, '2025-03-01')
      returning id`, [account.id]));
    await db.query(`insert into account_balances (household_id, account_id, date, balance_cents)
      values ($1, $2, '2025-03-02', 25000)`, [profile.household_id, account.id]);
    await db.exec(await readFile(new URL(migration, migrations), 'utf8'));
    await run(db, holding.id, account.id);
  } finally {
    await db.close();
  }
}

const priceColumns = 'price_as_of::text, currency, unit_price_micros, quantity_micros';

async function history(db, holding) {
  return (await db.query(`
    select ${priceColumns} from investment_holding_prices where holding_id = $1 order by price_as_of`, [holding])).rows;
}

async function saveQuote(db, holding, date, price, quantity = null, revision = null) {
  return (await db.query(`
    select ${priceColumns}, updated_at::text from save_investment_holding_price($1, $2, $3, $4, $5)
  `, [holding, date, price, quantity, revision])).rows[0];
}

test('dated prices migrate without past quantities, support guarded corrections, and preserve account balances', async () => {
  await withPortfolio(async (db, holding, account) => {
    await asUser(db, owner, async () => {
      assert.deepEqual(await history(db, holding), [{
        price_as_of: '2025-03-01', currency: 'USD', unit_price_micros: 10005000, quantity_micros: null,
      }]);
      const historical = await saveQuote(db, holding, '2025-01-15', 6789012, 500000);
      await assert.rejects(saveQuote(db, holding, '2025-01-15', 9999999, 500000), /price already exists or changed/i);
      const corrected = await saveQuote(db, holding, '2025-01-15', 6234567, 600000, historical.updated_at);
      assert.notEqual(corrected.updated_at, historical.updated_at);
      assert.deepEqual(await saveQuote(db, holding, '2025-01-15', 6234567, 600000, historical.updated_at), corrected);
      await assert.rejects(saveQuote(db, holding, '2025-01-15', 8111111, 600000, historical.updated_at), /price already exists or changed/i);
      const current = () => db.query(`
        select ${priceColumns} from investment_holdings where id = $1`, [holding]).then(({ rows }) => rows[0]);
      assert.deepEqual(await current(), {
        price_as_of: '2025-03-01', currency: 'USD', unit_price_micros: 10005000, quantity_micros: 1250000,
      });

      const latest = await saveQuote(db, holding, '2025-03-03', 11210003, 1000000);
      assert.deepEqual(await current(), {
        price_as_of: '2025-03-03', currency: 'USD', unit_price_micros: 11210003, quantity_micros: 1250000,
      });
      await saveQuote(db, holding, '2025-03-03', 11210004, 1000000, latest.updated_at);
      assert.equal((await current()).unit_price_micros, 11210004);
      await db.query('update investment_holdings set quantity_micros = 1500000, unit_price_micros = 12000000 where id = $1', [holding]);
      assert.equal((await history(db, holding)).at(-1).quantity_micros, 1000000);
      assert.equal((await history(db, holding)).at(-1).unit_price_micros, 12000000);
      await db.query("update investment_holdings set price_as_of = '2025-04-02', unit_price_micros = 12345678 where id = $1", [holding]);
      assert.deepEqual((await history(db, holding)).at(-1), {
        price_as_of: '2025-04-02', currency: 'USD', unit_price_micros: 12345678, quantity_micros: null,
      });
      await assert.rejects(db.query("update investment_holdings set price_as_of = '2025-02-02' where id = $1", [holding]), /use price history/i);
      await assert.rejects(saveQuote(db, holding, '9999-01-01', 1000), /today or an earlier date/i);
      await assert.rejects(saveQuote(db, holding, '2025-02-02', 9007199254740991, 9007199254740991), /check constraint/i);
      assert.equal((await history(db, holding)).length, 4);
      await db.query('update investment_holdings set quantity_micros = 9007199254740991, unit_price_micros = 1 where id = $1', [holding]);
      await assert.rejects(saveQuote(db, holding, '2025-04-03', 9007199254740991), /check constraint/i);
      assert.equal((await history(db, holding)).length, 4);
      assert.equal((await current()).price_as_of, '2025-04-02');
      assert.equal((await db.query('select current_balance_cents from accounts where id = $1', [account])).rows[0].current_balance_cents, 25000);
      assert.equal((await db.query("select net_cents from net_worth_series('2025-03-02', '2025-03-02')")).rows[0].net_cents, 25000);
    });
  });
});

test('price history inherits holding visibility and MFA and keeps the original currency', async () => {
  await withPortfolio(async (db, holding, account) => {
    await asUser(db, member, async () => {
      assert.equal((await history(db, holding)).length, 1);
      await assert.rejects(saveQuote(db, holding, '2025-02-01', 9000000), /holding is unavailable/i);
      await assert.rejects(db.query('delete from investment_holding_prices where holding_id = $1', [holding]), /permission denied/i);
    });
    assert.deepEqual(await asUser(db, outsider, () => history(db, holding)), []);
    await asUser(db, owner, async () => {
      await db.query("update accounts set visibility = 'private', currency = 'CAD' where id = $1", [account]);
      assert.equal((await saveQuote(db, holding, '2025-03-02', 10101010)).currency, 'USD');
    });
    assert.deepEqual(await asUser(db, member, () => history(db, holding)), []);

    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
    await asUser(db, owner, async () => {
      assert.deepEqual(await history(db, holding), []);
      await assert.rejects(saveQuote(db, holding, '2025-02-01', 1000000), /verify your authenticator/i);
    });
    await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);

    await asUser(db, owner, async () => {
      await db.query('update accounts set is_hidden = true where id = $1', [account]);
      assert.deepEqual(await history(db, holding), []);
      await assert.rejects(saveQuote(db, holding, '2025-02-01', 1000000), /holding is unavailable/i);
      await db.query("update accounts set is_hidden = false, deleted_at = '2025-04-01' where id = $1", [account]);
      assert.deepEqual(await history(db, holding), []);
    });
    await db.query('update accounts set deleted_at = null where id = $1', [account]);
    await asUser(db, owner, () => db.query('delete from investment_holdings where id = $1', [holding]));
    assert.deepEqual(await history(db, holding), []);
  });
});
