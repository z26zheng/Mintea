import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
// P6.1 family-account authorization and the empty-household invite beta.

import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';
import { accountAccessFingerprint } from '../apps/mintea/lib/accountAccess.ts';
import { canConfirmDeletion } from '../apps/mintea/lib/deletionReview.ts';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');

const ids = {
  alice: '40000000-0000-4000-8000-000000000001',
  bob: '40000000-0000-4000-8000-000000000002',
  carol: '40000000-0000-4000-8000-000000000003',
};

async function applyMigrations(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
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
    await db.exec(fictionalEnrollment);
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

async function insertAccount(db, householdId, name, visibility = 'family') {
  const { rows } = await db.query(
    `insert into accounts
       (household_id, name, type, current_balance_cents, is_asset, is_manual, visibility)
     values ($1, $2, 'depository', 100000, true, true, $3)
     returning id, owner_user_id, visibility`,
    [householdId, name, visibility],
  );
  return rows[0];
}

async function previewJoin(db, userId, token) {
  const { rows: [review] } = await asUser(db, userId, () =>
    db.query('select * from preview_family_invitation($1)', [token]),
  );
  return review;
}

test('only the addressed recipient with current MFA can preview an available invitation', async () => {
  await withDb(async (db, households) => {
    await db.query("update households set name = 'Alice Family' where id = $1", [households[ids.alice]]);
    await insertAccount(db, households[ids.alice], 'Private account in the inviting family', 'private');
    const { rows: [invite] } = await asUser(db, ids.alice, () =>
      db.query("select id,token from create_family_invitation('bob@example.com')"),
    );
    const preview = () => previewJoin(db, ids.bob, invite.token);
    await assert.rejects(previewJoin(db, ids.carol, invite.token), /unavailable for your sign-in/);

    const review = await preview();
    assert.match(review.revision, /^[a-f0-9]{64}$/);
    assert.deepEqual(review, {
      source_household_id: households[ids.bob],
      target_name: 'Alice Family',
      invitation_role: 'member',
      status: 'ready',
      blockers: [],
      private_goal_count: 0,
      private_report_count: 0,
      private_savings_plan_count: 0,
      private_search_count: 0,
      searches_with_family_filters: 0,
      orphan_tag_months: [],
      revision: review.revision,
    });
    assert.deepEqual((await db.query(
      'select household_id from household_members where user_id = $1', [ids.bob],
    )).rows, [{ household_id: households[ids.bob] }]);

    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [ids.bob]);
    await assert.rejects(preview(), { code: '42501' });
    await assert.rejects(asUser(db, ids.bob, () =>
      db.query('select * from accept_reviewed_family_invitation($1,$2)', [invite.token, review.revision]),
    ), { code: '42501' });

    const session = '70000000-0000-4000-8000-000000000001';
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')", [session, ids.bob]);
    await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
    assert.deepEqual(await preview(), review);
    await db.query("update family_invitations set expires_at = now() - interval '1 hour' where id = $1", [invite.id]);
    await assert.rejects(preview(), /unavailable for your sign-in/);
    await assert.rejects(asUser(db, ids.bob, () =>
      db.query('select * from accept_reviewed_family_invitation($1,$2)', [invite.token, review.revision]),
    ), /unavailable for your sign-in/);

    const { rows: [permissions] } = await db.query(`
      select has_function_privilege('anon', 'public.preview_family_invitation(text)', 'EXECUTE') as anonymous_preview,
             has_function_privilege('authenticated', 'public.household_join_resource_blockers(uuid,uuid)', 'EXECUTE') as direct_blockers
    `);
    assert.deepEqual(permissions, { anonymous_preview: false, direct_blockers: false });
  });
});

test('reviewed acceptance rechecks private records and preserves them for their owner', async () => {
  await withDb(async (db, households) => {
    const source = households[ids.bob];
    const target = households[ids.alice];
    const [goal, report] = await asUser(db, ids.bob, async () => {
      const { rows: [goal] } = await db.query(`
        select id from save_savings_goal(null,null,'join-review-goal-001','Emergency fund',10000,0,100,null)
      `);
      await db.query("select * from record_savings_goal_contribution($1,2500,'join-review-contribution-001')", [goal.id]);
      await db.query("select save_savings_contribution_plan($1,$2,2,'weekly',100,'2020-01-01')", [source, goal.id]);
      const { rows: [plan] } = await db.query('select id from read_savings_contribution_plan($1,$2,3)', [source, goal.id]);
      await db.query("select resolve_savings_contribution_plan_occurrence($1,$2,3,$3,'2020-01-01',100,false)", [source, goal.id, plan.id]);
      const { rows: [report] } = await db.query(`
        insert into saved_reports (owner_user_id,household_id,name,settings)
        values ($1,$2,'My report','{}') returning id
      `, [ids.bob, source]);
      return [goal, report];
    });
    const { rows: [invite] } = await asUser(db, ids.alice, () =>
      db.query("select id,token from create_family_invitation('bob@example.com')"),
    );
    const preview = () => previewJoin(db, ids.bob, invite.token);
    const accept = (revision) => asUser(db, ids.bob, () =>
      db.query('select * from accept_reviewed_family_invitation($1,$2)', [invite.token, revision]),
    );

    const initial = await preview();
    assert.equal(initial.status, 'ready');
    assert.equal(initial.private_goal_count, 1);
    assert.equal(initial.private_report_count, 1);
    assert.equal(initial.private_savings_plan_count, 1);
    await asUser(db, ids.bob, () =>
      db.query("update saved_reports set name = 'Updated report' where id = $1", [report.id]),
    );
    await assert.rejects(accept(initial.revision), { code: '40001' });
    assert.deepEqual((await db.query('select household_id from profiles where id = $1', [ids.bob])).rows,
      [{ household_id: source }]);
    assert.deepEqual((await db.query('select accepted_at from family_invitations where id = $1', [invite.id])).rows,
      [{ accepted_at: null }]);

    const updated = await preview();
    assert.notEqual(updated.revision, initial.revision);
    assert.deepEqual((await accept(updated.revision)).rows, [{ household_id: target, role: 'member' }]);
    assert.equal((await preview()).status, 'joined');
    assert.deepEqual((await accept(updated.revision)).rows, [{ household_id: target, role: 'member' }]);
    assert.deepEqual((await db.query('select id from households where id = $1', [source])).rows, []);
    assert.deepEqual((await db.query('select goal_id,amount_cents from savings_goal_contributions')).rows,
      [{ goal_id: goal.id, amount_cents: 2500 }]);
    await asUser(db, ids.bob, async () => {
      assert.deepEqual((await db.query('select id,household_id,saved_cents from savings_goals')).rows,
        [{ id: goal.id, household_id: target, saved_cents: 2500 }]);
      assert.deepEqual((await db.query('select next_due_on::text from savings_contribution_plans where goal_id=$1', [goal.id])).rows,
        [{ next_due_on: '2020-01-08' }]);
      assert.deepEqual((await db.query('select due_on::text,contribution_id from savings_contribution_plan_entries where goal_id=$1', [goal.id])).rows,
        [{ due_on: '2020-01-01', contribution_id: null }]);
      assert.deepEqual((await db.query('select id,household_id,name from saved_reports')).rows,
        [{ id: report.id, household_id: target, name: 'Updated report' }]);
    });
    await asUser(db, ids.alice, async () => {
      assert.deepEqual((await db.query('select id from savings_goals')).rows, []);
      assert.deepEqual((await db.query('select goal_id from savings_contribution_plans')).rows, []);
      assert.deepEqual((await db.query('select id from saved_reports')).rows, []);
    });
  });
});

test('an owner can invite an empty user and acceptance moves the bootstrap family atomically', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];
    const sourceHousehold = households[ids.bob];

    const { rows: created } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );

    assert.equal(created.length, 1);
    assert.equal(created[0].email, 'bob@example.com');
    assert.equal(created[0].role, 'member');
    assert.ok(created[0].token.length >= 60);

    const { rows: sourceState } = await asUser(db, ids.bob, () =>
      db.query(
        `select
           (select household_id from profiles where id = $1) as household_id,
           (select count(*)::int from household_members where household_id = (select household_id from profiles where id = $1)) as members,
           (select count(*)::int from accounts where household_id = (select household_id from profiles where id = $1)) as accounts`,
        [ids.bob],
      ),
    );
    assert.deepEqual(sourceState, [
      { household_id: sourceHousehold, members: 1, accounts: 0 },
    ]);

    const { rows: accepted } = await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
    );

    assert.deepEqual(accepted, [
      { household_id: targetHousehold, role: 'member' },
    ]);

    const { rows: bobProfile } = await db.query(
      `select household_id from profiles where id = $1`,
      [ids.bob],
    );
    assert.equal(bobProfile[0].household_id, targetHousehold);

    const { rows: bobMemberships } = await db.query(
      `select count(*)::int as count from household_members where user_id = $1`,
      [ids.bob],
    );
    assert.deepEqual(bobMemberships, [{ count: 1 }]);

    const { rows: sourceRows } = await db.query(
      `select id from households where id = $1`,
      [sourceHousehold],
    );
    assert.equal(sourceRows.length, 0);

    // Repeating the same tap is idempotent for the same accepted user.
    const { rows: repeated } = await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
    );
    assert.deepEqual(repeated, accepted);

    const { rows: members } = await asUser(db, ids.bob, () =>
      db.query(`select * from get_family_members()`),
    );
    assert.deepEqual(
      members.map((member) => ({
        user_id: member.user_id,
        email: member.email,
        role: member.role,
      })),
      [
        { user_id: ids.alice, email: 'alice@example.com', role: 'owner' },
        { user_id: ids.bob, email: 'bob@example.com', role: 'member' },
      ],
    );

    await assert.rejects(
      asUser(db, ids.bob, () =>
        db.query(`select * from create_family_invitation('carol@example.com')`),
      ),
      /only family owners/i,
    );
  });
});

test('join rejects a Plaid-environment mismatch without changing membership', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];
    const sourceHousehold = households[ids.bob];

    await db.query(
      `update households set plaid_environment = 'sandbox' where id = $1`,
      [targetHousehold],
    );

    const { rows: created } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );

    await assert.rejects(
      asUser(db, ids.bob, () =>
        db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
      ),
      /different plaid environments/i,
    );
    assert.deepEqual((await previewJoin(db, ids.bob, created[0].token)).blockers, ['different_environment']);

    const { rows: state } = await db.query(
      `select
         (select household_id from profiles where id = $1) as household_id,
         (select count(*)::int from household_members where user_id = $1) as memberships,
         (select count(*)::int from household_members where household_id = $2 and user_id = $1) as target_memberships`,
      [ids.bob, targetHousehold],
    );
    assert.deepEqual(state, [
      { household_id: sourceHousehold, memberships: 1, target_memberships: 0 },
    ]);
  });
});

test('join rejects a caller with multiple active family memberships', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];
    const sourceHousehold = households[ids.bob];
    const extraHousehold = '50000000-0000-4000-8000-000000000001';

    await db.query(
      `insert into households (id, name) values ($1, 'Extra family')`,
      [extraHousehold],
    );
    await db.query(
      `insert into household_members (household_id, user_id, role)
       values ($1, $2, 'owner')`,
      [extraHousehold, ids.bob],
    );
    await insertAccount(db, sourceHousehold, 'Private account outside the join preview', 'private');

    const { rows: created } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );

    await assert.rejects(
      asUser(db, ids.bob, () =>
        db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
      ),
      /exactly one family/i,
    );
    assert.deepEqual((await previewJoin(db, ids.bob, created[0].token)).blockers, ['current_membership']);

    const { rows: state } = await db.query(
      `select
         (select household_id from profiles where id = $1) as household_id,
         (select count(*)::int from household_members where user_id = $1) as memberships,
         (select count(*)::int from household_members where household_id = $2 and user_id = $1) as target_memberships`,
      [ids.bob, targetHousehold],
    );
    assert.deepEqual(state, [
      { household_id: sourceHousehold, memberships: 2, target_memberships: 0 },
    ]);
  });
});

test('account privacy is enforced for direct rows, dependent rows, and aggregates', async () => {
  await withDb(async (db, households) => {
    const targetHousehold = households[ids.alice];

    const familyAccount = await insertAccount(
      db,
      targetHousehold,
      'Family checking',
      'family',
    );
    const privateAccount = await insertAccount(
      db,
      targetHousehold,
      'Alice private savings',
      'private',
    );

    await db.query(
      `insert into transactions
         (household_id, account_id, date, amount_cents, description)
       values
         ($1, $2, '2026-08-01', -1200, 'Family purchase'),
         ($1, $3, '2026-08-01', -9900, 'Private purchase')`,
      [targetHousehold, familyAccount.id, privateAccount.id],
    );
    await db.query(
      `insert into account_balances
         (household_id, account_id, date, balance_cents)
       values
         ($1, $2, '2026-08-01', 100000),
         ($1, $3, '2026-08-01', 900000)`,
      [targetHousehold, familyAccount.id, privateAccount.id],
    );

    const invite = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );
    await asUser(db, ids.bob, () =>
      db.query(`select * from accept_family_invitation($1)`, [invite.rows[0].token]),
    );

    await asUser(db, ids.bob, async () => {
      const { rows: accounts } = await db.query(
        `select name, visibility from accounts order by name`,
      );
      assert.deepEqual(accounts, [{ name: 'Family checking', visibility: 'family' }]);

      const { rows: transactions } = await db.query(
        `select description from transactions order by description`,
      );
      assert.deepEqual(transactions, [{ description: 'Family purchase' }]);

      const { rows: netWorth } = await db.query(
        `select net_cents from net_worth_series('2026-08-01', '2026-08-01')`,
      );
      assert.deepEqual(netWorth, [{ net_cents: 100000 }]);

      const { rows: sharedUpdate } = await db.query(
        `update accounts set name = 'Shared checking' where id = $1 returning name`,
        [familyAccount.id],
      );
      assert.deepEqual(sharedUpdate, [{ name: 'Shared checking' }]);

      await assert.rejects(
        db.query(
          `update accounts set visibility = 'private' where id = $1`,
          [familyAccount.id],
        ),
        /only the account owner/i,
      );
    });

    await asUser(db, ids.alice, async () => {
      const { rows: privateRows } = await db.query(
        `select name from accounts where id = $1`,
        [privateAccount.id],
      );
      assert.deepEqual(privateRows, [{ name: 'Alice private savings' }]);

      await db.query(
        `update accounts set visibility = 'family' where id = $1`,
        [privateAccount.id],
      );
    });

    await asUser(db, ids.bob, async () => {
      const { rows: nowShared } = await db.query(
        `select name, visibility from accounts order by name`,
      );
      assert.deepEqual(nowShared, [
        { name: 'Alice private savings', visibility: 'family' },
        { name: 'Shared checking', visibility: 'family' },
      ]);
    });
  });
});

test('revoked invitations cannot be accepted', async () => {
  await withDb(async (db, households) => {
    const { rows: created } = await asUser(db, ids.alice, () =>
      db.query(`select * from create_family_invitation('bob@example.com')`),
    );

    const { rows: revoked } = await asUser(db, ids.alice, () =>
      db.query(`select revoke_family_invitation($1) as revoked`, [created[0].id]),
    );
    assert.deepEqual(revoked, [{ revoked: true }]);
    await assert.rejects(previewJoin(db, ids.bob, created[0].token), /unavailable for your sign-in/);

    await assert.rejects(
      asUser(db, ids.bob, () =>
        db.query(`select * from accept_family_invitation($1)`, [created[0].token]),
      ),
      /invalid or expired/i,
    );

    // The target household is still intact; revocation never mutates family data.
    const { rows: target } = await db.query(
      `select id from households where id = $1`,
      [households[ids.alice]],
    );
    assert.equal(target.length, 1);
  });
});

test('financial history reconciles posted activity and balances by currency and account visibility', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.alice];
    await db.exec("set time zone 'America/Los_Angeles'");
    const { rows: invites } = await asUser(db, ids.alice, () =>
      db.query(`select token from create_family_invitation('bob@example.com')`),
    );
    await asUser(db, ids.bob, () => db.query(
      `select * from accept_family_invitation($1)`, [invites[0].token],
    ));

    async function account(name, {
      owner = ids.alice, currency = 'USD', type = 'depository', asset = true,
      visibility = 'family', included = true, deleted = null,
    } = {}) {
      const { rows } = await db.query(
        `insert into accounts
           (household_id, owner_user_id, name, currency, type, is_asset, is_manual,
            visibility, include_in_net_worth, deleted_at)
         values ($1, $2, $3, $4, $5, $6, true, $7, $8, $9) returning id`,
        [household, owner, name, currency, type, asset, visibility, included, deleted],
      );
      return rows[0].id;
    }
    const cash = await account('Shared checking');
    const credit = await account('Shared card', { type: 'credit', asset: false });
    const euros = await account('Shared EUR', { currency: 'EUR' });
    const privateCash = await account('Private checking', { owner: ids.bob, visibility: 'private' });
    const omitted = await account('Excluded from net worth', { included: false });
    const removed = await account('Deleted', { deleted: '2026-01-01' });

    await db.query(
      `insert into account_balances (household_id, account_id, date, balance_cents)
       values
         ($1, $2, '2021-03-01', 100000), ($1, $2, '2026-02-28', 125000),
         ($1, $3, '2026-01-03', -50000), ($1, $4, '2026-01-01', 200000),
         ($1, $5, '2026-01-01', 400000), ($1, $6, '2020-01-01', 333000),
         ($1, $7, '2026-01-01', 999000)`,
      [household, cash, credit, euros, privateCash, omitted, removed],
    );

    const { rows: transferCategories } = await db.query(
      `select id from categories where household_id = $1 and system_key = 'transfer'`, [household],
    );
    const transfer = transferCategories[0].id;
    async function transaction(amount, {
      accountId = cash, date = '2026-02-28', currency = 'USD', category = null,
      split = false, parent = null, hidden = false, pending = false, deleted = null,
    } = {}) {
      const { rows } = await db.query(
        `insert into transactions
           (household_id, account_id, date, amount_cents, currency, category_id, description,
            has_splits, parent_id, is_hidden, is_pending, deleted_at)
         values ($1, $2, $3, $4, $5, $6, 'Fixture entry', $7, $8, $9, $10, $11)
         returning id`,
        [household, accountId, date, amount, currency, category, split, parent, hidden, pending, deleted],
      );
      return rows[0].id;
    }

    await transaction(1000);
    await transaction(-100);
    await transaction(25);
    await transaction(-45, { accountId: omitted });
    await transaction(55, { accountId: euros, currency: 'EUR' });
    await transaction(-300, { accountId: privateCash });
    await transaction(-400, { accountId: removed });
    await transaction(-500, { pending: true });
    await transaction(-500, { hidden: true });
    await transaction(-500, { deleted: '2026-02-28' });
    await transaction(-500, { category: transfer });
    const debit = await transaction(-500);
    const creditSide = await transaction(500, { accountId: omitted, date: '2026-02-27' });
    await asUser(db, ids.alice, () => db.query('select link_transfer_pair($1, $2)', [debit, creditSide]));

    const root = await transaction(-400, { split: true });
    await transaction(-175, { parent: root });
    await transaction(-225, { parent: root });
    await transaction(-500, { parent: root, hidden: true });
    await transaction(-500, { parent: root, pending: true });
    const legacyRoot = await transaction(-80);
    await transaction(-80, { parent: legacyRoot });

    for (const ineligible of [
      { hidden: true }, { pending: true }, { deleted: '2026-02-28' },
      { category: transfer },
    ]) {
      // Using the preceding day also verifies cross-page parent eligibility.
      const parent = await transaction(-100, { split: true, date: '2026-02-27', ...ineligible });
      await transaction(-100, { parent });
    }

    const usd = await asUser(db, ids.alice, () => db.query(
      `select day::text, assets_cents, liabilities_cents, cash_cents, net_cents, cash_flow_cents
         from financial_chart_series('2021-02-28', '2026-02-28')`,
    ));
    assert.equal(usd.rows.length, 1827);
    assert.deepEqual(usd.rows[0], {
      day: '2021-02-28', assets_cents: null, liabilities_cents: null,
      cash_cents: null, net_cents: null, cash_flow_cents: 0,
    });
    assert.equal(usd.rows[1].net_cents, 100000);
    assert.deepEqual(usd.rows.at(-1), {
      day: '2026-02-28', assets_cents: 125000, liabilities_cents: -50000,
      cash_cents: 125000, net_cents: 75000, cash_flow_cents: 400,
    });

    const { rows: covered } = await asUser(db, ids.alice, () => db.query(
      `select day::text, net_cents, balance_coverage
         from financial_chart_series_with_coverage('2026-01-02', '2026-01-04', 'USD')`,
    ));
    assert.deepEqual(covered.map(({ net_cents, balance_coverage: { netWorth } }) => [net_cents, netWorth]), [
      [100000, { eligibleAccounts: 2, coveredAccounts: 1, recordedAccounts: 0, lastRecordedDate: '2021-03-01', unverifiedAccounts: 0 }],
      [50000, { eligibleAccounts: 2, coveredAccounts: 2, recordedAccounts: 1, lastRecordedDate: '2026-01-03', unverifiedAccounts: 0 }],
      [50000, { eligibleAccounts: 2, coveredAccounts: 2, recordedAccounts: 0, lastRecordedDate: '2026-01-03', unverifiedAccounts: 0 }],
    ]);
    assert.deepEqual(covered[0].balance_coverage.liabilities,
      { eligibleAccounts: 1, coveredAccounts: 0, recordedAccounts: 0, lastRecordedDate: null, unverifiedAccounts: 0 });
    assert.deepEqual(covered[2].balance_coverage.cash,
      { eligibleAccounts: 1, coveredAccounts: 1, recordedAccounts: 0, lastRecordedDate: '2021-03-01', unverifiedAccounts: 0 });

    const lastDay = await asUser(db, ids.alice, () => db.query(
      `select cash_flow_cents from financial_chart_series('2026-02-28', '2026-02-28')`,
    ));
    assert.equal(lastDay.rows[0].cash_flow_cents, 400);

    const eur = await asUser(db, ids.alice, () => db.query(
      `select net_cents, cash_flow_cents from financial_chart_series('2026-02-28', '2026-02-28', 'eur')`,
    ));
    assert.deepEqual(eur.rows, [{ net_cents: 200000, cash_flow_cents: 55 }]);
    const eurHistory = await asUser(db, ids.alice, () => db.query(
      `select day::text, net_cents from net_worth_series('2025-12-31', '2026-01-02', 'EUR')`,
    ));
    assert.deepEqual(eurHistory.rows, [
      { day: '2026-01-01', net_cents: 200000 },
      { day: '2026-01-02', net_cents: 200000 },
    ]);

    const bob = await asUser(db, ids.bob, () => db.query(
      `select net_cents, cash_flow_cents from financial_chart_series('2026-02-28', '2026-02-28')`,
    ));
    assert.deepEqual(bob.rows, [{ net_cents: 475000, cash_flow_cents: 100 }]);
    await assert.rejects(asUser(db, ids.alice, () => db.query(
      `select * from financial_chart_series('2021-02-27', '2026-02-28')`,
    )), /five years/);
  });
});

test('a signup household with saved resources cannot be discarded during invite acceptance', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.bob];
    const invite = await asUser(db, ids.alice, () =>
      db.query("select token from create_family_invitation('bob@example.com')"));
    const token = invite.rows[0].token;
    const initial = await previewJoin(db, ids.bob, token);
    assert.equal(initial.status, 'ready');
    const resources = [
      ['accounts', 'financial_activity', `
        insert into accounts (household_id,name,type,current_balance_cents,is_manual)
        values ($1,'Savings','depository',0,true)
      `, [household]],
      ['savings_goals', 'retained_records', `
        insert into savings_goals (
          household_id, owner_user_id, create_request_id, name, target_cents, saved_cents, monthly_cents
        ) values ($1, $2, 'fixture-request-0001', 'Emergency fund', 10000, 0, 100)
      `, [household, ids.carol]],
      ['recurring_bill_plans', 'bill_plans', `
        insert into recurring_bill_plans (household_id, user_id, name, amount_cents, currency, cadence, anchor_date)
        values ($1, $2, 'Rent', 90000, 'USD', 'monthly', '2026-12-01')
      `, [household, ids.bob]],
      ['budget_category_plans', 'budget_plans', `
        insert into budget_category_plans (household_id, category_id, month, planned_cents)
        select $1, category.id, '2026-12-01', 1000 from categories category
        where category.household_id = $1 limit 1
      `, [household]],
      ['budget_month_caps', 'budget_plans', `
        insert into budget_month_caps (household_id, month, cap_cents) values ($1, '2026-12-01', 1000)
      `, [household]],
      ['tags', 'transaction_settings', "insert into tags (household_id, name) values ($1, 'Important')", [household]],
      ['plaid_items', 'bank_connections', `
        insert into plaid_items (household_id, owner_user_id, plaid_item_id)
        values ($1, $2, 'fixture-accountless-item')
      `, [household, ids.bob]],
    ];

    async function stillInSource() {
      await assert.rejects(asUser(db, ids.bob, () =>
        db.query('select * from accept_reviewed_family_invitation($1,$2)', [token, initial.revision]),
      ), { code: '40001' });
      await assert.rejects(
        asUser(db, ids.bob, () => db.query('select * from accept_family_invitation($1)', [token])),
        /contains saved data or other members/,
      );
      assert.deepEqual((await db.query(
        'select household_id from profiles where id = $1', [ids.bob],
      )).rows, [{ household_id: household }]);
      assert.equal((await db.query(
        'select count(*) as count from family_invitations where accepted_at is not null',
      )).rows[0].count, 0);
    }

    for (const [table, blocker, statement, values] of resources) {
      await db.query(statement, values);
      const review = await previewJoin(db, ids.bob, token);
      assert.equal(review.status, 'blocked');
      assert.deepEqual(review.blockers, [blocker]);
      await stillInSource();
      assert.equal((await db.query(
        `select count(*) as count from ${table} where household_id = $1`, [household],
      )).rows[0].count, 1);
      await db.query(`delete from ${table} where household_id = $1`, [household]);
    }

    await db.query("update category_groups set name = 'Personal income' where household_id = $1 and name = 'Income'", [household]);
    await stillInSource();
    assert.deepEqual((await previewJoin(db, ids.bob, token)).blockers, ['custom_categories']);
    await db.query("update category_groups set name = 'Income' where household_id = $1 and name = 'Personal income'", [household]);

    const { rows: [removedTag] } = await db.query("insert into tags(household_id,name) values ($1,'A removed tag') returning id", [household]);
    const { rows: [{ id: orphanId }] } = await asUser(db, ids.bob, () => db.query(
      "select id from save_budget_tag_plan($1,$2,'2026-12-01',1234,null,null)", [household, removedTag.id],
    ));
    await asUser(db, ids.bob, () => db.query('delete from tags where id=$1', [removedTag.id]));
    await stillInSource();
    const orphanReview = await previewJoin(db, ids.bob, token);
    assert.deepEqual(orphanReview.blockers, ['orphan_tag_plans']);
    assert.deepEqual(orphanReview.orphan_tag_months, [new Date('2026-12-01T00:00:00Z')]);
    const { rows: [orphan] } = await asUser(db, ids.bob, () => db.query(
      'select id,tag_id,revision,cap_cents::text from budget_tag_plans where id=$1', [orphanId],
    ));
    assert.deepEqual(orphan, { id: orphanId, tag_id: null, revision: 2, cap_cents: '1234' });
    await asUser(db, ids.bob, () => db.query('select remove_budget_tag_plan($1,$2,$3)', [household, orphan.id, orphan.revision]));
    await db.query(`insert into notification_preferences(user_id,notification_kind,email_enabled,in_app_enabled,timezone)
      values ($1,'weekly-review',false,true,'America/Toronto')`, [ids.bob]);

    await asUser(db, ids.bob, () => db.query('select * from accept_family_invitation($1)', [token]));
    assert.deepEqual((await db.query('select household_id from profiles where id = $1', [ids.bob])).rows,
      [{ household_id: households[ids.alice] }]);
    assert.deepEqual((await db.query('select id from households where id = $1', [household])).rows, []);
    assert.deepEqual((await asUser(db, ids.bob, () => db.query("select in_app_enabled,timezone from notification_preferences where notification_kind='weekly-review'"))).rows,
      [{ in_app_enabled: true, timezone: 'America/Toronto' }]);
  });
});

async function deletionOperation(db, name, user, item) {
  const allowed = {
    preview: 'review_account_deletion($1)',
    prepare: "prepare_reviewed_account_deletion($1, review_account_deletion($1)->>'reviewRevision')",
    record: 'record_account_deletion_disconnect($1, $2)',
    finish: 'finish_account_deletion($1)',
  };
  await db.exec('set role service_role');
  try {
    const result = await db.query(`select public.${allowed[name]} as result`, item ? [user, item] : [user]);
    return result.rows[0].result;
  } finally {
    await db.exec('reset role');
  }
}

test('a Family goal stays available after the recipient exits until the creator stops sharing', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.bob];
    const { rows: [recipientInvite] } = await asUser(db, ids.bob, () =>
      db.query("select token from create_family_invitation('carol@example.com')"));
    await asUser(db, ids.carol, () => db.query('select * from accept_family_invitation($1)', [recipientInvite.token]));
    const { rows: recipients } = await db.query(
      'select user_id,membership_token from household_members where household_id=$1 and user_id=$2', [household, ids.carol],
    );
    const { rows: [goal] } = await asUser(db, ids.bob, () => db.query(
      "select create_family_savings_goal($1,gen_random_uuid(),'Family trip',10000,$2) as id",
      [household, JSON.stringify(recipients)],
    ));

    assert.deepEqual(await deletionOperation(db, 'prepare', ids.carol), { blockedReason: null, itemIds: [] });
    assert.deepEqual(await deletionOperation(db, 'finish', ids.carol), { outcome: 'left-household', connectionsRemoved: 0 });
    await db.query('delete from auth.users where id=$1', [ids.carol]);
    const { rows: [invite] } = await asUser(db, ids.alice, () =>
      db.query("select token from create_family_invitation('bob@example.com')"));
    const join = () => asUser(db, ids.bob, () => db.query('select * from accept_family_invitation($1)', [invite.token]));
    await assert.rejects(join(), /contains saved data or other members/);
    assert.deepEqual((await previewJoin(db, ids.bob, invite.token)).blockers, ['family_goals']);

    await asUser(db, ids.bob, async () => {
      const { rows: [visible] } = await db.query('select id,mine,participants,revision from list_family_savings_goals($1)', [household]);
      assert.equal(visible.id, goal.id);
      assert.equal(visible.mine, true);
      assert.deepEqual(visible.participants, ['bob']);
      const { rows } = await db.query(
        'select update_family_savings_goal($1,$2,$3,null,null,true) as changed', [household, goal.id, visible.revision],
      );
      assert.deepEqual(rows, [{ changed: true }]);
    });
    assert.equal((await previewJoin(db, ids.bob, invite.token)).status, 'ready');
    assert.deepEqual((await join()).rows, [{ household_id: households[ids.alice], role: 'member' }]);
  });
});

test('sole account deletion locks the household, waits for all revocations and is retryable after database cleanup', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.alice];
    const { rows: [item] } = await db.query(`
      insert into plaid_items (household_id, owner_user_id, plaid_item_id) values ($1, $2, 'sole-bank-item')
      returning id
    `, [household, ids.alice]);
    const invite = await asUser(db, ids.alice, () =>
      db.query("select token from create_family_invitation('bob@example.com')"));
    await assert.rejects(asUser(db, ids.alice, () =>
      db.query('select prepare_account_deletion($1)', [ids.alice])), /permission denied/);
    const { reviewRevision, ...details } = await deletionOperation(db, 'preview', ids.alice);
    assert.match(reviewRevision, /^[a-f0-9]{64}$/);
    assert.deepEqual(details, {
      outcome: 'household-deleted', blockedReason: null, ownedAccounts: 0, connections: 1, inProgress: false,
    });
    assert.deepEqual(await deletionOperation(db, 'prepare', ids.alice), {
      blockedReason: null, itemIds: [item.id],
    });
    await assert.rejects(asUser(db, ids.bob, () =>
      db.query('select * from accept_family_invitation($1)', [invite.rows[0].token])), /change is already in progress/);
    await assert.rejects(deletionOperation(db, 'finish', ids.alice), /still need to be disconnected/);
    assert.equal((await db.query('select count(*) as count from profiles where id = $1', [ids.alice])).rows[0].count, 1);
    await deletionOperation(db, 'record', ids.alice, item.id);
    assert.deepEqual(await deletionOperation(db, 'prepare', ids.alice), { blockedReason: null, itemIds: [] });
    const finished = { outcome: 'household-deleted', connectionsRemoved: 1 };
    assert.deepEqual(await deletionOperation(db, 'finish', ids.alice), finished);
    assert.deepEqual(await deletionOperation(db, 'finish', ids.alice), finished);
    assert.deepEqual((await db.query('select id from households where id = $1', [household])).rows, []);
    assert.equal((await db.query('select count(*) as count from auth.users where id = $1', [ids.alice])).rows[0].count, 1);
    const membership = await asUser(db, ids.alice, () => db.query(
      'select household_id, user_id, role from household_members',
    ));
    assert.throws(() => accountAccessFingerprint(ids.alice, membership.rows, []), /verify your current household/);
    const recovery = await deletionOperation(db, 'preview', ids.alice);
    assert.match(recovery.reviewRevision, /^[a-f0-9]{64}$/);
    assert.notEqual(recovery.reviewRevision, reviewRevision);
    assert.deepEqual(recovery, {
      reviewRevision: recovery.reviewRevision,
      outcome: 'household-deleted', blockedReason: null, ownedAccounts: 0, connections: 0, inProgress: true,
    });
    assert.equal(canConfirmDeletion(recovery, 'DELETE', true), true);
    await db.query('delete from auth.users where id = $1', [ids.alice]);
    assert.deepEqual((await db.query('select user_id from account_deletion_requests')).rows, []);
  });
});

test('shared family deletion preserves household history and removes only the departing member’s private assets', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.alice];
    const invite = await asUser(db, ids.alice, () =>
      db.query("select token from create_family_invitation('bob@example.com')"));
    await asUser(db, ids.bob, () => db.query('select * from accept_family_invitation($1)', [invite.rows[0].token]));

    const { rows: [shared] } = await db.query(`
      insert into accounts (household_id, owner_user_id, name, type, visibility)
      values ($1, $2, 'Shared checking', 'depository', 'family') returning id
    `, [household, ids.bob]);
    const { rows: [transaction] } = await db.query(`
      insert into transactions (household_id, account_id, date, amount_cents, description)
      values ($1, $2, '2026-12-16', -1000, 'Shared history') returning id
    `, [household, shared.id]);

    assert.equal((await deletionOperation(db, 'preview', ids.alice)).blockedReason, 'last-owner');
    assert.deepEqual(await deletionOperation(db, 'prepare', ids.bob), { blockedReason: 'shared-owned-history' });
    assert.equal((await db.query('select count(*) as count from account_deletion_requests')).rows[0].count, 0);
    assert.equal((await db.query('select count(*) as count from transactions where account_id = $1', [shared.id])).rows[0].count, 1);

    // The account owner can explicitly make an owned account private before
    // confirming deletion. The other person's shared history remains intact.
    await asUser(db, ids.bob, () => db.query("update accounts set visibility = 'private' where id = $1", [shared.id]));
    const { rows: [familyAccount] } = await db.query(`
      insert into accounts (household_id, owner_user_id, name, type, visibility)
      values ($1, $2, 'Owner checking', 'depository', 'family') returning id
    `, [household, ids.alice]);
    const { rows: [item] } = await db.query(`
      insert into plaid_items (household_id, owner_user_id, plaid_item_id)
      values ($1, $2, 'private-member-item') returning id
    `, [household, ids.bob]);
    await db.query(`insert into budget_tag_plans(household_id,owner_user_id,month,cap_cents)
      values ($1,$2,'2026-12-01',1000),($1,$3,'2026-12-01',2000)`, [household, ids.alice, ids.bob]);
    await db.query(`insert into notification_preferences(user_id,notification_kind,email_enabled)
      values ($1,'weekly-review',false),($2,'weekly-review',false)`, [ids.alice, ids.bob]);
    await db.query(`insert into saved_reports(household_id,owner_user_id,name,settings)
      values ($1,$2,'Owner view','{}'),($1,$3,'Member Business','{"analysis":"business"}')`, [household, ids.alice, ids.bob]);
    await db.query(`insert into transaction_category_corrections(transaction_id,account_id,user_id,revision)
      select id,account_id,$1,updated_at from transactions where id=$2`, [ids.bob, transaction.id]);
    await db.query(`insert into plaid_activity_reviews(item_id,household_id,account_id,source_id,owner_user_id,kind,provider_id,
      old_amount,old_currency,old_date,bank_amount,bank_currency,bank_date,source_revision,allocation_snapshot,applied_at)
      select $1,household_id,account_id,id,$2,'split_currency','fixture-correction',-1000,'USD',date,-2000,'CAD',date,updated_at,'[]',now()
      from transactions where id=$3`, [item.id, ids.bob, transaction.id]);
    assert.equal((await deletionOperation(db, 'preview', ids.bob)).outcome, 'left-household');
    assert.deepEqual(await deletionOperation(db, 'prepare', ids.bob), { blockedReason: null, itemIds: [item.id] });
    await deletionOperation(db, 'record', ids.bob, item.id);
    assert.deepEqual(await deletionOperation(db, 'finish', ids.bob), {
      outcome: 'left-household', connectionsRemoved: 1,
    });
    // An already-started provider exchange cannot introduce a new owned
    // resource after database cleanup and before the Auth retry succeeds.
    await assert.rejects(db.query(`
      insert into plaid_items (household_id, owner_user_id, plaid_item_id)
      values ($1, $2, 'late-private-item')
    `, [household, ids.bob]), /Account deletion is in progress/);
    await db.query('delete from auth.users where id = $1', [ids.bob]);
    assert.deepEqual((await db.query('select id from accounts where household_id = $1', [household])).rows, [{ id: familyAccount.id }]);
    assert.deepEqual((await db.query('select user_id from household_members where household_id = $1', [household])).rows,
      [{ user_id: ids.alice }]);
    assert.deepEqual((await db.query('select owner_user_id from budget_tag_plans')).rows, [{ owner_user_id: ids.alice }]);
    assert.deepEqual((await db.query('select user_id from notification_preferences')).rows, [{ user_id: ids.alice }]);
    assert.deepEqual((await db.query('select owner_user_id from saved_reports')).rows, [{ owner_user_id: ids.alice }]);
    assert.deepEqual((await db.query('select transaction_id from transaction_category_corrections')).rows, []);
    assert.deepEqual((await db.query('select source_id from plaid_activity_reviews')).rows, []);
  });
});

async function reviewVisibility(db, userId, householdId, accountIds) {
  return asUser(db, userId, () => db.query(`
    select account_id, name, updated_at::text, visibility, other_members, audience_key,
      posted_count::integer, pending_count::integer, hidden_count::integer,
      split_count::integer, balance_count::integer, holding_count::integer, has_property
    from preview_family_account_visibility($1, $2::uuid[])
  `, [householdId, accountIds]));
}

function visibilityChoice(row, visibility) {
  return {
    account_id: row.account_id, expected_visibility: row.visibility,
    expected_updated_at: row.updated_at, visibility,
  };
}

async function applyVisibility(db, userId, householdId, audience, changes) {
  return asUser(db, userId, () => db.query(
    'select count(*)::integer as changed from apply_family_account_visibility($1, $2, $3::jsonb)',
    [householdId, audience, JSON.stringify(changes)],
  ));
}

test('family visibility preview shows actual dependencies only for the reader’s accounts', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.alice];
    const { rows: invites } = await asUser(db, ids.alice, () =>
      db.query(`select token from create_family_invitation('bob@example.com')`));
    await asUser(db, ids.bob, () => db.query('select * from accept_family_invitation($1)', [invites[0].token]));
    const { rows: [mine] } = await db.query(`
      insert into accounts (household_id, name, type, current_balance_cents, is_asset, is_manual)
      values ($1, 'My savings', 'depository', 50000, true, true) returning id, visibility
    `, [household]);
    const { rows: [partner] } = await asUser(db, ids.bob, () => db.query(`
      select id from create_manual_account($1, 'family-review-bob-001', 'Partner private account', 'depository', true, 2500, 'USD', 'private')
    `, [household]));
    assert.equal(mine.visibility, 'private');
    await db.query(`insert into account_balances (household_id, account_id, date, balance_cents)
      values ($1, $2, '2026-12-20', 50000)`, [household, mine.id]);
    await db.query(`insert into transactions (household_id, account_id, date, amount_cents, description, is_pending, is_hidden)
      values ($1, $2, '2026-12-20', -500, 'posted', false, false),
        ($1, $2, '2026-12-20', -600, 'pending', true, false),
        ($1, $2, '2026-12-20', -700, 'hidden', false, true)`, [household, mine.id]);

    const { rows: [review] } = await reviewVisibility(db, ids.alice, household, [mine.id]);
    assert.equal(review.name, 'My savings');
    assert.deepEqual([review.other_members, review.posted_count, review.pending_count, review.hidden_count, review.split_count, review.balance_count], [1, 1, 1, 1, 0, 1]);
    assert.equal((await db.query('select visibility from accounts where id = $1', [mine.id])).rows[0].visibility, 'private');
    await assert.rejects(reviewVisibility(db, ids.alice, household, [mine.id, partner.id]), /chosen accounts are unavailable/);
    await assert.rejects(reviewVisibility(db, ids.bob, household, [mine.id]), /chosen accounts are unavailable/);
    await assert.rejects(reviewVisibility(db, ids.carol, household, [mine.id]), /current family access/);
    await assert.rejects(reviewVisibility(db, ids.alice, household, [mine.id, mine.id]), /distinct accounts/);

    assert.deepEqual((await applyVisibility(db, ids.alice, household, review.audience_key, [visibilityChoice(review, 'family')])).rows, [{ changed: 1 }]);
    const partnerAccess = await asUser(db, ids.bob, () => db.query(
      'select (select count(*)::integer from transactions where account_id = $1) as activity, (select count(*)::integer from account_balances where account_id = $1) as balances', [mine.id],
    ));
    assert.deepEqual(partnerAccess.rows, [{ activity: 3, balances: 1 }]);
    await assert.rejects(reviewVisibility(db, ids.bob, household, [mine.id]), /chosen accounts are unavailable/);
    const { rows: [partnerReview] } = await reviewVisibility(db, ids.bob, household, [partner.id]);
    await assert.rejects(applyVisibility(db, ids.bob, household, partnerReview.audience_key,
      [{ ...visibilityChoice(review, 'private'), expected_visibility: 'family' }]), /changed or is unavailable/);
    const refreshed = (await reviewVisibility(db, ids.alice, household, [mine.id])).rows[0];
    await applyVisibility(db, ids.alice, household, refreshed.audience_key, [visibilityChoice(refreshed, 'private')]);
    const revoked = await asUser(db, ids.bob, () => db.query('select id from transactions where account_id = $1', [mine.id]));
    assert.deepEqual(revoked.rows, []);
  });
});

test('family visibility confirmations apply atomically and fail after an account or audience changes', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.alice];
    const a = await insertAccount(db, household, 'Savings', 'private');
    const b = await insertAccount(db, household, 'Card', 'family');
    function plan(rows) {
      return rows.map((row) => visibilityChoice(row, row.visibility === 'family' ? 'private' : 'family'));
    }
    const original = (await reviewVisibility(db, ids.alice, household, [a.id, b.id])).rows;
    const originalPlan = plan(original);
    // Change one account without changing its visibility. The other account
    // must not be updated even if its own compare-and-set still matches.
    await asUser(db, ids.alice, () => db.query('update accounts set name = $1 where id = $2', ['Renamed after review', a.id]));
    await assert.rejects(applyVisibility(db, ids.alice, household, original[0].audience_key, originalPlan), /account changed or is unavailable/);
    let current = (await reviewVisibility(db, ids.alice, household, [a.id, b.id])).rows;
    assert.equal(current.find((row) => row.account_id === a.id).visibility, 'private');
    assert.equal(current.find((row) => row.account_id === b.id).visibility, 'family');
    const { rows: invites } = await asUser(db, ids.alice, () =>
      db.query(`select token from create_family_invitation('bob@example.com')`));
    await asUser(db, ids.bob, () => db.query('select * from accept_family_invitation($1)', [invites[0].token]));
    await assert.rejects(applyVisibility(db, ids.alice, household, current[0].audience_key, plan(current)), /membership changed/);
    current = (await reviewVisibility(db, ids.alice, household, [a.id, b.id])).rows;
    await assert.rejects(applyVisibility(db, ids.alice, household, current[0].audience_key, [plan(current)[0], plan(current)[0]]), /distinct visibility/);
    const { rows: applied } = await asUser(db, ids.alice, () => db.query(`
      select account_id, visibility, updated_at::text from apply_family_account_visibility($1, $2, $3::jsonb)
    `, [household, current[0].audience_key, JSON.stringify(plan(current))]));
    assert.equal(applied.length, 2);
    const next = (await reviewVisibility(db, ids.alice, household, [a.id, b.id])).rows;
    for (const row of next) {
      assert.deepEqual(applied.find((version) => version.account_id === row.account_id), {
        account_id: row.account_id, visibility: row.visibility, updated_at: row.updated_at,
      });
    }
    assert.equal(next.find((row) => row.account_id === a.id).visibility, 'family');
    assert.equal(next.find((row) => row.account_id === b.id).visibility, 'private');
    assert.equal(next[0].other_members, 1);
  });
});

test('family visibility preview and confirmation require current MFA authorization', async () => {
  await withDb(async (db, households) => {
    const household = households[ids.alice];
    const account = await insertAccount(db, household, 'Savings', 'private');
    const { rows: [review] } = await reviewVisibility(db, ids.alice, household, [account.id]);
    await db.query(`insert into auth.mfa_factors (user_id, status) values ($1, 'verified')`, [ids.alice]);
    await assert.rejects(reviewVisibility(db, ids.alice, household, [account.id]), /current family access/);
    await assert.rejects(applyVisibility(db, ids.alice, household, review.audience_key, [visibilityChoice(review, 'family')]), /current family access/);
    assert.equal((await db.query('select visibility from accounts where id = $1', [account.id])).rows[0].visibility, 'private');
  });
});
