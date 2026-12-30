import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { inverseTransactionEdit } from '../packages/core/src/domain/transactionEditor.ts';
import { summarizePeriod } from '../packages/core/src/domain/reports.ts';
import { buildCategoryLookup, ledgerCategoryEvidence, resolveCategoryId } from '../supabase/functions/_shared/categoryMap.ts';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const id = (number) => `77000000-0000-4000-8000-${String(number).padStart(12, '0')}`;
const user = id(1);
const household = id(2);
const item = id(3);
const account = id(4);
const pending = id(5);
const categoryGroup = id(6);
const category = id(7);
const tag = id(8);
const merchant = id(9);
const otherItem = id(10);
const otherAccount = id(11);
const splitReviewer = id(103);
const transferPartner = id(119);
const signature = 'public.apply_plaid_transaction_sync(uuid, uuid, text, text, timestamptz, jsonb, jsonb, text[])';
const firstReleaseMigration = '20260809000700_scope_budget_notifications.sql';
const choiceMigration = '20261221004700_preserve_transaction_category_and_review_choices.sql';
const postingMigration = '20261221004800_honor_transaction_choices_when_posting.sql';
const splitReconciliationMigration = '20261221042000_reconcile_legacy_plaid_split_amounts.sql';
const splitVisibilityMigration = '20261221042100_sync_plaid_split_adjustment_visibility.sql';
const signupHold = '20261228085500_review_new_account_eligibility.sql';

async function applyMigrations(db, { from = '', before } = {}) {
  for (const name of (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort()) {
    if (before && name >= before) break;
    if (name < from) continue;
    let sql = await readFile(new URL(name, migrations), 'utf8');
    if (name === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists pgcrypto;\s*/g, '')
        .replace(/create extension if not exists pg_trgm;\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }
}

async function withDatabase(callback, { before, legacy = false, shared = false, familyMember } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users (
        id uuid primary key,
        email text,
        raw_user_meta_data jsonb not null default '{}'
      );
      create function auth.uid() returns uuid language sql stable as $$ select '${user}'::uuid $$;
    `);
    const target = legacy ? firstReleaseMigration : before;
    const seedBefore = target && target < signupHold ? target : signupHold;
    await applyMigrations(db, { before: seedBefore });
    await db.exec(`
      alter table auth.users disable trigger on_auth_user_created;
      insert into auth.users (id, email) values ('${user}', 'plaid-migration@example.test');
    `);
    if (familyMember) {
      await db.query('insert into auth.users (id,email) values ($1,$2)', [familyMember.id, familyMember.email]);
    }
    await db.exec(`
      alter table auth.users enable trigger on_auth_user_created;
      insert into households (id, name) values ('${household}', 'Fixture');
      insert into household_members (household_id, user_id, role) values ('${household}', '${user}', 'owner');
      insert into plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_environment)
        values ('${item}', '${household}', '${user}', 'fixture-item', 'sandbox'),
          ('${otherItem}', '${household}', '${user}', 'another-fixture-item', 'sandbox');
      insert into accounts (id, household_id, owner_user_id, plaid_item_id, plaid_account_id, name, type)
        values ('${account}', '${household}', '${user}', '${item}', 'fixture-account', 'Fixture account', 'depository'),
          ('${otherAccount}', '${household}', '${user}', '${otherItem}', 'another-fixture-account', 'Other account', 'depository');
      insert into category_groups (id, household_id, name, type) values ('${categoryGroup}', '${household}', 'Fixture group', 'expense');
      insert into categories (id, household_id, group_id, name) values ('${category}', '${household}', '${categoryGroup}', 'Fixture category');
      insert into tags (id, household_id, name) values ('${tag}', '${household}', 'Fixture tag');
    `);
    if (!legacy) {
      await db.query("insert into merchants (id, household_id, account_id, name) values ($1, $2, $3, 'Edited merchant')",
        [merchant, household, account]);
    }
    if (shared || familyMember) {
      await db.query('insert into profiles (id,household_id) values ($1,$2)', [user, household]);
    }
    if (familyMember) {
      await db.query('insert into profiles (id,household_id) values ($1,$2)', [familyMember.id, household]);
      await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [household, familyMember.id]);
    }
    if (shared) await db.query("update accounts set visibility = 'family' where id = $1", [account]);
    // Rehearse existing sharing on the held schema, while keeping older migration-specific tests at their original boundary.
    if (seedBefore === signupHold) await applyMigrations(db, { from: signupHold, before: target });
    await callback(db);
  } finally {
    await db.close();
  }
}

function change(fields = {}) {
  return {
    operation: 'added',
    plaid_transaction_id: 'fixture-charge',
    pending_transaction_id: null,
    plaid_account_id: 'fixture-account',
    date: '2026-12-20',
    authorized_date: '2026-12-19',
    amount_cents: -1200,
    currency: 'USD',
    original_description: 'FIXTURE DESCRIPTOR',
    merchant_name: 'Fixture merchant',
    merchant_logo: null,
    bank_category_id: null,
    is_pending: false,
    plaid_category: null,
    ...fields,
  };
}

function accountMetadata(providerId = 'new-fixture-account') {
  return {
    plaid_account_id: providerId,
    name: 'Authorized account',
    type: 'depository',
    currency: 'USD',
    current_balance_cents: 25000,
    available_balance_cents: 24000,
    limit_cents: null,
    is_asset: true,
  };
}

test('bulk merchant assignments and explicit clears survive the real pending-to-post transition', () => withDatabase(async (db) => {
  await apply(db, { changes: [
    change({ plaid_transaction_id: 'pending-assigned', is_pending: true }),
    change({ plaid_transaction_id: 'pending-cleared', is_pending: true }),
  ] });
  const revisions = (await db.query('select id, plaid_transaction_id, updated_at::text from transactions order by plaid_transaction_id')).rows;
  let latestUndo;
  await db.exec('set role authenticated');
  try {
    for (const { plaid_transaction_id, ...row } of revisions) {
      const clear = plaid_transaction_id === 'pending-cleared';
      const { rows: [{ result }] } = await db.query('select apply_ledger_merchant_change($1, $2, $3, $4) as result',
        [account, JSON.stringify([row]), clear, clear ? null : merchant]);
      assert.equal(result.changed, 1);
      assert.equal(result.unchanged, 0);
      assert.match(result.undo_id, /^[\da-f-]{36}$/);
      latestUndo = result.undo_id;
    }
  } finally {
    await db.exec('reset role');
  }
  await apply(db, { start: 'first-cursor', next: 'posted-cursor', changes: [
    change({ plaid_transaction_id: 'posted-assigned', pending_transaction_id: 'pending-assigned', merchant_name: 'Posted bank name' }),
    change({ plaid_transaction_id: 'posted-cleared', pending_transaction_id: 'pending-cleared', merchant_name: 'Posted bank name' }),
  ] });
  await db.exec('set role authenticated');
  try {
    await assert.rejects(db.query('select undo_ledger_merchant_change($1)', [latestUndo]), /batch was not undone/i);
  } finally {
    await db.exec('reset role');
  }
  const { rows } = await db.query(`
    select plaid_transaction_id, merchant_id, merchant_overridden, is_pending, needs_review
    from transactions where deleted_at is null order by plaid_transaction_id
  `);
  assert.deepEqual(rows, [
    { plaid_transaction_id: 'posted-assigned', merchant_id: merchant, merchant_overridden: true, is_pending: false, needs_review: true },
    { plaid_transaction_id: 'posted-cleared', merchant_id: null, merchant_overridden: true, is_pending: false, needs_review: true },
  ]);
}));

test('a Family attribution follows the canonical pending entry through provider removal, posting, and replay', () => withDatabase(async (db) => {
  await apply(db, { changes: [change({ plaid_transaction_id: 'pending-family', is_pending: true })] });
  const { rows: [{ id: transactionId }] } = await db.query('select id from transactions where plaid_transaction_id = $1', ['pending-family']);
  async function readAsMember(set = false) {
    await db.exec('set role authenticated');
    try {
      const { rows: [review] } = await db.query(`
        select transaction_id, account_id, transaction_updated_at::text, account_updated_at::text,
          member_user_id, revision, roster from get_family_transaction_attribution($1)
      `, [transactionId]);
      if (set) {
        await db.query('select set_family_transaction_attribution($1,$2,$3,$4,$5,$6,$7)', [
          transactionId, review.account_id, review.transaction_updated_at, review.account_updated_at,
          review.revision, review.roster, user,
        ]);
      }
      return review;
    } finally {
      await db.exec('reset role');
    }
  }
  await readAsMember(true);
  const original = await readAsMember();
  assert.equal(original.member_user_id, user);
  await apply(db, { start: 'first-cursor', next: 'removed-cursor', removed: ['pending-family'] });
  assert.equal(await readAsMember(), undefined);
  const posting = change({ plaid_transaction_id: 'posted-family', pending_transaction_id: 'pending-family', amount_cents: -1250 });
  await apply(db, { start: 'removed-cursor', next: 'posted-cursor', changes: [posting] });
  const posted = await readAsMember();
  assert.equal(posted.transaction_id, transactionId);
  assert.equal(posted.revision, original.revision);
  assert.equal(posted.member_user_id, user);
  await apply(db, { start: 'posted-cursor', next: 'next-cursor', changes: [posting] });
  assert.equal((await readAsMember()).revision, original.revision);
  await apply(db, { start: 'next-cursor', next: 'archived-cursor', removed: ['posted-family'] });
  assert.equal(await readAsMember(), undefined);
  await db.exec('set role authenticated');
  try {
    assert.deepEqual((await db.query('select transaction_id from family_transaction_attributions')).rows, []);
  } finally {
    await db.exec('reset role');
  }
  await apply(db, { start: 'archived-cursor', next: 'return-cursor', changes: [posting] });
  assert.equal((await readAsMember()).revision, original.revision);
}, { shared: true }));

async function apply(db, options = {}) {
  const { rows } = await db.query(
    'select * from public.apply_plaid_transaction_sync($1, $2, $3, $4, $5, $6, $7, $8)',
    [options.item ?? item, household, options.start ?? null, options.next ?? 'first-cursor',
      new Date().toISOString(), JSON.stringify(options.accounts ?? []),
      JSON.stringify(options.changes ?? []), options.removed ?? []],
  );
  return rows[0];
}

async function cursor(db) {
  const { rows } = await db.query('select transactions_cursor from plaid_items where id = $1', [item]);
  return rows[0].transactions_cursor;
}

test('CSV review waits through a removal delta and a later posting from the real sync', () => withDatabase(async (db) => {
  await db.query('insert into profiles (id, household_id) values ($1, $2)', [user, household]);
  const pendingCharge = change({ plaid_transaction_id: 'pending-statement', is_pending: true });
  const clearedCharge = change({
    plaid_transaction_id: 'pending-then-removed', is_pending: true, amount_cents: -1700, original_description: 'REMOVED HOLD',
  });
  await apply(db, { changes: [pendingCharge, clearedCharge] });
  const { rows: [{ id: pendingId }] } = await db.query("select id from transactions where plaid_transaction_id = 'pending-statement'");
  const statementRow = (line, amount_cents, description) => ({ line, date: '2026-12-20', amount_cents, description });
  const statement = [
    statementRow(2, -1200, 'Fixture descriptor'),
    statementRow(3, -1700, 'Removed hold'),
    statementRow(4, -2300, 'Other statement entry'),
  ];
  async function reviewAsOwner(approved = null, possible = null, pendingMatches = null) {
    await db.exec('set role authenticated');
    try {
      return (await db.query(`select * from public.import_reviewed_csv_transactions_v2(
        $1, 'USD', $2::jsonb, $3::integer[], $4::integer[], p_reviewed_pending_lines => $5::integer[]
      )`, [account, JSON.stringify(statement), approved, possible, pendingMatches])).rows[0];
    } finally {
      await db.exec('reset role');
    }
  }
  const preview = await reviewAsOwner();
  assert.deepEqual(preview, {
    new_lines: [4], exact_match_lines: [], possible_match_lines: [], pending_match_lines: [2, 3],
    inserted_count: 0, preview_changed: false,
  });
  assert.equal((await reviewAsOwner([4], [], [2, 3])).inserted_count, 1);
  assert.equal((await db.query('select count(*)::int as count from transactions where is_pending and deleted_at is null')).rows[0].count, 2);

  await apply(db, {
    start: 'first-cursor', next: 'removal-cursor', removed: ['pending-statement', 'pending-then-removed'],
  });
  assert.deepEqual(await reviewAsOwner(), {
    new_lines: [], exact_match_lines: [4], possible_match_lines: [], pending_match_lines: [2, 3],
    inserted_count: 0, preview_changed: false,
  });
  assert.equal((await reviewAsOwner([2, 3], [], [])).preview_changed, true);
  await apply(db, {
    start: 'removal-cursor', next: 'posting-cursor',
    changes: [change({ plaid_transaction_id: 'posted-statement', pending_transaction_id: 'pending-statement', merchant_name: 'Posted merchant name' })],
  });
  assert.deepEqual(await reviewAsOwner([], [], [2, 3]), {
    new_lines: [], exact_match_lines: [2, 4], possible_match_lines: [], pending_match_lines: [3],
    inserted_count: 0, preview_changed: true,
  });
  await db.exec(`update transactions
    set deleted_at = now() - interval '8 days', plaid_pending_removed_at = now() - interval '8 days'
    where plaid_transaction_id = 'pending-then-removed'`);
  assert.deepEqual(await reviewAsOwner([], [], [3]), {
    new_lines: [3], exact_match_lines: [2, 4], possible_match_lines: [], pending_match_lines: [],
    inserted_count: 0, preview_changed: true,
  });
  assert.equal((await reviewAsOwner([3], [], [])).inserted_count, 1);
  assert.deepEqual((await db.query('select id, plaid_transaction_id, is_pending, amount_cents from transactions where deleted_at is null order by amount_cents')).rows
    .map(({ id: transactionId, ...row }) => ({ originalHold: transactionId === pendingId, ...row })), [
    { originalHold: false, plaid_transaction_id: null, is_pending: false, amount_cents: -2300 },
    { originalHold: false, plaid_transaction_id: null, is_pending: false, amount_cents: -1700 },
    { originalHold: true, plaid_transaction_id: 'posted-statement', is_pending: false, amount_cents: -1200 },
  ]);
}));

test('a competing batch cannot write data or regress a committed cursor', () => withDatabase(async (db) => {
  assert.deepEqual(await apply(db, { changes: [change()] }), {
    applied: true, added: 1, modified: 0, removed: 0, accounts_imported: 0,
  });
  assert.deepEqual(await apply(db, {
    next: 'stale-cursor',
    accounts: [accountMetadata()],
    changes: [change({ operation: 'modified', amount_cents: -9900 })],
    removed: ['fixture-charge'],
  }), { applied: false, added: 0, modified: 0, removed: 0, accounts_imported: 0 });
  assert.equal(await cursor(db), 'first-cursor');
  const { rows } = await db.query('select amount_cents from transactions');
  assert.deepEqual(rows, [{ amount_cents: -1200 }]);
}));

test('an unresolved account rolls back the whole delta, its snapshots, and cursor', () => withDatabase(async (db) => {
  await assert.rejects(apply(db, {
    accounts: [accountMetadata()],
    changes: [
      change({ plaid_account_id: 'new-fixture-account' }),
      change({ plaid_transaction_id: 'unresolved-charge', plaid_account_id: 'missing-account' }),
    ],
  }), /Plaid account could not be resolved/);
  assert.equal(await cursor(db), null);
  assert.deepEqual((await db.query('select plaid_account_id from accounts order by plaid_account_id')).rows, [
    { plaid_account_id: 'another-fixture-account' }, { plaid_account_id: 'fixture-account' },
  ]);
  assert.deepEqual((await db.query('select * from account_balances')).rows, []);
  assert.deepEqual((await db.query('select * from transactions')).rows, []);
}));

test('a rejected modification leaves its current row and cursor available for retry', () => withDatabase(async (db) => {
  await apply(db, { changes: [change()] });
  await assert.rejects(apply(db, {
    start: 'first-cursor',
    next: 'new-cursor',
    changes: [
      change({ operation: 'modified', amount_cents: null }),
      change({ plaid_transaction_id: 'new-charge' }),
    ],
  }), /amount_cents/);
  assert.equal(await cursor(db), 'first-cursor');
  assert.deepEqual((await db.query('select amount_cents from transactions')).rows, [{ amount_cents: -1200 }]);
  await apply(db, {
    start: 'first-cursor',
    next: 'new-cursor',
    changes: [change({ operation: 'modified', amount_cents: -900 })],
  });
  assert.equal(await cursor(db), 'new-cursor');
  assert.deepEqual((await db.query('select amount_cents from transactions')).rows, [{ amount_cents: -900 }]);
}));

test('authorized new accounts import privately and previously removed accounts stay removed', () => withDatabase(async (db) => {
  await db.query('update accounts set deleted_at = now() where id = $1', [account]);
  assert.deepEqual(await apply(db, {
    accounts: [accountMetadata(), accountMetadata('fixture-account')],
    changes: [change({ plaid_account_id: 'new-fixture-account' }), change({ plaid_transaction_id: 'hidden-old-charge' })],
  }), { applied: true, added: 1, modified: 0, removed: 0, accounts_imported: 1 });
  const { rows } = await db.query(`
    select a.plaid_account_id, a.visibility, a.owner_user_id, b.balance_cents, b.balance_currency,
           t.plaid_transaction_id
      from accounts a
      left join account_balances b on a.id = b.account_id
      left join transactions t on a.id = t.account_id
     where a.plaid_item_id = $1
     order by a.plaid_account_id
  `, [item]);
  assert.deepEqual(rows, [
    { plaid_account_id: 'fixture-account', visibility: 'private', owner_user_id: user, balance_cents: null, balance_currency: null, plaid_transaction_id: null },
    { plaid_account_id: 'new-fixture-account', visibility: 'private', owner_user_id: user, balance_cents: 25000, balance_currency: 'USD', plaid_transaction_id: 'fixture-charge' },
  ]);
}));

test('pending removal and later posting preserve identity, tags, notes and allocations', () => withDatabase(async (db) => {
  await db.exec(`
    insert into transactions (id, household_id, account_id, date, amount_cents, description,
      original_description, merchant_id, merchant_overridden, notes, plaid_transaction_id, is_pending)
    values ('${pending}', '${household}', '${account}', '2026-12-19', -1000, 'Edited description',
      'PENDING DESCRIPTOR', '${merchant}', true, 'A note', 'pending-charge', true);
    insert into transactions (id, household_id, account_id, date, amount_cents, description,
      parent_id, category_id, is_pending)
    values ('${id(12)}', '${household}', '${account}', '2026-12-19', -700, 'First split', '${pending}', '${category}', true),
      ('${id(13)}', '${household}', '${account}', '2026-12-19', -300, 'Second split', '${pending}', null, true);
    insert into transaction_tags (household_id, transaction_id, tag_id) values ('${household}', '${pending}', '${tag}');
  `);
  assert.equal((await apply(db, { removed: ['pending-charge'] })).removed, 1);
  assert.equal((await db.query('select deleted_at is not null as archived from transactions where id = $1', [pending])).rows[0].archived, true);
  const posted = change({ pending_transaction_id: 'pending-charge' });
  const result = await apply(db, { start: 'first-cursor', next: 'posted-cursor', changes: [posted] });
  assert.equal(result.modified, 1);
  const { rows: parent } = await db.query(`
    select date::text, amount_cents, plaid_transaction_id, merchant_id, description,
      original_description, notes, has_splits, is_pending, needs_review, deleted_at
    from transactions where id = $1
  `, [pending]);
  assert.deepEqual(parent[0], {
    date: '2026-12-20', amount_cents: -1200, plaid_transaction_id: 'fixture-charge', merchant_id: merchant,
    description: 'Edited description', original_description: 'FIXTURE DESCRIPTOR', notes: 'A note',
    has_splits: true, is_pending: false, needs_review: true, deleted_at: null,
  });
  assert.deepEqual((await db.query('select tag_id from transaction_tags where transaction_id = $1', [pending])).rows, [{ tag_id: tag }]);
  const { rows: split } = await db.query(`
    select id, amount_cents, date::text, is_pending, plaid_split_adjustment, category_id
    from transactions where parent_id = $1 order by plaid_split_adjustment, amount_cents
  `, [pending]);
  assert.deepEqual(split.slice(0, 2), [
    { id: id(12), amount_cents: -700, date: '2026-12-20', is_pending: false, plaid_split_adjustment: false, category_id: category },
    { id: id(13), amount_cents: -300, date: '2026-12-20', is_pending: false, plaid_split_adjustment: false, category_id: null },
  ]);
  assert.equal(split[2].amount_cents, -200);
  assert.equal(split[2].category_id, null);
  assert.equal(split[2].plaid_split_adjustment, true);
  await apply(db, { start: 'posted-cursor', next: 'adjusted-cursor', changes: [change({ operation: 'modified', amount_cents: -900 })] });
  assert.deepEqual((await db.query('select id, amount_cents from transactions where plaid_split_adjustment')).rows,
    [{ id: split[2].id, amount_cents: 100 }]);
  await apply(db, { start: 'adjusted-cursor', next: 'final-cursor', changes: [change({ operation: 'modified', amount_cents: -1000 })] });
  assert.deepEqual((await db.query('select id from transactions where plaid_split_adjustment')).rows, []);
}));

test('upgrading reconciles already-synced legacy splits and lets the current writer maintain the difference', () => withDatabase(async (db) => {
  const visible = id(50);
  const hidden = id(53);
  const removed = id(56);
  const alreadyAdjusted = id(62);
  const manual = id(65);
  const pendingRoot = id(68);

  async function createLegacySplit(number, providerId, { currency = 'USD', hidden = false, pending = false } = {}) {
    await db.query(`
      insert into transactions (id, household_id, account_id, date, amount_cents, description,
        plaid_transaction_id, currency, is_hidden, is_pending, needs_review)
      values ($1, $2, $3, '2026-12-19', -1000, 'Original charge', $4, $5, $6, $7, false)
    `, [id(number), household, account, providerId, currency, hidden, pending]);
    // The legacy editor copied neither currency nor pending state to child rows.
    await db.query(`
      insert into transactions (id, household_id, account_id, date, amount_cents, description,
        parent_id, category_id, notes, needs_review)
      values ($1, $3, $4, '2026-12-19', -700, 'First allocation', $5, $6, 'Keep this note', false),
        ($2, $3, $4, '2026-12-19', -300, 'Second allocation', $5, null, null, false)
    `, [id(number + 1), id(number + 2), household, account, id(number), category]);
  }

  await createLegacySplit(50, 'legacy-visible-split', { currency: 'CAD' });
  await createLegacySplit(53, 'legacy-hidden-split', { hidden: true });
  await createLegacySplit(56, 'legacy-removed-split');
  await createLegacySplit(59, 'legacy-balanced-split');
  await createLegacySplit(62, 'already-adjusted-split');
  await createLegacySplit(65, null);
  await createLegacySplit(68, 'legacy-pending-split', { pending: true });

  // The old Plaid modified path updated only the parent and then saved the cursor.
  await db.query('update transactions set amount_cents = -1200 where id = any($1::uuid[])',
    [[visible, removed, alreadyAdjusted, manual, pendingRoot]]);
  await db.query('update transactions set amount_cents = -900 where id = $1', [hidden]);
  await db.query('update transactions set is_hidden = true where id = $1', [id(52)]);
  await db.query('select soft_delete_transaction($1)', [removed]);
  await db.query("update plaid_items set transactions_cursor = 'legacy-cursor' where id = $1", [item]);

  await applyMigrations(db, { from: firstReleaseMigration, before: splitReconciliationMigration });
  const adjustedBySync = await apply(db, { start: 'legacy-cursor', next: 'recent-cursor', changes: [
    change({ plaid_transaction_id: 'already-adjusted-split', operation: 'modified' }),
  ] });
  assert.equal(adjustedBySync.modified, 1);
  await db.query('update transactions set needs_review = false where id = $1', [alreadyAdjusted]);

  const originalAllocations = async () => (await db.query(`
    select * from transactions where parent_id is not null and not plaid_split_adjustment order by id
  `)).rows;
  const adjustments = async () => (await db.query(`
    select id, parent_id, amount_cents, currency, date::text, category_id, is_pending, is_hidden, deleted_at
    from transactions where plaid_split_adjustment order by parent_id
  `)).rows;
  const allocationsBefore = await originalAllocations();
  const [existingAdjustment] = await adjustments();
  assert.equal(existingAdjustment.parent_id, alreadyAdjusted);

  const sql = await readFile(new URL(splitReconciliationMigration, migrations), 'utf8');
  await db.exec(sql);
  const repaired = await adjustments();
  assert.deepEqual(repaired.map(({ id, ...row }) => row), [
    { parent_id: visible, amount_cents: -200, currency: 'CAD', date: '2026-12-19', category_id: null,
      is_pending: false, is_hidden: false, deleted_at: null },
    { parent_id: hidden, amount_cents: 100, currency: 'USD', date: '2026-12-19', category_id: null,
      is_pending: false, is_hidden: true, deleted_at: null },
    { parent_id: alreadyAdjusted, amount_cents: -200, currency: 'USD', date: '2026-12-20', category_id: null,
      is_pending: false, is_hidden: false, deleted_at: null },
    { parent_id: pendingRoot, amount_cents: -200, currency: 'USD', date: '2026-12-19', category_id: null,
      is_pending: true, is_hidden: false, deleted_at: null },
  ]);
  assert.deepEqual(repaired[2], existingAdjustment);
  assert.deepEqual(await originalAllocations(), allocationsBefore);
  assert.deepEqual((await db.query('select id from transactions where parent_id is null and needs_review order by id')).rows,
    [visible, hidden, pendingRoot].map((id) => ({ id })));
  assert.equal(await cursor(db), 'recent-cursor');

  await db.exec(sql);
  const emptySync = await apply(db, { start: 'recent-cursor', next: 'empty-cursor' });
  assert.equal(emptySync.applied, true);
  assert.equal(emptySync.modified, 0);
  assert.deepEqual(await adjustments(), repaired);

  const correction = change({ plaid_transaction_id: 'legacy-visible-split', operation: 'modified', date: '2026-12-19',
    currency: 'CAD', amount_cents: -900 });
  assert.equal((await apply(db, { start: 'empty-cursor', next: 'correction-cursor', changes: [correction] })).modified, 1);
  assert.deepEqual((await adjustments())[0], { ...repaired[0], amount_cents: 100 });
  assert.equal((await apply(db, { start: 'correction-cursor', next: 'reconciled-cursor',
    changes: [{ ...correction, amount_cents: -1000 }] })).modified, 1);
  assert.deepEqual(await adjustments(), repaired.slice(1));
  assert.deepEqual((await db.query('select id, amount_cents, category_id from transactions where parent_id = $1 order by id', [visible])).rows,
    [{ id: id(51), amount_cents: -700, category_id: category }, { id: id(52), amount_cents: -300, category_id: null }]);
}, { legacy: true }));

test('generated split adjustments follow editor hide, restore, and undo without changing user allocations', () => withDatabase(async (db) => {
  const charge = change({ amount_cents: -1000 });
  assert.equal((await apply(db, { changes: [charge] })).added, 1);

  async function original() {
    return (await db.query('select to_jsonb(t) as record from transactions t where plaid_transaction_id = $1',
      [charge.plaid_transaction_id])).rows[0].record;
  }
  async function save(previous, patch) {
    await db.exec('set role authenticated');
    try {
      return (await db.query('select * from save_transaction_edit($1,$2,$3)',
        [previous.id, previous.updated_at, patch])).rows[0].transaction;
    } finally {
      await db.exec('reset role');
    }
  }

  const root = (await original()).id;
  await db.query(`
    insert into transactions (id, household_id, account_id, parent_id, date, authorized_date,
      amount_cents, description, category_id, is_hidden, notes)
    values ($1, $3, $4, $5, '2026-12-20', '2026-12-19', -700, 'First allocation', $6, false, null),
      ($2, $3, $4, $5, '2026-12-20', '2026-12-19', -300, 'Hidden allocation', null, true, 'Keep hidden')
  `, [id(80), id(81), household, account, root, category]);

  const hidden = await save(await original(), { is_hidden: true });
  const correction = { ...charge, operation: 'modified', amount_cents: -1200 };
  assert.equal((await apply(db, { start: 'first-cursor', next: 'adjusted-cursor', changes: [correction] })).modified, 1);

  async function adjustment() {
    return (await db.query(`select id, amount_cents, is_hidden from transactions
      where parent_id = $1 and plaid_split_adjustment`, [root])).rows[0];
  }
  async function allocations() {
    return (await db.query(`select * from transactions
      where parent_id = $1 and not plaid_split_adjustment order by id`, [root])).rows;
  }

  const previousAdjustment = await adjustment();
  assert.equal(hidden.is_hidden, true);
  assert.equal(previousAdjustment.is_hidden, true);
  assert.equal((await save(await original(), { is_hidden: false })).is_hidden, false);
  assert.deepEqual(await adjustment(), previousAdjustment);
  const previousAllocations = await allocations();

  await db.exec(await readFile(new URL(splitVisibilityMigration, migrations), 'utf8'));
  assert.deepEqual(await adjustment(), { ...previousAdjustment, is_hidden: false });

  async function editVisibility(previous, expectedHidden, expectedAmount = -200) {
    const edited = await save(previous, { is_hidden: expectedHidden });
    assert.equal(edited.is_hidden, expectedHidden);
    assert.deepEqual(await adjustment(), { ...previousAdjustment, amount_cents: expectedAmount, is_hidden: expectedHidden });
    return edited;
  }

  const beforeHide = await original();
  const hiddenAgain = await editVisibility(beforeHide, true);
  const afterUndoHide = await save(hiddenAgain, inverseTransactionEdit(beforeHide, [], { is_hidden: true }));
  assert.equal(afterUndoHide.is_hidden, false);
  assert.deepEqual(await adjustment(), { ...previousAdjustment, is_hidden: false });

  const beforeRestore = await editVisibility(afterUndoHide, true);
  const restored = await editVisibility(beforeRestore, false);
  const afterUndoRestore = await save(restored, inverseTransactionEdit(beforeRestore, [], { is_hidden: false }));
  assert.equal(afterUndoRestore.is_hidden, true);
  assert.deepEqual(await adjustment(), previousAdjustment);

  assert.equal((await apply(db, { start: 'adjusted-cursor', next: 'corrected-cursor',
    changes: [{ ...correction, amount_cents: -900 }] })).modified, 1);
  assert.deepEqual(await adjustment(), { ...previousAdjustment, amount_cents: 100 });
  await editVisibility(await original(), false, 100);
  assert.deepEqual(await allocations(), previousAllocations);
}, { before: splitVisibilityMigration }));

test('posting honors explicit date and amount overrides and the user deletion tombstone', () => withDatabase(async (db) => {
  await db.exec(`
    insert into transactions (id, household_id, account_id, date, amount_cents,
      description, plaid_transaction_id, is_pending, is_hidden, date_overridden, amount_overridden, deleted_at)
    values ('${pending}', '${household}', '${account}', '2026-12-18', -816,
      'User edit', 'pending-charge', true, true, true, true, '2026-12-19T03:00:00Z');
  `);
  await apply(db, { changes: [change({ pending_transaction_id: 'pending-charge' })], removed: ['pending-charge'] });
  const { rows } = await db.query(`
    select date::text, amount_cents, plaid_transaction_id, is_pending, is_hidden, deleted_at is not null as deleted
    from transactions where id = $1
  `, [pending]);
  assert.deepEqual(rows, [{
    date: '2026-12-18', amount_cents: -816, plaid_transaction_id: 'fixture-charge', is_pending: false, is_hidden: true, deleted: true,
  }]);
}));

test('provider removals cannot touch a different Item and only the service role can apply deltas', () => withDatabase(async (db) => {
  await db.exec('set role service_role');
  try {
    await apply(db, { item: otherItem, changes: [change({ plaid_account_id: 'another-fixture-account' })] });
  } finally {
    await db.exec('reset role');
  }
  assert.equal((await apply(db, { changes: [], removed: ['fixture-charge'] })).removed, 0);
  assert.equal((await db.query('select account_id from transactions')).rows[0].account_id, otherAccount);
  const { rows } = await db.query(`
    select has_function_privilege('service_role', $1, 'execute') as service,
      has_function_privilege('authenticated', $1, 'execute') as authenticated,
      has_function_privilege('anon', $1, 'execute') as anonymous
  `, [signature]);
  assert.deepEqual(rows[0], { service: true, authenticated: false, anonymous: false });
}));

test('Plaid resolves cleanup rules and bank fallback merchants on the destination account', () => withDatabase(async (db) => {
  await db.query(`
    insert into transactions (
      household_id, account_id, date, amount_cents, description, original_description
    ) values ($1, $2, '2026-12-01', -1000, 'Existing source', 'FIXTURE DESCRIPTOR')
  `, [household, account]);
  await db.query(`
    select save_transaction_rule(source.id, $1, $2)
    from transactions source where source.account_id = $3
  `, [merchant, category, account]);

  await apply(db, { changes: [change()] });
  await apply(db, {
    item: otherItem,
    changes: [change({
      plaid_transaction_id: 'similar-bank-entry',
      plaid_account_id: 'another-fixture-account',
      merchant_name: 'Edited merchant',
      // A worker deployed before the database migration still sends these fields.
      rule_merchant_id: merchant,
      category_id: category,
      needs_review: false,
    })],
  });
  const { rows } = await db.query(`
    select transaction.account_id, transaction.merchant_id, transaction.category_id, transaction.needs_review,
           transaction.merchant_overridden, merchant.account_id as merchant_account_id, merchant.name
    from transactions transaction
    join merchants merchant on merchant.id = transaction.merchant_id
    where transaction.plaid_transaction_id is not null
    order by transaction.account_id
  `);
  assert.deepEqual(rows[0], {
    account_id: account,
    merchant_id: merchant,
    category_id: category,
    needs_review: false,
    merchant_overridden: true,
    merchant_account_id: account,
    name: 'Edited merchant',
  });
  assert.notEqual(rows[1].merchant_id, merchant);
  assert.deepEqual(rows[1], {
    account_id: otherAccount,
    merchant_id: rows[1].merchant_id,
    category_id: null,
    needs_review: true,
    merchant_overridden: false,
    merchant_account_id: otherAccount,
    name: 'Edited merchant',
  });
}));

test('Plaid conditions apply only to eligible posted activity in the reviewed direction and currency', () => withDatabase(async (db) => {
  await db.query("insert into transactions (household_id,account_id,date,amount_cents,description,original_description)"
    + " values ($1,$2,'2026-12-01',-1000,'Source','FIXTURE DESCRIPTOR')", [household, account]);
  const [{ rule_id: ruleId }] = (await db.query("select (save_transaction_rule(t.id, $1, $2)).rule_id from transactions t where t.account_id = $3",
    [merchant, category, account])).rows;
  const [{ version }] = (await db.query('select updated_at::text as version from transaction_rules where id = $1', [ruleId])).rows;
  await db.query("select * from update_transaction_rule_conditions($1,$2,'outflow',1000,1300,'USD')", [ruleId, version]);

  await apply(db, { changes: [
    change({ plaid_transaction_id: 'eligible', amount_cents: -1200 }),
    change({ plaid_transaction_id: 'refund', amount_cents: 1200 }),
    change({ plaid_transaction_id: 'large', amount_cents: -1301 }),
    change({ plaid_transaction_id: 'foreign', amount_cents: -1200, currency: 'CAD' }),
    change({ plaid_transaction_id: 'pending', is_pending: true }),
    change({ plaid_transaction_id: 'pending-same-id', is_pending: true }),
    change({ plaid_transaction_id: 'provider-transfer', plaid_category: { primary: 'TRANSFER_OUT' } }),
  ] });

  const imported = (await db.query('select plaid_transaction_id from transactions where category_id = $1', [category])).rows;
  assert.deepEqual(imported, [{ plaid_transaction_id: 'eligible' }]);
  await apply(db, { start: 'first-cursor', next: 'second-cursor',
    changes: [
      change({ plaid_transaction_id: 'posted', pending_transaction_id: 'pending' }),
      change({ plaid_transaction_id: 'pending-same-id', operation: 'modified' }),
    ] });
  const { rows: posted } = await db.query(`
    select merchant_id, category_id, needs_review, is_pending from transactions
    where plaid_transaction_id in ('posted', 'pending-same-id')
  `);
  assert.deepEqual(posted, Array(2).fill({ merchant_id: merchant, category_id: category, needs_review: false, is_pending: false }));
}));

test('bank sync excludes renamed transfer categories and preserves an explicit user choice when the entry posts', () => withDatabase(async (db) => {
  const transferGroup = id(167);
  const transferCategory = id(168);
  const paymentCategory = id(169);
  await db.query("insert into category_groups (id,household_id,name,type) values ($1,$2,'Transfers','transfer')", [transferGroup, household]);
  await db.query(`insert into categories (id,household_id,group_id,name,system_key) values
    ($1,$3,$4,'Moves between accounts','transfer'), ($2,$3,$4,'Card payoffs','credit_card_payment'),
    ($5,$3,$6,'Transfer',null), ($7,$3,$6,'Credit Card Payment',null)`,
  [transferCategory, paymentCategory, household, transferGroup, id(170), categoryGroup, id(171)]);
  const lookup = buildCategoryLookup((await db.query('select id,name,system_key from categories order by id')).rows);
  const movement = { primary: 'TRANSFER_OUT', detailed: 'TRANSFER_OUT_ACCOUNT_TRANSFER' };
  const receipt = { primary: 'TRANSFER_IN', detailed: 'TRANSFER_IN_ACCOUNT_TRANSFER' };
  const payment = { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' };
  const bankChange = (name, pfc, options = {}) => change({
    plaid_transaction_id: name, plaid_category: ledgerCategoryEvidence(pfc), bank_category_id: resolveCategoryId(pfc, lookup), ...options,
  });
  await apply(db, { changes: [
    bankChange('transfer-out', movement),
    bankChange('transfer-in', receipt, { amount_cents: 1200 }),
    bankChange('card-payment', payment, { amount_cents: -2800 }),
    bankChange('pending-transfer', movement, { is_pending: true }),
  ] });
  const result = async () => (await db.query(`select t.*, to_jsonb(c) as category
    from transactions t join categories c on c.id = t.category_id where t.deleted_at is null order by t.plaid_transaction_id`)).rows;
  const before = await result();
  assert.deepEqual(before.map((row) => [row.plaid_transaction_id, row.category_id]), [
    ['card-payment', paymentCategory], ['pending-transfer', transferCategory], ['transfer-in', transferCategory], ['transfer-out', transferCategory],
  ]);
  const groupTypes = new Map([[transferCategory, 'transfer'], [paymentCategory, 'transfer'], [category, 'expense']]);
  assert.equal(summarizePeriod(before, groupTypes).countedTransactions, 0);
  const [pending] = (await db.query("select id,updated_at::text as version from transactions where plaid_transaction_id = 'pending-transfer'")).rows;
  await db.query('select * from save_transaction_edit($1,$2,$3)', [pending.id, pending.version, { category_id: category }]);
  await apply(db, { start: 'first-cursor', next: 'posted', changes: [
    bankChange('posted-transfer', movement, { pending_transaction_id: 'pending-transfer' }),
  ] });
  const after = await result();
  const posted = after.find(({ id }) => id === pending.id);
  assert.deepEqual([posted.plaid_transaction_id, posted.category_id, posted.category_overridden], ['posted-transfer', category, true]);
  const report = summarizePeriod(after, groupTypes);
  assert.deepEqual([report.incomeCents, report.spendingCents, report.countedTransactions], [0, 1200, 1]);
}));

test('new bank categories avoid speculative care labels and preserve a manual choice when posting', () => withDatabase(async (db) => {
  const other = id(174);
  const doctor = id(175);
  await db.query(`insert into categories (id,household_id,group_id,name,system_key) values
    ($1,$3,$4,'To review','uncategorized'), ($2,$3,$4,'Doctor',null)`,
  [other, doctor, household, categoryGroup]);
  const lookup = buildCategoryLookup((await db.query('select id,name,system_key from categories order by id')).rows);
  const entry = (plaid_transaction_id, detailed, fields = {}) => {
    const source = { primary: 'MEDICAL', detailed, confidence_level: 'HIGH' };
    return change({ plaid_transaction_id, bank_category_id: resolveCategoryId(source, lookup),
      plaid_category: ledgerCategoryEvidence(source), ...fields });
  };
  await apply(db, { changes: [
    entry('other', 'MEDICAL_OTHER_MEDICAL', { is_pending: true }),
    entry('pet', 'MEDICAL_VETERINARY_SERVICES', { amount_cents: -1500 }),
  ] });
  const saved = async () => (await db.query(`select id, updated_at::text as version, plaid_transaction_id,
    amount_cents, category_id, plaid_category, is_pending from transactions
    where deleted_at is null order by plaid_transaction_id`)).rows;
  const before = await saved();
  assert.deepEqual(before.map((row) => [row.plaid_transaction_id, row.category_id, row.plaid_category]), [
    ['other', other, null], ['pet', other, null],
  ]);
  await db.query('select * from save_transaction_edit($1,$2,$3)', [before[0].id, before[0].version, { category_id: category }]);
  await apply(db, { start: 'first-cursor', next: 'posted', changes: [
    entry('posted', 'MEDICAL_PRIMARY_CARE', { pending_transaction_id: 'other' }),
  ] });
  const after = await saved();
  assert.deepEqual(after.map((row) => [row.plaid_transaction_id, Number(row.amount_cents), row.category_id, row.plaid_category, row.is_pending]), [
    ['pet', -1500, other, null, false], ['posted', -1200, category, null, false],
  ]);
}));

test('posting preserves explicit category and review choices and honors undo', () => withDatabase(async (db) => {
  const bankCategory = id(15);
  await db.query("insert into categories (id,household_id,group_id,name) values ($1,$2,$3,'Bank category')",
    [bankCategory, household, categoryGroup]);
  await db.query("insert into transactions (id,household_id,account_id,date,amount_cents,description,original_description) "
    + "values ($1,$2,$3,'2026-12-01',-1200,'Source','FIXTURE DESCRIPTOR')", [id(16), household, account]);
  await db.query('select * from save_transaction_rule($1,$2,$3)', [id(16), merchant, category]);
  const examples = ['cleared', 'undone', 'review-requested', 'bulk-category', 'duplicate', 'provider-without-category'];
  await apply(db, { changes: [
    ...examples.map((name) => change({ plaid_transaction_id: name, is_pending: true,
      bank_category_id: name === 'undone' || name === 'review-requested' ? null : bankCategory })),
    change({ plaid_transaction_id: 'duplicate-posted', original_description: 'EARLIER IMPORT', bank_category_id: bankCategory }),
  ] });

  const record = async (name) => (await db.query(`
    select id, updated_at::text as version, category_id, category_overridden, review_overridden, needs_review, merchant_id
    from transactions where plaid_transaction_id = $1
  `, [name])).rows[0];
  const edit = async (name, patch) => {
    const { id, version } = await record(name);
    await db.query('select * from save_transaction_edit($1,$2,$3)', [id, version, patch]);
  };
  const bulk = async (name, action, categoryId = null) => {
    const { id, version } = await record(name);
    await db.query('select apply_ledger_bulk_action($1,$2,false,$3)', [action, [{ id, updated_at: version }], categoryId]);
  };
  await edit('cleared', { category_id: null });
  await edit('undone', { category_id: bankCategory, needs_review: false });
  await edit('undone', { category_id: null, category_overridden: false, needs_review: true, review_overridden: false });
  await bulk('review-requested', 'review');
  await bulk('review-requested', 'unreview');
  await bulk('bulk-category', 'categorize', bankCategory);
  await edit('duplicate', { category_id: null });
  await edit('provider-without-category', { merchant_id: null });

  await apply(db, { start: 'first-cursor', next: 'posted-cursor', changes: [
    change({ plaid_transaction_id: 'cleared-posted', pending_transaction_id: 'cleared', bank_category_id: bankCategory }),
    change({ plaid_transaction_id: 'undone', operation: 'modified' }),
    change({ plaid_transaction_id: 'review-requested', operation: 'modified' }),
    change({ plaid_transaction_id: 'bulk-category', operation: 'modified', bank_category_id: bankCategory }),
    change({ plaid_transaction_id: 'duplicate-posted', pending_transaction_id: 'duplicate', bank_category_id: bankCategory }),
    change({ plaid_transaction_id: 'provider-without-category', operation: 'modified' }),
  ] });
  const intent = async (name) => {
    const { category_id, category_overridden, needs_review, review_overridden, merchant_id } = await record(name);
    return { category_id, category_overridden, needs_review, review_overridden, merchant_id };
  };
  const cleared = { category_id: null, category_overridden: true, needs_review: true, review_overridden: false, merchant_id: merchant };
  assert.deepEqual(await intent('cleared-posted'), cleared);
  assert.deepEqual(await intent('duplicate-posted'), cleared);
  assert.deepEqual(await intent('undone'), { category_id: category, category_overridden: false,
    needs_review: false, review_overridden: false, merchant_id: merchant });
  assert.deepEqual(await intent('review-requested'), { category_id: category, category_overridden: false,
    needs_review: true, review_overridden: true, merchant_id: merchant });
  assert.deepEqual(await intent('bulk-category'), { category_id: bankCategory, category_overridden: true,
    needs_review: false, review_overridden: true, merchant_id: merchant });
  assert.deepEqual(await intent('provider-without-category'), { category_id: bankCategory, category_overridden: false,
    needs_review: true, review_overridden: false, merchant_id: null });
  await db.query("insert into auth.mfa_factors values ($1,'verified')", [user]);
  await assert.rejects(edit('undone', { category_id: null }), /Verify your authenticator/);
}));

test('a currency-only review rule flags new posted matches and preserves corrected activity', () => withDatabase(async (db) => {
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description, original_description)
    values ($1,$2,$3,'2026-12-01',-1200,'Source','FIXTURE DESCRIPTOR')`, [id(30), household, account]);
  const [{ rule_id: ruleId }] = (await db.query('select rule_id from save_transaction_rule($1,$2,$3)', [id(30), merchant, category])).rows;
  const [{ revision }] = (await db.query('select updated_at::text as revision from transaction_rules where id = $1', [ruleId])).rows;
  await db.query("select * from update_transaction_rule_settings($1,$2,'any',null,null,'CAD',true)", [ruleId, revision]);

  await apply(db, { changes: [
    change({ plaid_transaction_id: 'new-cad', currency: 'CAD', amount_cents: -6000 }),
    change({ plaid_transaction_id: 'new-usd' }),
    ...['corrected', 'untouched', 'hidden'].map((name) => change({ plaid_transaction_id: name + '-pending', currency: 'CAD', is_pending: true })),
  ] });
  const fetch = async (name) => (await db.query(`select id, updated_at::text as revision, category_id, merchant_id, needs_review, review_overridden
    from transactions where plaid_transaction_id = $1 and deleted_at is null`, [name])).rows[0];
  const corrected = await fetch('corrected-pending');
  const untouched = await fetch('untouched-pending');
  const newCad = await fetch('new-cad');
  assert.equal(newCad.category_id, category);
  assert.equal(newCad.needs_review, true);
  assert.equal((await fetch('new-usd')).category_id, null);
  await db.query('select * from save_transaction_edit($1,$2,$3)', [corrected.id, corrected.revision,
    { category_id: null, merchant_id: null, needs_review: false }]);
  await db.query("update transactions set is_hidden = true, needs_review = false where plaid_transaction_id = 'hidden-pending'");
  await db.query('select * from save_transaction_edit($1,$2,$3)', [newCad.id, newCad.revision, { needs_review: false }]);

  await apply(db, { start: 'first-cursor', next: 'posted-cursor', changes: [
    change({ plaid_transaction_id: 'new-cad', currency: 'CAD', amount_cents: -6000, operation: 'modified' }),
    ...['corrected', 'untouched', 'hidden'].map((name) => change({ plaid_transaction_id: name + '-posted',
      pending_transaction_id: name + '-pending', currency: 'CAD' })),
  ] });
  const confirmed = await fetch('corrected-posted');
  assert.equal(confirmed.id, corrected.id);
  assert.equal(confirmed.category_id, null);
  assert.equal(confirmed.merchant_id, null);
  assert.equal(confirmed.needs_review, false);
  assert.equal(confirmed.review_overridden, true);
  const flagged = await fetch('untouched-posted');
  assert.equal(flagged.id, untouched.id);
  assert.equal(flagged.category_id, category);
  assert.equal(flagged.needs_review, true);
  assert.equal(flagged.review_overridden, false);
  assert.equal((await fetch('hidden-posted')).category_id, null);
  assert.equal((await fetch('hidden-posted')).needs_review, false);
  assert.equal((await fetch('new-cad')).needs_review, false);
}));

test('upgrading protects an edited pending charge that predates the override fields', () => withDatabase(async (db) => {
  await db.query("insert into transactions (id,household_id,account_id,date,amount_cents,description,original_description) "
    + "values ($1,$2,$3,'2026-12-01',-1200,'Source','FIXTURE DESCRIPTOR')", [id(16), household, account]);
  await db.query('select * from save_transaction_rule($1,null,$2)', [id(16), category]);
  await apply(db, { changes: [
    change({ plaid_transaction_id: 'legacy-edited', is_pending: true, bank_category_id: category }),
    change({ plaid_transaction_id: 'legacy-untouched', is_pending: true }),
  ] });
  const [edited] = (await db.query("select id,updated_at::text as version from transactions where plaid_transaction_id = 'legacy-edited'")).rows;
  await db.query('select * from save_transaction_edit($1,$2,$3)', [edited.id, edited.version, { category_id: null }]);
  await db.exec(await readFile(new URL(choiceMigration, migrations), 'utf8'));
  await db.exec(await readFile(new URL(postingMigration, migrations), 'utf8'));

  await apply(db, { start: 'first-cursor', next: 'posted-cursor', changes: [
    change({ plaid_transaction_id: 'legacy-edited', operation: 'modified', bank_category_id: category }),
    change({ plaid_transaction_id: 'legacy-untouched', operation: 'modified' }),
  ] });
  const { rows } = await db.query(`
    select plaid_transaction_id, category_id, needs_review
    from transactions where plaid_transaction_id is not null order by plaid_transaction_id
  `);
  assert.deepEqual(rows, [
    { plaid_transaction_id: 'legacy-edited', category_id: null, needs_review: true },
    { plaid_transaction_id: 'legacy-untouched', category_id: category, needs_review: false },
  ]);
}, { before: choiceMigration }));

test('tag actions apply on posted ingestion and posting, and preserve tags removed before or after posting', () => withDatabase(async (db) => {
  await apply(db, { changes: [
    change({ plaid_transaction_id: 'tag-source' }),
    change({ plaid_transaction_id: 'pending-tag', is_pending: true }),
    change({ plaid_transaction_id: 'pending-removed-tag', is_pending: true }),
    change({ plaid_transaction_id: 'pending-duplicate-tag', is_pending: true }),
  ] });
  const record = async (name) => (await db.query(`
    select t.id, t.updated_at::text as revision, t.needs_review, t.category_id, t.amount_cents::int as amount,
      exists(select 1 from transaction_tags assignment where assignment.transaction_id = t.id and assignment.tag_id = $2) as tagged
    from transactions t where t.plaid_transaction_id = $1`, [name, tag])).rows[0];
  const source = await record('tag-source');
  const removedPending = await record('pending-removed-tag');
  const duplicatePending = await record('pending-duplicate-tag');
  await db.exec('set role authenticated');
  try {
    await db.query('select create_transaction_rule_tag($1,$2,$3)', [source.id, source.revision, tag]);
    for (const original of [removedPending, duplicatePending]) {
      await db.query('select set_transaction_tags($1,$2)', [original.id, [tag]]);
      await db.query('select set_transaction_tags($1,$2)', [original.id, []]);
    }
  } finally {
    await db.exec('reset role');
  }

  await db.query(`
    insert into transactions (household_id, account_id, plaid_transaction_id, date, amount_cents, description, original_description)
    values ($1,$2,'duplicate-posted-tag','2026-12-20',-1200,'Fixture','FIXTURE DESCRIPTOR')`, [household, account]);
  await apply(db, { start: 'first-cursor', next: 'tag-posted', changes: [
    change({ plaid_transaction_id: 'new-tagged', bank_category_id: category }),
    change({ plaid_transaction_id: 'still-pending', is_pending: true }),
    change({ plaid_transaction_id: 'transfer', plaid_category: { primary: 'TRANSFER_OUT' } }),
    change({ plaid_transaction_id: 'tagged-posted', pending_transaction_id: 'pending-tag' }),
    change({ plaid_transaction_id: 'removed-tag-posted', pending_transaction_id: 'pending-removed-tag' }),
    change({ plaid_transaction_id: 'duplicate-posted-tag', pending_transaction_id: 'pending-duplicate-tag' }),
  ] });
  const added = await record('new-tagged');
  assert.deepEqual([added.tagged, added.needs_review, added.category_id, added.amount], [true, true, category, -1200]);
  assert.equal((await record('tagged-posted')).tagged, true);
  assert.equal((await record('removed-tag-posted')).id, removedPending.id);
  for (const name of ['still-pending', 'transfer', 'removed-tag-posted', 'duplicate-posted-tag']) {
    assert.equal((await record(name)).tagged, false, name);
  }

  await db.exec('set role authenticated');
  try {
    await db.query('select set_transaction_tags($1,$2)', [added.id, []]);
  } finally {
    await db.exec('reset role');
  }
  await apply(db, { start: 'tag-posted', next: 'tag-replay', changes: [
    change({ plaid_transaction_id: 'new-tagged', operation: 'modified', bank_category_id: category }),
  ] });
  assert.equal((await record('new-tagged')).tagged, false);
  const [review] = (await db.query('select preview.* from transaction_rules rule cross join lateral review_transaction_rule_history(rule.id) preview')).rows;
  assert.deepEqual(review.samples.map(({ id }) => id), [source.id]);
}));

test('provider removal and re-add restore the same posted split, annotations, and user choices', () => withDatabase(async (db) => {
  const source = change({ plaid_transaction_id: 'reversibly-removed', amount_cents: -1200, currency: 'CAD' });
  const explicit = change({ plaid_transaction_id: 'user-removed' });
  await apply(db, { changes: [source, explicit] });
  const [original] = (await db.query("select id from transactions where plaid_transaction_id = 'reversibly-removed'")).rows;
  const [suppressed] = (await db.query("select id from transactions where plaid_transaction_id = 'user-removed'")).rows;
  await db.query('update transactions set notes = $2, merchant_id = $3, merchant_overridden = true where id = $1',
    [original.id, 'Keep my note', merchant]);
  await db.query('insert into transaction_tags(household_id,transaction_id,tag_id) values ($1,$2,$3)', [household, original.id, tag]);
  const child = id(88);
  const deletedChild = id(89);
  await db.query(`
    insert into transactions (id,household_id,account_id,parent_id,date,amount_cents,currency,description,notes,deleted_at)
    values ($1,$3,$4,$5,'2026-12-20',-1200,'CAD','User allocation','Child note',null),
      ($2,$3,$4,$5,'2026-12-20',-100,'CAD','Previously removed split',null,now())`,
  [child, deletedChild, household, account, original.id]);
  await db.query('insert into transaction_tags(household_id,transaction_id,tag_id) values ($1,$2,$3)', [household, child, tag]);
  await db.query('update transactions set deleted_at = now() where id = $1', [suppressed.id]);

  const archived = await apply(db, { start: 'first-cursor', next: 'removed-posted', removed: [
    'reversibly-removed', 'user-removed',
  ] });
  assert.equal(archived.removed, 1);
  assert.equal((await db.query('select count(*)::int as count from transactions where deleted_at is null')).rows[0].count, 0);
  assert.equal((await db.query('select count(*)::int as count from transaction_tags')).rows[0].count, 2);
  await db.exec('set role authenticated');
  try {
    await assert.rejects(db.query('update transactions set deleted_at = null where id = $1', [original.id]), /server managed|managed by sync|row-level security/);
  } finally {
    await db.exec('reset role');
  }

  await apply(db, { start: 'removed-posted', next: 'restored-posted', changes: [source, explicit] });
  const { rows } = await db.query('select id, parent_id, deleted_at is null as active, notes, currency, has_splits from transactions order by id');
  const byId = new Map(rows.map((row) => [row.id, row]));
  assert.deepEqual(byId.get(original.id), {
    id: original.id, parent_id: null, active: true, notes: 'Keep my note', currency: 'CAD', has_splits: true,
  });
  assert.deepEqual(byId.get(child), {
    id: child, parent_id: original.id, active: true, notes: 'Child note', currency: 'CAD', has_splits: false,
  });
  assert.equal(byId.get(deletedChild).active, false);
  assert.equal(byId.get(suppressed.id).active, false);
  assert.equal((await db.query('select count(*)::int as count from transaction_tags')).rows[0].count, 2);
}));

async function reviewedApply(db, start, next, changes, removed = []) {
  return (await db.query('select * from public.apply_reviewed_plaid_transaction_sync($1,$2,$3,$4,now(),$5,$6,$7)',
    [item, household, start, next, '[]', JSON.stringify(changes), removed])).rows[0];
}

test('bank review pages retain records beyond the gateway cap and reject stale approvals', () => withDatabase(async (db) => {
  const root = id(95);
  await db.query('insert into profiles (id, household_id) values ($1,$2)', [user, household]);
  await db.query(`insert into transactions (id,household_id,account_id,date,description,amount_cents,currency)
    values ($1,$2,$3,current_date,'Original activity',-100,'USD')`, [root, household, account]);
  await db.query(`insert into plaid_activity_reviews (
      id,item_id,household_id,account_id,source_id,owner_user_id,kind,provider_id,old_amount,old_currency,old_date,
      bank_amount,bank_currency,bank_date,source_revision,allocation_snapshot,applied_at
    ) select ('77000100-0000-4000-8000-' || lpad(number::text,12,'0'))::uuid,
      $1,t.household_id,t.account_id,t.id,$2,'split_currency','bank-charge',-100,'USD',current_date,
      -100,'CAD',current_date,t.updated_at,'[]',case when number <= 1001 then now() end
    from transactions t cross join generate_series(1,1002) number where t.id=$3`, [item, user, root]);
  const page = async (cursor) => (await db.query('select * from read_plaid_activity_review_page($1,2000)', [cursor])).rows;

  await db.exec('set role authenticated');
  try {
    const all = [];
    for (;;) {
      const next = await page(all.at(-1)?.id ?? null);
      assert.ok(next.length <= 200);
      if (!next.length) break;
      all.push(...next);
    }
    assert.equal(all.length, 1002);
    assert.equal(new Set(all.map(({ id }) => id)).size, 1002);
    const final = all.at(-1);
    assert.equal(final.state, 'pending');
    await db.query('select set_plaid_activity_review_approval($1,$2,true)', [final.id, final.revision]);
    await assert.rejects(db.query('select set_plaid_activity_review_approval($1,$2,false)', [final.id, final.revision]),
      /bank update changed/);
    assert.equal((await page(all.at(-2).id))[0].state, 'approved');
  } finally {
    await db.exec('reset role');
  }
}));

test('a cross-currency repost waits for exact owner approval and saves original allocations reversibly', () => withDatabase(async (db) => {
  const root = id(100);
  const first = id(101);
  const second = id(102);
  await db.exec(`
    create or replace function auth.uid() returns uuid language sql stable as
      $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), '')::uuid, '${user}'::uuid) $$;
  `);
  await db.query(`insert into transactions (id,household_id,account_id,date,description,amount_cents,currency,plaid_transaction_id)
    values ($1,$2,$3,'2026-12-20','Split charge',-1200,'USD','old-split')`, [root, household, account]);
  await db.query(`insert into transactions (id,household_id,account_id,parent_id,date,description,amount_cents,currency,notes)
    values ($1,$3,$4,$5,'2026-12-20','Books',-700,'USD','Keep note'),
      ($2,$3,$4,$5,'2026-12-20','Supplies',-500,'USD',null)`, [first, second, household, account, root]);
  await db.query('insert into transaction_tags(household_id,transaction_id,tag_id) values ($1,$2,$3)', [household, first, tag]);
  const cursor = async () => (await db.query('select transactions_cursor from plaid_items where id = $1', [item])).rows[0].transactions_cursor;
  const reviews = async () => (await db.query('select * from public.read_plaid_activity_reviews()')).rows;
  const snapshot = async () => (await db.query(`
    select id,currency,amount_cents::int,notes,deleted_at is null as active
    from transactions where id in ($1,$2,$3) order by id`, [root, first, second])).rows;

  const original = await snapshot();
  const sameCurrency = change({ plaid_transaction_id: 'old-split', operation: 'modified', amount_cents: -1300 });
  assert.equal((await reviewedApply(db, null, 'adjusted', [sameCurrency])).applied, true);
  assert.equal((await db.query('select amount_cents::int from transactions where parent_id = $1 and plaid_split_adjustment', [root])).rows[0].amount_cents, -100);
  await reviewedApply(db, 'adjusted', 'removed', [], ['old-split']);

  const correction = change({ plaid_transaction_id: 'old-split', amount_cents: -1850, currency: 'CAD' });
  const unrelated = change({ plaid_transaction_id: 'unrelated-same-page' });
  const blocked = await reviewedApply(db, 'removed', 'corrected', [unrelated, correction]);
  assert.deepEqual(blocked, { applied: false, added: 0, modified: 0, removed: 0, accounts_imported: 0, review_required: true });
  assert.equal(await cursor(), 'removed');
  assert.equal((await db.query("select count(*)::int as count from transactions where plaid_transaction_id = 'unrelated-same-page'")).rows[0].count, 0);
  const [review] = await reviews();
  assert.equal(review.kind, 'split_currency');
  assert.deepEqual([review.old_amount, review.old_currency, review.bank_amount, review.bank_currency], [-1300, 'USD', -1850, 'CAD']);
  assert.deepEqual(review.allocations.map(({ currency }) => currency), ['USD', 'USD', 'USD']);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [splitReviewer]);
  await db.exec('set role authenticated');
  try {
    assert.deepEqual(await reviews(), []);
    await assert.rejects(db.query('select set_plaid_activity_review_approval($1,$2,true)', [review.id, review.revision]), /unavailable/);
  } finally {
    await db.exec('reset role');
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }

  const decide = async (approve) => {
    const [current] = await reviews();
    await db.query('select set_plaid_activity_review_approval($1,$2,$3)', [current.id, current.revision, approve]);
  };
  await decide(true);
  await decide(false);
  assert.equal((await reviewedApply(db, 'removed', 'unapproved', [correction])).review_required, true);
  await decide(true);
  const newAmount = { ...correction, amount_cents: -1875 };
  assert.equal((await reviewedApply(db, 'removed', 'corrected', [newAmount])).review_required, true);
  assert.equal((await reviews())[0].state, 'pending');
  assert.equal(await cursor(), 'removed');

  await decide(true);
  assert.equal((await reviewedApply(db, 'removed', 'corrected', [unrelated, newAmount])).applied, true);
  assert.equal(await cursor(), 'corrected');
  const after = await snapshot();
  assert.deepEqual(after[0], { ...original[0], currency: 'CAD', amount_cents: -1875 });
  assert.deepEqual(after.slice(1), original.slice(1).map((allocation) => ({ ...allocation, active: false })));
  assert.equal((await db.query('select count(*)::int as count from transaction_tags where transaction_id = $1', [first])).rows[0].count, 1);
  const [applied] = await reviews();
  assert.equal(applied.state, 'applied');
  assert.equal(applied.can_restore, false);
  await assert.rejects(db.query('select restore_plaid_activity_allocations($1,$2)', [applied.id, applied.revision]), /no longer match/);

  await db.query(`insert into transactions (household_id,account_id,parent_id,date,description,amount_cents,currency)
    values ($1,$2,$3,'2026-12-20','New CAD split',-1875,'CAD')`, [household, account, root]);
  const laterCadUpdate = { ...newAmount, operation: 'modified', amount_cents: -1900 };
  assert.equal((await reviewedApply(db, 'corrected', 'cad-update', [laterCadUpdate])).applied, true);
  assert.deepEqual((await snapshot()).slice(1), original.slice(1).map((allocation) => ({ ...allocation, active: false })));
  await db.query('delete from transactions where parent_id = $1 and deleted_at is null', [root]);

  const returnedCurrency = { ...correction, operation: 'modified', amount_cents: -1300, currency: 'USD' };
  assert.equal((await reviewedApply(db, 'cad-update', 'back', [returnedCurrency])).applied, true);
  const [restorable] = await reviews();
  assert.equal(restorable.can_restore, true);
  await db.query('select restore_plaid_activity_allocations($1,$2)', [restorable.id, restorable.revision]);
  assert.equal((await reviews())[0].state, 'restored');
  assert.deepEqual((await snapshot()).slice(1), original.slice(1));
}, { shared: true, familyMember: { id: splitReviewer, email: 'shared-review@example.test' } }));

test('a bank correction pauses an invalid paired transfer before changing either ledger row', () => withDatabase(async (db) => {
  const root = id(110);
  const peer = id(111);
  await db.query('insert into profiles (id, household_id) values ($1,$2)', [user, household]);
  await db.query(`insert into transactions (id,household_id,account_id,date,description,amount_cents,currency,plaid_transaction_id,transfer_pair_id)
    values ($1,$3,$4,'2026-12-20','Outgoing',-1200,'USD','paired-bank', $2),
      ($2,$3,$5,'2026-12-20','Private counterpart',1200,'USD','peer', $1)`, [root, peer, household, account, otherAccount]);
  const correction = change({ plaid_transaction_id: 'paired-bank', operation: 'modified', amount_cents: -1400 });
  assert.equal((await reviewedApply(db, null, 'corrected', [correction])).review_required, true);
  assert.deepEqual((await db.query('select transfer_pair_id from transactions where id = $1', [root])).rows, [{ transfer_pair_id: peer }]);
  const [review] = (await db.query('select * from read_plaid_activity_reviews()')).rows;
  assert.equal(review.kind, 'transfer_change');
  assert.deepEqual(review.allocations, []);
  assert.doesNotMatch(JSON.stringify(review), /Private counterpart/);
  await db.query('select set_plaid_activity_review_approval($1,$2,true)', [review.id, review.revision]);
  assert.equal((await reviewedApply(db, null, 'corrected', [correction])).applied, true);
  assert.deepEqual((await db.query('select amount_cents::int, transfer_pair_id from transactions where id in ($1,$2) order by id', [root, peer])).rows, [
    { amount_cents: -1400, transfer_pair_id: null }, { amount_cents: 1200, transfer_pair_id: null },
  ]);
}));

test('a paired removal waits for current owner approval and an exact repost restores the original pair once', () => withDatabase(async (db) => {
  const root = id(120);
  const peer = id(121);
  await db.query(`insert into transactions (id,household_id,account_id,date,description,amount_cents,currency,plaid_transaction_id,transfer_pair_id,needs_review)
    values ($1,$3,$4,'2026-12-20','Outgoing',-1200,'USD','paired-bank', $2,false),
      ($2,$3,$5,'2026-12-21','Private counterpart',1200,'USD','peer', $1,false)`, [root, peer, household, account, otherAccount]);
  await apply(db, { changes: [change({ plaid_transaction_id: 'unpaired' })] });
  const reviews = async () => (await db.query('select * from read_plaid_activity_review_page(null,100)')).rows;
  const approve = (review) => db.query('select set_plaid_activity_review_approval($1,$2,true)', [review.id, review.revision]);
  const ledger = async () => (await db.query(`select * from transactions where id in ($1,$2) order by id`, [root, peer])).rows;
  const amounts = async () => summarizePeriod((await ledger()).map((row) => ({ ...row, category: null })), new Map());
  const removal = async () => reviewedApply(db, 'first-cursor', 'removed-cursor', [], ['paired-bank', 'paired-bank', 'unpaired']);
  assert.equal((await amounts()).countedTransactions, 0);
  assert.equal((await removal()).review_required, true);
  assert.equal(await cursor(db), 'first-cursor');
  assert.equal((await db.query('select count(*)::int from transactions where deleted_at is null')).rows[0].count, 3);
  const [requested] = await reviews();
  assert.equal(requested.kind, 'transfer_removal');
  assert.deepEqual(requested.allocations, []);
  assert.doesNotMatch(JSON.stringify(requested), /Private counterpart|2026-12-21/);
  assert.ok(!JSON.stringify(requested).includes(peer));
  await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$ select '${transferPartner}'::uuid $$;`);
  try {
    assert.deepEqual(await reviews(), []);
    await assert.rejects(approve(requested), /bank update is unavailable/i);
  } finally {
    await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$ select '${user}'::uuid $$;`);
  }
  await db.query("update transactions set notes = 'Reviewed independently' where id = $1", [peer]);
  await assert.rejects(approve(requested), /saved activity changed/);
  assert.equal((await removal()).review_required, true);
  const [revised] = await reviews();
  assert.equal(revised.id, requested.id);
  assert.notEqual(revised.revision, requested.revision);
  await approve(revised);
  const applied = await apply(db, { start: 'first-cursor', next: 'removed-cursor', removed: ['paired-bank', 'unpaired'] });
  assert.deepEqual([applied.applied, applied.removed, await cursor(db)], [true, 2, 'removed-cursor']);
  assert.deepEqual((await ledger()).map((r) => [Boolean(r.deleted_at), r.transfer_pair_id, r.needs_review]), [
    [true, null, false], [false, null, true],
  ]);
  assert.equal((await amounts()).incomeCents, 1200);
  assert.equal((await reviews())[0].state, 'applied');

  const repost = change({ plaid_transaction_id: 'paired-bank' });
  const firstRepost = await reviewedApply(db, 'removed-cursor', 'returned-cursor', [repost]);
  assert.deepEqual([firstRepost.applied, firstRepost.added, firstRepost.modified], [true, 0, 1]);
  assert.deepEqual((await ledger()).map((r) => [r.id, r.transfer_pair_id, r.needs_review]), [
    [root, peer, false], [peer, root, false],
  ]);
  assert.equal((await amounts()).countedTransactions, 0);
  assert.equal((await reviews())[0].state, 'restored');
  assert.equal((await reviewedApply(db, 'removed-cursor', 'returned-cursor', [repost])).applied, false);
  assert.equal((await reviewedApply(db, 'returned-cursor', 'another-removal', [], ['paired-bank'])).review_required, true);
  const nextReview = (await reviews()).find((row) => row.state === 'pending');
  assert.notEqual(nextReview.id, requested.id);
  await approve(nextReview);
  assert.equal((await reviewedApply(db, 'returned-cursor', 'another-removal', [], ['paired-bank'])).applied, true);
  assert.equal((await reviewedApply(db, 'another-removal', 'another-return', [repost])).applied, true);
  assert.equal((await ledger())[0].transfer_pair_id, peer);
  assert.deepEqual((await reviews()).map((row) => row.state), ['restored', 'restored']);

  const removeAgain = () => reviewedApply(db, 'another-return', 'last-removal', [], ['paired-bank']);
  assert.equal((await removeAgain()).review_required, true);
  await approve((await reviews()).find((row) => row.state === 'pending'));
  assert.equal((await removeAgain()).applied, true);
  // This fixture models an administrative ownership change between refreshes.
  await db.exec('create or replace function auth.uid() returns uuid language sql stable as $$ select null::uuid $$;');
  try {
    await db.query('update plaid_items set owner_user_id = $1 where id = $2', [transferPartner, otherItem]);
    await db.query('update accounts set owner_user_id = $1 where id = $2', [transferPartner, otherAccount]);
  } finally {
    await db.exec(`create or replace function auth.uid() returns uuid language sql stable as $$ select '${user}'::uuid $$;`);
  }
  assert.equal((await reviewedApply(db, 'last-removal', 'last-return', [repost])).applied, true);
  assert.deepEqual((await ledger()).map((r) => [r.id, r.transfer_pair_id, r.needs_review]), [
    [root, null, true], [peer, null, true],
  ]);
  assert.deepEqual((await reviews()).map((row) => row.state).sort(), ['applied', 'restored', 'restored']);
}, { familyMember: { id: transferPartner, email: 'paired-partner@example.test' } }));

test('paired removal sync distinguishes changed peers, replacements, corrections, and pending adoptions', () => withDatabase(async (db) => {
  await db.query('insert into profiles (id, household_id) values ($1,$2)', [user, household]);
  await db.query('update accounts set plaid_item_id = $1 where id = $2', [item, otherAccount]);
  const names = ['peer-changed', 'both-removed', 'replacement', 'changed-repost', 'pending-adopted', 'peer-edited'];
  for (const [index, name] of names.entries()) {
    const root = id(140 + 2 * index);
    const peer = id(141 + 2 * index);
    await db.query(`insert into transactions (id,household_id,account_id,date,description,amount_cents,currency,plaid_transaction_id,transfer_pair_id,needs_review)
      values ($1,$3,$4,'2026-12-20',$6,-1200,'USD',$6,$2,false),
        ($2,$3,$5,'2026-12-21',$7,1200,'USD',$7,$1,false)`, [root, peer, household, account, otherAccount, name, 'peer-' + name]);
  }
  const changedPeer = change({ plaid_transaction_id: 'peer-peer-changed', plaid_account_id: 'another-fixture-account',
    amount_cents: 1250, date: '2026-12-21', operation: 'modified' });
  const removed = [...names, 'peer-both-removed'];
  const remove = () => reviewedApply(db, null, 'removed', [changedPeer], removed);
  assert.equal((await remove()).review_required, true);
  const pending = (await db.query("select id,revision,kind from read_plaid_activity_reviews() where state = 'pending'")).rows;
  assert.equal(pending.length, 8);
  assert.equal(pending.filter((review) => review.kind === 'transfer_change').length, 1);
  for (const review of pending) await db.query('select set_plaid_activity_review_approval($1,$2,true)', [review.id, review.revision]);
  assert.equal((await remove()).applied, true);
  await db.query("update transactions set needs_review = false where plaid_transaction_id = 'peer-peer-edited'");

  await apply(db, { start: 'removed', next: 'pending', changes: [
    change({ plaid_transaction_id: 'new-pending', is_pending: true }),
    change({ plaid_transaction_id: 'different-provider-id' }),
  ] });
  const result = await reviewedApply(db, 'pending', 'return', [
    change({ plaid_transaction_id: 'peer-changed' }),
    change({ plaid_transaction_id: 'both-removed' }),
    change({ plaid_transaction_id: 'peer-both-removed', plaid_account_id: 'another-fixture-account', amount_cents: 1200, date: '2026-12-21' }),
    change({ plaid_transaction_id: 'changed-repost', amount_cents: -1500 }),
    change({ plaid_transaction_id: 'pending-adopted', pending_transaction_id: 'new-pending' }),
    change({ plaid_transaction_id: 'peer-edited' }),
  ]);
  assert.equal(result.applied, true);
  assert.deepEqual((await db.query("select id, needs_review, transfer_pair_id from transactions where plaid_transaction_id = 'pending-adopted' and deleted_at is null")).rows,
    [{ id: id(148), needs_review: true, transfer_pair_id: null }]);
  assert.deepEqual((await db.query("select deleted_at is not null as archived from transactions where plaid_transaction_id = 'new-pending'")).rows,
    [{ archived: true }]);
  assert.deepEqual((await db.query("select deleted_at is null as active, transfer_pair_id from transactions where plaid_transaction_id in ('replacement','different-provider-id') order by plaid_transaction_id")).rows,
    [{ active: true, transfer_pair_id: null }, { active: false, transfer_pair_id: null }]);
  assert.equal((await db.query('select count(*)::int from transactions where transfer_pair_id is not null')).rows[0].count, 0);
  assert.equal((await db.query("select needs_review from transactions where plaid_transaction_id = 'peer-peer-edited'")).rows[0].needs_review, false);
  const corrected = change({ plaid_transaction_id: 'changed-repost', operation: 'modified' });
  assert.equal((await reviewedApply(db, 'return', 'corrected', [corrected])).applied, true);
  assert.deepEqual((await db.query("select amount_cents::int, transfer_pair_id from transactions where plaid_transaction_id = 'changed-repost'")).rows,
    [{ amount_cents: -1200, transfer_pair_id: null }]);
}));

test('a removed pending split still has a review path when it posts in another currency', () => withDatabase(async (db) => {
  await db.query('insert into profiles (id, household_id) values ($1,$2)', [user, household]);
  const pendingCharge = change({ plaid_transaction_id: 'source-pending', is_pending: true, amount_cents: -1200 });
  await reviewedApply(db, null, 'pending', [pendingCharge]);
  const [original] = (await db.query("select id from transactions where plaid_transaction_id = 'source-pending'")).rows;
  await db.query(`
    insert into transactions (household_id,account_id,parent_id,date,description,amount_cents,currency,is_pending)
    values ($1,$2,$3,'2026-12-20','One',-700,'USD',true),
      ($1,$2,$3,'2026-12-20','Two',-500,'USD',true)`, [household, account, original.id]);
  await reviewedApply(db, 'pending', 'removed', [], ['source-pending']);

  const postedCharge = change({ plaid_transaction_id: 'replacement-posted', pending_transaction_id: 'source-pending',
    amount_cents: -1100, currency: 'CAD' });
  const blocked = await reviewedApply(db, 'removed', 'posted', [postedCharge]);
  assert.equal(blocked.review_required, true);
  const [review] = (await db.query('select * from read_plaid_activity_reviews()')).rows;
  assert.equal(review.allocations.length, 2);
  await db.query('select set_plaid_activity_review_approval($1,$2,true)', [review.id, review.revision]);
  assert.equal((await reviewedApply(db, 'removed', 'posted', [postedCharge])).applied, true);

  assert.deepEqual((await db.query(`select id,currency,amount_cents::int,is_pending,has_splits,deleted_at is null as active
    from transactions where plaid_transaction_id = 'replacement-posted'`)).rows, [
    { id: original.id, currency: 'CAD', amount_cents: -1100, is_pending: false, has_splits: false, active: true },
  ]);
  assert.deepEqual((await db.query(`select currency,count(*)::int as count from transactions
    where parent_id = $1 and plaid_activity_review_id = $2 and deleted_at is not null group by currency`,
  [original.id, review.id])).rows, [{ currency: 'USD', count: 2 }]);
}));
