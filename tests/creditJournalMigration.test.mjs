import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';

import { PGlite } from '@electric-sql/pglite';

const migrations = new URL('../supabase/migrations/', import.meta.url);
const loginBindingMigration = '20261228061000_bind_credit_consent_to_login.sql';
const alice = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa1';
const bob = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa2';
const carol = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaa3';

async function asUser(db, user, execute) {
  await db.exec(`set request.jwt.claim.sub = '${user}'; set role authenticated;`);
  try {
    return await execute();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;');
  }
}

async function withDatabase(run, { beforeLoginBinding = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text, not_after timestamptz);
      grant usage on schema auth to anon, authenticated;
      create table auth.users (
        id uuid primary key, email text,
        raw_user_meta_data jsonb not null default '{}'::jsonb
      );
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated;
      alter default privileges in schema public grant all on sequences to anon, authenticated;
    `);
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      // The upgrade fixture must stop at the prior contract. Later migrations depend on this one.
      if (file === loginBindingMigration && beforeLoginBinding) break;
      const sql = await readFile(new URL(file, migrations), 'utf8');
      await db.exec(file === '20260727000100_initial_schema.sql' ? sql
        .replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
        .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '') : sql);
    }

    await db.exec(fictionalEnrollment);
    await db.query(`insert into auth.users (id, email)
      values ($1, 'alice@example.com'), ($2, 'bob@example.com'), ($3, 'carol@example.com')`, [alice, bob, carol]);
    const { rows } = await db.query('select id, household_id from profiles');
    const households = Object.fromEntries(rows.map((row) => [row.id, row.household_id]));
    await db.query(`insert into household_members (household_id, user_id, role) values ($1, $2, 'member')`,
      [households[alice], bob]);
    await db.query('update profiles set household_id = $1 where id = $2', [households[alice], bob]);
    await run(db, households);
  } finally {
    await db.close();
  }
}

const session = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaabb1';
const wrong = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const first = async (db, sql, args=[]) => (await db.query('select '+sql+' as value',args)).rows[0].value;
const journal = (db, id=alice) => first(db,'read_credit_journal($1)',[id]);
const record = (db, changes={}) => first(db,'save_credit_entry($1,$2,$3,$4,$5,$6,$7)',[
  changes.owner ?? alice, changes.bureau ?? 'Experian', changes.model ?? 'FICO_SCORE_8',
  changes.score ?? 701, changes.date ?? '2026-01-01',changes.id ?? null,changes.revision ?? null,
]);

test('Only the viewer can record, update, delete or date a score or credit review',()=>withDatabase(async db=>{
  await asUser(db,alice,async()=>{
    const id=await record(db);
    assert.equal((await journal(db)).entries[0].score,701);
    await assert.rejects(record(db),{code:'23505'});
    await record(db,{bureau:'TransUnion'});
    await record(db,{model:'VANTAGE_SCORE_4_0'});
    assert.equal((await journal(db)).entries.length,3);
    for(const patch of [{score:299},{score:851},{date:'infinity'},{date:'2100-01-01'},{date:'1999-12-31'},
      {model:'FICO'},{bureau:'Partner'},{owner:bob},{id,revision:0},{revision:1}]) await assert.rejects(record(db,patch));
    await record(db,{id,revision:1,score:703});
    await assert.rejects(record(db,{id,revision:1,score:715}),{code:'40001'});
    await first(db,"set_credit_review($1,'Equifax',null,true)",[alice]);
    const data=await journal(db);
    assert.equal(data.reviewed.Equifax,data.today);
    await assert.rejects(first(db,"set_credit_review($1,'Equifax',null,false)",[alice]),{code:'40001'});
    await first(db,"set_credit_review($1,'Equifax',$2,false)",[alice,data.today]);
    assert.deepEqual((await journal(db)).reviewed,{});
    await assert.rejects(db.query('select * from mintea_credit.entries'),{code:'42501'});
    await assert.rejects(first(db,'remove_credit_entry($1,$2,1)',[alice,id]));
    await first(db,'remove_credit_entry($1,$2,2)',[alice,id]);
    assert.equal((await journal(db)).entries.length,2);
  });
  const otherId=await asUser(db,alice,async()=>(await journal(db)).entries[0].id);
  await asUser(db,bob,async()=>{
    assert.deepEqual((await journal(db,bob)).entries,[]);
    await assert.rejects(journal(db),{code:'42501'});
    await assert.rejects(record(db,{owner:bob,id:otherId,revision:1}));
    await assert.rejects(first(db,'remove_credit_entry($1,$2,1)',[bob,otherId]));
    await assert.rejects(first(db,'credit_report_status($1,$2)',[bob,session]),{code:'42501'});
  });
  await db.query("insert into auth.mfa_factors values ($1,'verified')",[alice]);
  await asUser(db,alice,()=>assert.rejects(journal(db),{code:'42501'}));
}));

test('Review dates reject stale revisions across legacy writes, clear and restoration', () => withDatabase(async db => {
  const save = (bureau, date, revision, viewer = alice) =>
    first(db, 'set_credit_review_date($1,$2,$3,$4)', [viewer, bureau, date, revision]);
  const initialDate = '2024-02-29';
  await asUser(db, alice, async () => {
    const { today } = await journal(db);
    const tomorrow = await first(db, '$1::date + 1', [today]);
    for (const date of ['infinity', '-infinity', '1999-12-31', tomorrow]) {
      await assert.rejects(save('Equifax', date, 0), { code: '22023' });
    }
    await assert.rejects(save('Equifax', '2024-02-30', 0), { code: '22008' });
    await assert.rejects(save('Unknown', initialDate, 0), { code: '22023' });
    await assert.rejects(save('Equifax', initialDate, null), { code: '40001' });
    await save('Equifax', initialDate, 0);
    await save('Experian', '2000-01-01', 0);
    await save('TransUnion', today, 0);
    await save('Equifax', initialDate, 1); // Confirming the same date does not change its revision.
    assert.deepEqual((await journal(db)).reviewed, { Equifax: initialDate, Experian: '2000-01-01', TransUnion: today });
    assert.deepEqual((await journal(db)).reviewRevisions, { Equifax: 1, Experian: 1, TransUnion: 1 });

    await first(db, "set_credit_review($1,'Equifax',$2,true)", [alice, initialDate]);
    assert.equal((await journal(db)).reviewed.Equifax, today);
    await assert.rejects(save('Equifax', null, 1), { code: '40001' });
    await save('Equifax', null, 2);
    assert.equal(Object.hasOwn((await journal(db)).reviewed, 'Equifax'), false);
    assert.equal((await journal(db)).reviewRevisions.Equifax, 3);
    await assert.rejects(save('Equifax', initialDate, 0), { code: '40001' });
    await save('Equifax', initialDate, 3);
    await assert.rejects(save('Equifax', null, 1), { code: '40001' });
    assert.equal((await journal(db)).reviewed.Equifax, initialDate);

    await first(db, "set_credit_review($1,'Equifax',$2,false)", [alice, initialDate]);
    assert.equal(Object.hasOwn((await journal(db)).reviewed, 'Equifax'), false);
    assert.deepEqual((await journal(db)).reviewRevisions, { Equifax: 5, Experian: 1, TransUnion: 1 });
    await assert.rejects(db.query('select * from mintea_credit.reviews'), { code: '42501' });
  });
  await asUser(db, bob, async () => {
    await assert.rejects(save('Experian', null, 1), { code: '42501' });
    assert.deepEqual((await journal(db, bob)).reviewRevisions, {});
    assert.deepEqual((await journal(db, bob)).reviewed, {});
    await save('Experian', initialDate, 0, bob);
    assert.equal((await journal(db, bob)).reviewed.Experian, initialDate);
  });
  await asUser(db, alice, async () => {
    assert.equal((await journal(db)).reviewed.Experian, '2000-01-01');
  });
  await db.query("insert into auth.mfa_factors values ($1,'verified')", [alice]);
  await asUser(db, alice, () => assert.rejects(save('Experian', null, 1), { code: '42501' }));
}));

async function fixture(db,ids) {
  await db.query("update public.households set plaid_environment = 'sandbox' where id=$1",[ids[alice]]);
  await db.query("insert into auth.mfa_factors values ($1,'verified')",[alice]);
  await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')",[session,alice]);
  await db.query("insert into mintea_credit.testers values ($1,'spinwheel-sandbox',now()+interval '1 day')",[alice]);
}

test('the service can inspect current Sandbox enrollment without creating a session, report or consent', () =>
  withDatabase(async (db, ids) => {
    const check = tester => first(db, 'inspect_credit_sandbox($1)', [tester]);
    const inspect = async tester => {
      await db.exec('set role service_role');
      try { return await check(tester); } finally { await db.exec('reset role'); }
    };
    const none = { enrolled: false, eligibleHousehold: false, verifiedFactor: false };
    const ready = { enrolled: true, eligibleHousehold: true, verifiedFactor: true };
    await fixture(db, ids);
    await asUser(db, alice, () => assert.rejects(check(alice), { code: '42501' }));
    await db.exec('set role anon');
    await assert.rejects(check(alice), { code: '42501' });
    await db.exec('reset role');
    assert.deepEqual(await inspect(null), none);
    assert.deepEqual(await inspect(bob), none);
    assert.deepEqual(await inspect(alice), ready);
    await db.exec('delete from auth.sessions');
    assert.deepEqual(await inspect(alice), ready, 'this check cannot verify an active second-factor session');
    assert.equal((await status(db)).mode, null);
    for (const [change, expected] of [
      [`update mintea_credit.testers set mode='simulator'`, none],
      [`update mintea_credit.testers set enabled_until=now()-interval '1 day'`, none],
      [`update auth.mfa_factors set status='unverified'`, { ...ready, verifiedFactor: false }],
      [`update public.households set plaid_environment='production' where id='${ids[alice]}'`, { ...none, enrolled: true }],
      [`insert into public.account_deletion_requests(user_id, household_id, outcome)
        values ('${alice}', '${ids[alice]}', 'left-household')`, { ...none, enrolled: true }],
    ]) {
      await db.exec('begin');
      try {
        await db.exec(change);
        assert.deepEqual(await inspect(alice), expected);
      } finally {
        await db.exec('rollback');
      }
    }
    assert.equal(await first(db, '(select count(*)::int from mintea_credit.consents)'), 0);
    assert.equal(await first(db, '(select count(*)::int from auth.sessions)'), 0);
  }));

const status=(db,s=session)=>first(db,'credit_report_status($1,$2)',[alice,s]);
const claim=(db,action,id=null,options={})=>first(db,'claim_credit_report_action($1,$2,$3,$4,$5,$6,$7)',[
  options.owner ?? alice, options.session ?? session, Object.hasOwn(options, 'mode') ? options.mode : 'spinwheel-sandbox',
  action, id, options.bureau ?? 'TransUnion', options.version ?? '2026-12-22',
]);
const complete=(db,task,ok=true,token=task.claim)=>first(db,'finish_credit_report_action($1,$2,$3,$4,$5,$6,$7,$8)',[
  alice,session,task.id,token,ok,wrong,session,new Date(Date.now()+500_000).toISOString(),
]);

test('Single-pull consent verifies identity, serializes requests, time-limits access and suppresses a late reply after revocation',()=>withDatabase(async(db,ids)=>{
  await assert.rejects(claim(db,'connect'));
  await fixture(db,ids);
  await db.exec('set role service_role');
  assert.equal((await status(db,wrong)).mode,null);
  for (const patch of [{session:wrong},{version:'old'},{bureau:'Experian'},{mode:'simulator'}]) await assert.rejects(claim(db,'connect',null,patch));
  const opening=await claim(db,'connect');
  const {id}=opening;
  await assert.rejects(claim(db,'connect'));
  assert.equal((await status(db)).phase,'busy');
  assert.equal(await complete(db,opening,true,wrong),false);
  assert.equal(await complete(db,opening),true);
  const check=await status(db);
  assert.equal(check.phase,'verification');
  assert.ok(Date.parse(check.challengeUntil)-Date.now()<=300000);
  assert.ok(!JSON.stringify(check).includes(wrong));
  await assert.rejects(claim(db,'pull',id));
  await assert.rejects(claim(db,'verify',wrong));
  assert.equal(await complete(db,await claim(db,'verify',id),false),false);
  assert.equal(await complete(db,await claim(db,'verify',id)),true);
  await assert.rejects(claim(db,'pull',id,{bureau:'Equifax'}));
  const pull=await claim(db,'pull',id);
  await assert.rejects(claim(db,'pull',id));
  assert.equal(await complete(db,pull,false),false);
  await assert.rejects(claim(db,'pull',id));
  assert.equal((await status(db)).phase,'requested');
  await assert.rejects(claim(db,'pdf',id));
  assert.equal(await complete(db,await claim(db,'read',id)),true);
  const pdf=await claim(db,'pdf',id);
  assert.equal((await claim(db,'revoke',id)).waiting,true);
  assert.equal(await complete(db,pdf),false);
  assert.equal((await status(db)).phase,'close');
  await assert.rejects(claim(db,'read',id));
  assert.equal(await first(db,'credit_report_deletion_blocked($1)',[alice]),true);
  assert.equal((await db.query('select * from pending_credit_cleanup()')).rows.length,1);
  assert.equal(await finishWithEvidence(db,await claim(db,'revoke',id,{session:wrong}), { cleanupOutcome: 'deleted' }),true);
  assert.equal(await first(db,'credit_report_deletion_blocked($1)',[alice]),false);
  await assert.rejects(claim(db,'connect'),{code:'54000'});
  await db.exec('reset role');
  const receipt=(await db.query('select * from mintea_credit.consents')).rows[0];
  assert.equal(receipt.provider_user,null);assert.equal(receipt.connection_id,null);
  assert.equal(receipt.scope,'one-report');assert.equal(receipt.terms_version,'v1.1');
  assert.ok(receipt.revoked_at); assert.ok(receipt.removed_at);
  assert.equal((await db.query('select * from mintea_credit.entries')).rows.length,0);
}));

test('Verification caps, account changes and expiry stop report access but preserve cleanup',()=>withDatabase(async(db,ids)=>{
  await fixture(db,ids);
  const opening=await claim(db,'connect');
  await complete(db,opening);
  for(let n=0;n<5;n++) await complete(db,await claim(db,'verify',opening.id),false);
  await assert.rejects(claim(db,'verify',opening.id));
  assert.equal((await status(db)).phase,'close');
  await db.exec("update mintea_credit.consents set expires_at=now()-interval '2 minutes'");
  assert.equal((await db.query('select * from pending_credit_cleanup()')).rows.length,1);
  await db.exec("update mintea_credit.testers set enabled_until=now()-interval '1 day'");
  await assert.rejects(claim(db,'read',opening.id));
  // Isolate the credit gate from the last-owner check.
  await db.query("update public.household_members set role = 'owner' where user_id=$1 and household_id=$2",[bob,ids[alice]]);
  assert.deepEqual(await first(db,'prepare_account_deletion($1)',[alice]), { blockedReason: 'credit-session' });
  assert.equal(await finishWithEvidence(db,await claim(db,'revoke',opening.id), { cleanupOutcome: 'deleted' }),true);
  assert.equal((await status(db)).mode,null);
}));

const evidence = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaee01';

function finishWithEvidence(db, task, options = {}) {
  return first(db, 'finish_credit_report_action($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11)', [
    options.owner ?? alice, options.session ?? session, task.id, task.claim, options.ok ?? true,
    options.user ?? null, options.connection ?? null, options.challenge ?? null,
    options.connectOutcome ?? null, options.cleanupOutcome ?? null, options.reportAvailable ?? false,
  ]);
}

test('An absent lookup cannot finalize an ambiguous SMS creation, even when the old request returns during cleanup', () => withDatabase(async (db, ids) => {
  await fixture(db, ids);
  const opening = await claim(db, 'connect');
  assert.equal((await claim(db, 'revoke', opening.id)).waiting, true);
  await db.query("update mintea_credit.consents set leased_until = now() - interval '1 second' where id = $1", [opening.id]);

  const oldLookup = await claim(db, 'revoke', opening.id);
  assert.equal(oldLookup.remoteCreation, 'possible');
  assert.equal(await finishWithEvidence(db, opening, {
    user: wrong, connection: session, challenge: new Date(Date.now() + 300000).toISOString(),
  }), false);
  assert.equal(await finishWithEvidence(db, oldLookup, { cleanupOutcome: 'absent' }), false);
  assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), true);

  const refresh = await claim(db, 'revoke', opening.id);
  assert.equal(refresh.remoteCreation, 'known');
  assert.equal(refresh.providerUser, wrong);
  assert.equal(await finishWithEvidence(db, refresh, { cleanupOutcome: 'absent' }), false);
  assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), true);
  await db.query("update mintea_credit.consents set cleanup_retry_at = now() - interval '1 second' where id = $1", [opening.id]);
  const observed = await claim(db, 'revoke', opening.id);
  assert.equal(await finishWithEvidence(db, observed, { cleanupOutcome: 'confirmed-absent' }), true);
  assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), false);
}));

test('Unresolved consent is minimized after 30 days and only proven provider absence unblocks cleanup', () => withDatabase(async (db, ids) => {
  await fixture(db, ids);
  const opening = await claim(db, 'connect');
  assert.equal(await finishWithEvidence(db, opening, { ok: false }), false);
  const revocation = await claim(db, 'revoke', opening.id);
  assert.equal(await finishWithEvidence(db, revocation, { cleanupOutcome: 'absent' }), false);
  const queue = await first(db, 'credit_report_cleanup_summary()');
  assert.deepEqual(queue, { open: 1, awaitingProviderEvidence: 1, retryScheduled: 1 });
  assert.equal((await db.query('select * from pending_credit_cleanup()')).rows.length, 0);
  const { rows: [review] } = await db.query('select reason, attempts from credit_report_cleanup_review()');
  assert.deepEqual(review, { reason: 'provider-absence-unconfirmed', attempts: 1 });
  assert.equal(await first(db, 'confirm_credit_report_provider_absence($1,$2,$3)', [bob, opening.id, evidence]), false);
  await asUser(db, alice, () => assert.rejects(first(db,
    'confirm_credit_report_provider_absence($1,$2,$3)', [alice, opening.id, evidence]), { code: '42501' }));

  await db.query(`
    update mintea_credit.consents set accepted_at = now() - interval '31 days', expires_at = now() - interval '30 days'
    where id = $1`, [opening.id]);
  assert.deepEqual(await first(db, 'prune_credit_report_retention()'), { purged: 0, minimized: 1 });
  const { rows: [redacted] } = await db.query(`
    select bureau, accepted_at, challenge_until, removed_at, phase, cleanup_reason
    from mintea_credit.consents where id = $1`, [opening.id]);
  assert.deepEqual(redacted, {
    bureau: null, accepted_at: null, challenge_until: null, removed_at: null, phase: 'close',
    cleanup_reason: 'provider-absence-unconfirmed',
  });
  assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), true);
  assert.equal(await first(db, 'confirm_credit_report_provider_absence($1,$2,$3)', [alice, opening.id, evidence]), true);
  assert.equal(await first(db, 'confirm_credit_report_provider_absence($1,$2,$3)', [alice, opening.id, evidence]), true);
  assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), false);

  await db.query("update mintea_credit.consents set removed_at = now() - interval '31 days' where id = $1", [opening.id]);
  assert.deepEqual(await first(db, 'prune_credit_report_retention()'), { purged: 1, minimized: 0 });
  assert.equal((await db.query('select id from mintea_credit.consents')).rows.length, 0);

  const notDispatched = await claim(db, 'connect');
  assert.equal(await finishWithEvidence(db, notDispatched, { connectOutcome: 'not-started' }), false);
  const noExternalWork = await claim(db, 'revoke', notDispatched.id);
  assert.equal(noExternalWork.remoteCreation, 'none');
  assert.equal(await finishWithEvidence(db, noExternalWork, { cleanupOutcome: 'absent' }), true);
}));

test('Cleanup backoff opens later batch slots and a pending profile cannot unlock PDF downloads', () => withDatabase(async (db, ids) => {
  await fixture(db, ids);
  const opening = await claim(db, 'connect');
  await complete(db, opening);
  await complete(db, await claim(db, 'verify', opening.id));
  const pull = await claim(db, 'pull', opening.id);
  assert.equal(await finishWithEvidence(db, pull), true);
  assert.equal((await status(db)).phase, 'requested');
  await assert.rejects(claim(db, 'pdf', opening.id));
  assert.equal(await finishWithEvidence(db, await claim(db, 'read', opening.id), { reportAvailable: true }), true);
  assert.equal((await status(db)).phase, 'available');

  await db.exec(`
    with users as (
      insert into auth.users(id, email)
      select gen_random_uuid(), 'sandbox-cleanup-' || test_id || '@example.com'
      from generate_series(1,21) test_id returning id
    )
    insert into mintea_credit.consents(user_id,mode,bureau,phase,accepted_at,expires_at,revoked_at)
      select id,'spinwheel-sandbox','TransUnion','close',now()-interval '3 days',
        now()-interval '2 days',now() from users;
  `);
  const load = async () => (await db.query('select * from pending_credit_cleanup()')).rows;
  const initial = await load();
  assert.equal(initial.length, 20);
  const firstInQueue = initial[0];
  const cleanup = await first(db, "claim_credit_report_action($1,null,$2,'revoke',$3,null,null)", [
    firstInQueue.owner_id, firstInQueue.mode, firstInQueue.consent_id,
  ]);
  assert.equal(await finishWithEvidence(db, cleanup, { owner: firstInQueue.owner_id, ok: false }), false);
  const later = await load();
  assert.equal(later.length, 20);
  assert.ok(!later.some(row => row.consent_id === firstInQueue.consent_id));
  assert.ok(later.some(row => !initial.some(before => row.consent_id === before.consent_id)));
}));

test('A consent stays in the verified login while another login can close it without moving the report', () =>
  withDatabase(async (db, ids) => {
    await fixture(db, ids);
    const otherLogin = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaabb2';
    await db.query("insert into auth.sessions (id,user_id,aal) values ($1,$2,'aal2')", [otherLogin, alice]);
    const opening = await claim(db, 'connect');
    await complete(db, opening);
    const replaced = await status(db, otherLogin);
    assert.equal(replaced.id, opening.id);
    assert.equal(replaced.phase, 'close');
    assert.equal(replaced.bureau, null);
    await assert.rejects(claim(db, 'verify', opening.id, { session: otherLogin }), { code: '42501' });
    assert.equal(await first(db, '(select attempts from mintea_credit.consents)'), 0);

    await complete(db, await claim(db, 'verify', opening.id));
    await assert.rejects(claim(db, 'pull', opening.id, { session: otherLogin }), { code: '42501' });
    assert.equal((await status(db)).phase, 'verified');
    await finishWithEvidence(db, await claim(db, 'pull', opening.id), { reportAvailable: true });
    await assert.rejects(claim(db, 'read', opening.id, { session: otherLogin }), { code: '42501' });
    await assert.rejects(claim(db, 'pdf', opening.id, { session: otherLogin }), { code: '42501' });
    assert.equal((await status(db)).phase, 'available');

    const reading = await claim(db, 'read', opening.id);
    await db.query("delete from auth.sessions where id = $1", [session]);
    assert.equal(await finishWithEvidence(db, reading, { reportAvailable: true }), false);
    const cleanup = await claim(db, 'revoke', opening.id, { session: otherLogin });
    assert.equal(await finishWithEvidence(db, cleanup, {
      session: otherLogin, cleanupOutcome: 'deleted',
    }), true);
    assert.equal((await status(db, otherLogin)).phase, 'off');
    assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), false);
  }));

test('Elapsed challenge, login and enrollment each suppress an in-flight verification reply', () =>
  withDatabase(async (db, ids) => {
    await fixture(db, ids);
    for (const expire of [
      "update mintea_credit.consents set challenge_until=clock_timestamp()",
      "update auth.sessions set not_after=clock_timestamp()",
      "update mintea_credit.testers set enabled_until=clock_timestamp()",
    ]) {
      await db.exec('begin');
      try {
        const opening = await claim(db, 'connect');
        assert.equal(await complete(db, opening), true);
        const verification = await claim(db, 'verify', opening.id);
        assert.ok(Date.parse(verification.challengeUntil) > Date.now());
        await db.exec(expire);
        assert.equal((await status(db)).phase, 'close');
        assert.equal(await complete(db, verification), false);
        await db.exec('savepoint verify_pull_blocked');
        await assert.rejects(claim(db, 'pull', opening.id));
        await db.exec('rollback to savepoint verify_pull_blocked');
        assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), true);
        assert.equal(await finishWithEvidence(db, await claim(db, 'revoke', opening.id), { cleanupOutcome: 'deleted' }), true);
      } finally {
        await db.exec('rollback');
      }
    }
  }));

test('A revoked receipt can be retried after provider deletion without affecting a replacement or another owner', () =>
  withDatabase(async (db, ids) => {
    await fixture(db, ids);
    const opening = await claim(db, 'connect');
    await complete(db, opening);
    assert.equal(await finishWithEvidence(db, await claim(db, 'revoke', opening.id), { cleanupOutcome: 'deleted' }), true);
    assert.equal((await status(db)).phase, 'off');
    assert.deepEqual(await claim(db, 'revoke', opening.id, { mode: null }), { removed: true });

    // A new consent after the separate short enrollment throttle.
    await db.query("update mintea_credit.consents set accepted_at=now()-interval '2 minutes' where id=$1", [opening.id]);
    const replacement = await claim(db, 'connect');
    await complete(db, replacement);
    assert.deepEqual(await claim(db, 'revoke', opening.id, { mode: null }), { removed: true });
    await assert.rejects(claim(db, 'revoke', opening.id, { mode: null, owner: bob }), { code: '40001' });
    await assert.rejects(claim(db, 'revoke', wrong, { mode: null }), { code: '40001' });
    const current = await status(db);
    assert.equal(current.id, replacement.id);
    assert.equal(current.phase, 'verification');
    assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), true);
  }));

test('A verified observation of an unavailable file retires a previous summary without opening another pull', () =>
  withDatabase(async (db, ids) => {
    await fixture(db, ids);
    const opening = await claim(db, 'connect');
    await complete(db, opening);
    await complete(db, await claim(db, 'verify', opening.id));
    const pull = await claim(db, 'pull', opening.id);
    assert.equal(await finishWithEvidence(db, pull, { reportAvailable: true }), true);
    assert.equal((await status(db)).phase, 'available');
    assert.equal(await finishWithEvidence(db, await claim(db, 'read', opening.id), { ok: false }), false);
    assert.equal((await status(db)).phase, 'available', 'transport failures cannot establish a provider state');
    assert.equal(await finishWithEvidence(db, await claim(db, 'read', opening.id)), true);
    assert.equal((await status(db)).phase, 'requested');
    await assert.rejects(claim(db, 'pdf', opening.id));
    await assert.rejects(claim(db, 'pull', opening.id));
    assert.equal(await finishWithEvidence(db, await claim(db, 'read', opening.id), { reportAvailable: true }), true);
    assert.equal((await status(db)).phase, 'available');
  }));

test('An upgrade closes unbound consent and retains a late connection response for cleanup', () =>
  withDatabase(async (db, ids) => {
    await fixture(db, ids);
    const opening = await claim(db, 'connect');
    await db.exec("update mintea_deploy.backend set revision = repeat('a', 40) where singleton");
    assert.equal(await first(db, 'mintea_release_version()'), '20261228060000@' + 'a'.repeat(40));
    await db.exec(await readFile(new URL(loginBindingMigration, migrations), 'utf8'));
    assert.equal(await first(db, 'mintea_release_version()'), '20261228061000');
    assert.equal((await status(db)).phase, 'close');
    assert.equal(await complete(db, opening), false);
    assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), true);
    const cleanup = await claim(db, 'revoke', opening.id);
    assert.equal(cleanup.providerUser, wrong);
    assert.equal(cleanup.remoteCreation, 'known');
    assert.equal(await finishWithEvidence(db, cleanup, { cleanupOutcome: 'deleted' }), true);
    assert.equal(await first(db, 'credit_report_deletion_blocked($1)', [alice]), false);
  }, { beforeLoginBinding: true }));
