import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const migration = '20261221000600_budget_carry_and_month_cap.sql';
const alice = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb1';
const bob = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbb2';

async function asUser(db, user, execute) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
  try {
    return await execute();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;');
  }
}

test('rollover preserves legacy limits and the monthly cap is household-scoped', async () => {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      grant usage on schema auth to anon, authenticated;
      create table auth.users (
        id uuid primary key, email text,
        raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
    `);
    const names = (await readdir(migrations)).filter((name) => /^\d{14}_.*\.sql$/.test(name)).sort();
    for (const file of names.filter((name) => name < migration)) {
      const sql = await readFile(new URL(file, migrations), 'utf8');
      await db.exec(file === '20260727000100_initial_schema.sql' ? sql
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : sql);
    }

    await db.query(`insert into auth.users (id, email)
      values ($1, 'alice@example.com'), ($2, 'bob@example.com')`, [alice, bob]);
    const { rows: [fixture] } = await db.query(`
      select p.household_id, c.id as category_id
      from profiles p join categories c on c.household_id = p.household_id
      where p.id = $1 and c.name = 'Groceries'
    `, [alice]);

    await db.query(
      `insert into budget_category_plans (household_id, category_id, month, planned_cents)
       values ($1, $2, '2026-01-01', 12345)`, [fixture.household_id, fixture.category_id],
    );
    await db.exec(await readFile(new URL(migration, migrations), 'utf8'));

    await asUser(db, alice, async () => {
      const { rows: [legacy] } = await db.query('select planned_cents, carry_forward_cents from budget_category_plans');
      assert.deepEqual(legacy, { planned_cents: 12345, carry_forward_cents: 0 });
      await db.query(
        `insert into budget_category_plans
           (household_id, category_id, month, planned_cents, carry_forward_cents)
         values ($1, $2, '2026-02-01', 15000, 2655)`, [fixture.household_id, fixture.category_id],
      );

      // Concurrent copy-forward skips a category that already has a month plan.
      await db.query(
        `insert into budget_category_plans
           (household_id, category_id, month, planned_cents, carry_forward_cents)
         values ($1, $2, '2026-02-01', 19000, 6655)
         on conflict (category_id, month) do nothing`,
        [fixture.household_id, fixture.category_id],
      );
      const { rows: [effective] } = await db.query(
        `select planned_cents, planned_cents - carry_forward_cents as base
           from budget_category_plans where month = '2026-02-01'`,
      );
      assert.deepEqual(effective, { planned_cents: 15000, base: 12345 });

      // An older client can set a new limit below a previously carried amount.
      await db.query(`update budget_category_plans set planned_cents = 500 where month = '2026-02-01'`);
      const { rows: [rebased] } = await db.query(
        `select planned_cents, carry_forward_cents from budget_category_plans where month = '2026-02-01'`,
      );
      assert.deepEqual(rebased, { planned_cents: 500, carry_forward_cents: 0 });

      await db.query(
        `insert into budget_month_caps (household_id, month, cap_cents, updated_at)
         values ($1, '2026-02-01', 0, '2026-01-01T00:00:00Z')`, [fixture.household_id],
      );
      const { rows: [newer] } = await db.query(
        `update budget_month_caps set cap_cents = 45000 where month = '2026-02-01' returning cap_cents`,
      );
      assert.equal(newer.cap_cents, 45000);
      const { rows: stale } = await db.query(
        `update budget_month_caps set cap_cents = 100
          where month = '2026-02-01' and updated_at = '2026-01-01T00:00:00Z'
          returning cap_cents`,
      );
      assert.deepEqual(stale, []);
    });

    await asUser(db, bob, async () => {
      assert.deepEqual((await db.query('select cap_cents from budget_month_caps')).rows, []);
      await assert.rejects(db.query(
        `insert into budget_month_caps (household_id, month, cap_cents)
         values ($1, '2026-03-01', 500)`, [fixture.household_id],
      ), /row-level security/);
    });
  } finally {
    await db.close();
  }
});
