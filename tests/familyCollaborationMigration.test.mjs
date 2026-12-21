// P6.2-P6.4: populated joins, separation, review assignment, activity, and budgets.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import nodeTest from 'node:test';
import { fileURLToPath } from 'node:url';
import { PGlite } from '@electric-sql/pglite';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const test = (name, fn) => nodeTest(name, { concurrency: false }, fn);
const ids = {
  alice: '41000000-0000-4000-8000-000000000001',
  bob: '41000000-0000-4000-8000-000000000002',
  carol: '41000000-0000-4000-8000-000000000003',
};
let databaseSequence = 0;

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
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    alter default privileges in schema public grant all on tables to anon, authenticated;
    alter default privileges in schema public grant all on sequences to anon, authenticated;
  `);

  for (const name of (await readdir(MIGRATIONS)).filter((item) => item.endsWith('.sql')).sort()) {
    let sql = await readFile(join(MIGRATIONS, name), 'utf8');
    if (name === '20260727000100_initial_schema.sql') {
      sql = sql
        .replace(/create extension if not exists pgcrypto;\s*/g, '')
        .replace(/create extension if not exists pg_trgm;\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }
}

async function asUser(db, userId, fn) {
  await db.exec(`set request.jwt.claim.sub = '${userId}'; set role authenticated;`);
  try {
    return await fn();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;');
  }
}

async function withDb(run) {
  const db = new PGlite(
    `memory://family-collaboration-${process.pid}-${databaseSequence++}`,
  );
  await db.waitReady;
  try {
    await applyMigrations(db);
    await db.exec(`
      insert into auth.users (id, email) values
        ('${ids.alice}', 'alice@example.com'),
        ('${ids.bob}', 'bob@example.com'),
        ('${ids.carol}', 'carol@example.com');
    `);
    const { rows } = await db.query(
      `select user_id, household_id from household_members
       where user_id in ($1, $2, $3) order by user_id`,
      [ids.alice, ids.bob, ids.carol],
    );
    await run(db, Object.fromEntries(rows.map((row) => [row.user_id, row.household_id])));
  } finally {
    await db.close();
  }
}

async function insertAccount(db, householdId, ownerId, name, visibility = 'family', mask = null) {
  const { rows } = await db.query(
    `insert into accounts
       (household_id, owner_user_id, name, mask, type, current_balance_cents, is_asset, is_manual, visibility)
     values ($1, $2, $3, $4, 'depository', 100000, true, true, $5)
     returning id`,
    [householdId, ownerId, name, mask, visibility],
  );
  return rows[0].id;
}

async function insertLinkedAccount(db, householdId, ownerId, name, visibility, suffix) {
  const { rows: items } = await db.query(
    `insert into plaid_items
       (household_id, owner_user_id, plaid_item_id, plaid_institution_id, institution_name)
     values ($1, $2, $3, 'ins_first_platypus', 'First Platypus Bank') returning id`,
    [householdId, ownerId, `item-${suffix}`],
  );
  const { rows: accounts } = await db.query(
    `insert into accounts
       (household_id, owner_user_id, plaid_item_id, plaid_account_id, name, mask, type, current_balance_cents, is_asset, visibility)
     values ($1, $2, $3, $4, $5, '1234', 'depository', 100000, true, $6)
     returning id`,
    [householdId, ownerId, items[0].id, `account-${suffix}`, name, visibility],
  );
  return accounts[0].id;
}

async function seedTransaction(db, householdId, accountId, description = 'Family purchase') {
  const { rows: categories } = await db.query(
    `select id from categories where household_id = $1 order by id limit 1`,
    [householdId],
  );
  const { rows } = await db.query(
    `insert into transactions
       (household_id, account_id, date, amount_cents, description, category_id)
     values ($1, $2, '2026-08-01', -1200, $3, $4)
     returning id`,
    [householdId, accountId, description, categories[0].id],
  );
  return rows[0].id;
}

async function inviteAndJoinEmpty(db, ownerId, email) {
  const { rows } = await asUser(db, ownerId, () =>
    db.query(`select * from create_family_invitation($1)`, [email]),
  );
  const userId = email.startsWith('bob') ? ids.bob : ids.carol;
  await asUser(db, userId, () =>
    db.query(`select * from accept_family_invitation($1)`, [rows[0].token]),
  );
}

async function populatedInvitationScenario() {
  await withDb(async (db, households) => {
    const target = households[ids.alice];
    const source = households[ids.bob];
    const targetAccount = await insertLinkedAccount(db, target, ids.alice, 'Shared checking', 'family', 'target');
    const sourceAccount = await insertLinkedAccount(db, source, ids.bob, 'Bob checking', 'private', 'source');
    const sourceTransaction = await seedTransaction(db, source, sourceAccount, 'Bob grocery');

    const { rows: invitation } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );
    const { rows: previewRows } = await asUser(db, ids.bob, () =>
      db.query(`select family_migration_preview($1) as preview`, [invitation[0].token]),
    );
    assert.equal(previewRows[0].preview.kind, 'migration');
    assert.equal(previewRows[0].preview.source.accountCount, 1);
    assert.equal(previewRows[0].preview.source.transactionCount, 1);
    assert.equal(previewRows[0].preview.duplicateCandidates.length, 1);

    const { rows: migrated } = await asUser(db, ids.bob, () =>
      db.query(
        `select migrate_family_invitation($1, $2::jsonb, $3::jsonb) as result`,
        [invitation[0].token, JSON.stringify({ [sourceAccount]: 'family' }), JSON.stringify({ [sourceAccount]: 'merge' })],
      ),
    );
    assert.deepEqual(migrated[0].result, {
      householdId: target,
      accountsMoved: 1,
      duplicatesMerged: 1,
    });

    const { rows: state } = await db.query(
      `select
         (select household_id from profiles where id = $1) as bob_household,
         (select count(*)::int from household_members where user_id = $1) as memberships,
         (select household_id from accounts where id = $2) as account_household,
         (select visibility from accounts where id = $2) as visibility,
         (select household_id from transactions where id = $3) as transaction_household,
         (select account_id from transactions where id = $3) as transaction_account,
         (select deleted_at is not null from accounts where id = $2) as source_archived`,
      [ids.bob, sourceAccount, sourceTransaction],
    );
    assert.deepEqual(state, [{
      bob_household: target,
      memberships: 1,
      account_household: target,
      visibility: 'family',
      transaction_household: target,
      transaction_account: targetAccount,
      source_archived: true,
    }]);
    assert.ok(targetAccount);
    const { rows: activity } = await asUser(db, ids.bob, () =>
      db.query(`select event_type from get_family_activity(50)`),
    );
    assert.ok(activity.some((row) => row.event_type === 'family_migration_completed'));
    assert.equal((await db.query(`select id from households where id = $1`, [source])).rows.length, 0);
  });
}

async function departureScenario() {
  await withDb(async (db, households) => {
    const target = households[ids.alice];
    await inviteAndJoinEmpty(db, ids.alice, 'bob@example.com');
    const bobAccount = await insertAccount(db, target, ids.bob, 'Bob shared card', 'family');
    await seedTransaction(db, target, bobAccount, 'Bob shared purchase');

    const { rows: left } = await asUser(db, ids.bob, () =>
      db.query(`select leave_family('{}'::jsonb) as result`),
    );
    const newHousehold = left[0].result.newHouseholdId;
    assert.notEqual(newHousehold, target);
    assert.equal(left[0].result.accountsMoved, 1);
    assert.equal((await db.query(`select household_id from accounts where id = $1`, [bobAccount])).rows[0].household_id, newHousehold);
    assert.equal((await db.query(`select count(*)::int as count from household_members where household_id = $1`, [target])).rows[0].count, 1);
  });

  await withDb(async (db, households) => {
    const target = households[ids.alice];
    await inviteAndJoinEmpty(db, ids.alice, 'bob@example.com');
    const bobAccount = await insertAccount(db, target, ids.bob, 'Bob account to transfer', 'family');
    const { rows: removed } = await asUser(db, ids.alice, () =>
      db.query(
        `select remove_family_member($1, $2::jsonb) as result`,
        [ids.bob, JSON.stringify({ [bobAccount]: `transfer:${ids.alice}` })],
      ),
    );
    assert.equal(removed[0].result.accountsTransferred, 1);
    const { rows: owner } = await db.query(`select owner_user_id, household_id from accounts where id = $1`, [bobAccount]);
    assert.deepEqual(owner, [{ owner_user_id: ids.alice, household_id: target }]);
    assert.equal((await db.query(`select count(*)::int as count from household_members where user_id = $1`, [ids.bob])).rows[0].count, 1);
  });
}

async function coordinationScenario() {
  await withDb(async (db, households) => {
    const target = households[ids.alice];
    await inviteAndJoinEmpty(db, ids.alice, 'bob@example.com');
    const shared = await insertAccount(db, target, ids.alice, 'Family account', 'family');
    const privateAccount = await insertAccount(db, target, ids.alice, 'Alice private', 'private');
    await db.query(
      `insert into account_balances (household_id, account_id, date, balance_cents)
       values ($1, $2, '2026-08-01', 100000), ($1, $3, '2026-08-01', 100000)`,
      [target, shared, privateAccount],
    );
    const transaction = await seedTransaction(db, target, shared, 'Review me');
    await seedTransaction(db, target, privateAccount, 'Private review');
    const { rows: category } = await db.query(`select category_id from transactions where id = $1`, [transaction]);
    const { rows: plan } = await db.query(
      `insert into budget_category_plans (household_id, category_id, month, planned_cents, created_by_user_id)
       values ($1, $2, '2026-08-01', 50000, $3) returning id`,
      [target, category[0].category_id, ids.alice],
    );

    await asUser(db, ids.alice, () => db.query(`update transactions set needs_review = true where id = $1`, [transaction]));
    await asUser(db, ids.alice, () => db.query(`select * from assign_transaction_review($1, $2)`, [transaction, ids.bob]));
    await asUser(db, ids.bob, () => db.query(`select * from record_budget_contribution($1, 2500, 'August share')`, [plan[0].id]));

    const { rows: assigned } = await db.query(`select review_assignee_user_id from transactions where id = $1`, [transaction]);
    assert.equal(assigned[0].review_assignee_user_id, ids.bob);
    const { rows: contribution } = await asUser(db, ids.alice, () =>
      db.query(`select amount_cents, user_id, note from get_budget_contributions('2026-08-01')`),
    );
    assert.deepEqual(contribution, [{ amount_cents: 2500, user_id: ids.bob, note: 'August share' }]);

    const { rows: familyNetWorth } = await asUser(db, ids.bob, () =>
      db.query(`select net_cents from net_worth_series('2026-08-01', '2026-08-01', 'family')`),
    );
    const { rows: myNetWorth } = await asUser(db, ids.alice, () =>
      db.query(`select net_cents from net_worth_series('2026-08-01', '2026-08-01', 'my')`),
    );
    assert.deepEqual(familyNetWorth, [{ net_cents: 100000 }]);
    assert.deepEqual(myNetWorth, [{ net_cents: 200000 }]);

    const { rows: activity } = await asUser(db, ids.alice, () =>
      db.query(`select event_type from get_family_activity(100)`),
    );
    assert.ok(activity.some((row) => row.event_type === 'transaction_review_changed'));
    assert.ok(activity.some((row) => row.event_type === 'budget_contribution_changed'));
  });
}

async function ownerControlsScenario() {
  await withDb(async (db, households) => {
    const target = households[ids.alice];
    await inviteAndJoinEmpty(db, ids.alice, 'bob@example.com');
    const shared = await insertAccount(db, target, ids.alice, 'Alice shared account', 'family');
    await db.query(
      `insert into account_balances (household_id, account_id, date, balance_cents)
       values ($1, $2, '2026-08-01', 100000)`,
      [target, shared],
    );

    await asUser(db, ids.bob, () =>
      db.query(`update accounts set name = 'Bob renamed it' where id = $1`, [shared]),
    );
    await asUser(db, ids.bob, () =>
      db.query(`update account_balances set balance_cents = 1 where account_id = $1`, [shared]),
    );

    const { rows: visible } = await asUser(db, ids.bob, () =>
      db.query(`select name from accounts where id = $1`, [shared]),
    );
    assert.deepEqual(visible, [{ name: 'Alice shared account' }]);
    const { rows: balance } = await db.query(
      `select balance_cents from account_balances where account_id = $1`,
      [shared],
    );
    assert.deepEqual(balance, [{ balance_cents: 100000 }]);
  });
}

test('family collaboration migration, separation, coordination, and ownership controls', async () => {
  await populatedInvitationScenario();
  await departureScenario();
  await coordinationScenario();
  await ownerControlsScenario();
});
