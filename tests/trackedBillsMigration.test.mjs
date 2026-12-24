import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { createClient } from '@supabase/supabase-js';

const core = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, next) {
  if (context.parentURL?.startsWith(core) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
    return next(`${specifier}.ts`, context);
  }
  return next(specifier, context);
} });
const { fetchBillPlan, saveBillPlan } = await import(`${core}db/recurring.ts`);
hooks.deregister();

const directory = new URL('../supabase/migrations/', import.meta.url);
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
async function fixture(callback) {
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
    `);
    for (const file of (await readdir(directory)).filter((name) => name.endsWith('.sql')).sort()) {
      let sql = await readFile(new URL(file, directory), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists pgcrypto;\s*/g, '')
          .replace(/create extension if not exists pg_trgm;\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec(`
      alter table auth.users disable trigger on_auth_user_created;
      insert into auth.users (id, email) values
        ('${a}', 'bill-a@example.test'), ('${b}', 'bill-b@example.test'), ('${outside}', 'bill-c@example.test');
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

    await callback(db);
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

test('private card statements preserve a reviewed occurrence and match only unique posted transfers', () => fixture(async (db) => {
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
  await assert.rejects(save({ plan: id, revision: oldRevision }), /This statement changed/);
  const marked = await snapshot(id);
  assert.equal(await save({ plan: id, revision: marked.plan_revision, due: dates.corrected }), id);
  const corrected = await snapshot(id);
  assert.deepEqual([corrected.nominal_date, corrected.due_date, corrected.status], [dates.due, dates.corrected, 'paid']);
  await assert.rejects(save({ plan: id, revision: marked.plan_revision, due: dates.corrected }), /This statement changed/);
  await assert.rejects(db.query("update recurring_bill_plans set amount_cents = 1234 where id = $1", [id]), /Use the statement planner/);
  await assert.rejects(db.query('update recurring_bill_occurrences set moved_date = null where bill_id = $1', [id]), /Use the statement planner/);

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
}));
