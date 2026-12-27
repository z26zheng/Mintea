import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { assistedBillReadinessSql } from '../scripts/check-assisted-bills-readiness.mjs';
import { asUser, home, member, outsider, owner, rows, scenario } from './support/household.mjs';

const verifiedProvider = {
  id: 'fictional-support', name: 'Fictional provider', market: 'Synthetic region',
  url: 'https://support.example.test/billing', channel: 'support', currencies: ['USD', 'CAD'],
  cancellation: true, negotiation: true,
};
const day = (offset = 0) => new Date(Date.now() + offset * 86_400_000).toISOString().slice(0, 10);
const review = {
  ...verifiedProvider, reviewedOn: day(-1), reviewThrough: day(30),
};
const oldReview = { reviewedOn: '2020-01-01', reviewThrough: '2020-01-02' };

test('playbook input rejects repeated providers, invalid review dates and non-public URLs', () => {
  for (const playbooks of [
    [review, review],
    [{ ...review, reviewedOn: '2026-02-31' }],
    [{ ...review, reviewThrough: day(90) }],
    [{ ...review, url: review.url + '?case=private' }],
    [{ ...review, caseId: randomUUID() }],
  ]) assert.throws(() => assistedBillReadinessSql(playbooks), /playbook review is invalid/i);
});

test('readiness exposes aggregate operational counts while keeping assisted-bills data private', () => scenario(async (db) => {
  const report = async (playbooks) => {
    await db.exec('begin read only');
    try {
      await db.exec("set local search_path = pg_catalog; set local row_security = off");
      return (await rows(db, assistedBillReadinessSql(playbooks)))[0].readiness;
    } finally {
      await db.exec('rollback');
    }
  };
  const empty = await report();
  assert.equal(empty.serviceEnabled, false);
  assert.equal(empty.staff.onDuty, 0);
  assert.equal(empty.cases.open, 0);

  const validSession = randomUUID();
  const unverifiedSession = randomUUID();
  const disabledSession = randomUUID();
  await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal2'),($3,$4,'aal1'),($5,$6,'aal2')",
    [validSession, owner, unverifiedSession, member, disabledSession, outsider]);
  await db.query(`
    insert into bill_concierge.staff(user_id,enabled,available_until,shift_session_id)
    values ($1,true,now()+interval '2 hours',$2),($3,true,now()+interval '2 hours',$4),
      ($5,false,now()+interval '2 hours',$6)
  `, [owner, validSession, member, unverifiedSession, outsider, disabledSession]);

  for (const provider of [
    { ...verifiedProvider, enabled: true },
    { ...verifiedProvider, id: 'changed-scope', url: 'https://current.example.test/billing', enabled: true },
    { ...verifiedProvider, id: 'old-review', enabled: true },
    { ...verifiedProvider, id: 'no-work', cancellation: false, negotiation: false, enabled: true },
    { ...verifiedProvider, id: 'disabled-provider', enabled: false },
  ]) {
    await db.query(`
      insert into bill_concierge.providers(id,name,market,url,channel,currencies,cancellation,negotiation,enabled)
      values ($1,$2,$3,$4,$5,$6,$7,$8,$9)
    `, Object.values(provider));
  }

  await db.query(`
    select bill_concierge.approve_provider_playbook(p.id, bill_concierge.provider_scope(p), $1, $2)
    from bill_concierge.providers p where p.id = $3
  `, [review.reviewedOn, review.reviewThrough, verifiedProvider.id]);
  // Seed stale records directly to verify that the operator snapshot reports
  // mismatched and expired stored approval even without a comparison file.
  await db.query(`
    update bill_concierge.providers p set
      playbook_scope = case when p.id = 'changed-scope' then
        bill_concierge.provider_scope(p) || '{"url":"https://previous.example.test/billing"}'::jsonb
        else bill_concierge.provider_scope(p) end,
      playbook_reviewed_on = case when p.id = 'changed-scope' then $1::date else $3::date end,
      playbook_review_through = case when p.id = 'changed-scope' then $2::date else $4::date end
    where p.id in ('changed-scope','old-review')
  `, [review.reviewedOn, review.reviewThrough, oldReview.reviewedOn, oldReview.reviewThrough]);

  async function seedCase({ user = owner, status = 'queued', provider = verifiedProvider.id, age = 1, remaining = 72,
      outdatedScope = false, submit = true, assignee = null, contacted = false, revision = 1 } = {}) {
    const id = randomUUID();
    const [plan] = await rows(db, `
      insert into recurring_bill_plans(household_id,user_id,name,amount_cents,currency,cadence,anchor_date,classification)
      values ($1,$2,$3,5000,'CAD','monthly','2026-12-22','subscription')
      returning id,updated_at::text as revision
    `, [home, user, `Synthetic sensitive schedule ${id}`]);
    await db.query(`
      insert into bill_concierge.cases(id,user_id,household_id,bill_id,reviewed_bill_id,bill_revision,membership_token,
        provider_id,provider,kind,currency,consent_version,created_at,expires_at,status,assigned_to,assigned_until,revision)
      select $1,$2,$3,$4,$4,$5,member.membership_token,p.id,
        bill_concierge.provider_option(p) || case when $6 then '{"channel":"online"}'::jsonb else '{}'::jsonb end,
        'cancel','CAD',1,now()-($7*interval '1 hour'),now()+($8*interval '1 hour'),$9,$10,
        case when $10::uuid is not null then now()+interval '1 hour' end,$11
      from household_members member cross join bill_concierge.providers p
      where member.user_id=$2 and member.household_id=$3 and p.id=$12
    `, [id, user, home, plan.id, plan.revision, outdatedScope, age, remaining, status, assignee, revision, provider]);
    if (submit) await db.query(`insert into bill_concierge.events(case_id,revision,actor_id,request_id,action)
      values ($1,1,$2,$1,'submitted')`, [id, user]);
    if (contacted) await db.query(`insert into bill_concierge.events(case_id,revision,actor_id,request_id,action)
      values ($1,2,$2,$3,'claim'),($1,3,$2,$4,'provider_contacted')`, [id, assignee, randomUUID(), randomUUID()]);
    return id;
  }

  const aged = await seedCase({ age: 30, remaining: 4 });
  await seedCase({ user: member, status: 'working', assignee: owner, contacted: true, revision: 3 });
  await seedCase({ outdatedScope: true, submit: false });
  await seedCase({ age: 40, remaining: -1 });
  await seedCase({ status: 'withdrawn' });
  await seedCase({ user: member, status: 'ready', revision: 2 });
  await seedCase({ user: member, provider: 'changed-scope' });
  await seedCase({ status: 'working', assignee: member });

  const playbooks = [review, { ...review, id: 'changed-scope' },
    { ...review, ...oldReview, id: 'old-review' }, { ...review, id: 'unknown-provider' }];
  const paused = await report(playbooks);
  assert.equal(paused.serviceEnabled, false);
  await db.exec('update bill_concierge.settings set enabled=true');
  const active = await report(playbooks);
  assert.equal(active.serviceEnabled, true);
  assert.deepEqual(active.staff, { roster: 3, enabled: 2, onDuty: 1, openAssignmentSlots: 11 });
  assert.deepEqual(active.providers, {
    configured: 5, enabled: 4, enabledWithoutSupportedWork: 1, covered: 1,
    coveredCancellation: 1, coveredNegotiation: 1, missingPlaybook: 1,
    changedScope: 1, outOfDatePlaybook: 1,
  });
  assert.deepEqual(active.fileComparison, {
    entries: 4, matches: 2, differsFromSavedApproval: 1, withoutEnabledProvider: 1,
  });
  assert.deepEqual((await report()).providers, active.providers);
  assert.deepEqual(active.cases, {
    open: 7, agedOpen: 2, readyForOwner: 1, withdrawn: 1, expiredOpen: 1, invalidUnexpired: 2,
    expiringCurrent: 1, currentDeskWork: 3, queueAtIntakeLimit: false, agedCurrentDeskWork: 1,
    currentDeskWorkWithoutStaff: 2, unassignedCurrentWorkWithoutCapacity: 2,
    deskWorkBlockedByPlaybook: 1, reclaimableCurrentAssignments: 1,
  });
  assert.deepEqual(active.audit, {
    openCasesWithoutSubmission: 1, openCasesWithRevisionMismatch: 2,
    readyCasesWithoutPublication: 1, readyCasesWithDifferentPublication: 0,
    terminalCasesWithoutMatchingHistory: 1, currentAssignmentsWithContact: 1, currentAssignmentsWithoutContact: 0,
  });
  assert.deepEqual(active.ownerRecordedOutcomes, {
    cancellationConfirmations: 0, offerAcceptances: 0, closedWithoutProviderOutcome: 0, withdrawals: 0,
  });
  assert.deepEqual(paused.cases, active.cases);
  const output = JSON.stringify(active);
  for (const value of [aged, owner, member, outsider, home, validSession, verifiedProvider.id, verifiedProvider.name,
    verifiedProvider.url, 'Synthetic sensitive schedule', 'reference', 'user_id', 'case_id', 'provider_id']) {
    assert.ok(!output.includes(value), 'Report must not expose individual identifiers or case details.');
  }
  const sql = assistedBillReadinessSql(playbooks);
  await asUser(db, owner, () => assert.rejects(rows(db, sql), { code: '42501' }));
  await db.exec('set role service_role');
  try { await assert.rejects(rows(db, sql), { code: '42501' }); } finally { await db.exec('reset role'); }

  async function record(id, { status, action, date = null, kind = 'cancel', result = null, actor = owner,
    eventDate = date, revision = 2 }) {
    const resolution = JSON.stringify({ action, date });
    await db.query(`update bill_concierge.cases set status=$2,kind=$3,result=$4,resolution=$5,revision=$6 where id=$1`,
      [id, status, kind, result && JSON.stringify(result), resolution, revision]);
    await db.query(`insert into bill_concierge.events(case_id,revision,actor_id,request_id,action,details)
      values ($1,$2,$3,$4,$5,$6)`, [id, revision, actor, randomUUID(), action, eventDate && JSON.stringify({ date: eventDate })]);
  }
  const cancellation = await seedCase();
  await record(cancellation, { status: 'closed', action: 'confirmed_cancelled', date: day() });
  const acceptance = await seedCase();
  const offer = { monthly_cents: 3400, intro_cents: null, intro_months: 0, setup_cents: 0, exit_cents: 0,
    commitment_months: 0, expires_on: day(7), renewal: 'month_to_month', service: 'same', verified_terms: true };
  await db.query(`insert into bill_concierge.events(case_id,revision,actor_id,request_id,action,details)
    values ($1,2,$2,$3,'quote',$4)`, [acceptance, outsider, randomUUID(), JSON.stringify(offer)]);
  await record(acceptance, { status: 'closed', action: 'confirmed_offer', date: day(), kind: 'negotiate',
    result: { ...offer, type: 'quote' }, revision: 3 });
  await record(await seedCase(), { status: 'closed', action: 'confirmed_offer', date: day(), kind: 'negotiate',
    result: { ...offer, type: 'quote' }, revision: 3 });
  await record(await seedCase(), { status: 'closed', action: 'closed_without_change' });
  await record(await seedCase(), { status: 'withdrawn', action: 'withdrawn' });
  await record(await seedCase(), { status: 'closed', action: 'confirmed_cancelled', date: day(), eventDate: day(-1) });
  await record(await seedCase(), { status: 'closed', action: 'confirmed_cancelled', date: day(), actor: member });
  const proposed = await seedCase({ status: 'ready', revision: 2 });
  const mismatched = await seedCase({ status: 'ready', revision: 2 });
  await db.query(`update bill_concierge.cases set result='{"type":"cancellation_steps","next_step":"contact_support"}'
    where id in ($1,$2)`, [proposed, mismatched]);
  await db.query(`insert into bill_concierge.events(case_id,revision,actor_id,request_id,action,details) values
    ($1,2,$3,$4,'cancellation_steps','{"next_step":"contact_support"}'),
    ($2,2,$3,$5,'cancellation_steps','{"next_step":"cancel_online"}')`,
  [proposed, mismatched, outsider, randomUUID(), randomUUID()]);
  const withOutcomes = await report();
  assert.deepEqual(withOutcomes.ownerRecordedOutcomes, {
    cancellationConfirmations: 1, offerAcceptances: 1, closedWithoutProviderOutcome: 1, withdrawals: 1,
  });
  assert.equal(withOutcomes.audit.readyCasesWithoutPublication, 1);
  assert.equal(withOutcomes.audit.readyCasesWithDifferentPublication, 1);
  assert.equal(withOutcomes.audit.terminalCasesWithoutMatchingHistory, 4);
  for (const privateValue of [cancellation, proposed, mismatched, JSON.stringify({ date: day() })]) {
    assert.ok(!JSON.stringify(withOutcomes).includes(privateValue));
  }
}));
