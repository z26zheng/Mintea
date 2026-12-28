import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const manualRulesMigration = '20261227090000_manual_account_rules.sql';
const skipCaptureMigration = '20261227130000_skip_manual_rules_for_capture.sql';
const id = (n) => `b7fbe000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const [owner, member, home, otherHome, cash, card, shared, linked, coffee, otherCategory,
  transferCategory, merchant, otherMerchant, ruleTag, explicitTag, crossTag, source, walletSource, unclassified] =
  Array.from({ length: 19 }, (_, n) => id(n + 1));
const walletPaymentSource = id(20);
const walletPaymentCategory = id(21);
const rows = async (db, sql, args) => (await db.query(sql, args)).rows;
const one = async (db, sql, args) => (await rows(db, sql, args))[0];

async function asReader(db, reader = owner) {
  await db.exec('reset role');
  await rows(db, "select set_config('request.jwt.claim.sub', $1, false)", [reader]);
  await db.exec('set role authenticated');
}

async function withLedger(run, { beforeManualRules = false, beforeSkipCapture = false, priorShare = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon; create role authenticated; create role service_role bypassrls;
      create schema auth;
      create table auth.users(id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
      create table auth.sessions(id uuid primary key, user_id uuid, aal text, not_after timestamptz);
      create table auth.mfa_factors(user_id uuid, status text);
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true),'')::uuid $$;
      grant usage on schema auth to authenticated;
    `);
    const afterSeed = [];
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      if (beforeManualRules && file >= manualRulesMigration) break;
      if (beforeSkipCapture && file >= skipCaptureMigration) break;
      if (file >= '20261228085600') {
        afterSeed.push(file);
        continue;
      }
      let sql = await readFile(new URL(file, migrations), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      try {
        await db.exec(sql);
      } catch (error) {
        throw new Error(`Migration ${file} failed: ${error.message}`, { cause: error });
      }
    }
    await db.exec(`
      alter table auth.users disable trigger on_auth_user_created;
      insert into auth.users (id, email) values ('${owner}', 'rule-owner@example.test'), ('${member}', 'rule-member@example.test');
      alter table auth.users enable trigger on_auth_user_created;
      insert into households (id, name) values ('${home}', 'Private rule fixture'), ('${otherHome}', 'Other home');
      insert into profiles (id, household_id, currency) values ('${owner}', '${home}', 'USD'), ('${member}', '${home}', 'USD');
      insert into household_members (household_id, user_id, role) values
        ('${home}', '${owner}', 'owner'), ('${home}', '${member}', 'member');
      insert into accounts (id, household_id, owner_user_id, name, type, visibility, is_manual) values
        ('${cash}', '${home}', '${owner}', 'Cash', 'depository', 'private', true),
        ('${card}', '${home}', '${owner}', 'Card', 'credit', 'private', true),
        ('${shared}', '${home}', '${owner}', 'Shared cash', 'depository', 'family', true),
        ('${linked}', '${home}', '${owner}', 'Linked-style cash', 'depository', 'private', false);
      insert into category_groups (id, household_id, name, type) values
        ('${id(101)}', '${home}', 'Expenses', 'expense'), ('${id(102)}', '${home}', 'Transfers', 'transfer');
      insert into categories (id, household_id, group_id, name, system_key) values
        ('${coffee}', '${home}', '${id(101)}', 'Coffee', null),
        ('${otherCategory}', '${home}', '${id(101)}', 'Meals', null),
        ('${transferCategory}', '${home}', '${id(102)}', 'Transfer', 'transfer');
      insert into categories (id, household_id, group_id, name, system_key, is_system) values
        ('${walletPaymentCategory}', '${home}', '${id(102)}', 'Credit Card Payment', 'credit_card_payment', true);
      insert into merchants (id, household_id, account_id, name) values
        ('${merchant}', '${home}', '${cash}', 'Espresso Shop'), ('${otherMerchant}', '${home}', '${cash}', 'Another Shop');
      insert into tags (id, household_id, name) values
        ('${ruleTag}', '${home}', 'Keep receipt'), ('${explicitTag}', '${home}', 'User tag'), ('${crossTag}', '${otherHome}', 'Foreign tag');
      insert into transactions (id, household_id, account_id, date, description, original_description, amount_cents,
         merchant_id, category_id, needs_review) values
        ('${source}', '${home}', '${cash}', '2026-02-01', 'Renamed cafe', '  CAFE   EXAMPLE  ', -600, '${merchant}', '${coffee}', false),
        ('${walletSource}', '${home}', '${card}', '2026-02-01', 'Wallet Store', null, -600, null, '${coffee}', false),
        ('${walletPaymentSource}', '${home}', '${card}', '2026-02-02', 'Wallet Payment', null, 900, null, null, false),
        ('${unclassified}', '${home}', '${cash}', '2026-02-02', 'Cafe Example', 'Cafe Example', -600, null, null, false);
    `);
    // Only a pre-pause reader can make a formerly private account shared.
    // All subsequent rule lookups run with the current hold installed.
    const upgrade = async () => {
      for (const file of afterSeed) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
      afterSeed.length = 0;
    };
    if (!priorShare) await upgrade();
    await asReader(db);
    await run(db, upgrade);
    assert.equal(afterSeed.length, 0);
  } finally {
    await db.close();
  }
}

const scope = { tx: source, account: cash, raw: 'CAFE   EXAMPLE', merchant, category: coffee, tag: ruleTag, flag: true };

async function createRule(db, changes = {}) {
  const request = { ...scope, ...changes };
  const revision = request.revision ?? (await one(db, 'select updated_at::text as revision from transactions where id = $1', [request.tx]))?.revision;
  return (await one(db, 'select create_manual_account_rule($1,$2,$3,$4,$5,$6,$7,$8) as rule', [
    request.tx, revision ?? '2026-02-01T00:00:00Z', request.account, request.raw,
    request.merchant, request.category, request.tag, request.flag,
  ])).rule;
}

const getEntry = (db, entry) => one(db, `select t.merchant_id, t.category_id, t.category_overridden, t.needs_review,
  array(select x.tag_id from transaction_tags x where x.transaction_id = t.id order by x.tag_id) as tags
  from transactions t where t.id = $1`, [entry]);
const getPosted = (db, account, date) => one(db, 'select id from transactions where account_id = $1 and date = $2', [account, date])
  .then((result) => getEntry(db, result.id));

const capture = (db, n, { account = cash, kind = 'expense', description = 'cafe example', category = null,
  tags = [], counterpart = null, visibility = 'private', skipSavedRules } = {}) => {
  const args = [home, 'manual-rule-fixture-' + n, kind, account, 'USD', '2026-03-02', 600, description,
    null, category, tags, counterpart, visibility, 'private'];
  if (skipSavedRules !== undefined) args.push(skipSavedRules);
  const placeholders = args.map((_, index) => '$' + (index + 1)).join(',');
  return one(db, `select * from capture_manual_transaction(${placeholders})`, args);
};

const entry = { merchant_id: merchant, category_id: coffee, category_overridden: false, needs_review: true, tags: [ruleTag] };
const unchanged = { merchant_id: null, category_id: null, category_overridden: false, needs_review: false, tags: [] };

function line(n, date, description = 'Imported label', raw = 'Cafe Example', patch = {}) {
  return { line: n, date, description, original_description: raw, amount_cents: -600, ...patch };
}

function csv(db, data, approved = null) {
  return one(db, 'select * from import_reviewed_csv_transactions_v3($1,$2,$3,$4,$5,$6,$7)',
    [cash, 'USD', JSON.stringify(data), approved, [], [], []]);
}

async function reviewedCsvCategory(db) {
  const category = await one(db, `select c.id as category_id, c.name, c.updated_at::text as updated_at,
    g.id as group_id, g.name as group_name, g.type as group_type
    from categories c join category_groups g on g.id = c.group_id where c.id = $1`, [otherCategory]);
  return { destination: { name: 'Cash', owner_user_id: owner, household_id: home, visibility: 'private',
    type: 'depository' }, assignments: [{ line: 2, ...category }] };
}

function categorizedCsv(db, data, reviewed, approved, { possible = [], overrides = [] } = {}) {
  return one(db, 'select * from import_reviewed_csv_transactions_v4($1,$2,$3,$4,$5,$6,$7,$8)',
    [cash, 'USD', JSON.stringify(data), approved, possible, overrides, [], JSON.stringify(reviewed)]);
}

function file(db, { account = cash, format = 'ofx', request, data, approved = null }) {
  const destination = { name: account === cash ? 'Cash' : 'Card', owner_user_id: owner, household_id: home,
    visibility: 'private', type: account === cash ? 'depository' : 'credit',
    is_manual: true, plaid_item_id: null, plaid_account_id: null };
  const rpc = format === 'apple-card' ? 'import_reviewed_apple_card' : 'import_reviewed_bank_statement';
  return one(db, `select * from ${rpc}($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)`,
    [account, 'USD', JSON.stringify(data), format, owner, request, JSON.stringify(destination), approved, [], [], []]);
}

test('manual rule creation checks the saved raw match, revision, private ownership, and reviewed actions', () => withLedger(async (db) => {
  await assert.rejects(createRule(db, { raw: 'Renamed cafe' }), /saved transaction changed/);
  await assert.rejects(createRule(db, { raw: 'CAFE EXAMPLE' }), /saved transaction changed/);
  await assert.rejects(createRule(db, { revision: '2026-02-01T00:00:00Z' }), /saved transaction changed/);
  await assert.rejects(createRule(db, { merchant: otherMerchant }), /already saved/);
  await assert.rejects(createRule(db, { category: otherCategory }), /already saved/);
  await assert.rejects(createRule(db, { tag: crossTag }), /tag from this household/);
  await assert.rejects(createRule(db, { merchant: null, category: null, tag: null, flag: false }), /at least one rule action/);
  for (const account of [shared, linked]) await assert.rejects(createRule(db, { account }), /account is unavailable/);
  await asReader(db, member);
  await assert.rejects(createRule(db), /account is unavailable/);
  await db.exec('reset role');
  await rows(db, "insert into auth.mfa_factors values ($1,'verified')", [owner]);
  await asReader(db);
  await assert.rejects(createRule(db), /Verify your authenticator/);
  await db.exec('reset role');
  await rows(db, 'delete from auth.mfa_factors where user_id = $1', [owner]);
  const permissions = await one(db, `select
    has_column_privilege('authenticated', 'public.transaction_rules', 'manual_account_only', 'INSERT, UPDATE') as marker_write,
    has_table_privilege('authenticated', 'public.manual_transaction_requests', 'INSERT, UPDATE') as forge_capture,
    has_function_privilege('service_role', 'public.create_manual_account_rule(uuid,timestamptz,uuid,text,uuid,uuid,uuid,boolean)', 'EXECUTE') as service_create`);
  assert.deepEqual(permissions, { marker_write: false, forge_capture: false, service_create: false });
  await asReader(db);
  const rule = await createRule(db);
  await assert.rejects(createRule(db), { code: '23505', message: /rule already exists/ });
  assert.deepEqual(await one(db, `select manual_account_only, match_direction, match_currency,
    match_description, merchant_id, category_id, tag_id, flag_for_review from transaction_rules where id = $1`, [rule]),
  { manual_account_only: true, match_direction: 'outflow', match_currency: 'USD', match_description: 'CAFE   EXAMPLE',
    merchant_id: merchant, category_id: coffee, tag_id: ruleTag, flag_for_review: true });
  assert.deepEqual(await getEntry(db, unclassified), unchanged);
  assert.deepEqual(await one(db, `select transaction_rule_matches(rule, 'cafe example', -600, 'USD') as legacy_match
    from transaction_rules rule where id = $1`, [rule]), { legacy_match: false });
  const history = await one(db, 'select * from transaction_rule_history_preview($1)', [rule]);
  assert.equal(history.matched_transaction_count, 0);
  const revision = (await one(db, 'select updated_at::text as revision from transaction_rules where id = $1', [rule])).revision;
  const review = await one(db, 'select * from review_transaction_rule_history_v2($1,$2)', [rule, revision]);
  assert.equal(review.review_id, null);
  assert.deepEqual(review.samples, []);
}));

test('manual settings reject an impossible currency and still match entries and statements in the account currency', () => withLedger(async (db) => {
  const rule = await createRule(db);
  const { revision } = await one(db, 'select updated_at::text as revision from transaction_rules where id = $1', [rule]);
  const edit = (currency) => one(db, `select match_currency, match_min_cents from
    update_transaction_rule_settings($1,$2,'outflow',500,null,$3,true)`, [rule, revision, currency]);
  await assert.rejects(edit('CAD'), { code: '22023', message: /manual account currency/ });
  assert.deepEqual(await edit('USD'), { match_currency: 'USD', match_min_cents: 500 });
  const matching = await capture(db, 'correct-unit');
  assert.deepEqual(await getEntry(db, matching.transaction_id), entry);
  const date = '2026-05-18';
  await csv(db, [line(2, date)], [2]);
  assert.deepEqual(await getPosted(db, cash, date), entry);
}));

test('rule lookup finds the exact PostgreSQL Unicode match for current private transactions', () => withLedger(async (db, upgrade) => {
  await db.exec('reset role');
  await rows(db, 'update transactions set original_description = $2 where id = $1', [source, '  ΟΣ  ']);
  await rows(db, 'update transactions set original_description = $2 where id = $1', [unclassified, 'οσ']);
  await rows(db, 'update transactions set original_description = $2 where id = $1', [walletSource, 'ΟΣ']);
  await asReader(db);

  const readRule = (transactionId, revision) => rows(db, 'select * from read_manual_account_rule($1,$2)', [transactionId, revision]);
  const lookup = async (transactionId) => {
    const { revision } = await one(db, 'select updated_at::text as revision from transactions where id = $1', [transactionId]);
    return readRule(transactionId, revision);
  };
  assert.deepEqual(await lookup(source), []);
  const rule = await createRule(db, { raw: 'ΟΣ' });
  assert.deepEqual(await lookup(source), [{ id: rule, manual_account_only: true }]);
  assert.deepEqual(await lookup(unclassified), [{ id: rule, manual_account_only: true }]);
  assert.deepEqual(await lookup(walletSource), []);
  assert.deepEqual(await readRule(source, '2026-02-01T00:00:00Z'), []);

  await db.exec('reset role');
  await rows(db, "update accounts set visibility = 'family' where id = $1", [cash]);
  await upgrade();
  await asReader(db, member);
  assert.deepEqual(await lookup(source), []);
}, { priorShare: true }));

test('only future eligible captures use an opted-in rule, including after tags are finalized', () => withLedger(async (db, upgrade) => {
  const legacy = await one(db, 'select * from save_transaction_rule($1,$2,$3,false)', [source, merchant, coffee]);
  await assert.rejects(createRule(db), { code: '23505' });
  const legacyCapture = await capture(db, 'legacy');
  assert.deepEqual(await getEntry(db, legacyCapture.transaction_id), unchanged);
  const legacyRevision = await one(db, 'select updated_at::text as revision from transaction_rules where id = $1', [legacy.rule_id]);
  await rows(db, "select * from apply_reviewed_transaction_rule_action($1,$2,'delete')", [legacy.rule_id, legacyRevision.revision]);

  const earlier = await capture(db, 'old');
  const rule = await createRule(db);
  assert.deepEqual(await capture(db, 'old'), earlier);
  assert.deepEqual(await getEntry(db, earlier.transaction_id), unchanged);
  const matching = await capture(db, 'new');
  assert.deepEqual(await getEntry(db, matching.transaction_id), entry);
  const chosen = await capture(db, 'explicit', { category: otherCategory, tags: [explicitTag] });
  assert.deepEqual(await getEntry(db, chosen.transaction_id), { ...entry, category_id: otherCategory, tags: [explicitTag] });
  const income = await capture(db, 'income', { kind: 'income' });
  assert.deepEqual(await getEntry(db, income.transaction_id), unchanged);
  const different = await capture(db, 'other', { account: card });
  assert.deepEqual(await getEntry(db, different.transaction_id), unchanged);
  const transfer = await capture(db, 'transfer', { kind: 'transfer', counterpart: card });
  for (const entryId of [transfer.transaction_id, transfer.counterpart_id]) {
    assert.deepEqual(await getEntry(db, entryId), { ...unchanged, category_id: transferCategory });
  }
  const revision = (await one(db, 'select updated_at::text as revision from transaction_rules where id = $1', [rule])).revision;
  await rows(db, "select * from apply_reviewed_transaction_rule_action($1,$2,'disable')", [rule, revision]);
  const disabled = await capture(db, 'disabled');
  assert.deepEqual(await getEntry(db, disabled.transaction_id), unchanged);
  await assert.rejects(rows(db, 'select * from save_transaction_rule($1,$2,$3,false)', [source, merchant, coffee]),
    /Create a new manual rule/);

  await db.exec('reset role');
  await rows(db, "update accounts set visibility = 'family' where id = $1", [cash]);
  await upgrade();
  await rows(db, 'update transaction_rules set enabled = true where id = $1', [rule]);
  await asReader(db);
  const nowShared = await capture(db, 'shared', { visibility: 'family' });
  assert.deepEqual(await getEntry(db, nowShared.transaction_id), unchanged);
  await asReader(db, member);
  assert.deepEqual(await rows(db, 'select id from transaction_rules where id = $1', [rule]), []);
  await assert.rejects(rows(db, "select * from apply_reviewed_transaction_rule_action($1,$2,'delete')", [rule, revision]));
}, { priorShare: true }));

test('a capture exception keeps the receipt choice, leaves the rule active and accepts old receipts', () =>
  withLedger(async (db) => {
    await createRule(db);
    const old = await capture(db, 'before-skip-migration');
    await db.exec('reset role');
    await db.exec(await readFile(new URL(skipCaptureMigration, migrations), 'utf8'));
    await asReader(db);
    assert.deepEqual(await capture(db, 'before-skip-migration'), old);
    await assert.rejects(capture(db, 'before-skip-migration', { skipSavedRules: true }), { code: '23505' });

    const opts = { skipSavedRules: true };
    const skipped = await capture(db, 'skip-once', opts);
    assert.deepEqual(await getEntry(db, skipped.transaction_id),
      { merchant_id: null, category_id: null, category_overridden: false, needs_review: false, tags: [] });
    assert.deepEqual(await capture(db, 'skip-once', opts), skipped);
    await assert.rejects(capture(db, 'skip-once'), { code: '23505' });

    const labelled = await capture(db, 'skip-with-details', { ...opts, category: otherCategory, tags: [explicitTag] });
    const saved = await getEntry(db, labelled.transaction_id);
    assert.equal(saved.merchant_id, null);
    assert.equal(saved.category_id, otherCategory);
    assert.equal(saved.needs_review, false);
    assert.deepEqual(saved.tags, [explicitTag]);
    assert.deepEqual(await getEntry(db, (await capture(db, 'after-skip')).transaction_id), entry);
    for (const kind of ['income', 'expense']) {
      const payment = await capture(db, 'transfer-category-' + kind, { kind, category: transferCategory });
      assert.equal(payment.counterpart_id, null);
      assert.deepEqual(await getEntry(db, payment.transaction_id), { ...unchanged, category_id: transferCategory });
    }

    for (const ineligible of [
      { account: shared, visibility: 'family' }, { account: linked }, { kind: 'transfer', counterpart: card },
      { visibility: 'unreviewed' }, { category: transferCategory }, { skipSavedRules: null },
    ]) {
      await assert.rejects(capture(db, 'ineligible-skip', { ...opts, ...ineligible }), { code: '22023' });
    }
    await asReader(db, member);
    await assert.rejects(capture(db, 'member-skip', { ...opts, account: shared, visibility: 'family' }), { code: '22023' });
  }, { beforeSkipCapture: true }));

test('sharing a manual account leaves both old and current rule editors private to its owner', () => withLedger(async (db, upgrade) => {
  const rule = await createRule(db);
  const { revision } = await one(db, 'select updated_at::text as revision from transaction_rules where id = $1', [rule]);
  await db.exec('reset role');
  await rows(db, "update accounts set visibility = 'family' where id = $1", [cash]);
  await upgrade();
  await asReader(db, member);
  assert.deepEqual(await rows(db, 'select id from transactions where id = $1', [source]), [{ id: source }]);
  assert.deepEqual(await rows(db, 'select * from transaction_rule_history_preview($1)', [rule]), []);
  assert.equal((await one(db, 'select * from transaction_rule_preview($1)', [source])).existing_rule_id, null);
  for (const apply of [false, true]) {
    await assert.rejects(rows(db, 'select * from save_transaction_rule($1,$2,$3,$4)', [source, merchant, coffee, apply]),
      /Transaction not found/);
  }
  for (const [sql, args] of [
    ['review_transaction_rule_history_v2($1,$2)', [rule, revision]],
    ['review_transaction_rule_history($1)', [rule]],
    ['apply_reviewed_transaction_rule_history($1,$2)', [rule, id(401)]],
    ['update_transaction_rule_settings($1,$2,\'any\',null,null,null,true)', [rule, revision]],
    ['update_transaction_rule_conditions($1,$2,\'any\',null,null,null)', [rule, revision]],
    ['update_transaction_rule_tag($1,$2,null)', [rule, revision]],
    ['apply_reviewed_transaction_rule_action($1,$2,\'disable\')', [rule, revision]],
  ]) await assert.rejects(rows(db, 'select * from ' + sql, args), /Rule not found|rule is unavailable|rule changed or is unavailable/);

  await asReader(db);
  assert.equal((await one(db, 'select * from transaction_rule_history_preview($1)', [rule])).matched_transaction_count, 0);
  const paused = await one(db, "select * from apply_reviewed_transaction_rule_action($1,$2,'disable')", [rule, revision]);
  assert.equal(paused.enabled, false);
  assert.equal(paused.tag_id, ruleTag);
}, { priorShare: true }));

test('CSV, reviewed bank files and Apple Card apply only to their newly inserted rows', () => withLedger(async (db) => {
  const cashRule = await createRule(db);
  await createRule(db, { tx: walletSource, account: card, raw: 'Wallet Store', merchant: null });
  const csvWithEvidence = (data, approved = null, { possible = [], overrides = [], category = null, evidence = null } = {}) =>
    one(db, 'select * from import_reviewed_csv_transactions_v5($1,$2,$3,$4,$5,$6,$7,$8,$9)',
      [cash, 'USD', JSON.stringify(data), approved, possible, overrides, [], category && JSON.stringify(category), evidence && JSON.stringify(evidence)]);
  const csvRows = [line(2, '2026-03-05'), line(3, '2026-03-06', 'Hidden', 'Cafe Example', { hidden: true }),
    line(4, '2026-03-08', 'Transfer', 'Cafe Example', { transfer_candidate: true })];
  assert.equal((await csvWithEvidence(csvRows)).inserted_count, 0);
  assert.equal((await csvWithEvidence(csvRows, [2, 3, 4])).inserted_count, 3);
  assert.deepEqual(await getPosted(db, cash, '2026-03-05'), entry);
  assert.deepEqual(await getPosted(db, cash, '2026-03-06'), { ...unchanged, needs_review: true });
  assert.deepEqual(await getPosted(db, cash, '2026-03-08'), { ...unchanged, needs_review: true });
  assert.equal((await csv(db, csvRows, [2, 3, 4])).inserted_count, 0);

  const reviewed = await reviewedCsvCategory(db);
  const categorized = [line(2, '2026-03-07'), line(3, '2026-03-09', 'Transfer again', 'Cafe Example', { transfer_candidate: true })];
  const preview = await csvWithEvidence(categorized);
  assert.deepEqual(preview.possible_match_lines, [2, 3]);
  const stale = await csvWithEvidence(categorized, [2, 3], { category: reviewed });
  assert.equal(stale.preview_changed, true);
  assert.equal(stale.inserted_count, 0);
  const result = await csvWithEvidence(categorized, [2, 3], {
    possible: preview.possible_match_lines, overrides: [2, 3], category: reviewed, evidence: preview.possible_match_evidence,
  });
  assert.equal(result.inserted_count, 2);
  assert.deepEqual(await getPosted(db, cash, '2026-03-07'), { ...entry, category_id: otherCategory, category_overridden: true });
  assert.deepEqual(await getPosted(db, cash, '2026-03-09'), { ...unchanged, needs_review: true });

  const matchedRule = (transaction) => rows(db, 'select * from read_manual_account_rule($1,$2)',
    [transaction.id, transaction.updated_at]);
  const snapshot = async (date, account = cash) => {
    const { id: transactionId } = await one(db, 'select id from transactions where account_id = $1 and date = $2', [account, date]);
    return (await one(db, 'select * from read_reviewed_transaction_edit_snapshot($1)', [transactionId])).transaction;
  };
  for (const date of ['2026-03-08', '2026-03-09']) {
    const transaction = await snapshot(date);
    assert.equal(transaction.source_transfer, true);
    assert.equal(transaction.transfer_pair_id, null);
    assert.deepEqual(await matchedRule(transaction), []);
    await assert.rejects(createRule(db, { tx: transaction.id, revision: transaction.updated_at,
      raw: 'Cafe Example', merchant: null, category: null }), { code: '40001', message: /saved transaction changed/ });
  }
  const regularEntry = await snapshot('2026-03-05');
  assert.equal(regularEntry.source_transfer, false);
  assert.deepEqual(await matchedRule(regularEntry), [{ id: cashRule, manual_account_only: true }]);

  const statement = { request: id(200), data: [line(2, '2026-03-11')], approved: [2] };
  assert.equal((await file(db, statement)).inserted_count, 1);
  assert.deepEqual(await getPosted(db, cash, '2026-03-11'), entry);
  assert.equal((await file(db, statement)).statement_saved, true);
  assert.equal((await one(db, "select count(*)::int as count from transactions where account_id = $1 and date = '2026-03-11'", [cash])).count, 1);

  const wallet = { account: card, format: 'apple-card', request: id(201), approved: [2],
    data: [line(2, '2026-03-12', 'Wallet Store', 'Wallet Store')] };
  assert.equal((await file(db, wallet)).inserted_count, 1);
  assert.deepEqual(await getPosted(db, card, '2026-03-12'), { ...entry, merchant_id: null });
  assert.equal((await snapshot('2026-03-12', card)).source_transfer, false);
  await createRule(db, { tx: walletPaymentSource, account: card, raw: 'Wallet Payment', merchant: null, category: null });
  const payment = { ...wallet, request: id(202),
    data: [line(2, '2026-03-13', 'Wallet Payment', 'Wallet Payment', { amount_cents: 900, card_payment: true })] };
  assert.equal((await file(db, payment)).inserted_count, 1);
  assert.deepEqual(await getPosted(db, card, '2026-03-13'), { ...unchanged, category_id: walletPaymentCategory,
    category_overridden: true, needs_review: true });
  const savedPayment = await snapshot('2026-03-13', card);
  assert.equal(savedPayment.source_transfer, true);
  await db.exec('reset role');
  await rows(db, 'update transactions set category_id = null where id = $1', [savedPayment.id]);
  await asReader(db);
  const cleared = await snapshot('2026-03-13', card);
  assert.equal(cleared.category_id, null);
  assert.equal(cleared.source_transfer, true);
  assert.deepEqual(await matchedRule(cleared), []);
  await assert.rejects(createRule(db, { tx: cleared.id, revision: cleared.updated_at, account: card,
    raw: 'Wallet Payment', merchant: null, category: null }), { code: '40001', message: /saved transaction changed/ });
  assert.equal((await file(db, payment)).statement_saved, true);
  assert.equal((await snapshot('2026-03-13', card)).category_id, null);
}));

test('both CSV writers accept the transfer marker before upgrade and retry without reclassifying those rows', () => withLedger(async (db) => {
  const plain = [line(2, '2026-03-15', 'Transfer', 'Cafe Example', { transfer_candidate: true })];
  const categorized = [line(2, '2026-03-16'), line(3, '2026-03-17', 'Transfer', 'Cafe Example', { transfer_candidate: true })];
  const reviewed = await reviewedCsvCategory(db);
  assert.deepEqual((await csv(db, plain)).new_lines, [2]);
  assert.equal((await csv(db, plain, [2])).inserted_count, 1);
  assert.equal((await categorizedCsv(db, categorized, reviewed, [2, 3])).inserted_count, 2);

  await db.exec('reset role');
  await db.exec(await readFile(new URL(manualRulesMigration, migrations), 'utf8'));
  await asReader(db);
  await createRule(db);

  assert.equal((await csv(db, plain, [2])).inserted_count, 0);
  assert.equal((await categorizedCsv(db, categorized, reviewed, [2, 3])).inserted_count, 0);
  for (const date of ['2026-03-15', '2026-03-17']) {
    assert.deepEqual(await getPosted(db, cash, date), { ...unchanged, needs_review: true });
    assert.deepEqual(await one(db, 'select source_transfer from transactions where account_id = $1 and date = $2',
      [cash, date]), { source_transfer: false });
  }
  assert.deepEqual(await getPosted(db, cash, '2026-03-16'), {
    ...unchanged, category_id: otherCategory, category_overridden: true, needs_review: true,
  });
}, { beforeManualRules: true }));

test('tag and catalog cleanup and reviewed account removal still work with manual rules', () => withLedger(async (db) => {
  const cashRule = await createRule(db);
  const cardRule = await createRule(db, { tx: walletSource, account: card, raw: 'Wallet Store', merchant: null,
    tag: null, flag: false });

  await asReader(db, member);
  await rows(db, 'delete from tags where id = $1', [ruleTag]);
  await asReader(db);
  assert.deepEqual(await one(db, 'select tag_id, enabled from transaction_rules where id = $1', [cashRule]),
    { tag_id: null, enabled: true });
  const categoryRevision = (await one(db, 'select updated_at::text as revision from categories where id = $1', [coffee])).revision;
  await assert.rejects(rows(db, 'select delete_category_with_reassignment($1,$2,$3)', [coffee, categoryRevision, null]),
    /still in use/);

  await db.exec('reset role');
  await rows(db, 'delete from merchants where id = $1', [merchant]);
  assert.deepEqual(await rows(db, 'select id from transaction_rules where id = $1', [cashRule]), []);
  assert.equal((await getEntry(db, source)).merchant_id, null);
  await rows(db, 'delete from categories where id = $1', [coffee]);
  assert.deepEqual(await rows(db, 'select id from transaction_rules where id = $1', [cardRule]), []);
  assert.equal((await getEntry(db, walletSource)).category_id, null);

  await asReader(db);
  const remaining = await createRule(db, { tx: unclassified, raw: 'Cafe Example', merchant: null, category: null, tag: null });
  await assert.rejects(rows(db, 'select * from merge_duplicate_accounts($1,$2)', [cash, card]), /Both linked accounts/);
  const removal = await one(db, 'select revision, recovery_window_days from preview_manual_account_removal_v2($1)', [cash]);
  assert.equal(removal.recovery_window_days, null);
  await rows(db, 'select remove_reviewed_manual_account_v2($1,$2)', [cash, removal.revision]);
  assert.deepEqual(await rows(db, 'select id from transaction_rules where id = $1', [remaining]), []);
  await db.exec('reset role');
  assert.ok((await one(db, 'select deleted_at from accounts where id = $1', [cash])).deleted_at);
  await rows(db, 'delete from accounts where id = $1', [cash]);
  assert.deepEqual(await rows(db, 'select id from transaction_rules where id = $1', [remaining]), []);
}));
