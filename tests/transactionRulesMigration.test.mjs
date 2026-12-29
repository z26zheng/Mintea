import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const SCOPE_MIGRATION = '20261221001000_account_scoped_merchants_and_rules.sql';
const SIGNUP_HOLD = '20261228085500_review_new_account_eligibility.sql';

const ids = {
  user: '10000000-0000-4000-8000-000000000001',
  household: '10000000-0000-4000-8000-000000000002',
  otherHousehold: '10000000-0000-4000-8000-000000000003',
  account: '10000000-0000-4000-8000-000000000004',
  categoryGroup: '10000000-0000-4000-8000-000000000005',
  category: '10000000-0000-4000-8000-000000000006',
  merchant: '10000000-0000-4000-8000-000000000007',
  otherMerchant: '10000000-0000-4000-8000-000000000008',
  source: '10000000-0000-4000-8000-000000000009',
  whitespaceVariant: '10000000-0000-4000-8000-000000000010',
  similar: '10000000-0000-4000-8000-000000000011',
  deleted: '10000000-0000-4000-8000-000000000012',
  member: '10000000-0000-4000-8000-000000000013',
  sharedAccount: '10000000-0000-4000-8000-000000000014',
  memberAccount: '10000000-0000-4000-8000-000000000015',
  sharedTransaction: '10000000-0000-4000-8000-000000000016',
  memberTransaction: '10000000-0000-4000-8000-000000000017',
  ambiguousRule: '10000000-0000-4000-8000-000000000018',
  sharedRule: '10000000-0000-4000-8000-000000000019',
  privateMerchant: '10000000-0000-4000-8000-000000000020',
  orphanMerchant: '10000000-0000-4000-8000-000000000021',
};

async function applyMigrations(db, { legacy = false, beforeSignupHold } = {}) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
    grant usage on schema auth to authenticated;
    create table auth.users (
      id uuid primary key,
      email text,
      raw_user_meta_data jsonb not null default '{}'::jsonb
    );
    create function auth.uid()
    returns uuid
    language sql
    stable
    as $$ select null::uuid $$;
  `);

  const names = (await readdir(MIGRATIONS))
    .filter((name) => name.endsWith('.sql') && (!legacy || name < SCOPE_MIGRATION))
    .sort();

  for (const name of names) {
    if (name === SIGNUP_HOLD) await beforeSignupHold?.();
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

async function seedScenario(db, { legacy = false } = {}) {
  await db.exec(`
    alter table auth.users disable trigger on_auth_user_created;
    insert into auth.users (id, email)
    values ('${ids.user}', 'rules@example.com');

    create or replace function auth.uid()
    returns uuid
    language sql
    stable
    as $$ select coalesce(nullif(current_setting('request.jwt.claim.sub', true), '')::uuid, '${ids.user}'::uuid) $$;

    insert into households (id, name)
    values
      ('${ids.household}', 'Rules Household'),
      ('${ids.otherHousehold}', 'Other Household');

    insert into household_members (household_id, user_id, role)
    values ('${ids.household}', '${ids.user}', 'owner');

    insert into accounts (
      id,
      household_id,
      name,
      type,
      current_balance_cents,
      is_asset,
      is_manual
    )
    values (
      '${ids.account}',
      '${ids.household}',
      'Checking',
      'depository',
      100000,
      true,
      true
    );

    insert into category_groups (
      id,
      household_id,
      name,
      type
    )
    values (
      '${ids.categoryGroup}',
      '${ids.household}',
      'Food',
      'expense'
    );

    insert into categories (
      id,
      household_id,
      group_id,
      name,
      icon
    )
    values (
      '${ids.category}',
      '${ids.household}',
      '${ids.categoryGroup}',
      'Coffee Shops',
      '☕'
    );

    insert into merchants (id, household_id, name${legacy ? '' : ', account_id'})
    values
      ('${ids.merchant}', '${ids.household}', 'Blue Bottle Coffee'${legacy ? '' : `, '${ids.account}'`}),
      ('${ids.otherMerchant}', '${ids.otherHousehold}', 'Other Merchant'${legacy ? '' : ', null'});

    insert into transactions (
      id,
      household_id,
      account_id,
      date,
      amount_cents,
      description,
      original_description,
      needs_review,
      deleted_at
    )
    values
      (
        '${ids.source}',
        '${ids.household}',
        '${ids.account}',
        '2026-07-01',
        -675,
        'Blue Bottle',
        'BLUE BOTTLE COFFEE #1842',
        true,
        null
      ),
      (
        '${ids.whitespaceVariant}',
        '${ids.household}',
        '${ids.account}',
        '2026-07-08',
        -725,
        'Blue Bottle',
        '  blue bottle   coffee #1842  ',
        true,
        null
      ),
      (
        '${ids.similar}',
        '${ids.household}',
        '${ids.account}',
        '2026-07-15',
        -825,
        'Blue Bottle',
        'BLUE BOTTLE COFFEE #1843',
        true,
        null
      ),
      (
        '${ids.deleted}',
        '${ids.household}',
        '${ids.account}',
        '2026-07-22',
        -925,
        'Blue Bottle',
        'BLUE BOTTLE COFFEE #1842',
        true,
        now()
      );
    insert into transactions (
      household_id, account_id, date, amount_cents, description, original_description, is_hidden, is_pending
    )
    values
      ('${ids.household}', '${ids.account}', '2026-07-21', -565, 'Hidden', 'BLUE BOTTLE COFFEE #1842', true, false),
      ('${ids.household}', '${ids.account}', '2026-07-23', -575, 'Pending', 'BLUE BOTTLE COFFEE #1842', false, true);
  `);
}

test('cleanup rules preview exact matches and apply reviewed merchant/category actions', async () => {
  const db = new PGlite();

  try {
    await applyMigrations(db);
    await seedScenario(db);

    const preview = await db.query(
      `select * from transaction_rule_preview('${ids.source}')`,
    );
    assert.deepEqual(preview.rows, [
      {
        match_description: 'BLUE BOTTLE COFFEE #1842',
        matched_transaction_count: 2,
        existing_rule_id: null,
        existing_rule_enabled: null,
      },
    ]);

    const applied = await db.query(`
      select *
      from save_transaction_rule(
        '${ids.source}',
        '${ids.merchant}',
        '${ids.category}',
        true
      )
    `);
    assert.equal(applied.rows[0].matched_transaction_count, 2);
    assert.equal(applied.rows[0].updated_transaction_count, 0);
    const ruleId = applied.rows[0].rule_id;
    const { rows: [history] } = await db.query(
      'select account_name, updated_at::text, matched_transaction_count from transaction_rule_history_preview($1)',
      [ruleId],
    );
    assert.equal(history.account_name, 'Checking');
    assert.equal(history.matched_transaction_count, 2);
    await assert.rejects(
      db.query('select apply_transaction_rule_history($1, $2, $3)', [ruleId, history.updated_at, 3]),
      /review its matching transactions/,
    );
    const { rows: [stillUntouched] } = await db.query(
      'select merchant_id from transactions where id = $1', [ids.whitespaceVariant],
    );
    assert.equal(stillUntouched.merchant_id, null);
    const review = async () => (await db.query('select * from review_transaction_rule_history($1)', [ruleId])).rows[0];
    const firstReview = await review();
    assert.equal(firstReview.matched_transaction_count, 2);
    assert.deepEqual(firstReview.samples.map(({ id }) => id), [ids.whitespaceVariant, ids.source]);
    await db.query("update transactions set notes = 'Changed after review' where id = $1", [ids.source]);
    await assert.rejects(
      db.query('select apply_reviewed_transaction_rule_history($1, $2)', [ruleId, firstReview.review_id]),
      /matching transactions changed/,
    );
    const freshReview = await review();
    const { rows: [rerun] } = await db.query('select apply_reviewed_transaction_rule_history($1, $2) as count',
      [ruleId, freshReview.review_id]);
    assert.equal(rerun.count, 2);
    assert.equal((await db.query('select * from transaction_rule_history_preview($1)', [ruleId]))
      .rows[0].matched_transaction_count, 0);
    const replay = await db.query('select apply_reviewed_transaction_rule_history($1, $2) as count',
      [ruleId, freshReview.review_id]);
    assert.equal(replay.rows[0].count, 2);

    const exactMatches = await db.query(`
      select
        id,
        merchant_id,
        category_id,
        merchant_overridden,
        needs_review
      from transactions
      where id in ('${ids.source}', '${ids.whitespaceVariant}')
      order by id
    `);
    assert.equal(exactMatches.rows.length, 2);
    for (const row of exactMatches.rows) {
      assert.equal(row.merchant_id, ids.merchant);
      assert.equal(row.category_id, ids.category);
      assert.equal(row.merchant_overridden, true);
      assert.equal(row.needs_review, true);
    }

    const skipped = await db.query(`
      select count(*) as count
      from transactions
      where (is_pending or is_hidden or deleted_at is not null) and merchant_id is not null
    `);
    assert.equal(skipped.rows[0].count, 0);

    const similar = await db.query(`
      select merchant_id, category_id, merchant_overridden, needs_review
      from transactions
      where id = '${ids.similar}'
    `);
    assert.deepEqual(similar.rows[0], {
      merchant_id: null,
      category_id: null,
      merchant_overridden: false,
      needs_review: true,
    });

    const rule = await db.query(`
      select
        id,
        match_description_normalized,
        enabled,
        historical_application_count,
        last_applied_at is not null as was_applied
      from transaction_rules
    `);
    assert.deepEqual(rule.rows, [
      {
        id: applied.rows[0].rule_id,
        match_description_normalized: 'blue bottle coffee #1842',
        enabled: true,
        historical_application_count: 2,
        was_applied: true,
      },
    ]);

    await db.exec(`
      update transaction_rules
      set enabled = false
      where id = '${applied.rows[0].rule_id}'
    `);
    const pausedPreview = await db.query(
      `select * from transaction_rule_preview('${ids.source}')`,
    );
    assert.equal(pausedPreview.rows[0].existing_rule_id, applied.rows[0].rule_id);
    assert.equal(pausedPreview.rows[0].existing_rule_enabled, false);
  } finally {
    await db.close();
  }
});

test('cleanup rules reject empty actions and cross-household references', async () => {
  const db = new PGlite();

  try {
    await applyMigrations(db);
    await seedScenario(db);

    await assert.rejects(
      db.query(`
        select *
        from save_transaction_rule('${ids.source}', null, null, true)
      `),
      /Choose a merchant or category/,
    );

    await assert.rejects(
      db.query(`
        select *
        from save_transaction_rule(
          '${ids.source}',
          '${ids.otherMerchant}',
          '${ids.category}',
          true
        )
      `),
      /Merchant is unavailable on this account/,
    );

    await assert.rejects(
      db.query(`
        insert into transaction_rules (
          household_id,
          account_id,
          name,
          match_description,
          match_description_normalized,
          merchant_id
        )
        values (
          '${ids.household}',
          '${ids.account}',
          'Invalid direct write',
          'SOME BANK TEXT',
          'some bank text',
          '${ids.otherMerchant}'
        )
      `),
      /Merchant is unavailable on this account/,
    );

    const privileges = await db.query(`
      select
        has_function_privilege(
          'authenticated',
          'public.save_transaction_rule(uuid,uuid,uuid,boolean)',
          'EXECUTE'
        ) as authenticated_can_execute,
        has_function_privilege(
          'public',
          'public.save_transaction_rule(uuid,uuid,uuid,boolean)',
          'EXECUTE'
        ) as public_can_execute
    `);
    assert.deepEqual(privileges.rows[0], {
      authenticated_can_execute: true,
      public_can_execute: false,
    });
  } finally {
    await db.close();
  }
});

async function asUser(db, userId, callback) {
  const { rows: [previous] } = await db.query(`
    select current_setting('request.jwt.claim.sub', true) as subject, current_setting('role') as role
  `);
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec('set role authenticated');
  try {
    await callback();
  } finally {
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [previous.subject ?? '']);
    if (previous.role !== 'authenticated') await db.exec('reset role');
  }
}

test('legacy rules and merchants keep verified shared references and follow account visibility', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db, { legacy: true });
    await seedScenario(db, { legacy: true });
    await db.exec(`
      insert into auth.users (id, email) values ('${ids.member}', 'family-member@example.test');
      insert into household_members (household_id, user_id, role)
      values ('${ids.household}', '${ids.member}', 'member');
      insert into accounts (id, household_id, owner_user_id, visibility, name, type)
      values
        ('${ids.sharedAccount}', '${ids.household}', '${ids.user}', 'family', 'Shared account', 'depository'),
        ('${ids.memberAccount}', '${ids.household}', '${ids.member}', 'private', 'Member account', 'depository');
      insert into merchants (id, household_id, name, logo_url)
      values
        ('${ids.privateMerchant}', '${ids.household}', 'Private provider', 'https://example.test/private'),
        ('${ids.orphanMerchant}', '${ids.household}', 'Orphan bank text', null);
      update merchants set logo_url = 'https://example.test/legacy' where id = '${ids.merchant}';
      update transactions set merchant_id = '${ids.privateMerchant}' where id = '${ids.source}';
      update transactions set merchant_id = '${ids.merchant}' where id = '${ids.similar}';
      insert into transactions (
        id, household_id, account_id, date, amount_cents, description, original_description,
        category_id, merchant_id, merchant_overridden
      )
      values
        ('${ids.sharedTransaction}', '${ids.household}', '${ids.sharedAccount}', '2026-07-01',
         -1000, 'Shared purchase', 'VERIFIED SHARED', '${ids.category}', '${ids.merchant}', true),
        ('${ids.memberTransaction}', '${ids.household}', '${ids.memberAccount}', '2026-07-01',
         -1000, 'Member purchase', 'BLUE BOTTLE COFFEE #1842', null, null, false);
      insert into transaction_rules (
        id, household_id, name, match_description, match_description_normalized,
        merchant_id, category_id, historical_application_count, last_applied_at
      )
      values
        ('${ids.sharedRule}', '${ids.household}', 'Legacy display', 'verified shared', '',
         '${ids.merchant}', '${ids.category}', 123, now()),
        ('${ids.ambiguousRule}', '${ids.household}', 'Ambiguous display', 'BLUE BOTTLE COFFEE #1842', '',
         null, '${ids.category}', 987, now());
    `);

    await db.exec(await readFile(join(MIGRATIONS, SCOPE_MIGRATION), 'utf8'));
    const { rows: migratedRefs } = await db.query(
      'select merchant_id from transactions where id in ($1, $2) order by id',
      [ids.similar, ids.sharedTransaction],
    );
    const [privateCopy, sharedCopy] = migratedRefs.map((row) => row.merchant_id);
    assert.notEqual(privateCopy, ids.merchant);
    assert.notEqual(sharedCopy, ids.merchant);
    assert.notEqual(privateCopy, sharedCopy);
    const { rows: [retired] } = await db.query(
      'select account_id, enabled, historical_application_count from transaction_rules where id = $1',
      [ids.ambiguousRule],
    );
    assert.deepEqual(retired, { account_id: null, enabled: false, historical_application_count: 0 });

    await asUser(db, ids.user, async () => {
      const { rows: [privateRule] } = await db.query(
        'select rule_id from save_transaction_rule($1, $2, $3)',
        [ids.source, ids.privateMerchant, ids.category],
      );
      await asUser(db, ids.member, async () => {
        const { rows: memberMerchants } = await db.query('select id, logo_url from merchants');
        assert.deepEqual(memberMerchants, [{ id: sharedCopy, logo_url: null }]);
        const { rows: memberRules } = await db.query(
          'select id, match_description, historical_application_count from transaction_rules',
        );
        assert.deepEqual(memberRules, [{
          id: ids.sharedRule, match_description: 'VERIFIED SHARED', historical_application_count: 0,
        }]);
        assert.deepEqual((await db.query(
          'select id from transaction_merchant_options($1)', [ids.memberTransaction],
        )).rows, [{ id: sharedCopy }]);
        assert.deepEqual((await db.query(
          'select * from transaction_rule_history_preview($1)', [privateRule.rule_id],
        )).rows, []);
        await assert.rejects(
          db.query('select transaction_rule_preview($1)', [ids.source]), /Transaction not found/,
        );
        await assert.rejects(
          db.query('select apply_transaction_rule_history($1, now(), 1)', [privateRule.rule_id]),
          /Rule not found/,
        );
        await assert.rejects(
          db.query('select merchant_for_transaction($1, $2, $3)',
            [ids.memberTransaction, '', ids.privateMerchant]),
          /Merchant is unavailable/,
        );
        await assert.rejects(
          db.query('update transactions set merchant_id = $1 where id = $2',
            [ids.privateMerchant, ids.memberTransaction]),
          /Merchant is unavailable/,
        );
        const { rows: [sameName] } = await db.query(
          'select id, account_id, logo_url from merchant_for_transaction($1, $2)',
          [ids.memberTransaction, 'Private provider'],
        );
        assert.notEqual(sameName.id, ids.privateMerchant);
        assert.equal(sameName.account_id, ids.memberAccount);
        assert.equal(sameName.logo_url, null);
        const { rows: [reusedName] } = await db.query(
          'select id, account_id from merchant_for_transaction($1, $2, $3)',
          [ids.memberTransaction, '', sharedCopy],
        );
        assert.notEqual(reusedName.id, sharedCopy);
        assert.equal(reusedName.account_id, ids.memberAccount);
        const { rows: [ownRule] } = await db.query(
          'select * from save_transaction_rule($1, $2, null)',
          [ids.memberTransaction, sameName.id],
        );
        assert.notEqual(ownRule.rule_id, privateRule.rule_id);
        assert.equal(ownRule.matched_transaction_count, 1);
      });

      await db.query("update accounts set visibility = 'family' where id = $1", [ids.account]);
      await asUser(db, ids.member, async () => {
        const { rows } = await db.query(
          'select account_name, matched_transaction_count from transaction_rule_history_preview($1)',
          [privateRule.rule_id],
        );
        assert.deepEqual(rows, [{ account_name: 'Checking', matched_transaction_count: 2 }]);
        await db.query('update transaction_rules set enabled = false where id = $1', [privateRule.rule_id]);
        assert.equal((await db.query(
          'select enabled from transaction_rules where id = $1', [privateRule.rule_id],
        )).rows[0].enabled, false);
      });
      await db.query("update accounts set visibility = 'private' where id = $1", [ids.account]);
      await asUser(db, ids.member, async () => {
        assert.deepEqual((await db.query(
          'select id from transaction_rules where id = $1', [privateRule.rule_id],
        )).rows, []);
        assert.deepEqual((await db.query(
          'select id from merchants where id in ($1, $2)', [privateCopy, ids.privateMerchant],
        )).rows, []);
      });
    });
  } finally {
    await db.close();
  }
});

test('conditions and dated reviews restrict an exact account-scoped rerun', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedScenario(db);
    const [{ rule_id: ruleId }] = (await db.query('select * from save_transaction_rule($1,$2,$3)',
      [ids.source, ids.merchant, ids.category])).rows;
    const [{ updated_at: initial }] = (await db.query('select updated_at::text from transaction_rules where id = $1', [ruleId])).rows;
    await assert.rejects(db.query("select * from update_transaction_rule_conditions($1,$2,'outflow',700,750,'CAD')",
      [ruleId, initial]), /account currency/);
    await db.query("select * from update_transaction_rule_conditions($1,$2,'outflow',700,750,'USD')", [ruleId, initial]);
    await assert.rejects(db.query("select * from update_transaction_rule_conditions($1,$2,'inflow',null,null,null)",
      [ruleId, initial]), /rule changed/);

    await db.query("insert into transactions (household_id,account_id,date,amount_cents,currency,description,original_description,has_splits) values "
      + "($1,$2,'2026-07-08',-725,'CAD','Foreign','BLUE BOTTLE COFFEE #1842',false),"
      + "($1,$2,'2026-07-08',725,'USD','Refund','BLUE BOTTLE COFFEE #1842',false),"
      + "($1,$2,'2026-07-08',-725,'USD','Split','BLUE BOTTLE COFFEE #1842',true)", [ids.household, ids.account]);
    await db.query('insert into profiles (id,household_id) values ($1,$2)', [ids.user, ids.household]);
    await db.query("select * from capture_manual_transaction($1,'rules-manual-fixture-00001','expense',$2,'USD','2026-07-08',725,'BLUE BOTTLE COFFEE #1842')",
      [ids.household, ids.account]);
    const [csv] = (await db.query(`
      insert into transactions (household_id, account_id, date, amount_cents, description)
      values ($1, $2, '2026-07-08', -725, 'BLUE BOTTLE COFFEE #1842') returning id
    `, [ids.household, ids.account])).rows;
    await db.query(`
      insert into transactions (household_id, account_id, date, amount_cents, description, original_description, plaid_category)
      values ($1, $2, '2026-07-08', -725, 'Provider transfer', 'BLUE BOTTLE COFFEE #1842', '{"primary":"TRANSFER_OUT"}')
    `, [ids.household, ids.account]);
    const [edited] = (await db.query(`
      insert into transactions (household_id, account_id, date, amount_cents, description, original_description, category_overridden)
      values ($1, $2, '2026-07-08', -725, 'User cleared the category', 'BLUE BOTTLE COFFEE #1842', true) returning id
    `, [ids.household, ids.account])).rows;
    const [review] = (await db.query("select * from review_transaction_rule_history($1,'2026-07-08','2026-07-08')", [ruleId])).rows;
    assert.equal(review.matched_transaction_count, 3);
    assert.deepEqual(new Set(review.samples.map((row) => row.id)), new Set([ids.whitespaceVariant, csv.id, edited.id]));
    assert.equal((await db.query('select apply_reviewed_transaction_rule_history($1,$2) as changed', [ruleId, review.review_id])).rows[0].changed, 3);
    assert.deepEqual((await db.query('select category_id, merchant_id, needs_review from transactions where id = $1', [edited.id])).rows,
      [{ category_id: null, merchant_id: ids.merchant, needs_review: true }]);
    assert.equal((await db.query('select category_id from transactions where id = $1', [ids.whitespaceVariant])).rows[0].category_id, ids.category);
    assert.equal((await db.query('select category_id from transactions where id = $1', [ids.source])).rows[0].category_id, null);
  } finally {
    await db.close();
  }
});

test('reviewed rule settings match just the chosen currency and commit only the actions shown', async () => {
  const db = new PGlite();
  const categoryFromBank = '55000000-0000-4000-8000-000000000011';
  const chosenMerchant = '55000000-0000-4000-8000-000000000012';
  try {
    await applyMigrations(db);
    await seedScenario(db);
    await db.query("insert into categories (id,household_id,group_id,name) values ($1,$2,$3,'Bank category')",
      [categoryFromBank, ids.household, ids.categoryGroup]);
    await db.query("insert into merchants (id,household_id,account_id,name) values ($1,$2,$3,'User merchant')",
      [chosenMerchant, ids.household, ids.account]);
    const [{ rule_id: ruleId }] = (await db.query('select * from save_transaction_rule($1,$2,$3)',
      [ids.source, ids.merchant, ids.category])).rows;
    const revision = async () => (await db.query('select updated_at::text as revision from transaction_rules where id = $1', [ruleId])).rows[0].revision;
    const initial = await revision();
    await db.query("select * from update_transaction_rule_settings($1,$2,'outflow',null,null,'CAD',true)", [ruleId, initial]);
    await assert.rejects(db.query('select * from review_transaction_rule_history_v2($1,$2)', [ruleId, initial]), /rule changed/i);
    await assert.rejects(db.query('select * from review_transaction_rule_history($1)', [ruleId]), /Update Mintea/);
    const [legacyEdit] = (await db.query("select match_currency, flag_for_review from update_transaction_rule_conditions($1,$2,'any',null,null,null)",
      [ruleId, await revision()])).rows;
    assert.deepEqual(legacyEdit, { match_currency: 'CAD', flag_for_review: true });
    await db.query('select * from save_transaction_rule($1,$2,$3)', [ids.source, ids.merchant, ids.category]);
    assert.deepEqual((await db.query('select match_currency, flag_for_review from transaction_rules where id = $1',
      [ruleId])).rows, [{ match_currency: 'CAD', flag_for_review: true }]);

    await db.query("update transactions set currency = 'CAD', needs_review = false, category_id = $2 where id = $1",
      [ids.source, categoryFromBank]);
    await db.query(`update transactions set currency = 'CAD', needs_review = false, merchant_overridden = true, category_overridden = true,
      merchant_id = $2, category_id = null where id = $1`, [ids.whitespaceVariant, chosenMerchant]);
    await db.query("update transactions set currency = 'CAD' where is_hidden or is_pending");
    await db.query(`insert into transactions (household_id,account_id,date,amount_cents,currency,description,original_description,needs_review)
      values ($1,$2,'2026-07-02',-725,'USD','Foreign','BLUE BOTTLE COFFEE #1842',false)`, [ids.household, ids.account]);
    const preview = async () => (await db.query('select * from review_transaction_rule_history_v2($1,$2)', [ruleId, await revision()])).rows[0];
    const apply = async (review) => (await db.query('select apply_reviewed_transaction_rule_history($1,$2) as count', [ruleId, review.review_id])).rows[0].count;
    const first = await preview();
    assert.equal(first.matched_transaction_count, 2);
    assert.deepEqual(first.samples.map(({ merchant_to_set, category_to_set, flag_for_review }) =>
      [merchant_to_set, category_to_set, flag_for_review]), [[null, null, true], ['Blue Bottle Coffee', 'Coffee Shops', true]]);
    await db.query('update categories set name = $2 where id = $1', [ids.category, 'Coffee and tea']);
    await assert.rejects(apply(first), /matching transactions changed/);
    await db.query('update transactions set review_overridden = true where id = $1', [ids.whitespaceVariant]);
    const second = await preview();
    assert.deepEqual(second.samples.map(({ id, category_to_set }) => [id, category_to_set]), [[ids.source, 'Coffee and tea']]);
    await db.query('update accounts set is_hidden = true where id = $1', [ids.account]);
    await assert.rejects(apply(second), /Rule not found/);
    await db.query('update accounts set is_hidden = false where id = $1', [ids.account]);
    const current = await preview();
    assert.equal(await apply(current), 1);
    assert.equal(await apply(current), 1);
    assert.equal((await preview()).matched_transaction_count, 0);
    assert.deepEqual((await db.query(`select id, merchant_id, category_id, needs_review, review_overridden
      from transactions where id in ($1,$2) order by id`, [ids.source, ids.whitespaceVariant])).rows, [
      { id: ids.source, merchant_id: ids.merchant, category_id: ids.category, needs_review: true, review_overridden: false },
      { id: ids.whitespaceVariant, merchant_id: chosenMerchant, category_id: null, needs_review: false, review_overridden: true },
    ]);
    const [{ source_revision: sourceRevision }] = (await db.query(`update transactions set plaid_transaction_id = 'review-rule-source',
      needs_review = false where id = $1 returning updated_at::text as source_revision`, [ids.similar])).rows;
    await asUser(db, ids.user, async () => {
      await assert.rejects(db.query('select create_transaction_rule_from_source($1,$2,null,false)', [ids.similar, sourceRevision]),
        /Choose at least one rule action/);
      const [{ id }] = (await db.query('select create_transaction_rule_from_source($1,$2,null,true) as id', [ids.similar, sourceRevision])).rows;
      const [rule] = (await db.query('select enabled, flag_for_review, tag_id, updated_at::text as revision from transaction_rules where id = $1', [id])).rows;
      assert.equal(rule.enabled, true);
      assert.equal(rule.flag_for_review, true);
      assert.equal(rule.tag_id, null);
      const [review] = (await db.query('select * from review_transaction_rule_history_v2($1,$2)', [id, rule.revision])).rows;
      assert.equal(review.samples[0].flag_for_review, true);
      assert.equal(review.samples[0].id, ids.similar);
      assert.equal((await db.query('select needs_review from transactions where id = $1', [ids.similar])).rows[0].needs_review, false);
    });
    const [hiddenSource] = (await db.query('select id from transactions where is_hidden limit 1')).rows;
    await assert.rejects(db.query('select * from save_transaction_rule($1,$2,$3)',
      [hiddenSource.id, ids.merchant, ids.category]), /posted transaction eligible for rules/);
    await db.query("insert into auth.mfa_factors values ($1,'verified')", [ids.user]);
    await asUser(db, ids.user, () => assert.rejects(db.query('select * from save_transaction_rule($1,$2,$3)',
      [ids.source, ids.merchant, ids.category]), /Verify your authenticator/));
  } finally {
    await db.close();
  }
});

test('suggestions use repeated posted reviews and a broad historical selection cannot be applied', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedScenario(db);
    await db.query("update transactions set date = current_date - 1, merchant_id = $1, merchant_overridden = true, needs_review = false, "
      + "plaid_transaction_id = id::text where id in ($2,$3)", [ids.merchant, ids.source, ids.whitespaceVariant]);
    const [suggestion] = (await db.query('select * from transaction_rule_suggestions()')).rows;
    assert.equal(suggestion.account_name, 'Checking');
    assert.equal(suggestion.observed_count, 2);
    assert.equal(suggestion.merchant_name, 'Blue Bottle Coffee');
    await db.query('update accounts set is_hidden = true where id = $1', [ids.account]);
    assert.deepEqual((await db.query('select * from transaction_rule_suggestions()')).rows, []);
    await db.query('update accounts set is_hidden = false where id = $1', [ids.account]);
    const [{ rule_id: ruleId }] = (await db.query('select * from save_transaction_rule($1,$2,$3)',
      [ids.source, ids.merchant, ids.category])).rows;
    assert.deepEqual((await db.query('select * from transaction_rule_suggestions()')).rows, []);
    await db.query("insert into transactions (household_id,account_id,date,amount_cents,description,original_description) "
      + "select $1,$2,'2026-11-01',-725,'Fixture','BLUE BOTTLE COFFEE #1842' from generate_series(1,251)", [ids.household, ids.account]);
    const [broad] = (await db.query('select * from review_transaction_rule_history($1)', [ruleId])).rows;
    assert.equal(broad.over_limit, true);
    assert.equal(broad.matched_transaction_count, 253);
    assert.equal(broad.samples.length, 5);
    assert.equal(broad.review_id, null);
    await assert.rejects(db.query('select apply_reviewed_transaction_rule_history($1,null)', [ruleId]), /Preview these transactions again/);
  } finally {
    await db.close();
  }
});

test('tag rules preview exact rows, respect removed tags and stale reviews, and survive catalog changes safely', async () => {
  const db = new PGlite();
  const tag = '55000000-0000-4000-8000-000000000001';
  const foreignTag = '55000000-0000-4000-8000-000000000002';
  const replacement = '55000000-0000-4000-8000-000000000003';
  const priorCategory = '55000000-0000-4000-8000-000000000004';
  const newTag = '55000000-0000-4000-8000-000000000005';
  try {
    await applyMigrations(db, { beforeSignupHold: async () => {
      await seedScenario(db);
      await db.query("insert into auth.users (id, email) values ($1, 'tag-rule-member@example.test')", [ids.member]);
      await db.exec('alter table auth.users enable trigger on_auth_user_created');
      await db.query("insert into household_members (household_id,user_id,role) values ($1,$2,'member')", [ids.household, ids.member]);
    } });
    await db.query("update transactions set plaid_transaction_id = 'tag-rule-source' where id = $1", [ids.source]);
    await db.query(`insert into tags (id,household_id,name) values
      ($1,$2,'Coffee visits'),($3,$4,'Other household')`, [tag, ids.household, foreignTag, ids.otherHousehold]);
    await db.query(`insert into categories (id,household_id,group_id,name)
      values ($1,$2,$3,'Reassigned'),($4,$2,$3,'Prior category')`, [
      replacement, ids.household, ids.categoryGroup, priorCategory,
    ]);
    const tagLinks = async () => (await db.query(
      'select transaction_id from transaction_tags where tag_id = $1 order by transaction_id', [tag],
    )).rows.map(({ transaction_id }) => transaction_id);
    const [source] = (await db.query('select source_revision::text, rule_id from transaction_rule_tag_source($1)', [ids.source])).rows;
    assert.equal(source.rule_id, null);
    await asUser(db, ids.member, async () => {
      assert.deepEqual((await db.query('select * from transaction_rule_tag_source($1)', [ids.source])).rows, []);
      await assert.rejects(db.query('select create_transaction_rule_tag($1,$2,$3)', [ids.source, source.source_revision, tag]), /transaction is unavailable/);
    });
    let rule;
    await asUser(db, ids.user, async () => {
      await assert.rejects(db.query('select create_transaction_rule_tag($1,$2,$3)', [ids.source, source.source_revision, foreignTag]), /tag is unavailable/);
      [rule] = (await db.query('select create_transaction_rule_tag($1,$2,$3) as id', [ids.source, source.source_revision, tag])).rows;
    });
    assert.deepEqual(await tagLinks(), []);
    const preview = async () => (await db.query('select * from review_transaction_rule_history($1)', [rule.id])).rows[0];
    const apply = async (review) => (await db.query('select apply_reviewed_transaction_rule_history($1,$2) as count',
      [rule.id, review.review_id])).rows[0].count;
    const before = await preview();
    assert.equal(before.matched_transaction_count, 2);
    assert.deepEqual(before.samples.map(({ tag_to_add }) => tag_to_add), ['Coffee visits', 'Coffee visits']);
    await asUser(db, ids.user, async () => {
      await db.query('select set_transaction_tags($1,$2)', [ids.source, [tag]]);
      await assert.rejects(apply(before), /matching transactions changed/);
      await db.query('select set_transaction_tags($1,$2)', [ids.source, []]);
      const afterClear = await preview();
      assert.equal(afterClear.matched_transaction_count, 1);
      assert.equal(await apply(afterClear), 1);
      assert.equal(await apply(afterClear), 1);
    });
    assert.deepEqual(await tagLinks(), [ids.whitespaceVariant]);
    assert.deepEqual((await db.query('select category_id, merchant_id, needs_review from transactions where id = $1', [ids.whitespaceVariant])).rows,
      [{ category_id: null, merchant_id: null, needs_review: true }]);

    const [combined] = (await db.query('select rule_id from save_transaction_rule($1,$2,$3)',
      [ids.source, ids.merchant, ids.category])).rows;
    assert.equal(combined.rule_id, rule.id);
    assert.equal((await db.query('select tag_id from transaction_rules where id = $1', [rule.id])).rows[0].tag_id, tag);
    await db.query('update transactions set category_id = $2, merchant_overridden = true where id = $1',
      [ids.source, priorCategory]);
    const [prior] = (await db.query('select updated_at::text as revision from categories where id = $1', [priorCategory])).rows;
    await asUser(db, ids.user, () => db.query('select delete_category_with_reassignment($1,$2,$3)', [
      priorCategory, prior.revision, replacement,
    ]));
    const onlyMerchant = await preview();
    assert.equal(onlyMerchant.matched_transaction_count, 1);
    await db.query('delete from tags where id = $1', [tag]);
    await assert.rejects(apply(onlyMerchant), /rule or review changed/i);
    assert.equal((await db.query('select tag_id from transaction_rules where id = $1', [rule.id])).rows[0].tag_id, null);
    assert.equal(await apply(await preview()), 1);
    assert.deepEqual((await db.query('select category_id, merchant_id from transactions where id = $1', [ids.source])).rows,
      [{ category_id: replacement, merchant_id: null }]);
    assert.equal((await db.query('select count(*)::int as count from transaction_rule_tag_removals')).rows[0].count, 0);
    await db.query("insert into tags (id,household_id,name) values ($1,$2,'Second tag')", [newTag, ids.household]);
    const [current] = (await db.query('select updated_at::text as revision from transaction_rules where id = $1', [rule.id])).rows;
    await asUser(db, ids.user, async () => {
      await assert.rejects(db.query('select update_transaction_rule_tag($1,$2,$3)', [rule.id, current.revision, tag]), /tag is unavailable/);
      const [updated] = (await db.query('select tag_id from update_transaction_rule_tag($1,$2,$3)',
        [rule.id, current.revision, newTag])).rows;
      assert.equal(updated.tag_id, newTag);
      await assert.rejects(db.query('select update_transaction_rule_tag($1,$2,null)', [rule.id, current.revision]), /rule changed/);
    });
    const [alternate] = (await db.query("update transactions set plaid_transaction_id = 'other-rule-source' where id = $1 returning updated_at::text as revision",
      [ids.similar])).rows;
    const [tagOnly] = (await db.query('select create_transaction_rule_tag($1,$2,$3) as id',
      [ids.similar, alternate.revision, newTag])).rows;
    await db.query('delete from tags where id = $1', [newTag]);
    assert.deepEqual((await db.query('select enabled, tag_id from transaction_rules where id = $1', [tagOnly.id])).rows,
      [{ enabled: false, tag_id: null }]);
  } finally {
    await db.close();
  }
});
