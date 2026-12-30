import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import {
  EMPTY_REPORT_FILTERS, filterReportTransactions, reportableTransactions,
} from '../packages/core/src/domain/reports.ts';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const uuid = (value) => `16000000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const [owner, member, shared, privateAccount, group, food, travel, originalTag, allocationTag, shop, otherShop] =
  Array.from({ length: 11 }, (_, index) => uuid(index + 1));
const [root, foodPart, travelPart, secondRoot, secondFood, secondTravel, hiddenRoot, hiddenFood, hiddenTravel,
  removedRoot, removedPart, standalone, pending, privateRoot, unclassified] = Array.from({ length: 15 }, (_, index) => uuid(index + 20));
const date = '2026-12-21';

async function asUser(db, userId, operation) {
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: userId, aal: 'aal1' })]);
  await db.exec('set role authenticated');
  try { return await operation(); } finally { await db.exec('reset role; reset request.jwt.claims'); }
}

async function fixture(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb not null default '{}');
    create table auth.mfa_factors(user_id uuid not null,status text not null);
    create table auth.sessions(id uuid primary key,user_id uuid not null,aal text);
    create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
  `);
  for (const path of (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort()) {
    let sql = await readFile(new URL(path, migrations), 'utf8');
    if (path === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    if (path === '20261223013000_activity_currency_refinement.sql') {
      const legacy = async () => (await db.query(`select pg_get_functiondef(oid) as body, proacl::text as grants
        from pg_proc where proname='read_ledger_transaction_page' and pronamespace='public'::regnamespace`)).rows;
      const original = await legacy();
      assert.equal(original.length, 1);
      await db.exec(sql);
      assert.deepEqual(await legacy(), original, 'preserve existing invoker and grants independently of v2');
    } else if (path === '20261224080000_order_activity_by_recorded_time.sql' ||
        path === '20261224090000_preserve_purchase_time_for_splits.sql') {
      const legacy = async () => (await db.query(`select pg_get_functiondef(oid) as body, proacl::text as grants
        from pg_proc where pronamespace='public'::regnamespace and proname in
          ('read_ledger_transaction_page','read_ledger_transaction_page_v2','read_saved_activity_transaction_page')
        order by proname`)).rows;
      const originals = await legacy();
      assert.equal(originals.length, 3);
      await db.exec(sql);
      assert.deepEqual(await legacy(), originals);
    } else if (path === '20261225060000_find_activity_by_words.sql' ||
        path === '20261225180000_normalize_activity_search.sql') {
      const matcherContract = async () => (await db.query(`
        select oid, proacl, prosecdef, provolatile, proconfig, proargnames
        from pg_proc where oid = 'public.ledger_matches_literal(public.transactions,text)'::regprocedure
      `)).rows;
      const before = await matcherContract();
      assert.equal(before.length, 1);
      await db.exec(sql);
      assert.deepEqual(await matcherContract(), before);
    } else await db.exec(sql);
  }
  await db.exec(fictionalEnrollment);
  await db.query("insert into auth.users(id,email) values ($1,'owner@example.test'),($2,'member@example.test')", [owner, member]);
  const { rows: [{ household_id: home }] } = await db.query('select household_id from profiles where id=$1', [owner]);
  const token = await asUser(db, owner, async () => (await db.query(
    "select token from create_family_invitation('member@example.test')",
  )).rows[0].token);
  await asUser(db, member, () => db.query('select * from accept_family_invitation($1)', [token]));
  await db.query(`insert into accounts(id,household_id,owner_user_id,name,type,visibility) values
    ($1,$3,$4,'Shared checking','depository','family'),($2,$3,$4,'Private card','credit','private')`, [shared, privateAccount, home, owner]);
  await db.query("insert into category_groups(id,household_id,name,type) values ($1,$2,'Expenses fixture','expense')", [group, home]);
  await db.query("insert into categories(id,household_id,group_id,name) values ($1,$3,$4,'Food fixture'),($2,$3,$4,'Travel fixture')", [food, travel, home, group]);
  await db.query("insert into tags(id,household_id,name) values ($1,$3,'Original label'),($2,$3,'Allocation label')", [originalTag, allocationTag, home]);
  await db.query("insert into merchants(id,household_id,account_id,name) values ($1,$3,$4,'Unusual %_* shop'),($2,$3,$4,'Travel supplier')", [shop, otherShop, home, shared]);

  async function create(id, description, amount, options = {}) {
    await db.query(`insert into transactions(id,household_id,account_id,date,description,amount_cents,category_id,
      parent_id, merchant_id,notes,is_hidden,is_pending,needs_review)
      values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12,$13)`, [id, home, options.account ?? shared,
      date, description, amount, options.category === undefined ? food : options.category, options.parent ?? null, options.merchant ?? null,
      options.note ?? null, options.hidden ?? false, options.pending ?? false, options.needsReview ?? false]);
  }
  await create(root, 'Groceries root', -1000, { merchant: shop, needsReview: true });
  await create(foodPart, 'Grocery allocation', -600, { parent: root, merchant: shop });
  await create(travelPart, 'Trip allocation', -400, { parent: root, category: travel, merchant: otherShop });
  await create(secondRoot, 'Second original', -900);
  await create(secondFood, 'Pantry allocation', -300, { parent: secondRoot, note: 'Fresh broth' });
  await create(secondTravel, 'Transit allocation', -600, { parent: secondRoot, category: travel, hidden: true });
  await create(hiddenRoot, 'Hidden original', -1700, { hidden: true });
  await create(hiddenFood, 'Hidden groceries', -1200, { parent: hiddenRoot });
  await create(hiddenTravel, 'Hidden trip', -500, { parent: hiddenRoot, category: travel, hidden: true });
  await create(removedRoot, 'Removed original', -41);
  await create(removedPart, 'Removed allocation', -41, { parent: removedRoot });
  await db.query('update transactions set deleted_at=now() where id=$1', [removedRoot]);
  await create(standalone, 'Standalone %_* entry', -500);
  await create(pending, 'Pending entry', -800, { pending: true });
  await create(privateRoot, 'Private fresh broth purchase', -200, { account: privateAccount });
  await create(unclassified, 'Uncategorized entry', -100, { category: null });
  await db.query(`insert into transaction_tags(household_id,transaction_id,tag_id) values
    ($1,$2,$3),($1,$4,$5),($1,$6,$5),($1,$7,$3),($1,$8,$3),($1,$9,$5)`,
  [home, root, originalTag, foodPart, allocationTag, secondFood, hiddenRoot, standalone, removedPart]);
  await db.query(`insert into family_transaction_attributions(transaction_id,household_id,account_id,member_user_id)
    values ($1,$2,$3,$4)`, [root, home, shared, member]);
  await db.query(`insert into family_transaction_review_assignments(transaction_id,household_id,account_id,reviewer_user_id)
    values ($1,$2,$3,$4)`, [root, home, shared, member]);
  return home;
}

test('split-aware ledger pages match report allocations and preserve original review and editing scope', async (t) => {
  const db = new PGlite();
  try {
    const home = await fixture(db);
    const page = async (filters = {}, user = member, chronological = false) => asUser(db, user, async () => {
      const args = { p_limit: 100, ...(chronological ? { p_currency: null } : {}), ...filters };
      const keys = Object.keys(args);
      const sql = keys.map((key, index) => `${key} => $${index + 1}`).join(',');
      const rpc = chronological ? 'read_ledger_transaction_page_v3'
        : Object.hasOwn(filters, 'p_currency') ? 'read_ledger_transaction_page_v2' : 'read_ledger_transaction_page';
      return (await db.query(`select id,parent_id,created_at::text,updated_at::text,amount_cents::int,is_hidden,needs_review
        ${chronological ? ', activity_recorded_at(entry)::text as recorded_at, activity_purchase_id(entry) as purchase_id' : ''}
        from ${rpc}(${sql}) entry`, Object.values(args))).rows;
    });
    const ids = (rows) => rows.map(({ id }) => id);

    await t.test('root and allocation tags match the same amounts as Reports', async () => {
      const available = await asUser(db, member, async () => (await db.query(`
        select t.*, t.date::text as date, t.amount_cents::int as amount_cents,
          coalesce(jsonb_agg(jsonb_build_object('id',tag.tag_id)) filter (where tag.tag_id is not null),'[]') as tags
        from transactions t left join transaction_tags tag on tag.transaction_id=t.id group by t.id
      `)).rows.map((row) => ({ ...row, category: row.category_id ? { id: row.category_id } : null })));
      const categoryTypes = new Map([[food, 'expense'], [travel, 'expense']]);
      for (const [tagIds, categoryIds, expected] of [
        [[originalTag], [], [standalone, travelPart, foodPart]],
        [[allocationTag], [], [secondFood, foodPart]],
        [[originalTag], [food], [standalone, foodPart]],
        [[allocationTag], [travel], []],
        [[originalTag, allocationTag], [food, travel], [standalone, secondFood, travelPart, foodPart]],
      ]) {
        const report = reportableTransactions(filterReportTransactions(available, categoryTypes,
          { ...EMPTY_REPORT_FILTERS, tagIds, categoryIds }, 'USD', new Set([shared]), home), categoryTypes);
        const ledger = await page({ p_tag_ids: tagIds, p_category_ids: categoryIds });
        assert.deepEqual(ids(ledger), expected);
        assert.deepEqual(ids(ledger).toSorted(), ids(report).toSorted());
        assert.equal(ledger.reduce((sum, row) => sum + row.amount_cents, 0), report.reduce((sum, row) => sum + row.amount_cents, 0));
      }
      assert.deepEqual(ids(await page({ p_merchant_ids: [shop] })), [foodPart]);
      assert.deepEqual(ids(await page({ p_tag_ids: [originalTag], p_min_cents: 550, p_max_cents: 650 })), [foodPart]);
      const [{ id: uncategorized }] = (await db.query("select id from categories where household_id=$1 and system_key='uncategorized'", [home])).rows;
      assert.deepEqual(ids(await page({ p_category_ids: [uncategorized] })), [unclassified]);
    });

    await t.test('search matches literal original or allocation text and keeps the right representation', async () => {
      assert.deepEqual(ids(await page({ p_search: 'fresh BROTH' })), [secondRoot]);
      assert.deepEqual(ids(await page({ p_search: 'fresh broth', p_tag_ids: [allocationTag] })), [secondFood]);
      assert.deepEqual(ids(await page({ p_search: 'Trip allocation', p_tag_ids: [allocationTag] })), []);
      assert.deepEqual(ids(await page({ p_search: 'Groceries root', p_category_ids: [travel] })), [travelPart]);
      assert.deepEqual(ids(await page({ p_search: '%_*' })), [standalone, root]);
      assert.deepEqual(ids(await page({ p_search: 'removed allocation' })), []);
    });

    await t.test('Activity searches match punctuation literally in the database', async () => {
      await db.exec('begin');
      try {
        await db.query("update transactions set description='Standalone entry' where id=$1", [standalone]);
        for (const [term, match, miss] of [
          ['café, inc ("A")', 'Café, Inc ("a") receipt', 'CAFÉ INC A receipt'],
          ['%_*', 'Discount %_* approved', 'Discount XYZ approved'],
          ['A\\B', 'Transfer A\\B', 'Transfer AB'],
          ['a|b.', 'Shop a|b.', 'Shop ab.'],
          ['^Plus+$', 'Plan ^Plus+$', 'Plan Plus'],
        ]) {
          await db.query('update transactions set notes = $1 where id = $2', [match, standalone]);
          await db.query('update transactions set notes = $1 where id = $2', [miss, unclassified]);
          const found = ids(await page({ p_search: term }, member, true));
          assert.ok(found.includes(standalone), term);
          assert.ok(!found.includes(unclassified), term);
        }
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('plain terms match across fields of one eligible row and references stay literal', async () => {
      await db.exec('begin');
      try {
        await db.query(`update transactions set description='COFFEE SHOP #123', original_description='River Walk',
          notes='SEATTLE, one / two / three' where id=$1`, [root]);
        await db.query(`update transactions set description='Coffee Bakery' where id=$1`, [secondFood]);
        await db.query(`update transactions set description='Seattle Transit' where id=$1`, [secondTravel]);
        await db.query(`update transactions set description='COFFEE Downtown SEATTLE' where id=$1`, [privateRoot]);
        await db.query(`update transactions set description='COFFEE Removed SEATTLE' where id=$1`, [removedPart]);
        await db.query(`update transactions set description='Café-Bottega', notes='Zurich · 東京' where id=$1`, [standalone]);

        const search = async (p_search, rest = {}, user = member) => ids(await page({ p_search, ...rest }, user, true));
        assert.deepEqual(await search('coffee seattle'), [root]);
        assert.deepEqual(await search('seattle   unusual  coffee'), [root]);
        assert.deepEqual(await search('walk coffee river seattle'), [root]);
        assert.deepEqual(await search('coffee seattle', { p_category_ids: [travel] }), [travelPart]);
        assert.deepEqual(await search('coffee seattle', {}, owner), [privateRoot, root]);
        assert.deepEqual(await search('café'), [standalone]);
        assert.deepEqual(await search('CAFÉ-BOTTEGA'), [standalone]);
        assert.deepEqual(await search('fé-b'), [standalone]);
        assert.deepEqual(await search('cafè-bottega'), []);
        assert.deepEqual(await search('café bottega #'), []);
        assert.deepEqual(await search('café 東京'), [standalone]);
        assert.deepEqual(await search('東京 café'), [standalone]);
        assert.deepEqual(await search('transit seattle'), []);
        assert.deepEqual(await search('transit seattle', { p_visibility: 'hidden' }), [secondTravel]);
        assert.deepEqual(await search('bakery seattle', { p_visibility: 'all' }), []);
        assert.deepEqual(await search('coffee grocery'), []);
        assert.deepEqual(await search('coffee sea'), []);
        assert.deepEqual(await search('ffee'), [secondRoot, root]);
        assert.deepEqual(await search('shop #123'), [root]);
        assert.deepEqual(await search('coffee 123 seattle'), []);
        assert.deepEqual(await search('coffee - seattle'), []);
        assert.deepEqual(await search('%_*'), [root]);
        assert.deepEqual(await search('coffee shop unusual seattle river walk one two'), [root]);
        assert.deepEqual(await search('coffee shop unusual seattle river walk one two three'), []);

        await db.query("update transactions set original_description='ÉPICERIE 4%_*', notes='ZÜRICH' where id=$1", [standalone]);
        assert.deepEqual(await search('e\u0301picerie 4%_*'), [standalone]);
        assert.deepEqual(await search('épicerie 4___'), []);
        assert.deepEqual(await search('zu\u0308rich'), [standalone]);
        await db.query("update merchants set name='BÄCKEREI' where id=$1", [shop]);
        assert.deepEqual(await search('ba\u0308ckerei'), [root]);
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('currency scopes split and hidden rows before the cursor and uses transaction denominations', async () => {
      await db.exec('begin');
      try {
        await db.query("update transactions set currency='cAd' where id=any($1::uuid[])", [
          [root, foodPart, travelPart, secondRoot, secondFood, secondTravel, privateRoot],
        ]);
        await db.query('update transactions set amount_cents=-600 where id=any($1::uuid[])', [[standalone, secondFood]]);
        await db.query('insert into transaction_tags(household_id,transaction_id,tag_id) values ($1,$2,$3)', [home, secondFood, originalTag]);

        const filters = { p_tag_ids: [originalTag], p_min_cents: 600, p_max_cents: 600, p_limit: 1 };
        assert.deepEqual(ids(await page(filters)), [standalone]);
        const cad = { ...filters, p_currency: 'CAD' };
        assert.deepEqual(ids(await page(cad)), [secondFood]);
        assert.deepEqual(ids(await page({ ...cad, p_before_date: date, p_before_id: secondFood })), [foodPart]);
        assert.deepEqual(ids(await page({ ...cad, p_before_date: date, p_before_id: foodPart })), []);
        assert.deepEqual(ids(await page({ ...filters, p_currency: 'EUR' })), []);
        assert.deepEqual(ids(await page({ ...filters, p_currency: '%' })), []);
        assert.deepEqual(ids(await page({ p_currency: 'CAD', p_visibility: 'hidden' })), [secondTravel]);
        assert.deepEqual(ids(await page({ ...cad, p_assigned_review: true, p_needs_review: true })), [foodPart]);
        assert.deepEqual(ids(await page({ p_currency: 'CAD', p_account_ids: [privateAccount] })), []);
        assert.deepEqual(ids(await page({ p_currency: 'CAD', p_account_ids: [privateAccount] }, owner)), [privateRoot]);
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('chronological paging orders eligible allocations and exact amounts before slicing', async () => {
      await db.exec("begin; set local timezone = 'UTC'");
      try {
        const tiedPurchase = uuid(15);
        await db.query(`update transactions set currency='CAD' where id=any($1::uuid[])`,
          [[root, foodPart, travelPart, secondRoot, secondFood, secondTravel]]);
        await db.query(`insert into transactions(id,household_id,account_id,date,created_at,description,amount_cents,currency)
          values ($1,$2,$3,$4,'2026-12-21T12:00:00.123456Z','Recorded purchase',-600,'CAD')`,
        [tiedPurchase, home, shared, date]);
        await db.query(`update transactions set amount_cents=-600, created_at='2026-12-21T13:00:00.123456Z'
          where id=any($1::uuid[])`, [[secondFood, standalone]]);
        await db.query("update transactions set created_at='2026-12-21T13:00:00.123457Z' where id=$1", [foodPart]);
        await db.query("update transactions set created_at='2026-12-21T12:00:00.123457Z' where id=$1", [root]);
        await db.query("update transactions set created_at='2026-12-21T12:00:00.123456Z' where id=$1", [secondRoot]);
        await db.query(`insert into transaction_tags(household_id,transaction_id,tag_id)
          values ($1,$2,$4),($1,$3,$4)`, [home, tiedPurchase, secondFood, originalTag]);

        const filters = { p_currency: 'CAD', p_tag_ids: [originalTag], p_account_ids: [shared],
          p_min_cents: 600, p_max_cents: 600, p_direction: 'expense', p_limit: 1 };
        const chronological = (cursor = {}) => page({ ...filters, ...cursor }, member, true);
        const cursorAfter = ({ id, recorded_at, purchase_id }) => ({
          p_before_date: date, p_before_created_at: recorded_at, p_before_purchase_id: purchase_id, p_before_id: id,
        });
        const [first] = await chronological();
        assert.equal(first.id, foodPart);
        assert.equal(first.parent_id, root);
        assert.equal(first.purchase_id, root);
        assert.match(first.created_at, /13:00:00\.123457/);
        assert.match(first.recorded_at, /12:00:00\.123457/);
        const [second] = await chronological(cursorAfter(first));
        assert.equal(second.id, secondFood);
        const [third] = await chronological(cursorAfter(second));
        assert.equal(third.id, tiedPurchase);
        assert.notEqual(third.created_at, second.created_at);
        assert.equal(third.recorded_at, second.recorded_at);
        assert.equal(third.purchase_id, tiedPurchase);
        assert.deepEqual(await chronological(cursorAfter(third)), []);
        assert.deepEqual(await chronological({ p_before_date: date, p_before_id: first.id }), []);
        assert.deepEqual(ids(await page(filters)), [secondFood]);
        assert.deepEqual(ids(await page({ ...filters, p_before_date: date, p_before_id: secondFood })), [foodPart]);
        assert.deepEqual(ids(await page({ p_search: '%_*' }, member, true)).toSorted(), [standalone, root].toSorted());
        await asUser(db, member, async () => {
          for (const forgedParent of [secondRoot, privateRoot, removedRoot]) {
            const { rows: [forged] } = await db.query(`select activity_recorded_at(jsonb_populate_record(
              null::transactions, to_jsonb(child) || jsonb_build_object('parent_id', $2::uuid)))::text as recorded_at,
              child.created_at::text from transactions child where child.id=$1`, [foodPart, forgedParent]);
            assert.equal(forged.recorded_at, forged.created_at);
          }
        });
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('hidden and review scopes use the original without changing editable row flags', async () => {
      assert.deepEqual(ids(await page({ p_visibility: 'hidden' })), [hiddenRoot, secondTravel]);
      assert.deepEqual(ids(await page({ p_category_ids: [food], p_visibility: 'hidden' })), [hiddenFood]);
      assert.deepEqual(ids(await page({ p_tag_ids: [originalTag], p_visibility: 'hidden' })), [hiddenTravel, hiddenFood]);
      assert.deepEqual(ids(await page({ p_search: 'hidden groceries' })), []);
      assert.deepEqual(ids(await page({ p_search: 'hidden groceries', p_visibility: 'hidden' })), [hiddenRoot]);
      assert.deepEqual(ids(await page({ p_search: 'Transit allocation' })), []);
      assert.deepEqual(ids(await page({ p_search: 'Transit allocation', p_visibility: 'hidden' })), [secondTravel]);
      const assigned = await page({ p_tag_ids: [originalTag], p_assigned_review: true, p_needs_review: true });
      assert.deepEqual(ids(assigned), [travelPart, foodPart]);
      assert.ok(assigned.every(({ parent_id, needs_review }) => parent_id === root && !needs_review));
      assert.deepEqual(ids(await page({ p_tag_ids: [originalTag], p_family_member_id: member })), [travelPart, foodPart]);
      assert.deepEqual(ids(await page({ p_assigned_review: true }, owner)), []);
      await asUser(db, member, async () => {
        const result = (await db.query("select apply_ledger_bulk_action('tag',$1,false,$2) as result", [
          JSON.stringify(assigned.map(({ id, updated_at }) => ({ id, updated_at }))), allocationTag,
        ])).rows[0].result;
        assert.deepEqual(result, { changed: [], stale: 0, unsupported: 2, unchanged: 0 });
      });
      const [editable] = await page({ p_search: 'Transit allocation', p_visibility: 'hidden' });
      await asUser(db, member, () => db.query('select * from save_transaction_edit($1,$2,$3)',
        [editable.id, editable.updated_at, { is_hidden: false }]));
      assert.deepEqual(ids(await page({ p_search: 'Transit allocation', p_visibility: 'hidden' })), []);
      assert.deepEqual(ids(await page({ p_search: 'Transit allocation' })), [secondRoot]);
    });

    await t.test('a filtered review still includes the allocation until its original is reviewed', async () => {
      const filters = { p_tag_ids: [originalTag], p_category_ids: [travel], p_needs_review: true };
      const [allocation] = await page(filters);
      assert.equal(allocation.id, travelPart);
      assert.equal(allocation.parent_id, root);
      assert.equal(allocation.needs_review, false);
      await asUser(db, member, () => db.query('select * from save_transaction_edit($1,$2,$3)',
        [allocation.id, allocation.updated_at, { needs_review: false }]));
      assert.deepEqual(ids(await page(filters)), [travelPart]);

      const [original] = await page({ p_search: 'Groceries root', p_needs_review: true });
      assert.equal(original.id, root);
      await asUser(db, member, () => db.query('select * from save_transaction_edit($1,$2,$3)',
        [original.id, original.updated_at, { needs_review: false }]));
      assert.deepEqual(ids(await page(filters)), []);
      assert.deepEqual(ids(await page({ ...filters, p_needs_review: null })), [travelPart]);
    });

    const currencies = (user, accounts = [shared, privateAccount], start = date, end = date, household = home) =>
      asUser(db, user, async () => (await db.query(
        'select read_report_currencies($1, $2, $3, $4) as codes', [household, accounts, start, end],
      )).rows[0].codes);

    await t.test('personal statements discover only visible posted currencies, even in accounts hidden from the list', async () => {
      await db.query('update accounts set is_hidden = true where id=$1', [privateAccount]);
      for (const [id, currency] of [[standalone, 'cAd'], [privateRoot, 'EUR'], [hiddenRoot, 'AUD'], [pending, 'JPY'],
        [removedRoot, 'CHF'], [unclassified, 'XX?']]) {
        await db.query('update transactions set currency=$2 where id=$1', [id, currency]);
      }
      assert.deepEqual(await currencies(owner), ['CAD', 'EUR', 'USD']);
      assert.deepEqual(await currencies(owner, [privateAccount]), ['EUR']);
      assert.deepEqual(await currencies(member), ['CAD', 'USD']);
      assert.deepEqual(await currencies(member, [privateAccount]), []);
      assert.deepEqual(await currencies(owner, []), []);
      assert.deepEqual(await currencies(owner, [shared], date, date, uuid(999)), []);
      assert.deepEqual(await currencies(owner, [shared], '2026-12-22', '2026-12-23'), []);
      assert.deepEqual(await currencies(owner, [shared], '2026-12-22', date), []);
      await db.query('update accounts set deleted_at=now() where id=$1', [privateAccount]);
      assert.deepEqual(await currencies(owner), ['CAD', 'USD']);
    });

    await t.test('same-day cursors retain older matches after the first row stops qualifying', async () => {
      const filter = { p_tag_ids: [originalTag], p_limit: 1 };
      assert.deepEqual(ids(await page(filter)), [standalone]);
      await db.query('delete from transaction_tags where transaction_id=$1 and tag_id=$2', [standalone, originalTag]);
      assert.deepEqual(ids(await page({ ...filter, p_before_date: date, p_before_id: standalone })), [travelPart]);
      assert.deepEqual(ids(await page({ ...filter, p_before_date: date, p_before_id: travelPart })), [foodPart]);
      assert.deepEqual(ids(await page({ ...filter, p_before_date: date, p_before_id: foodPart })), []);
      await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [member]);
      assert.deepEqual(await page(filter), []);
      assert.deepEqual(await currencies(member), []);
    });
  } finally {
    await db.close();
  }
});
