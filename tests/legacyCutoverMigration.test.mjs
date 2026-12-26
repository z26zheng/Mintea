import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { scenario, asUser, rows, owner, member, outsider, home, card, cash, property } from './support/household.mjs';

const baseline = '20260809000700';
const date = '2026-12-20';

const legacyInsert = (db, account, description) => rows(db, `
  insert into public.transactions
    (household_id, account_id, date, amount_cents, description, original_description, needs_review)
  values ($1, $2, $3, -1500, $4, $4, false)
  returning id, currency, amount_cents
`, [home, account, date, description]);

test('legacy direct inserts respect the write hold and only infer an unambiguous denomination after upgrade', () =>
  scenario(async (db, upgrade) => {
    await db.query("update public.profiles set currency = 'CAD' where id = $1", [owner]);
    const [old] = await asUser(db, owner, () => legacyInsert(db, cash, 'Existing legacy entry'));
    assert.equal(old.currency, 'USD');

    const hold = await readFile(new URL('../scripts/release/hold-writes.sql', import.meta.url), 'utf8');
    await db.exec(hold);
    await asUser(db, owner, () => assert.rejects(
      legacyInsert(db, cash, 'During maintenance'), { code: 'PT503' },
    ));
    await upgrade();

    const [matched] = await asUser(db, owner, () => legacyInsert(db, cash, 'After upgrade'));
    assert.equal(matched.currency, 'CAD');
    assert.equal(matched.amount_cents, -1500);
    await asUser(db, member, async () => {
      await assert.rejects(legacyInsert(db, cash, 'Ambiguous'), /update or reopen Mintea/i);
      const unavailable = { code: '42501', message: /row-level security/i };
      await assert.rejects(legacyInsert(db, card, 'Private'), unavailable);
      await assert.rejects(legacyInsert(db, 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa', 'Missing'), unavailable);
    });

    const [explicit] = await asUser(db, member, () => rows(db, `
      insert into public.transactions (household_id, account_id, date, amount_cents, description, currency)
      values ($1, $2, $3, -1500, 'Explicit USD', 'USD')
      returning currency
    `, [home, cash, date]));
    assert.equal(explicit.currency, 'USD');
    assert.deepEqual(await rows(db, 'select currency from public.transactions where id = $1', [old.id]), [{ currency: 'USD' }]);
    assert.deepEqual(await rows(db, `
      select count(*)::int as count from public.transactions where description in ('During maintenance', 'Ambiguous')
    `), [{ count: 0 }]);
  }, { deferFrom: baseline }));

test('a baseline account confirmation cannot remove new activity after the upgrade', () =>
  scenario(async (db, upgrade) => {
    await upgrade();
    const preview = () => asUser(db, owner, async () => (await rows(db,
      'select revision from public.preview_manual_account_removal_v2($1)', [cash]))[0].revision);
    const reviewedRemove = (revision) => asUser(db, owner, () => rows(db,
      'select public.remove_reviewed_manual_account_v2($1, $2)', [cash, revision]));
    const legacyRemove = (reader, account = cash) => asUser(db, reader, () => rows(db,
      'select public.soft_delete_account($1)', [account]));
    const stale = await preview();
    const [entry] = await rows(db, `
      insert into public.transactions (household_id, account_id, date, description, amount_cents, currency)
      values ($1, $2, $3, 'Posted after review', -1500, 'CAD') returning id
    `, [home, cash, date]);
    const tombstones = () => rows(db, `
      select account.deleted_at::text as account_removed, entry.deleted_at::text as entry_removed
      from public.accounts account join public.transactions entry on entry.account_id = account.id
      where account.id = $1 and entry.id = $2
    `, [cash, entry.id]);

    await assert.rejects(legacyRemove(member), { code: 'P0002' });
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
    await assert.rejects(legacyRemove(owner), { code: '42501' });
    await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);
    await assert.rejects(reviewedRemove(stale), { code: '40001' });
    await assert.rejects(legacyRemove(owner), { code: 'PT409', message: /review this manual account/i });
    assert.deepEqual(await tombstones(), [{ account_removed: null, entry_removed: null }]);

    const approved = await preview();
    await reviewedRemove(approved);
    const [removed] = await tombstones();
    assert.ok(removed.account_removed && removed.entry_removed);
    await reviewedRemove(approved);
    await legacyRemove(owner);
    assert.deepEqual(await tombstones(), [removed]);
    assert.deepEqual(await rows(db, 'select count(*)::int as total from public.manual_account_removal_receipts where account_id = $1', [cash]), [{ total: 1 }]);

    await legacyRemove(owner, property);
    assert.deepEqual(await rows(db, 'select deleted_at is not null as removed from public.accounts where id = $1', [property]), [{ removed: true }]);
  }, { deferFrom: baseline }));

test('a legacy split delete reports a failure and a reviewed removal still works', () => scenario(async (db) => {
  const [root] = await legacyInsert(db, cash, 'Split original');
  await asUser(db, owner, () => rows(db, 'select * from public.replace_transaction_splits($1, $2)', [
    root.id, JSON.stringify([{ amount_cents: -500 }, { amount_cents: -1000 }]),
  ]));
  const readChildren = () => rows(db, `
    select id, updated_at::text from public.transactions
    where parent_id = $1 and deleted_at is null order by id
  `, [root.id]);
  const children = await readChildren();
  assert.equal(children.length, 2);
  await asUser(db, owner, () => assert.rejects(
    db.query('delete from public.transactions where parent_id = $1', [root.id]), /split.*update or reopen Mintea/i,
  ));
  assert.deepEqual(await readChildren(), children);

  const [{ updated_at }] = await rows(db, 'select updated_at::text from public.transactions where id = $1', [root.id]);
  await asUser(db, owner, () => rows(db, 'select * from public.save_transaction_split_edit($1, $2, $3, $4)', [
    root.id, updated_at, JSON.stringify(children), '[]',
  ]));
  assert.deepEqual(await readChildren(), []);
}));

test('a legacy rule request cannot overwrite or re-enable a rule and reviewed actions check its revision', () =>
  scenario(async (db) => {
    const [source] = await legacyInsert(db, cash, 'Corner shop');
    const [{ id: group }] = await rows(db, `
      insert into public.category_groups (household_id, name, type) values ($1, 'Expenses', 'expense') returning id
    `, [home]);
    const [groceries, other] = await rows(db, `
      insert into public.categories (household_id, group_id, name)
      values ($1, $2, 'Groceries'), ($1, $2, 'Other') returning id
    `, [home, group]);
    const saveLegacyRule = (category) => rows(db, 'select * from public.save_transaction_rule($1, null, $2, true)', [
      source.id, category.id,
    ]);
    const [{ rule_id }] = await asUser(db, owner, () => saveLegacyRule(groceries));
    const readRule = async () => (await rows(db, `
      select category_id, enabled, updated_at::text from public.transaction_rules where id = $1
    `, [rule_id]))[0];
    const first = await readRule();
    await asUser(db, owner, () => saveLegacyRule(groceries));
    assert.deepEqual(await readRule(), first);
    await asUser(db, owner, () => assert.rejects(saveLegacyRule(other), /update or reopen Mintea/i));
    assert.deepEqual(await readRule(), first);

    const apply = (revision, action) => rows(db, 'select * from public.apply_reviewed_transaction_rule_action($1, $2, $3)', [
      rule_id, revision, action,
    ]);
    await asUser(db, outsider, () => assert.rejects(apply(first.updated_at, 'disable'), { code: '40001' }));
    await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [owner]);
    await asUser(db, owner, () => assert.rejects(apply(first.updated_at, 'disable'), { code: '42501' }));
    await db.query('delete from auth.mfa_factors where user_id = $1', [owner]);
    await asUser(db, member, () => apply(first.updated_at, 'disable'));
    const disabled = await readRule();
    assert.equal(disabled.enabled, false);
    await asUser(db, owner, async () => {
      await assert.rejects(saveLegacyRule(groceries), /update or reopen Mintea/i);
      await assert.rejects(db.query('update public.transaction_rules set enabled = true where id = $1', [rule_id]), /update or reopen Mintea/i);
      await assert.rejects(db.query('delete from public.transaction_rules where id = $1', [rule_id]), /update or reopen Mintea/i);
      await assert.rejects(apply(first.updated_at, 'enable'), { code: '40001' });
    });
    assert.deepEqual(await readRule(), disabled);

    await asUser(db, owner, () => rows(db, 'select * from public.save_transaction_rule($1, null, $2, false)', [
      source.id, other.id,
    ]));
    const current = await readRule();
    assert.equal(current.category_id, other.id);
    assert.equal(current.enabled, true);
    await asUser(db, owner, async () => {
      await assert.rejects(apply(disabled.updated_at, 'delete'), { code: '40001' });
      await apply(current.updated_at, 'delete');
    });
    assert.equal(await readRule(), undefined);
  }));

test('an old tab cannot import profile-currency CSV rows or clear a newer ledger review', () =>
  scenario(async (db) => {
    const request = (path, info) => db.query(
      "select set_config('request.path',$1,false), set_config('request.headers',$2,false)",
      [path, JSON.stringify(info ? { 'x-client-info': info } : {})],
    );
    await db.query("update public.profiles set currency = 'CAD' where id = $1", [owner]);
    await asUser(db, owner, async () => {
      await request('/transactions', 'supabase-js/2');
      const [entry] = await legacyInsert(db, cash, 'Legacy single entry');
      assert.equal(entry.currency, 'CAD');
      const csv = () => db.query(`
        insert into public.transactions (household_id, account_id, date, amount_cents, currency, description, needs_review)
        values ($1,$2,$3,-1099,'USD','CSV A',true),($1,$2,$3,-2211,'USD','CSV B',true)
      `, [home, cash, date]);
      await assert.rejects(csv(), { code: 'PT409', message: /CSV/ });
      await request('/transactions', null);
      await assert.rejects(csv(), { code: 'PT409' });
      assert.deepEqual(await rows(db, "select count(*)::int as n from transactions where description like 'CSV %'"), [{ n: 0 }]);
      await request('/rpc/apply_ledger_bulk_action', null);
      await db.query('update public.transactions set needs_review=true where id=$1', [entry.id]);
      const edit = () => db.query("update public.transactions set notes='Stale edit',needs_review=false where id=$1", [entry.id]);
      for (const path of ['/transactions', '/rpc/soft_delete_transaction', '/rpc/link_transfer_pair', '/rpc/unlink_transfer_pair']) {
        await request(path, 'supabase-js/2');
        await assert.rejects(edit(), { code: 'PT409', message: /latest transaction/ });
      }
      const state = () => rows(db, 'select needs_review,notes from public.transactions where id=$1', [entry.id]);
      assert.deepEqual(await state(), [{ needs_review: true, notes: null }]);
      await request('/transactions', 'mintea/ledger-v2');
      await edit();
      assert.deepEqual(await state(), [{ needs_review: false, notes: 'Stale edit' }]);
    });
  }));

test('older clients cannot replace newer plans, sharing or settings and the compatibility hint never grants access', () =>
  scenario(async (db) => {
    const gate = async (path, method, info) => {
      await db.query(`select set_config('request.path',$1,false), set_config('request.method',$2,false),
        set_config('request.headers',$3,false)`, [path, method, JSON.stringify(info ? { 'x-client-info': info } : {})]);
      return db.query('select public.enforce_financial_mfa()');
    };
    const legacy = 'supabase-js-web/2';
    const current = 'mintea/ledger-v2';
    await asUser(db, owner, async () => {
      for (const [path, method] of [
        ['/accounts', 'PATCH'], ['/budget_category_plans', 'POST'], ['/budget_category_plans', 'DELETE'],
        ['/rpc/accept_family_invitation', 'POST'], ['/rpc/set_reporting_timezone', 'POST'],
        ['/rpc/soft_delete_account', 'POST'], ['/rpc/delete_category_group', 'POST'],
        ['/tags', 'DELETE'], ['/categories', 'PATCH'], ['/category_groups', 'PATCH'], ['/plaid_items', 'PATCH'],
        ['/account_balances', 'POST'], ['/property_details', 'PATCH'], ['/merchants', 'POST'],
      ]) {
        await assert.rejects(gate(path, method, legacy), { code: 'PT409', message: /Reopen Mintea/ });
        await assert.rejects(gate(path, method), { code: 'PT409' });
        await gate(path, method, current);
        await gate(path, 'GET', legacy);
      }
      for (const path of ['/rpc/get_family_members', '/rpc/financial_chart_series', '/transactions', '/tags']) {
        await gate(path, 'POST', legacy);
      }
    });
    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [owner]);
    await asUser(db, owner, async () => {
      for (const info of [undefined, current, legacy]) {
        await assert.rejects(gate('/accounts', 'PATCH', info), { code: '42501' });
        await assert.rejects(gate('/accounts', 'GET', info), { code: '42501' });
      }
    });
  }));

test('the shared client supplies compatibility information on PostgREST requests', async (t) => {
  const { createMinteaClient } = await import('../packages/core/src/db/client.ts');
  const sent = [];
  t.mock.method(globalThis, 'fetch', async (url, options) => {
    sent.push([new URL(url).pathname, new Headers(options.headers).get('x-client-info')]);
    return Response.json([]);
  });
  const client = createMinteaClient({
    url: 'https://fixture.example.test', anonKey: 'sb_publishable_fixture',
    storage: { getItem: () => null, setItem() {}, removeItem() {} },
  });
  try {
    const result = await client.from('transactions').select('id');
    assert.equal(result.error, null);
    assert.deepEqual(sent, [['/rest/v1/transactions', 'mintea/ledger-v2']]);
  } finally { await client.auth.stopAutoRefresh(); }
});
