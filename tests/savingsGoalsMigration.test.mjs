import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';
import { release } from '../scripts/verify-production-readiness.mjs';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const reversalMigration = '20261224060000_reverse_private_goal_contribution.sql';
const plannedReversalMigration = '20261226075000_reverse_planned_savings_contribution.sql';
const alice = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const bob = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const carol = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';
const request = 'create-goal-request-001';

async function asUser(db, user, execute) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
  try {
    return await execute();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;');
  }
}

async function withDatabase(run, beforeMigration, migration = reversalMigration) {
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
    const files = (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort();
    const cutoff = beforeMigration ? files.indexOf(migration) : files.length;
    assert.ok(cutoff >= 0, `Migration ${migration} is required.`);
    for (const file of files.slice(0, cutoff)) {
      const sql = await readFile(new URL(file, migrations), 'utf8');
      await db.exec(file === '20260727000100_initial_schema.sql' ? sql
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : sql);
    }

    await db.exec(fictionalEnrollment);
    await db.query(`insert into auth.users (id, email)
      values ($1, 'alice@example.com'), ($2, 'bob@example.com'), ($3, 'carol@example.com')`, [alice, bob, carol]);
    const { rows } = await db.query('select id, household_id from profiles');
    const households = Object.fromEntries(rows.map((row) => [row.id, row.household_id]));
    await db.query(`insert into household_members (household_id, user_id, role) values ($1, $2, 'member')`,
      [households[alice], bob]);
    await db.query('update profiles set household_id = $1 where id = $2', [households[alice], bob]);
    const prior = beforeMigration ? await beforeMigration(db, households) : undefined;
    for (const file of files.slice(cutoff)) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    await run(db, households, prior);
  } finally {
    await db.close();
  }
}

async function saveGoal(db, changes = {}) {
  const {
    id = null, revision = null, ref = request, name = 'Emergency fund',
    target = 100_000, saved = 20_000, monthly = 10_000, date = '2027-06-30',
  } = changes;
  const { rows } = await db.query(`select * from save_savings_goal($1,$2,$3,$4,$5,$6,$7,$8)`,
    [id, revision, ref, name, target, saved, monthly, date]);
  return rows[0];
}

async function record(db, id, amount, ref) {
  const { rows } = await db.query('select * from record_savings_goal_contribution($1,$2,$3)', [id, amount, ref]);
  return rows[0];
}

async function recordReviewed(db, goal, amount, ref) {
  const { rows: [result] } = await db.query('select * from record_reviewed_savings_contribution($1,$2,$3,$4,$5)',
    [goal.household_id, goal.id, goal.revision, amount, ref]);
  return result;
}

async function unreadContributions(db, household) {
  return (await db.query('select * from list_unread_savings_contributions($1)', [household])).rows;
}

async function checkContribution(db, goal, amount, ref) {
  const { rows: [result] } = await db.query('select check_savings_contribution($1,$2,$3,$4) as id',
    [goal.household_id, goal.id, ref, amount]);
  return result.id;
}

async function acknowledge(db, goal, id) {
  const { rows: [result] } = await db.query('select acknowledge_savings_contribution($1,$2,$3) as acknowledged',
    [goal.household_id, goal.id, id]);
  return result.acknowledged;
}

async function contributionActivity(db, goal, afterId = null, limit = 500, household = goal.household_id) {
  const { rows } = await db.query('select * from list_savings_contribution_activity($1,$2,$3,$4)',
    [household, afterId, limit, goal.id]);
  return rows;
}

async function reverseContribution(db, goal, entry, amount = entry.amount_cents) {
  const { rows: [result] } = await db.query('select reverse_reviewed_savings_contribution($1,$2,$3,$4,$5) as reversed',
    [goal.household_id, goal.id, goal.revision, entry.id, amount]);
  return result.reversed;
}

async function versionedActivity(db, goal) {
  return (await db.query(`select id, goal_id, amount_cents, created_at, reversed_at, can_reverse, due_on::text
    from list_savings_contribution_activity_v2($1, null, 500, $2)`, [goal.household_id, goal.id])).rows;
}

async function reversePlannedContribution(db, goal, entry, dueOn = entry.due_on, amount = entry.amount_cents) {
  const { rows: [result] } = await db.query('select reverse_reviewed_savings_contribution_v2($1,$2,$3,$4,$5,$6) as reversed',
    [goal.household_id, goal.id, goal.revision, entry.id, amount, dueOn]);
  return result.reversed;
}

test('a reviewed reversal preserves the journal, clears its unread receipt, and cannot re-credit the deposit', async () => {
  const ref = 'reviewed-reversible-001';
  await withDatabase(async (db, households, previous) => {
    const { goal, old } = previous;
    const household = households[alice];
    await asUser(db, alice, async () => {
      const [oldEntry] = await contributionActivity(db, old);
      assert.equal(oldEntry.can_reverse, false);
      await assert.rejects(reverseContribution(db, old, oldEntry), { code: '40001' });
      assert.equal(await acknowledge(db, old, oldEntry.id), true);

      const deposited = await recordReviewed(db, old, 525, ref);
      const [receipt] = await unreadContributions(db, household);
      assert.equal(receipt.id, await checkContribution(db, old, 525, ref));
      const activity = await contributionActivity(db, deposited);
      const next = activity.find(({ id }) => id === receipt.id);
      assert.deepEqual(next, { ...receipt, reversed_at: null, can_reverse: true });
      const firstPage = await contributionActivity(db, deposited, null, 1);
      assert.deepEqual([...firstPage, ...await contributionActivity(db, deposited, firstPage[0].id, 1)], activity);
      assert.equal(await reverseContribution(db, deposited, next), true);
      assert.deepEqual(await unreadContributions(db, household), []);
      assert.equal(await acknowledge(db, deposited, next.id), false);
      const latest = () => db.query('select saved_cents, revision from savings_goals where id = $1', [goal.id])
        .then(({ rows: [row] }) => row);
      const reversed = await latest();
      assert.deepEqual(reversed, { saved_cents: old.saved_cents, revision: deposited.revision + 1 });
      const after = (await contributionActivity(db, deposited)).find(({ id }) => id === next.id);
      assert.ok(after.reversed_at instanceof Date);
      assert.deepEqual(after, { ...next, reversed_at: after.reversed_at, can_reverse: false });
      const history = await db.query('select id from list_savings_contributions($1,$2,$3,$4)', [household, null, 500, goal.id]);
      assert.deepEqual(history.rows, [{ id: oldEntry.id }]);

      await assert.rejects(recordReviewed(db, old, 525, ref), { code: 'MT410' });
      await assert.rejects(record(db, goal.id, 525, ref), { code: 'MT410' });
      await assert.rejects(checkContribution(db, goal, 525, ref), { code: 'MT410' });
      await assert.rejects(record(db, goal.id, 526, ref), { code: '23505' });
      assert.equal(await checkContribution(db, goal, 526, ref), null);
      await assert.rejects(reverseContribution(db, deposited, next, 526), { code: '40001' });
      await assert.rejects(reverseContribution(db, { ...deposited, revision: reversed.revision }, next), { code: '40001' });
      assert.deepEqual(await latest(), reversed);

      const subsequent = await recordReviewed(db, { ...deposited, ...reversed }, 525, 'reviewed-reversible-002');
      assert.equal(await reverseContribution(db, deposited, next), true);
      const unread = await unreadContributions(db, household);
      assert.equal(unread.length, 1);
      assert.notEqual(unread[0].id, next.id);
      assert.deepEqual(await latest(), { saved_cents: subsequent.saved_cents, revision: subsequent.revision });
      assert.deepEqual((await contributionActivity(db, deposited)).find(({ id }) => id === next.id), after);
      assert.equal(await acknowledge(db, subsequent, unread[0].id), true);
      assert.equal(await reverseContribution(db, subsequent, unread[0]), true);
      assert.equal((await latest()).saved_cents, reversed.saved_cents);
    });
    const { rows: [original] } = await db.query('select request_id, amount_cents from savings_goal_contributions where request_id = $1', [ref]);
    assert.deepEqual(original, { request_id: ref, amount_cents: 525 });
  }, (db) => asUser(db, alice, async () => {
    const goal = await saveGoal(db);
    const old = await recordReviewed(db, goal, 100, 'reviewed-before-reversal');
    return { goal, old };
  }));
});

test('goal changes, linked accounts, legacy writes, and scheduled entries prevent stale reversals', async () => {
  await withDatabase(async (db, households) => {
    const account = await seedSavingsAccount(db, households[alice], alice);
    await asUser(db, alice, async () => {
      const goal = await saveGoal(db);
      await saveContributionPlan(db, goal, 'monthly', 900, '2024-01-31');
      const withPlan = { ...goal, revision: goal.revision + 1 };
      const plan = await readContributionPlan(db, withPlan);
      const first = await recordReviewed(db, withPlan, 600, 'manual-with-plan-001');
      const [manual] = await contributionActivity(db, first);
      assert.equal(manual.can_reverse, true);
      assert.equal(await reverseContribution(db, first, manual), true);

      const after = { ...first, revision: first.revision + 1 };
      const next = await recordReviewed(db, after, 750, 'manual-with-plan-002');
      const pending = (await unreadContributions(db, next.household_id))[0];
      assert.equal(await resolveContributionPlan(db, next, plan, true), true);
      const scheduledGoal = { ...next, revision: next.revision + 1 };
      const scheduled = (await contributionActivity(db, scheduledGoal)).find(({ amount_cents }) => amount_cents === 900);
      assert.equal(scheduled.can_reverse, false);
      await assert.rejects(reverseContribution(db, scheduledGoal, scheduled), { code: '40001' });
      const planned = (await versionedActivity(db, scheduledGoal)).find(({ id }) => id === scheduled.id);
      assert.equal(planned.due_on, plan.next_due_on);
      assert.equal(planned.can_reverse, true);
      await assert.rejects(reverseContribution(db, next, pending), { code: '40001' });
      assert.deepEqual(await unreadContributions(db, next.household_id), [pending]);
      await acknowledge(db, next, pending.id);

      const legacy = await record(db, goal.id, 350, 'legacy-after-schedule-001');
      assert.deepEqual(await recordReviewed(db, legacy, 350, 'legacy-after-schedule-001'), legacy);
      const legacyEntry = (await contributionActivity(db, legacy)).find(({ amount_cents }) => amount_cents === 350);
      assert.equal(legacyEntry.can_reverse, false);
      await assert.rejects(reverseContribution(db, legacy, legacyEntry), { code: '40001' });

      const edited = await recordReviewed(db, legacy, 400, 'manual-before-edit-001');
      const [unread] = await unreadContributions(db, edited.household_id);
      await saveGoal(db, { id: edited.id, revision: edited.revision, name: 'Rainy day', saved: edited.saved_cents });
      assert.equal((await contributionActivity(db, edited)).find(({ id }) => id === unread.id).can_reverse, false);
      await assert.rejects(reverseContribution(db, edited, unread), { code: '40001' });

      const another = await saveGoal(db, { ref: 'goal-funding-reversal-001' });
      const beforeLink = await recordReviewed(db, another, 200, 'manual-before-link-001');
      const [beforeLinkEntry] = await contributionActivity(db, beforeLink);
      assert.equal(beforeLinkEntry.can_reverse, true);
      await assign(db, beforeLink, account.id);
      assert.equal((await contributionActivity(db, beforeLink))[0].can_reverse, false);
      await assert.rejects(reverseContribution(db, beforeLink, beforeLinkEntry), { code: '40001' });
      await assign(db, { ...beforeLink, revision: beforeLink.revision + 1 }, null);
      assert.equal((await contributionActivity(db, beforeLink))[0].can_reverse, false);
      await assert.rejects(reverseContribution(db, beforeLink, beforeLinkEntry), { code: '40001' });
    });
  });
});

test('reversal requires the owner, current membership and financial MFA, and locks the goal scope', async () => {
  await withDatabase(async (db, households) => {
    for (const name of ['list_savings_contribution_activity(uuid,uuid,integer,uuid)',
      'reverse_reviewed_savings_contribution(uuid,uuid,integer,uuid,bigint)']) {
      const { rows: [grants] } = await db.query(`select has_function_privilege('authenticated', $1, 'EXECUTE') as authenticated,
        has_function_privilege('anon', $1, 'EXECUTE') as anon, has_function_privilege('service_role', $1, 'EXECUTE') as service_role`,
      [`public.${name}`]);
      assert.deepEqual(grants, { authenticated: true, anon: false, service_role: false });
    }
    const [goal, entry] = await asUser(db, alice, async () => {
      const first = await saveGoal(db);
      const current = await recordReviewed(db, first, 700, 'manual-private-reversal');
      await assert.rejects(contributionActivity(db, current, null, 501), { code: '22023' });
      return [current, (await contributionActivity(db, current))[0]];
    });
    await asUser(db, bob, async () => {
      assert.deepEqual(await contributionActivity(db, goal), []);
      await assert.rejects(reverseContribution(db, goal, entry), { code: '40001' });
    });
    await asUser(db, carol, async () => {
      assert.deepEqual(await contributionActivity(db, goal, null, 500, households[carol]), []);
      await assert.rejects(reverseContribution(db, goal, entry), { code: '42501' });
    });

    const session = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa99';
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await db.query("insert into auth.sessions values ($1, $2, 'aal2')", [session, alice]);
    await asUser(db, alice, async () => {
      await assert.rejects(contributionActivity(db, goal), { code: '42501' });
      await assert.rejects(reverseContribution(db, goal, entry), { code: '42501' });
      await assert.rejects(record(db, goal.id, 700, 'manual-private-reversal'), { code: '42501' });
    });
    await db.transaction((tx) => asUser(tx, alice, async () => {
      await tx.query("select set_config('request.jwt.claims', $1, true)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
      assert.equal(await reverseContribution(tx, goal, entry), true);
      const { rows: [{ locked }] } = await tx.query(`select count(distinct relation) as locked from pg_locks
        where pid = pg_backend_pid() and mode = 'RowShareLock' and granted
          and relation in ('public.profiles'::regclass, 'public.household_members'::regclass, 'public.savings_goals'::regclass)`);
      assert.equal(locked, 3);
    }));
    await db.query('delete from household_members where user_id = $1 and household_id = $2', [alice, goal.household_id]);
    await asUser(db, alice, async () => {
      await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
      try {
        await assert.rejects(reverseContribution(db, goal, entry), { code: '42501' });
      } finally {
        await db.exec('reset request.jwt.claims');
      }
    });
  });
});

test('reviewed contributions block competing submissions and retain exactly one unread receipt after retries', async () => {
  await withDatabase(async (db, households) => {
    const household = households[alice];
    await asUser(db, alice, async () => {
      const goal = await saveGoal(db);
      const other = await saveGoal(db, { ref: 'another-private-goal', name: 'Travel' });
      const firstRequest = 'reviewed-contribution-001';
      const secondRequest = 'reviewed-contribution-002';
      await assert.rejects(recordReviewed(db, goal, 500, 'bad'), { code: '22023' });
      assert.deepEqual(await unreadContributions(db, household), []);
      assert.equal(await checkContribution(db, goal, 500, firstRequest), null);

      const first = await recordReviewed(db, goal, 500, firstRequest);
      const receipts = await unreadContributions(db, household);
      assert.equal(receipts.length, 1);
      const [receipt] = receipts;
      assert.deepEqual(Object.keys(receipt).sort(), ['amount_cents', 'created_at', 'goal_id', 'id']);
      assert.equal(receipt.goal_id, goal.id);
      assert.equal(receipt.amount_cents, 500);
      assert.equal(first.saved_cents, goal.saved_cents + 500);
      assert.equal(first.revision, goal.revision + 1);

      assert.deepEqual(await recordReviewed(db, goal, 500, firstRequest), first);
      await assert.rejects(recordReviewed(db, goal, 501, firstRequest), { code: '23505' });
      await assert.rejects(recordReviewed(db, goal, 500, secondRequest), { code: '40001' });
      await assert.rejects(recordReviewed(db, goal, 750, secondRequest), { code: '40001' });
      await assert.rejects(recordReviewed(db, first, 750, secondRequest), { code: '55000' });
      assert.equal(await checkContribution(db, goal, 500, firstRequest), receipt.id);
      assert.equal(await checkContribution(db, goal, 500, secondRequest), null);
      assert.equal(await checkContribution(db, goal, 501, firstRequest), null);
      assert.equal(await checkContribution(db, other, 500, firstRequest), null);
      assert.deepEqual(await unreadContributions(db, household), receipts);
      assert.equal(await acknowledge(db, other, receipt.id), false);
      assert.equal(await acknowledge(db, first, receipt.id), true);
      assert.equal(await acknowledge(db, first, receipt.id), true);
      assert.deepEqual(await unreadContributions(db, household), []);
      assert.equal(await checkContribution(db, goal, 500, firstRequest), receipt.id);
      assert.deepEqual(await recordReviewed(db, goal, 500, firstRequest), first);
      assert.deepEqual(await unreadContributions(db, household), []);
      await assert.rejects(recordReviewed(db, goal, 750, secondRequest), { code: '40001' });

      const second = await recordReviewed(db, first, 750, secondRequest);
      assert.equal(second.saved_cents, first.saved_cents + 750);
      assert.equal(second.revision, first.revision + 1);
      assert.equal(await acknowledge(db, first, receipt.id), true);
      const [remaining] = await unreadContributions(db, household);
      assert.notEqual(remaining.id, receipt.id);
      assert.equal(remaining.amount_cents, 750);
      assert.equal(await acknowledge(db, second, remaining.id), true);
      assert.deepEqual((await db.query('select * from savings_goals where id = $1', [second.id])).rows, [second]);
    });
  });
});

test('unread contribution receipts follow a private goal into a new household without following other members', async () => {
  await withDatabase(async (db, households) => {
    const goal = await asUser(db, carol, () => saveGoal(db));
    const ref = 'reviewed-before-family-move';
    const recorded = await asUser(db, carol, () => recordReviewed(db, goal, 1800, ref));
    const [receipt] = await asUser(db, carol, () => unreadContributions(db, households[carol]));
    const { rows: [invitation] } = await asUser(db, alice, () =>
      db.query(`select token from create_family_invitation('carol@example.com')`));
    await asUser(db, carol, () => db.query('select * from accept_family_invitation($1)', [invitation.token]));

    await asUser(db, carol, async () => {
      await assert.rejects(unreadContributions(db, goal.household_id), { code: '42501' });
      await assert.rejects(checkContribution(db, goal, 1800, ref), { code: '42501' });
      await assert.rejects(recordReviewed(db, goal, 1800, ref), { code: '42501' });
      await assert.rejects(acknowledge(db, goal, receipt.id), { code: '42501' });
      assert.deepEqual(await unreadContributions(db, households[alice]), [receipt]);
      assert.equal(await checkContribution(db, { ...goal, household_id: households[alice] }, 1800, ref), receipt.id);
      const replay = await recordReviewed(db, { ...goal, household_id: households[alice] }, 1800, ref);
      assert.equal(replay.saved_cents, recorded.saved_cents);
      assert.equal(replay.revision, recorded.revision + 1);
      await assert.rejects(recordReviewed(db, replay, 1800, 'reviewed-after-family-move'), { code: '55000' });
    });
    await asUser(db, alice, async () => {
      assert.deepEqual(await unreadContributions(db, households[alice]), []);
      const movedGoal = { ...goal, household_id: households[alice] };
      assert.equal(await checkContribution(db, movedGoal, 1800, ref), null);
      await assert.rejects(recordReviewed(db, movedGoal, 1800, ref), { code: '40001' });
      await assert.rejects(acknowledge(db, movedGoal, receipt.id), { code: '40001' });
    });
    await asUser(db, carol, async () => {
      assert.equal(await acknowledge(db, { ...goal, household_id: households[alice] }, receipt.id), true);
      assert.deepEqual(await unreadContributions(db, households[alice]), []);
    });
  });
});

test('reviewed savings RPCs are authenticated-only and gate both new contributions and receipt replays on MFA', async () => {
  await withDatabase(async (db, households) => {
    for (const name of ['record_reviewed_savings_contribution(uuid,uuid,integer,bigint,text)',
      'list_unread_savings_contributions(uuid)', 'acknowledge_savings_contribution(uuid,uuid,uuid)',
      'check_savings_contribution(uuid,uuid,text,bigint)']) {
      const { rows: [grants] } = await db.query(`select has_function_privilege('authenticated', $1, 'EXECUTE') as authenticated,
        has_function_privilege('anon', $1, 'EXECUTE') as anon, has_function_privilege('service_role', $1, 'EXECUTE') as service_role`,
      [`public.${name}`]);
      assert.deepEqual(grants, { authenticated: true, anon: false, service_role: false });
    }
    const household = households[alice];
    const goal = await asUser(db, alice, () => saveGoal(db));
    const ref = 'reviewed-before-mfa-001';
    const recorded = await asUser(db, alice, () => recordReviewed(db, goal, 100, ref));
    const [receipt] = await asUser(db, alice, () => unreadContributions(db, household));
    const session = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaa99';
    await db.query(`insert into auth.mfa_factors values ($1, 'verified')`, [alice]);
    await db.query(`insert into auth.sessions values ($1, $2, 'aal2')`, [session, alice]);

    await asUser(db, alice, async () => {
      await assert.rejects(recordReviewed(db, goal, 100, ref), { code: '42501' });
      await assert.rejects(recordReviewed(db, recorded, 300, 'reviewed-while-unverified'), { code: '42501' });
      await assert.rejects(unreadContributions(db, household), { code: '42501' });
      await assert.rejects(checkContribution(db, goal, 100, ref), { code: '42501' });
      await assert.rejects(acknowledge(db, recorded, receipt.id), { code: '42501' });
      await assert.rejects(db.query('select unread from savings_goal_contributions'), { code: '42501' });

      await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ aal: 'aal2', session_id: session })]);
      try {
        assert.deepEqual(await recordReviewed(db, goal, 100, ref), recorded);
        assert.deepEqual(await unreadContributions(db, household), [receipt]);
        assert.equal(await checkContribution(db, goal, 100, ref), receipt.id);
        assert.equal(await acknowledge(db, recorded, receipt.id), true);
      } finally {
        await db.exec('reset request.jwt.claims');
      }
    });
  });
});

test('linking an account preserves acknowledgement and replay while blocking new reviewed contributions', async () => {
  await withDatabase(async (db, households) => {
    const household = households[alice];
    const account = await seedSavingsAccount(db, household, alice);
    await asUser(db, alice, async () => {
      const goal = await saveGoal(db);
      const legacyRequest = 'legacy-unreviewed-contribution';
      const ref = 'reviewed-before-linking';
      const first = await record(db, goal.id, 105, legacyRequest);
      assert.deepEqual(await recordReviewed(db, goal, 105, legacyRequest), first);
      assert.deepEqual(await unreadContributions(db, household), []);
      const reviewed = await recordReviewed(db, first, 205, ref);
      assert.equal((await record(db, goal.id, 305, 'legacy-during-unread-receipt')).saved_cents, reviewed.saved_cents + 305);
      const [receipt] = await unreadContributions(db, household);
      assert.equal(receipt.amount_cents, 205);
      const latest = await recordReviewed(db, first, 205, ref);
      await assign(db, latest, account.id);

      const linked = await recordReviewed(db, first, 205, ref);
      assert.equal(linked.revision, latest.revision + 1);
      assert.equal(await acknowledge(db, linked, receipt.id), true);
      assert.deepEqual(await unreadContributions(db, household), []);
      await assert.rejects(recordReviewed(db, linked, 40, 'reviewed-after-linking'), { code: '22023' });
      assert.deepEqual(await recordReviewed(db, first, 205, ref), linked);
      assert.deepEqual(await unreadContributions(db, household), []);
    });
  });
});

test('synced goals and contribution writes are private even within a single household', async () => {
  await withDatabase(async (db, households) => {
    const goal = await asUser(db, alice, () => saveGoal(db));
    assert.equal(goal.owner_user_id, alice);
    assert.equal(goal.household_id, households[alice]);
    const second = await asUser(db, bob, () => saveGoal(db, { name: 'Trip' }));
    assert.notEqual(second.id, goal.id);
    assert.equal(second.household_id, households[alice]);
    assert.equal(second.owner_user_id, bob);

    await asUser(db, bob, async () => {
      const { rows } = await db.query('select id from savings_goals');
      assert.deepEqual(rows, [{ id: second.id }]);
      await assert.rejects(saveGoal(db, { id: goal.id, revision: 1, name: 'Other person' }), /changed or is unavailable/);
      await assert.rejects(record(db, goal.id, 500, 'add-contribution-001'), /goal is unavailable/);
      await assert.rejects(db.query('select delete_savings_goal($1, $2)', [goal.id, 1]), /changed or is unavailable/);
      await assert.rejects(db.query('select * from savings_goal_contributions'), /permission denied/);
      await assert.rejects(db.query('update savings_goals set saved_cents = 0'), /permission denied/);
    });
    await asUser(db, carol, async () => {
      const { rows } = await db.query('select id from savings_goals');
      assert.deepEqual(rows, []);
    });

    const { rows: [grants] } = await db.query(`
      select has_table_privilege('anon', 'public.savings_goals', 'SELECT') as can_read,
             has_function_privilege('anon', 'public.record_savings_goal_contribution(uuid,bigint,text)', 'EXECUTE') as can_contribute
    `);
    assert.deepEqual(grants, { can_read: false, can_contribute: false });
  });
});

test('creation and contribution retries are idempotent and edits require the current revision', async () => {
  await withDatabase(async (db) => {
    await asUser(db, alice, async () => {
      const initial = await saveGoal(db);
      const retry = await saveGoal(db);
      assert.equal(retry.id, initial.id);
      assert.equal(retry.revision, 1);
      await assert.rejects(saveGoal(db, { name: 'Different draft' }), /already created/);

      const edited = await saveGoal(db, { id: initial.id, revision: initial.revision, name: 'Rainy day' });
      assert.equal(edited.revision, 2);
      await assert.rejects(saveGoal(db, { id: initial.id, revision: 1, saved: 0 }), /changed or is unavailable/);

      const first = await record(db, edited.id, 500, 'add-contribution-101');
      const next = await record(db, edited.id, 1250, 'add-contribution-102');
      const duplicate = await record(db, edited.id, 500, 'add-contribution-101');
      assert.equal(first.saved_cents, 20_500);
      assert.equal(next.saved_cents, 21_750);
      assert.equal(duplicate.saved_cents, 21_750);
      assert.equal(duplicate.revision, next.revision);
      assert.equal(next.name, 'Rainy day');

      await assert.rejects(record(db, edited.id, 5, 'add-contribution-101'), /already recorded/);
      await assert.rejects(record(db, edited.id, -1, 'add-contribution-103'), /supported savings amount/);
      await assert.rejects(record(db, edited.id, 10_000_000_000, 'add-contribution-104'), /supported savings amount/);
      const capped = await record(db, edited.id, 10_000_000_000 - next.saved_cents, 'add-contribution-at-cap');
      const replayAtCap = await record(db, edited.id, 10_000_000_000 - next.saved_cents, 'add-contribution-at-cap');
      assert.equal(capped.saved_cents, 10_000_000_000);
      assert.equal(replayAtCap.saved_cents, capped.saved_cents);
      assert.equal(replayAtCap.revision, capped.revision);
      await assert.rejects(record(db, edited.id, 1, 'add-contribution-after-cap'), { code: '22023' });
      await assert.rejects(db.query('select delete_savings_goal($1, $2)', [edited.id, 2]), /changed or is unavailable/);
      await db.query('select delete_savings_goal($1, $2)', [edited.id, capped.revision]);
      assert.deepEqual((await db.query('select id from savings_goals')).rows, []);
    });
    assert.deepEqual((await db.query('select goal_id from savings_goal_contributions')).rows, []);
  });
});

test('changing the current household changes the authorized workspace even if membership still exists', async () => {
  await withDatabase(async (db, households) => {
    const original = await asUser(db, alice, () => saveGoal(db));

    await db.query(`insert into household_members (household_id, user_id, role) values ($1, $2, 'member')`,
      [households[carol], alice]);
    await db.query('update profiles set household_id = $1 where id = $2', [households[carol], alice]);
    const moved = await asUser(db, alice, async () => {
      assert.deepEqual((await db.query('select id from savings_goals')).rows, []);
      await assert.rejects(record(db, original.id, 100, 'add-contribution-201'), /goal is unavailable/);
      return saveGoal(db);
    });
    assert.equal(moved.household_id, households[carol]);
    assert.notEqual(original.id, moved.id);
    assert.deepEqual((await asUser(db, carol, () => db.query('select id from savings_goals'))).rows, []);

    await db.query('update profiles set household_id = $1 where id = $2', [households[alice], alice]);
    const restored = await asUser(db, alice, () => db.query('select id from savings_goals'));
    assert.deepEqual(restored.rows, [{ id: original.id }]);
  });
});


test('accepting a family invitation preserves private goals before removing the signup household', async () => {
  await withDatabase(async (db, households) => {
    const goal = await asUser(db, carol, async () => {
      const created = await saveGoal(db);
      return record(db, created.id, 2500, 'add-contribution-301');
    });
    const { rows: [invitation] } = await asUser(db, alice, () =>
      db.query(`select token from create_family_invitation('carol@example.com')`),
    );
    await asUser(db, carol, () => db.query('select * from accept_family_invitation($1)', [invitation.token]));

    assert.deepEqual((await db.query('select id from households where id = $1', [households[carol]])).rows, []);
    assert.deepEqual((await asUser(db, carol, () => db.query(
      'select id, household_id, saved_cents, revision from savings_goals',
    ))).rows, [{
      id: goal.id, household_id: households[alice], saved_cents: 22_500, revision: 3,
    }]);
    assert.deepEqual((await asUser(db, alice, () => db.query('select id from savings_goals'))).rows, []);

    const duplicate = await asUser(db, carol, () => record(db, goal.id, 2500, 'add-contribution-301'));
    assert.equal(duplicate.saved_cents, 22_500);

    // Trusted account deletion deletes the household without a moving caller.
    await db.query('delete from households where id = $1', [households[alice]]);
    assert.deepEqual((await db.query('select id from savings_goals')).rows, []);
    assert.deepEqual((await db.query('select goal_id from savings_goal_contributions')).rows, []);
  });
});

async function funding(db) {
  return (await db.query('select * from get_savings_goal_funding() order by goal_id')).rows;
}

function assign(db, goal, accountId) {
  return db.query('select set_savings_goal_funding($1, $2, $3)', [goal.id, goal.revision, accountId]);
}

async function seedSavingsAccount(db, household, owner, {
  name = 'Savings', visibility = 'private', currency = 'USD', subtype = 'savings',
  current = 42000, available = 48000, manual = true, hidden = false,
} = {}) {
  const item = manual ? null : (await db.query(`
    insert into plaid_items (household_id, owner_user_id, plaid_item_id) values ($1, $2, gen_random_uuid()::text) returning id
  `, [household, owner])).rows[0].id;
  const { rows: [account] } = await db.query(`
    insert into accounts (household_id, owner_user_id, name, type, subtype, currency,
      current_balance_cents, available_balance_cents, is_asset, is_manual, is_hidden, visibility, plaid_item_id)
    values ($1,$2,$3,'depository',$4,$5,$6,$7,true,$8,$9,$10,$11) returning id
  `, [household, owner, name, subtype, currency, current, available, manual, hidden, visibility, item]);
  await db.query(`
    insert into account_balances (household_id, account_id, date, balance_cents, balance_currency)
    values ($1,$2,(now() at time zone (select timezone from households where id = $1))::date,$3,$4)
  `, [household, account.id, current, currency]);
  return { id: account.id, item };
}

test('eligible savings are scoped, exclusively assigned per person, and never mix with manual history', async () => {
  await withDatabase(async (db, households) => {
    const family = await seedSavingsAccount(db, households[alice], bob, { name: 'Family savings', visibility: 'family' });
    const privateForBob = await seedSavingsAccount(db, households[alice], bob);
    await seedSavingsAccount(db, households[alice], alice, { name: 'Canadian savings', currency: 'CAD' });
    await seedSavingsAccount(db, households[alice], alice, { name: 'Hidden savings', hidden: true });
    await seedSavingsAccount(db, households[alice], alice, { name: 'Ordinary checking', subtype: 'checking' });
    const secondId = 'create-goal-request-002';
    const history = 'manual-contribution-001';

    const [goal, second] = await asUser(db, alice, async () => {
      const original = await saveGoal(db);
      const first = await record(db, original.id, 750, history);
      const alternative = await saveGoal(db, { ref: secondId, target: 50000 });
      const choices = (await db.query('select * from list_savings_funding_accounts()')).rows;
      assert.deepEqual(choices, [{
        account_id: family.id, account_name: 'Family savings', is_shared: true, assigned_goal_id: null,
      }]);
      await assert.rejects(assign(db, first, privateForBob.id), /account is unavailable/);
      await assign(db, first, family.id);
      await assert.rejects(assign(db, alternative, family.id), /already backs one of your goals/);
      await assert.rejects(assign(db, first, null), /goal changed/);
      const [allocated] = await funding(db);
      assert.equal(allocated.allocated_cents, 42000);
      assert.equal(allocated.account_name, 'Family savings');
      assert.equal(allocated.balance_basis, 'cash-available');
      await assert.rejects(record(db, first.id, 100, 'manual-blocked-001'), /tracks a savings account/);
      assert.equal((await record(db, first.id, 750, history)).saved_cents, 20750);
      await assert.rejects(db.query('select * from savings_goal_account_links'), /permission denied/);
      return [first, alternative];
    });

    const bobGoal = await asUser(db, bob, async () => {
      const distinct = await saveGoal(db, { target: 10000 });
      const shared = (await db.query('select assigned_goal_id from list_savings_funding_accounts() where account_id = $1', [family.id])).rows[0];
      assert.equal(shared.assigned_goal_id, null);
      await assign(db, distinct, family.id);
      assert.deepEqual((await funding(db)).map(({ goal_id, allocated_cents }) => [goal_id, allocated_cents]), [[distinct.id, 10000]]);
      return distinct;
    });
    await asUser(db, carol, async () => assert.deepEqual(await funding(db), []));

    // A withdrawal counts through the current account and changes the goal
    // without saving a new contribution or modifying either person's journal.
    await db.query('update accounts set current_balance_cents = 6000, available_balance_cents = 3250 where id = $1', [family.id]);
    await db.query('update account_balances set balance_cents = 6000 where account_id = $1', [family.id]);
    await asUser(db, alice, async () => {
      assert.equal((await funding(db))[0].allocated_cents, 3250);
      assert.deepEqual((await db.query('select saved_cents from savings_goals where id = $1', [goal.id])).rows, [{ saved_cents: 20750 }]);
    });
    await asUser(db, bob, async () => {
      await db.query("update accounts set visibility = 'private' where id = $1", [family.id]);
      assert.deepEqual((await funding(db)).map(({ goal_id, allocated_cents }) => [goal_id, allocated_cents]), [[bobGoal.id, 3250]]);
    });
    await asUser(db, alice, async () => {
      assert.deepEqual(await funding(db), [{
        goal_id: goal.id, account_id: null, account_name: null, funding_status: 'account-unavailable',
        allocated_cents: null, observed_on: null, balance_basis: null,
      }]);
      assert.deepEqual((await db.query('select * from list_savings_funding_accounts()')).rows, []);
      await assign(db, { ...goal, revision: goal.revision + 1 }, null);
      assert.deepEqual(await funding(db), []);
      assert.equal((await record(db, goal.id, 50, 'manual-resumed-001')).saved_cents, 20800);
      assert.notEqual(goal.id, second.id);
    });
  });
});

test('connected funding requires a recent matching balance and respects MFA and hard removal', async () => {
  await withDatabase(async (db, households) => {
    const bank = await seedSavingsAccount(db, households[alice], alice, { manual: false, available: null });
    const goal = await asUser(db, alice, async () => {
      const current = await saveGoal(db);
      await assign(db, current, bank.id);
      const [row] = await funding(db);
      assert.equal(row.allocated_cents, 42000);
      assert.equal(row.balance_basis, 'recorded');
      return current;
    });
    await db.query('update account_balances set date = date - 1 where account_id = $1', [bank.id]);
    const { rows: [{ date: latestDate }] } = await db.query(`insert into account_balances (household_id, account_id, date, balance_cents)
      select household_id, account_id, date + 1, balance_cents from account_balances where account_id = $1 returning date::text`, [bank.id]);
    const readFunding = () => asUser(db, alice, () => funding(db));
    assert.equal((await readFunding())[0].allocated_cents, null);
    assert.equal((await readFunding())[0].observed_on.toISOString().slice(0, 10), latestDate);
    await db.query("update account_balances set balance_currency = 'CAD' where account_id = $1 and date = $2", [bank.id, latestDate]);
    assert.equal((await readFunding())[0].funding_status, 'balance-unavailable');
    await db.query("update account_balances set balance_currency = 'USD' where account_id = $1 and date = $2", [bank.id, latestDate]);
    assert.equal((await readFunding())[0].allocated_cents, 42000);
    await db.query('update account_balances set date = date - 5 where account_id = $1', [bank.id]);
    await asUser(db, alice, async () => {
      const [row] = await funding(db);
      assert.equal(row.funding_status, 'balance-unavailable');
      assert.equal(row.allocated_cents, null);
    });
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, async () => {
      assert.deepEqual(await funding(db), []);
      assert.deepEqual((await db.query('select * from list_savings_funding_accounts()')).rows, []);
      await assert.rejects(assign(db, { ...goal, revision: goal.revision + 1 }, null), /Verify your authenticator/);
    });
    await db.query('delete from auth.mfa_factors where user_id = $1', [alice]);
    await db.query('delete from accounts where id = $1', [bank.id]);
    await asUser(db, alice, async () => {
      const [row] = await funding(db);
      assert.equal(row.funding_status, 'account-unavailable');
      assert.equal(row.account_id, null);
      assert.equal(row.allocated_cents, null);
    });
  });
});

test('a reassigned source hides and releases a claim from a former household', async () => {
  await withDatabase(async (db, households) => {
    const old = await asUser(db, alice, () => saveGoal(db));
    const cash = await seedSavingsAccount(db, households[alice], alice, { subtype: null, available: null });
    await asUser(db, alice, () => assign(db, old, cash.id));

    await db.query('insert into household_members (household_id, user_id, role) values ($1, $2, $3)',
      [households[carol], alice, 'member']);
    await db.query('update profiles set household_id = $1 where id = $2', [households[carol], alice]);
    await db.query('delete from account_balances where account_id = $1', [cash.id]);
    await db.query('update accounts set household_id = $1 where id = $2', [households[carol], cash.id]);
    await db.query('insert into account_balances (household_id, account_id, date, balance_cents) values ($1,$2,current_date,42000)',
      [households[carol], cash.id]);

    await asUser(db, alice, async () => {
      assert.deepEqual(await funding(db), []);
      assert.equal((await db.query('select assigned_goal_id from list_savings_funding_accounts()')).rows[0].assigned_goal_id, null);
      const current = await saveGoal(db);
      await assign(db, current, cash.id);
      assert.deepEqual((await funding(db)).map(({ goal_id, allocated_cents }) => [goal_id, allocated_cents]), [[current.id, 42000]]);
    });
    await db.query('update profiles set household_id = $1 where id = $2', [households[alice], alice]);
    await asUser(db, alice, async () => {
      const [former] = await funding(db);
      assert.equal(former.goal_id, old.id);
      assert.equal(former.funding_status, 'account-unavailable');
      assert.equal(former.account_id, null);
    });
  });
});

test('contribution history is cursor-paged, owner-only, and independent of private request keys', async () => {
  await withDatabase(async (db, households) => {
    const household = households[alice];
    const page = async (goal = null, cursor = null, count = 500, scope = household) =>
      (await db.query('select * from list_savings_contributions($1, $2, $3, $4)', [scope, cursor, count, goal])).rows;

    const goal = await asUser(db, alice, async () => {
      const first = await saveGoal(db);
      const second = await saveGoal(db, { ref: 'another-goal-request-100' });
      await record(db, first.id, 101, 'addition-attempt-001');
      await record(db, first.id, 101, 'addition-attempt-001');
      await record(db, first.id, 202, 'addition-attempt-002');
      await record(db, second.id, 303, 'addition-attempt-003');
      const items = await page();
      assert.equal(items.length, 3);
      assert.deepEqual(Object.keys(items[0]).sort(), ['amount_cents', 'created_at', 'goal_id', 'id']);
      assert.equal(new Set(items.map((row) => row.id)).size, 3);
      const firstPage = await page(null, null, 2);
      const lastPage = await page(null, firstPage.at(-1).id, 2);
      assert.deepEqual([...firstPage, ...lastPage], items);
      assert.deepEqual(await page(null, lastPage.at(-1).id), []);
      assert.deepEqual((await page(first.id)).map((row) => row.amount_cents).sort(), [101, 202]);
      for (const limit of [null, 0, 501]) await assert.rejects(page(null, null, limit), /page size/);
      await assert.rejects(page(null, null, 2, households[carol]), /savings workspace/);
      await assert.rejects(db.query('select id from savings_goal_contributions'), /permission denied/);
      return first;
    });
    await asUser(db, bob, async () => {
      assert.deepEqual(await page(), []);
      assert.deepEqual(await page(goal.id), []);
    });
    await asUser(db, carol, async () => {
      await assert.rejects(page(goal.id), /savings workspace/);
      assert.deepEqual(await page(goal.id, null, 5, households[carol]), []);
    });
    const result = await db.query("select has_function_privilege('anon','public.list_savings_contributions(uuid,uuid,integer,uuid)','EXECUTE') as allowed");
    assert.equal(result.rows[0].allowed, false);
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, () => assert.rejects(page(), /savings workspace/));
  });
});

test('scheduled savings matches look past old journal pages and respect revision, cutoff, reversal and owner scope', async () => {
  await withDatabase(async (db, households) => {
    const household = households[alice];
    const [goal, another] = await asUser(db, alice, async () => [
      await saveGoal(db), await saveGoal(db, { ref: 'second-goal-for-matching' }),
    ]);
    await db.query(`
      insert into savings_goal_contributions (id, goal_id, request_id, amount_cents, created_at)
      select ('00000000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid,
        $1, 'older-contribution-' || n, 500, now() - interval '2 days'
      from generate_series(1, 501) n
    `, [goal.id]);
    const matchId = 'ffffffff-ffff-4fff-8fff-fffffffffff2';
    const boundaryId = 'ffffffff-ffff-4fff-8fff-fffffffffff8';
    const { rows: [calendar] } = await db.query(`select now() as instant, now() - interval '1 hour' as cutoff`);
    await db.query(`
      insert into savings_goal_contributions (id, goal_id, request_id, amount_cents, created_at, reviewed_revision, reversed_at)
      values
        ('ffffffff-ffff-4fff-8fff-fffffffffff1', $1, 'equally-recent-match-one', 500, $3::timestamptz - interval '20 minutes', null, null),
        ($4, $1, 'equally-recent-match-two', 500, $3::timestamptz - interval '20 minutes', null, null),
        ('ffffffff-ffff-4fff-8fff-fffffffffff3', $1, 'reversed-exact-match', 500, $3::timestamptz - interval '10 minutes',
          2, $3::timestamptz - interval '5 minutes'),
        ('ffffffff-ffff-4fff-8fff-fffffffffff4', $1, 'wrong-amount-newest', 501, $3::timestamptz - interval '5 minutes', null, null),
        ('ffffffff-ffff-4fff-8fff-fffffffffff5', $2, 'other-goal-later-match', 500, $3::timestamptz - interval '1 minute', null, null),
        ('ffffffff-ffff-4fff-8fff-fffffffffff6', $1, 'older-different-amount', 700, $3::timestamptz - interval '25 hours', null, null),
        ('ffffffff-ffff-4fff-8fff-fffffffffff7', $1, 'future-contribution-entry', 500, $3::timestamptz + interval '30 minutes', null, null),
        ($5, $1, 'exact-contribution-boundary', 800, $6, null, null)
    `, [goal.id, another.id, calendar.instant, matchId, boundaryId, calendar.cutoff]);

    async function find({ reader = alice, home = household, revision = goal.revision, cents = 500, cutoff = calendar.cutoff } = {}) {
      return (await db.query('select * from find_recent_savings_contribution($1,$2,$3,$4,$5,$6)',
        [reader, home, goal.id, revision, cents, cutoff])).rows;
    }

    await asUser(db, alice, async () => {
      const { rows: legacy } = await db.query('select * from list_savings_contributions($1, null, 500, $2)', [household, goal.id]);
      assert.ok(legacy.every(({ created_at }) => new Date(created_at) < new Date(calendar.cutoff)));
      const [latest] = await find();
      assert.deepEqual(Object.keys(latest).sort(), ['created_at', 'id']);
      assert.equal(latest.id, matchId);
      assert.deepEqual(await find({ cents: 700, cutoff: new Date(0) }), []);
      assert.equal((await find({ cents: 800 }))[0].id, boundaryId);
      assert.deepEqual(await find({ cents: 800, cutoff: new Date(new Date(calendar.cutoff).getTime() + 5) }), []);
      await assert.rejects(find({ revision: goal.revision + 1 }), { code: '40001' });
      await assert.rejects(find({ home: households[carol] }), { code: '42501' });
    });

    await asUser(db, bob, async () => {
      await assert.rejects(find(), { code: '42501' });
      await assert.rejects(find({ reader: bob }), { code: '40001' });
    });
    await asUser(db, carol, () => assert.rejects(find({ reader: carol }), { code: '42501' }));
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, () => assert.rejects(find(), { code: '42501' }));
    const { rows: [roles] } = await db.query(`select
      has_function_privilege('authenticated', signature, 'execute') as reader,
      has_function_privilege('anon', signature, 'execute') as visitor,
      has_function_privilege('service_role', signature, 'execute') as service
      from (values ('public.find_recent_savings_contribution(uuid,uuid,uuid,integer,bigint,timestamptz)')) f(signature)`);
    assert.deepEqual(roles, { reader: true, visitor: false, service: false });
  });
});

test('scoped private goal writes lock and verify the reader and household without changing legacy replay rules', async () => {
  await withDatabase(async (db, households) => {
    const home = { reader: alice, household: households[alice] };
    const outside = { reader: carol, household: households[carol] };
    const withOtherReader = { ...home, reader: bob };
    const withOtherHome = { ...home, household: outside.household };
    async function save(tx, scope, { id = null, revision = null, name = 'Emergency fund' } = {}) {
      const { rows: [goal] } = await tx.query('select * from public.save_scoped_savings_goal($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
        [scope.reader, scope.household, id, revision, request, name, 100_000, 20_000, 10_000, '2027-06-30']);
      return goal;
    }
    const remove = (scope, goal) => db.query('select public.delete_scoped_savings_goal($1,$2,$3,$4)',
      [scope.reader, scope.household, goal.id, goal.revision]);

    const original = await db.transaction((tx) => asUser(tx, alice, async () => {
      const goal = await save(tx, home);
      assert.equal(goal.owner_user_id, alice);
      assert.equal(goal.household_id, home.household);
      const { rows: [{ locked }] } = await tx.query(`select count(distinct relation)::int as locked
        from pg_locks where pid = pg_backend_pid() and mode = 'RowShareLock' and granted
          and relation in ('public.profiles'::regclass, 'public.household_members'::regclass)`);
      assert.equal(locked, 2);
      return goal;
    }));
    await asUser(db, alice, async () => {
      for (const invalid of [withOtherReader, withOtherHome, { ...home, reader: null }, { ...home, household: null }]) {
        await assert.rejects(save(db, invalid), { code: '42501' });
        await assert.rejects(remove(invalid, original), { code: '42501' });
      }
      assert.deepEqual(await save(db, home), original);
      assert.deepEqual(await saveGoal(db), original);
      await assert.rejects(save(db, home, { name: 'Different details for the same request' }), { code: '23505' });
    });

    await asUser(db, bob, async () => {
      await assert.rejects(save(db, withOtherReader, { id: original.id, revision: original.revision }), { code: '40001' });
      await assert.rejects(remove(withOtherReader, original), { code: '40001' });
      assert.notEqual((await save(db, withOtherReader)).id, original.id);
    });
    const outsideGoal = await asUser(db, carol, () => save(db, outside));
    assert.notEqual(outsideGoal.id, original.id);
    await db.query('insert into household_members (household_id, user_id, role) values ($1,$2,\'member\')', [home.household, carol]);
    await db.query('update profiles set household_id=$1 where id=$2', [home.household, carol]);
    const moved = { ...outside, household: home.household };
    const movedGoal = await asUser(db, carol, async () => {
      await assert.rejects(save(db, outside), { code: '42501' });
      await assert.rejects(remove(outside, outsideGoal), { code: '42501' });
      const goal = await save(db, moved);
      assert.notEqual(goal.id, outsideGoal.id);
      assert.equal(goal.household_id, home.household);
      return goal;
    });
    await db.query('delete from household_members where user_id=$1 and household_id=$2', [carol, home.household]);
    await asUser(db, carol, async () => {
      await assert.rejects(save(db, moved), { code: '42501' });
      await assert.rejects(remove(moved, movedGoal), { code: '42501' });
    });

    await asUser(db, alice, async () => {
      const change = { id: original.id, revision: original.revision, name: 'Renamed goal' };
      const saved = await save(db, home, change);
      assert.equal(saved.revision, original.revision + 1);
      assert.equal(saved.name, change.name);
      await assert.rejects(save(db, home, change), { code: '40001' });
      await assert.rejects(remove(home, original), { code: '40001' });
      await remove(home, saved);
      await assert.rejects(remove(home, saved), { code: '40001' });
      assert.deepEqual((await db.query('select id from savings_goals where id=$1', [saved.id])).rows, []);
    });
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, async () => {
      await assert.rejects(save(db, home), { code: '42501' });
      await assert.rejects(remove(home, original), { code: '42501' });
    });

    for (const [signature, reader] of [
      ['public.lock_savings_goal_edit_scope(uuid,uuid)', false],
      ['public.save_scoped_savings_goal(uuid,uuid,uuid,integer,text,text,bigint,bigint,bigint,date)', true],
      ['public.delete_scoped_savings_goal(uuid,uuid,uuid,integer)', true],
    ]) {
      const { rows: [grants] } = await db.query(`select has_function_privilege('authenticated', $1, 'EXECUTE') as reader,
        has_function_privilege('anon', $1, 'EXECUTE') as anon, has_function_privilege('service_role', $1, 'EXECUTE') as worker`, [signature]);
      assert.deepEqual(grants, { reader, anon: false, worker: false });
    }
    assert.deepEqual((await db.query('select public.mintea_release_version() as version')).rows, [{ version: release }]);
  });
});

function readContributionPlan(db, goal, householdId = goal.household_id) {
  return db.query(`
    select id, cadence, amount_cents, first_due_on::text, next_due_on::text,
      reporting_date::text, last_resolved_on::text, due_count, recorded_count, linked
    from read_savings_contribution_plan($1, $2, $3)
  `, [householdId, goal.id, goal.revision]).then(({ rows: [plan] }) => plan);
}

function saveContributionPlan(db, goal, cadence, cents, date) {
  return db.query('select save_savings_contribution_plan($1, $2, $3, $4, $5, $6)',
    [goal.household_id, goal.id, goal.revision, cadence, cents, date]);
}

function resolveContributionPlan(db, goal, plan, record, dueOn = plan.next_due_on) {
  return db.query('select resolve_savings_contribution_plan_occurrence($1, $2, $3, $4, $5, $6, $7) as recorded',
    [goal.household_id, goal.id, goal.revision, plan.id, dueOn, plan.amount_cents, record]).then(({ rows: [result] }) => result.recorded);
}

function checkPlannedDate(db, goal, plan, user = alice) {
  return db.query('select check_savings_contribution_plan_occurrence($1, $2, $3, $4, $5, $6, $7) as outcome',
    [user, goal.household_id, goal.id, goal.revision, plan.id, plan.next_due_on, plan.amount_cents])
    .then(({ rows: [result] }) => result.outcome);
}

test('planned Undo requires the versioned read and exact due date while preserving the original decision', async () => {
  await withDatabase(async (db, households, old) => {
    const { recorded, entry, checkedPlan, checkedGoal } = await asUser(db, alice, async () => {
      const latest = () => db.query('select * from savings_goals where id = $1', [old.id]).then(({ rows: [goal] }) => goal);
      const decisions = () => db.query(`select due_on::text, amount_cents, contribution_id, resolved_at
        from savings_contribution_plan_entries where goal_id = $1 order by due_on`, [old.id]).then(({ rows }) => rows);

      assert.deepEqual(await latest(), old);
      const [legacy] = await contributionActivity(db, old);
      assert.equal(legacy.can_reverse, false);
      await assert.rejects(reverseContribution(db, old, legacy), { code: '40001' });

      const feb = await readContributionPlan(db, old);
      assert.equal(await checkPlannedDate(db, old, feb), 'open');
      assert.equal(await checkPlannedDate(db, old, { ...feb, id: old.id }), 'changed');
      await assert.rejects(checkPlannedDate(db, old, feb, bob), { code: '42501' });
      await assert.rejects(checkPlannedDate(db, old, { ...feb, amount_cents: 0 }), { code: '22023' });
      assert.equal(feb.next_due_on, '2024-02-29');
      assert.equal(feb.recorded_count, 1);
      assert.equal(await resolveContributionPlan(db, old, feb, true), true);
      assert.equal(await resolveContributionPlan(db, old, feb, true), true);
      const recorded = await latest();
      assert.equal(recorded.revision, old.revision + 1);
      assert.equal(recorded.saved_cents, old.saved_cents + feb.amount_cents);
      await assert.rejects(checkPlannedDate(db, old, feb), { code: '40001' });
      assert.equal(await checkPlannedDate(db, recorded, feb), 'recorded');
      assert.equal(await checkPlannedDate(db, recorded, { ...feb, amount_cents: feb.amount_cents + 1 }), 'changed');
      assert.equal(await checkPlannedDate(db, recorded, { ...feb, id: old.id }), 'changed');

      const originalDecisions = await decisions();
      const [janDecision, febDecision] = originalDecisions;
      assert.equal(janDecision.contribution_id, legacy.id);
      assert.equal(febDecision.due_on, feb.next_due_on);
      const v1 = (await contributionActivity(db, recorded)).find(({ id }) => id === febDecision.contribution_id);
      assert.equal(v1.can_reverse, false);
      assert.equal(Object.hasOwn(v1, 'due_on'), false);
      const entries = await versionedActivity(db, recorded);
      const entry = entries.find(({ id }) => id === febDecision.contribution_id);
      assert.equal(entry.reversed_at, null);
      assert.equal(entry.can_reverse, true);
      assert.equal(entry.due_on, feb.next_due_on);
      assert.equal(entries.find(({ id }) => id === legacy.id).can_reverse, false);
      assert.deepEqual(await unreadContributions(db, old.household_id), []);
      const march = await readContributionPlan(db, recorded);
      assert.equal(march.next_due_on, '2024-03-31');
      assert.equal(march.last_resolved_on, feb.next_due_on);
      assert.equal(march.recorded_count, 2);

      await assert.rejects(reverseContribution(db, recorded, entry), { code: '40001' });
      await assert.rejects(reversePlannedContribution(db, old, entry), { code: '40001' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry, null), { code: '40001' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry, '2024-01-31'), { code: '40001' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry, entry.due_on, entry.amount_cents + 1), { code: '40001' });
      assert.deepEqual(await latest(), recorded);
      assert.equal(await reversePlannedContribution(db, recorded, entry), true);
      const undone = await latest();
      assert.equal(undone.revision, recorded.revision + 1);
      assert.equal(undone.saved_cents, old.saved_cents);
      assert.equal(await checkPlannedDate(db, undone, feb), 'reversed');
      const activity = (await versionedActivity(db, undone)).find(({ id }) => id === entry.id);
      assert.ok(activity.reversed_at instanceof Date);
      assert.deepEqual(activity, { ...entry, reversed_at: activity.reversed_at, can_reverse: false });
      await assert.rejects(reverseContribution(db, recorded, entry), { code: '40001' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry, '2024-01-31'), { code: '40001' });
      assert.equal(await reversePlannedContribution(db, recorded, entry), true);
      await assert.rejects(reversePlannedContribution(db, undone, entry), { code: '40001' });
      assert.deepEqual(await latest(), undone);
      assert.deepEqual(await decisions(), originalDecisions);
      assert.deepEqual(await readContributionPlan(db, undone), { ...march, recorded_count: 1 });
      assert.deepEqual((await versionedActivity(db, undone)).find(({ id }) => id === entry.id), activity);
      const active = await db.query('select id from list_savings_contributions($1, null, 100, $2)', [old.household_id, old.id]);
      assert.deepEqual(active.rows, [{ id: legacy.id }]);
      await assert.rejects(resolveContributionPlan(db, old, feb, true), { code: 'MT410' });
      await assert.rejects(resolveContributionPlan(db, undone, feb, false), { code: '40001' });
      await assert.rejects(resolveContributionPlan(db, undone, { ...feb, amount_cents: feb.amount_cents + 1 }, true), { code: '40001' });
      await assert.rejects(resolveContributionPlan(db, undone, { ...feb, id: old.id }, true), { code: '40001' });

      assert.equal(await resolveContributionPlan(db, undone, march, false), false);
      const skipped = await latest();
      assert.equal(await checkPlannedDate(db, skipped, march), 'skipped');
      assert.equal(await resolveContributionPlan(db, undone, march, false), false);
      const [retainedJan, retainedFeb, marchDecision] = await decisions();
      assert.deepEqual([retainedJan, retainedFeb], originalDecisions);
      assert.equal(marchDecision.contribution_id, null);
      const april = await readContributionPlan(db, skipped);
      assert.equal(april.next_due_on, '2024-04-30');
      assert.equal(april.recorded_count, 1);
      assert.equal(await resolveContributionPlan(db, skipped, april, true), true);
      const next = await latest();
      assert.equal(await reversePlannedContribution(db, recorded, entry), true);
      await assert.rejects(resolveContributionPlan(db, old, feb, true), { code: 'MT410' });
      assert.deepEqual(await latest(), next);
      assert.equal(next.saved_cents, undone.saved_cents + april.amount_cents);
      const nextEntry = (await versionedActivity(db, next)).find(({ can_reverse }) => can_reverse);
      assert.ok(nextEntry);
      await saveContributionPlan(db, next, null, null, null);
      const stopped = await latest();
      assert.equal(await checkPlannedDate(db, stopped, feb), 'reversed');
      assert.equal(await checkPlannedDate(db, stopped, march), 'skipped');
      assert.equal(await checkPlannedDate(db, stopped, april), 'recorded');
      await assert.rejects(reversePlannedContribution(db, next, nextEntry), { code: '40001' });
      await assert.rejects(saveContributionPlan(db, stopped, 'monthly', feb.amount_cents, feb.next_due_on), { code: '22023' });
      await assert.rejects(resolveContributionPlan(db, old, feb, true), { code: 'MT410' });
      assert.equal(await resolveContributionPlan(db, undone, march, false), false);
      return { recorded, entry, checkedPlan: feb, checkedGoal: stopped };
    });

    await asUser(db, bob, async () => {
      assert.equal(recorded.household_id, households[alice]);
      assert.deepEqual(await contributionActivity(db, recorded), []);
      assert.deepEqual(await versionedActivity(db, recorded), []);
      await assert.rejects(checkPlannedDate(db, checkedGoal, checkedPlan, bob), { code: '40001' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry), { code: '40001' });
    });
    await asUser(db, carol, async () => {
      await assert.rejects(checkPlannedDate(db, checkedGoal, checkedPlan, carol), { code: '42501' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry), { code: '42501' });
    });
    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, async () => {
      await assert.rejects(versionedActivity(db, recorded), { code: '42501' });
      await assert.rejects(checkPlannedDate(db, checkedGoal, checkedPlan), { code: '42501' });
      await assert.rejects(reversePlannedContribution(db, recorded, entry), { code: '42501' });
    });
  }, (db) => asUser(db, alice, async () => {
    const initial = await saveGoal(db);
    await saveContributionPlan(db, initial, 'monthly', 2500, '2024-01-31');
    const withPlan = { ...initial, revision: initial.revision + 1 };
    const jan = await readContributionPlan(db, withPlan);
    assert.equal(await resolveContributionPlan(db, withPlan, jan, true), true);
    const { rows: [old] } = await db.query('select * from savings_goals where id = $1', [initial.id]);
    return old;
  }), plannedReversalMigration);
});

test('a private monthly plan rolls back to its original day number and only reviewed occurrences affect savings', async () => {
  await withDatabase(async (db, households) => {
    const household = households[alice];
    const goal = await asUser(db, alice, async () => {
      const created = await saveGoal(db);
      const latest = () => db.query('select * from savings_goals where id = $1', [created.id]).then(({ rows: [goal] }) => goal);
      assert.equal((await readContributionPlan(db, created)).id, null);
      await saveContributionPlan(db, created, 'monthly', 2500, '2024-01-31');
      let current = await latest();
      assert.equal(current.saved_cents, 20000);
      const jan = await readContributionPlan(db, current);
      assert.equal(jan.next_due_on, '2024-01-31');
      assert.ok(jan.due_count > 2);
      assert.equal(jan.recorded_count, 0);
      await assert.rejects(resolveContributionPlan(db, current, jan, true, '2024-02-29'), /next due date/);

      const reviewedJanGoal = current;
      current = await record(db, current.id, 2500, 'manual-same-amount-001');
      assert.equal((await readContributionPlan(db, current)).next_due_on, '2024-01-31');
      await assert.rejects(resolveContributionPlan(db, reviewedJanGoal, jan, true), /goal changed/i);
      assert.equal(await resolveContributionPlan(db, current, jan, true), true);
      assert.equal(await resolveContributionPlan(db, current, jan, true), true);
      await assert.rejects(resolveContributionPlan(db, current, jan, false), /already reviewed/);
      assert.deepEqual(await unreadContributions(db, household), []);

      current = await latest();
      assert.equal(current.saved_cents, 25000);
      const feb = await readContributionPlan(db, current);
      assert.equal(feb.next_due_on, '2024-02-29');
      assert.equal(feb.due_count, jan.due_count - 1);
      assert.equal(feb.recorded_count, 1);
      current = await saveGoal(db, {
        id: current.id, revision: current.revision, name: current.name, target: current.target_cents, saved: current.saved_cents,
        monthly: 45_001, date: '2028-02-29',
      });
      assert.equal(current.monthly_cents, 45_001);
      assert.equal(new Date(current.target_date).toISOString().slice(0, 10), '2028-02-29');
      assert.equal(current.saved_cents, 25000);
      const afterEstimate = await readContributionPlan(db, current);
      for (const key of ['id', 'cadence', 'amount_cents', 'first_due_on', 'next_due_on', 'last_resolved_on', 'recorded_count']) {
        assert.equal(afterEstimate[key], feb[key], key);
      }
      await assert.rejects(saveContributionPlan(db, current, 'monthly', 3000, '2024-01-31'), { code: '55000' });
      await assert.rejects(saveContributionPlan(db, current, 'biweekly', 2500, '2024-01-31'), { code: '55000' });
      await assert.rejects(saveContributionPlan(db, current, 'monthly', 2500, '2024-03-01'), { code: '55000' });
      await saveContributionPlan(db, current, 'monthly', 2500, '2024-01-31');
      assert.equal((await latest()).revision, current.revision);
      assert.deepEqual(await readContributionPlan(db, current), afterEstimate);
      assert.equal(feb.id, jan.id);
      assert.equal(feb.next_due_on, '2024-02-29');
      assert.equal(feb.amount_cents, 2500);
      assert.equal(await resolveContributionPlan(db, current, feb, false), false);
      assert.equal(await resolveContributionPlan(db, current, feb, false), false);

      current = await latest();
      const march = await readContributionPlan(db, current);
      assert.equal(march.next_due_on, '2024-03-31');
      assert.equal(march.due_count, jan.due_count - 2);
      assert.equal(march.recorded_count, 1);
      assert.equal(march.last_resolved_on, '2024-02-29');
      assert.equal(current.saved_cents, 25000);

      // Corrections never undo a decision or let a retry restore the old total.
      const corrected = await saveGoal(db, { id: current.id, revision: current.revision, saved: 23000 });
      await assert.rejects(saveContributionPlan(db, corrected, 'biweekly', 1200, '2024-03-01'), { code: '55000' });
      await saveContributionPlan(db, corrected, null, null, null);
      const stopped = await latest();
      assert.equal((await readContributionPlan(db, stopped)).id, null);
      assert.equal((await readContributionPlan(db, stopped)).last_resolved_on, '2024-02-29');
      assert.equal(stopped.saved_cents, 23000);
      await assert.rejects(resolveContributionPlan(db, stopped, march, true), /next due date/);
      await assert.rejects(saveContributionPlan(db, stopped, 'weekly', 1200, '2024-02-29'), /after the last reviewed occurrence/);
      await saveContributionPlan(db, stopped, 'biweekly', 1200, '2024-03-01');
      const replacement = await latest();
      const biweekly = await readContributionPlan(db, replacement);
      assert.notEqual(biweekly.id, jan.id);
      assert.equal(biweekly.next_due_on, '2024-03-01');
      assert.equal(await resolveContributionPlan(db, reviewedJanGoal, jan, true), true);
      assert.equal((await latest()).saved_cents, 23000);
      assert.equal(await resolveContributionPlan(db, replacement, biweekly, true), true);
      current = await latest();
      assert.equal((await readContributionPlan(db, current)).next_due_on, '2024-03-15');
      assert.equal(current.saved_cents, 24200);
      const contributions = (await db.query('select * from list_savings_contributions($1, null, 100, $2)', [household, current.id])).rows;
      assert.deepEqual(contributions.map(({ amount_cents }) => amount_cents).sort(), [1200, 2500, 2500]);
      const decisions = (await db.query(`
        select due_on::text, amount_cents, contribution_id, resolved_at
        from savings_contribution_plan_entries order by due_on
      `)).rows;
      assert.deepEqual(decisions.map(({ due_on, amount_cents, contribution_id }) => ({
        due_on, amount_cents, recorded: contribution_id !== null,
      })), [
        { due_on: '2024-01-31', amount_cents: 2500, recorded: true },
        { due_on: '2024-02-29', amount_cents: 2500, recorded: false },
        { due_on: '2024-03-01', amount_cents: 1200, recorded: true },
      ]);
      const byId = new Map(contributions.map((entry) => [entry.id, entry]));
      for (const decision of decisions) {
        if (decision.contribution_id === null) continue;
        const entry = byId.get(decision.contribution_id);
        assert.equal(entry.amount_cents, decision.amount_cents);
        assert.ok(new Date(entry.created_at) <= new Date(decision.resolved_at));
        assert.notEqual(new Date(entry.created_at).toISOString().slice(0, 10), decision.due_on);
        byId.delete(entry.id);
      }
      assert.deepEqual([...byId.values()].map(({ amount_cents }) => amount_cents), [2500]);
      return current;
    });

    await asUser(db, bob, async () => {
      assert.deepEqual((await db.query('select goal_id from savings_contribution_plans')).rows, []);
      assert.deepEqual((await db.query('select goal_id from savings_contribution_plan_entries')).rows, []);
      await assert.rejects(readContributionPlan(db, goal), /unavailable/);
      await assert.rejects(saveContributionPlan(db, goal, 'weekly', 1200, '2024-06-01'), /unavailable/);
    });

    await asUser(db, alice, async () => {
      await assert.rejects(db.query('select plan_id from savings_contribution_plan_entries'), /permission denied/);
      await assert.rejects(db.query('update savings_contribution_plans set next_due_on = current_date'), /permission denied/);
      await db.query('select delete_savings_goal($1, $2)', [goal.id, goal.revision]);
    });
    for (const table of ['savings_contribution_plans', 'savings_contribution_plan_entries', 'savings_goal_contributions']) {
      assert.equal((await db.query(`select count(*)::integer as count from ${table} where goal_id = $1`, [goal.id])).rows[0].count, 0);
    }
  });
});

test('weekly due dates stay open while linked, and future dates and lower-assurance callers cannot record', async () => {
  await withDatabase(async (db, households) => {
    const household = households[alice];
    const account = await seedSavingsAccount(db, household, alice);
    await db.query(`
      update households
      set timezone = case when (clock_timestamp() at time zone 'UTC')::time < time '10:00'
        then 'Etc/GMT+12' else 'Pacific/Kiritimati' end
      where id = $1
    `, [household]);
    const goal = await asUser(db, alice, async () => {
      const created = await saveGoal(db);
      const latest = () => db.query('select * from savings_goals where id = $1', [created.id]).then(({ rows: [goal] }) => goal);
      const { reporting_date: today } = await readContributionPlan(db, created);
      const { rows: [{ tomorrow, last_week, next_week }] } = await db.query(`
        select ($1::date + 1)::text as tomorrow, ($1::date - 7)::text as last_week, ($1::date + 7)::text as next_week
      `, [today]);
      await saveContributionPlan(db, created, 'weekly', 500, tomorrow);
      let current = await latest();
      const future = await readContributionPlan(db, current);
      assert.equal(future.due_count, 0);
      await assert.rejects(resolveContributionPlan(db, current, future, true), /next due date/);
      await saveContributionPlan(db, current, 'weekly', 700, tomorrow);
      current = await latest();
      const editedFuture = await readContributionPlan(db, current);
      assert.equal(editedFuture.id, future.id);
      assert.equal(editedFuture.next_due_on, tomorrow);
      assert.equal(editedFuture.amount_cents, 700);

      await saveContributionPlan(db, current, 'weekly', 500, last_week);
      current = await latest();
      const open = await readContributionPlan(db, current);
      assert.equal(open.due_count, 2);
      await assign(db, current, account.id);
      current = await latest();
      const paused = await readContributionPlan(db, current);
      assert.equal(paused.linked, true);
      assert.equal(paused.due_count, open.due_count);
      assert.equal(paused.recorded_count, 0);
      await assert.rejects(saveContributionPlan(db, current, 'monthly', 500, '2025-01-02'), /manual tracking/);
      await assert.rejects(resolveContributionPlan(db, current, paused, true), /manual tracking/);
      await assert.rejects(resolveContributionPlan(db, current, paused, false), /manual tracking/);

      await assign(db, current, null);
      current = await latest();
      const unlinked = await readContributionPlan(db, current);
      assert.equal(unlinked.linked, false);
      assert.equal(unlinked.next_due_on, last_week);
      assert.equal(await resolveContributionPlan(db, current, unlinked, true), true);
      current = await latest();
      const dueToday = await readContributionPlan(db, current);
      assert.equal(dueToday.next_due_on, today);
      assert.equal(dueToday.due_count, 1);
      await assert.rejects(saveContributionPlan(db, current, 'weekly', 700, last_week), { code: '55000' });
      assert.equal(await resolveContributionPlan(db, current, dueToday, false), false);

      current = await latest();
      assert.equal((await readContributionPlan(db, current)).next_due_on, next_week);
      await saveContributionPlan(db, current, 'weekly', 700, last_week);
      current = await latest();
      const later = await readContributionPlan(db, current);
      assert.equal(later.id, open.id);
      assert.equal(later.next_due_on, next_week);
      assert.equal(later.amount_cents, 700);

      await saveContributionPlan(db, current, null, null, null);
      current = await latest();
      assert.equal((await readContributionPlan(db, current)).id, null);
      assert.equal((await readContributionPlan(db, current)).last_resolved_on, today);
      assert.equal(await resolveContributionPlan(db, current, unlinked, true), true);
      assert.equal((await latest()).saved_cents, 20500);
      return current;
    });

    await db.query("insert into auth.mfa_factors values ($1, 'verified')", [alice]);
    await asUser(db, alice, async () => {
      assert.deepEqual((await db.query('select goal_id from savings_contribution_plan_entries')).rows, []);
      await assert.rejects(readContributionPlan(db, goal), /verify your current savings workspace/i);
      await assert.rejects(saveContributionPlan(db, goal, 'weekly', 500, '2025-02-02'), /verify your current savings workspace/i);
    });
  });
});
