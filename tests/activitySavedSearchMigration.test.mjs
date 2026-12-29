import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const id = (value) => `39100000-0000-4000-8000-${String(value).padStart(12, '0')}`;
const [alice, bob, carol, checking, card, personal, merchant, marked, first, second, credit, other, teamCategory] =
  Array.from({ length: 13 }, (_, index) => id(index + 1));
const date = '2026-12-21';
const empty = {
  query: '', scope: 'activity', period: 'all', direction: 'all', attributedToMe: false,
  startDate: null, endDate: null, minCents: null, maxCents: null,
  accountIds: [], categoryIds: [], merchantIds: [], tagIds: [],
};

async function authenticate(db, user, fn, assurance = {}) {
  await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ sub: user, aal: 'aal1', ...assurance })]);
  await db.exec('set role authenticated');
  try { return await fn(); } finally { await db.exec('reset role; reset request.jwt.claims'); }
}

async function fixture(db) {
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role;
    create schema auth;
    grant usage on schema auth to anon, authenticated;
    create table auth.users(id uuid primary key,email text,raw_user_meta_data jsonb not null default '{}');
    create table auth.mfa_factors(user_id uuid not null,status text not null);
    create table auth.sessions(id uuid primary key,user_id uuid not null,aal text);
    create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims',true),'')::jsonb->>'sub')::uuid $$;
    alter default privileges in schema public grant all on tables to service_role;
    alter default privileges in schema public grant execute on functions to service_role;
  `);
  for (const path of (await readdir(migrations)).filter((file) => file.endsWith('.sql')).sort()) {
    let sql = await readFile(new URL(path, migrations), 'utf8');
    if (path === '20260727000100_initial_schema.sql') {
      sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
    }
    await db.exec(sql);
  }
  await db.exec(fictionalEnrollment);
  await db.query("insert into auth.users(id,email) values ($1,'alice@example.test'),($2,'bob@example.test'),($3,'carol@example.test')", [alice,bob,carol]);
  const { rows } = await db.query('select id,household_id from profiles');
  const [home, bobHome, carolHome] = [alice,bob,carol].map(user => rows.find(({ id }) => id === user).household_id);
  const one = async (user, sql, params, assurance) => (await authenticate(db, user, () => db.query(sql, params), assurance)).rows[0];
  const list = async (user, family = home, archive = false, assurance) => (await one(user,
    'select list_activity_saved_searches($1,$2) as searches', [family, archive], assurance)).searches;
  const save = async (user, name, settings, { family = home, existing } = {}) => (await one(user,
    'select save_activity_saved_search($1,$2,$3,$4,$5) as revision',
    [family,name,settings === null ? null : JSON.stringify(settings),existing?.id ?? null,existing?.revision ?? null])).revision;
  const open = async (user, search, family = home) => (await one(user,
    'select open_activity_saved_search($1,$2,$3) as settings', [family, search.id, search.revision])).settings;
  const invite = async (invited, email) => {
    const { token } = await one(alice, 'select token from create_family_invitation($1)', [email]);
    const { revision } = await one(invited, 'select revision from preview_family_invitation($1)', [token]);
    return one(invited, 'select household_id from accept_reviewed_family_invitation($1,$2)', [token, revision]);
  };
  return { home, bobHome, carolHome, one, list, save, open, invite };
}

test('Activity searches are private, revalidate every page, and preserve complete definitions through household joins', async (t) => {
  const db = new PGlite();
  try {
    const { home, bobHome, carolHome, one, list, save, open, invite } = await fixture(db);
    const { rows: permissions } = await db.query(`
      select role_name,
        has_table_privilege(role_name,'public.activity_saved_searches','SELECT,INSERT,UPDATE,DELETE') as table_access,
        has_function_privilege(role_name,'public.list_activity_saved_searches(uuid,boolean)','EXECUTE') as list,
        has_function_privilege(role_name,'public.read_saved_activity_transaction_page(uuid,uuid,uuid,integer,date,uuid)','EXECUTE') as pages,
        has_function_privilege(role_name,'public.read_saved_activity_transaction_page_v2(uuid,uuid,uuid,integer,date,timestamptz,uuid,uuid)','EXECUTE') as chronological_pages,
        has_function_privilege(role_name,'public.activity_saved_search_references_available(uuid,jsonb,uuid)','EXECUTE') as internal
      from unnest(array['anon','authenticated','service_role']) role_name order by role_name
    `);
    assert.deepEqual(permissions, [
      { role_name: 'anon', table_access: false, list: false, pages: false, chronological_pages: false, internal: false },
      { role_name: 'authenticated', table_access: false, list: true, pages: true, chronological_pages: true, internal: false },
      { role_name: 'service_role', table_access: false, list: false, pages: false, chronological_pages: false, internal: false },
    ]);

    const { rows: [oldCategory] } = await db.query('select id from categories where household_id = $1 limit 1', [bobHome]);
    await save(bob, 'Old labels', { ...empty, categoryIds: [oldCategory.id], query: 'Private note phrase' }, { family: bobHome });
    await save(bob, 'Recent refunds', { ...empty, direction: 'income', period: '1M' }, { family: bobHome });
    const beforeMove = await list(bob, bobHome);
    await db.query('insert into activity_saved_searches (owner_user_id,household_id,name,settings) values ($1,$2,$3,$4)',
      [carol,bobHome,'Retained search',JSON.stringify(empty)]);
    const { token: blockedInvite } = await one(alice,"select token from create_family_invitation('bob@example.test')");
    const { blockers } = await one(bob,'select blockers from preview_family_invitation($1)',[blockedInvite]);
    assert.deepEqual(blockers, ['retained_records']);
    await assert.rejects(one(bob,'select * from accept_family_invitation($1)',[blockedInvite]), { code: '55000' });
    await db.query('delete from activity_saved_searches where owner_user_id = $1', [carol]);
    const pending = await one(bob, 'select * from preview_family_invitation($1)', [blockedInvite]);
    assert.equal(pending.private_search_count, 2);
    assert.equal(pending.searches_with_family_filters, 1);
    const oldLabelsReview = beforeMove.find(({ name }) => name === 'Old labels');
    const newRevision = await save(bob, 'Old labels', { ...empty, categoryIds: [oldCategory.id], query: 'Updated private note phrase' },
      { family: bobHome, existing: oldLabelsReview });
    assert.notEqual(newRevision, oldLabelsReview.revision);
    await assert.rejects(one(bob, 'select * from accept_reviewed_family_invitation($1,$2)', [blockedInvite, pending.revision]), { code: '40001' });
    const renewed = await one(bob, 'select * from preview_family_invitation($1)', [blockedInvite]);
    assert.notEqual(renewed.revision, pending.revision);
    assert.deepEqual(await one(bob, 'select household_id from accept_reviewed_family_invitation($1,$2)', [blockedInvite, renewed.revision]), { household_id: home });
    await assert.rejects(list(bob,bobHome), { code: '42501' });
    const [oldLabels, refunds] = await list(bob);
    assert.equal(oldLabels.name, 'Old labels');
    assert.equal(oldLabels.settings, null);
    assert.equal(oldLabels.query_text, null);
    assert.notEqual(oldLabels.revision, beforeMove[0].revision);
    const [archiveOld] = await list(bob, home, true);
    assert.deepEqual(archiveOld, { ...oldLabels, query_text: 'Updated private note phrase' });
    assert.deepEqual(await open(bob, refunds), { ...empty, direction: 'income', period: '1M' });
    await assert.rejects(open(bob, oldLabels), { code: '40001' });
    assert.deepEqual(await list(alice), []);
    await assert.rejects(open(alice, refunds), { code: '40001' });
    await assert.rejects(list(carol), { code: '42501' });

    await db.query(`
      insert into accounts(id,household_id,owner_user_id,name,type,visibility) values
        ($1,$4,$5,'Shared checking','depository','family'),($2,$4,$6,'Private card','credit','private'),
        ($3,$4,$5,'Private savings','depository','private')
    `, [checking,card,personal,home,alice,bob]);
    await db.query("insert into merchants(id,household_id,account_id,name) values ($1,$2,$3,'Local shop')", [merchant,home,checking]);
    await db.query("insert into tags(id,household_id,name) values ($1,$2,'Receipts')", [marked,home]);
    await db.query(`insert into categories(id,household_id,group_id,name)
      select $1,$2,category_group.id,'Fixture category' from category_groups category_group
      where category_group.household_id = $2 order by category_group.id limit 1`, [teamCategory, home]);
    await db.query(`
      insert into transactions(id,household_id,account_id,date,description,amount_cents,category_id,merchant_id) values
      ($1,$7,$8,$9,'Literal %_* purchase',-1200,$10,$11),($2,$7,$12,$9,'Literal %_* expense',-600,$10,null),
      ($3,$7,$8,$9,'Literal %_* credit',600,$10,$11),($4,$7,$8,$9,'Lookalike text',-600,$10,$11),
      ($5,$7,$13,$9,'Literal %_* private',-600,$10,null),($6,$7,$8,$9,'Unlabelled %_*',-800,$10,$11)
    `, [first,second,credit,other,id(21),id(22),home,checking,date,teamCategory,merchant,card,personal]);
    await db.query(`insert into transaction_tags (household_id,transaction_id,tag_id)
      select $1, entry.id, $2 from transactions entry where entry.household_id = $1 and entry.id <> $3`, [home, marked, id(22)]);

    await t.test('direct and saved searches recognize the same accented reference without widening the reader scope', async () => {
      await db.exec('begin');
      try {
        await db.query("update transactions set description='Cafe\u0301-43_%' where id=any($1::uuid[])", [[first, id(21)]]);
        const query = 'CAFÉ-43_%';
        const revision = await save(bob, 'Accented reference', { ...empty, query });
        const search = (await list(bob)).find((item) => item.revision === revision);
        assert.ok(search);
        assert.deepEqual(await open(bob, search), { ...empty, query });
        const result = await authenticate(db, bob, async () => {
          const direct = await db.query(
            'select id from read_ledger_transaction_page_v3(p_limit=>100,p_currency=>null,p_search=>$1)', [query]);
          const saved = await db.query('select id from read_saved_activity_transaction_page_v2($1,$2,$3,100)',
            [home, search.id, revision]);
          return { direct: direct.rows, saved: saved.rows };
        });
        assert.deepEqual(result.direct, [{ id: first }]);
        assert.deepEqual(result.saved, result.direct);
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('currency searches keep the exact server scope and remain safe for older clients', async () => {
      for (const currency of ['cad', 'CAD%', 3, { code: 'CAD' }]) {
        await assert.rejects(save(bob, 'Invalid currency', { ...empty, currency }), { code: '22023' });
      }
      await assert.rejects(save(bob, 'Malformed filters', '%'), { code: '22023' });
      const originalCurrency = (await db.query('select currency from transactions where id=$1', [second])).rows[0].currency;
      await db.query("update transactions set currency='CAD' where id=$1", [second]);
      try {
        const settings = { ...empty, currency: 'CAD', minCents: 600, maxCents: 600, direction: 'expense', query: '%_*' };
        await save(bob, 'Canadian expenses', settings);
        const search = (await list(bob)).find(({ name }) => name === 'Canadian expenses');
        assert.equal(search.settings, null);
        assert.equal(search.query_text, null);
        const listV2 = async (user, includeQuery = false) => (await one(user,
          'select list_activity_saved_searches_v2($1,$2) as searches', [home, includeQuery])).searches;
        assert.deepEqual((await listV2(bob))[0].settings, settings);
        assert.equal((await listV2(bob, true))[0].query_text, '%_*');
        assert.deepEqual(await listV2(alice), []);
        await assert.rejects(open(bob, search), { code: '0A000' });
        const openV2 = (user, revision) => one(user, 'select open_activity_saved_search_v2($1,$2,$3) as settings', [home, search.id, revision]);
        assert.deepEqual((await openV2(bob, search.revision)).settings, settings);
        await assert.rejects(openV2(alice, search.revision), { code: '40001' });
        const result = (await authenticate(db, bob, () => db.query(
          'select id,currency from read_saved_activity_transaction_page($1,$2,$3,1)', [home, search.id, search.revision]))).rows;
        assert.deepEqual(result, [{ id: second, currency: 'CAD' }]);
        const chronological = (await authenticate(db, bob, () => db.query(
          'select id,currency from read_saved_activity_transaction_page_v2($1,$2,$3,1)', [home, search.id, search.revision]))).rows;
        assert.deepEqual(chronological, result);

        await assert.rejects(save(bob, 'Older replacement', empty, { existing: search }), { code: '0A000' });
        const renamed = await save(bob, 'Renamed Canadian search', null, { existing: search });
        await assert.rejects(openV2(bob, search.revision), { code: '40001' });
        assert.deepEqual((await openV2(bob, renamed)).settings, settings);
        const cleared = await save(bob, 'Every currency', { ...empty, currency: null }, { existing: { ...search, revision: renamed } });
        assert.deepEqual(await open(bob, { ...search, revision: cleared }), empty);
        await one(bob, 'select remove_activity_saved_search($1,$2,$3)', [home, search.id, cleared]);
      } finally {
        await db.query('update transactions set currency=$2 where id=$1', [second, originalCurrency]);
      }
    });

    await t.test('split allocations remain after an exact timestamp boundary in filtered and saved searches', async () => {
      await db.exec('begin');
      try {
        const [parent, boundary, following, lowerPart, upperPart] = [40, 50, 30, 60, 70].map(id);
        const sameDay = '2026-12-20';
        const sameTime = '2026-12-21T10:11:12.123456Z';
        await db.query(`
          insert into transactions(id,household_id,account_id,category_id,date,created_at,description,amount_cents)
          select purchase_id,$2,$3,$4,$5,$6,'Tied fixture purchases',-1200
          from unnest($1::uuid[]) purchase_id
        `, [[parent, boundary, following], home, checking, teamCategory, sameDay, sameTime]);
        const revision = await save(bob, 'Tied fixture purchases', {
          ...empty, query: 'purchases tied', accountIds: [checking], categoryIds: [teamCategory],
          startDate: sameDay, endDate: sameDay,
        });
        const search = (await list(bob)).find((item) => item.revision === revision);
        assert.ok(search);
        const cursorNames = 'p_before_date => $1, p_before_created_at => $2, p_before_purchase_id => $3, p_before_id => $4';
        const pagers = [
          {
            from: `read_ledger_transaction_page_v3(p_limit => 1, p_currency => null, ${cursorNames},
              p_start_date => $5, p_end_date => $5, p_account_ids => array[$6::uuid], p_category_ids => array[$7::uuid],
              p_search => 'purchases tied')`,
            args: [sameDay, checking, teamCategory],
          },
          {
            from: `read_saved_activity_transaction_page_v2(p_household_id => $5, p_id => $6, p_revision => $7,
              p_limit => 1, ${cursorNames})`,
            args: [home, search.id, revision],
          },
        ].map(({ from, args }) => async (after) => (await authenticate(db, bob, () => db.query(`
          select id, activity_purchase_id(entry) as purchase_id, activity_recorded_at(entry)::text as recorded_at
          from ${from} entry
        `, [after ? sameDay : null, after?.recorded_at ?? null, after?.purchase_id ?? null, after?.id ?? null, ...args]))).rows);

        const starts = [];
        for (const page of pagers) {
          const [first] = await page();
          assert.equal(first.id, boundary);
          assert.equal(first.purchase_id, boundary);
          starts.push(first);
        }
        await db.query(`
          insert into transactions(id,household_id,account_id,category_id,date,created_at,description,amount_cents,parent_id,split_position)
          select part_id,$2,$3,$4,$5,'2026-12-21T11:00:00Z','Fixture allocation',-600,$6,position
          from unnest($1::uuid[]) with ordinality part(part_id, position)
        `, [[lowerPart, upperPart], home, checking, teamCategory, sameDay, parent]);

        for (const [index, page] of pagers.entries()) {
          let cursor = starts[index];
          for (const [id, purchase_id] of [[upperPart, parent], [lowerPart, parent], [following, following]]) {
            const [row] = await page(cursor);
            assert.deepEqual(row, { id, purchase_id, recorded_at: starts[index].recorded_at });
            cursor = row;
          }
          assert.deepEqual(await page(cursor), []);
        }
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('saved word searches only match rows and searches the reader can access', async () => {
      await db.exec('begin');
      try {
        const [sharedMatch, privateMatch, hiddenMatch, splitRoot, splitLeft, splitRight] = [80, 81, 82, 83, 84, 85].map(id);
        await db.query(`
          insert into transactions(id,household_id,account_id,date,description,original_description,notes,amount_cents,is_hidden)
          values ($1,$5,$6,$8,'Fictional bookstore','Seattle Terminal',null,-900,false),
            ($2,$5,$7,$8,'Seattle downtown bookstore',null,null,-900,false),
            ($3,$5,$6,$8,'Seattle waterfront bookstore',null,null,-900,true),
            ($4,$5,$6,$8,'Purchase split',null,null,-900,false)
        `, [sharedMatch, privateMatch, hiddenMatch, splitRoot, home, checking, personal, date]);
        await db.query(`
          insert into transactions(id,household_id,account_id,date,description,amount_cents,parent_id,split_position)
          values ($1,$3,$4,$5,'Bookstore',-500,$6,1),($2,$3,$4,$5,'Seattle',-400,$6,2)
        `, [splitLeft, splitRight, home, checking, date, splitRoot]);
        const query = 'bookstore seattle';
        const revision = await save(bob, 'Find bookstore', { ...empty, query });
        const search = (await list(bob)).find((item) => item.revision === revision);
        assert.ok(search);
        assert.deepEqual(await open(bob, search), { ...empty, query });
        const read = async () => (await db.query(
          'select id from read_saved_activity_transaction_page_v2($1,$2,$3,100)', [home, search.id, revision],
        )).rows;
        const saved = await authenticate(db, bob, read);
        assert.deepEqual(saved, [{ id: sharedMatch }]);
        await authenticate(db, alice, async () => {
          await db.exec('savepoint wrong_search_owner');
          try {
            await assert.rejects(read(), { code: '40001' });
          } finally {
            await db.exec('rollback to savepoint wrong_search_owner');
          }
        });
        const direct = await authenticate(db, bob, async () => (await db.query(
          'select id from read_ledger_transaction_page_v3(p_limit=>100,p_currency=>null,p_search=>$1)', [query],
        )).rows);
        assert.deepEqual(direct, saved);
      } finally {
        await db.exec('rollback');
      }
    });

    await t.test('private scope, strict writes, stale edits and exact cursor results', async () => {
      for (const invalid of [
        { ...empty, ledgerRows: [{ description: 'not a setting' }] }, { ...empty, minCents: 1.25 },
        { ...empty, minCents: 50, maxCents: 20 }, { ...empty, period: '1M', startDate: date, endDate: date },
        { ...empty, startDate: '2026-02-31', endDate: date },
      ]) await assert.rejects(save(bob,'Invalid',invalid), { code: '22023' });
      for (const invalid of [
        { accountIds: [personal] }, { tagIds: [id(25)] }, { merchantIds: [id(25)] }, { categoryIds: [id(25)] },
      ]) await assert.rejects(save(bob, 'Unavailable', { ...empty, ...invalid }), { code: '40001' });

      const config = { ...empty, query: '%_*', direction: 'expense', minCents: 600, maxCents: 1200,
        startDate: date, endDate: date, accountIds: [checking,card], categoryIds: [teamCategory],tagIds: [marked] };
      await save(bob, 'Billed expenses', config);
      await assert.rejects(save(bob,'billed expenses',config), { code: '23505' });
      const [original] = await list(bob);
      assert.deepEqual(await open(bob, original), config);
      assert.deepEqual(await list(alice), []);
      await assert.rejects(open(alice,original), { code: '40001' });
      await save(bob,'Matching expenses',null,{existing: original});
      await assert.rejects(save(bob,'Old edit',null,{existing: original}), { code: '40001' });
      await assert.rejects(one(bob,'select remove_activity_saved_search($1,$2,$3)',[home,original.id,original.revision]), { code: '40001' });

      const search = (await list(bob)).find(({ id }) => id === original.id);
      const page = async (beforeDate = null, beforeId = null) => (await authenticate(db,bob,() => db.query(`
        select id from read_saved_activity_transaction_page($1,$2,$3,1,$4,$5)
      `,[home,search.id,search.revision,beforeDate,beforeId]))).rows;
      assert.deepEqual(await page(), [{ id: second }]);
      assert.deepEqual(await page(date,second), [{ id: first }]);
      assert.deepEqual(await page(date,first), []);

      await db.query("update transactions set created_at='2026-12-21T10:11:12.123457Z' where id=$1", [first]);
      await db.query("update transactions set created_at='2026-12-21T10:11:12.123456Z' where id=$1", [second]);
      const chronological = async ({ reader = bob, revision = search.revision, beforeDate = null,
        beforeCreatedAt = null, beforeId = null } = {}) => (await authenticate(db, reader, () => db.query(`
        select id,created_at::text from read_saved_activity_transaction_page_v2($1,$2,$3,1,$4,$5,$6,$6)
      `, [home, search.id, revision, beforeDate, beforeCreatedAt, beforeId]))).rows;
      const [newest] = await chronological();
      assert.equal(newest.id, first);
      const [older] = await chronological({ beforeDate: date, beforeCreatedAt: newest.created_at, beforeId: newest.id });
      assert.equal(older.id, second);
      assert.deepEqual(await chronological({ beforeDate: date, beforeCreatedAt: older.created_at, beforeId: older.id }), []);
      assert.deepEqual(await page(), [{ id: second }]);
      await assert.rejects(chronological({ revision: original.revision }), { code: '40001' });
      await assert.rejects(chronological({ reader: alice }), { code: '40001' });

      const previousMerchant = await save(bob,'By shop',{ ...empty, merchantIds: [merchant] });
      const byShop = (await list(bob)).find(({ revision }) => revision === previousMerchant);
      assert.ok(await open(bob,byShop));
      await db.query('update transactions set merchant_id = null where merchant_id = $1', [merchant]);
      await assert.rejects(open(bob,byShop), { code: '40001' });

      await one(alice,"update accounts set visibility = 'private' where id = $1", [checking]);
      // The private card is still accessible. Losing the other selected
      // account invalidates the whole search, including any later cursor.
      await assert.rejects(page(), { code: '40001' });
      await assert.rejects(page(date,second), { code: '40001' });
      await assert.rejects(chronological({ beforeDate: date, beforeCreatedAt: newest.created_at, beforeId: newest.id }), { code: '40001' });
      assert.equal((await list(bob)).find(({ id }) => id === search.id).settings, null);
      await one(bob,'select remove_activity_saved_search($1,$2,$3)',[home,search.id,search.revision]);
      assert.ok(!(await list(bob)).some(({ id }) => id === search.id));
    });

    await t.test('MFA, per-person limit and deletion protect saved search text', async () => {
      const existing = await list(bob);
      for (let index = existing.length; index < 20; index++) await save(bob,`Search ${index}`,empty);
      assert.equal((await list(bob)).length, 20);
      await assert.rejects(save(bob,'Search 21',empty), { code: '54000' });
      await db.query("insert into auth.mfa_factors values ($1,'verified')", [bob]);
      await assert.rejects(list(bob,home,true), { code: '42501' });
      await assert.rejects(save(bob,'MFA gated',empty), { code: '42501' });
      const sessionId = id(199);
      await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal2')", [sessionId,bob]);
      assert.equal((await list(bob,home,true,{ aal:'aal2',session_id:sessionId })).length, 20);
      await save(carol, 'Current family only', empty, { family: carolHome });
      await db.query('delete from accounts where owner_user_id = $1', [bob]);
      await db.query('delete from auth.users where id = $1', [bob]);
      assert.equal((await db.query('select count(*)::int as count from activity_saved_searches where owner_user_id = $1', [bob])).rows[0].count, 0);
      await db.query('delete from households where id = $1', [carolHome]);
      assert.equal((await db.query('select count(*)::int as count from activity_saved_searches')).rows[0].count, 0);
    });
  } finally { await db.close(); }
});
