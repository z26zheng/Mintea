import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const targetMigration = '20261221003700_budget_irregular_targets.sql';
const alice = '9dbbbb00-0000-4000-8000-000000000001';
const bob = '9dbbbb00-0000-4000-8000-000000000002';
const partner = '9dbbbb00-0000-4000-8000-000000000003';
const verifiedSession = '9dbbbb00-0000-4000-8000-000000000004';

async function asUser(db, user, run, claims = { aal: 'aal1' }) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set request.jwt.claims = '${JSON.stringify(claims)}'; set role authenticated;`);
  try {
    return await run();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub; reset request.jwt.claims');
  }
}

async function runMigrationsBeforeTarget(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users (
      id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
    create function auth.uid() returns uuid language sql stable as $$
      select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
    $$;
    alter default privileges in schema public grant all on tables to anon, authenticated;
  `);
  for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql') && name < targetMigration).sort()) {
    let sql = await readFile(new URL(file, migrations), 'utf8');
    if (file === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }
}

async function insertTarget(db, household, category, start, due, total = 100001, opening = 0) {
  const { rows: [row] } = await db.query(`
    insert into public.budget_irregular_targets
      (household_id, category_id, start_month, due_month, target_cents, opening_cents)
    values ($1, $2, $3, $4, $5, $6) returning id
  `, [household, category, start, due, total, opening]);
  return row.id;
}

test('irregular schedules are household-scoped, MFA-gated and cannot overlap a category month', async () => {
  const db = new PGlite();
  try {
    await runMigrationsBeforeTarget(db);
    await db.query(`insert into auth.users (id, email) values
      ($1, 'alice@example.test'), ($2, 'bob@example.test'), ($3, 'partner@example.test')`, [alice, bob, partner]);
    const { rows: [household] } = await db.query('select household_id as id from public.profiles where id = $1', [alice]);
    const { rows: categoryRows } = await db.query(
      "select id, name from public.categories where household_id = $1 and name in ('Groceries','Paycheck')", [household.id],
    );
    const groceries = categoryRows.find(({ name }) => name === 'Groceries').id;
    const paycheck = categoryRows.find(({ name }) => name === 'Paycheck').id;
    await db.query(`insert into public.budget_category_plans
      (household_id, category_id, month, planned_cents, carry_forward_cents)
      values ($1, $2, '2027-01-01', 10001, 501)`, [household.id, groceries]);
    await db.query("insert into public.household_members (household_id, user_id, role) values ($1, $2, 'member')", [household.id, partner]);
    await db.exec(await readFile(new URL(targetMigration, migrations), 'utf8'));

    await asUser(db, alice, async () => {
      assert.deepEqual((await db.query('select planned_cents, carry_forward_cents, bucket_type from public.budget_category_plans')).rows, [
        { planned_cents: 10001, carry_forward_cents: 501, bucket_type: 'flexible' },
      ]);
      await db.query("update public.budget_category_plans set bucket_type = 'fixed'");
      assert.deepEqual((await db.query('select planned_cents, carry_forward_cents from public.budget_category_plans')).rows, [
        { planned_cents: 10001, carry_forward_cents: 501 },
      ]);
    });

    const first = await asUser(db, alice, () => insertTarget(db, household.id, groceries, '2027-01-01', '2027-03-01'));
    const second = await asUser(db, alice, () => insertTarget(db, household.id, groceries, '2027-04-01', '2027-06-01'));
    await asUser(db, alice, async () => {
      await assert.rejects(insertTarget(db, household.id, groceries, '2027-03-01', '2027-04-01'), /duplicate key/);
      await assert.rejects(db.query(
        "update public.budget_irregular_targets set start_month = '2027-03-01' where id = $1", [second],
      ), /duplicate key/);
      await assert.rejects(insertTarget(db, household.id, groceries, '2027-01-15', '2027-01-15'), /check constraint/);
      await assert.rejects(insertTarget(db, household.id, groceries, '2030-01-01', '2035-01-01'), /check constraint/);
      await assert.rejects(insertTarget(db, household.id, groceries, '2027-08-01', '2027-09-01', 500, 501), /check constraint/);
      await assert.rejects(insertTarget(db, household.id, paycheck, '2027-08-01', '2027-09-01'), /row-level security/);
      await assert.rejects(db.query('select target_id from public.budget_irregular_target_months'), /permission denied/);
      const { rows: [row] } = await db.query("select start_month::text as start from public.budget_irregular_targets where id = $1", [second]);
      assert.equal(row.start, '2027-04-01');
    });
    assert.equal((await db.query('select count(*)::int as n from public.budget_irregular_target_months')).rows[0].n, 6);

    await asUser(db, bob, async () => {
      assert.deepEqual((await db.query('select id from public.budget_irregular_targets')).rows, []);
      await assert.rejects(insertTarget(db, household.id, groceries, '2027-08-01', '2027-09-01'), /row-level security/);
    });
    await asUser(db, partner, async () => {
      assert.deepEqual((await db.query('select id from public.budget_irregular_targets')).rows, []);
    });
    await db.query('update public.profiles set household_id = $1 where id = $2', [household.id, partner]);
    await asUser(db, partner, async () => {
      assert.equal((await db.query('select id from public.budget_irregular_targets')).rows.length, 2);
    });

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [partner]);
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [verifiedSession, partner]);
    await asUser(db, partner, async () => {
      assert.deepEqual((await db.query('select id from public.budget_irregular_targets')).rows, []);
      await assert.rejects(insertTarget(db, household.id, groceries, '2027-08-01', '2027-09-01'), /row-level security/);
    });
    await asUser(db, partner, async () => {
      await db.query('delete from public.budget_irregular_targets where id = $1', [first]);
      await insertTarget(db, household.id, groceries, '2027-01-01', '2027-02-01');
    }, { aal: 'aal2', session_id: verifiedSession });
    assert.equal((await db.query('select count(*)::int as n from public.budget_irregular_target_months')).rows[0].n, 5);
  } finally {
    await db.close();
  }
});

test('history reset and carry copy recheck Family spending and plan eligibility atomically', async () => {
  const db = new PGlite();
  const first = '9dbbbb00-0000-4000-8000-000000000010';
  const second = '9dbbbb00-0000-4000-8000-000000000011';
  const scheduled = '9dbbbb00-0000-4000-8000-000000000012';
  const account = '9dbbbb00-0000-4000-8000-000000000013';
  const privateAccount = '9dbbbb00-0000-4000-8000-000000000014';
  const month = '2026-11-01';
  try {
    await runMigrationsBeforeTarget(db);
    await db.exec(await readFile(new URL(targetMigration, migrations), 'utf8'));
    await db.exec(await readFile(new URL('20261221010000_review_budget_history_reset.sql', migrations), 'utf8'));
    await db.exec(await readFile(new URL('20261221010600_commit_reviewed_budget_inputs.sql', migrations), 'utf8'));
    await db.exec(await readFile(new URL('20261221011100_commit_reviewed_weekly_budget_cap.sql', migrations), 'utf8'));
    await db.query(`insert into auth.users (id, email) values
      ($1, 'reset-alice@example.test'), ($2, 'reset-bob@example.test'), ($3, 'reset-partner@example.test')`, [alice, bob, partner]);
    const { rows: [home] } = await db.query('select household_id as id from public.profiles where id = $1', [alice]);
    await db.query("insert into public.household_members (household_id, user_id, role) values ($1, $2, 'member')", [home.id, partner]);
    await db.query('update public.profiles set household_id = $1 where id = $2', [home.id, partner]);
    const { rows: [group] } = await db.query("select id from category_groups where household_id = $1 and type = 'expense' limit 1", [home.id]);
    await db.query(`insert into public.categories (id, household_id, group_id, name)
      values ($1, $4, $5, 'First'), ($2, $4, $5, 'Second'), ($3, $4, $5, 'Scheduled')`, [first, second, scheduled, home.id, group.id]);
    await db.query(`insert into public.accounts (id, household_id, name, owner_user_id, visibility, is_manual)
      values ($1, $3, 'Family', $4, 'family', true), ($2, $3, 'Private', $4, 'private', true)`, [account, privateAccount, home.id, alice]);
    await db.query(`insert into public.budget_category_plans (household_id, category_id, month, planned_cents, carry_forward_cents, bucket_type)
      values ($1, $2, $4, 1500, 500, 'fixed'), ($1, $3, $4, 2500, 0, 'flexible')`, [home.id, first, scheduled, month]);
    const target = await asUser(db, alice, () => insertTarget(db, home.id, scheduled, month, month));
    await db.query('insert into public.budget_month_caps (household_id, month, cap_cents) values ($1, $2, 4500)', [home.id, month]);

    async function entry(category, planned_cents) {
      const { rows: [revision] } = await db.query(`select category.updated_at::text as category_updated_at,
        plan.id as expected_id, plan.updated_at::text as expected_updated_at
        from categories category left join budget_category_plans plan on plan.category_id = category.id and plan.month = $2
        where category.id = $1`, [category, month]);
      return { category_id: category, planned_cents, ...revision };
    }
    const revision = async (start = '2026-08-01', end = '2026-10-31') => asUser(db, alice, async () => (await db.query(
      'select public.read_budget_source_revision($1, $2, $3) as token', [home.id, start, end],
    )).rows[0].token);
    let reviewedRevision = await revision();
    const apply = (entries, accounts = [account], token = reviewedRevision) => db.query(
      'select public.apply_budget_history_reset($1, $2, $3, $4, $5) as changed', [home.id, month, accounts, JSON.stringify(entries), token],
    );
    const plan = async (category) => (await db.query(`select planned_cents, carry_forward_cents, bucket_type
      from budget_category_plans where category_id = $1 and month = $2`, [category, month])).rows[0];
    const reviewed = [await entry(first, 1234), await entry(second, 567)];
    await asUser(db, alice, () => assert.rejects(db.query('select public.apply_budget_history_reset($1, $2, $3, $4)',
      [home.id, month, [account], JSON.stringify(reviewed)]), /fresh history preview/));
    await asUser(db, bob, () => assert.rejects(db.query('select public.read_budget_source_revision($1, $2, $3)',
      [home.id, '2026-08-01', '2026-10-31']), /household access/));
    await asUser(db, bob, () => assert.rejects(apply(reviewed), /household access/));
    await asUser(db, partner, () => assert.rejects(apply(reviewed, [account, privateAccount]), /Family account access changed/));
    await asUser(db, alice, () => assert.rejects(apply([reviewed[0], { ...reviewed[1], planned_cents: 0 }]), /valid amounts/));
    await asUser(db, alice, () => assert.rejects(apply([reviewed[0], reviewed[0]]), /distinct limits/));
    const scheduledEntry = await entry(scheduled, 901);
    await asUser(db, alice, () => assert.rejects(apply([reviewed[0], scheduledEntry]), /limits or categories changed/));

    // A later item conflicts with a concurrent insert. The earlier update must roll back.
    await db.query('insert into public.budget_category_plans (household_id, category_id, month, planned_cents) values ($1, $2, $3, 888)', [home.id, second, month]);
    await asUser(db, partner, () => assert.rejects(apply(reviewed), /limits or categories changed/));
    assert.deepEqual(await plan(first), { planned_cents: 1500, carry_forward_cents: 500, bucket_type: 'fixed' });
    assert.equal((await plan(second)).planned_cents, 888);
    await db.query('delete from public.budget_category_plans where category_id = $1', [second]);

    const stale = await entry(first, 1300);
    await db.query('update public.budget_category_plans set planned_cents = 1567 where category_id = $1', [first]);
    await asUser(db, partner, () => assert.rejects(apply([stale]), /limits or categories changed/));
    await db.query('update public.categories set exclude_from_budget = true where id = $1', [second]);
    reviewedRevision = await revision();
    const excluded = await entry(second, 567);
    await asUser(db, partner, () => assert.rejects(apply([excluded]), /limits or categories changed/));
    await db.query('update public.categories set exclude_from_budget = false where id = $1', [second]);
    reviewedRevision = await revision();
    const fresh = [await entry(first, 1234), await entry(second, 567)];
    await asUser(db, alice, () => db.query("update public.accounts set visibility = 'private' where id = $1", [account]));
    await asUser(db, partner, () => assert.rejects(apply(fresh), /Family account access changed/));
    await asUser(db, alice, () => db.query("update public.accounts set visibility = 'family' where id = $1", [account]));

    const addPurchase = async (accountId, day, amount) => (await db.query(`insert into transactions
      (household_id, account_id, date, amount_cents, description, category_id)
      values ($1, $2, $3, $4, 'Synthetic expense', $5) returning id`, [home.id, accountId, day, amount, first])).rows[0].id;
    await addPurchase(privateAccount, '2026-09-15', -700);
    assert.equal(await revision(), reviewedRevision, 'private ledger edits cannot affect the shared revision');
    const purchase = await addPurchase(account, '2026-09-15', -701);
    await db.transaction(async (tx) => {
      await tx.query('update transactions set amount_cents = amount_cents where id = $1', [purchase]);
      const { rows } = await tx.query(`select mode from pg_locks where locktype = 'advisory' and pid = pg_backend_pid() and granted`);
      assert.ok(rows.some(({ mode }) => mode === 'ShareLock'), 'ledger changes take a shared transaction lock');
    });
    await asUser(db, partner, () => assert.rejects(apply(fresh), /Family spending or budget eligibility changed/));
    assert.equal((await plan(first)).planned_cents, 1567);
    assert.equal(await plan(second), undefined);
    reviewedRevision = await revision();
    await db.query('update transactions set is_pending = true where id = $1', [purchase]);
    await asUser(db, partner, () => assert.rejects(apply(fresh), /Family spending or budget eligibility changed/));
    await db.query('update transactions set is_pending = false where id = $1', [purchase]);
    assert.equal(await revision(), reviewedRevision);
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [partner]);
    await asUser(db, partner, () => assert.rejects(apply(fresh), /Verify your account/));
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [verifiedSession, partner]);
    const result = await asUser(db, partner, () => apply(fresh), { aal: 'aal2', session_id: verifiedSession });
    assert.deepEqual(result.rows, [{ changed: 2 }]);
    assert.deepEqual(await plan(first), { planned_cents: 1234, carry_forward_cents: 0, bucket_type: 'fixed' });
    assert.deepEqual(await plan(second), { planned_cents: 567, carry_forward_cents: 0, bucket_type: 'flexible' });
    assert.equal((await plan(scheduled)).planned_cents, 2500);
    assert.deepEqual((await db.query('select id, target_cents from budget_irregular_targets')).rows, [{ id: target, target_cents: 100001 }]);
    assert.deepEqual((await db.query('select cap_cents from budget_month_caps')).rows, [{ cap_cents: 4500 }]);

    const next = '2026-12-01';
    await db.query('update categories set rollover_enabled = true where id = $1', [first]);
    const copyEntry = async (category, planned, carry, include = true) => {
      const current = await entry(category, planned);
      return { category_id: category, planned_cents: planned, carry_forward_cents: carry, include_carry: include,
        category_updated_at: current.category_updated_at, source_id: current.expected_id, source_updated_at: current.expected_updated_at };
    };
    const copy = (entries, token) => db.query('select public.apply_reviewed_budget_copy($1, $2, $3, $4) as changed',
      [home.id, next, JSON.stringify(entries), token]);
    const sourceRevision = () => revision('2026-11-01', '2026-11-30');
    const attempted = [await copyEntry(first, 2145, 911), await copyEntry(second, 600, 0, false)];
    const carryToken = await sourceRevision();
    const novPurchase = await addPurchase(account, '2026-11-15', -101);
    await asUser(db, alice, () => assert.rejects(copy(attempted, carryToken), /Family spending/));
    assert.deepEqual((await db.query('select id from budget_category_plans where month = $1', [next])).rows, []);
    const updatedCarryToken = await sourceRevision();
    await db.query('update transactions set date = $1 where id = $2', ['2026-12-01', novPurchase]);
    await asUser(db, alice, () => assert.rejects(copy(attempted, updatedCarryToken), /Family spending/));
    assert.equal(await sourceRevision(), carryToken);

    const newTarget = await asUser(db, alice, () => insertTarget(db, home.id, second, next, next));
    await asUser(db, alice, () => assert.rejects(copy(attempted, carryToken), /category eligibility changed/));
    assert.deepEqual((await db.query('select id from budget_category_plans where month = $1', [next])).rows, []);
    await db.query('delete from budget_irregular_targets where id = $1', [newTarget]);
    await db.query('update budget_category_plans set planned_cents = 1255 where category_id = $1 and month = $2', [first, month]);
    await asUser(db, alice, () => assert.rejects(copy(attempted, carryToken), /limits.*changed/));
    const latest = [await copyEntry(first, 2166, 911), await copyEntry(second, 600, 0, false)];
    await db.query('insert into budget_category_plans (household_id, category_id, month, planned_cents) values ($1, $2, $3, 999)', [home.id, second, next]);
    assert.deepEqual((await asUser(db, alice, () => copy(latest, carryToken))).rows, [{ changed: 1 }]);
    assert.deepEqual((await db.query('select planned_cents, carry_forward_cents, bucket_type from budget_category_plans where month = $1 order by category_id', [next])).rows, [
      { planned_cents: 2166, carry_forward_cents: 911, bucket_type: 'fixed' }, { planned_cents: 999, carry_forward_cents: 0, bucket_type: 'flexible' },
    ]);
  } finally {
    await db.close();
  }
});

test('weekly cap commits reject changed allocations, targets, actuals and cap rows', async () => {
  const db = new PGlite();
  const month = '2024-05-01';
  try {
    await runMigrationsBeforeTarget(db);
    for (const file of [targetMigration, '20261221010000_review_budget_history_reset.sql',
      '20261221010600_commit_reviewed_budget_inputs.sql', '20261221011100_commit_reviewed_weekly_budget_cap.sql']) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    await db.query("insert into auth.users (id, email) values ($1, 'weekly-alice@example.test'), ($2, 'weekly-partner@example.test')", [alice, partner]);
    const { rows: [home] } = await db.query('select household_id as id from public.profiles where id = $1', [alice]);
    await db.query("insert into public.household_members (household_id, user_id, role) values ($1, $2, 'member')", [home.id, partner]);
    await db.query('update public.profiles set household_id = $1 where id = $2', [home.id, partner]);
    const { rows: [{ id: groceries }] } = await db.query("select id from public.categories where household_id = $1 and name = 'Groceries'", [home.id]);
    const { rows: [plan] } = await db.query(`
      insert into public.budget_category_plans (household_id, category_id, month, planned_cents)
      values ($1, $2, $3, 4000) returning id
    `, [home.id, groceries, month]);
    const { rows: [cash, privateCash] } = await db.query(`
      insert into public.accounts (household_id, name, owner_user_id, visibility, is_manual)
      values ($1, 'Shared', $2, 'family', true), ($1, 'Partner private', $3, 'private', true) returning id
    `, [home.id, alice, partner]);
    const { rows: [cap] } = await db.query(`
      insert into public.budget_month_caps (household_id, month, cap_cents)
      values ($1, $2, 4500) returning cap_cents, updated_at::text as updated_at
    `, [home.id, month]);
    const read = async (targetMonth = month) => (await db.query(
      'select * from public.read_weekly_budget_review_revision($1, $2)', [home.id, targetMonth],
    )).rows[0].revision;
    const commit = (token, expected = cap, targetMonth = month) => db.query(
      'select public.apply_reviewed_weekly_budget_cap($1, $2, $3, $4, $5, $6)',
      [home.id, targetMonth, 6200, token, expected?.cap_cents ?? null, expected?.updated_at ?? null],
    );
    const post = (account) => db.query(`
      insert into public.transactions (household_id, account_id, category_id, date, currency, amount_cents, description)
      values ($1, $2, $3, '2024-05-10', 'USD', -500, 'Weekly fixture')
    `, [home.id, account, groceries]);
    await asUser(db, alice, async () => {
      const reviewed = await read();
      assert.match(reviewed, /^[0-9a-f]{64}$/);
      await db.transaction(async (tx) => {
        await tx.query("update public.budget_category_plans set bucket_type = 'fixed' where id = $1", [plan.id]);
        assert.equal((await tx.query("select 1 from pg_locks where locktype = 'advisory' and mode = 'ShareLock'")).rows.length, 1);
      });
      await assert.rejects(commit(reviewed), /monthly plan changed/);
    });

    const target = await asUser(db, alice, () => insertTarget(db, home.id, groceries, month, month, 8000));
    const beforeTarget = await asUser(db, alice, () => read());
    await asUser(db, partner, () => db.query('update public.budget_irregular_targets set target_cents = 9000 where id = $1', [target]));
    await asUser(db, alice, async () => assert.rejects(commit(beforeTarget), /monthly plan changed/));

    const beforeActivity = await asUser(db, alice, () => read());
    await asUser(db, partner, () => post(privateCash.id));
    await asUser(db, alice, async () => {
      assert.equal(await read(), beforeActivity);
      await post(cash.id);
      await assert.rejects(commit(beforeActivity), /monthly plan changed/);
      assert.equal((await db.query('select cap_cents from public.budget_month_caps')).rows[0].cap_cents, 4500);
    });

    await asUser(db, partner, () => db.query("update public.accounts set visibility = 'family' where id = $1", [privateCash.id]));
    const beforeVisibility = await asUser(db, alice, () => read());
    await asUser(db, partner, async () => {
      await db.query("update public.accounts set visibility = 'private' where id = $1", [privateCash.id]);
      await db.query("update public.accounts set visibility = 'family' where id = $1", [privateCash.id]);
    });
    await asUser(db, alice, async () => {
      await assert.rejects(commit(beforeVisibility), /monthly plan changed/);
      const current = await read();
      await assert.rejects(commit(current, { ...cap, cap_cents: 4499 }), /monthly plan changed/);
      await commit(current);
      await assert.rejects(commit(current), /monthly plan changed/);

      const nextMonth = '2024-06-01';
      const missing = await read(nextMonth);
      await commit(missing, null, nextMonth);
      await assert.rejects(commit(missing, null, nextMonth), /monthly plan changed/);
      assert.deepEqual((await db.query('select cap_cents from public.budget_month_caps order by month')).rows, [
        { cap_cents: 6200 }, { cap_cents: 6200 },
      ]);
    });
  } finally {
    await db.close();
  }
});

test('reviewed irregular repeats are atomic, household and MFA scoped, and preserve started cycles', async () => {
  const db = new PGlite();
  const request = '9dbbbb00-0000-4000-8000-000000000020';
  const blockedRequest = '9dbbbb00-0000-4000-8000-000000000021';
  try {
    await runMigrationsBeforeTarget(db);
    for (const file of [targetMigration, '20261221010000_review_budget_history_reset.sql',
      '20261221010600_commit_reviewed_budget_inputs.sql', '20261221011100_commit_reviewed_weekly_budget_cap.sql',
      '20261221011200_budget_irregular_repeats.sql']) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    await db.query("insert into auth.users (id, email) values ($1, 'repeat-alice@example.test'), ($2, 'repeat-bob@example.test')", [alice, bob]);
    await db.query("update profiles set timezone = 'UTC' where id = $1", [alice]);
    const { rows: [home] } = await db.query('select household_id as id from profiles where id = $1', [alice]);
    const { rows: [category] } = await db.query("select id from categories where household_id = $1 and name = 'Groceries'", [home.id]);
    const { rows: [other] } = await db.query("select id from categories where household_id <> $1 and name = 'Groceries' limit 1", [home.id]);
    const { rows: [months] } = await db.query(`
      select date_trunc('month', now() at time zone 'UTC')::date::text as current,
        (date_trunc('month', now() at time zone 'UTC') + interval '1 month')::date::text as first_due,
        (date_trunc('month', now() at time zone 'UTC') + interval '3 months')::date::text as second_start,
        (date_trunc('month', now() at time zone 'UTC') + interval '4 months')::date::text as second_due,
        (date_trunc('month', now() at time zone 'UTC') + interval '6 months')::date::text as third_start,
        (date_trunc('month', now() at time zone 'UTC') + interval '7 months')::date::text as third_due
    `);
    const create = (options = {}) => db.query(`
      select public.create_budget_irregular_repeat($1, $2, $3, $4, $5, $6, $7, $8, $9) as id
    `, [home.id, options.category ?? category.id, options.request ?? request, options.cadence ?? 'quarterly',
      options.count ?? 3, options.start ?? months.current, options.due ?? months.first_due, options.amount ?? 10101, 101]);
    const cycles = async () => (await db.query(`
      select id, updated_at::text, start_month::text, due_month::text, target_cents, opening_cents,
        cycle_number, repeat_cadence
      from budget_irregular_targets where series_id = $1 order by cycle_number
    `, [request])).rows;
    const change = (rows, target = null) => db.query(`
      select public.apply_budget_irregular_repeat_change($1, $2, $3, $4) as changed
    `, [home.id, request, JSON.stringify(rows.map(({ id, updated_at }) => ({ id, updated_at }))), target]);
    const capReview = async () => (await db.query(`
      select revision from public.read_weekly_budget_review_revision($1, $2)
    `, [home.id, months.second_start])).rows[0].revision;

    const block = await asUser(db, alice, () => insertTarget(db, home.id, category.id, months.third_due, months.third_due));
    const capBefore = await asUser(db, alice, capReview);
    await asUser(db, alice, async () => {
      await assert.rejects(create({ request: blockedRequest }), /does not overlap/);
      await assert.rejects(create({ category: other.id }), /expense category/);
      await assert.rejects(create({ count: 6 }), /two to five/);
      await assert.rejects(create({ start: '2020-01-01', due: '2020-02-01' }), /current month or later/);
      await assert.rejects(create({ due: months.second_start }), /two to five/);
      await assert.rejects(create({ start: '9999-08-01', due: '9999-10-01' }), /two to five/);
      await assert.rejects(db.query('select * from budget_irregular_series'), /permission denied/);
      assert.equal((await db.query('select id from budget_irregular_targets')).rows.length, 1);
    });
    assert.deepEqual((await db.query('select id from budget_irregular_series')).rows, []);
    assert.equal(await asUser(db, alice, capReview), capBefore);
    await asUser(db, alice, () => db.query('delete from budget_irregular_targets where id = $1', [block]));

    await asUser(db, bob, () => assert.rejects(create(), /household access/));
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, () => assert.rejects(create(), /Verify your account/));
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [verifiedSession, alice]);
    const verified = (operation) => asUser(db, alice, operation, { aal: 'aal2', session_id: verifiedSession });
    await verified(async () => {
      assert.deepEqual((await create()).rows, [{ id: request }]);
      assert.deepEqual((await create()).rows, [{ id: request }]);
      await assert.rejects(create({ amount: 9900 }), /already saved/);
    });
    const created = await cycles();
    assert.deepEqual(created.map(({ start_month, due_month, target_cents, opening_cents, cycle_number, repeat_cadence }) =>
      [start_month, due_month, target_cents, opening_cents, cycle_number, repeat_cadence]), [
      [months.current, months.first_due, 10101, 101, 1, 'quarterly'],
      [months.second_start, months.second_due, 10101, 0, 2, 'quarterly'],
      [months.third_start, months.third_due, 10101, 0, 3, 'quarterly'],
    ]);

    const future = created.slice(1);
    await asUser(db, bob, () => assert.rejects(change(future), /household access/));
    await asUser(db, alice, () => assert.rejects(change(future), /Verify your account/));
    const capWithRepeat = await verified(capReview);
    assert.notEqual(capWithRepeat, capBefore);
    await verified(async () => {
      assert.equal((await db.query('update budget_irregular_targets set target_cents = 42 where id = $1 returning id', [future[0].id])).rows.length, 0);
      assert.equal((await db.query('delete from budget_irregular_targets where id = $1 returning id', [future[0].id])).rows.length, 0);
      await assert.rejects(change(created), /future cycles changed/);
      await assert.rejects(change(future.slice(1)), /future cycles changed/);
      assert.deepEqual((await change(future, 20001)).rows, [{ changed: 2 }]);
      await assert.rejects(change(future), /future cycles changed/);
    });
    assert.notEqual(await verified(capReview), capWithRepeat);
    const corrected = await cycles();
    assert.deepEqual(corrected[0], created[0]);
    assert.deepEqual(corrected.map(({ target_cents }) => target_cents), [10101, 20001, 20001]);

    // Advance the authoritative clock while leaving the reviewed rows untouched.
    const { rows: [{ definition }] } = await db.query(
      "select pg_get_functiondef('public.budget_review_current_month(uuid)'::regprocedure) as definition",
    );
    const later = definition.replace('now() at time zone profile.timezone', "(now() + interval '3 months') at time zone profile.timezone");
    assert.notEqual(later, definition);
    await db.exec(later);
    await db.query("update categories set exclude_from_budget = true where id = $1", [category.id]);
    await verified(async () => {
      await assert.rejects(change(corrected.slice(1)), /future cycles changed/);
      await assert.rejects(change(corrected.slice(2), 30333), /expense category/);
      assert.deepEqual((await change(corrected.slice(2))).rows, [{ changed: 1 }]);
      assert.deepEqual((await create()).rows, [{ id: request }]);
    });
    assert.deepEqual(await cycles(), corrected.slice(0, 2));
    assert.equal((await db.query('select count(*)::int as n from budget_irregular_target_months')).rows[0].n, 4);
  } finally {
    await db.close();
  }
});

test('exact dates survive repeat edits and funding checks remain private, idempotent and readable after target removal', async () => {
  const db = new PGlite();
  const repeatRequest = '9dbbbb00-0000-4000-8000-000000000051';
  const checkRequest = '9dbbbb00-0000-4000-8000-000000000052';
  const correctionRequest = '9dbbbb00-0000-4000-8000-000000000053';
  const otherRequest = '9dbbbb00-0000-4000-8000-000000000054';
  const freshRequest = '9dbbbb00-0000-4000-8000-000000000055';
  const perUserClaims = { aal: 'aal2', session_id: verifiedSession };
  try {
    await runMigrationsBeforeTarget(db);
    for (const file of [targetMigration, '20261221010000_review_budget_history_reset.sql',
      '20261221010600_commit_reviewed_budget_inputs.sql', '20261221011100_commit_reviewed_weekly_budget_cap.sql',
      '20261221011200_budget_irregular_repeats.sql', '20261221015900_irregular_budget_due_dates.sql',
      '20261221020000_private_irregular_budget_funding.sql']) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    await db.query(`insert into auth.users(id, email) values ($1, 'alice-funding@example.test'),
      ($2, 'bob-funding@example.test'), ($3, 'partner-funding@example.test')`, [alice, bob, partner]);
    const { rows: [{ id: home }] } = await db.query('select household_id as id from profiles where id = $1', [alice]);
    await db.query(`update households set timezone = 'Pacific/Kiritimati' where id = $1`, [home]);
    await db.query(`insert into household_members (household_id, user_id, role) values ($1, $2, 'member')`, [home, partner]);
    await db.query('update profiles set household_id = $1 where id = $2', [home, partner]);
    const { rows: [{ id: groceries }] } = await db.query("select id from categories where household_id = $1 and name = 'Groceries'", [home]);
    const { rows: [{ id: fun }] } = await db.query("select id from categories where household_id = $1 and name = 'Dining Out'", [home]).then(async (result) =>
      result.rows.length ? result : db.query("select id from categories where household_id = $1 and id <> $2 and group_id = (select group_id from categories where id = $2) limit 1", [home, groceries]));
    const { rows: [dates] } = await db.query(`
      select (clock_timestamp() at time zone 'Pacific/Kiritimati')::date::text as today,
        (date_trunc('month', now()) + interval '1 month')::date::text as start,
        (date_trunc('month', now()) + interval '2 months')::date::text as due,
        (date_trunc('month', now()) + interval '2 months 9 days')::date::text as exact_due`);
    const target = await asUser(db, alice, () => insertTarget(db, home, groceries, dates.start, dates.due, 100001, 1200));
    const targetState = async () => (await db.query(`select updated_at::text as revision, due_date::text, target_cents, opening_cents
      from budget_irregular_targets where id = $1`, [target])).rows[0];
    const journal = () => db.query(`select id, target_label, target_cents, target_due_on::text, balance_cents, kind, position
      from budget_irregular_funding_checks order by position`).then(({ rows }) => rows);
    const setDate = (targetId, revision, date) => db.query('select set_budget_irregular_due_date($1,$2,$3,$4) as id', [home, targetId, revision, date]);
    const record = (options = {}) => db.query('select record_budget_irregular_funding($1,$2,$3,$4,$5,$6,$7,$8) as id', [
      home, target, options.revision ?? baseline.revision, options.previous ?? null, options.request ?? checkRequest,
      options.date ?? dates.today, options.balance ?? 4567, options.kind ?? 'check',
    ]).then(({ rows }) => rows[0].id);

    const original = await targetState();
    await asUser(db, bob, () => assert.rejects(setDate(target, original.revision, dates.exact_due), /household access/));
    await asUser(db, partner, async () => {
      await assert.rejects(setDate(target, original.revision, dates.start), /exact date in/);
      assert.deepEqual((await setDate(target, original.revision, dates.exact_due)).rows, [{ id: target }]);
      assert.deepEqual((await setDate(target, original.revision, dates.exact_due)).rows, [{ id: target }]);
      await assert.rejects(setDate(target, original.revision, null), /target changed/);
      await assert.rejects(db.query('update budget_irregular_targets set due_date = null where id = $1', [target]), /permission denied/);
    });
    const baseline = await targetState();
    assert.equal(baseline.due_date, dates.exact_due);
    await asUser(db, alice, () => assert.rejects(db.query(
      'update budget_irregular_targets set due_month = due_month + interval \'1 month\' where id = $1', [target],
    ), /check constraint/));

    const { rows: [{ definition }] } = await db.query(
      "select pg_get_functiondef('public.budget_irregular_review_day(uuid)'::regprocedure) as definition",
    );
    const rollsOver = definition.replace('return (clock_timestamp() at time zone reporting_zone)::date;',
      "return (clock_timestamp() at time zone reporting_zone)::date + case when nextval('pg_temp.funding_day_checks') > 1 then 1 else 0 end;");
    assert.notEqual(rollsOver, definition);
    await db.exec('create temporary sequence funding_day_checks');
    await db.exec(rollsOver);
    await asUser(db, alice, () => assert.rejects(record({ request: freshRequest }), /reporting day changed/));
    await db.exec(definition);

    const before = await db.query('select count(*)::int as count from budget_irregular_target_months');
    const first = await asUser(db, alice, async () => {
      await assert.rejects(record({ balance: Number.MAX_SAFE_INTEGER + 1 }), /valid USD balance/);
      await assert.rejects(record({ date: '2020-02-01' }), /reporting day changed/);
      await assert.rejects(record({ revision: original.revision }), /target changed/);
      await assert.rejects(record({ kind: 'correction' }), /valid USD balance/);
      const id = await record();
      assert.equal(await record(), id);
      await assert.rejects(record({ balance: 1203 }), /already|saved with different details/);
      await assert.rejects(record({ request: freshRequest, balance: 300 }), /recorded balance changed/);
      await assert.rejects(db.query('select request_id from budget_irregular_funding_checks'), /permission denied/);
      await assert.rejects(db.query('update budget_irregular_funding_checks set balance_cents = 0'), /permission denied/);
      return id;
    });
    const correction = await asUser(db, alice, () => record({
      previous: first, request: correctionRequest, kind: 'correction', balance: 4310,
    }));
    assert.notEqual(first, correction);
    await asUser(db, partner, async () => {
      assert.deepEqual(await journal(), []);
      await assert.rejects(record({ previous: first, request: otherRequest, kind: 'correction' }), /recorded balance changed/);
      await record({ request: otherRequest, balance: 205 });
      assert.deepEqual((await journal()).map(({ balance_cents }) => balance_cents), [205]);
    });
    await asUser(db, bob, async () => {
      assert.deepEqual(await journal(), []);
      await assert.rejects(record({ request: freshRequest }), /household access/);
    });
    assert.deepEqual(await targetState(), baseline);
    assert.deepEqual((await db.query('select count(*)::int as count from budget_irregular_target_months')).rows, before.rows);

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [verifiedSession, alice]);
    await asUser(db, alice, async () => {
      assert.deepEqual(await journal(), []);
      await assert.rejects(record({ request: freshRequest, previous: correction }), /Verify your account/);
    });
    await asUser(db, partner, () => db.query('delete from budget_irregular_targets where id = $1', [target]));
    await asUser(db, alice, async () => {
      assert.deepEqual((await journal()).map(({ target_label, target_due_on, balance_cents, kind }) => [target_label, target_due_on, balance_cents, kind]), [
        ['Groceries', dates.exact_due, 4567, 'check'], ['Groceries', dates.exact_due, 4310, 'correction'],
      ]);
      assert.equal(await record(), first);
      await assert.rejects(record({ request: freshRequest, previous: correction }), /target changed/);

      await db.query(`select create_budget_irregular_repeat($1,$2,$3,'quarterly',2,$4,$5,1000,0)`,
        [home, fun, repeatRequest, dates.start, dates.due]);
      const cycles = () => db.query(`select id, due_date::text, due_month::text, updated_at::text, target_cents
        from budget_irregular_targets where series_id = $1 order by cycle_number`, [repeatRequest]).then(({ rows }) => rows);
      const beforeDate = await cycles();
      await setDate(beforeDate[0].id, beforeDate[0].updated_at, dates.exact_due);
      const review = (rows) => JSON.stringify(rows.map(({ id, updated_at }) => ({ id, updated_at })));
      const edit = (rows, amount) => db.query('select apply_budget_irregular_repeat_change($1,$2,$3,$4) as changed',
        [home, repeatRequest, review(rows), amount]);
      await assert.rejects(edit(beforeDate, null), /future cycles changed/);
      assert.deepEqual((await edit(await cycles(), 1122)).rows, [{ changed: 2 }]);
      assert.deepEqual((await cycles()).map(({ due_date, target_cents }) => [due_date, target_cents]), [[dates.exact_due, 1122], [null, 1122]]);
    }, perUserClaims);
  } finally {
    await db.close();
  }
});

test('irregular reminders honor household dates, opt-ins and each reader’s current funding evidence', async () => {
  const db = new PGlite();
  try {
    await runMigrationsBeforeTarget(db);
    for (const file of [targetMigration, '20261221011200_budget_irregular_repeats.sql',
      '20261221015900_irregular_budget_due_dates.sql', '20261221020000_private_irregular_budget_funding.sql',
      '20261221028000_irregular_budget_in_app_reminders.sql']) {
      await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    }
    await db.query(`insert into auth.users(id, email) values ($1, 'alice-reminders@example.test'),
      ($2, 'bob-reminders@example.test'), ($3, 'partner-reminders@example.test')`, [alice, bob, partner]);
    const { rows: [{ id: home }] } = await db.query('select household_id as id from profiles where id = $1', [alice]);
    await db.query(`update households set timezone = 'Pacific/Kiritimati' where id = $1`, [home]);
    await db.query(`insert into household_members (household_id, user_id, role) values ($1, $2, 'member')`, [home, partner]);
    await db.query('update profiles set household_id = $1 where id = $2', [home, partner]);

    const { rows: [{ definition }] } = await db.query(
      "select pg_get_functiondef('public.budget_irregular_review_day(uuid)'::regprocedure) as definition",
    );
    const frozenDay = definition.replace('clock_timestamp()', "timestamptz '2026-12-28 09:30:00+00'");
    assert.notEqual(frozenDay, definition);
    await db.exec(frozenDay);

    const { rows: categories } = await db.query(`
      select c.id, c.name from categories c join category_groups g on g.id = c.group_id
       where c.household_id = $1 and g.type = 'expense' and not c.exclude_from_budget
         and c.system_key is distinct from 'uncategorized'
       order by c.name limit 7`, [home]);
    const monthEnd = await insertTarget(db, home, categories[0].id, '2026-12-01', '2026-12-01', 5000);
    const exact = await insertTarget(db, home, categories[1].id, '2026-12-01', '2026-12-01', 5000);
    const boundary = await insertTarget(db, home, categories[2].id, '2026-12-01', '2027-01-01', 5000);
    const futureStart = await insertTarget(db, home, categories[3].id, '2027-01-01', '2027-01-01', 5000);
    const expired = await insertTarget(db, home, categories[4].id, '2026-12-01', '2026-12-01', 5000);
    const excluded = await insertTarget(db, home, categories[5].id, '2026-12-01', '2026-12-01', 5000);
    const beyond = await insertTarget(db, home, categories[6].id, '2026-12-01', '2027-01-01', 5000);
    const nextCycle = await insertTarget(db, home, categories[1].id, '2027-03-01', '2027-03-01', 5000);
    await db.query(`update budget_irregular_targets set due_date = day from (values
      ($1::uuid, date '2026-12-28'), ($2, date '2027-01-04'), ($3, date '2027-01-01'),
      ($4, date '2026-12-27'), ($5, date '2027-01-05'), ($6, date '2027-03-28')
    ) as due(id, day) where budget_irregular_targets.id = due.id`, [exact, boundary, futureStart, expired, beyond, nextCycle]);
    const { rows: [{ id: series }] } = await db.query(`
      insert into budget_irregular_series(household_id, id, category_id, initial_schedule)
      values ($1, gen_random_uuid(), $2, '[]') returning id`, [home, categories[1].id]);
    await db.query(`update budget_irregular_targets set series_id = $1, repeat_cadence = 'quarterly',
      cycle_number = case when id = $2 then 1 else 2 end where id in ($2, $3)`, [series, exact, nextCycle]);
    await db.query('update categories set exclude_from_budget = true where id = $1', [categories[5].id]);

    const deliveryCounts = () => db.query(`select
      (select count(*)::int from notifications) as alerts,
      (select count(*)::int from notification_deliveries) as deliveries`).then(({ rows }) => rows);
    const initialCounts = await deliveryCounts();
    const funding = 'budget-funding-due';
    const expense = 'budget-expense-due';
    const read = (user) => db.query(`select target_id, category_id, category_name, due_on::text, exact_day, kind
      from current_irregular_budget_reminders($1, $2)`, [home, user]).then(({ rows }) => rows);
    const preference = (user, kind, enabled = true) => db.query(`insert into notification_preferences
      (user_id, notification_kind, in_app_enabled) values ($1, $2, $3)
      on conflict (user_id, notification_kind) do update set in_app_enabled = excluded.in_app_enabled`, [user, kind, enabled]);
    const current = (user) => read(user).then((rows) => rows.map(({ target_id, kind }) => [target_id, kind]));
    async function record(balance, previous = null) {
      const { rows: [{ id }] } = await db.query(`select record_budget_irregular_funding(
        $1, $2, (select updated_at from budget_irregular_targets where id = $2),
        $3, gen_random_uuid(), date '2026-12-28', $4, $5) as id`,
      [home, exact, previous, balance, previous ? 'correction' : 'check']);
      return id;
    }

    await asUser(db, bob, async () => {
      await assert.rejects(read(bob), /household access/);
      await assert.rejects(read(alice), /household access/);
    });
    await asUser(db, alice, async () => {
      assert.deepEqual(await read(alice), []);
      await assert.rejects(db.query(`insert into notification_preferences
        (user_id, notification_kind, email_enabled) values ($1, $2, true)`, [alice, expense]), /in_app_only/);
      await preference(alice, expense);
      assert.deepEqual(await read(alice), [
        { target_id: exact, category_id: categories[1].id, category_name: categories[1].name,
          due_on: '2026-12-28', exact_day: true, kind: expense },
        { target_id: monthEnd, category_id: categories[0].id, category_name: categories[0].name,
          due_on: '2026-12-31', exact_day: false, kind: expense },
      ]);
      await preference(alice, funding);
      assert.deepEqual(await current(alice), [[exact, funding], [monthEnd, funding], [boundary, funding]]);
    });
    await asUser(db, partner, () => preference(partner, funding));

    const full = await asUser(db, alice, () => record(5000));
    await asUser(db, alice, async () => {
      assert.deepEqual(await current(alice), [[exact, expense], [monthEnd, funding], [boundary, funding]]);
      await preference(alice, expense, false);
      assert.deepEqual(await current(alice), [[monthEnd, funding], [boundary, funding]]);
    });
    await asUser(db, partner, async () => {
      assert.deepEqual(await current(partner), [[exact, funding], [monthEnd, funding], [boundary, funding]]);
      await record(5600);
      assert.deepEqual(await current(partner), [[monthEnd, funding], [boundary, funding]]);
    });
    await db.query("update budget_irregular_funding_checks set recorded_on = recorded_on - 1 where id = $1", [full]);
    await asUser(db, alice, async () => {
      assert.deepEqual(await current(alice), [[exact, funding], [monthEnd, funding], [boundary, funding]]);
      const corrected = await record(2000, full);
      assert.deepEqual(await current(alice), [[exact, funding], [monthEnd, funding], [boundary, funding]]);
      await record(5001, corrected);
      assert.deepEqual(await current(alice), [[monthEnd, funding], [boundary, funding]]);
    });
    await db.query('update budget_irregular_targets set updated_at = updated_at + interval \'1 second\' where id = $1', [exact]);
    await asUser(db, partner, async () => {
      assert.deepEqual(await current(partner), [[exact, funding], [monthEnd, funding], [boundary, funding]]);
      await preference(partner, funding, false);
      assert.deepEqual(await current(partner), []);
    });

    await db.query(`update households set timezone = 'Pacific/Honolulu' where id = $1`, [home]);
    await asUser(db, alice, async () => {
      assert.deepEqual((await current(alice)).map(([id]) => id), [expired, exact, monthEnd]);
      await preference(alice, funding, false);
      assert.deepEqual(await current(alice), []);
    });
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, () => assert.rejects(read(alice), /Verify your account/));
    assert.deepEqual(await deliveryCounts(), initialCounts);
    await db.query('delete from household_members where household_id = $1 and user_id = $2', [home, partner]);
    await asUser(db, partner, () => assert.rejects(read(partner), /household access/));
  } finally {
    await db.close();
  }
});
