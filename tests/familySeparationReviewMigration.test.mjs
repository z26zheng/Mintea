import assert from 'node:assert/strict';
import test from 'node:test';

import { asUser, cash, home, member, otherHome, outsider, owner, rows, scenario } from './support/household.mjs';

const read = (db, who, household = home) => asUser(db, who, async () =>
  (await rows(db, 'select * from public.read_family_separation_review($1)', [household]))[0]);

test('Family separation inventory is read-only, membership and MFA scoped, and counts the caller’s records only', async () => {
  await scenario(async (db) => {
    await db.query(
      "insert into public.saved_reports (owner_user_id,household_id,name,settings) values ($1,$3,'Owner report','{}'),($2,$3,'Member report','{}')",
      [owner, member, home],
    );
    const [goal] = await rows(db,
      "insert into public.savings_goals (owner_user_id,household_id,name,create_request_id,target_cents,saved_cents,monthly_cents) values ($1,$2,'Personal goal','member-separation-goal',1000,100,10) returning id",
      [member, home],
    );
    const accountless = await read(db, member);
    assert.equal(accountless.active_accounts, 0);
    assert.equal(accountless.hidden_accounts, 0);
    assert.equal(accountless.family_accounts, 0);
    assert.equal(accountless.private_goals, 1);
    assert.equal(accountless.saved_reports, 1);
    assert.equal(accountless.bank_connections, 0);
    assert.equal(accountless.receipt_records, 0);
    const [plan] = await rows(db, `insert into public.savings_contribution_plans (goal_id, cadence, amount_cents, first_due_on, next_due_on)
      values ($1,'monthly',25,'2024-06-30','2024-07-30') returning id`, [goal.id]);
    await db.query(`insert into public.savings_contribution_plan_entries (goal_id, plan_id, due_on, amount_cents)
      values ($1,$2,'2024-06-30',25)`, [goal.id, plan.id]);

    const [publication] = await rows(db, 'insert into public.family_report_views (household_id,publisher_id,name,period,grouping,currency,account_ids,category_ids,tag_ids) values ($1,$2,$3,$4,\'account\',\'CAD\',array[$5::uuid],array[]::text[],array[]::uuid[]) returning id',
      [home, owner, 'Family report', JSON.stringify({ preset: 'thisMonth' }), cash]);
    await db.query('insert into public.family_report_readers (report_id,household_id,user_id) values ($1,$2,$3)', [publication.id, home, member]);
    const [notice] = await rows(db, `insert into public.notifications
      (household_id,recipient_user_id,notification_key,notification_class,notification_kind,severity,icon,title,message,action_label,href)
      values ($1,$2,'separation-review-test','event','family-membership','info','people-outline','Test notice','Test message','Review Family','/family') returning id`,
    [home, member]);
    await db.query(`insert into public.notification_deliveries (notification_id,recipient_user_id,channel,status,idempotency_key)
      values ($1,$2,'email','sending','separation-review-test') on conflict (notification_id,channel) do update set status = 'sending'`, [notice.id, member]);

    // Exercise optional catalog discovery on a database with and without it.
    const [{ has_searches: hasSearches }] = await rows(db, "select to_regclass('public.activity_saved_searches') is not null as has_searches");
    assert.equal(accountless.saved_searches, hasSearches ? 0 : null);
    if (!hasSearches) {
      await db.exec('create table public.activity_saved_searches (owner_user_id uuid, household_id uuid)');
      await db.query('insert into public.activity_saved_searches values ($1,$3),($1,$3),($2,$3),($2,$4)', [owner, member, home, otherHome]);
      assert.equal((await read(db, member)).saved_searches, 1);
      assert.equal((await read(db, owner)).saved_searches, 2);
    }

    const [hiddenAccount] = await rows(db,
      "insert into public.accounts (household_id,owner_user_id,name,type,visibility,is_hidden,deleted_at) values "
      + "($1,$2,'Hidden member account','investment','family',true,null),"
      + "($1,$2,'Removed member account','depository','private',false,now()) returning id",
      [home, member],
    );
    await db.query(`insert into public.investment_disposals (id, account_id, owner_user_id, account_name, currency, trade_date,
      security_name, quantity_micros, gross_proceeds_cents, selling_fees_cents)
      values (gen_random_uuid(),$1,$2,'Hidden member account','CAD','2024-06-30','Synthetic',1000000,200,5)`, [hiddenAccount.id, member]);
    const [{ has_checks }] = await rows(db, "select to_regclass('public.budget_irregular_funding_checks') is not null as has_checks");
    if (!has_checks) {
      await db.exec('create table public.budget_irregular_funding_checks (owner_user_id uuid, household_id uuid)');
      await db.query('insert into public.budget_irregular_funding_checks values ($1,$3),($2,$3),($2,$3),($2,$4)',
        [owner, member, home, otherHome]);
    }
    await db.query(
      "insert into public.manual_transaction_requests (user_id,household_id,request_id,payload_hash) values ($1,$2,'member-review-request',decode('00','hex'))",
      [member, home],
    );

    await db.exec('begin read only');
    try {
      const inventory = await read(db, member);
      assert.equal(inventory.active_accounts, 0);
      assert.equal(inventory.hidden_accounts, 1);
      assert.equal(inventory.removed_accounts, 1);
      assert.equal(inventory.family_accounts, 1);
      assert.equal(inventory.manual_activity_records, 1);
      assert.equal(inventory.published_reports, 0);
      assert.equal(inventory.reports_shared_with_me, 1);
      assert.equal(inventory.alerts_in_delivery, 1);
      assert.equal(inventory.contribution_plans, 1);
      assert.equal(inventory.reviewed_contribution_dates, 1);
      assert.equal(inventory.investment_sales, 1);
      assert.equal(inventory.irregular_funding_checks, has_checks ? 0 : 2);
      assert.ok(Object.values(inventory).every((value) => value === null || Number.isSafeInteger(value)));
    } finally {
      await db.exec('rollback');
    }
    assert.equal((await read(db, owner)).hidden_accounts, 0);
    assert.equal((await read(db, owner)).published_reports, 1);
    assert.equal((await read(db, owner)).reports_shared_with_me, 0);
    assert.equal((await read(db, owner)).alerts_in_delivery, 0);
    assert.equal((await read(db, owner)).investment_sales, 0);
    assert.equal((await read(db, owner)).contribution_plans, 0);
    await assert.rejects(read(db, member, otherHome), /current Family access/);
    await assert.rejects(read(db, outsider, home), /current Family access/);

    await db.exec('set role anon');
    try {
      await assert.rejects(rows(db, 'select * from public.read_family_separation_review($1)', [home]), /permission denied/);
    } finally { await db.exec('reset role'); }

    const session = '03db0000-0000-4000-8000-000000009999';
    await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [member]);
    await assert.rejects(read(db, member), /Verify your sign-in/);
    await db.query("insert into auth.sessions values ($1,$2,'aal2')", [session, member]);
    await db.query("select set_config('request.jwt.claims',$1,false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
    assert.equal((await read(db, member)).removed_accounts, 1);

    await db.query('delete from public.household_members where user_id = $1 and household_id = $2', [member, home]);
    await assert.rejects(read(db, member), /current Family access/);
  });
});
