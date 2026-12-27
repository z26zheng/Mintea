import assert from 'node:assert/strict';
import test from 'node:test';
import { scenario, asUser, outsider, otherHome, owner, member, rows } from './support/household.mjs';

const rpc = async (db, name, id = outsider) =>
  (await rows(db, 'select public.' + name + '($1) as result', [id]))[0].result;

async function prepare(db) {
  const approved = await rpc(db, 'review_account_deletion');
  return (await rows(db, 'select public.prepare_reviewed_account_deletion($1, $2) as result',
    [outsider, approved.reviewRevision]))[0].result;
}

async function assertBlocked(db, expected) {
  assert.equal((await rpc(db, 'review_account_deletion')).blockedReason, expected);
  assert.deepEqual(await prepare(db), { blockedReason: expected });
  assert.deepEqual(await rows(db, 'select user_id from account_deletion_requests'), []);
  assert.equal((await rpc(db, 'review_account_deletion', member)).blockedReason, null);
  assert.equal((await rpc(db, 'review_account_deletion', owner)).blockedReason, 'last-owner');
  await assert.rejects(db.query("insert into account_deletion_requests(user_id,household_id,outcome) values($1,$2,'household-deleted')",
    [outsider,otherHome]), { code:'55000' });
}

test('Credit cleanup precedes deletion, private records disappear even before Auth is removed, household checks persist',
  () => scenario(async db => {
    await asUser(db, outsider, async () => {
      await db.query("select save_credit_entry($1,'Experian','FICO_SCORE_8',708,current_date-1,null,null)", [outsider]);
      await db.query("select set_credit_review($1,'TransUnion',null,true)", [outsider]);
      await db.query("select set_credit_review_date($1,'Equifax','2024-02-29',0)", [outsider]);
      await db.query("select set_credit_review_date($1,'Equifax',null,1)", [outsider]);
      await assert.rejects(rpc(db,'review_account_deletion'), { code: '42501' });
      await assert.rejects(rpc(db,'prepare_account_deletion'), { code: '42501' });
    });
    await db.query("insert into mintea_credit.testers values ($1,'simulator',now()+interval '1 day')",[outsider]);
    await db.query(`insert into mintea_credit.consents (user_id,mode,bureau,accepted_at,expires_at,phase,revoked_at)
      values ($1,'simulator','Equifax',now()-interval '1 hour',now()-interval '45 minutes','close',now())`,[outsider]);
    await db.exec('set role service_role');
    await assert.rejects(rpc(db,'prepare_household_deletion'), { code: '42501' });
    assert.deepEqual(await prepare(db), { blockedReason: 'credit-session' });
    await db.exec('reset role');
    await assertBlocked(db, 'credit-session');
    await db.exec("update mintea_credit.consents set phase='removed',removed_at=now()");
    assert.equal((await rpc(db,'review_account_deletion')).blockedReason, null);
    assert.deepEqual(await prepare(db), { itemIds: [], blockedReason:null });
    await asUser(db, outsider, async () => {
      await assert.rejects(rpc(db,'read_credit_journal'), { code:'42501' });
      await assert.rejects(db.query("select set_credit_review_date($1,'Equifax','2024-02-29',2)", [outsider]),
        { code: '42501' });
    });
    assert.equal((await rpc(db,'finish_account_deletion')).outcome, 'household-deleted');
    for (const table of ['consents','entries','reviews','testers']) {
      assert.deepEqual(await rows(db,'select user_id from mintea_credit.' + table), []);
    }
    assert.equal((await rows(db,'select id from auth.users where id=$1',[outsider])).length,1);
    assert.deepEqual(await prepare(db), { itemIds: [], blockedReason:null });
  }));

test('Saving, submitting, pending and unknown transfers respect deletion locks without blocking the other household', () =>
  scenario(async db => {
    await db.query("update households set plaid_environment='sandbox' where id=$1",[otherHome]);
    await db.query("insert into automated_savings_programs values ($1,'simulator',true)",[otherHome]);
    await db.exec("select stage_automated_savings('simulator')");
    const ids = [];
    for (const kind of ['checking','savings']) {
      const [{id}] = await rows(db,`insert into accounts(household_id,owner_user_id,name,type,subtype,is_manual,visibility,current_balance_cents)
        values ($1,$2,$3,'depository',$3,true,'private',50000) returning id`,[otherHome,outsider,kind]);
      await db.query(`insert into automated_savings_bindings(account_id,household_id,owner_user_id,provider,customer_reference,funding_reference,verified_until)
        values ($1,$2,$3,'simulator','synthetic',$1::uuid::text,now()+interval '1 month')`,[id,otherHome,outsider]);
      ids.push(id);
    }
    const rule = await asUser(db,outsider,async () => {
      const [goal] = await rows(db,`select * from save_savings_goal(null,null,'deletion-service-test','Travel',250000,0,20000,null)`);
      await db.query('select set_savings_goal_funding($1,$2,$3)',[goal.id,goal.revision,ids[1]]);
      const [{offer}] = await rows(db,`select preview_automated_savings($1,id,revision,$3,1500,2500,10000,'weekly',
        current_date+2,current_date+60) as offer from savings_goals where id=$2`,[otherHome,goal.id,ids[0]]);
      return (await rows(db,'select activate_automated_savings($1,$2,$3,1,true) as rule',[otherHome,goal.id,offer.id]))[0].rule;
    });
    await db.query(`insert into automated_savings_occurrences(rule_id,due_on,amount_cents,provider,source_id,status)
      values ($1,current_date,1500,'simulator',$2,'submitting')`,[rule.id,ids[0]]);
    for (const state of ['submitting','pending','unknown']) {
      await db.query('update automated_savings_occurrences set status=$1',[state]);
      await assertBlocked(db,'savings-pending');
    }
    await db.exec("update automated_savings_occurrences set status='returned'");
    assert.equal((await rpc(db,'review_account_deletion')).blockedReason, null);
    assert.deepEqual(await prepare(db), { blockedReason: null, itemIds: [] });
    assert.equal((await rpc(db,'finish_account_deletion')).outcome, 'household-deleted');
    assert.deepEqual(await rows(db,'select id from automated_savings_rules'),[]);
    assert.deepEqual(await rows(db,`select relname from pg_class t join pg_namespace n on n.oid=t.relnamespace
      where n.nspname='public' and t.relkind in ('r','p') and starts_with(relname,'automated_savings_')
        and (not relrowsecurity or has_table_privilege('authenticated',t.oid,'select,update,insert,delete')
        or not exists (select from pg_policy p where p.polrelid=t.oid and p.polname='financial_mfa_gate' and not p.polpermissive))`),[]);
  }));
