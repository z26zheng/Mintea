import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { buildImportRows, detectColumns, parseTransactionCsvFile } from '../packages/core/src/domain/csvImport.ts';
import { parseAppleCardStatement } from '../packages/core/src/domain/appleCardStatement.ts';
import { parseOfxStatement } from '../packages/core/src/domain/ofxStatement.ts';
import { prepareCsvImport } from '../packages/core/src/db/import.ts';
import { release } from '../scripts/verify-production-readiness.mjs';
import { buildGroupTypeByCategoryId, reportableTransactions, summarizePeriod } from '../packages/core/src/domain/reports.ts';

const dir = new URL('../supabase/migrations/', import.meta.url);
const overlapMigrations = [
  '20261221026000_review_nonbank_csv_matches.sql',
  '20261221026010_review_posted_purchase_overlaps.sql',
  '20261221038010_review_cross_window_csv_overlaps.sql',
];
const activeHouseholdMigration = '20261221052000_scope_csv_imports_to_active_household.sql';
const camtMigration = '20261225080000_review_camt_bank_statement_imports.sql';
const manualOccurrencesMigration = '20261225152000_match_manual_statement_occurrences.sql';
const reassignmentMigration = '20261225161000_reassign_manual_statement_matches.sql';
const lateCardCreditsMigration = '20261226000500_review_late_card_credits.sql';
const simplefinReceiptsMigration = '20261226113000_review_simplefin_posting_receipts.sql';
const adjacentCsvMigration = '20261227160000_review_adjacent_csv_postings.sql';
const id = (n) => `65000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, other, household, otherHousehold, account, privateAccount, item, parent] =
  Array.from({ length: 8 }, (_, index) => id(index + 1));
const date = '2026-12-20';
const statementRow = (line, amount_cents, description, hidden = false) => ({ line, date, amount_cents, description, hidden });
const rows = [
  statementRow(2, -1000, 'Existing hidden'), statementRow(3, -500, 'Split child'),
  statementRow(4, -1300, 'Pending bank charge'), statementRow(5, -1500, 'Bank statement label'),
  statementRow(6, -700, 'Different manual charge'), statementRow(7, -800, 'Preserve hidden', true),
];

async function withDb(run, { staged = false, beforeCamt = false, beforeManualOccurrences = false, beforeReassignment = false,
  beforeLateCardCredits = false, beforeSimplefinReceipts = false, beforeAdjacentCsv = false,
  seedFamily, beforeFamilyHold = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      grant usage on schema auth to anon, authenticated;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'::jsonb);
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
    `);
    // Existing shared destinations survive the pause. Seed them on the
    // preceding schema and run imports after the upgrade. Only historical
    // audience-change tests need to create new shares mid-review.
    const afterSeed = [];
    for (const file of (await readdir(dir)).filter((path) => path.endsWith('.sql')).sort()) {
      if (staged && (overlapMigrations.includes(file) || file >= activeHouseholdMigration)) continue;
      if (beforeCamt && file >= camtMigration) continue;
      if (beforeManualOccurrences && file >= manualOccurrencesMigration) continue;
      if (beforeReassignment && file >= reassignmentMigration) continue;
      if (beforeLateCardCredits && file >= lateCardCreditsMigration) continue;
      if (beforeSimplefinReceipts && file >= simplefinReceiptsMigration) continue;
      if (beforeAdjacentCsv && file >= adjacentCsvMigration) continue;
      if (file >= '20261228085600') {
        afterSeed.push(file);
        continue;
      }
      let sql = await readFile(new URL(file, dir), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec(`
      alter table auth.users disable trigger on_auth_user_created;
      insert into auth.users (id, email) values ('${owner}', 'owner@example.test'), ('${other}', 'other@example.test');
      alter table auth.users enable trigger on_auth_user_created;
      insert into public.households (id, name) values ('${household}', 'Statement'), ('${otherHousehold}', 'Other');
      insert into public.household_members (household_id, user_id, role) values
        ('${household}', '${owner}', 'owner'), ('${otherHousehold}', '${other}', 'owner');
      insert into public.profiles (id, household_id) values ('${owner}', '${household}'), ('${other}', '${otherHousehold}');
      insert into public.plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_institution_id)
      values ('${item}', '${household}', '${owner}', 'synthetic-item', 'synthetic-bank');
      insert into public.accounts (id, household_id, name, owner_user_id, currency, visibility, plaid_item_id, plaid_account_id) values
        ('${account}', '${household}', 'CAD account', '${owner}', 'CAD', 'family', '${item}', 'fixture-account'),
        ('${privateAccount}', '${otherHousehold}', 'Private account', '${other}', 'USD', 'private', null, null);
      insert into public.transactions (id, household_id, account_id, date, amount_cents, description, currency, is_hidden, is_pending, plaid_transaction_id, parent_id) values
        ('${id(100)}', '${household}', '${account}', '${date}', -1000, 'Existing hidden', 'CAD', true, false, null, null),
        ('${parent}', '${household}', '${account}', '${date}', -1100, 'Split original', 'CAD', false, false, null, null),
        ('${id(102)}', '${household}', '${account}', '${date}', -500, 'Split child', 'CAD', false, false, null, '${parent}'),
        ('${id(103)}', '${household}', '${account}', '${date}', -1300, 'Pending bank charge', 'CAD', false, true, 'pending-id', null),
        ('${id(104)}', '${household}', '${account}', '${date}', -1500, 'Plaid display label', 'CAD', false, false, 'posted-id', null),
        ('${id(105)}', '${household}', '${account}', '${date}', -700, 'Different description', 'CAD', false, false, null, null),
        ('${id(106)}', '${household}', '${account}', '${date}', -800, 'Preserve hidden', 'USD', false, false, null, null);
    `);
    await seedFamily?.(db);
    if (!beforeFamilyHold) {
      for (const file of afterSeed) await db.exec(await readFile(new URL(file, dir), 'utf8'));
    }
    await run(db);
  } finally {
    await db.close();
  }
}

const priorMember = (db) => db.query(
  "insert into household_members (household_id, user_id, role) values ($1, $2, 'member')", [household, other]);

async function asOwner(db) {
  await db.exec(`set role authenticated; select set_config('request.jwt.claim.sub', '${owner}', false)`);
}

async function apply(db, data, approved = null, destination = account, currency = 'CAD') {
  return (await db.query('select * from public.import_csv_transactions($1, $2, $3::jsonb, $4::integer[])',
    [destination, currency, JSON.stringify(data), approved])).rows[0];
}

async function applyReviewed(db, data, approved = null, possible = null, overrides = null, destination = account) {
  return (await db.query('select * from public.import_reviewed_csv_transactions($1, $2, $3::jsonb, $4::integer[], $5::integer[], $6::integer[])',
    [destination, 'CAD', JSON.stringify(data), approved, possible, overrides])).rows[0];
}

async function applyV2(db, data, { approved = null, possible = null, overrides = null, pending = null } = {}) {
  return (await db.query(`select * from public.import_reviewed_csv_transactions_v2(
    $1, $2, $3::jsonb, $4::integer[], $5::integer[], $6::integer[], $7::integer[])`,
  [account, 'CAD', JSON.stringify(data), approved, possible, overrides, pending])).rows[0];
}

async function applyV3(db, data, { approved = null, possible = null, overrides = null, pending = null,
  target = account, currency = 'CAD' } = {}) {
  return (await db.query(`select * from public.import_reviewed_csv_transactions_v3(
    $1, $2, $3::jsonb, $4::integer[], $5::integer[], $6::integer[], $7::integer[])`,
  [target, currency, JSON.stringify(data), approved, possible, overrides, pending])).rows[0];
}

const reviewedDestination = { name: 'CAD account', owner_user_id: owner, household_id: household, visibility: 'family', type: 'other' };
const reviewedLines = { approved: [3, 5, 7], possible: [5, 6], pending: [4], overrides: [5] };
const categoryGroup = id(600);
const categoryId = id(601);

async function setupCsvCategories(db) {
  await db.exec(`
    insert into category_groups(id,household_id,name,type) values
      ('${categoryGroup}','${household}','Everyday','expense'),
      ('${id(602)}','${household}','Move money','transfer'),
      ('${id(603)}','${otherHousehold}','Other expenses','expense');
    insert into categories(id,household_id,group_id,name,system_key) values
      ('${categoryId}','${household}','${categoryGroup}','Groceries',null),
      ('${id(604)}','${household}','${categoryGroup}','System expense','test-system-csv'),
      ('${id(605)}','${household}','${id(602)}','Transfer category',null),
      ('${id(606)}','${otherHousehold}','${id(603)}','Private category',null);
  `);
  return csvCategoryChoice(db, categoryId);
}

async function csvCategoryChoice(db, category) {
  return (await db.query(`select c.id as category_id, c.name, c.updated_at::text as updated_at,
    c.group_id, g.name as group_name, g.type::text as group_type
    from categories c join category_groups g on c.group_id = g.id where c.id = $1`, [category])).rows[0];
}

async function applyV4(db, assignments, { lines = reviewedLines, destination = reviewedDestination, data = rows,
  target = account, currency = 'CAD' } = {}) {
  return (await db.query(`select * from public.import_reviewed_csv_transactions_v4(
    $1, $2, $3::jsonb, $4::integer[], $5::integer[], $6::integer[], $7::integer[], $8::jsonb)`,
  [target, currency, JSON.stringify(data), lines.approved, lines.possible, lines.overrides, lines.pending,
    JSON.stringify({ destination, assignments })])).rows[0];
}

async function applyV5(db, data, { approved = null, possible = null, overrides = null, pending = null,
  categoryReview = null, evidence = null, target = account, currency = 'CAD' } = {}) {
  return (await db.query(`select * from public.import_reviewed_csv_transactions_v5(
    $1, $2, $3::jsonb, $4::integer[], $5::integer[], $6::integer[], $7::integer[], $8::jsonb, $9::jsonb)`,
  [target, currency, JSON.stringify(data), approved, possible, overrides, pending,
    categoryReview && JSON.stringify(categoryReview), evidence && JSON.stringify(evidence)])).rows[0];
}

test('existing shared CSV destinations still import while new sharing is paused', () => withDb(async db => {
  await assert.rejects(priorMember(db), { code: '42501', message: /Joining a Family is paused/ });
  await asOwner(db);
  const data = [statementRow(2, -42, 'Fictional bookstore')];
  assert.deepEqual((await applyV3(db, data)).new_lines, [2]);
  assert.equal((await applyV3(db, data, { approved: [2], possible: [], pending: [] })).inserted_count, 1);
  await db.query("update accounts set visibility='private' where id=$1", [account]);
  await assert.rejects(db.query("update accounts set visibility='family' where id=$1", [account]),
    { code: '42501', message: /sharing is paused/ });
}));

test('reviewed categories use the v3 matcher and only apply to newly approved rows', () => withDb(async (db) => {
  const choice = await setupCsvCategories(db);
  await db.query('update transactions set category_id = $1, category_overridden = true, needs_review = false where id = $2',
    [id(604), id(100)]);
  await asOwner(db);
  const assignments = [{ line: 3, ...choice }, { line: 5, ...choice }];
  const preview = (await db.query('select * from import_reviewed_csv_transactions_v3($1, $2, $3::jsonb)',
    [account, 'CAD', JSON.stringify(rows)])).rows[0];
  assert.deepEqual(preview.new_lines, [3, 7]);
  for (const change of [{ approved: [3, 5] }, { approved: [3, 3, 5, 7] }, { possible: [5] },
    { pending: [] }, { overrides: [5, 5] }, { overrides: [4], approved: [3, 4, 7] }]) {
    assert.deepEqual(await applyV4(db, assignments, { lines: { ...reviewedLines, ...change } }),
      { ...preview, preview_changed: true });
  }
  for (const line of [2, 4, 6]) await assert.rejects(applyV4(db, [{ line, ...choice }]), /distinct approved CSV row/);
  await assert.rejects(applyV4(db, [assignments[0], assignments[0]]), /distinct approved CSV row/);
  await assert.rejects(applyV4(db, {}), /Review the destination/);
  await assert.rejects(applyV4(db, assignments, { data: rows.map((row) => ({ ...row, date: 'infinity' })) }), /dates/);

  assert.deepEqual(await applyV4(db, assignments), { ...preview, inserted_count: 3 });
  const retry = await applyV4(db, assignments);
  assert.equal(retry.inserted_count, 0);
  assert.equal(retry.preview_changed, true);
  assert.deepEqual(retry.exact_match_lines, [2, 3, 5, 7]);
  assert.deepEqual((await db.query(`select description, category_id, category_overridden, needs_review
    from transactions where account_id = $1 and currency = 'CAD' and (description in ('Existing hidden', 'Bank statement label', 'Preserve hidden')
      or description = 'Split child' and parent_id is null) order by description`, [account])).rows, [
    { description: 'Bank statement label', category_id: categoryId, category_overridden: true, needs_review: true },
    { description: 'Existing hidden', category_id: id(604), category_overridden: true, needs_review: false },
    { description: 'Preserve hidden', category_id: null, category_overridden: false, needs_review: true },
    { description: 'Split child', category_id: categoryId, category_overridden: true, needs_review: true },
  ]);
  const laterDate = '2026-12-23';
  const later = await applyV4(db, [{ line: 8, ...choice }], {
    data: [{ ...rows[0], date: laterDate, line: 8 }], lines: { approved: [8], possible: [], pending: [], overrides: [] },
  });
  assert.equal(later.inserted_count, 1);
  assert.deepEqual((await db.query(`select date::text as date, category_id
    from transactions where description = 'Existing hidden' order by date`)).rows,
  [{ date, category_id: id(604) }, { date: laterDate, category_id: categoryId }]);
}));

test('reviewed category imports reject stale destination and category scope, names and revisions', () => withDb(async (db) => {
  const choice = await setupCsvCategories(db);
  const excluded = await Promise.all([id(604), id(605), id(606)].map(async (key) =>
    ({ ...await csvCategoryChoice(db, key), group_type: 'expense' })));
  await asOwner(db);
  for (const change of [{ name: 'Old name' }, { visibility: 'private' }, { owner_user_id: other },
    { household_id: otherHousehold }, { type: 'credit' }]) {
    await assert.rejects(applyV4(db, [{ line: 3, ...choice }], { destination: { ...reviewedDestination, ...change } }), /destination account changed/i);
  }
  await assert.rejects(applyV4(db, [{ line: 3, ...choice }], { target: privateAccount, currency: 'USD',
    destination: { ...reviewedDestination, name: 'Private account', household_id: otherHousehold,
      owner_user_id: other, visibility: 'private' } }), /destination account not found/i);
  await assert.rejects(applyV4(db, [{ line: 3, ...choice }], { currency: 'USD' }), /currency changed/);
  await assert.rejects(applyV4(db, [{ line: 3, ...choice, group_type: 'transfer' }]), /distinct approved CSV row/);
  for (const change of [{ name: 'Old category' }, { group_name: 'Old group' }, { group_type: 'income' },
    { updated_at: '2020-01-01T00:00:00Z' }, { group_id: id(603) }, ...excluded]) {
    await assert.rejects(applyV4(db, [{ line: 3, ...choice, ...change }]), /category changed or is no longer available/);
  }
  await db.exec(`reset role; update categories set name = 'Renamed groceries' where id = '${categoryId}'`);
  await asOwner(db);
  await assert.rejects(applyV4(db, [{ line: 3, ...choice }]), /category changed or is no longer available/);
  await db.exec(`reset role; begin; update accounts set visibility = 'private' where id = '${account}'`);
  await asOwner(db);
  await assert.rejects(applyV4(db, [{ line: 3, ...choice }]), /destination account changed/i);
  await db.exec(`rollback; update accounts set is_hidden = true where id = '${account}'`);
  await asOwner(db);
  await assert.rejects(applyV4(db, [{ line: 3, ...choice }]), /destination account changed|destination account not found/i);
  await db.exec(`reset role; update accounts set is_hidden = false where id = '${account}';
    insert into auth.mfa_factors (user_id, status) values ('${owner}', 'verified')`);
  await asOwner(db);
  await assert.rejects(applyV4(db, [{ line: 3, ...choice }]), /Verify your authenticator/);
  await db.exec('reset role');
  assert.equal((await db.query('select count(*)::int as count from transactions')).rows[0].count, 7);
  assert.equal((await db.query('select mintea_release_version() as version')).rows[0].version, release);
}));

test('every CSV import RPC rejects a stale active household even when the destination is still readable', () => withDb(async (db) => {
  const choice = await setupCsvCategories(db);
  const data = [statementRow(2, -730, 'CSV entry awaiting confirmation')];
  await asOwner(db);
  assert.deepEqual((await applyV2(db, data)).new_lines, [2]);
  await db.exec(`reset role; update profiles set household_id = '${otherHousehold}' where id = '${owner}'`);
  await asOwner(db);
  assert.equal((await db.query('select id from accounts where id = $1', [account])).rows[0].id, account);

  for (const commit of [
    () => applyV4(db, [{ line: 2, ...choice }], { data, lines: { approved: [2], possible: [], overrides: [], pending: [] } }),
    () => db.query(`select * from public.import_reviewed_csv_transactions_v3($1, 'CAD', $2::jsonb, '{2}', '{}', '{}', '{}')`,
      [account, JSON.stringify(data)]),
    () => applyV2(db, data, { approved: [2], possible: [], pending: [] }),
    () => applyReviewed(db, data, [2], [], []),
    () => apply(db, data, [2]),
  ]) await assert.rejects(commit(), /destination account not found/i);
  assert.equal((await db.query('select count(*)::int as count from transactions where description = $1', [data[0].description])).rows[0].count, 0);
}, { seedFamily: db => db.query(
  "insert into household_members (household_id, user_id, role) values ($1, $2, 'member')", [otherHousehold, owner]) }));

test('CSV adapter binds chosen evidence and categories without falling back after an unavailable v5', async () => {
  const calls = [];
  const stamp = 'a'.repeat(64);
  const preview = { new_lines: [3], exact_match_lines: [], possible_match_lines: [2], pending_match_lines: [],
    pending_match_deadlines: {}, inserted_count: 0, preview_changed: false, possible_match_evidence: { 2: stamp } };
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { single: async () => args.p_category_review ? { error: { code: 'PGRST202' } }
      : { data: args.p_approved_lines ? { ...preview, inserted_count: args.p_approved_lines.length,
        possible_match_evidence: {} } : preview } };
  } };
  const input = { accountId: account, currency: 'CAD', rows: [
    { line: 2, date, description: 'Purchase', amountCents: -1000, notes: 'private', tags: ['private'], sourceCategory: 'private' },
    { line: 3, date, description: 'Transfer', amountCents: -2000, transferCandidate: true },
  ] };
  const approval = { approved: [2, 3], reviewedPossible: [2], reviewedPending: [], overrides: [2],
    reviewedOverrideEvidence: { 2: stamp } };
  assert.deepEqual((await prepareCsvImport(client, input)).plan.possibleMatchEvidence, { 2: stamp });
  await assert.rejects(prepareCsvImport(client, input, { ...approval, reviewedOverrideEvidence: undefined }), /Preview the CSV again/);
  await prepareCsvImport(client, input, { ...approval, categoryReview: { destination: reviewedDestination, assignments: [] } });
  await assert.rejects(prepareCsvImport(client, input, { ...approval, categoryReview: { destination: reviewedDestination,
    assignments: [{ line: 2, categoryId, name: 'Groceries', updatedAt: '2026-12-20T00:00:00Z',
      groupId: categoryGroup, groupName: 'Everyday', groupType: 'expense', sourceLabel: 'private' }] } }), /import was not saved/);
  assert.deepEqual(calls.map(({ name }) => name), [
    'import_reviewed_csv_transactions_v5', 'import_reviewed_csv_transactions_v5', 'import_reviewed_csv_transactions_v5',
  ]);
  assert.doesNotMatch(JSON.stringify(calls).replace('"visibility":"private"', ''), /private/);
  assert.equal(calls[2].args.p_category_review.assignments[0].category_id, categoryId);
  assert.equal(calls[0].args.p_override_evidence, undefined);
  assert.deepEqual(calls[1].args.p_override_evidence, { 2: stamp });
  assert.deepEqual(calls[2].args.p_override_evidence, { 2: stamp });
  for (const { args } of calls) {
    assert.equal(args.p_rows[0].transfer_candidate, undefined);
    assert.equal(args.p_rows[1].transfer_candidate, true);
  }
  for (const evidence of [undefined, { 2: 'posting id' }, { 2: stamp, 3: stamp }, { 3: stamp }]) {
    const unsafe = { rpc: () => ({ single: async () => ({ data: { ...preview, possible_match_evidence: evidence } }) }) };
    await assert.rejects(prepareCsvImport(unsafe, input), /Could not verify the CSV match evidence/);
  }
});

test('one multi-account file can be reviewed and retried independently on each existing destination', () => withDb(async (db) => {
  const second = id(999);
  await db.query("insert into accounts (id,household_id,name,owner_user_id,currency) values ($1,$2,'Second',$3,'CAD')",
    [second, household, owner]);
  const file = parseTransactionCsvFile(`Date,Account,Description,Amount,Currency\n${date},Cash,Coffee,-5,CAD\n${date},Card,Coffee,-5,CAD\n${date},Cash,Groceries,-8.25,CAD`);
  const mapping = detectColumns(file.grid[0]);
  const read = (sourceAccountValue) => buildImportRows(file.grid, mapping, {
    lines: file.lines, sourceAccountValue, requireSourceAccount: true, currency: 'CAD', amountSign: 'positive-inflow',
  }).rows.map(({ line, date, amountCents, description }) => ({ line, date, amount_cents: amountCents, description }));
  await asOwner(db);
  const firstSource = read('Cash');
  const secondSource = read('Card');
  const firstReview = await applyReviewed(db, firstSource);
  assert.deepEqual(firstReview.new_lines, [2, 4]);
  assert.equal(firstReview.inserted_count, 0);
  assert.equal((await applyReviewed(db, firstSource, firstReview.new_lines, [])).inserted_count, 2);
  const secondReview = await applyReviewed(db, secondSource, null, null, null, second);
  assert.deepEqual(secondReview.new_lines, [3]);
  assert.equal((await applyReviewed(db, secondSource, secondReview.new_lines, [], [], second)).inserted_count, 1);
  assert.deepEqual((await applyReviewed(db, firstSource)).exact_match_lines, [2, 4]);
  assert.deepEqual((await applyReviewed(db, secondSource, null, null, null, second)).exact_match_lines, [3]);
  const actual = (await db.query("select account_id,description from transactions where description in ('Coffee','Groceries') order by account_id,description")).rows;
  assert.deepEqual(actual, [
    { account_id: account, description: 'Coffee' }, { account_id: account, description: 'Groceries' },
    { account_id: second, description: 'Coffee' },
  ]);
}));

test('preview handles hidden, pending, splits, currency and bank rewrites without modifying the ledger', async () => {
  await withDb(async (db) => {
    await asOwner(db);
    const before = (await db.query('select count(*)::int as count from public.transactions')).rows[0].count;
    const expected = {
      new_lines: [3, 7], exact_match_lines: [2], possible_match_lines: [5, 6], pending_match_lines: [4],
      inserted_count: 0, preview_changed: false,
    };
    assert.deepEqual(await applyV2(db, rows), expected);
    assert.equal((await db.query('select count(*)::int as count from public.transactions')).rows[0].count, before);
    await assert.rejects(apply(db, rows, null, privateAccount, 'USD'), /destination account not found/i);
    await assert.rejects(apply(db, rows, null, account, 'USD'), /currency changed/i);
    assert.deepEqual(await applyV2(db, rows, { approved: [3, 7], possible: [5, 6], pending: [4] }), {
      ...expected, inserted_count: 2,
    });
    const [hidden] = (await db.query("select is_hidden, needs_review, currency from public.transactions where description = 'Preserve hidden' and currency = 'CAD'")).rows;
    assert.deepEqual(hidden, { is_hidden: true, needs_review: true, currency: 'CAD' });
    assert.deepEqual(await applyV2(db, rows, { approved: [3, 7], possible: [5, 6], pending: [4] }), {
      ...expected, new_lines: [], exact_match_lines: [2, 3, 7], preview_changed: true,
    });
    assert.deepEqual((await db.query("select plaid_transaction_id, is_pending, deleted_at from transactions where description = 'Pending bank charge'")).rows, [
      { plaid_transaction_id: 'pending-id', is_pending: true, deleted_at: null },
    ]);
  });
});

test('validates the whole statement and includes matches beyond the first thousand records', async () => {
  await withDb(async (db) => {
    await db.exec(`insert into public.transactions (household_id, account_id, date, amount_cents, description, currency)
      select '${household}', '${account}', '${date}', -400, 'Repeat', 'CAD' from generate_series(1, 1200)`);
    await asOwner(db);
    const repeats = Array.from({ length: 1201 }, (_, index) => statementRow(index + 2, -400, 'Repeat'));
    assert.deepEqual((await apply(db, repeats)).new_lines, [1202]);
    await assert.rejects(apply(db, [...repeats, statementRow(1203, -4.25, 'Bad last row')], [1202]), /whole-cent/i);
    assert.equal((await db.query("select count(*)::int as count from public.transactions where description = 'Repeat'")).rows[0].count, 1200);
    assert.equal((await apply(db, repeats, [1202])).inserted_count, 1);
    assert.deepEqual((await apply(db, repeats)).new_lines, []);
  });
});

test('only reviewed posted matches can be overridden and retrying cannot insert one twice', () => withDb(async (db) => {
  await asOwner(db);
  const expected = {
    new_lines: [3, 7], exact_match_lines: [2], possible_match_lines: [5, 6], pending_match_lines: [4],
    inserted_count: 0, preview_changed: false,
  };
  assert.deepEqual(await applyV2(db, rows), expected);
  assert.deepEqual(await applyV2(db, rows, { approved: [3, 4, 7], possible: [5, 6], pending: [4], overrides: [4] }),
    { ...expected, preview_changed: true });
  assert.deepEqual(await applyV2(db, rows, { approved: [3, 7], possible: [5, 6] }),
    { ...expected, preview_changed: true });
  assert.deepEqual(await applyV2(db, rows, { approved: [3, 5, 6, 7], pending: [4], overrides: [5, 6] }),
    { ...expected, preview_changed: true });
  const approval = { approved: [3, 5, 6, 7], possible: [5, 6], pending: [4], overrides: [5, 6] };
  assert.deepEqual(await applyV2(db, rows, approval), { ...expected, inserted_count: 4 });
  assert.deepEqual(await applyV2(db, rows, approval), {
    new_lines: [], exact_match_lines: [2, 3, 5, 6, 7], possible_match_lines: [], pending_match_lines: [4],
    inserted_count: 0, preview_changed: true,
  });
  assert.equal((await db.query("select count(*)::int as count from public.transactions where description = 'Bank statement label'")).rows[0].count, 1);
}));

test('legacy clients cannot bypass a hold, and a reviewed client can still import unrelated rows', () => withDb(async (db) => {
  await asOwner(db);
  await assert.rejects(apply(db, rows), /wait for pending bank activity/i);
  await assert.rejects(apply(db, rows, [3, 4, 6, 7]), /wait for pending bank activity/i);
  const preview = await applyReviewed(db, rows);
  assert.deepEqual(preview, {
    new_lines: [3, 7], exact_match_lines: [2], possible_match_lines: [4, 5, 6], inserted_count: 0, preview_changed: false,
  });
  await assert.rejects(applyReviewed(db, rows, [3, 4, 7], [4, 5, 6], [4]), /wait for pending bank activity/i);
  assert.deepEqual(await applyReviewed(db, rows, [3, 7]), { ...preview, preview_changed: true });
  assert.deepEqual(await applyReviewed(db, rows, [3, 4, 7], [5, 6]), { ...preview, preview_changed: true });
  assert.deepEqual(await applyReviewed(db, rows, [3, 5, 6, 7], [4, 5, 6], [5, 6]), { ...preview, inserted_count: 4 });
}));

test('a possible match changing to an exact match invalidates the review before any other row posts', () => withDb(async (db) => {
  await asOwner(db);
  const preview = await applyV2(db, rows);
  await db.exec(`insert into public.transactions (household_id, account_id, date, amount_cents, description, currency)
    values ('${household}', '${account}', '${date}', -1500, 'Bank statement label', 'CAD')`);
  assert.deepEqual(await applyV2(db, rows, {
    approved: preview.new_lines, possible: preview.possible_match_lines, pending: preview.pending_match_lines,
  }), {
    new_lines: [3, 7], exact_match_lines: [2, 5], possible_match_lines: [6], pending_match_lines: [4],
    inserted_count: 0, preview_changed: true,
  });
  assert.equal((await db.query("select count(*)::int as count from public.transactions where description = 'Different manual charge'")).rows[0].count, 0);
}));

test('a posted bank authorization is reviewed even when the posting is outside the file', () => withDb(async (db) => {
  const posting = '2026-12-23';
  await db.query(`insert into transactions
    (household_id, account_id, date, authorized_date, currency, amount_cents, description, original_description, plaid_transaction_id)
    values ($1, $2, $3, $4, 'CAD', -475, 'Bank display', '  Coffee   Shop  ', 'posted-coffee'),
      ($1, $2, $3, $4, 'CAD', -825, 'Manual entry', 'Other shop', null)`,
  [household, account, posting, date]);
  await asOwner(db);
  const purchase = { ...statementRow(2, -475, 'Statement display'), original_description: 'coffee shop' };
  const data = [purchase, statementRow(3, -825, 'Other shop')];
  const preview = await applyV3(db, data);
  assert.deepEqual(preview, {
    new_lines: [3], exact_match_lines: [], possible_match_lines: [2],
    pending_match_lines: [], pending_match_deadlines: {}, inserted_count: 0, preview_changed: false,
  });
  assert.deepEqual((await applyV3(db, [{ ...purchase, date: posting }])).exact_match_lines, [2]);

  // An old approval and an unreviewed override must both leave the ledger alone.
  for (const overrides of [[], [2]]) {
    const rejected = await applyV3(db, data, { approved: [2, 3], possible: [], overrides, pending: [] });
    assert.deepEqual(rejected, { ...preview, preview_changed: true });
  }
  assert.deepEqual(await applyV3(db, data, { approved: [3], possible: [2], overrides: [], pending: [] }),
    { ...preview, inserted_count: 1 });
  assert.equal((await db.query("select count(*)::int as count from transactions where amount_cents = -475")).rows[0].count, 1);

  // A reviewed distinct purchase can still be imported. The same approval then
  // finds the inserted transaction as an exact match instead of writing again.
  const approval = { approved: [2], possible: [2], overrides: [2], pending: [] };
  assert.equal((await applyV3(db, [purchase], approval)).inserted_count, 1);
  const retry = await applyV3(db, [purchase], approval);
  assert.deepEqual(retry.exact_match_lines, [2]);
  assert.equal(retry.inserted_count, 0);
  assert.equal(retry.preview_changed, true);
}));

test('one posted transaction supplies one exact, authorization or same-day possible match per file', () => withDb(async (db) => {
  const posting = '2026-12-23';
  await db.query(`insert into transactions
    (household_id, account_id, date, authorized_date, currency, amount_cents, description, plaid_transaction_id)
    values ($1, $2, $3, $4, 'CAD', -475, 'Coffee shop', 'posted-coffee'),
      ($1, $2, $3, $4, 'CAD', -575, 'Bakery', 'posted-bakery'),
      ($1, $2, $3, null, 'CAD', -575, 'Bakery', null)`,
  [household, account, posting, date]);
  await asOwner(db);
  const beforePosting = statementRow(2, -475, 'Coffee shop');
  const weak = { ...statementRow(4, -475, 'A different shop'), date: posting };
  const manualWeak = statementRow(5, -700, 'Different manual charge');
  const preview = await applyV3(db, [beforePosting, { ...beforePosting, line: 3 }, weak, manualWeak]);
  assert.deepEqual(preview.possible_match_lines, [2, 5]);
  assert.deepEqual(preview.new_lines, [3, 4]);

  const exact = { ...beforePosting, line: 6, date: posting };
  const exactPreview = await applyV3(db, [beforePosting, weak, exact]);
  assert.deepEqual(exactPreview.exact_match_lines, [6]);
  assert.deepEqual(exactPreview.possible_match_lines, []);
  assert.deepEqual(exactPreview.new_lines, [2, 4]);

  const bakery = statementRow(7, -575, 'Bakery');
  const interchangeable = await applyV3(db, [bakery, { ...bakery, line: 8, date: posting }]);
  assert.deepEqual(interchangeable.exact_match_lines, [8]);
  assert.deepEqual(interchangeable.possible_match_lines, [7]);
  assert.deepEqual(interchangeable.new_lines, []);
}));

test('OFX keeps equal same-day charges distinct, defers a matching hold and does not repost reviewed lines on retry', () => withDb(async (db) => {
  function bankRows(transactions) {
    const elements = transactions.map(([fitId, merchant, amount]) => `<STMTTRN><FITID>${fitId}</FITID><NAME>${merchant}</NAME>` +
      `<MEMO>PURCHASE</MEMO><DTPOSTED>20261220</DTPOSTED><TRNAMT>${amount}</TRNAMT></STMTTRN>`).join('');
    const { grid, lines, currency } = parseOfxStatement(`<OFX><BANKMSGSRSV1><STMTTRNRS><STMTRS><CURDEF>CAD</CURDEF>` +
      `<BANKACCTFROM><ACCTID>fixture-statement</ACCTID><ACCTTYPE>CHECKING</ACCTTYPE></BANKACCTFROM>` +
      `<BANKTRANLIST>${elements}</BANKTRANLIST></STMTRS></STMTTRNRS></BANKMSGSRSV1></OFX>`, 20_000);
    return buildImportRows(grid, detectColumns(grid[0]), { lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow',
      amountFormat: 'decimal-point' }).rows.map(({ line, date, description, originalDescription, amountCents }) =>
      ({ line, date, description, original_description: originalDescription, amount_cents: amountCents }));
  }

  await asOwner(db);
  const coffee = bankRows([['fictional-coffee', 'Coffee shop', '-27.81']]);
  assert.equal((await applyV3(db, coffee, { approved: [2], possible: [], pending: [] })).inserted_count, 1);

  const later = bankRows([['fictional-books-1', 'Book shop', '-27.81'], ['fictional-books-2', 'Book shop', '-27.81'],
    ['fictional-pending-match', 'Later bank statement', '-13.00']]);
  const preview = await applyV3(db, later);
  assert.deepEqual(preview.exact_match_lines, []);
  assert.deepEqual(preview.possible_match_lines, [2]);
  assert.deepEqual(preview.new_lines, [3]);
  assert.deepEqual(preview.pending_match_lines, [4]);

  const approval = { approved: [2, 3], possible: [2], overrides: [2], pending: [4] };
  assert.equal((await applyV3(db, later, approval)).inserted_count, 2);
  const retry = await applyV3(db, later, approval);
  assert.equal(retry.inserted_count, 0);
  assert.deepEqual(retry.exact_match_lines, [2, 3]);
  assert.deepEqual(retry.pending_match_lines, [4]);
  assert.equal(retry.preview_changed, true);
}));

test('competing ordinary and categorized approvals share one posted-authorization review', () => withDb(async (db) => {
  const category = await setupCsvCategories(db);
  await db.query(`insert into transactions
    (household_id, account_id, date, authorized_date, currency, amount_cents, description, plaid_transaction_id)
    values ($1, $2, '2026-12-23', $3, 'CAD', -475, 'Coffee shop', 'posted-coffee')`,
  [household, account, date]);
  await asOwner(db);
  const data = [statementRow(2, -475, 'Coffee shop'), statementRow(3, -525, 'A separate purchase')];
  const lines = { approved: [2, 3], possible: [2], overrides: [2], pending: [] };
  const assignments = [{ line: 2, ...category }];
  const stale = await applyV4(db, assignments, { data, lines: { ...lines, possible: [], overrides: [] } });
  assert.equal(stale.preview_changed, true);
  assert.equal(stale.inserted_count, 0);

  // Submit the same approval twice before either caller sees a response.
  const [categorized, ordinary] = await Promise.all([
    applyV4(db, assignments, { data, lines }),
    applyV3(db, data, lines),
  ]);
  assert.equal(categorized.inserted_count, 2);
  assert.equal(ordinary.inserted_count, 0);
  assert.equal(ordinary.preview_changed, true);
  assert.deepEqual(ordinary.exact_match_lines, [2, 3]);
  const imported = await db.query(`select description, category_id from transactions
    where account_id = $1 and date = $2 and description in ('Coffee shop', 'A separate purchase') order by description`, [account, date]);
  assert.deepEqual(imported.rows, [
    { description: 'A separate purchase', category_id: null },
    { description: 'Coffee shop', category_id: categoryId },
  ]);
  assert.deepEqual((await db.query("select category_id from transactions where plaid_transaction_id = 'posted-coffee'")).rows,
    [{ category_id: null }]);
}));

test('pending candidates are scoped to account, currency and active bank roots, and all strongest ties are deferred', () => withDb(async (db) => {
  await db.exec(`
    update transactions set authorized_date = '${date}' where id = '${id(103)}';
    insert into accounts (id, household_id, name, owner_user_id, currency)
    values ('${id(998)}', '${household}', 'Other CAD account', '${owner}', 'CAD');
    insert into transactions (household_id, account_id, date, amount_cents, description, currency, is_pending, plaid_transaction_id, parent_id, deleted_at) values
      ('${household}', '${account}', '${date}', -1300, 'Another bank label', 'CAD', false, 'posted-same-value', null, null),
      ('${household}', '${account}', '${date}', -1300, 'Pending bank charge', 'CAD', false, 'posted-same-label', null, null),
      ('${household}', '${account}', '${date}', -2000, 'Authorized charge', 'CAD', true, 'authorized-id', null, null),
      ('${household}', '${account}', '${date}', -1, 'Same amount in USD', 'USD', true, 'currency-id', null, null),
      ('${household}', '${id(998)}', '${date}', -2, 'Hold in another account', 'CAD', true, 'other-account-id', null, null),
      ('${household}', '${account}', '${date}', -3, 'Manually marked pending', 'CAD', true, null, null, null),
      ('${household}', '${account}', '${date}', -4, 'Pending child', 'CAD', true, null, '${parent}', null),
      ('${household}', '${account}', '${date}', -5, 'Removed hold', 'CAD', true, 'removed-id', null, now());
    update transactions set authorized_date = '2026-12-18' where plaid_transaction_id = 'authorized-id';
  `);
  await asOwner(db);
  const candidates = [
    statementRow(2, -1300, 'Pending bank charge'),
    statementRow(3, -1300, 'Pending bank charge'),
    statementRow(4, -1300, 'Pending bank charge'),
    statementRow(5, -1300, 'Unrelated merchant'),
    { ...statementRow(6, -1300, 'Pending bank charge'), date: '2026-12-22' },
    { ...statementRow(7, -2200, 'Authorized charge'), date: '2026-12-18' },
    { ...statementRow(8, -1300, 'Pending bank charge'), date: '2026-12-28' },
    ...[-1, -2, -3, -4, -5].map((cents, index) => statementRow(9 + index, cents, 'Separate entry')),
  ];
  assert.deepEqual(await applyV2(db, candidates), {
    new_lines: [8, 9, 10, 11, 12, 13], exact_match_lines: [2], possible_match_lines: [5],
    pending_match_lines: [3, 4, 6, 7], inserted_count: 0, preview_changed: false,
  });
}));

test('the removal wait expires on server time and only applies to bank-removed holds on linked accounts', () => withDb(async (db) => {
  await db.exec(`
    insert into transactions (household_id, account_id, date, amount_cents, description, currency, is_pending,
      plaid_transaction_id, deleted_at, plaid_pending_removed_at)
    values
      ('${household}', '${account}', '${date}', -100, 'Recently removed', 'CAD', true,
        'recent-removal', now() - interval '1 day', now() - interval '1 day'),
      ('${household}', '${account}', '${date}', -200, 'Expired removal', 'CAD', true,
        'expired-removal', now() - interval '8 days', now() - interval '8 days'),
      ('${household}', '${account}', '${date}', -300, 'User deleted', 'CAD', true,
        'user-deleted', now(), null),
      ('${household}', '${account}', '${date}', -400, 'Different deletion', 'CAD', true,
        'different-deletion', now(), now() - interval '1 day');
  `);
  const statement = [
    statementRow(2, -100, 'Recently removed'), statementRow(3, -200, 'Expired removal'),
    statementRow(4, -300, 'User deleted'), statementRow(5, -400, 'Different deletion'),
    statementRow(6, -1300, 'Pending bank charge'),
  ];
  const { rows: [{ deadline }] } = await db.query(`
    select plaid_pending_removed_at + interval '168 hours' as deadline
    from transactions where plaid_transaction_id = 'recent-removal'
  `);
  await asOwner(db);
  const latest = await db.query(`
    select * from import_reviewed_csv_transactions_v3($1, 'CAD', $2::jsonb)
  `, [account, JSON.stringify(statement)]);
  const preview = latest.rows[0];
  assert.deepEqual(preview.pending_match_lines, [2, 6]);
  assert.deepEqual(Object.keys(preview.pending_match_deadlines), ['2']);
  assert.equal(Date.parse(preview.pending_match_deadlines[2]), +deadline);
  assert.deepEqual(preview.new_lines, [3, 4, 5]);
  await assert.rejects(apply(db, statement, [2, 3, 4, 5, 6]), /wait for pending bank activity/i);
  assert.deepEqual((await applyReviewed(db, statement)).possible_match_lines, [2, 6]);
  await assert.rejects(applyReviewed(db, statement, [2, 3, 4, 5], [2, 6], [2]), /wait for pending bank activity/i);
  assert.equal((await applyV2(db, statement, { approved: [3, 4, 5], possible: [], pending: [2, 6] })).inserted_count, 3);

  await db.exec(`reset role; update accounts set is_manual = true, plaid_item_id = null, plaid_account_id = null
    where id = '${account}'`);
  await asOwner(db);
  assert.deepEqual(await applyV2(db, statement, { approved: [], possible: [], pending: [2, 6] }), {
    new_lines: [2, 6], exact_match_lines: [3, 4, 5], possible_match_lines: [], pending_match_lines: [],
    inserted_count: 0, preview_changed: true,
  });
  assert.equal((await apply(db, statement, [2, 6])).inserted_count, 2);
  assert.deepEqual((await db.query(`
    select plaid_transaction_id, deleted_at is null as active, is_pending from transactions
    where plaid_transaction_id in ('pending-id', 'recent-removal') order by plaid_transaction_id
  `)).rows, [
    { plaid_transaction_id: 'pending-id', active: true, is_pending: true },
    { plaid_transaction_id: 'recent-removal', active: false, is_pending: true },
  ]);
}));

test('the reviewed import still requires financial MFA for an enrolled account owner', async () => {
  await withDb(async (db) => {
    await db.exec(`insert into auth.mfa_factors (user_id, status) values ('${owner}', 'verified')`);
    await asOwner(db);
    await assert.rejects(applyReviewed(db, rows), /destination account not found/i);
  });
});

test('a renamed merchant with its original statement text remains an exact match in the destination', () => withDb(async (db) => {
  const file = parseTransactionCsvFile(`Date,Merchant,Category,Account,Original Statement,Amount,Currency\n${date},Renamed merchant,Shopping,CAD account,Existing hidden,-10.00,CAD`);
  const { rows: parsed } = buildImportRows(file.grid, detectColumns(file.grid[0]), { currency: 'CAD', amountSign: 'positive-inflow' });
  assert.equal(parsed.length, 1);
  const payload = parsed.map(({ line, date: postedDate, amountCents, description, originalDescription }) => ({
    line, date: postedDate, amount_cents: amountCents, description, original_description: originalDescription,
  }));
  await asOwner(db);
  const review = await applyReviewed(db, payload);
  assert.deepEqual(review.exact_match_lines, [2]);
  assert.deepEqual(review.new_lines, []);
  assert.equal(review.inserted_count, 0);
  assert.deepEqual((await applyReviewed(db, payload.map(({ original_description, ...row }) => row))).possible_match_lines, [2]);
}));

const overlapRange = ['2026-12-18', '2026-12-21'];
async function readOverlaps(db, target = account, range = overlapRange) {
  return (await db.query('select * from public.read_csv_purchase_overlaps($1, $2, $3)', [target, ...range])).rows;
}

async function hideOverlap(db, keep, extra, target = account, range = overlapRange) {
  return (await db.query('select public.hide_reviewed_csv_purchase_overlap($1, $2, $3, $4, $5, $6, $7) as undo',
    [target, ...range, keep.id, keep.updated_at, extra.id, extra.updated_at])).rows[0].undo;
}

test('upgrading a populated account can review an expired-hold import after a later bank sync', () => withDb(async (db) => {
  await db.exec(`
    insert into transactions (id, household_id, account_id, date, authorized_date, amount_cents, description, currency,
      is_pending, plaid_transaction_id, deleted_at, plaid_pending_removed_at)
    values ('${id(510)}', '${household}', '${account}', '${date}', '${date}', -4700, 'Hardware store', 'CAD',
      true, 'late-hold', now() - interval '8 days', now() - interval '8 days');
  `);
  await asOwner(db);
  const file = [{ ...statementRow(2, -4700, 'Hardware store') }];
  assert.deepEqual((await applyV2(db, file)).new_lines, [2]);
  assert.equal((await applyV2(db, file, { approved: [2], possible: [], pending: [] })).inserted_count, 1);
  await db.exec('reset role');
  await db.exec(`
    update transactions set notes = 'Keep this note', description = 'Project supplies'
      where original_description = 'Hardware store' and plaid_transaction_id is null;
    insert into tags (id, household_id, name) values ('${id(511)}', '${household}', 'Retain me');
    insert into transaction_tags (household_id, transaction_id, tag_id)
      select '${household}', id, '${id(511)}' from transactions
      where original_description = 'Hardware store' and plaid_transaction_id is null;
  `);
  for (const file of [...overlapMigrations, activeHouseholdMigration]) await db.exec(await readFile(new URL(file, dir), 'utf8'));
  assert.equal((await db.query('select mintea_release_version() as version')).rows[0].version, '20261221052000');

  await db.query('select * from public.apply_plaid_transaction_sync($1, $2, $3, $4, $5, $6, $7, $8)',
    [item, household, null, 'late-posting-cursor', new Date().toISOString(), '[]', JSON.stringify([{
      operation: 'added', plaid_transaction_id: 'late-posting', pending_transaction_id: 'late-hold',
      plaid_account_id: 'fixture-account', date: '2026-12-29', authorized_date: date, amount_cents: -4700,
      currency: 'CAD', original_description: 'HARDWARE   STORE', merchant_name: 'Bank merchant', is_pending: false,
    }]), []]);
  await asOwner(db);
  const [pair] = await readOverlaps(db);
  assert.equal(pair.evidence, 'authorization-date');
  const [extra, keep] = pair.entries;
  assert.deepEqual([extra.description, extra.source, extra.has_note, extra.tag_count, keep.source],
    ['Project supplies', 'other', true, 1, 'bank']);
  await assert.rejects(hideOverlap(db, extra, keep), /reviewable pair/);

  // Editing the row that would remain visible also invalidates the decision.
  await db.query("update transactions set notes = 'Bank entry note' where id = $1", [keep.id]);
  await assert.rejects(hideOverlap(db, keep, extra), /entries changed/);
  const [{ entries: [freshExtra, freshKeep] }] = await readOverlaps(db);
  const undo = await hideOverlap(db, freshKeep, freshExtra);
  assert.match(undo, /^[a-f\d-]{36}$/);
  assert.deepEqual(await readOverlaps(db), []);
  await assert.rejects(hideOverlap(db, freshKeep, freshExtra), /entries changed/);
  const { rows: entries } = await db.query(`
    select description, notes, plaid_transaction_id, is_hidden, deleted_at
    from transactions where id in ($1, $2) order by date`, [extra.id, keep.id]);
  assert.deepEqual(entries, [
    { description: 'Project supplies', notes: 'Keep this note', plaid_transaction_id: null, is_hidden: true, deleted_at: null },
    { description: freshKeep.description, notes: 'Bank entry note', plaid_transaction_id: 'late-posting', is_hidden: false, deleted_at: null },
  ]);
  assert.equal((await db.query('select count(*)::int as count from transaction_tags where transaction_id = $1', [extra.id])).rows[0].count, 1);
  assert.deepEqual((await applyV2(db, file)).exact_match_lines, [2]);
  await db.query('select public.undo_ledger_bulk_change($1)', [undo]);
  assert.equal((await readOverlaps(db)).length, 1);
}, { staged: true }));

test('overlap review handles manual and older statement rows and rejects repeats and other readers', () => withDb(async (db) => {
  await db.exec(`
    update profiles set household_id = '${household}' where id = '${other}';
    insert into transactions (id, household_id, account_id, date, amount_cents, description, currency, plaid_transaction_id)
      values
        ('${id(521)}', '${household}', '${account}', '${date}', -5100, 'Book shop', 'CAD', null),
        ('${id(522)}', '${household}', '${account}', '${date}', -5100, 'Book shop', 'CAD', null),
        ('${id(523)}', '${household}', '${account}', '${date}', -5200, 'Cafe repeated', 'CAD', null),
        ('${id(524)}', '${household}', '${account}', '${date}', -5200, 'Cafe repeated', 'CAD', null),
        ('${id(525)}', '${household}', '${account}', '2026-12-22', -5200, 'Cafe repeated', 'CAD', 'third-coffee'),
        ('${id(526)}', '${household}', '${account}', '${date}', -5300, 'Card payment', 'CAD', null),
        ('${id(527)}', '${household}', '${account}', '${date}', -5300, 'Card payment', 'CAD', 'generic-bank'),
        ('${id(528)}', '${household}', '${account}', '${date}', -5400, 'Two bank debits', 'CAD', 'first-bank'),
        ('${id(529)}', '${household}', '${account}', '${date}', -5400, 'Two bank debits', 'CAD', 'second-bank');
    insert into manual_transaction_requests (user_id, household_id, request_id, payload_hash, transaction_id)
      values ('${owner}', '${household}', 'test-manual-record', ''::bytea, '${id(521)}');
  `);
  await asOwner(db);
  const pairs = await readOverlaps(db);
  assert.equal(pairs.length, 1);
  const { evidence, entries: [manual, statement] } = pairs[0];
  assert.equal(evidence, 'same-date');
  assert.deepEqual([manual.source, statement.source], ['manual', 'other']);
  await assert.rejects(readOverlaps(db, privateAccount), /account is unavailable/);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [other]);
  await assert.rejects(readOverlaps(db), /account is unavailable/);
  await assert.rejects(hideOverlap(db, manual, statement), /account is unavailable/);

  await asOwner(db);
  await db.exec(`insert into transactions (household_id, account_id, date, amount_cents, description, currency)
    values ('${household}', '${account}', '${date}', -5100, 'Book shop', 'CAD')`);
  await assert.rejects(hideOverlap(db, manual, statement), /entries changed/);
  assert.deepEqual(await readOverlaps(db), []);
  await db.exec('reset role');
  await db.exec(`insert into auth.mfa_factors (user_id, status) values ('${owner}', 'verified')`);
  await asOwner(db);
  await assert.rejects(readOverlaps(db), /account is unavailable/);
  await assert.rejects(hideOverlap(db, manual, statement), /verify your authenticator/i);
}, { seedFamily: priorMember }));

test('a posting-date review finds earlier authorizations and rejects a competing purchase across the window', () => withDb(async (db) => {
  const extra = id(541);
  const bank = id(542);
  await db.exec(`
    insert into transactions (id, household_id, account_id, date, authorized_date, amount_cents, description, currency, plaid_transaction_id)
    values ('${extra}', '${household}', '${account}', '2026-12-03', null, -4800, 'Camera repair', 'CAD', null),
      ('${bank}', '${household}', '${account}', '${date}', '2026-12-03', -4800, 'Camera repair', 'CAD', 'late-camera-repair');
  `);
  await asOwner(db);
  const pairs = await readOverlaps(db);
  assert.equal(pairs.length, 1);
  assert.equal(pairs[0].evidence, 'authorization-date');
  const [keep, supplemental] = [pairs[0].entries[1], pairs[0].entries[0]];
  assert.deepEqual([keep.id, supplemental.id], [bank, extra]);

  const undo = await hideOverlap(db, keep, supplemental);
  assert.deepEqual(await readOverlaps(db), []);
  const undoOverlap = async () => (await db.query('select public.undo_ledger_bulk_change($1) as result', [undo])).rows[0].result;
  const undone = await undoOverlap();
  assert.deepEqual(undone.changed.map(({ id }) => id), [extra]);
  assert.deepEqual(await undoOverlap(), undone);
  const [restored] = await readOverlaps(db);
  await db.exec(`insert into transactions (household_id, account_id, date, amount_cents, description, currency)
    values ('${household}', '${account}', '${date}', -4800, 'Camera repair', 'CAD')`);
  assert.deepEqual(await readOverlaps(db), []);
  await assert.rejects(hideOverlap(db, restored.entries[1], restored.entries[0]), /no longer form a reviewable pair/);

  await db.exec(`insert into transactions (household_id, account_id, date, amount_cents, description, currency, plaid_transaction_id)
    values ('${household}', '${account}', '2026-12-21', -4900, 'Shoe repair', 'CAD', null),
      ('${household}', '${account}', '2026-12-28', -4900, 'Shoe repair', 'CAD', 'late-shoe-repair'),
      ('${household}', '${account}', '2027-01-03', -4900, 'Shoe repair', 'CAD', null)`);
  assert.deepEqual(await readOverlaps(db), [], 'an out-of-range competitor can still make an in-range pair ambiguous');
}));

const statementDestination = id(970);
const statementAccount = {
  name: 'Manual statement account', owner_user_id: owner, household_id: household, visibility: 'private',
  type: 'depository', is_manual: true, plaid_item_id: null, plaid_account_id: null,
};

async function setupBankStatementAccount(db) {
  await db.query(`insert into accounts(id,household_id,owner_user_id,name,type,currency,visibility,is_manual)
    values ($1,$2,$3,$4,'depository','CAD','private',true)`,
  [statementDestination, household, owner, statementAccount.name]);
}

async function applyBankStatement(db, data, {
  requestId = id(971), reader = owner, target = statementDestination, destination = statementAccount,
  format = 'simplefin', currency = 'CAD', approved = null, possible = null, overrides = null, pending = null,
  previousRequestId = null, wallet = false,
} = {}) {
  const rpc = wallet ? 'import_reviewed_apple_card' : 'import_reviewed_bank_statement';
  return (await db.query(`select * from public.${rpc}(
    $1,$2,$3::jsonb,$4,$5,$6,$7::jsonb,$8::integer[],$9::integer[],$10::integer[],$11::integer[],$12::uuid)`,
  [target, currency, JSON.stringify(data), format, reader, requestId, JSON.stringify(destination),
    approved, possible, overrides, pending, previousRequestId])).rows[0];
}

test('ordinary CSV reviews adjacent dates across a month boundary before saving either approval path', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const choice = await setupCsvCategories(db);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,original_description,currency)
    values ($1,$2,'2027-01-01',-1250,'My grocery label','NORTHSIDE-GROCERY #204','CAD'),
      ($1,$2,'2026-12-30',-1725,'Acme Market','Old memo','CAD'),
      ($1,$2,'2026-12-30',-3300,'Exact posting',null,'CAD'),
      ($1,$2,'2026-12-30',-4400,'Same-day posting',null,'CAD')`, [household, statementDestination]);
  const on = (line, cents, description, date = '2026-12-31') => ({ ...statementRow(line, cents, description), date });
  const data = [
    { ...on(2, -1250, 'Imported grocery label'), original_description: 'Northside Grocery #204' },
    { ...on(3, -1250, 'Imported grocery label'), original_description: 'Northside Grocery #204' },
    { ...on(4, -1725, 'ACME-MARKET'), original_description: 'New memo' },
    on(5, -3300, 'Exact posting'),
    on(6, -3300, 'Exact posting', '2026-12-30'),
    on(7, -4400, 'Same-day posting'),
    on(8, -4400, 'Changed label', '2026-12-30'),
  ];
  const target = { target: statementDestination };
  await asOwner(db);
  const original = await applyV3(db, data, target);
  assert.deepEqual(original.new_lines, [2, 3, 4, 5, 7]);
  assert.deepEqual(original.exact_match_lines, [6]);
  assert.deepEqual(original.possible_match_lines, [8]);
  const bankTarget = { format: 'qfx' };
  const originalStatement = await applyBankStatement(db, data, bankTarget);

  await db.exec('reset role');
  await db.exec(await readFile(new URL(adjacentCsvMigration, dir), 'utf8'));
  await asOwner(db);
  const preview = await applyV3(db, data, target);
  assert.deepEqual(preview.new_lines, [3, 5, 7]);
  assert.deepEqual(preview.exact_match_lines, [6]);
  assert.deepEqual(preview.possible_match_lines, [2, 4, 8]);
  assert.deepEqual(await applyBankStatement(db, data, bankTarget), originalStatement);

  const outdated = { approved: original.new_lines, possible: original.possible_match_lines, overrides: [], pending: [] };
  assert.deepEqual(await applyV3(db, data, { ...target, ...outdated }), { ...preview, preview_changed: true });
  const assignments = [{ line: 3, ...choice }];
  const categorized = { ...target, data, destination: {
    name: statementAccount.name, owner_user_id: owner, household_id: household, visibility: 'private', type: 'depository',
  } };
  assert.deepEqual(await applyV4(db, assignments, { ...categorized, lines: outdated }), { ...preview, preview_changed: true });

  const approved = { approved: [2, 3, 5, 7], possible: [2, 4, 8], pending: [], overrides: [2] };
  assert.deepEqual(await applyV4(db, assignments, { ...categorized, lines: approved }), { ...preview, inserted_count: 4 });
  const retry = await applyV3(db, data, { ...target, ...approved });
  assert.equal(retry.preview_changed, true);
  assert.equal(retry.inserted_count, 0);
  assert.deepEqual(retry.exact_match_lines, [2, 3, 5, 6, 7]);
  assert.deepEqual((await db.query(`select category_id, category_overridden from transactions
    where account_id = $1 and date = '2026-12-31' and original_description = 'Northside Grocery #204'
    order by category_overridden`, [statementDestination])).rows, [
    { category_id: null, category_overridden: false },
    { category_id: categoryId, category_overridden: true },
  ]);
}, { beforeAdjacentCsv: true }));

test('adjacent CSV keeps exact matches and reallocates equivalent postings to cover distinct file rows', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const [coffee, books] = [id(984), id(985)];
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,original_description,currency)
    values ($1,$3,$4,'2026-12-20',-2400,'Coffee Shop','POS','CAD'),
      ($2,$3,$4,'2026-12-20',-2400,'Bookstore','POS','CAD')`, [coffee, books, household, statementDestination]);
  await asOwner(db);
  const file = [
    { ...statementRow(2, -2400, 'Bookstore'), original_description: 'POS' },
    { ...statementRow(3, -2400, 'Coffee Shop'), date: '2026-12-21', original_description: 'Card purchase' },
    { ...statementRow(4, -2400, 'Coffee Shop'), date: '2026-12-21', original_description: 'Card purchase' },
  ];
  const target = { target: statementDestination };
  const preview = await applyV3(db, file, target);
  assert.deepEqual(preview.exact_match_lines, [2]);
  assert.deepEqual(preview.possible_match_lines, [3]);
  assert.deepEqual(preview.new_lines, [4]);
  assert.deepEqual(await applyV3(db, file, { ...target, approved: [3, 4], possible: [], overrides: [], pending: [] }),
    { ...preview, preview_changed: true });

  await db.exec('reset role');
  await db.query('delete from transactions where id = $1', [books]);
  await asOwner(db);
  const onePosting = await applyV3(db, file, target);
  assert.deepEqual(onePosting.exact_match_lines, [2]);
  assert.deepEqual(onePosting.possible_match_lines, []);
  assert.deepEqual(onePosting.new_lines, [3, 4]);
}));

test('CSV override evidence rejects a replacement posting on both save paths and permits exact retries', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const choice = await setupCsvCategories(db);
  const target = { target: statementDestination };
  const add = (posting, when, cents, description) => db.query(`insert into transactions
    (id, household_id, account_id, date, amount_cents, description, currency) values ($1,$2,$3,$4,$5,$6,'CAD')`,
  [posting, household, statementDestination, when, cents, description]);
  for (const [index, categorized] of [false, true].entries()) {
    const [first, replacement, unchecked, unrelated] = Array.from({ length: 4 }, (_, offset) => id(700 + index * 4 + offset));
    const cents = -2400 - index * 10;
    await db.exec('reset role');
    await add(first, '2026-12-20', cents, 'Coffee Shop');
    await add(unchecked, '2026-12-20', cents - 1, 'Lunch');
    const file = [
      { ...statementRow(2, cents, 'Coffee Shop'), date: '2026-12-21' },
      { ...statementRow(3, cents - 2, 'Another purchase'), date: '2026-12-21' },
      { ...statementRow(4, cents - 1, 'Lunch'), date: '2026-12-21' },
    ];
    await asOwner(db);
    const { possible_match_evidence: originalEvidence, ...preview } = await applyV5(db, file, target);
    assert.deepEqual(preview, await applyV3(db, file, target));
    assert.deepEqual(preview.possible_match_lines, [2, 4]);
    assert.deepEqual(Object.keys(originalEvidence), ['2', '4']);
    assert.match(originalEvidence[2], /^[a-f0-9]{64}$/);
    assert.doesNotMatch(JSON.stringify(originalEvidence), /Coffee|65000000-/);
    const categoryReview = categorized ? { assignments: [{ line: 2, ...choice }], destination: {
      name: statementAccount.name, owner_user_id: owner, household_id: household, visibility: 'private', type: 'depository',
    } } : null;
    const approval = { ...target, approved: [2, 3], possible: [2, 4], pending: [], overrides: [2], categoryReview };
    assert.equal((await applyV5(db, file, approval)).inserted_count, 0);

    await db.exec('reset role');
    await db.query('update transactions set deleted_at = now() where id = $1', [first]);
    await add(replacement, '2026-12-22', cents, 'Coffee Shop');
    await asOwner(db);
    const stale = await applyV5(db, file, { ...approval, evidence: { 2: originalEvidence[2] } });
    assert.deepEqual(stale.possible_match_lines, [2, 4]);
    assert.deepEqual(stale.new_lines, [3]);
    assert.equal(stale.preview_changed, true);
    assert.equal(stale.inserted_count, 0);
    assert.notEqual(stale.possible_match_evidence[2], originalEvidence[2]);
    assert.equal(stale.possible_match_evidence[4], originalEvidence[4]);
    assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1 and date = $2 and amount_cents = $3',
      [statementDestination, '2026-12-21', cents])).rows[0].count, 0);

    await db.exec('reset role');
    await db.query("update transactions set date = '2026-12-22' where id = $1", [unchecked]);
    await add(unrelated, '2026-12-22', cents, 'Another payee');
    await db.query("update transactions set notes = 'Reviewed separately' where id = $1", [replacement]);
    await asOwner(db);
    const latest = await applyV5(db, file, target);
    assert.equal(latest.possible_match_evidence[2], stale.possible_match_evidence[2]);
    assert.notEqual(latest.possible_match_evidence[4], stale.possible_match_evidence[4]);
    const reviewed = { ...approval, evidence: { 2: stale.possible_match_evidence[2] } };
    const saved = await applyV5(db, file, reviewed);
    assert.equal(saved.preview_changed, false);
    assert.equal(saved.inserted_count, 2);
    assert.deepEqual((await db.query('select category_id, category_overridden from transactions where account_id = $1 and date = $2 and amount_cents = $3',
      [statementDestination, '2026-12-21', cents])).rows, [{ category_id: categorized ? categoryId : null, category_overridden: categorized }]);
    const retry = await applyV5(db, file, reviewed);
    assert.equal(retry.inserted_count, 0);
    assert.equal(retry.preview_changed, true);
    assert.deepEqual(retry.exact_match_lines, [2, 3]);
  }
  await assert.rejects(applyV5(db, [statementRow(2, -1000, 'Private')], { target: privateAccount, currency: 'USD' }),
    /destination account not found/i);
}));

test('CSV override evidence refreshes after ordinary owner edits add or remove a match', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const [original, candidate] = [id(719), id(720)];
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description, currency)
    values ($1,$3,$4,'2026-12-20',-2410,'Coffee Shop','CAD'), ($2,$3,$4,'2026-12-22',-2411,'Coffee Shop','CAD')`,
  [original, candidate, household, statementDestination]);
  await asOwner(db);
  await db.query("select set_config('request.path', '/transactions', false), set_config('request.headers', $1, false)",
    [JSON.stringify({ 'x-client-info': 'mintea/ledger-v2' })]);

  const target = { target: statementDestination };
  const file = [{ ...statementRow(2, -2410, 'Coffee Shop'), date: '2026-12-21' }];
  const opening = await applyV5(db, file, target);
  assert.deepEqual(opening.possible_match_lines, [2]);
  const approved = { ...target, approved: [2], possible: [2], pending: [], overrides: [2],
    evidence: { 2: opening.possible_match_evidence[2] } };
  assert.equal((await db.query('update transactions set amount_cents = -2410 where id = $1', [candidate])).affectedRows, 1);
  const rejected = await applyV5(db, file, approved);
  assert.equal(rejected.preview_changed, true);
  assert.equal(rejected.inserted_count, 0);
  assert.deepEqual(rejected.possible_match_lines, [2]);
  assert.notEqual(rejected.possible_match_evidence[2], opening.possible_match_evidence[2]);

  assert.equal((await db.query("update transactions set date = '2026-12-17' where id = any($1::uuid[])",
    [[original, candidate]])).affectedRows, 2);
  const newPreview = { new_lines: [2], exact_match_lines: [], possible_match_lines: [], pending_match_lines: [],
    pending_match_deadlines: {}, inserted_count: 0, preview_changed: false, possible_match_evidence: {} };
  assert.deepEqual(await applyV5(db, file, target), newPreview);
  assert.deepEqual(await applyV5(db, file, approved), { ...newPreview, preview_changed: true });
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1', [statementDestination])).rows[0].count, 2);
}));

test('CSV override evidence covers same-day amounts and bank authorization dates', () => withDb(async (db) => {
  await db.query(`insert into transactions (household_id,account_id,date,authorized_date,amount_cents,description,currency,plaid_transaction_id)
    values ($1,$2,'2026-12-23','2026-12-20',-475,'Coffee shop','CAD','synthetic-authorization')`, [household, account]);
  await asOwner(db);
  const file = [statementRow(2, -475, 'Coffee shop'), statementRow(3, -700, 'Statement label')];
  const preview = await applyV5(db, file);
  assert.deepEqual(preview.possible_match_lines, [2, 3]);
  assert.deepEqual(Object.keys(preview.possible_match_evidence), ['2', '3']);
  await db.exec('reset role');
  await db.exec("update transactions set date = '2026-12-24' where plaid_transaction_id = 'synthetic-authorization'");
  await asOwner(db);
  const stale = await applyV5(db, file, { approved: [2], possible: [2, 3], pending: [], overrides: [2],
    evidence: { 2: preview.possible_match_evidence[2] } });
  assert.deepEqual(stale.possible_match_lines, [2, 3]);
  assert.equal(stale.inserted_count, 0);
  assert.equal(stale.preview_changed, true);
  assert.notEqual(stale.possible_match_evidence[2], preview.possible_match_evidence[2]);
  assert.equal(stale.possible_match_evidence[3], preview.possible_match_evidence[3]);
}));

test('adjacent CSV assigns each nearby posting once and rechecks an override when the posting changes', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const [earlier, later, peerAccount] = [id(975), id(976), id(977)];
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,currency)
    values ($1,$3,$4,'2026-12-20',-4400,'City Market','CAD'),
      ($2,$3,$4,'2026-12-22',-4400,'City Market','CAD'),
      ($5,$3,$4,'2026-12-20',-5100,'CAD only','USD'),
      ($6,$3,$4,'2026-12-20',5900,'Credit','CAD'),
      ($7,$3,$8,'2026-12-20',-6200,'Shared manual','CAD'),
      ($9,$10,$11,'2026-12-20',-7300,'Other household','USD'),
      ($12,$3,$4,'2026-12-20',-9500,'Nearby Shop','CAD'),
      ($13,$3,$4,'2026-12-20',-9500,'Another shop','CAD')`,
    [earlier, later, household, statementDestination, id(978), id(979), id(980), peerAccount,
      id(981), otherHousehold, privateAccount, id(982), id(983)]);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency,is_pending,deleted_at)
    values ($1,$2,'2026-12-20',-6400,'Pending','CAD',true,null),
      ($1,$2,'2026-12-20',-6500,'Deleted','CAD',false,now())`, [household, statementDestination]);
  await asOwner(db);
  const data = [
    { ...statementRow(2, -4400, 'City-Market'), date: '2026-12-21' },
    { ...statementRow(3, -4400, 'City Market'), date: '2026-12-19' },
    { ...statementRow(40000, -4400, 'City Market'), date: '2026-12-19' },
    { ...statementRow(5, -5100, 'CAD only'), date: '2026-12-19' },
    { ...statementRow(6, -5900, 'Credit'), date: '2026-12-19' },
    { ...statementRow(7, -6200, 'Shared manual'), date: '2026-12-19' },
    { ...statementRow(8, -6400, 'Pending'), date: '2026-12-19' },
    { ...statementRow(9, -6500, 'Deleted'), date: '2026-12-19' },
    { ...statementRow(10, -4400, 'City Market'), date: '2026-12-18' },
    { ...statementRow(11, -4400, 'Other Market'), date: '2026-12-19' },
    { ...statementRow(12, -9500, 'Nearby Shop'), date: '2026-12-21' },
    statementRow(13, -9500, 'Same-day amount'),
  ];
  const target = { target: statementDestination };
  const preview = await applyV3(db, data, target);
  assert.deepEqual(preview.possible_match_lines, [2, 3, 12, 13]);
  assert.deepEqual(preview.new_lines, [5, 6, 7, 8, 9, 10, 11, 40000]);
  assert.deepEqual((await applyV3(db, [data[5]], { target: peerAccount })).new_lines, [7]);
  await assert.rejects(applyV3(db, data, { target: privateAccount, currency: 'USD' }), /destination account not found/i);

  const reviewed = { ...target, approved: [3, ...preview.new_lines], possible: [2, 3, 12, 13], overrides: [3], pending: [] };
  await db.exec('reset role');
  await db.query("update transactions set date = '2026-12-25' where id = $1", [earlier]);
  await asOwner(db);
  const changed = await applyV3(db, data, reviewed);
  assert.equal(changed.preview_changed, true);
  assert.equal(changed.inserted_count, 0);
  assert.deepEqual(changed.possible_match_lines, [2, 12, 13]);

  const included = { ...target, approved: [2, 3, ...preview.new_lines], possible: [2, 12, 13], overrides: [2], pending: [] };
  assert.equal((await applyV3(db, data, included)).inserted_count, included.approved.length);
  assert.equal((await applyV3(db, data, included)).inserted_count, 0);
  assert.deepEqual((await applyV3(db, data, target)).exact_match_lines, included.approved);
}, { seedFamily: db => db.query(`insert into accounts(id,household_id,owner_user_id,name,type,currency,visibility,is_manual)
  values ($1,$2,$3,'Shared manual account','depository','CAD','family',true)`, [id(977), household, other]) }));

test('adjacent-day statements flag punctuation variants without merging unrelated payees or references', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,original_description,currency)
    values ($1,$2,'2026-12-21',-1250,'Acme Market',null,'CAD'),
      ($1,$2,'2026-12-21',-1725,'My grocery label','NORTHSIDE-GROCERY #204','CAD'),
      ($1,$2,'2026-12-21',-3800,'!?!',null,'CAD'),
      ($1,$2,'2026-12-21',-4250,'#1234',null,'CAD'),
      ($1,$2,'2026-12-21',-4900,'---',null,'CAD'),
      ($1,$2,'2026-12-21',3400,'Depot Market',null,'CAD'),
      ($1,$2,'2026-12-21',-5200,'Baker Shop',null,'USD'),
      ($1,$2,'2026-12-22',-1900,'Far Shop',null,'CAD'),
      ($1,$3,'2026-12-21',-5300,'Other Account Market',null,'CAD')`, [household, statementDestination, account]);
  const data = [
    statementRow(2, -1250, 'ACME-MARKET'),
    statementRow(3, -1250, 'Acme Pharmacy'),
    { ...statementRow(4, -1725, 'Imported grocery label'), original_description: 'Northside Grocery #204' },
    { ...statementRow(5, -1725, 'Imported grocery label'), original_description: 'Northside Grocery #205' },
    statementRow(6, -3800, '?!!'),
    statementRow(7, -4250, '1234'),
    statementRow(8, -4900, '---'),
    statementRow(9, -3400, 'Depot-Market'),
    statementRow(10, -5200, 'Baker-Shop'),
    statementRow(11, -1900, 'Far-Shop'),
    statementRow(12, -5300, 'Other-Account Market'),
  ];
  await asOwner(db);
  const preview = await applyBankStatement(db, data);
  assert.deepEqual(preview.possible_match_lines, [2, 4, 8]);
  assert.deepEqual(preview.new_lines, [3, 5, 6, 7, 9, 10, 11, 12]);
  assert.deepEqual(preview.exact_match_lines, []);
  assert.equal(preview.inserted_count, 0);
}, { beforeSimplefinReceipts: true }));

test('same-day statement matches use the payee before the order of equal-amount rows', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await asOwner(db);
  const original = { ...statementRow(2, -500, 'Coffee'), original_description: 'Coffee · Card payment' };
  const other = [
    statementRow(3, -625, 'Acme-Market'),
    statementRow(4, -750, 'Unrecognized bank label'),
  ];
  const initial = await applyBankStatement(db, [original, ...other], {
    format: 'ofx', approved: [2, 3, 4], possible: [], overrides: [], pending: [],
  });
  assert.equal(initial.inserted_count, 3);

  const request = { requestId: id(981) };
  const data = [
    statementRow(2, -500, 'Bakery'),
    statementRow(3, -500, 'Coffee'),
    statementRow(4, -500, 'Coffee'),
    statementRow(5, -625, 'Corner shop'),
    statementRow(6, -625, 'ACME MARKET'),
    statementRow(7, -750, 'Different statement label'),
  ];
  const preview = await applyBankStatement(db, data, request);
  assert.deepEqual(preview.possible_match_lines, [3, 6, 7]);
  assert.deepEqual(preview.new_lines, [2, 4, 5]);
  assert.deepEqual(preview.exact_match_lines, []);

  const approval = { ...request, approved: [2, 4, 5], possible: [3, 6, 7], overrides: [], pending: [] };
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 3);
  const recovered = await applyBankStatement(db, data, request);
  assert.equal(recovered.statement_saved, true);
  assert.deepEqual(recovered.exact_match_lines, [2, 4, 5]);
  assert.deepEqual(recovered.possible_match_lines, [3, 6, 7]);
  assert.deepEqual(recovered.new_lines, []);
}, { beforeSimplefinReceipts: true }));

test('manual statements review adjacent-day duplicates and same-day lookalikes, with exact Mintea request recovery', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,original_description,currency)
    values ($1,$4,$5,'2026-12-21',-2000,'Market','Market · original memo','CAD'),
      ($2,$4,$5,$6,-3000,'Coffee','Coffee','CAD'), ($3,$4,$5,'2026-12-19',2500,'Shop','Shop','CAD')`,
  [id(973), id(974), id(975), household, statementDestination, date]);
  const data = [statementRow(2, -2000, 'Market'), statementRow(3, -3000, 'Coffee'), statementRow(4, -2500, 'Shop')];
  await asOwner(db);
  const review = await applyBankStatement(db, data);
  assert.equal(review.statement_saved, false);
  assert.deepEqual(review.new_lines, [4]);
  assert.deepEqual(review.exact_match_lines, []);
  assert.deepEqual(review.possible_match_lines, [2, 3]);
  const approval = { approved: [3, 4], possible: [2, 3], overrides: [3], pending: [] };
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 2);
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 2);
  const recovered = await applyBankStatement(db, data);
  assert.equal(recovered.statement_saved, true);
  assert.deepEqual(recovered.exact_match_lines, [3, 4]);
  assert.deepEqual(recovered.new_lines, []);
  assert.deepEqual(recovered.possible_match_lines, [2]);
  assert.equal(recovered.inserted_count, 0);
  await assert.rejects(applyBankStatement(db, data, { ...approval, approved: [2, 3, 4], overrides: [2, 3] }), { code: '40001' });
  const fresh = await applyBankStatement(db, data, { requestId: id(972) });
  assert.deepEqual(fresh.new_lines, []);
  assert.deepEqual(fresh.possible_match_lines, [2, 3, 4]);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id=$1', [statementDestination])).rows[0].count, 5);
  const next = { previousRequestId: id(971), requestId: id(978) };
  const continuation = await applyBankStatement(db, data, next);
  assert.equal(continuation.statement_saved, false);
  assert.deepEqual(continuation.exact_match_lines, [3, 4]);
  assert.deepEqual(continuation.possible_match_lines, [2]);
  assert.equal((await applyBankStatement(db, data, {
    ...next, approved: [2, 3], possible: [2, 3], overrides: [2, 3], pending: [],
  })).preview_changed, true);
  const remaining = { ...next, approved: [2], possible: [2], overrides: [2], pending: [] };
  const saved = await applyBankStatement(db, data, remaining);
  assert.equal(saved.statement_saved, true);
  assert.equal(saved.inserted_count, 1);
  assert.equal((await applyBankStatement(db, data, remaining)).inserted_count, 1);
  const checked = await applyBankStatement(db, data, next);
  assert.equal(checked.statement_saved, true);
  assert.equal(checked.inserted_count, 0);
  assert.deepEqual(checked.exact_match_lines, [2, 3, 4]);
  assert.deepEqual(checked.possible_match_lines, []);
  assert.deepEqual(checked.new_lines, []);
  await assert.rejects(applyBankStatement(db, data, { ...remaining, requestId: id(979) }), { code: '40001' });
  await assert.rejects(applyBankStatement(db, data, { ...next, previousRequestId: null }), { code: '40001' });
  const later = { previousRequestId: next.requestId, requestId: id(980) };
  await assert.rejects(applyBankStatement(db, data.slice(1), later), { code: '40001' });
  await assert.rejects(applyBankStatement(db, data, { ...later, previousRequestId: id(908) }), { code: '40001' });
  await assert.rejects(applyBankStatement(db, data, { ...later, format: 'ofx' }), { code: '40001' });
  assert.deepEqual((await applyBankStatement(db, data, later)).exact_match_lines, [2, 3, 4]);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id=$1', [statementDestination])).rows[0].count, 6);
  await db.exec('reset role');
  const receipts = await db.query(`select count(*)::int as total, sum(cardinality(inserted_lines))::int as lines
    from mintea_statement_import.receipts where account_id=$1`, [statementDestination]);
  assert.deepEqual(receipts.rows, [{ total: 2, lines: 3 }]);
  await db.query('delete from transactions where account_id=$1', [statementDestination]);
  await db.query('delete from accounts where id=$1', [statementDestination]);
  assert.deepEqual((await db.query('select request_id from mintea_statement_import.receipts')).rows, []);
}, { beforeSimplefinReceipts: true }));

test('an earlier bank statement review cannot approve a changed audience, reader or linked state', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const data = [statementRow(2, -900, 'Private preview fixture')];
  const approval = { approved: [2], possible: [], overrides: [], pending: [] };
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, data)).new_lines, [2]);
  await db.exec('reset role');
  await db.query("update accounts set visibility='family' where id=$1", [statementDestination]);
  await asOwner(db);
  await assert.rejects(applyBankStatement(db, data, approval), { code: '40001' });
  await assert.rejects(applyBankStatement(db, data, { ...approval, reader: other }), { code: '42501' });
  await db.exec('reset role');
  await db.query("update accounts set visibility='private', is_manual=false, plaid_item_id=$2, plaid_account_id='linked-fixture' where id=$1",
    [statementDestination, item]);
  await asOwner(db);
  await assert.rejects(applyBankStatement(db, data, approval), { code: '40001' });
  await assert.rejects(applyBankStatement(db, data, { ...approval, destination: {
    ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'linked-fixture',
  } }), { code: '42501' });
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id=$1', [statementDestination])).rows[0].count, 0);
  await db.exec('reset role');
  assert.equal((await db.query('select count(*)::int as count from mintea_statement_import.receipts')).rows[0].count, 0);
}, { beforeSimplefinReceipts: true }));

test('CAMT requires an authenticated reviewed depository account in the statement currency', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const data = [statementRow(2, -2100, 'Transit pass')];
  const input = { format: 'camt' };
  const approval = { ...input, approved: [2], possible: [], overrides: [], pending: [] };

  for (const role of ['anon', 'service_role']) {
    await db.exec(`set role ${role}`);
    await assert.rejects(applyBankStatement(db, data, input), /permission denied for function import_reviewed_bank_statement/);
    await db.exec('reset role');
  }
  await asOwner(db);
  for (const format of [null, 'CAMT', 'camt.053']) {
    await assert.rejects(applyBankStatement(db, data, { ...approval, format }), { code: '42501' });
  }
  await assert.rejects(applyBankStatement(db, data, { ...approval, currency: 'USD' }), /account currency changed/i);
  await assert.rejects(applyBankStatement(db, [{ ...data[0], amount_cents: -2100.5 }], approval), /whole-cent amounts/i);
  assert.deepEqual((await applyBankStatement(db, data, input)).new_lines, [2]);

  await db.exec('reset role');
  await db.query("update accounts set type='credit', is_asset=false where id=$1", [statementDestination]);
  await asOwner(db);
  await assert.rejects(applyBankStatement(db, data, approval), /destination account changed/i);
  const credit = { ...statementAccount, type: 'credit' };
  await assert.rejects(applyBankStatement(db, data, { ...input, destination: credit }), /choose a depository account/i);
  await assert.rejects(applyBankStatement(db, data, { ...approval, destination: credit }), { code: '42501' });
  assert.deepEqual((await applyBankStatement(db, data, { format: 'qfx', destination: credit })).new_lines, [2]);

  await db.exec('reset role');
  await db.query("update accounts set type='depository', is_asset=true, is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  await asOwner(db);
  const connected = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  await assert.rejects(applyBankStatement(db, data, approval), /destination account changed/i);
  assert.deepEqual((await applyBankStatement(db, data, { ...input, destination: connected })).new_lines, [2]);
  await assert.rejects(applyBankStatement(db, data, { format: 'simplefin', destination: connected }), { code: '42501' });
  assert.deepEqual((await db.query('select id from transactions where account_id=$1', [statementDestination])).rows, []);
  assert.deepEqual((await db.query('select request_id from mintea_statement_import.receipts')).rows, []);
}));

test('the grouped matcher preserves CSV decisions and earlier approvals across a statement upgrade', () => withDb(async db => {
  // Some postings can cover an earlier authorization date. Leave enough
  // identical ledger entries to cover both dates and a same-amount extra.
  await db.query(`insert into transactions
    (id, household_id, account_id, date, amount_cents, description, original_description, currency, plaid_transaction_id, authorized_date)
    select gen_random_uuid(), $1, $2, '2026-12-22', -7600, 'Willow', 'Willow   ceramics', 'CAD',
      'willow-' || n, case when n <= 111 then date '2026-12-19' end from generate_series(1,221) n`,
    [household, account]);
  const purchases = Array.from({ length: 228 }, (_, i) => ({
    ...statementRow(40 + i * 3, -7600, 'Willow'), date: i < 110 ? '2026-12-22' : '2026-12-19',
    original_description: ' WILLOW ceramics ',
  }));
  const input = [...rows, ...purchases, statementRow(740, 7600, 'Willow')];
  await asOwner(db);
  const before = await applyV3(db, input);
  assert.ok(before.exact_match_lines.includes(40));
  assert.equal(before.possible_match_lines.filter(line => line >= 40).length, 111);
  assert.deepEqual(before.new_lines.filter(line => line >= 40), [...purchases.slice(221).map(row => row.line), 740]);
  await db.exec('reset role');
  await db.exec(await readFile(new URL(camtMigration, dir), 'utf8'));
  await asOwner(db);
  assert.deepEqual(await applyV3(db, input.toReversed()), before);
  const saved = await applyV3(db, input, { approved: before.new_lines, possible: before.possible_match_lines,
    overrides: [], pending: before.pending_match_lines });
  assert.equal(saved.preview_changed, false);
  assert.equal(saved.inserted_count, before.new_lines.length);
  const repeat = await applyV3(db, input);
  assert.deepEqual(repeat.new_lines, []);
  assert.deepEqual(repeat.pending_match_lines, before.pending_match_lines);
}, { beforeCamt: true }));

test('CAMT and older formats keep distinct receipts and share posted overlap review across an upgrade', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const oldData = [statementRow(2, -2100, 'Transit pass')];
  const oldRequest = { format: 'ofx', requestId: id(971) };
  const oldApproval = { ...oldRequest, approved: [2], possible: [], overrides: [], pending: [] };
  await asOwner(db);
  assert.equal((await applyBankStatement(db, oldData, oldApproval)).inserted_count, 1);
  await assert.rejects(applyBankStatement(db, oldData, { format: 'camt' }), { code: '42501' });

  await db.exec('reset role');
  await db.exec(await readFile(new URL(camtMigration, dir), 'utf8'));
  assert.equal((await db.query('select mintea_release_version() as version')).rows[0].version, '20261225080000');
  await asOwner(db);
  assert.equal((await applyBankStatement(db, oldData, oldApproval)).inserted_count, 1);
  assert.equal((await applyBankStatement(db, oldData, oldRequest)).statement_saved, true);
  await assert.rejects(applyBankStatement(db, oldData, { ...oldRequest, format: 'camt' }), /request has already been used/i);
  await assert.rejects(applyBankStatement(db, oldData, {
    format: 'camt', requestId: id(972), previousRequestId: oldRequest.requestId,
  }), /statement review changed/i);

  const data = [...oldData, statementRow(3, -3200, 'Market')];
  const input = { format: 'camt', requestId: id(972) };
  const preview = await applyBankStatement(db, data, input);
  assert.deepEqual(preview.new_lines, [3]);
  assert.deepEqual(preview.possible_match_lines, [2]);
  assert.equal(preview.statement_saved, false);
  const approval = { ...input, approved: [3], possible: [2], overrides: [], pending: [] };
  const saved = await applyBankStatement(db, data, approval);
  assert.equal(saved.statement_saved, true);
  assert.equal(saved.inserted_count, 1);
  const retry = await applyBankStatement(db, data, approval);
  assert.equal(retry.statement_saved, true);
  assert.equal(retry.inserted_count, 1);
  assert.equal(retry.preview_changed, false);
  assert.deepEqual(retry.exact_match_lines, [3]);
  const checked = await applyBankStatement(db, data, input);
  assert.equal(checked.statement_saved, true);
  assert.equal(checked.inserted_count, 0);
  assert.deepEqual(checked.exact_match_lines, [3]);
  await assert.rejects(applyBankStatement(db, data, { ...approval, approved: [2, 3], overrides: [2] }), { code: '40001' });
  await assert.rejects(applyBankStatement(db, data.slice(1), input), { code: '40001' });

  const next = { format: 'camt', requestId: id(973), previousRequestId: input.requestId };
  assert.deepEqual((await applyBankStatement(db, data, next)).exact_match_lines, [3]);
  for (const format of ['ofx', 'qfx', 'simplefin']) {
    await assert.rejects(applyBankStatement(db, data, { ...input, format }), /request has already been used/i);
    await assert.rejects(applyBankStatement(db, data, { ...next, format }), /statement review changed/i);
    const independent = await applyBankStatement(db, data, { requestId: id(974), format });
    assert.equal(independent.statement_saved, false);
    assert.deepEqual(independent.possible_match_lines, [2, 3]);
  }
  assert.deepEqual((await db.query('select description from transactions where account_id=$1 order by description', [statementDestination])).rows,
    [{ description: 'Market' }, { description: 'Transit pass' }]);
  assert.deepEqual((await db.query('select request_id, inserted_lines from mintea_statement_import.receipts order by request_id')).rows,
    [{ request_id: oldRequest.requestId, inserted_lines: [2] }, { request_id: input.requestId, inserted_lines: [3] }]);
}, { beforeCamt: true }));

test('linked CAMT allocates each posting once and rechecks overlaps at commit', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query("update accounts set is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  const destination = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  const input = { format: 'camt', destination };
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency,is_pending,plaid_transaction_id,authorized_date)
    values ($1,$2,'2026-12-19',-1500,'Stationery Shop','CAD',false,'adjacent',null),
      ($1,$2,'2026-12-19',-1800,'Book Shop','CAD',false,'near-hold',null),
      ($1,$2,'2026-12-20',-1800,'Book Shop','CAD',true,'hold',null),
      ($1,$2,'2026-12-20',-2300,'Garden Shop','CAD',false,'same-day',null),
      ($1,$2,'2026-12-20',-610,'Station Kiosk','CAD',false,'posted-kiosk',null),
      ($1,$2,'2026-12-20',-610,'Station Kiosk','CAD',true,'pending-kiosk',null),
      ($1,$2,'2026-12-22',-900,'Library Hall','CAD',false,'authorization','2026-12-20'),
      ($1,$3,'2026-12-19',-4400,'Other Account Shop','CAD',false,'other-account',null)`,
    [household, statementDestination, account]);
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,currency,has_splits,plaid_transaction_id)
    values ($1,$2,$3,'2026-12-19',-2000,'Food and Drink','CAD',true,'split-root')`, [id(990), household, statementDestination]);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency,parent_id)
    values ($1,$2,'2026-12-19',-700,'Break Room','CAD',$3)`, [household, statementDestination, id(990)]);
  const data = [
    statementRow(2, -1500, 'STATIONERY-SHOP'),
    statementRow(3, -1800, 'Book Shop'),
    statementRow(4, -2300, 'Garden Shop'),
    statementRow(5, 1500, 'Stationery Shop'),
    statementRow(6, -1500, 'Different Shop'),
    statementRow(7, -4400, 'Other Account Shop'),
    statementRow(8, -4500, 'Late Coffee Shop'),
    statementRow(9, -1500, 'Stationery Shop'),
    { ...statementRow(10, -2300, 'Garden Shop'), date: '2026-12-21' },
    statementRow(11, -900, 'Library Hall'),
    { ...statementRow(12, -900, 'Library Hall'), date: '2026-12-21' },
    statementRow(13, -700, 'Break Room'),
    statementRow(14, -610, 'Station Kiosk'),
  ];
  await asOwner(db);
  const preview = await applyBankStatement(db, data, input);
  assert.deepEqual(preview.new_lines, [5, 6, 7, 8, 9, 10, 12, 13]);
  assert.deepEqual(preview.possible_match_lines, [2, 4, 11]);
  assert.deepEqual(preview.exact_match_lines, []);
  assert.deepEqual(preview.pending_match_lines, [3, 14]);
  for (const format of ['ofx', 'qfx']) {
    const legacy = await applyBankStatement(db, data, { ...input, format });
    assert.deepEqual(legacy.new_lines, [2, 5, 6, 7, 8, 9, 10, 12, 13]);
    assert.deepEqual(legacy.exact_match_lines, [4, 14]);
    assert.deepEqual(legacy.possible_match_lines, [11]);
    assert.deepEqual(legacy.pending_match_lines, [3]);
  }

  await db.exec('reset role');
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency,plaid_transaction_id)
    values ($1,$2,'2026-12-21',-4500,'Late Coffee Shop','CAD','late-posting')`, [household, statementDestination]);
  await asOwner(db);
  const oldApproval = { ...input, approved: [5, 6, 7, 8, 9, 10, 12, 13], possible: [2, 4, 11], overrides: [], pending: [3, 14] };
  const changed = await applyBankStatement(db, data, oldApproval);
  assert.equal(changed.preview_changed, true);
  assert.equal(changed.inserted_count, 0);
  assert.deepEqual(changed.new_lines, [5, 6, 7, 9, 10, 12, 13]);
  assert.deepEqual(changed.possible_match_lines, [2, 4, 8, 11]);
  assert.deepEqual((await db.query('select request_id from mintea_statement_import.receipts')).rows, []);

  const approval = { ...input, approved: [4, 5, 6, 7, 9, 10, 12, 13], possible: [2, 4, 8, 11], overrides: [4], pending: [3, 14] };
  for (const line of approval.pending) {
    const attemptedHold = await applyBankStatement(db, data, {
      ...approval, approved: [...approval.approved, line].sort((a, b) => a - b), overrides: [4, line],
    });
    assert.equal(attemptedHold.preview_changed, true);
    assert.equal(attemptedHold.inserted_count, 0);
  }
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 8);
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 8);
  const recovered = await applyBankStatement(db, data, input);
  assert.deepEqual(recovered.exact_match_lines, [4, 5, 6, 7, 9, 10, 12, 13]);
  assert.deepEqual(recovered.pending_match_lines, [3, 14]);
  assert.deepEqual(recovered.possible_match_lines, [2, 8, 11]);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id=$1 and plaid_transaction_id is null and parent_id is null',
    [statementDestination])).rows[0].count, 8);
}));

test('linked CAMT defers nearby holds with matching payees and different bank memos', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query("update accounts set is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  const destination = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  const input = { format: 'camt', destination };
  await db.query(`
    insert into transactions(household_id,account_id,date,amount_cents,description,original_description,currency,
      is_pending,plaid_transaction_id,authorized_date,deleted_at,plaid_pending_removed_at)
    select $1,$2,fixture.date::date,fixture.amount,fixture.payee,fixture.memo,'CAD',fixture.pending,
      fixture.provider_id,fixture.authorized_date::date,now() - fixture.removed_ago,now() - fixture.removed_ago
    from (values
      ('2026-12-19',-1800,'Plaid Deli','CAMT deli memo',true,'deli-active',null,null),
      ('2026-12-23',-1800,'Market Deli','Plaid deli authorization',true,'deli-removed',null,interval '1 hour'),
      ('2026-12-28',-2400,'Library Cafe','Plaid cafe authorization',true,'cafe-active','2026-12-13',null),
      ('2026-12-21',-2400,'Plaid Cafe','CAMT cafe memo',true,'cafe-removed',null,interval '1 hour'),
      ('2026-12-21',-3700,'Plaid Fuel','CAMT fuel memo',true,'fuel-removed-original',null,interval '2 hours'),
      ('2026-12-19',-3700,'Fuel Stop','Plaid fuel authorization',true,'fuel-removed-payee',null,interval '1 hour'),
      ('2026-12-21',-5100,'Expired House','Plaid expired authorization',true,'already-expired',null,interval '169 hours'),
      ('2026-12-20',-6200,'Kiosk Shop','CAMT kiosk memo',false,'kiosk-posted',null,null),
      ('2026-12-21',-6200,'Kiosk Shop','Plaid kiosk authorization',true,'kiosk-active',null,null),
      ('2026-12-19',-7500,'Coffee House','Plaid coffee authorization',true,'coffee-active',null,null)
    ) fixture(date,amount,payee,memo,pending,provider_id,authorized_date,removed_ago)`, [household, statementDestination]);
  const { rows: [{ deadline }] } = await db.query(`
    select plaid_pending_removed_at + interval '168 hours' as deadline
    from transactions where plaid_transaction_id = 'fuel-removed-payee'
  `);
  const data = [
    { ...statementRow(2, -1800, 'MARKET-DELI'), original_description: 'CAMT deli memo' },
    { ...statementRow(3, -2400, 'LIBRARY-CAFE'), original_description: 'CAMT cafe memo' },
    { ...statementRow(4, -3700, 'FUEL-STOP'), original_description: 'CAMT fuel memo' },
    statementRow(5, -1800, 'Other Deli'),
    statementRow(6, -1900, 'Market Deli'),
    statementRow(7, 1800, 'Market Deli'),
    { ...statementRow(8, -1800, 'Market Deli'), date: '2026-12-31' },
    statementRow(9, -5100, 'Expired House'),
    { ...statementRow(10, -6200, 'Kiosk Shop'), original_description: 'CAMT kiosk memo' },
    { ...statementRow(11, -6200, 'Other Kiosk'), original_description: 'CAMT kiosk memo' },
    statementRow(12, -7500, 'COFFEE-HOUSE'),
  ];
  await asOwner(db);
  const preview = await applyBankStatement(db, data, input);
  assert.deepEqual(preview.new_lines, [5, 6, 7, 8, 9, 11]);
  assert.deepEqual(preview.possible_match_lines, []);
  assert.deepEqual(preview.pending_match_lines, [2, 3, 4, 10, 12]);
  assert.deepEqual(Object.keys(preview.pending_match_deadlines), ['4']);
  assert.equal(Date.parse(preview.pending_match_deadlines[4]), +deadline);
  for (const format of ['ofx', 'qfx']) {
    const legacy = await applyBankStatement(db, data, { ...input, format });
    assert.deepEqual(legacy.pending_match_lines, [2, 3, 4]);
    assert.deepEqual(Object.keys(legacy.pending_match_deadlines), ['3', '4']);
    assert.deepEqual(legacy.exact_match_lines, [10]);
    assert.deepEqual(legacy.new_lines, [5, 6, 7, 8, 9, 11, 12]);
  }
  const attemptedHold = await applyBankStatement(db, data, {
    ...input, approved: [5, 6, 7, 8, 9, 10, 11], possible: [], overrides: [10], pending: preview.pending_match_lines,
  });
  assert.equal(attemptedHold.preview_changed, true);
  assert.equal(attemptedHold.inserted_count, 0);
  assert.equal(attemptedHold.statement_saved, false);

  await db.exec('reset role');
  await db.query(`update transactions set deleted_at = now() - interval '169 hours',
    plaid_pending_removed_at = now() - interval '169 hours' where account_id = $1 and is_pending`, [statementDestination]);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,original_description,currency,plaid_transaction_id)
    values ($1,$2,'2026-12-21',-1800,'Market Deli','Plaid deli posting','CAD','deli-posted')`, [household, statementDestination]);
  await asOwner(db);
  const ready = await applyBankStatement(db, data, input);
  assert.deepEqual(ready.pending_match_lines, []);
  assert.deepEqual(ready.pending_match_deadlines, {});
  assert.deepEqual(ready.possible_match_lines, [2, 10]);
  assert.deepEqual(ready.new_lines, [3, 4, 5, 6, 7, 8, 9, 11, 12]);
  const approval = { ...input, approved: ready.new_lines, possible: ready.possible_match_lines, overrides: [], pending: [] };
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 9);
  assert.equal((await applyBankStatement(db, data, approval)).statement_saved, true);
  const recovered = await applyBankStatement(db, data, input);
  assert.deepEqual(recovered.exact_match_lines, ready.new_lines);
  assert.deepEqual(recovered.new_lines, []);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id=$1 and plaid_transaction_id is null',
    [statementDestination])).rows[0].count, 9);
}));

test('CAMT reserves the only authorization and adjacent payee evidence when a weaker match competes', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query("update accounts set is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  const destination = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description, currency, plaid_transaction_id, authorized_date)
    values ($3,$1,$2,'2026-12-22',-4900,'Garden Shop','CAD','earlier-authorization','2026-12-19'),
      ($4,$1,$2,'2026-12-22',-4900,'Garden Shop','CAD','same-day-posting',null),
      ($5,$1,$2,'2026-12-20',-6200,'Morning Market','CAD','adjacent-payee',null)`,
  [household, statementDestination, id(991), id(992), id(993)]);
  const data = [
    { ...statementRow(2, -4900, 'Garden Shop'), date: '2026-12-19' },
    { ...statementRow(3, -4900, 'Garden Shop'), date: '2026-12-22' },
    statementRow(4, -6200, 'Evening Studio'),
    { ...statementRow(5, -6200, 'Morning Market'), date: '2026-12-21' },
  ];
  await asOwner(db);
  const input = { format: 'camt', destination };
  const preview = await applyBankStatement(db, data, input);
  assert.deepEqual(preview.new_lines, [4]);
  assert.deepEqual(preview.possible_match_lines, [2, 3, 5]);
  assert.deepEqual(preview.exact_match_lines, []);
  assert.deepEqual(preview.pending_match_lines, []);
  assert.equal((await applyBankStatement(db, data, {
    ...input, approved: [4], possible: [2, 3, 5], overrides: [], pending: [],
  })).inserted_count, 1);
  const repeat = await applyBankStatement(db, data, input);
  assert.deepEqual(repeat.exact_match_lines, [4]);
  assert.deepEqual(repeat.possible_match_lines, [2, 3, 5]);
  assert.deepEqual(repeat.new_lines, []);
}));

test('CAMT can move a same-day match to preserve authorization evidence despite different original memos', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query("update accounts set is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  const destination = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  await db.query(`insert into transactions
    (id, household_id, account_id, date, amount_cents, description, original_description, currency, plaid_transaction_id, authorized_date)
    values ($3,$1,$2,'2026-12-22',-4900,'Garden Shop','Garden Shop','CAD','authorization-only','2026-12-19'),
      ($4,$1,$2,'2026-12-22',-4900,'Garden Shop','POS Garden Shop','CAD','payee-only',null),
      ($5,$1,$2,'2026-12-23',-6700,'Garden Shop','GARDEN SHOP POS PURCHASE','CAD','different-memo','2026-12-20'),
      ($6,$1,$2,'2026-12-26',-2300,'Garden Shop','Garden Shop','CAD','cascade-1','2026-12-20'),
      ($7,$1,$2,'2026-12-26',-2300,'Garden Shop','POS Garden Shop','CAD','cascade-2','2026-12-23'),
      ($8,$1,$2,'2026-12-23',-2300,'Garden Shop','Card purchase','CAD','cascade-3',null)`,
    [household, statementDestination, id(1700), id(1701), id(1702), id(1703), id(1704), id(1705)]);
  const data = [
    { ...statementRow(2, -4900, 'Garden Shop'), date: '2026-12-22' },
    { ...statementRow(3, -4900, 'Garden Shop'), date: '2026-12-19' },
    statementRow(4, -6700, 'GARDEN-SHOP'),
    statementRow(5, -6700, 'GARDEN-SHOP'),
    statementRow(6, 6700, 'Garden Shop'),
    statementRow(7, -6700, 'Other payee'),
    { ...statementRow(8, -2300, 'Garden Shop'), date: '2026-12-26' },
    { ...statementRow(9, -2300, 'Garden Shop'), date: '2026-12-23' },
    statementRow(10, -2300, 'Garden Shop'),
  ];
  await asOwner(db);
  const input = { format: 'camt', destination };
  const possible = [2, 3, 4, 8, 9, 10];
  const approved = [5, 6, 7];
  for (const rows of [data, data.toReversed()]) {
    const preview = await applyBankStatement(db, rows, input);
    assert.deepEqual(preview.possible_match_lines, possible);
    assert.deepEqual(preview.new_lines, approved);
  }
  const stale = await applyBankStatement(db, data, {
    ...input, approved: [3, 4, 5, 6, 7, 10], possible: [2, 8, 9], overrides: [], pending: [],
  });
  assert.equal(stale.preview_changed, true);
  assert.equal(stale.inserted_count, 0);
  const save = await applyBankStatement(db, data, { ...input, approved, possible, overrides: [], pending: [] });
  assert.equal(save.inserted_count, 3);
  const recovered = await applyBankStatement(db, data, input);
  assert.deepEqual(recovered.exact_match_lines, approved);
  assert.deepEqual(recovered.possible_match_lines, possible);
  assert.deepEqual(recovered.new_lines, []);
}));

test('a CAMT receipt keeps its original evidence if a saved payee changes before continuing', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query("update accounts set is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  const destination = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  const data = [
    statementRow(2, -3400, 'Garden Shop'),
    statementRow(3, -3400, 'Other Shop'),
    { ...statementRow(4, -3400, 'Card Purchase'), date: '2026-12-17' },
  ];
  const input = { format: 'camt', destination };
  await db.query(`insert into transactions (household_id, account_id, date, amount_cents, description, currency, plaid_transaction_id)
    values ($1,$2,'2026-12-20',-3400,'Other Shop','CAD','former-other'),
      ($1,$2,'2026-12-17',-3400,'Card Purchase','CAD','former-card')`, [household, statementDestination]);
  await asOwner(db);
  const first = await applyBankStatement(db, data, {
    ...input, approved: [2], possible: [3, 4], pending: [], overrides: [],
  });
  assert.equal(first.inserted_count, 1);
  await db.exec('reset role');
  await db.query(`update transactions set deleted_at=now() where account_id=$1 and plaid_transaction_id is not null`,
    [statementDestination]);
  await db.query(`update transactions set description='Other Shop' where account_id=$1 and plaid_transaction_id is null`,
    [statementDestination]);
  await db.query(`insert into transactions
    (household_id, account_id, date, amount_cents, description, original_description, currency, plaid_transaction_id, authorized_date)
    values ($1,$2,'2026-12-20',-3400,'Garden Shop','Card Purchase','CAD','updated-card','2026-12-17')`,
  [household, statementDestination]);
  await asOwner(db);
  const next = { ...input, previousRequestId: id(971), requestId: id(975) };
  const review = await applyBankStatement(db, data, next);
  assert.deepEqual(review.exact_match_lines, [2]);
  assert.deepEqual(review.new_lines, [3]);
  assert.deepEqual(review.possible_match_lines, [4]);

  await db.exec('reset role');
  await db.query(`insert into transactions
    (household_id, account_id, date, amount_cents, description, currency, plaid_transaction_id, is_pending, deleted_at, plaid_pending_removed_at)
    values ($1,$2,'2026-12-20',-3400,'Garden Shop','CAD','later-hold',true,now(),now())`,
  [household, statementDestination]);
  await asOwner(db);
  const held = await applyBankStatement(db, data, next);
  assert.deepEqual(held.exact_match_lines, [2]);
  assert.equal(held.pending_match_lines.includes(2), false);
  assert.equal(Object.hasOwn(held.pending_match_deadlines, '2'), false);
}));

test('repeated CAMT amounts share candidates and consume each bank posting only once', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query("update accounts set is_manual=false, plaid_item_id=$2, plaid_account_id='connected' where id=$1",
    [statementDestination, item]);
  const destination = { ...statementAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'connected' };
  const count = 256;
  await db.query(`insert into transactions
    (household_id, account_id, date, amount_cents, description, original_description, currency, plaid_transaction_id, authorized_date)
    select $1, $2, '2026-12-23', -1200, 'Market', case when n <= $3 then 'Market' else 'Card Purchase' end,
      'CAD', 'booking-' || n, case when n <= $3 then date '2026-12-20' end
    from generate_series(1, $3::integer * 2) n`, [household, statementDestination, count]);
  const data = Array.from({ length: count * 2 + 1 }, (_, index) => ({
    ...statementRow(index + 2, -1200, 'Market'),
    date: index < count ? '2026-12-23' : '2026-12-20',
  }));
  data.at(-1).line = 2_147_483_647;
  await asOwner(db);
  const result = await applyBankStatement(db, data, { format: 'camt', destination });
  assert.deepEqual(result.possible_match_lines, data.slice(0, -1).map(row => row.line));
  assert.deepEqual(result.new_lines, [2_147_483_647]);
  assert.deepEqual(result.exact_match_lines, []);
  assert.deepEqual(result.pending_match_lines, []);
}));

test('manual OFX, QFX and CAMT assign nearby evidence only to remaining occurrences in either date direction', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency)
    values ($1,$2,'2026-12-19',-900,'Garden Shop','CAD'),
      ($1,$2,'2026-12-21',-900,'Garden Shop','CAD'),
      ($1,$2,'2026-12-19',-1200,'Food Hall','CAD'),
      ($1,$2,'2026-12-20',-1700,'Birch Market','CAD'),
      ($1,$2,'2026-12-22',-1700,'Birch Market','CAD')`, [household, statementDestination]);
  const data = [
    statementRow(2, -900, 'Garden Shop'), statementRow(3, -900, 'Garden Shop'), statementRow(2_147_483_647, -900, 'Garden Shop'),
    { ...statementRow(5, -1200, 'Food Hall'), date: '2026-12-19' }, statementRow(6, -1200, 'Food Hall'),
    // The first row can use either posting. The second can only use Dec 20.
    { ...statementRow(7, -1700, 'Birch Market'), date: '2026-12-21' },
    { ...statementRow(8, -1700, 'Birch Market'), date: '2026-12-19' },
  ];
  await asOwner(db);
  for (const format of ['ofx', 'qfx', 'camt']) {
    for (const rows of [data, data.toReversed()]) {
      const preview = await applyBankStatement(db, rows, { format });
      assert.deepEqual(preview.new_lines, [6, 2_147_483_647]);
      assert.deepEqual(preview.possible_match_lines, [2, 3, 5, 7, 8]);
      assert.deepEqual(preview.exact_match_lines, []);
      assert.deepEqual(preview.pending_match_lines, []);
    }
  }
  await assert.rejects(applyBankStatement(db, data, { format: 'simplefin' }), { code: '42501' });
}));

test('manual OFX and QFX reserve same-day evidence before looking nearby', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(
      household_id, account_id, date, amount_cents, description, original_description, currency, plaid_transaction_id, authorized_date)
    values ($1,$2,'2026-12-20',-900,'Garden Shop','POS Garden Shop','CAD',null,null),
      ($1,$2,'2026-12-20',-1000,'Market','Market old memo','CAD',null,null),
      ($1,$2,'2026-12-24',-1100,'Old bank purchase','Old bank purchase','CAD','retained-after-disconnect','2026-12-20'),
      ($1,$2,'2026-12-21',-1200,'Renamed merchant','Original merchant #204','CAD',null,null)`,
  [household, statementDestination]);
  const data = [
    statementRow(2, -900, 'Other same-day merchant'),
    { ...statementRow(3, -900, 'Garden Shop'), date: '2026-12-21' },
    statementRow(4, -1000, 'Other merchant'),
    { ...statementRow(5, -1000, 'Market'), original_description: 'Market new memo' },
    { ...statementRow(6, -1000, 'Market'), date: '2026-12-21' },
    statementRow(7, -1100, 'Old bank purchase'),
    { ...statementRow(8, -1200, 'Different label'), original_description: 'Original merchant 204' },
    { ...statementRow(9, -1200, 'Renamed merchant'), original_description: 'Another description' },
  ];
  await asOwner(db);
  for (const format of ['ofx', 'qfx']) {
    const preview = await applyBankStatement(db, data, { format });
    assert.deepEqual(preview.possible_match_lines, [2, 5, 8]);
    assert.deepEqual(preview.new_lines, [3, 4, 6, 7, 9]);
    assert.deepEqual(preview.exact_match_lines, []);
    assert.deepEqual(preview.pending_match_lines, []);
  }
}));

test('manual OFX and QFX can reassign equally strong same-day matches to cover a nearby purchase', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,original_description,currency)
    values ($3,$1,$2,'2026-12-20',-900,'Café','Café','CAD'),
      ($4,$1,$2,'2026-12-20',-900,'Zoo','Zoo','CAD'),
      ($5,$1,$2,'2026-12-20',-1000,'Café','Café morning','CAD'),
      ($6,$1,$2,'2026-12-20',-1000,'Café','Café evening','CAD'),
      ($7,$1,$2,'2026-12-20',-1100,'Café','Bank memo','CAD'),
      ($8,$1,$2,'2026-12-20',-1100,'Zoo','Bank memo','CAD'),
      ($9,$1,$2,'2026-12-20',-1200,'Café','Café','CAD'),
      ($10,$1,$2,'2026-12-20',-1200,'Zoo','Zoo','CAD'),
      ($11,$1,$2,'2026-12-20',-1300,'Café','Café memo','CAD'),
      ($12,$1,$2,'2026-12-20',-1300,'Zoo','Zoo memo','CAD')`,
  [household, statementDestination, ...Array.from({ length: 10 }, (_, index) => id(980 + index))]);
  const tomorrow = (row) => ({ ...row, date: '2026-12-21' });
  const data = [
    statementRow(2, -900, 'Other merchant'), tomorrow(statementRow(3, -900, 'Café')),
    { ...statementRow(4, -1000, 'Café'), original_description: 'Other memo' },
    tomorrow({ ...statementRow(5, -1000, 'Other label'), original_description: 'Café morning' }),
    { ...statementRow(6, -1100, 'Other label'), original_description: 'Bank memo' }, tomorrow(statementRow(7, -1100, 'Café')),
    // The spare Zoo posting must never displace a stronger same-day match.
    statementRow(8, -1200, 'Café'), tomorrow(statementRow(9, -1200, 'Café')),
    // The first nearby line can use either memo or payee evidence. The
    // second can only use the memo and should move the first to its payee.
    tomorrow({ ...statementRow(10, -1300, 'Zoo'), original_description: 'Café memo' }),
    tomorrow({ ...statementRow(11, -1300, 'Other payee'), original_description: 'Café memo' }),
  ];
  await asOwner(db);
  for (const format of ['ofx', 'qfx']) {
    const result = await applyBankStatement(db, format === 'qfx' ? data.toReversed() : data, { format });
    assert.deepEqual(result.possible_match_lines, [2, 3, 4, 5, 6, 7, 8, 10, 11]);
    assert.deepEqual(result.new_lines, [9]);
    assert.deepEqual(result.exact_match_lines, []);
    assert.deepEqual(result.pending_match_lines, []);
  }
}));

test('repeated manual statement rows can move a full group of same-day matches once per posting', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  const count = 256;
  const postings = Array.from({ length: count * 2 }, (_, index) => id(2000 + index));
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,currency)
    select posting.id, $1, $2, '2026-12-20', -900, case when posting.number <= $4 then 'Café' else 'Zoo' end, 'CAD'
    from unnest($3::uuid[]) with ordinality posting(id, number)`, [household, statementDestination, postings, count]);
  const rows = postings.map((_, index) => index < count
    ? statementRow(index + 2, -900, 'Other merchant')
    : { ...statementRow(index + 2, -900, 'Café'), date: '2026-12-21' });
  const spareLine = 2_147_483_647;
  rows.push({ ...statementRow(spareLine, -900, 'Café'), date: '2026-12-21' });
  await asOwner(db);
  const preview = await applyBankStatement(db, rows, { format: 'ofx' });
  assert.deepEqual(preview.possible_match_lines, rows.slice(0, -1).map(({ line }) => line));
  assert.deepEqual(preview.new_lines, [spareLine]);
}));

test('manual statement reassignment invalidates stale approvals and replays receipts across the upgrade', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(id,household_id,account_id,date,amount_cents,description,currency)
    values ($3,$1,$2,'2026-12-20',-900,'Café','CAD'),
      ($4,$1,$2,'2026-12-20',-900,'Zoo','CAD'),
      ($5,$1,$2,'2026-12-19',-1500,'Tea shop','CAD')`,
  [household, statementDestination, id(980), id(981), id(982)]);
  const data = [statementRow(2, -900, 'Other merchant'), { ...statementRow(3, -900, 'Café'), date: '2026-12-21' }];
  const stale = { format: 'qfx', requestId: id(971), approved: [3], possible: [2], overrides: [], pending: [] };
  const savedLines = [2, 3, 4].map((line) => statementRow(line, -1500, 'Tea shop'));
  const saved = { format: 'qfx', requestId: id(972), approved: [3, 4], possible: [2], overrides: [], pending: [] };
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, data, { ...stale, approved: null })).new_lines, [3]);
  assert.equal((await applyBankStatement(db, savedLines, saved)).inserted_count, 2);

  await db.exec('reset role');
  await db.exec(await readFile(new URL(reassignmentMigration, dir), 'utf8'));
  assert.equal((await db.query('select mintea_release_version() as version')).rows[0].version, '20261225161000');
  await asOwner(db);
  const rejected = await applyBankStatement(db, data, stale);
  assert.equal(rejected.preview_changed, true);
  assert.equal(rejected.statement_saved, false);
  assert.equal(rejected.inserted_count, 0);
  assert.deepEqual(rejected.possible_match_lines, [2, 3]);
  assert.deepEqual(rejected.new_lines, []);

  const replay = await applyBankStatement(db, savedLines, saved);
  assert.equal(replay.statement_saved, true);
  assert.equal(replay.preview_changed, false);
  assert.equal(replay.inserted_count, 2);
  assert.deepEqual(replay.exact_match_lines, [3, 4]);
  assert.deepEqual(replay.possible_match_lines, [2]);
  assert.deepEqual(replay.new_lines, []);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1', [statementDestination])).rows[0].count, 5);
}, { beforeReassignment: true }));

test('manual statement occurrence upgrade preserves receipts and rejects prior approval sets', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency)
    values ($1,$2,'2026-12-19',-1500,'Tea shop','CAD')`, [household, statementDestination]);
  const data = [2, 3, 4].map((line) => statementRow(line, -1500, 'Tea shop'));
  const saved = { format: 'qfx', requestId: id(971), approved: [4], possible: [2, 3, 4], overrides: [4], pending: [] };
  const stale = { ...saved, requestId: id(972) };
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, data, { ...saved, approved: null })).possible_match_lines, [2, 3, 4]);
  assert.equal((await applyBankStatement(db, data, saved)).inserted_count, 1);
  assert.deepEqual((await applyBankStatement(db, data, { ...stale, approved: null })).possible_match_lines, [2, 3, 4]);

  await db.exec('reset role');
  await db.exec(await readFile(new URL(manualOccurrencesMigration, dir), 'utf8'));
  assert.equal((await db.query('select mintea_release_version() as version')).rows[0].version, '20261225152000');
  await db.query(`update transactions set description = 'Tea edited by the owner' where account_id = $1 and date = $2`,
    [statementDestination, date]);
  await asOwner(db);
  const staleResult = await applyBankStatement(db, data, stale);
  assert.equal(staleResult.preview_changed, true);
  assert.equal(staleResult.statement_saved, false);
  assert.equal(staleResult.inserted_count, 0);
  assert.deepEqual(staleResult.possible_match_lines, [2, 3]);
  assert.deepEqual(staleResult.new_lines, [4]);

  const replay = await applyBankStatement(db, data, saved);
  assert.equal(replay.statement_saved, true);
  assert.equal(replay.inserted_count, 1);
  assert.deepEqual(replay.exact_match_lines, [4]);
  assert.deepEqual(replay.possible_match_lines, [2]);
  assert.deepEqual(replay.new_lines, [3]);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1', [statementDestination])).rows[0].count, 2);

  const next = { format: 'qfx', requestId: id(973), previousRequestId: saved.requestId };
  const continued = await applyBankStatement(db, data, next);
  assert.deepEqual(continued.exact_match_lines, [4]);
  assert.deepEqual(continued.possible_match_lines, [2]);
  assert.deepEqual(continued.new_lines, [3]);
  assert.equal((await applyBankStatement(db, data, {
    ...next, approved: [3], possible: [2], overrides: [], pending: [],
  })).inserted_count, 1);
  const recovered = await applyBankStatement(db, data, next);
  assert.deepEqual(recovered.exact_match_lines, [3, 4]);
  assert.deepEqual(recovered.possible_match_lines, [2]);
  assert.deepEqual(recovered.new_lines, []);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1', [statementDestination])).rows[0].count, 3);
}, { beforeManualOccurrences: true }));

test('CAMT review and receipt recovery are bound to the reader and reviewed visibility', () => withDb(async (db) => {
  await setupBankStatementAccount(db);
  await db.query('insert into household_members (household_id, user_id, role) values ($1, $2, $3)', [household, other, 'member']);
  await db.query('update profiles set household_id=$1 where id=$2', [household, other]);
  const data = [statementRow(2, -3200, 'Market')];
  const input = { format: 'camt' };
  const approval = { ...input, approved: [2], possible: [], overrides: [], pending: [] };
  const family = { ...statementAccount, visibility: 'family' };
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, data, input)).new_lines, [2]);
  await db.query("update accounts set visibility='family' where id=$1", [statementDestination]);
  await assert.rejects(applyBankStatement(db, data, approval), /destination account changed/i);
  await db.query("update accounts set visibility='private' where id=$1", [statementDestination]);
  assert.equal((await applyBankStatement(db, data, approval)).inserted_count, 1);

  await db.query("update accounts set visibility='family' where id=$1", [statementDestination]);
  await assert.rejects(applyBankStatement(db, data, input), /destination account changed/i);
  await assert.rejects(applyBankStatement(db, data, { ...input, destination: family }), /request has already been used/i);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [other]);
  await assert.rejects(applyBankStatement(db, data, { ...input, destination: family }), { code: '42501' });
  const otherInput = { ...input, reader: other, destination: family };
  const independent = await applyBankStatement(db, data, otherInput);
  assert.equal(independent.statement_saved, false);
  assert.deepEqual(independent.possible_match_lines, [2]);
  await assert.rejects(applyBankStatement(db, data, { ...otherInput, requestId: id(972), previousRequestId: id(971) }), /statement review changed/i);
  const replay = await applyBankStatement(db, data, { ...approval, ...otherInput });
  assert.equal(replay.statement_saved, false);
  assert.equal(replay.preview_changed, true);
  assert.equal(replay.inserted_count, 0);
  assert.deepEqual((await db.query('select request_id from mintea_statement_import.receipts')).rows, []);

  await asOwner(db);
  await db.query("update accounts set visibility='private' where id=$1", [statementDestination]);
  assert.equal((await applyBankStatement(db, data, input)).statement_saved, true);
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id=$1', [statementDestination])).rows[0].count, 1);
}, { beforeFamilyHold: true }));

const appleCardAccount = { ...statementAccount, name: 'Fixture Apple Card', type: 'credit' };

async function insertAppleCardFixtureAccount(db, target, destination, currency = 'USD') {
  await db.query(`insert into accounts(id,household_id,owner_user_id,name,type,currency,visibility,is_manual,
    plaid_item_id,plaid_account_id,is_asset,subtype,current_balance_cents) values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,-4125)`,
  [target, destination.household_id, destination.owner_user_id, destination.name, destination.type, currency,
    destination.visibility, destination.is_manual, destination.plaid_item_id, destination.plaid_account_id,
    destination.type !== 'credit', destination.subtype ?? null]);
}

test('Apple Card requires an active visible USD credit account owned by the reader and a fresh visibility review', () => withDb(async (db) => {
  const wrongType = { ...appleCardAccount, name: 'Fixture checking', type: 'depository' };
  const wrongCurrency = { ...appleCardAccount, name: 'Fixture non-USD card' };
  const otherCard = { ...appleCardAccount, name: 'Other fixture card', owner_user_id: other, visibility: 'family' };
  await db.query('insert into household_members (household_id, user_id, role) values ($1, $2, $3)', [household, other, 'member']);
  await insertAppleCardFixtureAccount(db, statementDestination, appleCardAccount);
  await insertAppleCardFixtureAccount(db, id(3101), wrongType);
  await insertAppleCardFixtureAccount(db, id(3102), wrongCurrency, 'CAD');
  await insertAppleCardFixtureAccount(db, id(3103), otherCard);
  const data = [statementRow(2, -1600, 'Fixture card purchase')];
  const input = { format: 'apple-card', currency: 'USD', destination: appleCardAccount };
  const approval = { ...input, approved: [2], possible: [], pending: [], overrides: [] };

  await asOwner(db);
  assert.equal((await db.query('select id from accounts where id = $1', [id(3103)])).rows[0].id, id(3103));
  for (const change of [
    { target: id(3101), destination: wrongType },
    { target: id(3102), destination: wrongCurrency, currency: 'CAD' },
    { target: id(3103), destination: otherCard },
  ]) {
    await assert.rejects(applyBankStatement(db, data, { ...input, ...change }), { code: '42501' });
    await assert.rejects(applyBankStatement(db, data, { ...approval, ...change }), { code: '42501' });
  }
  const preview = await applyBankStatement(db, data, input);
  assert.deepEqual(preview.new_lines, [2]);
  assert.equal(preview.inserted_count, 0);
  assert.equal(preview.statement_saved, false);

  await db.query('update accounts set is_hidden = true where id = $1', [statementDestination]);
  await assert.rejects(applyBankStatement(db, data, approval), { code: '40001' });
  await db.query("update accounts set is_hidden = false, visibility = 'family' where id = $1", [statementDestination]);
  await assert.rejects(applyBankStatement(db, data, approval), { code: '40001' });
  const beforeConfirmation = await db.query('select id from transactions where account_id = $1', [statementDestination]);
  assert.deepEqual(beforeConfirmation.rows, []);

  const family = { ...input, destination: { ...appleCardAccount, visibility: 'family' }, requestId: id(3104) };
  assert.deepEqual((await applyBankStatement(db, data, family)).new_lines, [2]);
  const confirmed = await applyBankStatement(db, data, { ...approval, ...family });
  assert.equal(confirmed.statement_saved, true);
  assert.equal(confirmed.inserted_count, 1);
  assert.deepEqual((await db.query("select description from transactions where account_id = $1", [statementDestination])).rows,
    [{ description: 'Fixture card purchase' }]);
}, { beforeFamilyHold: true }));

test('linked Apple Card review checks adjacent clearing dates and active holds without counting one posting twice', () => withDb(async (db) => {
  const destination = { ...appleCardAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'apple-linked' };
  await insertAppleCardFixtureAccount(db, statementDestination, destination);
  const input = { format: 'apple-card', destination, currency: 'USD', requestId: id(3120) };
  await db.query(`insert into transactions(household_id,account_id,date,authorized_date,amount_cents,description,currency,is_pending,plaid_transaction_id)
    values ($1,$2,'2026-12-06','2026-12-03',-1570,'Coffee cart','USD',false,'apple-adjacent'),
      ($1,$2,'2026-12-04','2026-12-03',-1725,'Tea stall','USD',true,'apple-held'),
      ($1,$2,'2026-12-05','2026-12-03',-1725,'Tea stall','USD',false,'apple-posted'),
      ($1,$2,'2026-12-06','2026-12-03',2100,'Tea stall','USD',false,'apple-refund')`,
    [household, statementDestination]);
  await asOwner(db);
  const data = [
    statementRow(2, -1570, 'Coffee cart'),
    statementRow(3, -1570, 'Coffee cart'),
    statementRow(4, -1725, 'Tea stall'),
    statementRow(5, -2100, 'Tea stall'),
  ].map((row) => ({ ...row, date: '2026-12-05' }));
  const plan = await applyBankStatement(db, data, input);
  assert.deepEqual(plan.possible_match_lines, [2]);
  assert.deepEqual(plan.pending_match_lines, [4]);
  assert.deepEqual(plan.new_lines, [3, 5]);
  const stale = await applyBankStatement(db, data, { ...input, approved: [2, 3, 5], possible: [], pending: [4], overrides: [] });
  assert.equal(stale.preview_changed, true);
  assert.equal(stale.inserted_count, 0);
  const saved = await applyBankStatement(db, data, { ...input, approved: [3, 5], possible: [2], pending: [4], overrides: [] });
  assert.equal(saved.statement_saved, true);
  assert.equal(saved.inserted_count, 2);
  const result = await db.query("select count(*)::int as count from transactions where account_id=$1 and date='2026-12-05' and plaid_transaction_id is null", [statementDestination]);
  assert.equal(result.rows[0].count, 2);
}));

test('Apple Card uses purchase and authorization dates for long clearing delays without sharing a match', () => withDb(async (db) => {
  const linked = { ...appleCardAccount, is_manual: false, plaid_item_id: item, plaid_account_id: 'long-delay' };
  const remote = id(3145);
  await insertAppleCardFixtureAccount(db, statementDestination, appleCardAccount);
  await insertAppleCardFixtureAccount(db, remote, linked);
  await db.query(`insert into transactions(household_id,account_id,date,authorized_date,amount_cents,description,currency,is_pending,plaid_transaction_id)
    values ($1,$2,'2026-12-04',null,-1200,'Coffee shop','USD',false,null),
      ($1,$3,'2026-12-05','2026-12-04',-1200,'Coffee shop','USD',false,'delayed-coffee'),
      ($1,$3,'2026-12-04','2026-12-03',-4500,'Holiday market','USD',true,'long-hold')`,
    [household, statementDestination, remote]);
  await asOwner(db);
  const purchases = [
    { ...statementRow(2, -1200, 'Coffee shop'), date: '2026-12-09', transaction_date: '2026-12-04' },
    { ...statementRow(3, -1200, 'Coffee shop'), date: '2026-12-09', transaction_date: '2026-12-04' },
    { ...statementRow(4, 1200, 'Coffee shop'), date: '2026-12-09', transaction_date: '2026-12-04' },
    { ...statementRow(5, -1200, 'Unrelated books'), date: '2026-12-09', transaction_date: '2026-12-04' },
    { ...statementRow(6, -4500, 'Holiday market'), date: '2026-12-22', transaction_date: '2026-12-03' },
  ];
  for (const [destination, target] of [[appleCardAccount, statementDestination], [linked, remote]]) {
    const input = { format: 'apple-card', currency: 'USD', target, destination };
    const preview = await applyBankStatement(db, purchases, input);
    assert.deepEqual(preview.possible_match_lines, [2]);
    assert.deepEqual(preview.pending_match_lines, target === remote ? [6] : []);
    assert.deepEqual(preview.new_lines, target === remote ? [3, 4, 5] : [3, 4, 5, 6]);
    const changed = await applyBankStatement(db, purchases, {
      ...input, approved: [2, 3, 4, 5, 6], possible: [], pending: [], overrides: [],
    });
    assert.equal(changed.preview_changed, true);
    assert.equal(changed.inserted_count, 0);
  }
}));

test('Wallet upgrades preserve Family invitation eligibility only for an untouched category tree', () => withDb(async (db) => {
  for (const householdId of [household, otherHousehold]) {
    await db.query('select public.seed_default_categories($1)', [householdId]);
  }
  await db.query("update categories set name = 'My purchases' where household_id = $1 and system_key = 'uncategorized'", [otherHousehold]);
  const matches = async () => (await db.query(`select public.household_category_configuration(id) =
    (select configuration from public.family_bootstrap_category_configuration) as unchanged
    from households where id in ($1, $2) order by id`, [household, otherHousehold])).rows.map(row => row.unchanged);
  assert.deepEqual(await matches(), [true, false]);
  await db.exec(await readFile(new URL(lateCardCreditsMigration, dir), 'utf8'));
  await db.exec(await readFile(new URL('20261226002000_classify_wallet_card_payments.sql', dir), 'utf8'));
  assert.deepEqual(await matches(), [true, false]);
  const fresh = id(3579);
  await db.query("insert into households(id, name) values ($1, 'New')", [fresh]);
  await db.query('select public.seed_default_categories($1)', [fresh]);
  assert.equal((await db.query(`select public.household_category_configuration($1) =
    (select configuration from public.family_bootstrap_category_configuration) as unchanged`, [fresh])).rows[0].unchanged, true);
  const seeded = await db.query(`select c.household_id, g.type from categories c
    join category_groups g on g.id = c.group_id and g.household_id = c.household_id
    where c.system_key = 'card_refund' and c.is_system order by c.household_id`);
  assert.deepEqual(seeded.rows, [household, otherHousehold, fresh].map(household_id => ({ household_id, type: 'expense' })));
}, { beforeLateCardCredits: true }));

test('only explicit Wallet payments are transfers, even without the matching withdrawal', () => withDb(async (db) => {
  await setupCsvCategories(db);
  const target = statementDestination;
  const file = [statementRow(2, -1400, 'Cafe'), statementRow(5, 375, 'PAYMENT'),
    { ...statementRow(9, 1400, 'PAYMENT'), card_payment: true }];
  const input = { target, destination: lateCreditAccount, wallet: true, format: 'apple-card', currency: 'USD' };
  const approval = { ...input, approved: [2, 5, 9], possible: [], pending: [], overrides: [] };
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, file, input)).new_lines, [2, 5, 9]);
  await assert.rejects(applyBankStatement(db, file, approval), /transfer category is unavailable/);
  assert.equal((await db.query('select id from transactions where account_id=$1', [target])).rows.length, 0);
  await db.exec('reset role');
  await db.query("update categories set system_key='credit_card_payment', is_system=true where id=$1", [id(605)]);
  await asOwner(db);
  await assert.rejects(applyBankStatement(db, file, approval), /expense group/);
  await db.exec('reset role');
  await db.query(`insert into categories (household_id, group_id, name, system_key, is_system)
    values ($1, $2, 'Custom title', 'uncategorized', true)`, [household, categoryGroup]);
  const [{ id: credit }] = (await db.query("select id from categories where system_key = 'card_refund'")).rows;
  await db.query("update category_groups set type='income' where id=$1", [id(602)]);
  await asOwner(db);
  await assert.rejects(applyBankStatement(db, file, approval), /skip payments/);
  assert.equal((await db.query('select id from transactions where account_id=$1', [target])).rows.length, 0);
  await db.exec('reset role');
  await db.query("update category_groups set type='transfer' where id=$1", [id(602)]);
  await asOwner(db);
  await assert.rejects(applyBankStatement(db, file, { ...input, format: 'qfx' }), { code: '22023' });
  for (const changed of [[{ ...file[0], card_payment: true }], [{ ...file[2], card_payment: 'true' }],
    [{ ...file[2], card_payment: null }]]) {
    await assert.rejects(applyBankStatement(db, changed, input), { code: '22023' });
  }
  assert.equal((await applyBankStatement(db, file, { ...approval, approved: [2, 9] })).preview_changed, true);
  assert.equal((await applyBankStatement(db, file, approval)).inserted_count, 3);
  assert.equal((await applyBankStatement(db, file, input)).statement_saved, true);
  assert.equal((await applyBankStatement(db, file, approval)).inserted_count, 3);
  await assert.rejects(applyBankStatement(db, file, { ...approval, approved: [2, 9] }), { code: '40001' });
  await assert.rejects(applyBankStatement(db, file.map(({ card_payment, ...row }) => row), approval), { code: '40001' });
  const result = await db.query(`select amount_cents::int, category_id, category_overridden, transfer_pair_id
    from transactions where account_id=$1 order by amount_cents`, [target]);
  assert.deepEqual(result.rows, [
    { amount_cents: -1400, category_id: null, category_overridden: false, transfer_pair_id: null },
    { amount_cents: 375, category_id: credit, category_overridden: true, transfer_pair_id: null },
    { amount_cents: 1400, category_id: id(605), category_overridden: true, transfer_pair_id: null },
  ]);
  const types = buildGroupTypeByCategoryId((await db.query('select id, group_id from categories')).rows,
    (await db.query('select id, type from category_groups')).rows);
  const rows = (await db.query(`select id, amount_cents::int, category_id, transfer_pair_id, is_hidden, is_pending
    from transactions where account_id = $1 order by amount_cents`, [target])).rows;
  assert.deepEqual(reportableTransactions(rows, types).map(row => row.amount_cents), [-1400, 375]);
  assert.deepEqual(summarizePeriod(rows, types), {
    incomeCents: 0, spendingCents: 1025, netCents: -1025, savingsRate: null, countedTransactions: 2,
  });
  await db.exec('reset role');
  await insertCreditEvidence(db, target, [{ id: id(3740), date, amount_cents: 375, description: 'Card payment',
    plaid_transaction_id: 'separate-payment', plaid_category: { ...paymentClassification, confidence_level: 'HIGH' } }]);
  await asOwner(db);
  assert.deepEqual(await readTransactionOverlaps(db, target), [], 'A refund named PAYMENT is not a card payment');
}, { seedFamily: db => insertAppleCardFixtureAccount(db, statementDestination, lateCreditAccount) }));

test('manual and linked Apple Card statements review duplicates and replay saved receipts without repeating writes', () => withDb(async (db) => {
  const linkedCard = { ...appleCardAccount, name: 'Linked fixture card', is_manual: false,
    plaid_item_id: item, plaid_account_id: 'fixture-linked-card' };
  const linkedTarget = id(3110);
  await insertAppleCardFixtureAccount(db, statementDestination, appleCardAccount);
  await insertAppleCardFixtureAccount(db, linkedTarget, linkedCard);
  const data = [
    statementRow(2, -1600, 'Existing card purchase'),
    statementRow(3, 750, 'Fixture card refund'),
    statementRow(4, 2500, 'Fixture card payment'),
  ];
  await db.query(`insert into transactions(household_id,account_id,date,amount_cents,description,currency,plaid_transaction_id)
    values ($1,$2,$3,-1600,'Existing card purchase','USD',null),
      ($1,$4,$3,-1600,'Existing card purchase','USD','fixture-linked-posting')`,
  [household, statementDestination, date, linkedTarget]);
  await asOwner(db);

  for (const [target, destination, requestId, nextRequestId] of [
    [statementDestination, appleCardAccount, id(3111), id(3112)],
    [linkedTarget, linkedCard, id(3113), id(3114)],
  ]) {
    const input = { format: 'apple-card', currency: 'USD', target, destination, requestId };
    const preview = await applyBankStatement(db, data, input);
    assert.deepEqual(preview.new_lines, [3, 4]);
    assert.deepEqual([...preview.exact_match_lines, ...preview.possible_match_lines], [2]);
    assert.equal(preview.inserted_count, 0);
    assert.equal(preview.statement_saved, false);

    const approval = { ...input, approved: [3, 4], possible: preview.possible_match_lines,
      pending: preview.pending_match_lines, overrides: [] };
    const saved = await applyBankStatement(db, data, approval);
    assert.equal(saved.inserted_count, 2);
    assert.equal(saved.statement_saved, true);
    const replayed = await applyBankStatement(db, data, approval);
    assert.equal(replayed.inserted_count, 2);
    assert.equal(replayed.statement_saved, true);
    const recovered = await applyBankStatement(db, data, input);
    assert.equal(recovered.inserted_count, 0);
    assert.equal(recovered.statement_saved, true);
    assert.ok([3, 4].every((line) => recovered.exact_match_lines.includes(line)));

    const freshInput = { ...input, requestId: nextRequestId };
    const fresh = await applyBankStatement(db, data, freshInput);
    assert.deepEqual(fresh.new_lines, []);
    assert.deepEqual([...fresh.exact_match_lines, ...fresh.possible_match_lines].sort((a, b) => a - b), [2, 3, 4]);
    const stale = await applyBankStatement(db, data, { ...approval, ...freshInput, possible: fresh.possible_match_lines });
    assert.equal(stale.preview_changed, true);
    assert.equal(stale.inserted_count, 0);
    assert.equal(stale.statement_saved, false);

    const ledger = await db.query(`select description, amount_cents::int as cents from transactions
      where account_id = $1 order by amount_cents`, [target]);
    assert.deepEqual(ledger.rows, [
      { description: 'Existing card purchase', cents: -1600 },
      { description: 'Fixture card refund', cents: 750 },
      { description: 'Fixture card payment', cents: 2500 },
    ]);
    const balance = await db.query('select current_balance_cents::int as cents from accounts where id = $1', [target]);
    assert.equal(balance.rows[0].cents, -4125);
  }
  await db.exec('reset role');
  const receipts = await db.query(`select account_id, inserted_lines from mintea_statement_import.receipts
    where reader_id = $1 order by account_id`, [owner]);
  assert.deepEqual(receipts.rows, [
    { account_id: statementDestination, inserted_lines: [3, 4] },
    { account_id: linkedTarget, inserted_lines: [3, 4] },
  ]);
}));

const lateCreditAccount = { ...appleCardAccount, visibility: 'family', is_manual: false,
  plaid_item_id: item, plaid_account_id: 'late-credit-card' };
const paymentClassification = { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' };

async function readTransactionOverlaps(db, target, range = overlapRange) {
  return (await db.query('select * from public.read_csv_transaction_overlaps($1, $2, $3)', [target, ...range])).rows;
}

async function hideTransactionOverlap(db, keep, extra, target, visibility, range = overlapRange) {
  return (await db.query('select public.hide_reviewed_csv_transaction_overlap($1, $2, $3, $4, $5, $6, $7, $8, $9) as undo',
    [target, ...range, keep.id, keep.updated_at, extra.id, extra.updated_at, visibility, extra.audience_stamp])).rows[0].undo;
}

test('a late card credit or payment can be reviewed, hidden explicitly, and undone after upgrading', () => withDb(async (db) => {
  const target = id(3200);
  await setupCsvCategories(db);
  await insertAppleCardFixtureAccount(db, target, lateCreditAccount);
  const input = { format: 'apple-card', currency: 'USD', target, destination: lateCreditAccount };
  const csv = parseTransactionCsvFile([
    'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By',
    '12/19/2026,12/20/2026,Market return,Fictional Market,Shopping,Refund,-12.50,Fixture Purchaser',
    '12/19/2026,12/20/2026,PAYMENT,Payment,Payment,Payment,-38.00,Fixture Purchaser',
    '12/19/2026,12/20/2026,Fictional stationery,Fictional Shop,Shopping,Sale,19.00,Fixture Purchaser',
  ].join('\n'));
  const { grid, transactionDates } = parseAppleCardStatement(csv.grid, 10);
  const parsed = buildImportRows(grid, detectColumns(grid[0]), {
    lines: csv.lines, currency: 'USD', dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
  });
  assert.deepEqual(parsed.problems, []);
  const file = parsed.rows.map(({ line, date, amountCents, description, originalDescription }, index) => ({
    line, date, amount_cents: amountCents, description, original_description: originalDescription, transaction_date: transactionDates[index],
  }));
  assert.equal(file[1].description, 'PAYMENT');
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, file, input)).new_lines, [2, 3, 4]);
  assert.equal((await applyBankStatement(db, file, { ...input, approved: [2, 3, 4], possible: [], pending: [], overrides: [] })).inserted_count, 3);
  await db.exec('reset role');
  const tags = id(3201);
  const attachment = id(3202);
  const [{ id: manualRefund }] = (await db.query(`update transactions set notes = 'Preserve the receipt', description = 'Reviewed market return'
    where account_id = $1 and amount_cents = 1250 returning id`, [target])).rows;
  await db.query('insert into tags (id, household_id, name) values ($1, $2, $3)', [tags, household, 'Synthetic tag']);
  await db.query('insert into transaction_tags (household_id, transaction_id, tag_id) values ($1, $2, $3)', [household, manualRefund, tags]);
  await db.query(`insert into transaction_receipts (id, transaction_id, household_id, owner_user_id, content_type, size_bytes)
    values ($1, $2, $3, $4, 'image/png', 100)`, [attachment, manualRefund, household, owner]);
  const syncRows = [
    { operation: 'added', plaid_transaction_id: 'late-credit', plaid_account_id: lateCreditAccount.plaid_account_id,
      date: '2026-12-29', authorized_date: date, amount_cents: 1250, currency: 'USD', original_description: 'MARKET   RETURN',
      merchant_name: 'Market credit at bank', is_pending: false, bank_category_id: categoryId },
    { operation: 'added', plaid_transaction_id: 'late-card-payment', plaid_account_id: lateCreditAccount.plaid_account_id,
      date: '2026-12-21', amount_cents: 3800, currency: 'USD', original_description: 'CARD   PAYMENT',
      is_pending: false, plaid_category: { ...paymentClassification, confidence_level: 'HIGH' }, bank_category_id: id(605) },
    { operation: 'added', plaid_transaction_id: 'late-card-purchase', plaid_account_id: lateCreditAccount.plaid_account_id,
      date, amount_cents: -1900, currency: 'USD', original_description: 'Fictional stationery',
      is_pending: false, bank_category_id: categoryId },
  ];
  await db.query('select * from public.apply_plaid_transaction_sync($1, $2, $3, $4, $5, $6, $7, $8)',
    [item, household, null, 'late-card-credit-cursor', new Date().toISOString(), '[]', JSON.stringify(syncRows), []]);
  await asOwner(db);
  const legacyPairs = await readOverlaps(db, target);
  assert.deepEqual(legacyPairs.map(({ evidence }) => evidence), ['same-date']);
  await db.exec('reset role');
  await db.query('update mintea_deploy.backend set revision = $1', ['a'.repeat(40)]);
  const internalFunctions = [
    'public.csv_purchase_overlap_evidence(date,date,boolean,date,date,boolean)',
    'public.csv_purchase_overlap_candidates(uuid,uuid,text,date,date)',
  ];
  const reviewedFunctions = [
    'public.read_csv_purchase_overlaps(uuid,date,date)',
    'public.hide_reviewed_csv_purchase_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz)',
  ];
  await db.exec(`grant execute on function ${[...internalFunctions, ...reviewedFunctions].join(', ')} to service_role`);
  await db.exec(await readFile(new URL(lateCardCreditsMigration, dir), 'utf8'));
  assert.deepEqual((await db.query('select contract, revision from mintea_deploy.backend')).rows,
    [{ contract: '20261226000500', revision: null }]);
  reviewedFunctions.push('public.read_csv_transaction_overlaps(uuid,date,date)',
    'public.hide_reviewed_csv_transaction_overlap(uuid,date,date,uuid,timestamptz,uuid,timestamptz,text,text)',
    'public.undo_ledger_bulk_change(uuid)');
  internalFunctions.push('mintea_statement_import.card_credit_overlap_candidates(uuid,uuid,text,date,date)',
    'mintea_statement_import.transaction_overlap_candidates(uuid,uuid,text,date,date)',
    'mintea_statement_import.undo_ledger_bulk_change_existing(uuid)');
  for (const signature of [...internalFunctions, ...reviewedFunctions]) {
    const [grants] = (await db.query(`select has_function_privilege('anon', $1, 'EXECUTE') as anon,
      has_function_privilege('authenticated', $1, 'EXECUTE') as authenticated,
      has_function_privilege('service_role', $1, 'EXECUTE') as service_role`, [signature])).rows;
    assert.deepEqual(grants, { anon: false, authenticated: reviewedFunctions.includes(signature), service_role: false }, signature);
  }

  const ledger = async () => (await db.query(`select id, description, notes, plaid_transaction_id, is_hidden, deleted_at
    from transactions where account_id = $1 order by id`, [target])).rows;
  const balance = async () => (await db.query('select current_balance_cents::int as cents from accounts where id = $1', [target])).rows[0].cents;
  const before = await ledger();
  assert.equal(before.length, 6);
  assert.ok(before.every(entry => !entry.is_hidden && !entry.deleted_at));
  const recordedBalance = await balance();
  await asOwner(db);
  assert.deepEqual(await readOverlaps(db, target), legacyPairs);
  await assert.rejects(db.query('select undo_id from mintea_statement_import.overlap_undo_audiences'), { code: '42501' });
  const pairs = await readTransactionOverlaps(db, target);
  assert.deepEqual(pairs.map(({ evidence }) => evidence).sort(), ['authorization-date', 'card-payment', 'same-date']);
  assert.ok(pairs.every(({ account_visibility }) => account_visibility === 'family'));
  assert.deepEqual(await ledger(), before, 'Review is read-only');
  const refund = pairs.find(({ evidence }) => evidence === 'authorization-date');
  const [extra, keep] = refund.entries;
  assert.deepEqual([extra.id, extra.description, extra.has_note, extra.tag_count, keep.source],
    [manualRefund, 'Reviewed market return', true, 1, 'bank']);
  await assert.rejects(hideOverlap(db, keep, extra, target), { code: '40001' });
  await assert.rejects(hideTransactionOverlap(db, extra, keep, target, refund.account_visibility), { code: '40001' });

  const hideRefund = () => hideTransactionOverlap(db, keep, extra, target, refund.account_visibility);
  const attempts = await Promise.allSettled([hideRefund(), hideRefund()]);
  const success = attempts.filter(({ status }) => status === 'fulfilled');
  const rejected = attempts.filter(({ status }) => status === 'rejected');
  assert.equal(success.length, 1, 'Only one confirmation of the same review can hide the entry');
  assert.equal(rejected.length, 1);
  assert.equal(rejected[0].reason.code, '40001');
  assert.deepEqual(await ledger(), before.map(entry => entry.id === manualRefund ? { ...entry, is_hidden: true } : entry));
  assert.equal(await balance(), recordedBalance);
  assert.equal((await db.query('select transaction_id from transaction_receipts where id = $1', [attachment])).rows[0].transaction_id, manualRefund);
  assert.equal((await db.query('select tag_id from transaction_tags where transaction_id = $1', [manualRefund])).rows[0].tag_id, tags);
  assert.deepEqual((await readTransactionOverlaps(db, target)).map(({ evidence }) => evidence), ['card-payment', 'same-date']);
  const undone = (await db.query('select public.undo_ledger_bulk_change($1) as result', [success[0].value])).rows[0].result;
  assert.deepEqual(undone.changed.map(({ id }) => id), [manualRefund]);
  assert.deepEqual(await ledger(), before);
  assert.deepEqual((await db.query('select public.undo_ledger_bulk_change($1) as result', [success[0].value])).rows[0].result, undone);
  const restored = await readTransactionOverlaps(db, target);
  assert.equal(restored.length, 3);
  const payment = restored.find(({ evidence }) => evidence === 'card-payment');
  const [paymentExtra, paymentKeep] = payment.entries;
  assert.deepEqual([paymentExtra.original_description, paymentKeep.original_description], ['PAYMENT', 'CARD   PAYMENT']);
  const undoPayment = await hideTransactionOverlap(db, paymentKeep, paymentExtra, target, payment.account_visibility);
  assert.deepEqual(await ledger(), before.map(entry => entry.id === paymentExtra.id ? { ...entry, is_hidden: true } : entry));
  await db.query('select public.undo_ledger_bulk_change($1)', [undoPayment]);
  assert.deepEqual(await ledger(), before);
  const [{ entries: legacyEntries }] = await readOverlaps(db, target);
  const legacyExtra = legacyEntries.find(({ source }) => source !== 'bank');
  const legacyKeep = legacyEntries.find(({ source }) => source === 'bank');
  const legacyUndo = await hideOverlap(db, legacyKeep, legacyExtra, target);
  await assert.rejects(db.query('select public.undo_ledger_bulk_change($1)', [undoPayment]), { code: '40001' });
  await db.query('select public.undo_ledger_bulk_change($1)', [legacyUndo]);
  assert.deepEqual(await ledger(), before);
  assert.equal(await balance(), recordedBalance);
}, { beforeLateCardCredits: true }));

async function insertCreditEvidence(db, target, entries) {
  await db.query(`insert into transactions (id, household_id, account_id, date, authorized_date, amount_cents, currency,
      description, original_description, plaid_transaction_id, plaid_category, is_pending, is_hidden, deleted_at, has_splits,
      date_overridden, amount_overridden, category_id)
    select row.id, $1, $2, row.date, row.authorized_date, row.amount_cents, coalesce(row.currency, 'USD'),
      row.description, row.original_description, row.plaid_transaction_id, row.plaid_category, coalesce(row.is_pending, false),
      coalesce(row.is_hidden, false), row.deleted_at, coalesce(row.has_splits, false),
      coalesce(row.date_overridden, false), coalesce(row.amount_overridden, false), row.category_id
    from jsonb_to_recordset($3::jsonb) as row(id uuid, date date, authorized_date date, amount_cents bigint, currency text,
      description text, original_description text, plaid_transaction_id text, plaid_category jsonb, is_pending boolean, is_hidden boolean,
      deleted_at timestamptz, has_splits boolean, date_overridden boolean, amount_overridden boolean, category_id uuid)`,
  [household, target, JSON.stringify(entries)]);
}

test('a statement deposit and refund can be reviewed after Plaid sync without changing the bank entry or balance', () => withDb(async db => {
  const target = id(3420);
  const destination = { ...lateCreditAccount, type: 'depository', visibility: 'private',
    name: 'Fictional checking', plaid_account_id: 'fixture-late-deposit' };
  await insertAppleCardFixtureAccount(db, target, { ...destination, subtype: 'checking' });
  const deposit = statementRow(2, 125_000, 'Fictional Mill Payroll');
  const refund = statementRow(3, 2650, 'Fictional Depot Refund');
  const input = { format: 'ofx', currency: 'USD', target, destination };
  await asOwner(db);
  assert.deepEqual((await applyBankStatement(db, [deposit, refund], input)).new_lines, [2, 3]);
  assert.equal((await applyBankStatement(db, [deposit, refund], {
    ...input, approved: [2, 3], possible: [], pending: [], overrides: [],
  })).inserted_count, 2);
  assert.deepEqual(await readTransactionOverlaps(db, target), []);
  await db.exec('reset role');
  const syncRows = [
    { ...deposit, plaid_transaction_id: 'late-paycheck', plaid_category: { primary: 'INCOME', detailed: 'INCOME_WAGES' } },
    { ...refund, plaid_transaction_id: 'late-bank-refund', date: '2026-12-22', authorized_date: date },
  ].map(row => ({ ...row, operation: 'added', plaid_account_id: destination.plaid_account_id,
    currency: 'USD', original_description: row.description.toUpperCase(), is_pending: false }));
  await db.query('select * from public.apply_plaid_transaction_sync($1, $2, $3, $4, $5, $6, $7, $8)',
    [item, household, null, 'deposit-overlap-cursor', new Date().toISOString(), '[]', JSON.stringify(syncRows), []]);
  const ledger = async () => (await db.query(`select id, plaid_transaction_id, amount_cents, notes, is_hidden
    from transactions where account_id = $1 order by id`, [target])).rows;
  const balance = async () => (await db.query('select current_balance_cents from accounts where id = $1', [target])).rows[0];
  await db.query(`update transactions set notes = 'Keep my import detail' where account_id = $1
    and amount_cents = $2 and plaid_transaction_id is null`, [target, deposit.amount_cents]);
  await asOwner(db);
  const before = await ledger();
  const recordedBalance = await balance();
  assert.equal(before.length, 4);
  assert.deepEqual(await readOverlaps(db, target), []);
  const pairs = await readTransactionOverlaps(db, target);
  assert.deepEqual(pairs.map(({ evidence }) => evidence).sort(), ['authorization-date', 'same-date']);
  const paycheck = pairs.find(({ evidence }) => evidence === 'same-date');
  const bank = paycheck.entries.find(entry => entry.source === 'bank');
  const extra = paycheck.entries.find(entry => entry.source === 'other');
  assert.equal(extra.has_note, true);
  await assert.rejects(hideTransactionOverlap(db, extra, bank, target, 'private'), { code: '40001' });
  const undo = await hideTransactionOverlap(db, bank, extra, target, 'private');
  assert.deepEqual(await ledger(), before.map(row => row.id === extra.id ? { ...row, is_hidden: true } : row));
  assert.deepEqual(await balance(), recordedBalance);
  assert.deepEqual((await readTransactionOverlaps(db, target)).map(({ evidence }) => evidence), ['authorization-date']);
  await db.query('select public.undo_ledger_bulk_change($1)', [undo]);
  assert.deepEqual(await ledger(), before);
  assert.deepEqual(await balance(), recordedBalance);
}));

test('competing savings deposits on either side block stale hide and generic inflows stay separate', () => withDb(async db => {
  const target = id(3430);
  const destination = { ...lateCreditAccount, type: 'depository', subtype: 'savings', visibility: 'private',
    name: 'Fictional savings', plaid_account_id: 'fixture-late-savings' };
  await insertAppleCardFixtureAccount(db, target, destination);
  await insertAppleCardFixtureAccount(db, id(3431), { ...destination, subtype: 'money market', plaid_account_id: 'fixture-money-market' });
  let next = 3432;
  const posting = (description, amount_cents, fields = {}) => ({ id: id(next++), date, description,
    original_description: description, amount_cents, ...fields });
  const pair = (label, cents, extra = {}, bank = {}) => [posting(label, cents, extra),
    posting(label, cents, { plaid_transaction_id: id(next), ...bank })];
  const authorization = '2026-12-14';
  const oldAuthorization = '2026-12-12';
  const genericDescriptions = [
    'MOBILE CHECK DEPOSIT', 'REMOTE DEPOSIT CAPTURE #1234', 'BANK INTEREST', 'SAVINGS INTEREST CREDITED',
    'ATM CASH DEPOSIT', 'RDC DEPOSIT', 'MOBILE_CHECK_DEPOSIT_8732', 'INTEREST PAID ON SAVINGS', 'DIRECT DEPOSIT POSTED 5512',
    'ONLINE_TRANSFER_SAVINGS_1234', 'PAYMENT_RECEIVED_1234', 'XFER_9981', 'ACH DEPOSIT [removed]', 'ACH DEPOSIT ACCT XXXX1234',
  ];
  await insertCreditEvidence(db, target, [
    ...pair('Fictional Mill Payroll', 8000),
    ...pair('ACH Deposit 1234', 8001),
    ...pair('Fictional Mill Transfer', 8002),
    ...pair('Fictional Mill Refund', 8003, {}, { date: '2026-12-21' }),
    ...pair('Fictional Market Refund', 8004, { original_description: null }),
    ...pair('Fictional Mill Credit', 8005, {}, { plaid_category: { primary: 'TRANSFER_IN' } }),
    ...pair('Fictional Mill Refund', 8006, { is_pending: true }),
    ...pair('Fictional Mill Refund', 8007, {}, { amount_overridden: true }),
    ...pair('Fictional Mill Refund', 8008, {}, { original_description: 'Fictional Depot Refund' }),
    ...pair('Fictional Mill Refund', 8009, { currency: 'CAD' }),
    ...pair('Fictional Mill Refund', 8010, { plaid_transaction_id: 'second-independent-bank-credit' }),
    ...pair('ACH DD 1234', 8011),
    ...pair('Fictional Lake Payroll', 8012, {}, { authorized_date: authorization }),
    ...pair('Fictional Bay Payroll', 8013),
    ...pair('Fictional Cove Payroll', 8014, {}, { authorized_date: oldAuthorization }),
    posting('Fictional Cove Payroll', 8014, { date: oldAuthorization }),
    ...pair('Fictional Coast Payroll', 8015, { date: authorization }, { authorized_date: authorization }),
    ...pair('MOBILE CHECK DEPOSIT Fictional Harbour', 8016),
    ...pair('ACH CREDIT REFUND · Fictional Depot', 8017),
    ...pair('Fictional Bank Interest', 8018),
    ...pair('MOBILE CHECK DEPOSIT Fictional Harbour REF 12', 8019, {}, {
      original_description: 'MOBILE CHECK DEPOSIT Fictional Harbour REF 34',
    }),
    ...genericDescriptions.flatMap((label, index) => pair(label, 8020 + index)),
  ]);
  await insertCreditEvidence(db, id(3431), pair('Fictional Mill Payroll', 8000));
  await asOwner(db);
  const range = [date, date];
  assert.deepEqual(await readTransactionOverlaps(db, id(3431), range), []);
  const read = () => readTransactionOverlaps(db, target, range);
  const seen = pairs => pairs.map(({ entries: [entry], evidence }) => [entry.amount_cents, evidence])
    .sort(([first], [second]) => first - second);
  const eligible = await read();
  const unambiguous = [[8014, 'same-date'], [8015, 'authorization-date'], [8016, 'same-date'],
    [8017, 'same-date'], [8018, 'same-date']];
  assert.deepEqual(seen(eligible), [[8000, 'same-date'], [8012, 'same-date'], [8013, 'same-date'], ...unambiguous]);
  await db.exec('reset role');
  await insertCreditEvidence(db, target, [
    posting('Fictional Mill Payroll', 8000, { date: '2026-12-21', plaid_transaction_id: 'separate-equal-deposit' }),
    posting('Fictional Lake Payroll', 8012, { date: authorization }),
    posting('Fictional Bay Payroll', 8013, {
      date: '2026-12-26', authorized_date: date, plaid_transaction_id: 'separate-authorization-deposit',
    }),
  ]);
  await asOwner(db);
  assert.deepEqual(seen(await read()), unambiguous);
  for (const { entries } of eligible.filter(({ entries: [entry] }) => entry.amount_cents < 8014)) {
    const bank = entries.find(({ source }) => source === 'bank');
    const extra = entries.find(({ source }) => source === 'other');
    await assert.rejects(hideTransactionOverlap(db, bank, extra, target, 'private', range), { code: '40001' });
  }
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1 and is_hidden', [target])).rows[0].count, 0);
  await assert.rejects(db.query('select * from mintea_statement_import.depository_credit_overlap_candidates($1,$2,$3,$4,$5)',
    [target, household, 'USD', ...range]), { code: '42501' });
}));

test('a pending bank credit can block hiding an otherwise matching depository credit', () => withDb(async db => {
  const target = id(3490);
  await insertAppleCardFixtureAccount(db, target, { ...lateCreditAccount, type: 'depository', subtype: 'checking',
    visibility: 'private', plaid_account_id: 'fixture-pending-credit' });
  const credit = { date, description: 'Fictional Mill Payroll', original_description: 'Fictional Mill Payroll', amount_cents: 8000 };
  await insertCreditEvidence(db, target, [
    { ...credit, id: id(3491) }, { ...credit, id: id(3492), plaid_transaction_id: 'fictional-posted-credit' },
  ]);
  await asOwner(db);
  const [review] = await readTransactionOverlaps(db, target);
  const keep = review.entries.find(({ source }) => source === 'bank');
  const extra = review.entries.find(({ source }) => source === 'other');
  await db.exec('reset role');
  await insertCreditEvidence(db, target, [{ ...credit, id: id(3493), date: '2026-12-26', authorized_date: date,
    plaid_transaction_id: 'fictional-pending-credit', is_pending: true }]);
  await asOwner(db);
  assert.deepEqual(await readTransactionOverlaps(db, target, [date, date]), []);
  await assert.rejects(hideTransactionOverlap(db, keep, extra, target, 'private', [date, date]), { code: '40001' });
  assert.equal((await db.query('select is_hidden from public.transactions where id = $1', [extra.id])).rows[0].is_hidden, false);
}));

test('card credit overlaps exclude weaker, ineligible, and out-of-scope evidence', () => withDb(async (db) => {
  const target = id(3210);
  await insertAppleCardFixtureAccount(db, id(3211), appleCardAccount);
  let nextId = 3220;
  const fixtures = [];
  function pair(description, amount, extra = {}, bank = {}) {
    fixtures.push(
      { id: id(nextId++), date, description, amount_cents: amount, ...extra },
      { id: id(nextId++), date, description, amount_cents: amount, plaid_transaction_id: `fixture-${nextId}`, ...bank },
    );
  }
  pair('Book shop merchandise credit', 1001);
  pair('Bike repair refund', 1002, {}, { date: '2026-12-27' });
  pair('Apple Card Payment', 1003, {}, { date: '2026-12-29', authorized_date: date, plaid_category: paymentClassification });
  pair('Card Payment', 1004, {}, { date: '2026-12-22', plaid_category: paymentClassification });
  pair('Card Payment', 1005);
  pair('Card Payment', 1006, {}, { description: 'Credit Card Payment', plaid_category: paymentClassification });
  pair('CARD PAYMENT - 9876', 1007, {}, { plaid_category: paymentClassification });
  pair('Statement credit', 1008);
  pair('Duplicate provider refunds', 1009, { plaid_transaction_id: 'independent-provider' });
  pair('Two unlinked source refunds', 1010, {}, { plaid_transaction_id: null });
  pair('Opposite sign refund', 1011, {}, { amount_cents: -1011 });
  pair('Wrong currency refund', 1012, {}, { currency: 'CAD' });
  pair('Nonmatching ledger currency', 1013, { currency: 'CAD' }, { currency: 'CAD' });
  pair('Pending refund', 1014, {}, { is_pending: true });
  pair('Hidden refund', 1015, { is_hidden: true });
  pair('Deleted refund', 1016, { deleted_at: '2026-12-20T20:00:00Z' });
  pair('Split refund', 1017, { has_splits: true });
  pair('Edited amount refund', 1018, {}, { amount_overridden: true });
  pair('Edited date refund', 1019, {}, { date_overridden: true });
  pair('Oversized refund', '9007199254740992');
  pair('Already linked credit', 1020);
  const linkedExtra = fixtures.at(-2).id;
  pair('Card Payment', 1021, {}, { plaid_category: { ...paymentClassification, confidence_level: 'LOW' } });
  pair('Card Payment', 1022, {}, { plaid_category: { ...paymentClassification, confidence_level: 'HIGH' } });
  const linkedCompetitor = id(nextId++);
  fixtures.push({ id: linkedCompetitor, date, description: 'Card Payment', amount_cents: 1022,
    plaid_transaction_id: 'separate-matched-payment', plaid_category: paymentClassification });
  pair('PAYMENT', 1023, {}, { plaid_category: paymentClassification });
  pair('PAYMENT', 1024);
  const fundingEntry = id(3299);
  const otherFundingEntry = id(3298);
  await insertCreditEvidence(db, target, fixtures);
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, currency, description)
    values ($1, $3, $4, $5, -1020, 'USD', 'Matched withdrawal'), ($2, $3, $4, $5, -1022, 'USD', 'Matched withdrawal')`,
  [fundingEntry, otherFundingEntry, household, account, date]);
  for (const [withdrawal, credit] of [[fundingEntry, linkedExtra], [otherFundingEntry, linkedCompetitor]]) {
    await db.query(`update transactions set transfer_pair_id = case when id = $1 then $2 else $1 end
      where id in ($1, $2)`, [withdrawal, credit]);
  }
  await insertCreditEvidence(db, id(3211), fixtures.slice(0, 2).map((entry, index) => ({
    ...entry, id: id(3300 + index), plaid_transaction_id: index ? 'unexpected-manual-bank-id' : null,
  })));
  await db.query('update profiles set household_id = $1 where id = $2', [household, other]);
  await asOwner(db);
  const qualified = (await readTransactionOverlaps(db, target)).map(({ entries, evidence }) => [entries[0].amount_cents, evidence]);
  assert.deepEqual(qualified.sort(([first], [second]) => first - second),
    [[1001, 'same-date'], [1002, 'nearby-bank-posting'], [1003, 'card-payment'], [1006, 'card-payment'], [1023, 'card-payment']]);
  assert.deepEqual(await readTransactionOverlaps(db, id(3211)), []);
  const [{ entries: [first, second], account_visibility: visibility }] = await readTransactionOverlaps(db, target);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [other]);
  assert.ok((await db.query('select id from accounts where id = $1', [target])).rows.length, 'The other member can see the Family account');
  await assert.rejects(readTransactionOverlaps(db, target), { code: '42501' });
  await assert.rejects(hideTransactionOverlap(db, first, second, target, visibility), { code: '42501' });
  await asOwner(db);
  await assert.rejects(readTransactionOverlaps(db, privateAccount), { code: '42501' });
  await assert.rejects(db.query('select * from mintea_statement_import.card_credit_overlap_candidates($1,$2,$3,$4,$5)',
    [target, household, 'USD', ...overlapRange]), { code: '42501' });
  await db.exec('reset role');
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
  await asOwner(db);
  await assert.rejects(readTransactionOverlaps(db, target), { code: '42501' });
  await assert.rejects(hideTransactionOverlap(db, first, second, target, visibility), { code: '42501' });
}, { seedFamily: async db => {
  await priorMember(db);
  await insertAppleCardFixtureAccount(db, id(3210), lateCreditAccount);
} }));

test('late card credit review rejects stale evidence and competing occurrences outside the selected date range', () => withDb(async (db) => {
  const target = id(3310);
  await insertCreditEvidence(db, target, [
    { id: id(3311), date: '2026-12-21', amount_cents: 900, description: 'Repair store refund' },
    { id: id(3312), date: '2026-12-28', amount_cents: 900, description: 'Repair store refund', plaid_transaction_id: 'repair-refund' },
    { id: id(3313), date: '2026-12-21', amount_cents: 5100, description: 'Credit Card Payment' },
    { id: id(3314), date: '2026-12-22', amount_cents: 5100, description: 'Credit Card Payment',
      plaid_transaction_id: 'credit-payment', plaid_category: paymentClassification },
  ]);
  await asOwner(db);
  const selectPairs = () => readTransactionOverlaps(db, target);
  const initialPairs = await selectPairs();
  const refundPair = initialPairs.find(({ entries }) => entries[0].amount_cents === 900);
  const paymentPair = initialPairs.find(({ entries }) => entries[0].amount_cents === 5100);
  assert.equal(refundPair.evidence, 'nearby-bank-posting');
  assert.equal(paymentPair.evidence, 'card-payment');
  const [refundExtra, refundKeep] = refundPair.entries;
  const [paymentExtra, paymentKeep] = paymentPair.entries;
  await db.query("update transactions set notes = 'Updated after review' where id = $1", [refundKeep.id]);
  await assert.rejects(hideTransactionOverlap(db, refundKeep, refundExtra, target, refundPair.account_visibility), { code: '40001' });
  const { entries: [freshExtra, freshKeep] } = (await selectPairs()).find(({ entries }) => entries[0].amount_cents === 900);
  await db.exec('reset role');
  await insertCreditEvidence(db, target, [
    { id: id(3315), date: '2027-01-03', amount_cents: 900, description: 'Repair store refund' },
    { id: id(3316), date: '2026-12-27', amount_cents: 5100, description: 'Payment' },
  ]);
  await asOwner(db);
  assert.deepEqual(await selectPairs(), []);
  await assert.rejects(hideTransactionOverlap(db, freshKeep, freshExtra, target, refundPair.account_visibility), { code: '40001' });
  await assert.rejects(hideTransactionOverlap(db, paymentKeep, paymentExtra, target, paymentPair.account_visibility), { code: '40001' });
  assert.equal((await db.query('select count(*)::int as count from transactions where account_id = $1 and is_hidden', [target])).rows[0].count, 0);
}, { seedFamily: db => insertAppleCardFixtureAccount(db, id(3310), lateCreditAccount) }));

test('reviewed card credit hide and Undo reject changes to the account audience', () => withDb(async (db) => {
  const target = id(3320);
  await insertAppleCardFixtureAccount(db, target, { ...lateCreditAccount, visibility: 'private' });
  await insertCreditEvidence(db, target, [
    { id: id(3321), date, amount_cents: 4800, description: 'Independent bike shop refund' },
    { id: id(3322), date, amount_cents: 4800, description: 'Independent bike shop refund', plaid_transaction_id: 'scope-refund' },
  ]);
  await asOwner(db);
  const visibility = next => db.query('update accounts set visibility = $2 where id = $1', [target, next]);
  const read = () => readTransactionOverlaps(db, target);
  const undo = receipt => db.query('select public.undo_ledger_bulk_change($1) as result', [receipt]);
  const hidden = async () => (await db.query('select is_hidden from transactions where id = $1', [id(3321)])).rows[0].is_hidden;

  const [privatePair] = await read();
  const [extra, keep] = privatePair.entries;
  assert.equal(privatePair.account_visibility, 'private');
  await visibility('family');
  await assert.rejects(hideTransactionOverlap(db, keep, extra, target, privatePair.account_visibility), { code: '40001' });
  assert.equal(await hidden(), false);
  const [familyPair] = await read();
  assert.equal(familyPair.account_visibility, 'family');
  const [familyExtra, familyKeep] = familyPair.entries;
  assert.notEqual(familyExtra.audience_stamp, extra.audience_stamp);
  await assert.rejects(hideTransactionOverlap(db, keep, extra, target, 'family'), { code: '40001' });
  await db.exec('reset role');
  await db.query("insert into household_members (household_id, user_id, role) values ($1, $2, 'member')", [household, other]);
  await asOwner(db);
  await assert.rejects(hideTransactionOverlap(db, familyKeep, familyExtra, target, 'family'), { code: '40001' });
  assert.equal(await hidden(), false);
  await db.exec('reset role');
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [household, other]);
  await asOwner(db);
  const receipt = await hideTransactionOverlap(db, familyKeep, familyExtra, target, familyPair.account_visibility);
  await visibility('private');
  await assert.rejects(undo(receipt), { code: '40001' });
  assert.equal(await hidden(), true);
  await visibility('family');
  await db.exec('reset role');
  await db.query("insert into household_members (household_id, user_id, role) values ($1, $2, 'member')", [household, other]);
  await asOwner(db);
  await assert.rejects(undo(receipt), { code: '40001' });
  assert.equal(await hidden(), true);
  await db.exec('reset role');
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [household, other]);
  await asOwner(db);
  const [result] = (await undo(receipt)).rows;
  assert.deepEqual(result.result.changed.map(({ id }) => id), [extra.id]);
  await visibility('private');
  await assert.rejects(undo(receipt), { code: '40001' });
  assert.equal(await hidden(), false);
}, { beforeFamilyHold: true }));

test('the statement SDK sends locked destination evidence and the Mintea request key without bank IDs', async () => {
  const calls = [];
  const client = { rpc(name, args) {
    calls.push({ name, args });
    return { single: async () => ({ data: { new_lines: [2], exact_match_lines: [], possible_match_lines: [], pending_match_lines: [],
      pending_match_deadlines: {}, inserted_count: 0, preview_changed: false, statement_saved: false }, error: null }) };
  } };
  await prepareCsvImport(client, {
    accountId: statementDestination, currency: 'CAD', rows: [{ line: 2, date, amountCents: -900, description: 'Fictional market' }],
    bankStatement: { format: 'qfx', readerId: owner, requestId: id(971), destination: statementAccount },
  });
  assert.deepEqual(calls, [{ name: 'import_reviewed_bank_statement', args: {
    p_account_id: statementDestination, p_currency: 'CAD', p_rows: [statementRow(2, -900, 'Fictional market')],
    p_format: 'qfx', p_reader_id: owner, p_request_id: id(971), p_destination: statementAccount,
  } }]);
  const afterSave = await prepareCsvImport(client, {
    accountId: statementDestination, currency: 'CAD', rows: [{ line: 2, date, amountCents: -900, description: 'Fictional market' }],
    bankStatement: { format: 'qfx', readerId: owner, requestId: id(972), previousRequestId: id(971), destination: statementAccount },
  });
  assert.equal(calls[1].args.p_previous_request_id, id(971));
  assert.equal(afterSave.statementSaved, false);
});

test('a missing receipt indicator never turns a bank statement timeout into a confirmed save', async () => {
  const client = { rpc() {
    return { single: async () => ({ data: { new_lines: [2], exact_match_lines: [], possible_match_lines: [],
      pending_match_lines: [], pending_match_deadlines: {}, inserted_count: 1, preview_changed: false }, error: null }) };
  } };
  const input = {
    accountId: statementDestination, currency: 'CAD', rows: [{ line: 2, date, amountCents: -900, description: 'Fictional market' }],
    bankStatement: { format: 'ofx', readerId: owner, requestId: id(971), destination: statementAccount },
  };
  await assert.rejects(prepareCsvImport(client, input), /confirm the statement receipt/);
  await assert.rejects(prepareCsvImport(client, input, {
    approved: [2], reviewedPossible: [], overrides: [], reviewedPending: [],
  }), /confirm the statement receipt/);
});
