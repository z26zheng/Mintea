import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';

const core = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.startsWith(core) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });
const { fetchBillPlan, saveBillPlan, saveReviewedFinalBillCharge, updateSubscriptionReview } = await import(`${core}db/recurring.ts`);
hooks.deregister();

const directory = new URL('../supabase/migrations/', import.meta.url);
const FAMILY_HOLD = '20261228085600_hold_new_family_access.sql';
const FINAL_CHARGE_MIGRATION = '20261226083000_read_final_bill_charge.sql';
const uuid = (number) => `b1111111-0000-4000-8000-${String(number).padStart(12, '0')}`;
const a = uuid(1);
const b = uuid(2);
const outside = uuid(3);
const household = uuid(4);
const outsiderHouse = uuid(5);
const shared = uuid(6);
const privateAccount = uuid(7);
const posted = uuid(8);
const privatePayment = uuid(9);

async function asUser(db, id) {
  await db.exec('reset role');
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [id]);
  await db.exec('set role authenticated');
}
async function fixture(callback, { beforeFinalChargeMigration, startBeforeFamilyHold = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      create role anon;
      create role authenticated;
      create role service_role bypassrls;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      create table auth.users (
        id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}'
      );
      create function auth.uid() returns uuid language sql stable
        as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
      grant usage on schema auth to authenticated;
      insert into auth.users (id, email) values
        ('${a}', 'bill-a@example.test'), ('${b}', 'bill-b@example.test'), ('${outside}', 'bill-c@example.test');
    `);

    const files = (await readdir(directory)).filter(name => name.endsWith('.sql')).sort();
    const seedBefore = beforeFinalChargeMigration ? FINAL_CHARGE_MIGRATION : FAMILY_HOLD;
    const boundary = files.indexOf(seedBefore);
    assert.notEqual(boundary, -1, `Expected fixture migration ${seedBefore}`);
    const migrate = async names => {
      for (const file of names) {
        let sql = await readFile(new URL(file, directory), 'utf8');
        if (file === '20260727000100_initial_schema.sql') {
          sql = sql.replace(/create extension if not exists pgcrypto;\s*/g, '')
            .replace(/create extension if not exists pg_trgm;\s*/g, '')
            .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
        }
        await db.exec(sql);
      }
    };

    await migrate(files.slice(0, boundary));
    // These Auth users, shared accounts and memberships exist before the hold.
    await db.exec(`
      insert into households (id, name) values
        ('${household}', 'Private billing'), ('${outsiderHouse}', 'Other household');
      insert into household_members (household_id, user_id, role) values
        ('${household}', '${a}', 'owner'), ('${household}', '${b}', 'member'), ('${outsiderHouse}', '${outside}', 'owner');
      insert into accounts (id, household_id, owner_user_id, visibility, name) values
        ('${shared}', '${household}', '${a}', 'family', 'Family account'),
        ('${privateAccount}', '${household}', '${a}', 'private', 'Private account');
      insert into transactions (id, household_id, account_id, date, amount_cents, description) values
        ('${posted}', '${household}', '${shared}', '2026-11-26', -1500, 'Sample payee'),
        ('${privatePayment}', '${household}', '${privateAccount}', '2026-11-26', -1500, 'Private sample');
    `);

    await beforeFinalChargeMigration?.(db);

    let upgraded = false;
    const upgrade = async () => {
      assert.equal(upgraded, false);
      await db.exec("reset role; select set_config('request.jwt.claim.sub', '', false)");
      await migrate(files.slice(boundary));
      upgraded = true;
    };
    if (!startBeforeFamilyHold) await upgrade();
    await callback(db, upgrade);
    assert.ok(upgraded, 'The fixture must apply all release migrations');
  } finally {
    await db.close();
  }
}

async function insertPlan(db, {
  userId = a, householdId = household, accountId = null, evidence = null,
  status = 'tracked', name = 'Manual insurance',
} = {}) {
  const { rows } = await db.query(`
    insert into recurring_bill_plans (user_id, household_id, account_id,
      name, amount_cents, currency, cadence, anchor_date, state, source_payment_id, evidence_ids)
    values ($1, $2, $3, $4, 1500, 'USD', 'annual', '2026-12-26', $5, $6, $7) returning id
  `, [userId, householdId, accountId, name, status, evidence, evidence ? [evidence] : []]);
  return rows[0].id;
}

async function reviewedFixture(db) {
  await db.query('insert into profiles (id, household_id) values ($1,$4),($2,$4),($3,$5)', [a, b, outside, household, outsiderHouse]);
  await db.query("insert into notification_preferences(user_id, notification_kind, in_app_enabled) values ($1, 'bill-due', true)", [a]);
  const { rows: [days] } = await db.query(`select today::text, (today + 7)::text as next_due, (today - 7)::text as nearby,
    (today - 8)::text as far_away from (select (statement_timestamp() at time zone timezone)::date as today
    from households where id = $1) as calendar`, [household]);
  await db.query('update transactions set date = $2 where id = $1', [privatePayment, days.nearby]);
  return days;
}

async function matchingPlan(db, anchor, name, account = privateAccount, cadence = 'weekly', classification = 'bill') {
  return (await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification)
    values ($1,$2,$3,$4,1500,'USD',$5,$6,$7) returning id,updated_at::text`,
  [a, household, account, name, cadence, anchor, classification])).rows[0];
}

const matchProjection = 'bill_id, nominal_date::text, payment_id, payment_date::text, amount_cents, plan_revision::text, occurrence_revision::text, payment_revision::text, review_token, payment_description';
const listMatches = async (db, scope = household) => (await db.query(`select ${matchProjection} from read_reviewed_bill_payment_matches($1)`, [scope])).rows;
const matchCandidates = async (db, bill, nominal, limit = 25) => (await db.query(
  `select ${matchProjection} from list_reviewed_bill_payment_candidates($1,$2,$3,$4)`, [household, bill, nominal, limit])).rows;
const saveMatch = async (db, proof, remove, request) => (await db.query(`select ${matchProjection} from save_reviewed_bill_payment_match($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`,
  [household, proof.bill_id, proof.nominal_date, proof.plan_revision, proof.occurrence_revision, proof.payment_id,
    proof.payment_revision, proof.review_token, remove, request])).rows[0];

test('a self-service subscription rate is private, confirms a specific posted debit and can be removed after losing account access', () => fixture(async (db, upgrade) => {
  const { today } = await reviewedFixture(db);
  const first = uuid(970);
  const second = uuid(971);
  const review = uuid(972);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$3,$4,$5,-1000,'Private sample'),($2,$3,$4,$5,-1200,'Private sample')`,
  [first, second, household, privateAccount, today]);
  await asUser(db, a);
  const bill = await matchingPlan(db, today, 'Private sample', privateAccount, 'monthly', 'subscription');
  const sharedBill = await matchingPlan(db, today, 'Shared sample', shared, 'monthly', 'subscription');
  const create = (plan, currency = 'USD', requestId = review) => db.query('select create_subscription_rate_review($1,$2,$3,$4,$5,$6,$7,$8)',
    [household, plan.id, plan.updated_at, currency, requestId, 1000, today, true]);
  const read = async () => (await db.query('select * from read_subscription_rate_reviews($1)', [household])).rows;
  const list = async (revision = 1) => (await db.query('select * from list_subscription_rate_review_payments($1,$2,$3)', [household, review, revision])).rows;
  const confirm = (revision, candidate) => db.query('select confirm_subscription_rate_review_payment($1,$2,$3,$4,$5)',
    [household, review, revision, candidate.payment_id, candidate.payment_revision]);
  const remove = (revision) => db.query('select remove_subscription_rate_review($1,$2,$3)', [household, review, revision]);
  await assert.rejects(create(sharedBill), { code: '40001' });
  await assert.rejects(create(bill, 'CAD'), { code: '40001' });
  await create(bill);
  await assert.rejects(create(bill), { code: '40001' });
  assert.equal((await read())[0].payment_id, null);
  assert.equal((await read())[0].baseline_cents, 1500);
  const candidates = await list();
  assert.deepEqual(candidates.map(({ payment_id }) => payment_id), [first, second]);
  await asUser(db, b);
  assert.deepEqual(await read(), []);
  assert.deepEqual(await list(), []);
  await assert.rejects(confirm(1, candidates[0]), { code: '40001' });
  await assert.rejects(remove(1), { code: '40001' });
  await asUser(db, a);
  await assert.rejects(confirm(1, { ...candidates[0], payment_revision: '2026-01-01T00:00:00Z' }), { code: '40001' });
  const duplicate = uuid(973);
  await db.exec('reset role');
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,$4,-1000,'Private sample')`, [duplicate, household, privateAccount, today]);
  await asUser(db, a);
  await assert.rejects(confirm(1, candidates[0]), /More than one eligible charge/);
  await db.exec('reset role');
  await db.query('delete from transactions where id = $1', [duplicate]);
  await asUser(db, a);
  await confirm(1, candidates[0]);
  await assert.rejects(confirm(1, candidates[1]), { code: '40001' });
  const [confirmed] = await read();
  assert.equal(confirmed.payment_id, first);
  assert.equal(confirmed.payment_cents, 1000);
  assert.deepEqual(confirmed.payment_revision, candidates[0].payment_revision);
  assert.equal(confirmed.payment_date.toISOString().slice(0, 10), today);
  assert.equal((await db.query('select amount_cents, updated_at::text from recurring_bill_plans where id = $1', [bill.id])).rows[0].updated_at,
    bill.updated_at);
  await db.exec('reset role');
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,$4,-1000,'Private sample')`, [duplicate, household, privateAccount, today]);
  await asUser(db, a);
  const [ambiguous] = await read();
  assert.equal(ambiguous.current, true);
  assert.equal(ambiguous.evidence_needs_review, true);
  assert.equal(ambiguous.payment_id, null);
  assert.equal(ambiguous.payment_date, null);
  assert.equal(ambiguous.payment_cents, null);
  assert.equal(ambiguous.payment_revision, null);
  await asUser(db, b);
  assert.deepEqual(await read(), []);
  assert.deepEqual(await list(2), []);
  await db.exec('reset role');
  await db.query('update transactions set is_hidden = true where id = $1', [duplicate]);
  await asUser(db, a);
  assert.deepEqual((await read())[0], confirmed);
  await db.exec('reset role');
  await db.query('update transactions set amount_cents = -1100 where id = $1', [first]);
  await db.query("insert into auth.mfa_factors (user_id,status) values ($1,'verified')", [a]);
  await asUser(db, a);
  assert.deepEqual(await read(), []);
  await assert.rejects(remove(3), { code: '42501' });
  await db.exec('reset role');
  await db.query('delete from auth.mfa_factors where user_id = $1', [a]);
  await asUser(db, a);
  assert.equal((await read())[0].evidence_needs_review, true);
  assert.equal((await read())[0].payment_id, null);
  await assert.rejects(confirm(2, candidates[0]), { code: '40001' });
  const updated = (await list(3)).find(({ payment_id }) => payment_id === first);
  assert.equal(updated.payment_cents, 1100);
  await confirm(3, updated);
  await db.exec('reset role');
  // Carry a historically shared account and its existing rate review into the hold.
  await db.query('update accounts set visibility = $1 where id = $2', ['family', privateAccount]);
  await upgrade();
  await asUser(db, a);
  assert.equal((await read())[0].current, false);
  assert.equal((await read())[0].payment_id, null);
  assert.deepEqual(await list(5), []);
  await assert.rejects(remove(4), { code: '40001' });
  await remove(5);
  assert.deepEqual(await read(), []);
  await db.exec('reset role');
  await db.query('update accounts set visibility = $1 where id = $2', ['private', privateAccount]);
  await asUser(db, a);
  await assert.rejects(create(bill), { code: '23505' });
  const lost = uuid(974);
  await db.query('select finish_subscription_rate_review_create($1,$2)', [household, lost]);
  await db.query('select finish_subscription_rate_review_create($1,$2)', [household, lost]);
  await assert.rejects(create(bill, 'USD', lost), { code: '23505' });
  assert.deepEqual(await read(), []);
}, { startBeforeFamilyHold: true }));

test('self-service rates exclude unpaired bank transfers and can verify a purchase after reclassification', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  const review = uuid(1050);
  const transferTypes = [
    { primary: 'TRANSFER_IN' },
    { primary: 'TRANSFER_OUT' },
    { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' },
  ];
  const post = async (id, classification) => (await db.query(`insert into transactions
    (id,household_id,account_id,date,amount_cents,description,plaid_transaction_id,plaid_category)
    values ($1,$2,$3,$4,-1000,'Private sample',$1::uuid::text,$5)
    returning id as payment_id, updated_at::text as payment_revision`,
  [id, household, privateAccount, today, classification])).rows[0];
  const transfers = [];
  for (const [index, classification] of transferTypes.entries()) transfers.push(await post(uuid(1051 + index), classification));
  const purchase = await post(uuid(1054), null);
  await asUser(db, a);
  const bill = await matchingPlan(db, today, 'Private sample', privateAccount, 'monthly', 'subscription');
  await db.query('select create_subscription_rate_review($1,$2,$3,\'USD\',$4,1000,$5,true)',
    [household, bill.id, bill.updated_at, review, today]);
  const list = async (revision) => (await db.query(`select payment_id, payment_revision::text
    from list_subscription_rate_review_payments($1,$2,$3)`, [household, review, revision])).rows;
  const read = async () => (await db.query('select * from read_subscription_rate_reviews($1)', [household])).rows[0];
  const confirm = (revision, candidate) => db.query('select confirm_subscription_rate_review_payment($1,$2,$3,$4,$5)',
    [household, review, revision, candidate.payment_id, candidate.payment_revision]);
  assert.deepEqual(await list(1), [purchase]);
  for (const transfer of transfers) await assert.rejects(confirm(1, transfer), { code: '40001' });
  await confirm(1, purchase);
  assert.equal((await read()).payment_id, purchase.payment_id);

  await db.exec('reset role');
  await db.query('update transactions set plaid_category = $1 where id = $2', [transferTypes[1], purchase.payment_id]);
  const replacement = await post(uuid(1055), { primary: 'ENTERTAINMENT' });
  await asUser(db, a);
  const stale = await read();
  assert.equal(stale.evidence_needs_review, true);
  assert.equal(stale.payment_id, null);
  assert.deepEqual(await list(stale.revision), [replacement]);
  await confirm(stale.revision, replacement);
  const recovered = await read();
  assert.equal(recovered.evidence_needs_review, false);
  assert.equal(recovered.payment_id, replacement.payment_id);
}));

test('a provider transfer cannot establish the payee for a rate review or an exact renewal', () => fixture(async db => {
  const { today } = await reviewedFixture(db);
  await db.query('update transactions set date = $2::date - 30 where id = $1', [privatePayment, today]);
  const renewal = uuid(1080);
  const newRate = uuid(1081);
  const review = uuid(1082);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description) values
    ($1,$3,$4,$5,-1500,'Private sample'),($2,$3,$4,$5,-1000,'Private sample')`,
  [renewal, newRate, household, privateAccount, today]);
  await asUser(db, a);
  const { rows: [subscription] } = await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Renamed subscription',1500,'USD','monthly',$4,'subscription',$5,array[$5]::uuid[]) returning id,updated_at::text`,
  [a, household, privateAccount, today, privatePayment]);
  await db.query("select create_subscription_rate_review($1,$2,$3,'USD',$4,1000,$5,true)",
    [household, subscription.id, subscription.updated_at, review, today]);
  const rateIds = async () => (await db.query('select payment_id from list_subscription_rate_review_payments($1,$2,1)',
    [household, review])).rows.map(({ payment_id }) => payment_id);
  const renewalIds = async () => (await matchCandidates(db, subscription.id, today)).map(({ payment_id }) => payment_id);
  assert.deepEqual(await renewalIds(), [renewal]);
  assert.ok((await rateIds()).includes(newRate));

  await db.exec('reset role');
  await db.query('update transactions set plaid_category = $1 where id = $2', [{ primary: 'TRANSFER_OUT' }, privatePayment]);
  await asUser(db, a);
  const ordinary = await matchingPlan(db, today, 'Private sample', privateAccount, 'monthly', 'bill');
  assert.deepEqual({ rates: await rateIds(), renewals: await renewalIds(),
    ordinary: (await matchCandidates(db, ordinary.id, today)).map(({ payment_id }) => payment_id) },
  { rates: [], renewals: [], ordinary: [renewal] });
}));

test('self-service rate evidence survives due-date marks and releases its debit after a material schedule change', () => fixture(async (db) => {
  const { today, next_due: movedDate } = await reviewedFixture(db);
  const debit = uuid(975);
  const firstReview = uuid(976);
  const secondReview = uuid(977);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,$4,-1000,'Private sample')`, [debit, household, privateAccount, today]);
  await asUser(db, a);
  const firstPlan = await matchingPlan(db, today, 'Private sample', privateAccount, 'monthly', 'subscription');
  const secondPlan = await matchingPlan(db, today, 'Private sample', privateAccount, 'quarterly', 'subscription');
  const create = (plan, review) => db.query('select create_subscription_rate_review($1,$2,$3,\'USD\',$4,1000,$5,true)',
    [household, plan.id, plan.updated_at, review, today]);
  const read = async (review) => (await db.query('select *,plan_revision::text as current_revision from read_subscription_rate_reviews($1) where id = $2',
    [household, review])).rows[0];
  const list = async (review, revision) => (await db.query('select * from list_subscription_rate_review_payments($1,$2,$3)',
    [household, review, revision])).rows;
  const confirm = (review, revision, candidate) => db.query('select confirm_subscription_rate_review_payment($1,$2,$3,$4,$5)',
    [household, review, revision, candidate.payment_id, candidate.payment_revision]);
  await create(firstPlan, firstReview);
  await create(secondPlan, secondReview);
  const [payment] = await list(firstReview, 1);
  await confirm(firstReview, 1, payment);
  assert.deepEqual(await list(secondReview, 1), []);

  let planRevision = firstPlan.updated_at;
  let occurrenceRevision = null;
  for (const [status, moved] of [['paid', null], ['skipped', null], ['expected', movedDate]]) {
    const result = await db.query('select save_reviewed_bill_occurrence($1,$2,$3,$4,$5,$6,\'{}\') as saved',
      [firstPlan.id, planRevision, today, occurrenceRevision, status, moved]);
    assert.equal(result.rows[0].saved, true);
    const { rows: [current] } = await db.query(`select bill.updated_at::text as plan_revision,
      occurrence.updated_at::text as occurrence_revision from recurring_bill_plans bill
      join recurring_bill_occurrences occurrence on occurrence.bill_id = bill.id and occurrence.nominal_date = $2
      where bill.id = $1`, [firstPlan.id, today]);
    assert.notEqual(current.plan_revision, planRevision);
    planRevision = current.plan_revision;
    occurrenceRevision = current.occurrence_revision;
    const saved = await read(firstReview);
    assert.equal(saved.current, true);
    assert.equal(saved.current_revision, planRevision);
    assert.equal(saved.revision, 2);
    assert.equal(saved.payment_id, debit);
  }

  await db.query('update recurring_bill_plans set amount_cents = 1600 where id = $1', [firstPlan.id]);
  await db.query('update recurring_bill_plans set amount_cents = 1500 where id = $1', [firstPlan.id]);
  const stale = await read(firstReview);
  assert.equal(stale.current, false);
  assert.equal(stale.evidence_needs_review, true);
  assert.equal(stale.payment_id, null);
  await assert.rejects(confirm(firstReview, 2, payment), { code: '40001' });
  await assert.rejects(confirm(firstReview, stale.revision, payment), { code: '40001' });
  const [released] = await list(secondReview, 1);
  assert.equal(released.payment_id, debit);
  await confirm(secondReview, 1, released);
  await db.exec('reset role');
  await db.query('delete from transactions where id = $1', [debit]);
  await asUser(db, a);
  const afterDelete = await read(secondReview);
  assert.equal(afterDelete.current, true);
  assert.equal(afterDelete.payment_id, null);
  assert.equal(afterDelete.evidence_needs_review, true);
  await db.exec('reset role');
  await db.query('delete from accounts where id = $1', [privateAccount]);
  await asUser(db, a);
  assert.equal(await read(firstReview), undefined);
  assert.equal(await read(secondReview), undefined);
}));

test('self-service rates release a same-account claim after a payee change and leave with the original membership', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  const merchant = uuid(978);
  const debit = uuid(979);
  const firstReview = uuid(980);
  const secondReview = uuid(981);
  await db.query('insert into merchants (id,household_id,account_id,name) values ($1,$2,$3,\'Old Payee\')', [merchant, household, privateAccount]);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description,merchant_id)
    values ($1,$2,$3,$4,-1000,'Private sample',$5)`, [debit, household, privateAccount, today, merchant]);
  await asUser(db, a);
  const first = await matchingPlan(db, today, 'Old Payee', privateAccount, 'monthly', 'subscription');
  const second = await matchingPlan(db, today, 'New Payee', privateAccount, 'monthly', 'subscription');
  const create = (plan, id) => db.query('select create_subscription_rate_review($1,$2,$3,\'USD\',$4,1000,$5,true)',
    [household, plan.id, plan.updated_at, id, today]);
  const read = async (id) => (await db.query('select * from read_subscription_rate_reviews($1) where id = $2', [household, id])).rows[0];
  const list = async (id) => (await db.query('select * from list_subscription_rate_review_payments($1,$2,1)', [household, id])).rows;
  const confirm = (id, candidate) => db.query('select confirm_subscription_rate_review_payment($1,$2,1,$3,$4)',
    [household, id, candidate.payment_id, candidate.payment_revision]);
  await create(first, firstReview);
  await create(second, secondReview);
  const [original] = await list(firstReview);
  await confirm(firstReview, original);
  await db.exec('reset role');
  await db.query('update merchants set name = \'New Payee\' where id = $1', [merchant]);
  assert.equal((await db.query('select payment_id from subscription_rate_reviews where id = $1', [firstReview])).rows[0].payment_id, debit);
  await asUser(db, a);
  assert.equal((await read(firstReview)).evidence_needs_review, true);
  const [renamed] = await list(secondReview);
  assert.equal(renamed.payment_id, debit);
  assert.equal(renamed.payment_revision.valueOf(), original.payment_revision.valueOf());
  await confirm(secondReview, renamed);
  assert.equal((await read(secondReview)).payment_id, debit);
  assert.equal((await read(firstReview)).evidence_needs_review, true);
  await asUser(db, b);
  assert.deepEqual(await list(secondReview), []);
  assert.equal(await read(secondReview), undefined);

  await db.exec('reset role');
  await db.query('update household_members set role = \'owner\' where household_id = $1 and user_id = $2', [household, b]);
  await db.query('delete from household_members where household_id = $1 and user_id = $2', [household, a]);
  assert.deepEqual((await db.query('select id from subscription_rate_reviews where reader_id = $1', [a])).rows, []);
  assert.equal((await db.query('select id from accounts where id = $1', [privateAccount])).rows[0].id, privateAccount);
}));

async function internalMatchProof(db, billId, nominalDate, paymentId) {
  const { rows: [candidate] } = await db.query(`select ${matchProjection} from (
    select proof.*
    from public.recurring_bill_plans plan
    join public.accounts account on account.id = plan.account_id
    join public.transactions payment on payment.id = $3
    join public.households household on household.id = plan.household_id
    join public.household_members member on member.household_id = household.id and member.user_id = plan.user_id
    left join public.recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id and occurrence.nominal_date = $2
    cross join lateral public.reviewed_bill_payment_evidence(
      plan, occurrence, account, payment, $2, member.membership_token, household.timezone, false
    ) proof
    where plan.id = $1
  ) candidate`, [billId, nominalDate, paymentId]);
  return candidate;
}

test('a reviewed private payment closes the exact due date and can be removed without changing the ledger', () => fixture(async (db) => {
  const { today, next_due: nextDue } = await reviewedFixture(db);
  await asUser(db, a);
  const plan = await matchingPlan(db, today, 'Insurance');
  const ledger = await db.query('select * from transactions where id = $1', [privatePayment]);
  const confirmReminder = async (revision, occurrence = null) => (await db.query('select * from confirm_bill_reminder_candidates($1)',
    [JSON.stringify([{ plan_id: plan.id, nominal_date: today, due_date: today, reporting_date: today,
      plan_revision: revision, occurrence_revision: occurrence }])])).rows;
  assert.equal((await confirmReminder(plan.updated_at)).length, 1);
  await assert.rejects(matchCandidates(db, plan.id, today, 26), { code: '22023' });
  assert.deepEqual(await matchCandidates(db, plan.id, 'infinity'), []);
  const [candidate] = await matchCandidates(db, plan.id, today);
  assert.equal(candidate.payment_id, privatePayment);
  assert.equal(candidate.occurrence_revision, null);
  assert.equal(candidate.amount_cents, 1500);

  const verified = await saveMatch(db, candidate, false, uuid(410));
  assert.notEqual(verified.plan_revision, candidate.plan_revision);
  assert.deepEqual(await listMatches(db), [verified]);
  assert.deepEqual(await saveMatch(db, candidate, false, uuid(410)), verified);
  await assert.rejects(saveMatch(db, candidate, true, uuid(410)), { code: '23505' });
  assert.deepEqual(await confirmReminder(candidate.plan_revision), []);
  assert.deepEqual(await confirmReminder(verified.plan_revision), []);
  assert.deepEqual(await matchCandidates(db, plan.id, today), []);
  const saveMark = (date, revision, status) => db.query(
    'select save_reviewed_bill_occurrence($1,$2,$3,null,$4,null,\'{}\') as allowed', [plan.id, revision, date, status]);
  assert.deepEqual((await saveMark(today, candidate.plan_revision, 'paid')).rows, [{ allowed: false }]);
  await assert.rejects(saveMark(today, verified.plan_revision, 'paid'), { code: '40001' });
  await assert.rejects(db.query("insert into recurring_bill_occurrences (bill_id,nominal_date,status) values ($1,$2,'skipped')",
    [plan.id, today]), { code: '40001' });
  assert.deepEqual((await saveMark(nextDue, verified.plan_revision, 'skipped')).rows, [{ allowed: true }]);
  const [stillMatched] = await listMatches(db);
  assert.equal(stillMatched.payment_id, privatePayment);
  assert.notEqual(stillMatched.plan_revision, verified.plan_revision);
  await assert.rejects(saveMatch(db, verified, true, uuid(420)), { code: '40001' });

  const removed = await saveMatch(db, stillMatched, true, uuid(421));
  assert.equal(removed.payment_id, privatePayment);
  assert.ok(removed.occurrence_revision);
  assert.deepEqual(await saveMatch(db, stillMatched, true, uuid(421)), removed);
  assert.deepEqual(await listMatches(db), []);
  assert.deepEqual(await matchCandidates(db, plan.id, today), []);
  assert.deepEqual((await db.query('select status,ignored_payment_ids from recurring_bill_occurrences where bill_id=$1 and nominal_date=$2',
    [plan.id, today])).rows, [{ status: 'expected', ignored_payment_ids: [privatePayment] }]);
  assert.equal((await confirmReminder(removed.plan_revision, removed.occurrence_revision)).length, 1);
  assert.deepEqual(await db.query('select * from transactions where id = $1', [privatePayment]), ledger);
}));

test('a detected subscription can confirm a later exact debit without taking saved evidence', () => fixture(async (db) => {
  const { today, nearby } = await reviewedFixture(db);
  const renewal = uuid(815);
  const otherPayee = uuid(816);
  const differentPrice = uuid(817);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description) values
    ($1,$4,$5,$6,-1500,'Private sample'),($2,$4,$5,$6,-1500,'Other service'),($3,$4,$5,$6,-1600,'Private sample')`,
  [renewal, otherPayee, differentPrice, household, privateAccount, today]);
  await asUser(db, a);
  const { rows: [subscription] } = await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Renamed subscription',1500,'USD','monthly',$4,'subscription',$5,array[$5]::uuid[]) returning id`,
  [a, household, privateAccount, today, privatePayment]);

  const choices = await matchCandidates(db, subscription.id, today);
  assert.deepEqual(choices.map(({ payment_id }) => payment_id), [renewal]);
  assert.deepEqual(await listMatches(db), []);
  const [candidate] = choices;
  const savedClaim = await insertPlan(db, { accountId: privateAccount, evidence: renewal, status: 'dismissed' });
  assert.deepEqual(await matchCandidates(db, subscription.id, today), []);
  await assert.rejects(saveMatch(db, candidate, false, uuid(818)), { code: '40001' });
  await db.query('delete from recurring_bill_plans where id = $1', [savedClaim]);

  const saved = await saveMatch(db, candidate, false, uuid(819));
  assert.equal(saved.payment_id, renewal);
  await insertPlan(db, { accountId: privateAccount, evidence: renewal, status: 'dismissed' });
  assert.equal((await listMatches(db))[0].payment_id, renewal);
  assert.equal((await saveMatch(db, candidate, false, uuid(819))).payment_id, renewal);
  await asUser(db, b);
  assert.deepEqual(await listMatches(db), []);
  assert.deepEqual(await matchCandidates(db, subscription.id, today), []);
  await asUser(db, a);
  await db.query("update transactions set date = (date - interval '38 months')::date where id = $1", [privatePayment]);
  await db.query('update recurring_bill_plans set amount_cents = 1600 where id = $1', [subscription.id]);
  const { rows: [{ subscription_price_history: prices }] } = await db.query(
    'select subscription_price_history from recurring_bill_plans where id = $1', [subscription.id],
  );
  assert.deepEqual(prices, [{ before: today, amount_cents: 1500 }]);
  const [receipt] = await listMatches(db);
  assert.equal(receipt.payment_id, renewal);
  assert.equal(Number(receipt.amount_cents), 1500);
  const removed = await saveMatch(db, receipt, true, uuid(820));
  assert.equal(removed.payment_id, renewal);
  assert.equal((await saveMatch(db, receipt, true, uuid(820))).payment_id, renewal);
  assert.deepEqual(await listMatches(db), []);
  await db.query('update transactions set date = $1 where id = $2', [nearby, privatePayment]);
  const { rows: ledger } = await db.query(`select id, date::text, amount_cents from transactions
    where id in ($1,$2) order by date`, [privatePayment, renewal]);
  assert.deepEqual(ledger.map(({ id, date, amount_cents }) => [id, date, Number(amount_cents)]),
    [[privatePayment, nearby, -1500], [renewal, today, -1500]]);
}));

test('a new matching debit invalidates a detected renewal until it is unambiguous again', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  const first = uuid(861);
  const second = uuid(862);
  const post = (id) => db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,$4,-1500,'Private sample')`, [id, household, privateAccount, today]);
  await post(first);
  await asUser(db, a);
  const { rows: [plan] } = await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Music',1500,'USD','monthly',$4,'subscription',$5,array[$5]::uuid[]) returning id`,
  [a, household, privateAccount, today, privatePayment]);
  const [candidate] = await matchCandidates(db, plan.id, today, 1);
  assert.equal(candidate.payment_id, first);
  await db.exec('reset role');
  await post(second);
  await asUser(db, a);
  assert.equal((await matchCandidates(db, plan.id, today)).length, 2);
  await assert.rejects(saveMatch(db, candidate, false, uuid(863)), { code: '40001' });
  assert.deepEqual(await listMatches(db), []);
  await db.query('update transactions set is_pending = true where id = $1', [second]);
  const saved = await saveMatch(db, candidate, false, uuid(863));
  await db.query('update transactions set is_pending = false where id = $1', [second]);
  assert.deepEqual(await saveMatch(db, candidate, false, uuid(863)), saved);
  assert.equal((await saveMatch(db, saved, true, uuid(864))).payment_id, first);
}));

test('detected review uses the nominal price across rescheduling, price changes and display name edits', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  const payment = uuid(865);
  const { rows: [{ due }] } = await db.query('select ($1::date - 1)::text as due', [today]);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,$4,-1500,'Private sample'),($5,$2,$3,$4,-2500,'Private sample')`,
  [payment, household, privateAccount, today, uuid(866)]);
  await asUser(db, a);
  const { rows: [plan] } = await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Cedar Streaming',1500,'USD','monthly',$4,'subscription',$5,array[$5]::uuid[]) returning id`,
  [a, household, privateAccount, due, privatePayment]);
  await db.query('insert into recurring_bill_occurrences (bill_id,nominal_date,moved_date) values ($1,$2,$3)', [plan.id, due, today]);
  await db.query('update recurring_bill_plans set amount_cents = 2500 where id = $1', [plan.id]);
  const options = await matchCandidates(db, plan.id, due);
  assert.deepEqual(options.map((row) => row.payment_id), [payment]);
  await saveMatch(db, options[0], false, uuid(867));
  for (const label of ['CEDAR STREAMING', 'Music']) {
    const { rows: [updated] } = await db.query(
      'update recurring_bill_plans set name = $2 where id = $1 returning subscription_price_history', [plan.id, label]);
    assert.deepEqual(updated.subscription_price_history, [{ before: today, amount_cents: 1500 }]);
    const [receipt] = await listMatches(db);
    assert.equal(receipt.payment_id, payment);
    assert.equal(Number(receipt.amount_cents), 1500);
  }
}));

test('a manual subscription keeps a receipt through capitalization and retires it for a different payee', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  await asUser(db, a);
  const plan = await matchingPlan(db, today, 'Cedar Streaming', privateAccount, 'monthly', 'subscription');
  const [choice] = await matchCandidates(db, plan.id, today);
  await saveMatch(db, choice, false, uuid(868));
  const rename = (name) => db.query('update recurring_bill_plans set name = $2 where id = $1', [plan.id, name]);
  await rename('CEDAR STREAMING');
  assert.equal((await listMatches(db))[0].payment_id, privatePayment);
  await rename('Different merchant');
  assert.deepEqual(await listMatches(db), []);
}));

test('cancellation preserves a verified late final quarterly receipt only for a surviving due date', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  const { rows: [dates] } = await db.query(
    'select ($1::date - 1)::text as canceled, ($1::date - 2)::text as due, ($1::date - 92)::text as original', [today],
  );
  const final = uuid(841);
  await db.query('update transactions set date = $1 where id = $2', [dates.original, privatePayment]);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description)
    values ($1,$2,$3,$4,-1500,'Private sample')`, [final, household, privateAccount, today]);
  await asUser(db, a);
  const { rows: [subscription] } = await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Quarterly subscription',1500,'USD','quarterly',$4,'subscription',$5,array[$5]::uuid[]) returning id`,
  [a, household, privateAccount, dates.due, privatePayment]);
  const setCutoff = (cutoff) => db.query('update recurring_bill_plans set cancellation_effective_date = $1 where id = $2', [cutoff, subscription.id]);

  await setCutoff(dates.canceled);
  const choices = await matchCandidates(db, subscription.id, dates.due);
  assert.deepEqual(choices.map(({ payment_id }) => payment_id), [final]);
  await setCutoff(null);
  const [candidate] = await matchCandidates(db, subscription.id, dates.due);
  await saveMatch(db, candidate, false, uuid(842));
  await setCutoff(dates.canceled);
  const [receipt] = await listMatches(db);
  assert.equal(receipt.payment_id, final);
  assert.equal(receipt.payment_date, today);

  await setCutoff(dates.due);
  assert.deepEqual(await listMatches(db), []);
  assert.deepEqual(await matchCandidates(db, subscription.id, dates.due), []);
}));

test('a current confirmed renewal identifies a later exact debit when the saved evidence ages out', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  const { rows: [dates] } = await db.query(`select anchor::text, due::text, (due + 7)::text as posted,
    (due + 8)::text as outside, (anchor - 28)::text as original
    from (select ($1::date - interval '2 months')::date as anchor) dates
    cross join lateral (select (anchor + interval '1 month')::date as due) cycle`, [today]);
  const prior = uuid(827);
  const next = uuid(828);
  const outside = uuid(829);
  const wrongAmount = uuid(830);
  const wrongPayee = uuid(831);
  await db.query('update transactions set date = $1 where id = $2', [dates.original, privatePayment]);
  await db.query(`insert into transactions (id,household_id,account_id,date,amount_cents,description) values
    ($1,$6,$7,$8,-1500,'Private sample'), ($2,$6,$7,$9,-1500,'Private sample'),
    ($3,$6,$7,$10,-1500,'Private sample'), ($4,$6,$7,$9,-1600,'Private sample'), ($5,$6,$7,$9,-1500,'Other service')`,
  [prior, next, outside, wrongAmount, wrongPayee, household, privateAccount, dates.anchor, dates.posted, dates.outside]);
  await asUser(db, a);
  const { rows: [subscription] } = await db.query(`insert into recurring_bill_plans
    (user_id,household_id,account_id,name,amount_cents,currency,cadence,anchor_date,classification,source_payment_id,evidence_ids)
    values ($1,$2,$3,'Renamed subscription',1500,'USD','monthly',$4,'subscription',$5,array[$5]::uuid[]) returning id`,
  [a, household, privateAccount, dates.anchor, privatePayment]);
  const [first] = await matchCandidates(db, subscription.id, dates.anchor);
  const receipt = await saveMatch(db, first, false, uuid(832));
  assert.equal(receipt.payment_id, prior);
  await db.query("update transactions set date = (date - interval '38 months')::date where id = $1", [privatePayment]);
  const candidates = await matchCandidates(db, subscription.id, dates.due);
  assert.deepEqual(candidates.map(({ payment_id }) => payment_id), [next]);

  // The original evidence is now outside the ledger window. Its valid
  // receipt still protects the next exact charge from another schedule.
  const competing = await matchingPlan(db, dates.posted, 'Other manual plan', privateAccount, 'once');
  const unrelated = await matchCandidates(db, competing.id, dates.posted);
  assert.ok(unrelated.some((row) => row.payment_id === wrongPayee));
  assert.ok(!unrelated.some((row) => row.payment_id === next));

  const rollback = new Error('Undo the fixture edit');
  await assert.rejects(db.transaction(async (tx) => {
    await tx.query("update transactions set notes = 'Revision changed' where id = $1", [prior]);
    assert.deepEqual(await matchCandidates(tx, subscription.id, dates.due), []);
    await assert.rejects(saveMatch(tx, candidates[0], false, uuid(833)), { code: '40001' });
    throw rollback;
  }), (error) => error === rollback);

  await saveMatch(db, receipt, true, uuid(834));
  assert.deepEqual(await matchCandidates(db, subscription.id, dates.due), []);
  await assert.rejects(saveMatch(db, candidates[0], false, uuid(833)), { code: '40001' });
}));

test('reviewed matches require a private eligible debit and mask stale references across visibility changes', () => fixture(async (db, upgrade) => {
  const { today, nearby, far_away: farAway } = await reviewedFixture(db);
  await asUser(db, a);
  const first = await matchingPlan(db, today, 'Insurance');
  const second = await matchingPlan(db, today, 'Membership');
  const due = await matchingPlan(db, today, 'Family paid item', shared);
  const unlinked = await matchingPlan(db, today, 'Unlinked item', null);
  assert.deepEqual(await matchCandidates(db, due.id, today), []);
  assert.deepEqual(await matchCandidates(db, unlinked.id, today), []);
  assert.deepEqual(await matchCandidates(db, first.id, farAway), []);
  await db.query('update transactions set date = $2 where id = $1', [privatePayment, farAway]);
  assert.deepEqual(await matchCandidates(db, first.id, today), []);
  await db.query('update transactions set date = $2, is_pending = true where id = $1', [privatePayment, nearby]);
  assert.deepEqual(await matchCandidates(db, first.id, today), []);
  await db.query('update transactions set is_pending = false, is_hidden = true where id = $1', [privatePayment]);
  assert.deepEqual(await matchCandidates(db, first.id, today), []);
  await db.query('update transactions set is_hidden = false where id = $1', [privatePayment]);

  const [old] = await matchCandidates(db, first.id, today);
  const [alternative] = await matchCandidates(db, second.id, today);
  await saveMatch(db, old, false, uuid(430));
  await assert.rejects(saveMatch(db, alternative, false, uuid(431)), { code: '23505' });
  for (const identity of [b, outside]) {
    await asUser(db, identity);
    assert.deepEqual(await listMatches(db), []);
    assert.deepEqual(await matchCandidates(db, first.id, today), []);
    await assert.rejects(db.query('select * from reviewed_bill_payment_matches'), { code: '42501' });
    await assert.rejects(saveMatch(db, old, false, uuid(430)), { code: identity === b ? '40001' : '42501' });
  }
  await asUser(db, a);
  await db.query("update accounts set visibility = 'family' where id = $1", [privateAccount]);
  await upgrade();
  await asUser(db, a);
  assert.deepEqual(await listMatches(db), []);
  await db.query("update accounts set visibility = 'private' where id = $1", [privateAccount]);
  assert.deepEqual(await listMatches(db), []);
  await assert.rejects(saveMatch(db, old, false, uuid(430)), { code: '40001' });
  const [replacement] = await matchCandidates(db, second.id, today);
  const moved = await saveMatch(db, replacement, false, uuid(432));
  assert.equal(moved.bill_id, second.id);

  await db.query("update transactions set description = 'Corrected payee' where id = $1", [privatePayment]);
  assert.deepEqual(await listMatches(db), []);
  await assert.rejects(saveMatch(db, replacement, false, uuid(432)), { code: '40001' });
  const [updated] = await matchCandidates(db, first.id, today);
  assert.notDeepEqual(updated.payment_revision, replacement.payment_revision);
  await saveMatch(db, updated, false, uuid(433));
  await db.query('delete from transactions where id = $1', [privatePayment]);
  assert.deepEqual(await listMatches(db), []);
  await assert.rejects(saveMatch(db, updated, false, uuid(433)), { code: '40001' });
}, { startBeforeFamilyHold: true }));

test('the ignore limit leaves room to remove the last match and restores its reminder', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  await asUser(db, a);
  const plan = await matchingPlan(db, today, 'Ignore limit', privateAccount, 'once');
  await db.query(`with ignored as (
    insert into transactions (household_id, account_id, date, amount_cents, description)
    select $1, $2, $3, -1, 'Previously ignored debit' from generate_series(1, 19) returning id
  )
  insert into recurring_bill_occurrences (bill_id, nominal_date, status, ignored_payment_ids)
  select $4, $3, 'expected', array_agg(id) from ignored`, [household, privateAccount, today, plan.id]);
  const [candidate] = await matchCandidates(db, plan.id, today);
  assert.equal(candidate.payment_id, privatePayment);
  const confirm = async ({ plan_revision, occurrence_revision }) => (await db.query(
    'select * from confirm_bill_reminder_candidates($1)',
    [JSON.stringify([{ plan_id: plan.id, nominal_date: today, due_date: today, reporting_date: today, plan_revision, occurrence_revision }])],
  )).rows;
  assert.equal((await confirm(candidate)).length, 1);
  const saved = await saveMatch(db, candidate, false, uuid(820));
  assert.deepEqual(await confirm(saved), []);
  const removed = await saveMatch(db, saved, true, uuid(821));
  assert.equal((await confirm(removed)).length, 1);
  assert.deepEqual(await listMatches(db), []);
  assert.deepEqual((await db.query('select cardinality(ignored_payment_ids) as ignored from recurring_bill_occurrences where bill_id=$1',
    [plan.id])).rows, [{ ignored: 20 }]);

  const extra = uuid(822);
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description)
    values ($1, $2, $3, $4, -1500, 'Extra debit')`, [extra, household, privateAccount, today]);
  assert.deepEqual(await matchCandidates(db, plan.id, today), []);
  await db.exec('reset role');
  const proof = await internalMatchProof(db, plan.id, today, extra);
  assert.equal(proof.payment_id, extra);
  await asUser(db, a);
  await assert.rejects(saveMatch(db, proof, false, uuid(823)), { code: '22023' });
  assert.equal((await confirm(removed)).length, 1);
  assert.deepEqual(await listMatches(db), []);
}));

test('a weekly debit cannot be taken from the adjacent date it already explains', () => fixture(async (db) => {
  const { today, nearby } = await reviewedFixture(db);
  await asUser(db, a);
  const plan = await matchingPlan(db, nearby, 'Private sample');
  assert.deepEqual(await matchCandidates(db, plan.id, today), []);
  const [correct] = await matchCandidates(db, plan.id, nearby);
  assert.equal(correct.payment_id, privatePayment);

  // Obtain the otherwise valid evidence as the fixture owner. The save must
  // repeat the adjacent-date check even if a client submits a matching proof.
  await db.exec('reset role');
  const adjacent = await internalMatchProof(db, plan.id, today, privatePayment);
  assert.equal(adjacent.payment_id, privatePayment);
  await asUser(db, a);
  await assert.rejects(saveMatch(db, adjacent, false, uuid(434)), { code: '23505' });
  assert.deepEqual(await listMatches(db), []);
  assert.equal((await saveMatch(db, correct, false, uuid(435))).nominal_date, nearby);
}));

test('overlapping moved dates on one schedule can still be resolved by an explicit match', () => fixture(async (db) => {
  const { today, nearby } = await reviewedFixture(db);
  await asUser(db, a);
  const plan = await matchingPlan(db, nearby, 'Private sample');
  await db.query('update transactions set date = $2 where id = $1', [privatePayment, today]);
  await db.query(`insert into recurring_bill_occurrences (bill_id, nominal_date, moved_date)
    values ($1, $2, $3::date - 1)`, [plan.id, nearby, today]);
  assert.equal((await matchCandidates(db, plan.id, nearby))[0].payment_id, privatePayment);
  const [candidate] = await matchCandidates(db, plan.id, today);
  assert.equal(candidate.payment_id, privatePayment);
  assert.equal((await saveMatch(db, candidate, false, uuid(436))).nominal_date, today);
  assert.deepEqual(await matchCandidates(db, plan.id, nearby), []);
}));

test('an adjacent date with its own reviewed payment leaves a separate debit available', () => fixture(async (db) => {
  const { today, nearby } = await reviewedFixture(db);
  await asUser(db, a);
  const plan = await matchingPlan(db, nearby, 'Private sample');
  const secondDebit = uuid(437);
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description)
    values ($1, $2, $3, $4, -1500, 'Private sample')`, [secondDebit, household, privateAccount, nearby]);

  assert.deepEqual(await matchCandidates(db, plan.id, today), []);
  const prior = (await matchCandidates(db, plan.id, nearby)).find((candidate) => candidate.payment_id === privatePayment);
  await saveMatch(db, prior, false, uuid(438));
  const [chosen] = await matchCandidates(db, plan.id, today);
  assert.equal(chosen.payment_id, secondDebit);
  await saveMatch(db, chosen, false, uuid(439));
  assert.deepEqual((await listMatches(db)).map(({ nominal_date, payment_id }) => [nominal_date, payment_id]),
    [[nearby, privatePayment], [today, secondDebit]]);
}));

test('a reviewed source remains payee evidence for a renamed bill’s next debit', () => fixture(async (db) => {
  const { today, nearby } = await reviewedFixture(db);
  await asUser(db, a);
  const renamed = await matchingPlan(db, nearby, 'Apartment Internet');
  const unrelated = await matchingPlan(db, today, 'Club Dues', privateAccount, 'once');
  await db.query('update recurring_bill_plans set source_payment_id = $2, evidence_ids = array[$2::uuid] where id = $1',
    [renamed.id, privatePayment]);
  const next = uuid(850);
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description)
    values ($1, $2, $3, $4, -1500, 'Private sample')`, [next, household, privateAccount, today]);
  assert.equal((await matchCandidates(db, unrelated.id, today)).length, 0);

  const source = (await matchCandidates(db, renamed.id, nearby)).find(({ payment_id }) => payment_id === privatePayment);
  assert.ok(source);
  assert.equal((await saveMatch(db, source, false, uuid(851))).payment_id, privatePayment);
  assert.deepEqual((await matchCandidates(db, renamed.id, today)).map(({ payment_id }) => payment_id), [next]);
  assert.equal((await matchCandidates(db, unrelated.id, today)).length, 0);

  await db.exec('reset role');
  const competing = await internalMatchProof(db, unrelated.id, today, next);
  assert.equal(competing.payment_id, next);
  await asUser(db, a);
  await assert.rejects(saveMatch(db, competing, false, uuid(852)), { code: '23505' });
}));

test('changing a manual subscription to a detected source permanently retires its reviewed payment', () => fixture(async (db) => {
  const { today, far_away: farAway } = await reviewedFixture(db);
  await asUser(db, a);
  const subscription = await matchingPlan(db, today, 'Streaming service', privateAccount, 'monthly', 'subscription');
  const [candidate] = await matchCandidates(db, subscription.id, today);
  const request = uuid(853);
  assert.equal((await saveMatch(db, candidate, false, request)).payment_id, privatePayment);

  const detected = uuid(854);
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description)
    values ($1, $2, $3, $4, -1500, 'Streaming service')`, [detected, household, privateAccount, farAway]);
  await db.query('update recurring_bill_plans set source_payment_id = $2, evidence_ids = array[$2::uuid] where id = $1',
    [subscription.id, detected]);
  assert.equal((await listMatches(db)).length, 0);
  await db.query("update recurring_bill_plans set source_payment_id = null, evidence_ids = '{}' where id = $1", [subscription.id]);
  assert.equal((await listMatches(db)).length, 0);
  await assert.rejects(saveMatch(db, candidate, false, request), { code: '40001' });

  const [fresh] = await matchCandidates(db, subscription.id, today);
  assert.equal((await saveMatch(db, fresh, false, uuid(855))).payment_id, privatePayment);
}));

test('another schedule’s evidence takes precedence, and a moved subscription uses its original price', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  await asUser(db, a);
  const first = await matchingPlan(db, today, 'Manually chosen');
  const automatic = await matchingPlan(db, today, 'Private sample');
  await db.query('update transactions set date = $2 where id=$1', [privatePayment, today]);
  assert.deepEqual(await matchCandidates(db, first.id, today), []);
  assert.equal((await matchCandidates(db, automatic.id, today))[0].payment_id, privatePayment);

  const subscription = await matchingPlan(db, '2024-01-31', 'Historic subscription', privateAccount, 'monthly', 'subscription');
  await db.query("update recurring_bill_plans set month_anchor_day=31, amount_cents=2200 where id=$1", [subscription.id]);
  await db.query("insert into recurring_bill_occurrences (bill_id,nominal_date,moved_date) values ($1,'2024-02-29','2024-03-02')", [subscription.id]);
  await db.query("update transactions set date='2024-03-08' where id=$1", [privatePayment]);
  assert.deepEqual(await matchCandidates(db, subscription.id, '2024-03-02'), []);
  const [candidate] = await matchCandidates(db, subscription.id, '2024-02-29');
  assert.equal(candidate.amount_cents, 1500);
  assert.ok(candidate.occurrence_revision);
  assert.equal((await saveMatch(db, candidate, false, uuid(440))).payment_id, privatePayment);
  await db.query('update recurring_bill_plans set amount_cents=2500 where id=$1', [subscription.id]);
  assert.equal((await listMatches(db))[0].amount_cents, 1500);
  await db.query("update recurring_bill_plans set cadence='weekly' where id=$1", [subscription.id]);
  assert.deepEqual(await listMatches(db), []);
  await db.query("update recurring_bill_plans set cadence='monthly',month_anchor_day=31 where id=$1", [subscription.id]);
  assert.deepEqual(await listMatches(db), []);
}));

test('automatic claims include saved payees after renaming and keep genuinely different debits available', () => fixture(async (db) => {
  const { today, nearby, next_due: nextDue } = await reviewedFixture(db);
  await asUser(db, a);
  const original = await matchingPlan(db, today, 'Renamed schedule');
  const candidate = await matchingPlan(db, today, 'Another schedule', privateAccount, 'once');
  const source = uuid(826);
  const evidence = uuid(827);
  const cancellationPayee = uuid(828);
  const otherPayment = uuid(829);
  await db.query(`insert into transactions (id, household_id, account_id, date, amount_cents, description) values
    ($1, $5, $6, $7::date - 7, -1500, 'Private sample'), ($2, $5, $6, $7::date - 7, -1500, 'Alternate payee'),
    ($3, $5, $6, $8, -1500, 'Recorded payee'), ($4, $5, $6, $8, -1500, 'Distinct charge')`,
    [source, evidence, cancellationPayee, otherPayment, household, privateAccount, nearby, today]);
  await db.query('update transactions set date = $2 where id = $1', [privatePayment, today]);
  await db.query(`update recurring_bill_plans set source_payment_id = $2, evidence_ids = array[$2::uuid, $3::uuid] where id = $1`,
    [original.id, source, evidence]);
  assert.ok(!(await matchCandidates(db, candidate.id, today)).some((item) => item.payment_id === privatePayment));

  await db.query(`update recurring_bill_plans set classification = 'subscription',
    cancellation_effective_date = $2, cancellation_payee_key = 'recorded payee' where id = $1`, [original.id, nextDue]);
  await db.query("update transactions set description = 'Alternate payee' where id = $1", [privatePayment]);
  assert.deepEqual((await matchCandidates(db, candidate.id, today)).map(({ payment_id }) => payment_id), [otherPayment]);

  await db.exec('reset role');
  const proof = await internalMatchProof(db, candidate.id, today, privatePayment);
  assert.equal(proof.payment_id, privatePayment);
  await asUser(db, a);
  await assert.rejects(saveMatch(db, proof, false, uuid(830)), { code: '23505' });
  const [unclaimed] = await matchCandidates(db, candidate.id, today);
  assert.equal((await saveMatch(db, unclaimed, false, uuid(831))).payment_id, otherPayment);
}));

test('a cancellation retires a match for a nominal date at the cutoff even when moved earlier', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  await asUser(db, a);
  const { rows: [{ tomorrow }] } = await db.query('select ($1::date + 1)::text as tomorrow', [today]);
  const plan = await matchingPlan(db, tomorrow, 'Moved renewal', privateAccount, 'monthly', 'subscription');
  await db.query(`insert into recurring_bill_occurrences (bill_id, nominal_date, moved_date)
    values ($1, $2, $3)`, [plan.id, tomorrow, today]);
  const [candidate] = await matchCandidates(db, plan.id, tomorrow);
  assert.equal(candidate.payment_id, privatePayment);
  const confirm = async (planRevision) => (await db.query('select * from confirm_bill_reminder_candidates($1)', [
    JSON.stringify([{
      plan_id: plan.id, nominal_date: tomorrow, due_date: today, reporting_date: today,
      plan_revision: planRevision, occurrence_revision: candidate.occurrence_revision,
    }]),
  ])).rows;
  assert.equal((await confirm(candidate.plan_revision)).length, 1);
  const saved = await saveMatch(db, candidate, false, uuid(824));
  assert.deepEqual(await confirm(saved.plan_revision), []);

  const { rows: [{ updated_at: canceledRevision }] } = await db.query(
    'update recurring_bill_plans set cancellation_effective_date = $2 where id = $1 returning updated_at::text',
    [plan.id, tomorrow],
  );
  assert.deepEqual(await listMatches(db), []);
  assert.deepEqual(await matchCandidates(db, plan.id, tomorrow), []);
  assert.deepEqual(await confirm(canceledRevision), []);
  await assert.rejects(saveMatch(db, candidate, false, uuid(824)), { code: '40001' });
  await assert.rejects(saveMatch(db, saved, true, uuid(825)), { code: '40001' });

  const { rows: [{ updated_at: resumedRevision }] } = await db.query(
    'update recurring_bill_plans set cancellation_effective_date = null where id = $1 returning updated_at::text', [plan.id],
  );
  assert.deepEqual(await listMatches(db), []);
  assert.equal((await matchCandidates(db, plan.id, tomorrow))[0].payment_id, privatePayment);
  assert.equal((await confirm(resumedRevision)).length, 1);
  await assert.rejects(saveMatch(db, candidate, false, uuid(824)), { code: '40001' });
}));

test('reviewed matching verifies permissions, locks its evidence, and masks an expired membership', () => fixture(async (db) => {
  const { today } = await reviewedFixture(db);
  for (const name of ['list_reviewed_bill_payment_candidates(uuid,uuid,date,integer)', 'read_reviewed_bill_payment_matches(uuid)',
    'save_reviewed_bill_payment_match(uuid,uuid,date,timestamptz,timestamptz,uuid,timestamptz,text,boolean,uuid)',
    'confirm_bill_reminder_candidates(jsonb)']) {
    const grants = await db.query(`select has_function_privilege('authenticated',$1,'EXECUTE') as authenticated,
      has_function_privilege('anon',$1,'EXECUTE') as anon, has_function_privilege('service_role',$1,'EXECUTE') as service_role`,
    [`public.${name}`]);
    assert.deepEqual(grants.rows, [{ authenticated: true, anon: false, service_role: false }]);
  }

  await asUser(db, a);
  const plan = await matchingPlan(db, today, 'Enrollment');
  const [candidate] = await matchCandidates(db, plan.id, today);
  const session = uuid(451);
  await db.exec('reset role');
  await db.query("insert into auth.mfa_factors(user_id,status) values ($1,'verified')", [a]);
  await db.query("insert into auth.sessions(id,user_id,aal) values ($1,$2,'aal2')", [session, a]);
  await asUser(db, a);
  assert.deepEqual(await matchCandidates(db, plan.id, today), []);
  assert.deepEqual(await listMatches(db), []);
  await assert.rejects(saveMatch(db, candidate, false, uuid(452)), { code: '42501' });
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ aal: 'aal2', session_id: session })]);
  await db.transaction(async (tx) => {
    await saveMatch(tx, candidate, false, uuid(452));
    const locks = await tx.query(`select count(distinct relation)::int as count from pg_locks
      where pid = pg_backend_pid() and mode = 'RowShareLock' and granted
      and relation in ('public.profiles'::regclass, 'public.households'::regclass, 'public.household_members'::regclass,
        'public.recurring_bill_plans'::regclass, 'public.accounts'::regclass, 'public.transactions'::regclass)`);
    assert.deepEqual(locks.rows, [{ count: 6 }]);
  });
  await db.exec('reset role');
  await db.query('update household_members set membership_token = gen_random_uuid() where household_id = $1 and user_id = $2', [household, a]);
  await asUser(db, a);
  assert.deepEqual(await listMatches(db), []);
  await assert.rejects(saveMatch(db, candidate, false, uuid(452)), { code: '40001' });
  const [fresh] = await matchCandidates(db, plan.id, today);
  assert.notEqual(fresh.review_token, candidate.review_token);
  assert.equal((await saveMatch(db, fresh, false, uuid(453))).payment_id, privatePayment);
}));

test('bill plans and occurrence marks remain private to an individual and household', () => fixture(async (db) => {
  await asUser(db, a);
  const billId = await insertPlan(db);
  await db.query(`
    insert into recurring_bill_occurrences (bill_id, nominal_date, status)
    values ($1, '2026-12-26', 'paid')
  `, [billId]);
  assert.equal((await db.query('select status from recurring_bill_occurrences')).rows[0].status, 'paid');
  await asUser(db, b);
  assert.deepEqual((await db.query('select * from recurring_bill_plans')).rows, []);
  assert.deepEqual((await db.query('select * from recurring_bill_occurrences')).rows, []);
  assert.deepEqual((await db.query('update recurring_bill_plans set state = \'hidden\' returning id')).rows, []);
  await assert.rejects(db.query(`
    insert into recurring_bill_occurrences (bill_id, nominal_date, status)
    values ($1, '2027-12-26', 'skipped')
  `, [billId]), /row-level security/);
  await assert.rejects(insertPlan(db, { userId: a }), /row-level security/);

  await asUser(db, outside);
  assert.deepEqual((await db.query('select * from recurring_bill_plans')).rows, []);
  await assert.rejects(insertPlan(db, { userId: outside }), /row-level security/);
}));

test('payment links obey account visibility and cannot attach other ledger evidence', () => fixture(async (db) => {
  await asUser(db, b);
  await assert.rejects(insertPlan(db, { userId: b, accountId: privateAccount }), /row-level security/);
  await assert.rejects(insertPlan(db, { userId: b, accountId: shared, evidence: privatePayment }), /payment is no longer available/);
  const id = await insertPlan(db, { userId: b, accountId: shared, evidence: posted });
  assert.equal((await db.query('select id from recurring_bill_plans')).rows[0].id, id);
  await asUser(db, a);
  await db.query("update accounts set visibility = 'private' where id = $1", [shared]);
  await asUser(db, b);
  assert.deepEqual((await db.query('select * from recurring_bill_plans')).rows, []);
}));

test('a bill locks its account before taking payment locks and rechecks changed evidence', () => fixture(async (db) => {
  const triggers = await db.query(`
    select tgname, tgenabled, tgtype::int as kind, has_function_privilege('authenticated', tgfoid, 'execute') as direct
    from pg_trigger where tgrelid = 'public.recurring_bill_plans'::regclass
      and tgname in ('recurring_bill_account_guard', 'recurring_bill_plan_evidence') order by tgname
  `);
  // BEFORE ROW on INSERT and UPDATE, in execution order.
  assert.deepEqual(triggers.rows, [
    { tgname: 'recurring_bill_account_guard', tgenabled: 'O', kind: 23, direct: false },
    { tgname: 'recurring_bill_plan_evidence', tgenabled: 'O', kind: 23, direct: false },
  ]);
  await asUser(db, b);
  const manual = await insertPlan(db, { userId: b });
  const attach = (account, payment) => db.query(`
    update recurring_bill_plans set account_id=$2, source_payment_id=$3, evidence_ids=array[$3::uuid]
    where id=$1 returning id`, [manual, account, payment]);
  await assert.rejects(attach(privateAccount, privatePayment), { code: '23514' });
  assert.deepEqual((await attach(shared, posted)).rows, [{ id: manual }]);
  await db.exec('reset role');
  await db.query('update transactions set deleted_at=now() where id=$1', [posted]);
  await asUser(db, b);
  // Keeping a historical anchor on a rename remains valid.
  assert.equal((await db.query(`update recurring_bill_plans set name='Renamed', evidence_ids=evidence_ids
    where id=$1 returning id`, [manual])).rows[0].id, manual);
  await assert.rejects(attach(shared, privatePayment), { code: '23514' });
}));

test('exact duplicates are rejected and stopping tracking removes only its planning marks', () => fixture(async (db) => {
  await asUser(db, a);
  await insertPlan(db);
  await assert.rejects(insertPlan(db, { name: 'manual insurance' }), /recurring_bill_plans_unique_manual/);
  const billId = await insertPlan(db, { accountId: shared, evidence: posted, name: 'Tracked pattern' });
  await assert.rejects(insertPlan(db, { accountId: shared, evidence: posted, name: 'Duplicated pattern' }), /recurring_bill_plans_unique_source/);
  await db.query(`
    insert into recurring_bill_occurrences (bill_id, nominal_date, moved_date, status)
    values ($1, '2026-12-26', '2026-12-28', 'skipped')
  `, [billId]);
  await db.query('delete from recurring_bill_plans where id = $1', [billId]);
  assert.deepEqual((await db.query('select * from recurring_bill_occurrences')).rows, []);
  assert.equal((await db.query('select id from transactions where id = $1', [posted])).rows[0].id, posted);
}));

test('a committed manual bill survives a lost insert response without duplicating or changing the saved schedule', () => fixture(async (db) => {
  const id = uuid(10);
  const scope = { userId: a, householdId: household };
  const input = { name: 'Internet', amount_cents: 2000, currency: 'USD', cadence: 'monthly', anchor_date: '2026-12-24',
    state: 'tracked', account_id: null, source_payment_id: null, evidence_ids: [] };
  const changed = { ...input, amount_cents: 3000, anchor_date: '2026-12-27' };
  let loseResponse = true;
  let failRead = false;
  const client = createClient('https://mintea.example.test', 'local-fixture', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      const { pathname, searchParams } = new URL(url);
      assert.equal(pathname, '/rest/v1/recurring_bill_plans');
      if (init.method === 'POST') {
        const body = JSON.parse(init.body);
        assert.ok(body.id);
        try {
          await db.query('insert into recurring_bill_plans select * from jsonb_populate_record(null::recurring_bill_plans, $1)',
            [JSON.stringify({ ...body, classification: 'bill', review_renewal: false,
              subscription_price_history: [], created_at: '2026-12-24', updated_at: '2026-12-24' })]);
        } catch (error) {
          return Response.json({ code: error.code, message: error.message }, { status: 409 });
        }
        if (loseResponse) {
          loseResponse = false;
          throw new TypeError('Response lost after commit');
        }
        return new Response(null, { status: 201 });
      }
      assert.equal(init.method, 'GET');
      assert.deepEqual([...searchParams.keys()].sort(), ['household_id', 'id', 'select', 'user_id']);
      if (failRead) return Response.json({ code: 'unavailable', message: 'Read unavailable' }, { status: 400 });
      const filters = ['id', 'household_id', 'user_id'].map((field) => {
        const value = searchParams.get(field);
        assert.match(value, /^eq\./);
        return value.slice(3);
      });
      const { rows } = await db.query('select * from recurring_bill_plans where id=$1 and household_id=$2 and user_id=$3', filters);
      return Response.json(rows);
    } },
  });
  const save = (draft, creationId = id) => saveBillPlan(client, scope, draft, undefined, undefined, creationId);
  const check = (creationId = id, planScope = scope) => fetchBillPlan(client, planScope, creationId);
  await asUser(db, a);
  await assert.rejects(save(input), /Could not save the bill/);
  failRead = true;
  await assert.rejects(check(), /Could not check the latest bill schedule/);
  failRead = false;
  assert.equal(await check(id, { ...scope, householdId: outsiderHouse }), null);
  assert.equal(await check(id, { ...scope, userId: b }), null);
  await asUser(db, b);
  assert.equal(await check(), null);
  await asUser(db, a);
  const saved = await check();
  assert.equal(saved.amount_cents, input.amount_cents);
  assert.match(saved.anchor_date, /^2026-12-24/);
  await assert.rejects(save(changed), /This bill is already tracked/);
  assert.deepEqual((await db.query('select id, amount_cents, anchor_date::text from recurring_bill_plans')).rows,
    [{ id, amount_cents: 2000, anchor_date: '2026-12-24' }]);

  const missing = uuid(11);
  assert.equal(await check(missing), null);
  await save(changed, missing);
  const retried = await check(missing);
  assert.equal(retried.amount_cents, changed.amount_cents);
  assert.match(retried.anchor_date, /^2026-12-27/);
}));

test('a lost cancellation PATCH leaves one stored date readable only in its owner scope', () => fixture(async (db) => {
  const original = await matchingPlan(db, '2026-12-26', 'Fixture subscription', null, 'monthly', 'subscription');
  await asUser(db, a);
  const { revision } = (await db.query('select updated_at::text as revision from recurring_bill_plans where id = $1', [original.id])).rows[0];
  const scope = { userId: a, householdId: household };
  const date = '2027-01-15';
  const methods = [];
  const signal = new AbortController().signal;
  const client = createClient('https://mintea.example.test', 'local-fixture', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (address, init) => {
      const url = new URL(address);
      assert.equal(url.pathname, '/rest/v1/recurring_bill_plans');
      const filter = (column) => url.searchParams.get(column).slice(3);
      assert.equal(filter('id'), original.id);
      assert.equal(filter('user_id'), a);
      assert.equal(filter('household_id'), household);
      const keys = [filter('id'), filter('user_id'), filter('household_id')];
      const filterSql = 'id = $1 and user_id = $2 and household_id = $3';
      methods.push(init.method);
      if (init.method === 'PATCH') {
        assert.equal(filter('state'), 'tracked');
        assert.equal(filter('classification'), 'subscription');
        const { cancellation_effective_date } = JSON.parse(init.body);
        const row = await db.query(`update recurring_bill_plans set cancellation_effective_date = $4 where ${filterSql}
          and updated_at = $5 and state = 'tracked' and classification = 'subscription' returning id`,
        [...keys, cancellation_effective_date, filter('updated_at')]);
        assert.deepEqual(row.rows, [{ id: original.id }]);
        throw new TypeError('Synthetic response lost after commit');
      }
      assert.equal(init.method, 'GET');
      const result = await db.query(`select id, cancellation_effective_date::text from recurring_bill_plans where ${filterSql}`, keys);
      return Response.json(result.rows);
    } },
  });

  await assert.rejects(updateSubscriptionReview(client, scope, original.id, revision, { cancellation_effective_date: date }, signal),
    /Could not save the subscription update/);
  assert.deepEqual(await fetchBillPlan(client, scope, original.id, signal), { id: original.id, cancellation_effective_date: date });
  await asUser(db, b);
  assert.equal(await fetchBillPlan(client, scope, original.id, signal), null);
  assert.deepEqual(methods, ['PATCH', 'GET', 'GET']);
}));

test('a reviewed final charge checks the live cancellation and replays only the exact saved request', () => fixture(async (db) => {
  await reviewedFixture(db);
  const original = await matchingPlan(db, '2026-12-26', 'Fixture subscription', null, 'monthly', 'subscription');
  const cancellationDate = '2027-01-15';
  const setCancellation = async (date) => (await db.query(`update recurring_bill_plans set cancellation_effective_date = $2
    where id = $1 returning updated_at::text as revision`, [original.id, date])).rows[0].revision;
  await asUser(db, a);
  const revision = await setCancellation(cancellationDate);
  const review = { billId: original.id, cancellationDate, revision };
  const input = { name: 'Fixture final charge', amount_cents: 1400, currency: 'USD', cadence: 'once', anchor_date: '2027-01-21',
    state: 'tracked', classification: 'bill', account_id: shared, source_payment_id: null, evidence_ids: [] };
  const requestId = uuid(2201);
  const read = () => db.query('select id, amount_cents, cadence, anchor_date::text from recurring_bill_plans where id <> $1', [original.id]);
  const rpc = 'public.save_reviewed_final_bill_charge';
  const request = (target = review, draft = input, id = requestId, home = household) => db.query(
    `select ${rpc}($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as id`,
    [home, id, target.billId, target.revision, target.cancellationDate, draft.name, draft.amount_cents,
      draft.currency, draft.anchor_date, draft.account_id]);
  const originalTransactions = (await db.query('select id, amount_cents from transactions order by id')).rows;

  await asUser(db, b);
  await assert.rejects(request(), { code: '40001' });
  await asUser(db, a);
  await assert.rejects(request(review, input, requestId, outsiderHouse), { code: '42501' });
  await assert.rejects(request(review, { ...input, anchor_date: '2027-01-14' }), { code: '22023' });
  await assert.rejects(db.query('select * from public.reviewed_final_bill_charge_requests'), { code: '42501' });
  await setCancellation(null);
  await assert.rejects(request(), { code: '40001' });
  await setCancellation('2027-01-16');
  await assert.rejects(request(), { code: '40001' });
  const verified = { ...review, revision: await setCancellation(cancellationDate) };
  await assert.rejects(request(), { code: '40001' });
  assert.deepEqual((await read()).rows, []);

  let dropReply = true;
  const client = createClient('https://mintea.example.test', 'local-fixture', {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
    global: { fetch: async (url, init) => {
      assert.equal(new URL(url).pathname, '/rest/v1/rpc/save_reviewed_final_bill_charge');
      assert.equal(init.method, 'POST');
      const body = JSON.parse(init.body);
      const boundReview = { billId: body.p_subscription_id, cancellationDate: body.p_cancellation_date, revision: body.p_plan_revision };
      const draft = { name: body.p_name, amount_cents: body.p_amount_cents, currency: body.p_currency,
        anchor_date: body.p_due_date, account_id: body.p_account_id };
      try {
        const result = await request(boundReview, draft, body.p_request_id, body.p_household_id);
        if (dropReply) {
          dropReply = false;
          throw new TypeError('Response lost after commit');
        }
        return Response.json(result.rows[0].id);
      } catch (error) {
        if (error instanceof TypeError) throw error;
        return Response.json({ code: error.code, message: error.message }, { status: 409 });
      }
    } },
  });
  const save = (draft = input, target = verified, id = requestId) => saveReviewedFinalBillCharge(client,
    { userId: a, householdId: household }, target, draft, id);
  await assert.rejects(save(), /Could not confirm the final charge/);
  assert.deepEqual((await read()).rows, [{ id: requestId, amount_cents: 1400, cadence: 'once', anchor_date: input.anchor_date }]);
  await save();
  await assert.rejects(save({ ...input, amount_cents: 1600 }), /cancellation or final charge changed/);
  await assert.rejects(save({ ...input, anchor_date: '2027-01-22' }, verified, uuid(2202)), /matching bill already exists/);
  await setCancellation(null);
  await save();
  await assert.rejects(save(input, review), /cancellation or final charge changed/);
  assert.equal((await read()).rows.length, 1);
  assert.deepEqual((await db.query('select id, amount_cents from transactions order by id')).rows, originalTransactions);
  assert.deepEqual((await db.query('select * from recurring_bill_occurrences')).rows, []);
}));

test('one cancellation has one final bill at a time and removing it retires the original request', () => fixture(async (db) => {
  await reviewedFixture(db);
  const source = await matchingPlan(db, '2026-12-26', 'Fictional service', privateAccount, 'monthly', 'subscription');
  const cancellationDate = '2027-01-10';
  await asUser(db, a);
  const revise = async (date) => (await db.query(`update recurring_bill_plans set cancellation_effective_date = $2
    where id = $1 returning updated_at::text`, [source.id, date])).rows[0].updated_at;
  const revision = await revise(cancellationDate);
  const request = (id) => db.query('select public.save_reviewed_final_bill_charge($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as id',
    [household, id, source.id, revision, cancellationDate, 'Confirmed final charge', 1200, 'USD', '2027-01-12', null]);
  const first = uuid(2210);
  const second = uuid(2211);
  const results = await Promise.allSettled([request(first), request(second)]);
  assert.deepEqual(results.map(({ status }) => status), ['fulfilled', 'rejected']);
  assert.equal(results[1].reason.code, '23505');
  await db.query('delete from recurring_bill_plans where id = $1', [first]);
  await assert.rejects(request(first), { code: '40001' });
  assert.equal((await request(second)).rows[0].id, second);

  await db.exec('reset role');
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [a]);
  await asUser(db, a);
  await assert.rejects(request(second), { code: '42501' });
  await db.exec('reset role');
  const [grants] = (await db.query(`select has_function_privilege('authenticated', $1, 'execute') as reader,
    has_function_privilege('anon', $1, 'execute') as anon, has_function_privilege('service_role', $1, 'execute') as worker`,
  ['public.save_reviewed_final_bill_charge(uuid,uuid,uuid,timestamptz,date,text,bigint,text,date,uuid)'])).rows;
  assert.deepEqual(grants, { reader: true, anon: false, worker: false });
}));

test('a legacy final charge keeps its details on upgrade and can be corrected or deleted', () => {
  const chargeId = uuid(2224);
  const cutoff = '2027-01-10';
  return fixture(async (db) => {
    await asUser(db, a);
    const read = async () => (await db.query(`select name, cadence, classification, cancellation_effective_date::text,
      anchor_date::text, final_charge_on_or_after::text
      from recurring_bill_plans where id = $1`, [chargeId])).rows[0];
    assert.deepEqual(await read(), { name: 'Legacy charge', cadence: 'monthly', classification: 'subscription',
      cancellation_effective_date: '2027-01-12', anchor_date: '2027-01-09', final_charge_on_or_after: cutoff });
    await db.query("update recurring_bill_plans set name = 'Renamed legacy charge' where id = $1", [chargeId]);
    await assert.rejects(db.query("update recurring_bill_plans set cadence = 'once', classification = 'bill' where id = $1",
      [chargeId]), { code: '23514' });
    await db.query("update recurring_bill_plans set cadence = 'once', classification = 'bill', anchor_date = $2 where id = $1",
      [chargeId, cutoff]);
    assert.deepEqual(await read(), { name: 'Renamed legacy charge', cadence: 'once', classification: 'bill',
      cancellation_effective_date: null, anchor_date: cutoff, final_charge_on_or_after: cutoff });
    await db.query('delete from recurring_bill_plans where id = $1', [chargeId]);
    const { rows: [receipt] } = await db.query('select public.check_reviewed_final_bill_charge_request($1, $2) as status',
      [household, chargeId]);
    assert.equal(receipt.status, 'deleted');
  }, { beforeFinalChargeMigration: async (db) => {
    await reviewedFixture(db);
    const source = await matchingPlan(db, '2026-12-26', 'Legacy subscription', privateAccount, 'monthly', 'subscription');
    await asUser(db, a);
    const { rows: [plan] } = await db.query('update recurring_bill_plans set cancellation_effective_date = $2 where id = $1 returning updated_at::text',
      [source.id, cutoff]);
    await db.query('select public.save_reviewed_final_bill_charge($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)',
      [household, chargeId, source.id, plan.updated_at, cutoff, 'Legacy charge', 1200, 'USD', cutoff, null]);
    await db.query(`update recurring_bill_plans set cadence = 'monthly', classification = 'subscription',
      cancellation_effective_date = '2027-01-12', anchor_date = '2027-01-09' where id = $1`, [chargeId]);
  } });
});

test('a final charge lookup returns only the surviving bill for the current reviewed cancellation', () => fixture(async (db, upgrade) => {
  await reviewedFixture(db);
  const paymentAccount = uuid(2220);
  await db.query("insert into accounts (id, household_id, owner_user_id, visibility, name) values ($1,$2,$3,'family','Final charge account')",
    [paymentAccount, household, b]);
  const source = await matchingPlan(db, '2026-12-26', 'Fictional service', privateAccount, 'monthly', 'subscription');
  const date = '2027-01-10';
  const chargeId = uuid(2221);
  await asUser(db, a);

  const revise = async (cancellationDate) => (await db.query(`update recurring_bill_plans set cancellation_effective_date = $2
    where id = $1 returning updated_at::text`, [source.id, cancellationDate])).rows[0].updated_at;
  let revision = await revise(date);
  const lookup = async (currentRevision = revision, cancellationDate = date, home = household) => (await db.query(`
    select public.read_reviewed_final_bill_charge($1,$2,$3,$4) as id`, [home, source.id, currentRevision, cancellationDate])).rows[0].id;
  const recover = async (id = chargeId, home = household) => (await db.query(
    'select public.check_reviewed_final_bill_charge_request($1,$2) as status', [home, id])).rows[0].status;
  assert.equal(await lookup(), null);
  assert.equal(await recover(), 'missing');
  await assert.rejects(recover(null), { code: '22023' });
  await assert.rejects(recover(chargeId, null), { code: '22023' });
  await assert.rejects(lookup('infinity'), { code: '22023' });

  const write = (id) => db.query(`select public.save_reviewed_final_bill_charge($1,$2,$3,$4,$5,$6,$7,$8,$9,$10) as id`,
    [household, id, source.id, revision, date, 'Fixture final charge', 1200, 'USD', '2027-01-12', paymentAccount]);
  assert.equal((await write(chargeId)).rows[0].id, chargeId);
  assert.equal(await recover(), 'saved');
  await assert.rejects(recover(chargeId, outsiderHouse), { code: '42501' });
  assert.equal(await lookup(), chargeId);

  // This receipt lost and regained visibility before new sharing was held.
  await asUser(db, b);
  await db.query("update accounts set visibility = 'private' where id = $1", [paymentAccount]);
  await asUser(db, a);
  await assert.rejects(lookup(), { code: '40001' });
  assert.deepEqual((await db.query('select id from recurring_bill_plans where id = $1', [chargeId])).rows, []);
  await assert.rejects(recover(), { code: '40001' });
  await asUser(db, b);
  await db.query("update accounts set visibility = 'family' where id = $1", [paymentAccount]);
  await upgrade();
  await asUser(db, a);
  assert.equal(await recover(), 'saved');
  const { rows: [editedBill] } = await db.query(`update recurring_bill_plans
    set name = 'Renamed final charge', account_id = $2, anchor_date = $3, amount_cents = 1300
    where id = $1 returning final_charge_on_or_after::text, anchor_date::text, name, account_id, amount_cents`,
  [chargeId, privateAccount, date]);
  assert.deepEqual(editedBill, { final_charge_on_or_after: date, anchor_date: date, name: 'Renamed final charge',
    account_id: privateAccount, amount_cents: 1300 });
  await assert.rejects(db.query(`insert into recurring_bill_plans
    (user_id, household_id, name, amount_cents, currency, cadence, anchor_date, final_charge_on_or_after)
    values ($1, $2, 'Forged cutoff', 1500, 'USD', 'once', $3, $3)`, [a, household, date]), { code: '23514' });
  for (const edit of ["cadence = 'monthly'", "cadence = 'monthly', classification = 'subscription'",
    "anchor_date = '2027-01-09'", 'final_charge_on_or_after = null', "final_charge_on_or_after = '2027-01-09'"]) {
    await assert.rejects(db.query(`update recurring_bill_plans set ${edit} where id = $1`, [chargeId]), { code: '23514' });
  }
  const move = (movedDate) => db.query(`insert into recurring_bill_occurrences (bill_id, nominal_date, moved_date)
    values ($1, $2, $3) on conflict (bill_id, nominal_date) do update set moved_date = excluded.moved_date`,
  [chargeId, date, movedDate]);
  await assert.rejects(move('2027-01-09'), { code: '23514' });
  await move('2027-01-11');
  await assert.rejects(move('2027-01-09'), { code: '23514' });
  await db.query('delete from recurring_bill_occurrences where bill_id = $1', [chargeId]);
  await db.query('update recurring_bill_plans set account_id = $2 where id = $1', [chargeId, paymentAccount]);
  assert.equal(await lookup(), chargeId);
  await assert.rejects(db.query('select bill_id from public.reviewed_final_bill_charge_requests'), { code: '42501' });

  await assert.rejects(lookup(source.updated_at), { code: '40001' });
  await assert.rejects(lookup(revision, '2027-01-11'), { code: '40001' });
  await assert.rejects(lookup(revision, date, outsiderHouse), { code: '42501' });
  const changedRevision = await revise('2027-01-11');
  await assert.rejects(lookup(), { code: '40001' });
  assert.equal(await lookup(changedRevision, '2027-01-11'), null);
  assert.equal(await recover(), 'saved', 'The saved bill remains independent of later cancellation changes.');
  revision = await revise(date);
  assert.equal(await lookup(), chargeId);

  await asUser(db, b);
  await assert.rejects(lookup(), { code: '40001' });
  assert.equal(await recover(), 'missing', 'Another member cannot discover a private receipt.');
  await asUser(db, outside);
  await assert.rejects(lookup(), { code: '42501' });
  await assert.rejects(recover(), { code: '42501' });

  const setHidden = async (account, hidden) => {
    await db.exec('reset role');
    await db.query('update accounts set is_hidden = $2 where id = $1', [account, hidden]);
    await asUser(db, a);
  };
  for (const account of [privateAccount, paymentAccount]) {
    await setHidden(account, true);
    await assert.rejects(lookup(), { code: '40001' });
    if (account === paymentAccount) await assert.rejects(recover(), { code: '40001' });
    else assert.equal(await recover(), 'saved');
    await setHidden(account, false);
    assert.equal(await lookup(), chargeId);
  }
  await db.exec('reset role');
  const { rows: [membership] } = await db.query('select membership_token from household_members where household_id = $1 and user_id = $2', [household, a]);
  const setToken = (token) => db.query('update household_members set membership_token = $3 where household_id = $1 and user_id = $2',
    [household, a, token]);
  await setToken(uuid(2223));
  await asUser(db, a);
  await assert.rejects(lookup(), { code: '40001' });
  await assert.rejects(recover(), { code: '40001' });
  await db.exec('reset role');
  await setToken(membership.membership_token);
  await asUser(db, a);
  assert.equal(await lookup(), chargeId);

  await db.query("update recurring_bill_plans set state = 'hidden' where id = $1", [chargeId]);
  await assert.rejects(lookup(), { code: '40001' });
  await assert.rejects(recover(), { code: '40001' });
  await db.query('delete from recurring_bill_plans where id = $1', [chargeId]);
  assert.equal(await lookup(), null);
  assert.equal(await recover(), 'deleted');
  const replacement = uuid(2222);
  assert.equal((await write(replacement)).rows[0].id, replacement);
  assert.equal(await lookup(), replacement);
  assert.equal(await recover(), 'deleted');
  assert.equal(await recover(replacement), 'saved');

  await db.exec('reset role');
  for (const rpc of ['public.read_reviewed_final_bill_charge(uuid,uuid,timestamptz,date)',
    'public.check_reviewed_final_bill_charge_request(uuid,uuid)']) {
    const [grants] = (await db.query(`select has_function_privilege('authenticated', $1, 'execute') as reader,
      has_function_privilege('anon', $1, 'execute') as anon, has_function_privilege('service_role', $1, 'execute') as worker`,
    [rpc])).rows;
    assert.deepEqual(grants, { reader: true, anon: false, worker: false });
  }
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [a]);
  await asUser(db, a);
  await assert.rejects(lookup(), { code: '42501' });
  await assert.rejects(recover(replacement), { code: '42501' });
  await assert.rejects(recover(), { code: '42501' });
}, { startBeforeFamilyHold: true }));

test('month anchors remain explicit across corrections and the reminders server uses the saved date rule', () => fixture(async (db) => {
  await db.query('insert into profiles (id, household_id) values ($1, $2)', [a, household]);
  await db.query("insert into notification_preferences(user_id, notification_kind, in_app_enabled) values ($1, 'bill-due', true)", [a]);
  await asUser(db, a);
  const insert = async (day) => (await db.query(`
    insert into recurring_bill_plans (user_id, household_id, name, amount_cents, currency, cadence, anchor_date, month_anchor_day)
    values ($1, $2, 'Month test', 1500, 'USD', 'monthly', '2027-02-28', $3)
    returning id, month_anchor_day`, [a, household, day])).rows[0];
  const legacy = await insert(null);
  const explicit = await insert(31);
  assert.equal(legacy.month_anchor_day, null);
  assert.equal(explicit.month_anchor_day, 31);
  await assert.rejects(insert(28), /recurring_bill_plans_unique_manual/);
  await assert.rejects(insert(32), /recurring_bill_month_anchor_valid/);
  assert.equal((await db.query('update recurring_bill_plans set amount_cents = 1677 where id = $1 returning month_anchor_day',
    [explicit.id])).rows[0].month_anchor_day, 31);

  async function candidates() {
    const { rows } = await db.query(`
      select plan.id as plan_id, mark.nominal_date::text, mark.moved_date::text as due_date,
        plan.updated_at::text as plan_revision, mark.updated_at::text as occurrence_revision
      from recurring_bill_plans plan join recurring_bill_occurrences mark on mark.bill_id = plan.id
      where plan.id in ($1, $2)`, [legacy.id, explicit.id]);
    return (await db.query(`select plan_id, nominal_date::text from confirm_bill_reminder_candidates($1)
      order by plan_id, nominal_date`, [JSON.stringify(rows)])).rows;
  }
  await db.query(`
    insert into recurring_bill_occurrences(bill_id, nominal_date, moved_date)
    select plan_id, nominal, (now() at time zone (select timezone from households where id = $3))::date + 1
    from (values ($1::uuid), ($2::uuid)) plans(plan_id)
    cross join (values (date '2027-03-28'), (date '2027-03-31'), (date '2028-02-29')) days(nominal)`,
  [legacy.id, explicit.id, household]);
  assert.deepEqual(new Set((await candidates()).map(({ plan_id, nominal_date }) => `${plan_id}:${nominal_date}`)), new Set([
    `${legacy.id}:2027-03-28`, `${explicit.id}:2027-03-31`, `${explicit.id}:2028-02-29`,
  ]));
  await db.query(`update recurring_bill_plans set classification = 'subscription',
    cancellation_effective_date = (now() at time zone (select timezone from households where id = $2))::date + 1
    where id = $1`, [explicit.id, household]);
  assert.deepEqual(await candidates(), [{ plan_id: legacy.id, nominal_date: '2027-03-28' }]);
  assert.equal((await db.query("update recurring_bill_plans set cadence = 'weekly' where id = $1 returning month_anchor_day",
    [explicit.id])).rows[0].month_anchor_day, null);
}));

test('subscription review and confirmed cancellation stay private and never write ledger rows', () => fixture(async (db) => {
  await asUser(db, a);
  const trial = (await db.query(`
    insert into recurring_bill_plans (user_id, household_id, name, amount_cents, currency,
      cadence, anchor_date, classification, review_renewal)
    values ($1, $2, 'First paid month', 999, 'USD', 'monthly', '2027-01-01', 'subscription', true)
    returning id, review_renewal, reviewed_renewal_date
  `, [a, household])).rows[0];
  assert.equal(trial.review_renewal, true);
  assert.equal(trial.reviewed_renewal_date, null);
  assert.equal((await db.query('select count(*)::int as count from transactions')).rows[0].count, 2);
  await asUser(db, b);
  assert.deepEqual((await db.query('select id from recurring_bill_plans where id = $1', [trial.id])).rows, []);
  await asUser(db, a);
  const id = await insertPlan(db, { accountId: shared, evidence: posted, name: 'Streaming subscription' });
  await assert.rejects(db.query(
    "update recurring_bill_plans set cancellation_effective_date = '2026-12-26' where id = $1",
    [id],
  ), /subscription_review_scope/);
  await db.query(`
    update recurring_bill_plans set classification = 'subscription', review_renewal = true,
      reviewed_renewal_date = '2026-12-26', cancellation_effective_date = '2027-12-26',
      cancellation_payee_key = 'sample-payee' where id = $1
  `, [id]);
  await asUser(db, b);
  assert.deepEqual((await db.query('select id from recurring_bill_plans where id = $1', [id])).rows, []);
  assert.deepEqual((await db.query(
    'update recurring_bill_plans set cancellation_effective_date = null where id = $1 returning id', [id],
  )).rows, []);
  await asUser(db, a);
  await db.query(
    'update recurring_bill_plans set cancellation_effective_date = null, cancellation_payee_key = null where id = $1',
    [id],
  );
  assert.equal((await db.query('select amount_cents from transactions where id = $1', [posted])).rows[0].amount_cents, -1500);
  assert.equal((await db.query('select reviewed_renewal_date::text from recurring_bill_plans where id = $1', [id]))
    .rows[0].reviewed_renewal_date, '2026-12-26');
}));

test('reviewed manual prices keep private nominal boundaries and reject stale or ineligible evidence', () => fixture(async (db) => {
  const first = uuid(501);
  const second = uuid(502);
  const bill = uuid(503);
  const session = uuid(504);
  await db.query('insert into profiles (id, household_id) values ($1, $3), ($2, $3)', [a, b, household]);
  const [{ today }] = (await db.query(`
    select (statement_timestamp() at time zone timezone)::date::text as today from households where id = $1
  `, [household])).rows;
  await db.query(`
    insert into transactions (id, household_id, account_id, date, amount_cents, currency, description)
    values ($1, $3, $4, '2026-04-30', -2000, 'USD', 'Sample  Payee'),
           ($2, $3, $4, '2026-05-30', -2600, 'USD', 'Sample  Payee')
  `, [first, second, household, shared]);
  await asUser(db, a);
  await db.query(`
    insert into recurring_bill_plans (
      id, household_id, user_id, account_id, name, amount_cents, currency, cadence, anchor_date,
      month_anchor_day, classification, subscription_price_history
    ) values ($1, $2, $3, $4, 'Sample payee', 1500, 'USD', 'monthly', '2026-02-28', 31,
      'subscription', '[{"before":"2026-04-30","amount_cents":111}]')
  `, [bill, household, a, shared]);

  const read = async () => (await db.query(`
    select updated_at::text as revision, amount_cents::int as cents, subscription_price_history as history
    from recurring_bill_plans where id = $1
  `, [bill])).rows[0];
  const adopt = async (revision, {
    nominal = '2026-04-30', due = '2026-05-01', charge = first, date = '2026-04-30', amount = 2000,
  } = {}) => (await db.query(`
    select adopt_manual_subscription_price($1,$2,$3,$4,$5,$6,$7,$8,$9) as applied
  `, [household, bill, revision, nominal, due, today, charge, date, amount])).rows[0].applied;

  const initial = await read();
  assert.deepEqual(initial.history, []);
  await db.query(`
    insert into recurring_bill_occurrences (bill_id, nominal_date, moved_date, ignored_payment_ids)
    values ($1, '2026-04-30', '2026-05-01', array[$2::uuid])
  `, [bill, first]);
  assert.equal(await adopt((await read()).revision), false);
  await db.query("update recurring_bill_occurrences set ignored_payment_ids = '{}' where bill_id = $1", [bill]);
  const reviewed = await read();
  assert.equal(await adopt(initial.revision), false);
  assert.equal(await adopt(reviewed.revision, { due: '2026-04-30' }), false);
  assert.equal(await adopt(reviewed.revision, { nominal: '2026-04-28' }), false);
  assert.equal(await adopt(reviewed.revision, { charge: privatePayment }), false);
  await asUser(db, b);
  assert.equal(await read(), undefined);
  assert.equal(await adopt(reviewed.revision), false);

  await db.exec('reset role');
  await db.query("insert into auth.mfa_factors (user_id, status) values ($1, 'verified')", [a]);
  await db.query("insert into auth.sessions (id, user_id, aal) values ($1, $2, 'aal2')", [session, a]);
  await asUser(db, a);
  assert.equal(await read(), undefined);
  assert.equal(await adopt(reviewed.revision), false);
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify({ session_id: session, aal: 'aal2' })]);

  for (const plaidCategory of [
    { primary: 'TRANSFER_IN' },
    { primary: 'TRANSFER_OUT' },
    { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' },
  ]) {
    await db.exec('reset role');
    await db.query('update transactions set plaid_category = $2 where id = $1', [first, JSON.stringify(plaidCategory)]);
    await asUser(db, a);
    assert.equal(await adopt(reviewed.revision), false, JSON.stringify(plaidCategory));
    assert.deepEqual(await read(), reviewed);
  }
  await db.exec('reset role');
  await db.query('update transactions set plaid_category = $2 where id = $1',
    [first, JSON.stringify({ primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CAR_PAYMENT' })]);
  await asUser(db, a);

  assert.equal(await adopt(reviewed.revision), true);
  const adopted = await read();
  assert.notEqual(adopted.revision, reviewed.revision);
  assert.equal(adopted.cents, 2000);
  assert.deepEqual(adopted.history, [{ before: '2026-04-30', amount_cents: 1500 }]);
  assert.equal(await adopt(reviewed.revision), false);

  await db.exec('reset role');
  await db.query('update transactions set amount_cents = -2100 where id = $1', [first]);
  await asUser(db, a);
  assert.equal(await adopt(adopted.revision), false);
  assert.equal(await adopt(adopted.revision, { amount: 2100 }), true);
  assert.deepEqual((await read()).history, adopted.history);
  assert.equal((await read()).cents, 2100);
  assert.equal((await db.query("select amount_cents::int from transactions where id = $1", [first])).rows[0].amount_cents, -2100);

  assert.equal(await adopt((await read()).revision, {
    nominal: '2026-05-31', due: '2026-05-31', charge: second, date: '2026-05-30', amount: 2600,
  }), true);
  assert.deepEqual((await read()).history, [
    { before: '2026-04-30', amount_cents: 1500 },
    { before: '2026-05-31', amount_cents: 2100 },
  ]);
  assert.equal(await adopt((await read()).revision), false);

  await db.query(`
    update recurring_bill_plans set amount_cents = 3000,
      subscription_price_history = '{"reviewed_effective_from":"2026-06-01"}'
    where id = $1
  `, [bill]);
  const legacy = await read();
  assert.deepEqual(legacy.history.at(-1), { before: today, amount_cents: 2600 });
  await db.query("update recurring_bill_plans set amount_cents = 3100, subscription_price_history = '[]' where id = $1", [bill]);
  assert.deepEqual((await read()).history, legacy.history);
  await db.query("update recurring_bill_plans set name = '  SAMPLE payee  ' where id = $1", [bill]);
  assert.deepEqual((await read()).history, legacy.history);
  await db.query("update recurring_bill_plans set name = 'Another payee' where id = $1", [bill]);
  assert.deepEqual((await read()).history, []);
}));

test('a due date and its schedule are reviewed together across tabs, including removal', () => fixture(async (db) => {
  await asUser(db, a);
  const id = await insertPlan(db);
  // Preserve the database precision of revisions across the JS boundary.
  const revision = async () => (await db.query(
    'select updated_at::text as revision from recurring_bill_plans where id = $1', [id],
  )).rows[0].revision;
  const occurrence = async () => (await db.query(
    'select updated_at::text as revision, status from recurring_bill_occurrences where bill_id = $1', [id],
  )).rows[0];
  const mark = async (plan, date, status) => (await db.query(
    "select public.save_reviewed_bill_occurrence($1, $2, '2026-12-26', $3, $4, null, '{}') as saved",
    [id, plan, date, status],
  )).rows[0].saved;
  const remove = async (plan) => (await db.query(
    'delete from recurring_bill_plans where id = $1 and updated_at = $2 returning id', [id, plan],
  )).rows;
  const first = await revision();
  await asUser(db, b);
  assert.equal(await mark(first, null, 'paid'), false);
  await asUser(db, a);
  assert.equal(await mark(first, null, 'paid'), true);
  const paid = await occurrence();
  const second = await revision();
  assert.notEqual(first, second);
  assert.equal(await mark(first, null, 'expected'), false);
  assert.equal(await mark(second, null, 'skipped'), false);
  assert.deepEqual(await remove(first), []);
  assert.equal((await occurrence()).status, 'paid');
  await db.query('update recurring_bill_plans set amount_cents = 1677 where id = $1', [id]);
  assert.equal(await mark(second, paid.revision, 'expected'), false);
  assert.equal(await mark(await revision(), paid.revision, 'skipped'), true);
  const third = await revision();
  assert.equal(await mark(third, paid.revision, 'expected'), false);
  assert.equal(await mark(third, (await occurrence()).revision, 'expected'), true);
  assert.equal(await occurrence(), undefined);
  assert.deepEqual(await remove(third), []);
  const current = await revision();
  assert.equal(await mark(current, null, 'expected'), true);
  assert.equal(await revision(), current);
  assert.deepEqual(await remove(current), [{ id }]);
}));

test('private card statements preserve a reviewed occurrence and match only unique posted transfers', () => fixture(async (db, upgrade) => {
  const card = uuid(20);
  const funding = uuid(21);
  const otherCurrency = uuid(22);
  const debit = uuid(23);
  const credit = uuid(24);
  const extraDebit = uuid(25);
  const extraCredit = uuid(26);
  await db.exec(`
    insert into profiles (id, household_id) values ('${a}', '${household}'), ('${b}', '${household}');
    insert into accounts (id, household_id, owner_user_id, visibility, name, type, is_asset, currency) values
      ('${card}', '${household}', '${a}', 'family', 'Synthetic card', 'credit', false, 'USD'),
      ('${funding}', '${household}', '${a}', 'family', 'Synthetic cash', 'depository', true, 'USD'),
      ('${otherCurrency}', '${household}', '${a}', 'family', 'Other currency', 'depository', true, 'EUR');
    insert into notification_preferences (user_id, notification_kind, in_app_enabled) values ('${b}', 'bill-due', true);
  `);
  const read = async (sql, values = []) => (await db.query(sql, values)).rows;
  const dateClauses = await read(`select
    ((now() at time zone timezone)::date - 10)::text as statement,
    ((now() at time zone timezone)::date - 8)::text as next_statement,
    ((now() at time zone timezone)::date - 2)::text as posted,
    ((now() at time zone timezone)::date + 1)::text as due,
    ((now() at time zone timezone)::date + 3)::text as corrected
    from households where id = $1`, [household]);
  const dates = dateClauses[0];
  const save = async ({
    payment = funding, currency = 'USD', statement = dates.statement, due = dates.due,
    balance = 3200, minimum = 500, planned = null, plan = null, revision = null,
  } = {}) => (await read('select public.save_reviewed_card_statement($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11) as id', [
    household, card, payment, currency, statement, due, balance, minimum, planned, plan, revision,
  ]))[0].id;
  const payments = () => read('select bill_id, payment_id, payment_date::text from read_card_statement_payment_matches($1)', [household]);
  const ledgerCount = async () => Number((await read('select count(*) as count from transactions'))[0].count);
  const snapshot = async (id) => (await read(`
    select plan.id as plan_id, plan.anchor_date::text as nominal_date, plan.updated_at::text as plan_revision,
      occurrence.updated_at::text as occurrence_revision,
      coalesce(occurrence.moved_date, plan.anchor_date)::text as due_date, occurrence.status
    from recurring_bill_plans plan left join recurring_bill_occurrences occurrence on occurrence.bill_id = plan.id
    where plan.id = $1`, [id]))[0];
  const confirm = async (candidate) => read('select plan_id from confirm_bill_reminder_candidates($1)', [JSON.stringify([candidate])]);

  await asUser(db, b);
  const startingLedger = await ledgerCount();
  await assert.rejects(save({ payment: otherCurrency }), /same-currency payment account/);
  await assert.rejects(save({ currency: 'JPY' }), /Review the statement/);
  await assert.rejects(save({ planned: 499 }), /Review the statement/);
  const id = await save();
  assert.equal(await save(), id);
  await assert.rejects(save({ planned: 600 }), /already exists/);
  const before = await snapshot(id);
  assert.equal(before.nominal_date, dates.due);
  assert.deepEqual(await confirm(before), [{ plan_id: id }]);
  assert.equal((await read('select amount_cents::int from recurring_bill_plans where id = $1', [id]))[0].amount_cents, 3200);
  assert.equal(await ledgerCount(), startingLedger);

  await asUser(db, a);
  assert.equal(await snapshot(id), undefined);
  assert.deepEqual(await payments(), []);
  await asUser(db, b);
  assert.deepEqual(await payments(), []);
  await db.exec('reset role');
  await db.query(`
    insert into transactions (id, household_id, account_id, date, amount_cents, description, is_pending) values
      ($1, $5, $6, $8, -3200, 'Synthetic debit', false),
      ($2, $5, $7, $8, 3200, 'Synthetic credit', true),
      ($3, $5, $6, $8, -1500, 'Synthetic partial debit', false),
      ($4, $5, $7, $8, 1500, 'Synthetic partial credit', false)`,
  [debit, credit, extraDebit, extraCredit, household, funding, card, dates.posted]);
  async function pair(debitId, creditId) {
    await db.query('update transactions set transfer_pair_id = case when id = $1 then $2::uuid else $1::uuid end where id in ($1, $2)', [debitId, creditId]);
  }
  await pair(extraDebit, extraCredit);
  await asUser(db, b);
  assert.deepEqual(await payments(), []);
  await db.exec('reset role');
  await assert.rejects(pair(debit, credit), /Transfer pair integrity/);
  await db.query('update transactions set is_pending = false where id = $1', [credit]);
  await assert.rejects(db.query('update transactions set transfer_pair_id = $2 where id = $1', [debit, credit]), /Transfer pair integrity/);
  await asUser(db, b);
  assert.deepEqual(await payments(), []);
  await db.exec('reset role');
  await pair(debit, credit);
  await asUser(db, b);
  const match = [{ bill_id: id, payment_id: debit, payment_date: dates.posted }];
  assert.deepEqual(await payments(), match);
  assert.deepEqual(await confirm(before), []);
  const competing = await save({ statement: dates.next_statement });
  assert.deepEqual(await payments(), []);
  await db.query('delete from recurring_bill_plans where id = $1', [competing]);

  await db.exec('reset role');
  await db.query('update transactions set amount_cents = case when id = $1 then -3200 else 3200 end where id in ($1, $2)', [extraDebit, extraCredit]);
  await pair(extraDebit, extraCredit);
  await asUser(db, b);
  assert.deepEqual(await payments(), []);
  await db.exec('reset role');
  await db.query('update transactions set transfer_pair_id = null, is_hidden = (id = $2) where id in ($1, $2)', [extraDebit, extraCredit]);
  await asUser(db, b);
  assert.deepEqual(await payments(), match);

  const oldRevision = before.plan_revision;
  assert.equal((await read(`
    select save_reviewed_bill_occurrence($1,$2,$3,null,'paid',null,'{}') as marked`,
  [id, oldRevision, dates.due]))[0].marked, true);

  // Re-sharing either account was possible before the hold. Carry the
  // restored statement into the current release for correction and removal.
  for (const account of [card, funding]) {
    await asUser(db, a);
    await db.query("update accounts set visibility = 'private' where id = $1", [account]);
    await asUser(db, b);
    assert.equal(await snapshot(id), undefined);
    assert.deepEqual(await read('select bill_id from recurring_bill_occurrences'), []);
    assert.deepEqual(await payments(), []);
    assert.deepEqual(await confirm(before), []);
    await asUser(db, a);
    await db.query("update accounts set visibility = 'family' where id = $1", [account]);
    await asUser(db, b);
    assert.equal((await snapshot(id)).status, 'paid');
  }
  await upgrade();
  await asUser(db, b);
  await assert.rejects(save({ plan: id, revision: oldRevision }), /This statement changed/);
  const marked = await snapshot(id);
  assert.equal(await save({ plan: id, revision: marked.plan_revision, due: dates.corrected }), id);
  const corrected = await snapshot(id);
  assert.deepEqual([corrected.nominal_date, corrected.due_date, corrected.status], [dates.due, dates.corrected, 'paid']);
  await assert.rejects(save({ plan: id, revision: marked.plan_revision, due: dates.corrected }), /This statement changed/);
  await assert.rejects(db.query("update recurring_bill_plans set amount_cents = 1234 where id = $1", [id]), /Use the statement planner/);
  await assert.rejects(db.query('update recurring_bill_occurrences set moved_date = null where bill_id = $1', [id]), /Use the statement planner/);

  await db.exec('reset role');
  await db.query('update accounts set is_hidden = true where id = $1', [card]);
  await asUser(db, b);
  assert.equal(await snapshot(id), undefined);
  await db.exec('reset role');
  await db.query('update accounts set is_hidden = false where id = $1', [card]);
  await asUser(db, b);
  assert.deepEqual(await payments(), match);

  await db.query('delete from recurring_bill_plans where id = $1', [id]);
  assert.equal(await ledgerCount(), startingLedger + 4);
  assert.deepEqual(await read('select bill_id from recurring_bill_occurrences'), []);
  const next = await save();
  await db.exec('reset role');
  await db.query('delete from accounts where id = $1', [card]);
  assert.equal(await snapshot(next), undefined);
}, { startBeforeFamilyHold: true }));
