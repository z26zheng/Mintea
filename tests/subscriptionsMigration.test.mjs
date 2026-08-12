// P12.1: household entitlement, grandfathering, and join-time seat limits.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');

const ids = {
  alice: '41000000-0000-4000-8000-000000000001',
  bob: '41000000-0000-4000-8000-000000000002',
  carol: '41000000-0000-4000-8000-000000000003',
};

async function applyMigrations(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create schema auth;
    grant usage on schema auth to anon, authenticated;

    create table auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb not null default '{}'::jsonb
    );

    create function auth.uid()
    returns uuid
    language sql
    stable
    as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;

    alter default privileges in schema public
      grant all on tables to anon, authenticated;
    alter default privileges in schema public
      grant all on sequences to anon, authenticated;
  `);

  const names = (await readdir(MIGRATIONS))
    .filter((name) => name.endsWith('.sql'))
    .sort();

  for (const name of names) {
    let sql = await readFile(join(MIGRATIONS, name), 'utf8');

    if (name === '20260727000100_initial_schema.sql') {
      sql = sql
        .replace(/create extension if not exists pgcrypto;\s*/g, '')
        .replace(/create extension if not exists pg_trgm;\s*/g, '')
        .replace(
          /create index transactions_description_trgm_idx[\s\S]*?;\s*/g,
          '',
        );
    }

    await db.exec(sql);
  }
}

async function asUser(db, userId, fn) {
  await db.exec(
    `set request.jwt.claim.sub = '${userId}'; set role authenticated;`,
  );
  try {
    return await fn();
  } finally {
    await db.exec(`reset role; reset request.jwt.claim.sub;`);
  }
}

async function withDb(run) {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await db.exec(`
      insert into auth.users (id, email) values
        ('${ids.alice}', 'alice@example.com'),
        ('${ids.bob}', 'bob@example.com'),
        ('${ids.carol}', 'carol@example.com');
    `);

    const { rows } = await db.query(
      `select user_id, household_id
         from household_members
        where user_id in ($1, $2, $3)
        order by user_id`,
      [ids.alice, ids.bob, ids.carol],
    );
    const households = Object.fromEntries(
      rows.map((row) => [row.user_id, row.household_id]),
    );

    await run(db, households);
  } finally {
    await db.close();
  }
}

test('plans are seeded at the chosen prices with unlimited seats', async () => {
  await withDb(async (db) => {
    const { rows } = await db.query(
      `select identifier, billing_period, price_cents, currency, seat_limit
         from subscription_plans
        order by identifier`,
    );

    assert.deepEqual(rows, [
      {
        identifier: 'premium_annual',
        billing_period: 'annual',
        price_cents: 5000,
        currency: 'USD',
        seat_limit: null,
      },
      {
        identifier: 'premium_monthly',
        billing_period: 'monthly',
        price_cents: 700,
        currency: 'USD',
        seat_limit: null,
      },
    ]);
  });
});

test('new households start free while pre-cutover households are grandfathered indefinitely', async () => {
  await withDb(async (db, households) => {
    const { rows: settings } = await db.query(
      `select billing_cutover_at from subscription_settings where id = true`,
    );
    const cutover = settings[0].billing_cutover_at;
    const oldHousehold = '51000000-0000-4000-8000-000000000001';

    await db.query(
      `insert into households (id, name, created_at)
       values ($1, 'Grandfathered family', $2::timestamptz - interval '1 second')`,
      [oldHousehold, cutover],
    );

    const { rows: oldEntitlement } = await db.query(
      `select household_id, status, source, plan_id, period_end
         from household_entitlements
        where household_id = $1`,
      [oldHousehold],
    );
    assert.deepEqual(oldEntitlement, [{
      household_id: oldHousehold,
      status: 'active',
      source: 'grandfathered',
      plan_id: null,
      period_end: null,
    }]);

    const { rows: newEntitlement } = await db.query(
      `select status, source, plan_id, period_end
         from household_entitlements
        where household_id = $1`,
      [households[ids.alice]],
    );
    assert.deepEqual(newEntitlement, [{
      status: 'free',
      source: 'system',
      plan_id: null,
      period_end: null,
    }]);

    // Simulate the existing household being a pre-cutover household and prove
    // that the single server-side helper is the authorization predicate.
    await db.query(
      `update household_entitlements
          set status = 'active', source = 'grandfathered'
        where household_id = $1`,
      [households[ids.alice]],
    );

    const { rows: entitled } = await asUser(db, ids.alice, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(entitled, [{ current_entitled_household_ids: households[ids.alice] }]);

    await db.query(
      `update household_entitlements
          set status = 'active', period_end = now() - interval '1 second'
        where household_id = $1`,
      [households[ids.alice]],
    );
    const { rows: expired } = await asUser(db, ids.alice, () =>
      db.query(`select * from current_entitled_household_ids()`),
    );
    assert.deepEqual(expired, []);
  });
});

test('free, lapsed, and refunded households are not entitled while active grace states are', async () => {
  await withDb(async (db, households) => {
    const householdId = households[ids.alice];

    for (const status of ['free', 'lapsed', 'refunded']) {
      await db.query(
        `update household_entitlements
            set status = $1, source = 'manual', period_start = now(), period_end = now() + interval '1 day'
          where household_id = $2`,
        [status, householdId],
      );
      const { rows } = await asUser(db, ids.alice, () =>
        db.query(`select * from current_entitled_household_ids()`),
      );
      assert.deepEqual(rows, [], `status ${status} must not be entitled`);
    }

    for (const status of ['trialing', 'active', 'cancelling', 'past_due']) {
      await db.query(
        `update household_entitlements
            set status = $1, source = 'manual', period_start = now(), period_end = now() + interval '1 day'
          where household_id = $2`,
        [status, householdId],
      );
      const { rows } = await asUser(db, ids.alice, () =>
        db.query(`select * from current_entitled_household_ids()`),
      );
      assert.deepEqual(rows, [{ current_entitled_household_ids: householdId }],
        `status ${status} must be entitled during its period`);
    }
  });
});

test('seat limits block only the next invitation or acceptance and evict nobody', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];

    const { rows: created } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );
    await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
    );

    // Create the next invitation while unlimited, then lower the override.
    // This proves acceptance has its own transition check as well.
    const { rows: nextInvite } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('carol@example.com')`),
    );

    await db.query(
      `update household_entitlements
          set seat_limit_override = 1
        where household_id = $1`,
      [targetHousehold],
    );

    const { rows: membersBefore } = await db.query(
      `select count(*)::integer as count
         from household_members
        where household_id = $1`,
      [targetHousehold],
    );
    assert.deepEqual(membersBefore, [{ count: 2 }]);

    await assert.rejects(
      asUser(db, ids.alice, () =>
        db.query(`select * from create_family_invitation('new@example.com')`),
      ),
      /reached its member limit/i,
    );

    await assert.rejects(
      asUser(db, ids.carol, () =>
        db.query(`select * from accept_family_invitation($1)`, [nextInvite[0].token]),
      ),
      /reached its member limit/i,
    );

    const { rows: membersAfter } = await db.query(
      `select count(*)::integer as count
         from household_members
        where household_id = $1`,
      [targetHousehold],
    );
    assert.deepEqual(membersAfter, [{ count: 2 }]);
  });
});

test('authenticated clients can read entitlements but cannot write them', async () => {
  await withDb(async (db, households) => {
    await asUser(db, ids.alice, async () => {
      const { rows } = await db.query(
        `select household_id from household_entitlements where household_id = $1`,
        [households[ids.alice]],
      );
      assert.deepEqual(rows, [{ household_id: households[ids.alice] }]);

      await assert.rejects(
        db.query(
          `update household_entitlements
              set status = 'active'
            where household_id = $1`,
          [households[ids.alice]],
        ),
        /permission denied|new row violates row-level security/i,
      );
    });
  });
});
