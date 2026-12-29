import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { PGlite } from '@electric-sql/pglite';

const ROOT = dirname(dirname(fileURLToPath(import.meta.url)));
const MIGRATIONS = join(ROOT, 'supabase', 'migrations');
const FAMILY_HOLD = '20261228085600_hold_new_family_access.sql';
const RECEIPT_HOLD = '20261228085700_hold_new_receipt_attachments.sql';

const ids = {
  user: '00000000-0000-4000-8000-000000000001',
  household: '00000000-0000-4000-8000-000000000002',
  itemA: '00000000-0000-4000-8000-000000000003',
  itemB: '00000000-0000-4000-8000-000000000004',
  source: '00000000-0000-4000-8000-000000000005',
  destination: '00000000-0000-4000-8000-000000000006',
  savings: '00000000-0000-4000-8000-000000000007',
  sourceOverlapA: '00000000-0000-4000-8000-000000000008',
  sourceOverlapB: '00000000-0000-4000-8000-000000000009',
  sourceUnique: '00000000-0000-4000-8000-000000000010',
  destinationOverlap: '00000000-0000-4000-8000-000000000011',
  transferOut: '00000000-0000-4000-8000-000000000012',
  transferIn: '00000000-0000-4000-8000-000000000013',
  sourceSplit: '00000000-0000-4000-8000-000000000014',
  tag: '00000000-0000-4000-8000-000000000015',
  mergeTransfer: '00000000-0000-4000-8000-000000000016',
  sourceSameAccountTransfer: '00000000-0000-4000-8000-000000000017',
  destinationSameAccountTransfer:
    '00000000-0000-4000-8000-000000000018',
};

async function applyMigrations(db, { before, existingUsers = [] } = {}) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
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

  // Start with existing Auth identities. The ledger fixtures supply the
  // corresponding households and memberships with stable test IDs.
  for (const user of [[ids.user, 'qa@example.test'], ...existingUsers]) {
    await db.query('insert into auth.users (id, email) values ($1, $2)', user);
  }

  const names = (await readdir(MIGRATIONS))
    .filter((name) => name.endsWith('.sql'))
    .sort();

  let next = 0;
  async function migrate(stopBefore) {
    const end = stopBefore === undefined ? names.length : names.indexOf(stopBefore);
    assert.ok(end >= next, `Missing or already applied migration: ${stopBefore}`);
    for (; next < end; next++) {
      const name = names[next];
      let sql = await readFile(join(MIGRATIONS, name), 'utf8');

      // PGlite supplies gen_random_uuid but not Supabase's pg_trgm extension.
      // The omitted index is unrelated to these migration behavior checks.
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

  await migrate(before);
  return migrate;
}

async function seedMergeScenario(db) {
  await db.exec(`
    create or replace function auth.uid()
    returns uuid
    language sql
    stable
    as $$ select '${ids.user}'::uuid $$;

    insert into households (id, name)
    values ('${ids.household}', 'QA Household');

    insert into household_members (household_id, user_id, role)
    values ('${ids.household}', '${ids.user}', 'owner');

    insert into plaid_items (
      id,
      household_id,
      plaid_item_id,
      plaid_institution_id,
      institution_name
    )
    values
      (
        '${ids.itemA}',
        '${ids.household}',
        'item-a',
        'ins_1',
        'Example Bank'
      ),
      (
        '${ids.itemB}',
        '${ids.household}',
        'item-b',
        'ins_1',
        'Example Bank'
      );

    insert into accounts (
      id,
      household_id,
      plaid_item_id,
      plaid_account_id,
      name,
      official_name,
      mask,
      type,
      subtype,
      currency,
      current_balance_cents,
      is_asset
    )
    values
      (
        '${ids.source}',
        '${ids.household}',
        '${ids.itemA}',
        'account-a',
        'Checking A',
        'TOTAL CHECKING',
        '1234',
        'depository',
        'checking',
        'USD',
        100000,
        true
      ),
      (
        '${ids.destination}',
        '${ids.household}',
        '${ids.itemB}',
        'account-b',
        'Checking B',
        'TOTAL CHECKING',
        '1234',
        'depository',
        'checking',
        'USD',
        100000,
        true
      ),
      (
        '${ids.savings}',
        '${ids.household}',
        '${ids.itemB}',
        'account-c',
        'Savings',
        'SAVINGS',
        '9000',
        'depository',
        'savings',
        'USD',
        50000,
        true
      );

    insert into transactions (
      id,
      household_id,
      account_id,
      date,
      amount_cents,
      currency,
      description,
      original_description,
      notes,
      needs_review
    )
    values
      (
        '${ids.sourceOverlapA}',
        '${ids.household}',
        '${ids.source}',
        '2026-07-01',
        -1000,
        'USD',
        'Favorite coffee',
        'COFFEE SHOP',
        'Keep this note',
        false
      ),
      (
        '${ids.sourceOverlapB}',
        '${ids.household}',
        '${ids.source}',
        '2026-07-01',
        -1000,
        'USD',
        'Coffee',
        'COFFEE SHOP',
        null,
        false
      ),
      (
        '${ids.sourceUnique}',
        '${ids.household}',
        '${ids.source}',
        '2026-07-02',
        -2500,
        'USD',
        'Groceries',
        'GROCERY MART',
        null,
        false
      ),
      (
        '${ids.destinationOverlap}',
        '${ids.household}',
        '${ids.destination}',
        '2026-07-01',
        -1000,
        'USD',
        'Coffee',
        'COFFEE SHOP',
        null,
        true
      ),
      (
        '${ids.mergeTransfer}',
        '${ids.household}',
        '${ids.savings}',
        '2026-07-01',
        1000,
        'USD',
        'Transfer from checking',
        'TRANSFER FROM CHECKING',
        null,
        false
      ),
      (
        '${ids.sourceSameAccountTransfer}',
        '${ids.household}',
        '${ids.source}',
        '2026-07-03',
        -3000,
        'USD',
        'Transfer out',
        'TRANSFER OUT',
        null,
        false
      ),
      (
        '${ids.destinationSameAccountTransfer}',
        '${ids.household}',
        '${ids.destination}',
        '2026-07-03',
        3000,
        'USD',
        'Transfer in',
        'TRANSFER IN',
        null,
        false
      );

    insert into transactions (
      id,
      household_id,
      account_id,
      parent_id,
      date,
      amount_cents,
      currency,
      description,
      needs_review
    )
    values (
      '${ids.sourceSplit}',
      '${ids.household}',
      '${ids.source}',
      '${ids.sourceUnique}',
      '2026-07-02',
      -2500,
      'USD',
      'Groceries',
      false
    );

    insert into tags (id, household_id, name)
    values ('${ids.tag}', '${ids.household}', 'Reviewed');

    insert into transaction_tags (household_id, transaction_id, tag_id)
    values (
      '${ids.household}',
      '${ids.sourceOverlapA}',
      '${ids.tag}'
    );

    insert into account_balances (
      household_id,
      account_id,
      date,
      balance_cents
    )
    values
      ('${ids.household}', '${ids.source}', '2026-07-01', 90000),
      ('${ids.household}', '${ids.source}', '2026-07-02', 100000),
      ('${ids.household}', '${ids.destination}', '2026-07-02', 100000);

    select link_transfer_pair(
      '${ids.sourceOverlapB}',
      '${ids.mergeTransfer}'
    );

    select link_transfer_pair(
      '${ids.sourceSameAccountTransfer}',
      '${ids.destinationSameAccountTransfer}'
    );

    update transactions set plaid_transaction_id = 'merge-fixture-' || id::text
      where parent_id is null and account_id in ('${ids.source}', '${ids.destination}');
  `);
}

async function reviewMerge(db) {
  return (await db.query('select review_duplicate_account_merge($1,$2) as review', [ids.source, ids.destination])).rows[0].review;
}

test('a reviewed merge preserves source-only balance denominations without certifying overlapping or unknown rows', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('insert into profiles (id, household_id) values ($1, $2)', [ids.user, ids.household]);
    await db.query(`insert into plaid_item_secrets (item_id, access_token) values ($1, 'synthetic')`, [ids.itemA]);
    await db.query(`update account_balances set balance_currency = 'USD' where account_id = $1`, [ids.source]);
    await db.query(`insert into account_balances (household_id, account_id, date, balance_cents, balance_currency)
      values ($1, $2, '2026-07-03', 100100, 'USD'), ($1, $2, '2026-07-04', 100200, null)`, [ids.household, ids.source]);
    const earlier = await reviewMerge(db);
    await db.query(`update account_balances set balance_currency = 'CAD' where account_id = $1 and date = '2026-07-03'`, [ids.source]);
    await db.exec('set role authenticated');
    const merge = (review) => db.query('select * from merge_duplicate_accounts($1,$2,$3,$4)',
      [ids.source, ids.destination, JSON.stringify(review), ids.itemA]);
    await assert.rejects(merge(earlier), { code: '40001' });
    await assert.rejects(db.query('select * from move_verified_duplicate_data_base($1,$2)', [ids.source, ids.destination]), /permission denied/);
    await assert.rejects(db.query('select * from move_verified_duplicate_data($1,$2)', [ids.source, ids.destination]), /permission denied/);
    const review = await reviewMerge(db);
    assert.equal(review.balance_dates_to_copy, 3);
    assert.equal(review.verified_balance_matches, 1);
    assert.deepEqual(review.verified_balance_match_dates, ['2026-07-02']);
    assert.equal(review.verified_balance_conflicts, 0);
    assert.deepEqual(review.verified_balance_conflict_dates, []);
    const { rows: [result] } = await merge(review);
    assert.equal(result.balance_dates_to_copy, review.balance_dates_to_copy);
    await db.exec('reset role');

    const history = async (owner) => (await db.query(`select date::text, balance_cents, balance_currency
      from account_balances where account_id = $1 order by date`, [owner])).rows;
    assert.deepEqual(await history(ids.destination), [
      { date: '2026-07-01', balance_cents: 90000, balance_currency: 'USD' },
      { date: '2026-07-02', balance_cents: 100000, balance_currency: null },
      { date: '2026-07-03', balance_cents: 100100, balance_currency: 'CAD' },
      { date: '2026-07-04', balance_cents: 100200, balance_currency: null },
    ]);
    assert.equal((await history(ids.source))[1].balance_currency, 'USD');
  } finally {
    await db.close();
  }
});

test('an explicit verified-balance merge retains only reviewed, exact missing denominations', async () => {
  const db = new PGlite();
  const member = '00000000-0000-4000-8000-000000000097';
  const otherHousehold = '00000000-0000-4000-8000-000000000098';
  try {
    const migrate = await applyMigrations(db, {
      before: FAMILY_HOLD,
      existingUsers: [[member, 'nonowner-merge@example.test']],
    });
    await seedMergeScenario(db);
    await db.query("insert into households (id, name) values ($1, 'Another household')", [otherHousehold]);
    await db.query(`insert into household_members (user_id, household_id, role) values ($1,$2,'member'), ($3,$4,'owner')`,
      [member, ids.household, ids.user, otherHousehold]);
    await db.query('insert into profiles (id, household_id) values ($1,$3), ($2,$3)', [ids.user, member, ids.household]);
    await db.query("insert into plaid_item_secrets (item_id, access_token) values ($1, 'synthetic')", [ids.itemA]);
    await db.exec(`create or replace function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$`);
    const useIdentity = (id) => db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
    await useIdentity(ids.user);

    const reviewFields = ({ verified_balance_matches, verified_balance_conflicts, verified_balance_match_dates, verified_balance_conflict_dates }) =>
      ({ verified_balance_matches, verified_balance_conflicts, verified_balance_match_dates, verified_balance_conflict_dates });
    const merge = (review, item = ids.itemA) => db.query('select * from merge_duplicate_accounts_with_balances($1,$2,$3,$4)',
      [ids.source, ids.destination, JSON.stringify(review), item]);
    const balanceRows = async (account) => (await db.query(`select date::text, balance_cents, balance_currency, investment_currency
      from account_balances where account_id = $1 order by date`, [account])).rows;
    const empty = await reviewMerge(db);
    assert.deepEqual(reviewFields(empty), { verified_balance_matches: 0, verified_balance_conflicts: 0,
      verified_balance_match_dates: [], verified_balance_conflict_dates: [] });
    await assert.rejects(merge(empty), { code: '22023' });

    await db.query("update accounts set visibility = 'family' where id in ($1,$2)", [ids.source, ids.destination]);
    await db.query('update accounts set is_hidden = true where id = $1', [ids.source]);
    await db.query("update account_balances set balance_currency = 'USD' where account_id = $1", [ids.source]);
    // Simulate legacy annotation conflicts carried forward from older history.
    await db.exec('alter table account_balances disable trigger account_balances_sync_investment_currency');
    await db.query(`insert into account_balances (household_id, account_id, date, balance_cents, balance_currency, investment_currency)
      values
        ($1,$2,'2026-07-05',105000,'USD',null), ($1,$3,'2026-07-05',105000,null,null),
        ($1,$2,'2026-07-06',106000,'USD',null), ($1,$3,'2026-07-06',106000,null,null),
        ($1,$2,'2026-07-07',107000,'USD',null), ($1,$3,'2026-07-07',107000,null,null),
        ($1,$2,'2026-07-08',108001,'USD',null), ($1,$3,'2026-07-08',108000,null,null),
        ($1,$2,'2026-07-09',109000,'CAD',null), ($1,$3,'2026-07-09',109000,null,null),
        ($1,$2,'2026-07-10',110000,'USD',null), ($1,$3,'2026-07-10',110000,'CAD',null),
        ($1,$2,'2026-07-11',111000,'USD',null), ($1,$3,'2026-07-11',111000,null,'CAD'),
        ($1,$2,'2026-07-12',112000,'USD','CAD'), ($1,$3,'2026-07-12',112000,null,null),
        ($1,$2,'2026-07-13',113000,'USD',null), ($1,$3,'2026-07-13',113000,'USD',null)`,
    [ids.household, ids.source, ids.destination]);
    await db.exec('alter table account_balances enable trigger account_balances_sync_investment_currency');

    // Exercise the historical audience change before the hold. The reviews
    // below use the existing shared accounts on the upgraded schema.
    const sharedReview = await reviewMerge(db);
    await db.query("update accounts set visibility = 'private' where id = $1", [ids.source]);
    await assert.rejects(reviewMerge(db), /same sharing setting/);
    await assert.rejects(merge(sharedReview), /same sharing setting/);
    await db.query("update accounts set visibility = 'family' where id = $1", [ids.source]);
    await migrate();

    const earlier = await reviewMerge(db);
    assert.deepEqual(reviewFields(earlier), { verified_balance_matches: 4, verified_balance_conflicts: 5,
      verified_balance_match_dates: ['2026-07-07', '2026-07-06', '2026-07-05'],
      verified_balance_conflict_dates: ['2026-07-12', '2026-07-11', '2026-07-10'] });
    await db.query("update account_balances set balance_cents = 107100 where account_id in ($1,$2) and date = '2026-07-07'", [ids.source, ids.destination]);
    const current = await reviewMerge(db);
    assert.deepEqual(reviewFields(current), reviewFields(earlier));
    assert.notEqual(current.revision, earlier.revision);

    await db.exec('set role authenticated');
    await assert.rejects(merge(earlier), { code: '40001' });
    await assert.rejects(merge({ ...current, verified_balance_matches: 5 }), { code: '40001' });
    await assert.rejects(merge({ ...current, verified_balance_match_dates: [] }), { code: '40001' });
    await assert.rejects(merge(current, null), { code: 'MPL01' });
    await assert.rejects(db.query('select * from verified_merge_balance_overlaps($1,$2)', [ids.source, ids.destination]), { code: '42501' });
    await assert.rejects(db.query('select review_duplicate_account_merge_bank_history($1,$2)', [ids.source, ids.destination]), { code: '42501' });
    await db.exec('reset role');
    for (const role of ['anon', 'service_role']) {
      await db.exec(`set role ${role}`);
      await assert.rejects(merge(current), { code: '42501' });
      await db.exec('reset role');
    }

    await useIdentity(member);
    await db.exec('set role authenticated');
    await assert.rejects(reviewMerge(db), { code: '42501' });
    await assert.rejects(merge(current), { code: '42501' });
    await db.exec('reset role');
    await useIdentity(ids.user);
    await db.query('update profiles set household_id = $1 where id = $2', [otherHousehold, ids.user]);
    await assert.rejects(merge(current), { code: '42501' });
    await db.query('update profiles set household_id = $1 where id = $2', [ids.household, ids.user]);
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [ids.user]);
    await assert.rejects(merge(current), /Verify your authenticator/);
    await db.query('delete from auth.mfa_factors where user_id = $1', [ids.user]);

    const ready = await reviewMerge(db);
    const sourceBefore = await balanceRows(ids.source);
    const destinationBefore = await balanceRows(ids.destination);
    await db.exec(`create function test_skip_currency_write() returns trigger language plpgsql as $$ begin
      return null;
    end $$;
    create trigger test_skip_currency_write before update of balance_currency on account_balances
      for each row when (old.account_id = '${ids.destination}' and old.date = '2026-07-07') execute function test_skip_currency_write()`);
    await assert.rejects(merge(ready), { code: '40001' });
    await db.exec('drop trigger test_skip_currency_write on account_balances');
    assert.deepEqual(await balanceRows(ids.source), sourceBefore);
    assert.deepEqual(await balanceRows(ids.destination), destinationBefore);
    assert.deepEqual(await reviewMerge(db), ready, 'a short write rolls back the entire merge');

    await db.exec('set role authenticated');
    const { rows: [result] } = await merge(ready);
    assert.equal(result.balance_dates_to_copy, ready.balance_dates_to_copy);
    await assert.rejects(merge(ready), { code: '42501' });
    await db.exec('reset role');
    assert.deepEqual(await balanceRows(ids.source), sourceBefore, 'the original snapshots remain intact');
    const copy = (await balanceRows(ids.destination)).filter(({ date }) => date !== '2026-07-01');
    const matches = new Set(['2026-07-02', '2026-07-05', '2026-07-06', '2026-07-07']);
    assert.deepEqual(copy, destinationBefore.map((row) => matches.has(row.date) ? { ...row, balance_currency: 'USD' } : row));
  } finally {
    await db.close();
  }
});

test('merge history records current evidence only for the owner who performed the merge', async () => {
  const db = new PGlite();
  const member = '00000000-0000-4000-8000-000000000071';
  const anotherHousehold = '00000000-0000-4000-8000-000000000072';
  try {
    const migrate = await applyMigrations(db, {
      before: FAMILY_HOLD,
      existingUsers: [[member, 'merge-history-member@example.test']],
    });
    await seedMergeScenario(db);
    await db.query('insert into households (id,name) values ($1,\'Other household\')', [anotherHousehold]);
    await db.query('insert into household_members (household_id,user_id,role) values ($1,$2,\'member\'),($3,$2,\'owner\')',
      [ids.household, member, anotherHousehold]);
    await db.query('insert into profiles (id, household_id) values ($1,$3),($2,$3)', [ids.user, member, ids.household]);
    await db.exec(`create or replace function auth.uid() returns uuid language sql stable as
      $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$`);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids.user]);
    await db.query('update accounts set plaid_item_id = $1 where id = $2', [ids.itemA, ids.savings]);
    await db.query('update accounts set visibility = \'family\' where id in ($1,$2)', [ids.source, ids.destination]);
    await migrate();
    const [manualA, manualB] = (await db.query(`insert into accounts (household_id, owner_user_id, name, type, currency, is_manual, mask)
      values ($1,$2,'Two manual accounts','depository','USD',true,'1234'), ($1,$2,'Two manual accounts','depository','USD',true,'1234')
      returning id`, [ids.household, ids.user])).rows;
    const history = async (householdId = ids.household, at = null, id = null) =>
      (await db.query('select * from read_owned_merge_history($1,$2,$3)', [householdId, at, id])).rows;
    await db.exec('set role authenticated');
    assert.deepEqual(await history(), []);
    await assert.rejects(db.query('select review_duplicate_account_merge($1,$2)', [manualA.id, manualB.id]),
      /need separate bank connections/);
    const preview = await reviewMerge(db);
    await db.query('select * from merge_duplicate_accounts($1,$2,$3)', [ids.source, ids.destination, JSON.stringify(preview)]);
    const [original] = await history();
    assert.deepEqual({ ...original, merged_at: Boolean(original.merged_at) }, {
      source_id: ids.source, source_name: 'Checking A', currency: 'USD', merged_at: true,
      retained_archived_entries: 1, retained_balance_dates: 2,
      kept_account_id: ids.destination, kept_account_name: 'Checking B', kept_account_status: 'active',
    });
    await assert.rejects(history(anotherHousehold), { code: '42501' });
    assert.deepEqual(await history(ids.household, original.merged_at, original.source_id), []);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [member]);
    assert.deepEqual(await history(), [], 'Family visibility does not disclose the archived account history');
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids.user]);
    await db.exec('reset role');
    await db.query(`insert into accounts (household_id, owner_user_id, name, type, currency, deleted_at, merged_at,
      merged_into_account_id, merged_by_user_id, is_hidden, include_in_net_worth)
      select $1, $2, 'Older merge ' || number, 'depository', 'USD', timestamp '2000-01-01', timestamp '2000-01-01',
        $3, $2, true, false from generate_series(1,21) number`, [ids.household, ids.user, ids.destination]);
    const firstPage = await history();
    assert.equal(firstPage.length, 21);
    const cursor = firstPage[19];
    const secondPage = await history(ids.household, cursor.merged_at, cursor.source_id);
    assert.equal(secondPage.length, 2);
    assert.equal(new Set([...firstPage.slice(0, 20), ...secondPage].map(({ source_id }) => source_id)).size, 22);
    await db.query('update accounts set is_hidden = true where id = $1', [ids.destination]);
    assert.equal((await history())[0].kept_account_status, 'hidden');
    assert.equal((await history())[0].kept_account_id, ids.destination);
    await db.query('update accounts set deleted_at = now() where id = $1', [ids.destination]);
    assert.equal((await history())[0].kept_account_status, 'archived');
    assert.equal((await history())[0].kept_account_id, null);
    // Reproduce the retained ownership state written by trusted account maintenance.
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
    await db.query(`update accounts set owner_user_id = $1, is_manual = true, plaid_item_id = null, plaid_account_id = null
      where id = $2`, [member, ids.destination]);
    await db.query("select set_config('request.jwt.claim.sub', $1, false)", [ids.user]);
    const [afterOwnershipChange] = await history();
    assert.deepEqual([afterOwnershipChange.kept_account_status, afterOwnershipChange.kept_account_name, afterOwnershipChange.kept_account_id],
      ['unavailable', null, null]);
    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [ids.user]);
    await db.exec('set role authenticated');
    await assert.rejects(history(), { code: '42501' }, 'the history requires the existing financial MFA gate');
    await db.exec('set role anon');
    await assert.rejects(history(), /permission denied/);
  } finally {
    await db.close();
  }
});

test('data-trust migration executes and preserves merge invariants', async () => {
  const db = new PGlite();
  await db.waitReady;

  try {
    const migrate = await applyMigrations(db, { before: RECEIPT_HOLD });
    await seedMergeScenario(db);

    const preview = await reviewMerge(db);

    assert.deepEqual(
      {
        source: Number(preview.source_transaction_count),
        overlap: Number(preview.overlapping_transaction_count),
        moved: Number(preview.transaction_count_to_move),
        copied: Number(preview.balance_dates_to_copy),
        sourceItemEmpty: preview.source_item_will_be_empty,
      },
      {
        source: 4,
        overlap: 1,
        moved: 3,
        copied: 1,
        sourceItemEmpty: true,
      },
    );

    await db.exec(`
      insert into plaid_item_secrets (item_id, access_token) values ('${ids.itemA}', 'synthetic');
      insert into transaction_receipts (transaction_id, household_id,owner_user_id,content_type,size_bytes,state)
      values ('${ids.sourceOverlapA}', '${ids.household}', '${ids.user}', 'image/jpeg',100,'available');
    `);
    // A receipt added after the preview still invalidates it after the hold.
    await migrate();
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select * from merge_duplicate_accounts($1,$2)', [ids.source,ids.destination]), /Preview the merge again/);
    await assert.rejects(db.query('select * from move_verified_duplicate_data($1,$2)', [ids.source,ids.destination]), /permission denied/);
    await assert.rejects(db.query('select * from merge_duplicate_accounts($1,$2,$3,$4)',
      [ids.source,ids.destination,JSON.stringify(preview),ids.itemA]), /Preview the merge again/);
    const fresh = await reviewMerge(db);
    assert.equal(fresh.overlapping_transaction_count, preview.overlapping_transaction_count);
    assert.equal(fresh.receipts_to_move, 1);
    await db.query('select * from merge_duplicate_accounts($1,$2,$3,$4)',
      [ids.source,ids.destination,JSON.stringify(fresh),ids.itemA]);
    assert.deepEqual((await db.query('select item_id from pending_merge_disconnects()')).rows, [{ item_id: ids.itemA }]);
    await db.exec('reset role');
    assert.equal((await db.query('select transaction_id from transaction_receipts')).rows[0].transaction_id, ids.destinationOverlap);
    assert.equal((await db.query('select mode from plaid_disconnect_receipts')).rows[0].mode, 'remove');
    await assert.rejects(db.query(`insert into accounts(household_id,owner_user_id,plaid_item_id,name,type,is_asset)
      values ($1,$2,$3,'Late account','depository',true)`,[ids.household,ids.user,ids.itemA]),/disconnecting/);

    const sourceAccount = (
      await db.query(`
        select deleted_at, merged_into_account_id, merged_by_user_id
        from accounts
        where id = '${ids.source}'
      `)
    ).rows[0];

    assert.ok(sourceAccount.deleted_at);
    assert.equal(sourceAccount.merged_into_account_id, ids.destination);
    assert.equal(sourceAccount.merged_by_user_id, ids.user);

    const destinationRoots = await db.query(`
      select id
      from transactions
      where account_id = '${ids.destination}'
        and parent_id is null
        and deleted_at is null
      order by id
    `);
    assert.equal(destinationRoots.rows.length, 5);

    const movedSplit = (
      await db.query(`
        select account_id, parent_id
        from transactions
        where id = '${ids.sourceSplit}'
      `)
    ).rows[0];
    assert.deepEqual(movedSplit, {
      account_id: ids.destination,
      parent_id: ids.sourceUnique,
    });

    assert.deepEqual(
      (
        await db.query(`
          select id, account_id, transfer_pair_id
          from transactions
          where id in ('${ids.sourceOverlapB}', '${ids.mergeTransfer}')
          order by id
        `)
      ).rows,
      [
        {
          id: ids.sourceOverlapB,
          account_id: ids.destination,
          transfer_pair_id: ids.mergeTransfer,
        },
        {
          id: ids.mergeTransfer,
          account_id: ids.savings,
          transfer_pair_id: ids.sourceOverlapB,
        },
      ],
    );

    assert.deepEqual(
      (
        await db.query(`
          select id, account_id, transfer_pair_id
          from transactions
          where id in (
            '${ids.sourceSameAccountTransfer}',
            '${ids.destinationSameAccountTransfer}'
          )
          order by id
        `)
      ).rows,
      [
        {
          id: ids.sourceSameAccountTransfer,
          account_id: ids.destination,
          transfer_pair_id: null,
        },
        {
          id: ids.destinationSameAccountTransfer,
          account_id: ids.destination,
          transfer_pair_id: null,
        },
      ],
    );

    const archivedOverlap = await db.query(`
      select id
      from transactions
      where account_id = '${ids.source}'
        and deleted_at is not null
    `);
    assert.equal(archivedOverlap.rows.length, 1);

    const reconciled = (
      await db.query(`
        select description, notes, needs_review
        from transactions
        where id = '${ids.destinationOverlap}'
      `)
    ).rows[0];
    assert.deepEqual(reconciled, {
      // Destination display edits win; source notes/tags still fill missing
      // metadata without overwriting the kept account's version.
      description: 'Coffee',
      notes: 'Keep this note',
      needs_review: false,
    });

    assert.equal(
      (
        await db.query(`
          select count(*)::integer as count
          from transaction_tags
          where transaction_id = '${ids.destinationOverlap}'
            and tag_id = '${ids.tag}'
        `)
      ).rows[0].count,
      1,
    );

    const balanceDates = await db.query(`
      select to_char(date, 'YYYY-MM-DD') as day
      from account_balances
      where account_id = '${ids.destination}'
      order by date
    `);
    assert.deepEqual(
      balanceDates.rows.map((row) => row.day),
      ['2026-07-01', '2026-07-02'],
    );
  } finally {
    await db.close();
  }
});

test('merge preserves manual activity and text distinctions and rejects an unchanged-count stale review', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('update accounts set plaid_item_id = $1 where id = $2', [ids.itemA, ids.savings]);
    await db.query('update transactions set plaid_transaction_id = null where id in ($1,$2)', [ids.sourceOverlapA, ids.sourceOverlapB]);
    await db.query(`insert into transactions (household_id, account_id, date, amount_cents, description, original_description, plaid_transaction_id)
      values ($1,$2,'2026-07-02',-1645,'CA-FÉ','CA-FÉ','different-bank-text-1'),
        ($1,$3,'2026-07-02',-1645,'CAFÉ','CAFÉ','different-bank-text-2')`, [ids.household, ids.source, ids.destination]);
    const first = await reviewMerge(db);
    assert.equal(first.overlapping_transaction_count, 0);
    assert.equal(first.transaction_count_to_move, 5);
    await db.query("update transactions set notes = 'Edited after review' where id = $1", [ids.sourceOverlapA]);
    const updated = await reviewMerge(db);
    assert.equal(updated.transaction_count_to_move, first.transaction_count_to_move);
    assert.notEqual(updated.revision, first.revision);
    const merge = (review) => db.query('select * from merge_duplicate_accounts($1,$2,$3)', [ids.source, ids.destination, JSON.stringify(review)]);
    await assert.rejects(merge(first), /Preview the merge again/);
    await merge(updated);
    const rows = await db.query('select id, account_id, deleted_at from transactions where id in ($1,$2,$3) order by id',
      [ids.sourceOverlapA, ids.sourceOverlapB, ids.destinationOverlap]);
    assert.equal(rows.rows.length, 3);
    assert.ok(rows.rows.every(({ account_id, deleted_at }) => account_id === ids.destination && deleted_at === null));
    assert.equal((await db.query("select count(*)::int as count from transactions where plaid_transaction_id like 'different-bank-text-%' and deleted_at is null")).rows[0].count, 2);
  } finally {
    await db.close();
  }
});

test('merge blocks unmatched pending entries and reconciles a matching hold through the kept connection', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('update accounts set plaid_item_id = $1 where id = $2', [ids.itemA, ids.savings]);
    const addHold = (account, providerId) => db.query(`insert into transactions
      (household_id, account_id, date, amount_cents, description, original_description, plaid_transaction_id, is_pending)
      values ($1,$2,'2026-07-02',-3478,'Gas hold','GAS STATION AUTH',$3,true)`, [ids.household, account, providerId]);
    const old = await reviewMerge(db);
    await addHold(ids.source, 'old-pending');
    await assert.rejects(reviewMerge(db), /pending activity/);
    await assert.rejects(db.query('select * from merge_duplicate_accounts($1,$2,$3)',
      [ids.source, ids.destination, JSON.stringify(old)]), /pending activity/);
    await addHold(ids.destination, 'kept-pending');
    const preview = await reviewMerge(db);
    assert.equal(preview.overlapping_transaction_count, 2);
    await db.query('select * from merge_duplicate_accounts($1,$2,$3)', [ids.source, ids.destination, JSON.stringify(preview)]);
    const [kept] = (await db.query(`select id, plaid_transaction_id, account_id from transactions
      where is_pending and deleted_at is null`)).rows;
    assert.equal(kept.plaid_transaction_id, 'kept-pending');
    assert.equal(kept.account_id, ids.destination);
    const charge = (plaid_account_id, plaid_transaction_id, pending_transaction_id) => ({
      operation: 'added', plaid_account_id, plaid_transaction_id, pending_transaction_id,
      date: '2026-07-02', amount_cents: -3478, currency: 'USD', is_pending: false, original_description: 'GAS STATION AUTH',
    });
    for (const [itemId, payload] of [[ids.itemA, charge('account-a', 'old-posted', 'old-pending')],
      [ids.itemB, charge('account-b', 'kept-posted', 'kept-pending')]]) {
      await db.query("select * from apply_plaid_transaction_sync($1,$2,null,'after-merge',now(),'[]',$3,'{}')",
        [itemId, ids.household, JSON.stringify([payload])]);
    }
    assert.deepEqual((await db.query("select id, plaid_transaction_id from transactions where plaid_transaction_id in ('old-posted','kept-posted')")).rows,
      [{ id: kept.id, plaid_transaction_id: 'kept-posted' }]);
  } finally {
    await db.close();
  }
});

test('a source-account bank correction and its recoverable archived allocations block merge', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('insert into profiles (id, household_id) values ($1, $2)', [ids.user, ids.household]);
    await db.query('update accounts set plaid_item_id = $1 where id = $2', [ids.itemA, ids.savings]);
    await db.query('update transactions set amount_cents = -1500 where id = $1', [ids.sourceSplit]);
    await db.query(`insert into transactions (household_id, account_id, parent_id, date, amount_cents, currency, description)
      values ($1, $2, $3, '2026-07-02', -1000, 'USD', 'Produce')`, [ids.household, ids.source, ids.sourceUnique]);
    const initial = await reviewMerge(db);
    const change = (currency) => ({
      operation: 'modified', plaid_account_id: 'account-a', plaid_transaction_id: 'merge-fixture-' + ids.sourceUnique,
      amount_cents: -2500, currency, date: '2026-07-02', is_pending: false, original_description: 'GROCERY MART',
    });
    const sync = async (start, next, currency) => (await db.query(
      "select * from apply_reviewed_plaid_transaction_sync($1,$2,$3,$4,now(),'[]',$5,'{}')",
      [ids.itemA, ids.household, start, next, JSON.stringify([change(currency)])])).rows[0];
    const merge = async () => db.query('select * from merge_duplicate_accounts($1,$2,$3)', [ids.source, ids.destination, JSON.stringify(initial)]);
    const reviews = async () => (await db.query('select * from public.read_plaid_activity_reviews()')).rows;

    assert.equal((await sync(null, 'corrected', 'CAD')).review_required, true);
    await assert.rejects(reviewMerge(db), /bank correction|bank activity review/i);
    await assert.rejects(merge(), /bank correction|bank activity review/i);
    const { rows: [reverse] } = await db.query('select review_duplicate_account_merge($1,$2) as review', [ids.destination, ids.source]);
    assert.ok(reverse.review.revision, 'the account with the open correction can still be kept');
    const [pending] = await reviews();
    await db.query('select set_plaid_activity_review_approval($1,$2,true)', [pending.id, pending.revision]);
    assert.equal((await sync(null, 'corrected', 'CAD')).applied, true);
    await assert.rejects(reviewMerge(db), /archived allocations|bank correction/i);

    assert.equal((await sync('corrected', 'returned', 'USD')).applied, true);
    const [restorable] = await reviews();
    assert.equal(restorable.can_restore, true);
    await db.query('select restore_plaid_activity_allocations($1,$2)', [restorable.id, restorable.revision]);
    const preview = await reviewMerge(db);
    await db.query('select * from merge_duplicate_accounts($1,$2,$3)', [ids.source, ids.destination, JSON.stringify(preview)]);
    const { rows: allocations } = await db.query(`select account_id, amount_cents::int, deleted_at
      from transactions where parent_id = $1 order by amount_cents`, [ids.sourceUnique]);
    assert.deepEqual(allocations, [
      { account_id: ids.destination, amount_cents: -1500, deleted_at: null },
      { account_id: ids.destination, amount_cents: -1000, deleted_at: null },
    ]);
  } finally {
    await db.close();
  }
});

test('a recent provider-removed hold still awaiting posting blocks retirement of the source account', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('update accounts set plaid_item_id = $1 where id = $2', [ids.itemA, ids.savings]);
    const initial = await reviewMerge(db);
    const { rows: [hold] } = await db.query(`insert into transactions
      (household_id, account_id, date, amount_cents, description, currency, plaid_transaction_id, is_pending)
      values ($1,$2,'2026-07-05',-1025,'Treatment supplies','USD','removed-hold',true) returning id`,
    [ids.household, ids.source]);
    const { rows: [delta] } = await db.query(`select * from apply_plaid_transaction_sync(
      $1,$2,null,'removed',now(),'[]','[]',array['removed-hold'])`, [ids.itemA, ids.household]);
    assert.equal(delta.removed, 1);
    await assert.rejects(reviewMerge(db), /waiting for a bank posting|pending activity/);
    await assert.rejects(db.query('select * from merge_duplicate_accounts($1,$2,$3)',
      [ids.source, ids.destination, JSON.stringify(initial)]), /waiting for a bank posting|pending activity/);
    await db.query("update transactions set deleted_at = now() - interval '8 days', plaid_pending_removed_at = now() - interval '8 days' where id = $1", [hold.id]);
    assert.ok((await reviewMerge(db)).revision);
  } finally {
    await db.close();
  }
});

test('review shows linked rules and transfers, while a merge retains choices without creating a same-account pair', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('update accounts set plaid_item_id = $1 where id = $2', [ids.itemA, ids.savings]);
    await db.query(`insert into transaction_rules (household_id, account_id, name, match_description,
      match_description_normalized, flag_for_review) values ($1,$2,'Old bank rule','COFFEE SHOP','',true)`, [ids.household, ids.source]);
    await db.query('insert into transaction_rule_tag_removals (transaction_id, tag_id) values ($1,$2)', [ids.destinationOverlap, ids.tag]);
    const [peer] = (await db.query(`insert into transactions (household_id, account_id, date, amount_cents, description)
      values ($1,$2,'2026-07-01',1000,'Offset on kept account') returning id`, [ids.household, ids.destination])).rows;
    await db.query('select link_transfer_pair($1,$2)', [ids.sourceOverlapA, peer.id]);
    const preview = await reviewMerge(db);
    assert.equal(preview.source_rules, 1);
    assert.equal(preview.transfers_to_unlink, 2);
    await db.query('select * from merge_duplicate_accounts($1,$2,$3)', [ids.source, ids.destination, JSON.stringify(preview)]);
    assert.deepEqual((await db.query('select account_id, flag_for_review from transaction_rules')).rows,
      [{ account_id: ids.source, flag_for_review: true }]);
    assert.deepEqual((await db.query('select tag_id from transaction_tags where transaction_id = $1', [ids.destinationOverlap])).rows, []);
    assert.equal((await db.query('select transfer_pair_id from transactions where id = $1', [peer.id])).rows[0].transfer_pair_id, null);
    assert.equal((await db.query('select transfer_pair_id from transactions where id = $1', [ids.destinationOverlap])).rows[0].transfer_pair_id, null);
  } finally {
    await db.close();
  }
});

test('a recorded sale that outlives its position keeps the investment account from being archived', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query("update accounts set type = 'investment' where id in ($1,$2)", [ids.source, ids.destination]);
    const first = await reviewMerge(db);
    await db.query(`insert into investment_disposals (id, account_id, owner_user_id, account_name, currency,
      trade_date, security_name, quantity_micros, gross_proceeds_cents, selling_fees_cents)
      values (gen_random_uuid(),$1,$2,'Checking A','USD','2026-07-01','A sold position',1000000,1000,0)`, [ids.source, ids.user]);
    await assert.rejects(reviewMerge(db), /investment journal, sales/);
    await assert.rejects(db.query('select * from merge_duplicate_accounts($1,$2,$3,$4)',
      [ids.source, ids.destination, JSON.stringify(first), ids.itemA]), /investment journal, sales/);
    assert.equal((await db.query('select deleted_at from accounts where id = $1', [ids.source])).rows[0].deleted_at, null);
    assert.equal((await db.query('select count(*)::int as count from investment_disposals')).rows[0].count, 1);
  } finally {
    await db.close();
  }
});

test('review requires ownership of both connections and protects other members’ linked records', async () => {
  const db = new PGlite();
  const member = '00000000-0000-4000-8000-000000000091';
  const memberItem = '00000000-0000-4000-8000-000000000092';
  const memberAccount = '00000000-0000-4000-8000-000000000093';
  try {
    const migrate = await applyMigrations(db, {
      before: FAMILY_HOLD,
      existingUsers: [[member, 'merge-member@example.test']],
    });
    await seedMergeScenario(db);
    await db.query("insert into household_members (user_id, household_id, role) values ($1,$2,'member')", [member, ids.household]);
    await db.query("update accounts set visibility = 'family' where id in ($1,$2)", [ids.source, ids.destination]);
    await db.query(`insert into plaid_items (id, household_id, owner_user_id, plaid_item_id, plaid_institution_id, institution_name)
      values ($1,$2,$3,'member-item','ins_1','Example Bank')`, [memberItem, ids.household, member]);
    await db.query(`insert into accounts (id, household_id, owner_user_id, visibility, plaid_item_id,
      plaid_account_id, name, type, currency, mask, is_asset)
      values ($1,$2,$3,'family',$4,'member-checking','Member checking','depository','USD','1234',true)`,
    [memberAccount, ids.household, member, memberItem]);
    await migrate();
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select review_duplicate_account_merge($1,$2)', [ids.source, memberAccount]), /must belong to you/);
    await db.exec('reset role');
    await db.query(`insert into recurring_bill_plans (household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date)
      values ($1,$2,$3,'Member’s private schedule',1500,'USD','monthly','2026-08-01')`, [ids.household, member, ids.source]);
    await db.exec('set role authenticated');
    await assert.rejects(reviewMerge(db), (error) => error.message.includes('linked Family records') &&
      !error.message.includes('Member’s private schedule'));
    assert.equal((await db.query('select deleted_at from accounts where id = $1', [ids.source])).rows[0].deleted_at, null);
  } finally {
    await db.close();
  }
});

test('an authenticated owner can merge with a surviving sibling, protecting receipts, access and explicit choices', async () => {
  const db = new PGlite();
  try {
    const migrate = await applyMigrations(db, { before: FAMILY_HOLD });
    await seedMergeScenario(db);
    await db.query("update accounts set visibility = 'family' where id = $1", [ids.source]);
    await migrate(RECEIPT_HOLD);
    await db.exec(`
      update accounts set plaid_item_id = '${ids.itemA}' where id = '${ids.savings}';
      update transactions set review_overridden = true, needs_review = true where id = '${ids.destinationOverlap}';
      insert into transaction_receipts (
        transaction_id, household_id, owner_user_id, content_type, size_bytes, state, description, legacy_primary
      ) values ('${ids.sourceOverlapA}', '${ids.household}', '${ids.user}', 'image/jpeg', 10, 'available', 'Original', true),
        ('${ids.destinationOverlap}', '${ids.household}', '${ids.user}', 'image/jpeg', 11, 'uploading', null, true),
        ('${ids.sourceOverlapA}', '${ids.household}', '${ids.user}', 'application/pdf', 12, 'available', 'Itemized', false);
      set role authenticated;
    `);
    const merge = async () => db.query('select * from merge_duplicate_accounts($1,$2,$3)',
      [ids.source, ids.destination, JSON.stringify(await reviewMerge(db))]);
    await assert.rejects(merge(), /same sharing/);
    await db.exec(`reset role; update accounts set visibility = 'private' where id = '${ids.source}'; set role authenticated`);
    await assert.rejects(merge(), /receipts/);
    await db.exec(`reset role; update transaction_receipts set state = 'available'
      where transaction_id = '${ids.destinationOverlap}'`);
    // Finish the pre-existing upload before testing receipt moves on the held schema.
    await migrate();
    await db.exec(`insert into auth.mfa_factors (user_id,status) values ('${ids.user}','verified'); set role authenticated`);
    await assert.rejects(merge(), /authenticator/);
    await db.exec('reset role; delete from auth.mfa_factors');
    const before = (await db.query('select id, size_bytes from transaction_receipts order by size_bytes')).rows;
    await db.exec('set role authenticated');
    assert.equal((await merge()).rows[0].source_item_will_be_empty, false);
    assert.deepEqual((await db.query('select * from pending_merge_disconnects()')).rows, []);
    await db.exec('reset role');
    const receipts = (await db.query(`
      select id, size_bytes, transaction_id, description, legacy_primary from transaction_receipts order by size_bytes
    `)).rows;
    assert.deepEqual(receipts, before.map((receipt, index) => ({
      ...receipt,
      transaction_id: ids.destinationOverlap,
      description: ['Original', null, 'Itemized'][index],
      legacy_primary: index === 1,
    })));
    assert.equal((await db.query('select needs_review from transactions where id=$1', [ids.destinationOverlap])).rows[0].needs_review, true);
    assert.equal((await db.query('select account_id from transactions where id=$1', [ids.sourceSplit])).rows[0].account_id, ids.destination);
  } finally {
    await db.close();
  }
});

test('transfer matching is symmetric, guarded, and reversible', async () => {
  const db = new PGlite();
  await db.waitReady;

  try {
    await applyMigrations(db);
    await seedMergeScenario(db);

    await db.exec(`
      insert into transactions (
        id,
        household_id,
        account_id,
        date,
        amount_cents,
        currency,
        description,
        needs_review
      )
      values
        (
          '${ids.transferOut}',
          '${ids.household}',
          '${ids.destination}',
          '2026-07-10',
          -50000,
          'USD',
          'Transfer out',
          false
        ),
        (
          '${ids.transferIn}',
          '${ids.household}',
          '${ids.savings}',
          '2026-07-11',
          50000,
          'USD',
          'Transfer in',
          false
        );
    `);

    assert.deepEqual(
      (
        await db.query(`
          select id, days_apart
          from transfer_candidates('${ids.transferOut}')
        `)
      ).rows,
      [{ id: ids.transferIn, days_apart: 1 }],
    );

    await db.query(`
      select link_transfer_pair('${ids.transferOut}', '${ids.transferIn}')
    `);

    assert.deepEqual(
      (
        await db.query(`
          select id, transfer_pair_id
          from transactions
          where id in ('${ids.transferOut}', '${ids.transferIn}')
          order by id
        `)
      ).rows,
      [
        { id: ids.transferOut, transfer_pair_id: ids.transferIn },
        { id: ids.transferIn, transfer_pair_id: ids.transferOut },
      ],
    );

    await db.exec(`
      update transactions
      set description = 'Renamed transfer'
      where id = '${ids.transferOut}'
    `);
    assert.equal(
      (
        await db.query(`
          select transfer_pair_id
          from transactions
          where id = '${ids.transferOut}'
        `)
      ).rows[0].transfer_pair_id,
      ids.transferIn,
    );

    // Amount/date/account/reporting-state edits invalidate the identity and
    // therefore unlink both sides in the same database transaction.
    await db.exec(`
      update transactions
      set amount_cents = -51000
      where id = '${ids.transferOut}'
    `);
    assert.ok(
      (
        await db.query(`
          select transfer_pair_id
          from transactions
          where id in ('${ids.transferOut}', '${ids.transferIn}')
        `)
      ).rows.every((row) => row.transfer_pair_id === null),
    );

    await db.exec(`
      update transactions
      set amount_cents = -50000
      where id = '${ids.transferOut}'
    `);
    await db.query(`
      select link_transfer_pair('${ids.transferOut}', '${ids.transferIn}')
    `);
    await db.query(`select unlink_transfer_pair('${ids.transferOut}')`);

    assert.ok(
      (
        await db.query(`
          select transfer_pair_id
          from transactions
          where id in ('${ids.transferOut}', '${ids.transferIn}')
        `)
      ).rows.every((row) => row.transfer_pair_id === null),
    );

    await assert.rejects(
      db.exec(`
        update transactions
        set transfer_pair_id = '${ids.transferIn}'
        where id = '${ids.transferOut}'
      `),
      /Transfer pair integrity check failed/,
    );

    await db.exec(`
      update transactions
      set amount_cents = -49000
      where id = '${ids.transferOut}'
    `);
    await assert.rejects(
      db.query(`
        select link_transfer_pair('${ids.transferOut}', '${ids.transferIn}')
      `),
      /not a valid transfer pair/,
    );
  } finally {
    await db.close();
  }
});

test('a household environment change preserves its older same-environment merge but cannot authorize a mixed merge', async () => {
  const db = new PGlite();
  try {
    await applyMigrations(db);
    await seedMergeScenario(db);
    await db.query('insert into profiles (id, household_id) values ($1,$2)', [ids.user, ids.household]);
    await db.query('update accounts set plaid_item_id=$1 where id=$2', [ids.itemA, ids.savings]);
    const reviewBefore = await reviewMerge(db);
    await db.query("update households set plaid_environment='sandbox' where id=$1", [ids.household]);
    assert.deepEqual(await reviewMerge(db), reviewBefore);
    assert.deepEqual((await db.query('select distinct plaid_environment from plaid_items')).rows, [{ plaid_environment: 'production' }]);

    const sandboxItem = crypto.randomUUID();
    const sandboxAccount = crypto.randomUUID();
    await db.query(`insert into plaid_items (id,household_id,owner_user_id,plaid_item_id,plaid_institution_id,institution_name,plaid_environment)
      select $1,id,$2,'new-sandbox-item','ins_1','Example Bank',plaid_environment from households where id=$3`,
    [sandboxItem, ids.user, ids.household]);
    await db.query(`insert into accounts (id,household_id,owner_user_id,plaid_item_id,plaid_account_id,name,mask,type,subtype,currency,visibility)
      values ($1,$2,$3,$4,'new-sandbox-account','Checking A','1234','depository','checking','USD','private')`,
    [sandboxAccount, ids.household, ids.user, sandboxItem]);

    const mixed = { code: '22023', message: 'Choose bank connections that use the same Plaid environment.' };
    await db.exec('set role authenticated');
    await assert.rejects(db.query('select review_duplicate_account_merge($1,$2)', [ids.source, sandboxAccount]), mixed);
    await assert.rejects(db.query('select * from account_merge_preview($1,$2)', [sandboxAccount, ids.destination]), mixed);
    await db.exec('reset role');

    // A stored review must also fail if a privileged update changes an Item's
    // environment before confirmation, even though both accounts stay visible.
    await db.query("update plaid_items set plaid_environment='sandbox' where id=$1", [ids.itemA]);
    await db.exec('set role authenticated');
    const merge = (review) => db.query('select * from merge_duplicate_accounts($1,$2,$3)',
      [ids.source, ids.destination, JSON.stringify(review)]);
    await assert.rejects(merge(reviewBefore), mixed);
    await db.exec('reset role');
    const { rows: [unchanged] } = await db.query(`select account.deleted_at, entry.account_id
      from accounts account join transactions entry on entry.id=$2 where account.id=$1`, [ids.source, ids.sourceUnique]);
    assert.deepEqual(unchanged, { deleted_at: null, account_id: ids.source });

    await db.query("update plaid_items set plaid_environment='production' where id=$1", [ids.itemA]);
    await db.exec('set role authenticated');
    const { rows: [merged] } = await merge(await reviewMerge(db));
    assert.equal(Number(merged.transaction_count_to_move), reviewBefore.transaction_count_to_move);
  } finally {
    await db.close();
  }
});
