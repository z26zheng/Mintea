import { fictionalEnrollment } from '../scripts/local-ledger-enrollment.mjs';
import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { runSavingsOperator } from '../scripts/automated-savings.ts';
import { derive as deriveTransferNotices } from '../scripts/financial-notices/transfers.mjs';
import { createSavingsWorkerHandler } from '../supabase/functions/savings-transfer-worker/handler.ts';
import { runSavingsWorker } from '../supabase/functions/savings-transfer-worker/run.ts';

const alice = '00000000-aaaa-4000-8000-000000000001';
const bob = '00000000-aaaa-4000-8000-000000000002';
const migrations = new URL('../supabase/migrations/', import.meta.url);
const finalReturnMigration = '20261227004500_confirm_final_savings_return_check.sql';
const legacyRecheckMigration = '20261227020000_recheck_legacy_dwolla_returns.sql';

async function withDatabase(run, { beforeMigration } = {}) {
  const db = new PGlite();
  try {
    await db.exec(`
      -- PGlite inherits the host offset. The fixture household and the
      -- synthetic due-date edits below both use UTC reporting days.
      set time zone 'UTC';
      create role anon;
      create role authenticated;
      create role service_role;
      create schema auth;
      create table auth.mfa_factors (user_id uuid not null, status text not null);
      create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
      grant usage on schema auth to anon, authenticated;
      create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb not null default '{}');
      create function auth.uid() returns uuid language sql stable as $$
        select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid
      $$;
      alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    `);
    for (const file of (await readdir(migrations)).filter((name) => name.endsWith('.sql')).sort()) {
      if (beforeMigration && file >= beforeMigration) break;
      let sql = await readFile(new URL(file, migrations), 'utf8');
      if (file === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec(fictionalEnrollment);
    await db.query("insert into auth.users (id, email) values ($1, 'alice@example.com'), ($2, 'bob@example.com')", [alice, bob]);
    const { rows: [profile] } = await db.query('select household_id from profiles where id = $1', [alice]);
    const household = profile.household_id;
    await db.query(`update households set timezone = 'UTC' where id = $1`, [household]);
    await db.query(`insert into household_members (household_id, user_id, role) values ($1, $2, 'member')`, [household, bob]);
    await db.query('update profiles set household_id = $1 where id = $2', [household, bob]);
    await run(db, household);
  } finally {
    await db.close();
  }
}

async function asRole(db, role, viewer, execute) {
  await db.exec(`set request.jwt.claim.sub = '${viewer ?? ''}'; set role ${role};`);
  try {
    return await execute();
  } finally {
    await db.exec('reset role; reset request.jwt.claim.sub;');
  }
}

async function rpc(db, name, ...args) {
  const params = args.map((_, index) => `$${index + 1}`).join(',');
  const { rows: [row] } = await db.query(`select public.${name}(${params}) as result`, args);
  return row.result;
}

async function seedAccount(db, household, name, subtype, owner, available, behavior = 'settle', provider = 'simulator') {
  const { rows: [account] } = await db.query(`
    insert into accounts (household_id, owner_user_id, name, type, subtype, is_manual, visibility, current_balance_cents)
      values ($1, $2, $3, 'depository', $4, true, 'family', 1234) returning id`, [household, owner, name, subtype]);
  if (provider === 'simulator') {
    await db.query(`insert into automated_savings_bindings
        (account_id, household_id, owner_user_id, provider, customer_reference, funding_reference, verified_until)
      values ($1, $2, $3, 'simulator', 'synthetic-customer-' || $3::uuid::text, $1::uuid::text, now() + interval '1 year')`,
    [account.id, household, owner]);
    await db.query('insert into automated_savings_simulator_accounts values ($1, $2, $3)', [account.id, available, behavior]);
  }
  return account.id;
}

async function privateGoal(db, destination, suffix, owner = alice) {
  return asRole(db, 'authenticated', owner, async () => {
    const { rows: [created] } = await db.query(
      `select * from save_savings_goal(null, null, $1, $2, 20000, 200, 100, null)`,
      [`savings-automation-e2e-${suffix}`, `Goal ${suffix}`]);
    if (destination) await rpc(db, 'set_savings_goal_funding', created.id, created.revision, destination);
    const { rows: [goal] } = await db.query('select id, revision from savings_goals where id = $1', [created.id]);
    return goal;
  });
}

async function enableProgram(db, household, provider = 'simulator') {
  await db.query("update households set plaid_environment = 'sandbox' where id = $1", [household]);
  await db.query('insert into automated_savings_programs values ($1, $2, true)', [household, provider]);
  await asRole(db, 'service_role', null, () => rpc(db, 'stage_automated_savings', provider));
}

async function preview(db, household, goal, source, values = {}) {
  const { rows: [dates] } = await db.query(`
    select (today + 1)::text as start_on, (today + 60)::text as end_on
    from (select (statement_timestamp() at time zone timezone)::date as today
          from households where id = $1) as calendar`, [household]);
  return rpc(db, 'preview_automated_savings', household, goal.id, goal.revision, source,
    values.amount ?? 5000, values.reserve ?? 2500, values.cap ?? 12000, values.cadence ?? 'weekly', dates.start_on, dates.end_on);
}

async function activate(db, household, goal, source) {
  const offer = await asRole(db, 'authenticated', alice, () => preview(db, household, goal, source));
  return asRole(db, 'authenticated', alice, () => rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, true));
}

async function setDue(db, ruleId, elapsedDays = 0) {
  await db.query(`
    update automated_savings_rules
      set start_on = current_date - $2::integer, next_due_on = current_date - $2::integer where id = $1`,
  [ruleId, elapsedDays]);
}

function simulator(db, work) {
  const call = (submit) => rpc(db, 'run_automated_savings_simulator', work.intent.id, work.leaseToken, submit);
  return {
    readAvailability: () => rpc(db, 'read_automated_savings_simulator_balance', work.intent.id, work.leaseToken),
    submit: () => call(true),
    lookup: () => call(false),
  };
}

const store = (db) => ({
  stage: (provider) => rpc(db, 'stage_automated_savings', provider),
  claim: (provider) => rpc(db, 'claim_automated_savings', provider),
  authorize: (work, balance) => rpc(db, 'authorize_automated_savings_submission',
    work.intent.id, work.leaseToken, balance?.availableCents ?? null, balance?.observedAt ?? null),
  observe: (work, observation) => rpc(db, 'record_automated_savings_observation',
    work.intent.id, work.leaseToken, observation.state, observation.transferId, observation.requiresReview === true,
    observation.linkedCreditSeen === true),
});

async function work(db, load = (item) => simulator(db, item), provider = 'simulator') {
  return asRole(db, 'service_role', null, () => runSavingsWorker(store(db), provider, load));
}

test('private enrollment requires verified ownership, a bound server preview and explicit consent', async () => {
  await withDatabase(async (db, household) => {
    const source = await seedAccount(db, household, 'Fixture checking', 'checking', alice, 50000);
    const otherSource = await seedAccount(db, household, 'Bob checking', 'checking', bob, 50000);
    const destination = await seedAccount(db, household, 'Fixture savings', 'savings', alice, 1000);
    const goal = await privateGoal(db, destination, 'private');

    const before = await asRole(db, 'authenticated', alice, () => rpc(db, 'read_automated_savings', household, goal.id));
    assert.equal(before.setup, null);
    await enableProgram(db, household);
    await db.query("update households set plaid_environment = 'production' where id = $1", [household]);
    assert.equal((await asRole(db, 'authenticated', alice, () => rpc(db, 'read_automated_savings', household, goal.id))).setup, null);
    await db.query("update households set plaid_environment = 'sandbox' where id = $1", [household]);
    await asRole(db, 'authenticated', bob, async () => {
      await assert.rejects(rpc(db, 'read_automated_savings', household, goal.id), { code: '42501' });
      await assert.rejects(db.query('select * from automated_savings_bindings'), { code: '42501' });
      await assert.rejects(rpc(db, 'claim_automated_savings', 'simulator'), { code: '42501' });
    });
    await asRole(db, 'authenticated', alice, async () => {
      // Simulate a server whose local date differs from the household's
      // regardless of the hour this test runs or the developer's location.
      await db.query(`select set_config('TimeZone',
        case when extract(hour from statement_timestamp() at time zone 'UTC') < 12
             then 'Etc/GMT+12' else 'Pacific/Kiritimati' end, false)`);
      const eligible = await rpc(db, 'read_automated_savings', household, goal.id);
      const { rows: [calendar] } = await db.query(`select current_date::text as server_day,
        (statement_timestamp() at time zone 'UTC')::date::text as household_day,
        ((statement_timestamp() at time zone 'UTC')::date + 1)::text as tomorrow`);
      assert.notEqual(calendar.server_day, calendar.household_day);
      assert.equal(eligible.setup.today, calendar.household_day);
      assert.deepEqual(eligible.setup.sources, [{ id: source, name: 'Fixture checking' }]);
      assert.equal(eligible.setup.destination, 'Fixture savings');
      await assert.rejects(preview(db, household, goal, otherSource), { code: '42501' });
      await assert.rejects(preview(db, household, goal, source, { amount: 100001 }), { code: '22023' });
      await assert.rejects(preview(db, household, goal, source, { reserve: 0 }), { code: '22023' });

      const first = await preview(db, household, goal, source);
      const offer = await preview(db, household, goal, source);
      assert.equal(offer.startOn, calendar.tomorrow);
      assert.equal(offer.scheduledDates[0], calendar.tomorrow);
      assert.equal(offer.maxTransfers, 2);
      assert.equal(offer.maxScheduledCents, 10000);
      assert.equal(offer.scheduledDates.length, 2);
      assert.equal(JSON.stringify(offer).includes('synthetic-customer'), false);
      await assert.rejects(rpc(db, 'activate_automated_savings', household, goal.id, first.id, 1, true), { code: '40001' });
      await assert.rejects(rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, false), { code: '22023' });
      const rule = await rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, true);
      assert.equal(rule.status, 'active');
      assert.deepEqual(await rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, true), rule);
      const paused = await rpc(db, 'change_automated_savings', household, goal.id, rule.id, rule.revision, 'pause');
      assert.equal(paused.status, 'paused');
      await assert.rejects(rpc(db, 'change_automated_savings', household, goal.id, rule.id, rule.revision, 'resume'),
        { code: '40001' });
      const resumed = await rpc(db, 'change_automated_savings', household, goal.id, paused.id, paused.revision, 'resume');
      assert.equal(resumed.status, 'active');
      const revoked = await rpc(db, 'change_automated_savings', household, goal.id, resumed.id, resumed.revision, 'revoke');
      assert.equal(revoked.status, 'revoked');
      assert.equal((await rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, true)).status, 'revoked');
    });

    await db.query("update automated_savings_bindings set verified_until = now() - interval '1 second' where account_id = $1", [source]);
    assert.equal((await asRole(db, 'authenticated', alice, () => rpc(db, 'read_automated_savings', household, goal.id))).setup, null);
    const february = await rpc(db, 'automated_savings_next_date', '2027-01-31', '2027-01-31', 'monthly');
    const march = await rpc(db, 'automated_savings_next_date', '2027-02-28', '2027-01-31', 'monthly');
    assert.equal(february.toISOString().slice(0, 10), '2027-02-28');
    assert.equal(march.toISOString().slice(0, 10), '2027-03-31');
  });
});

test('activation checks review and binding deadlines after the statement begins', async () => {
  await withDatabase(async (db, household) => {
    const source = await seedAccount(db, household, 'Test checking', 'checking', alice, 50000);
    const destination = await seedAccount(db, household, 'Test savings', 'savings', alice, 1000);
    const goal = await privateGoal(db, destination, 'activation-expiry');
    await enableProgram(db, household);
    const review = () => asRole(db, 'authenticated', alice, () => preview(db, household, goal, source));
    const confirm = (offer) => asRole(db, 'authenticated', alice, () =>
      rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, true));
    const confirmAfterDeadline = (offer, deadline) => asRole(db, 'authenticated', alice, () => db.query(`
      with delayed as materialized (
        select pg_sleep_until($4::timestamptz + interval '30 milliseconds')
        where statement_timestamp() < $4::timestamptz
      )
      select public.activate_automated_savings($1, $2, $3, 1, true) from delayed`,
    [household, goal.id, offer.id, deadline]));

    const expiringReview = await review();
    const { rows: [offerDeadline] } = await db.query(`update automated_savings_previews
      set expires_at = clock_timestamp() + interval '1 second' where id = $1 returning expires_at`, [expiringReview.id]);
    await assert.rejects(confirmAfterDeadline(expiringReview, offerDeadline.expires_at),
      { code: '40001', message: /This review expired/ });

    for (const account of [source, destination]) {
      const offer = await review();
      const { rows: [bindingDeadline] } = await db.query(`update automated_savings_bindings
        set verified_until = clock_timestamp() + interval '1 second' where account_id = $1 returning verified_until`, [account]);
      await assert.rejects(confirmAfterDeadline(offer, bindingDeadline.verified_until),
        { code: '40001', message: /Transfer account verification changed/ });
      await db.query(`update automated_savings_bindings
        set verified_until = clock_timestamp() + interval '1 year' where account_id = $1`, [account]);
    }

    await db.exec("set time zone 'Etc/GMT+12'");
    await db.query("update households set timezone = 'Pacific/Kiritimati' where id = $1", [household]);
    const offer = await review();
    const { rows: [days] } = await db.query(`update automated_savings_previews
      set start_on = (clock_timestamp() at time zone timezone)::date where id = $1
      returning (start_on > current_date) as future_in_server_zone`, [offer.id]);
    assert.equal(days.future_in_server_zone, true);
    await assert.rejects(confirm(offer), { code: '40001', message: /The schedule changed/ });

    const { rows: [counts] } = await db.query(`select
      (select count(*)::integer from automated_savings_rules) as rules,
      (select count(*)::integer from automated_savings_rule_events) as events`);
    assert.deepEqual(counts, { rules: 0, events: 0 });
    assert.equal((await confirm(await review())).status, 'active');
  });
});

test('scheduled worker reconciles a lost submission response once and leaves Mintea balances and ledger untouched', async () => {
  await withDatabase(async (db, household) => {
    const source = await seedAccount(db, household, 'Test checking', 'checking', alice, 50000, 'timeout');
    const destination = await seedAccount(db, household, 'Test savings', 'savings', alice, 1000);
    const goal = await privateGoal(db, destination, 'timeout');
    await enableProgram(db, household);
    const rule = await activate(db, household, goal, source);
    await setDue(db, rule.id, 14);

    const initial = await work(db);
    assert.deepEqual(initial, { staged: 3, submitted: 1, reconciled: 0, skipped: 0, uncertain: 1, unsuccessful: 0 });
    const { rows: dates } = await db.query('select status, reason from automated_savings_occurrences order by due_on');
    assert.deepEqual(dates, [
      { status: 'skipped', reason: 'missed-date' }, { status: 'skipped', reason: 'missed-date' },
      { status: 'unknown', reason: null },
    ]);
    assert.equal(await asRole(db, 'service_role', null, () => rpc(db, 'automated_savings_deletion_blocked', alice)), true);
    await assert.rejects(asRole(db, 'authenticated', alice, () => rpc(db, 'delete_savings_goal', goal.id, goal.revision)),
      { code: '55000' });
    await assert.rejects(db.query('update savings_goals set owner_user_id = $1 where id = $2', [bob, goal.id]), { code: '55000' });

    const otherDestination = await seedAccount(db, household, 'Other fixture savings', 'savings', alice, 1000);
    const otherGoal = await privateGoal(db, otherDestination, 'concurrent');
    const other = await activate(db, household, otherGoal, source);
    await setDue(db, other.id);
    assert.deepEqual(await work(db), { staged: 1, submitted: 0, reconciled: 0, skipped: 1, uncertain: 0, unsuccessful: 0 });
    const { rows: [skipped] } = await db.query('select status, reason from automated_savings_occurrences where rule_id = $1', [other.id]);
    assert.deepEqual(skipped, { status: 'skipped', reason: 'another-transfer' });

    await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'change_automated_savings', household, goal.id, rule.id, rule.revision, 'revoke'));
    await db.exec(`
      update automated_savings_occurrences set check_after = now() - interval '1 second' where status = 'unknown';
      update automated_savings_simulator_entries set ready_at = now() - interval '1 second';
    `);
    assert.deepEqual(await work(db), { staged: 0, submitted: 0, reconciled: 1, skipped: 0, uncertain: 0, unsuccessful: 0 });
    assert.deepEqual(await work(db), { staged: 0, submitted: 0, reconciled: 0, skipped: 0, uncertain: 0, unsuccessful: 0 });
    const { rows: [summary] } = await db.query(`
      select count(*)::int as count, max(status) as status from automated_savings_simulator_entries`);
    assert.deepEqual(summary, { count: 1, status: 'settled' });
    const { rows: [balances] } = await db.query(`
      select
        (select available_cents::int from automated_savings_simulator_accounts where account_id = $1) as source,
        (select available_cents::int from automated_savings_simulator_accounts where account_id = $2) as destination,
        (select max(current_balance_cents)::int from accounts where id in ($1, $2)) as ledger_balance,
        (select count(*)::int from transactions) as transactions,
        (select count(*)::int from savings_goal_contributions) as contributions`, [source, destination]);
    assert.deepEqual(balances, { source: 45000, destination: 6000, ledger_balance: 1234, transactions: 0, contributions: 0 });
    assert.equal(await rpc(db, 'automated_savings_deletion_blocked', alice), false);
    await asRole(db, 'authenticated', alice, () => rpc(db, 'delete_savings_goal', goal.id, goal.revision));
    assert.deepEqual((await db.query('select id from automated_savings_rules where id = $1', [rule.id])).rows, []);
  });
});

test('worker enforces reserve, expires a stale availability check and pauses an invalidated mandate', async () => {
  await withDatabase(async (db, household) => {
    const source = await seedAccount(db, household, 'Test checking', 'checking', alice, 7000);
    const destination = await seedAccount(db, household, 'Test savings', 'savings', alice, 1000);
    const goal = await privateGoal(db, destination, 'reserve');
    await enableProgram(db, household);
    const firstRule = await activate(db, household, goal, source);
    await setDue(db, firstRule.id);
    assert.equal((await work(db)).skipped, 1);
    const { rows: [reserve] } = await db.query('select status, reason from automated_savings_occurrences where rule_id = $1', [firstRule.id]);
    assert.deepEqual(reserve, { status: 'skipped', reason: 'reserve' });
    await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'change_automated_savings', household, goal.id, firstRule.id, firstRule.revision, 'revoke'));
    const secondRule = await activate(db, household, goal, source);
    await setDue(db, secondRule.id);
    await work(db, (item) => ({
      ...simulator(db, item),
      readAvailability: async () => ({ availableCents: 50000, observedAt: new Date(Date.now() - 400000).toISOString() }),
    }));
    const { rows: [stale] } = await db.query('select status, reason from automated_savings_occurrences where rule_id = $1', [secondRule.id]);
    assert.deepEqual(stale, { status: 'skipped', reason: 'unverified-balance' });

    await asRole(db, 'authenticated', alice, () => rpc(db, 'set_savings_goal_funding', goal.id, goal.revision, null));
    const { rows: [paused] } = await db.query('select status, reason, committed_cents::int from automated_savings_rules where id = $1', [secondRule.id]);
    assert.deepEqual(paused, { status: 'paused', reason: 'prerequisites', committed_cents: 0 });
    assert.deepEqual((await db.query('select * from automated_savings_simulator_entries')).rows, []);

    await db.query(`update automated_savings_simulator_accounts set available_cents = 20000, behavior = 'return' where account_id = $1`, [source]);
    const returnGoal = await privateGoal(db, destination, 'return');
    const returnedRule = await activate(db, household, returnGoal, source);
    await setDue(db, returnedRule.id);
    assert.equal((await work(db)).submitted, 1);
    await db.exec(`
      update automated_savings_occurrences set check_after = now() - interval '1 second' where status = 'pending';
      update automated_savings_simulator_entries set ready_at = now() - interval '1 second';
    `);
    assert.deepEqual(await work(db), { staged: 0, submitted: 0, reconciled: 1, skipped: 0, uncertain: 0, unsuccessful: 1 });
    const { rows: [returnState] } = await db.query(`
      select work.status, rule.committed_cents::int,
        (select available_cents::int from automated_savings_simulator_accounts where account_id = $2) as source,
        (select available_cents::int from automated_savings_simulator_accounts where account_id = $3) as destination
        from automated_savings_occurrences work join automated_savings_rules rule on rule.id = work.rule_id
        where rule.id = $1`, [returnedRule.id, source, destination]);
    assert.deepEqual(returnState, { status: 'returned', committed_cents: 5000, source: 20000, destination: 1000 });
  });
});

test('the Sandbox operator and worker reconcile a lost Dwolla reply through linked-leg settlement', async () => {
  await withDatabase(async (db, household) => {
    const provider = 'dwolla-sandbox';
    const source = await seedAccount(db, household, 'Checking', 'checking', alice, 0, 'settle', provider);
    const destination = await seedAccount(db, household, 'Savings', 'savings', alice, 0, 'settle', provider);
    await db.query("update households set plaid_environment = 'sandbox' where id = $1", [household]);
    const fixtureId = (n) => `00000000-dddd-4000-8000-${String(n).padStart(12, '0')}`;
    const [customer, attestation, checkingFunding, savingsFunding, wallet, debit, credit] =
      Array.from({ length: 7 }, (_, index) => fixtureId(index + 1));
    const project = 'https://savings-fixture.supabase.co';
    const sandbox = 'https://api-sandbox.dwolla.com';
    const customerPath = `/customers/${customer}`;
    const fundingPath = (id) => `/funding-sources/${id}`;
    const transferPath = (id) => `/transfers/${id}`;
    const balancePath = fundingPath(checkingFunding) + '/balance';
    const link = (path) => ({ href: sandbox + path });
    const bank = (id, type) => ({
      id, type: 'bank', bankAccountType: type, status: 'verified', removed: false,
      channels: ['ach'], fingerprint: `fixture-bank-${type}`,
      _links: { self: link(fundingPath(id)), customer: link(customerPath) },
    });
    const amount = { currency: 'USD', value: '50.00' };
    let correlationId;
    let creditStatus = 'pending';
    let creditUnavailable = false;
    let duplicateCorrelation = false;
    let debitReturnedWithoutCredit = false;
    const transferPosts = [];
    const dwollaCalls = [];
    const debitLeg = () => ({
      id: debit, status: debitReturnedWithoutCredit ? 'failed' : 'processed', correlationId, amount,
      _links: {
        self: link(transferPath(debit)), source: link(fundingPath(checkingFunding)), destination: link(customerPath),
        ...(debitReturnedWithoutCredit ? {} : { 'funded-transfer': link(transferPath(credit)) }),
      },
    });
    const creditLeg = () => ({ id: credit, status: creditStatus, correlationId, amount, _links: {
      self: link(transferPath(credit)), source: link(customerPath), destination: link(fundingPath(savingsFunding)),
      'funding-transfer': link(transferPath(debit)),
    } });

    async function dwolla(url, init) {
      const { origin, pathname, search } = new URL(url);
      assert.equal(origin, sandbox);
      assert.equal(init.redirect, 'error');
      const call = `${init.method ?? 'GET'} ${pathname}${search}`;
      dwollaCalls.push(call);
      if (call === 'POST /token') return Response.json({ access_token: 'fixture-token', token_type: 'Bearer', expires_in: 3600 });
      if (call === 'GET /') return Response.json({ _links: { account: link(`/accounts/${fixtureId(8)}`) } }, {
        headers: { 'Content-Type': 'application/vnd.dwolla.v1.hal+json' },
      });
      if (call === `GET ${customerPath}`) return Response.json({ id: customer, type: 'personal', status: 'verified', _links: { self: link(customerPath) } });
      if (call === `GET ${customerPath}/funding-sources?removed=false`) return Response.json({
        _links: { customer: link(customerPath) },
        _embedded: { 'funding-sources': [bank(checkingFunding, 'checking'), bank(savingsFunding, 'savings'), {
          id: wallet, type: 'balance', status: 'verified', removed: false,
          _links: { customer: link(customerPath), self: link(fundingPath(wallet)) },
        }] },
      });
      if (call === `GET ${balancePath}`) return Response.json({
        _links: { self: link(balancePath), 'funding-source': link(fundingPath(checkingFunding)) },
        available: { currency: 'USD', value: '100.00' }, lastUpdated: new Date(Date.now() - 1000).toISOString(),
      });
      if (call === 'POST /transfers') {
        const body = JSON.parse(init.body);
        correlationId = body.correlationId;
        transferPosts.push({ key: new Headers(init.headers).get('Idempotency-Key'), body });
        throw new Error('Fixture accepted the transfer but dropped the reply');
      }
      assert.ok(correlationId, 'Only accepted transfers can be looked up');
      if (call === `GET ${customerPath}/transfers?correlationId=${correlationId}`) {
        return Response.json({ total: 2, _embedded: { transfers: [debitLeg(), duplicateCorrelation ? debitLeg() : creditLeg()] } });
      }
      if (call === `GET ${transferPath(debit)}`) return Response.json(debitLeg());
      if (call === `GET ${transferPath(debit)}/failure`) return Response.json({ code: 'R03' });
      if (call === `GET ${transferPath(credit)}`) {
        return creditUnavailable ? new Response(null, { status: 503 }) : Response.json(creditLeg());
      }
      throw new Error('Unexpected fixture provider request');
    }

    const settings = {
      SUPABASE_URL: project, SUPABASE_SERVICE_ROLE_KEY: 'fixture-service-key',
      MINTEA_SAVINGS_WORKER_SECRET: 'fixture-worker-secret', MINTEA_DWOLLA_SANDBOX_ENABLED: 'true',
      MINTEA_DWOLLA_SANDBOX_KEY: 'fixture-dwolla-key', MINTEA_DWOLLA_SANDBOX_SECRET: 'fixture-dwolla-secret',
      MINTEA_DWOLLA_SANDBOX_ACCOUNT_ID: fixtureId(8),
    };
    const env = (name) => settings[name];
    const invoke = (name, args) => asRole(db, 'service_role', null, async () => {
      const params = Object.keys(args).map((key, index) => `${key} => $${index + 1}`).join(',');
      // PostgREST exposes scalars as JSON, including the dispatch deadline as an ISO string.
      const { rows: [row] } = await db.query(`select to_json(public.${name}(${params})) as result`, Object.values(args));
      return row.result;
    });
    const worker = createSavingsWorkerHandler({ env, createRpc: () => invoke, request: dwolla, externalTransfersOpen: true });
    const heldWorker = createSavingsWorkerHandler({ env, createRpc: () => invoke, request: dwolla });
    let held = false;
    const operator = (args) => runSavingsOperator(args, { env, request: async (url, init) => {
      if (new URL(url).origin !== project) return dwolla(url, init);
      assert.equal(new Headers(init.headers).get('Authorization'), 'Bearer fixture-service-key');
      if (new URL(url).pathname === '/functions/v1/savings-transfer-worker') return (held ? heldWorker : worker)(new Request(url, init));
      const operation = /^\/rest\/v1\/rpc\/([a-z_]+)$/.exec(new URL(url).pathname);
      assert.ok(operation);
      return Response.json(await invoke(operation[1], JSON.parse(init.body)));
    } });

    const proof = ['--household', household, '--owner', alice, '--customer', customer, '--attestation', attestation];
    const enroll = ['enroll', ...proof, '--checking', source, '--savings', destination,
      '--checking-funding', checkingFunding, '--savings-funding', savingsFunding];
    const pinned = ['--project-origin', project];
    const tick = () => operator(['run', '--provider', provider, ...pinned]);
    const summary = async () => {
      const { rows: [row] } = await db.query(`select work.id, work.status, work.provider_transfer_id,
        work.provider_id_verified, work.credit_leg_seen, rule.committed_cents::int
        from automated_savings_occurrences work join automated_savings_rules rule on work.rule_id = rule.id
        where work.id = $1`, [correlationId]);
      return row;
    };
    const checkAgain = async () => {
      await db.query("update automated_savings_occurrences set check_after = now() - interval '1 second' where id = $1", [correlationId]);
      return tick();
    };

    await assert.rejects(operator([...enroll, '--check']), /current same-owner attestation/);
    assert.deepEqual(dwollaCalls, []);
    assert.equal((await operator(['attest', ...proof, '--confirm-same-owner'])).exitCode, 0);
    assert.deepEqual(await operator([...enroll, '--check']), { exitCode: 0, output: 'Sandbox enrollment verified.' });
    assert.deepEqual((await db.query('select * from automated_savings_bindings')).rows, []);
    assert.equal((await operator(enroll)).exitCode, 0);
    assert.equal((await operator(['check-worker', ...pinned])).exitCode, 0);
    assert.deepEqual((await db.query('select * from automated_savings_worker_health')).rows, []);
    assert.equal((await tick()).exitCode, 0);
    const goal = await privateGoal(db, destination, 'sandbox-lifecycle');
    const rule = await activate(db, household, goal, source);
    await setDue(db, rule.id);

    const attemptStart = dwollaCalls.length;
    const lost = await tick();
    assert.deepEqual(JSON.parse(lost.output), { staged: 1, submitted: 1, reconciled: 0, skipped: 0, uncertain: 1, unsuccessful: 0 });
    assert.equal(lost.exitCode, 2);
    assert.equal(dwollaCalls.slice(attemptStart).filter((call) => call === `GET ${balancePath}`).length, 2);
    assert.deepEqual(await summary(), { id: correlationId, status: 'unknown', provider_transfer_id: null,
      provider_id_verified: false, credit_leg_seen: false, committed_cents: 5000 });
    assert.deepEqual(transferPosts, [{ key: correlationId, body: { correlationId, amount, _links: {
      source: link(fundingPath(checkingFunding)), destination: link(fundingPath(savingsFunding)),
    } } }]);
    const [{ occurrence, status, providerIdVerified }] = JSON.parse((await operator(['review'])).output);
    assert.deepEqual({ occurrence, status, providerIdVerified }, {
      occurrence: correlationId, status: 'unknown', providerIdVerified: false,
    });

    duplicateCorrelation = true;
    assert.equal((await checkAgain()).exitCode, 2);
    assert.equal((await summary()).provider_id_verified, false);
    duplicateCorrelation = false;

    // Move the original synthetic date back to exercise another due date
    // against the same source and mandate while the first debit is unresolved.
    await db.query('update automated_savings_occurrences set due_on = current_date - 7 where id = $1', [correlationId]);
    await setDue(db, rule.id);
    assert.equal(await invoke('stage_automated_savings', { p_provider: provider }), 1);
    const blockedStart = dwollaCalls.length;
    held = true;
    const blocked = await tick();
    assert.deepEqual(JSON.parse(blocked.output), { staged: 0, submitted: 0, reconciled: 0, skipped: 1, uncertain: 0, unsuccessful: 0 });
    assert.equal(dwollaCalls.length, blockedStart);
    assert.deepEqual((await db.query('select status, reason from automated_savings_occurrences where id <> $1',
      [correlationId])).rows, [{ status: 'skipped', reason: 'another-transfer' }]);

    assert.equal((await operator(['revoke', ...proof])).exitCode, 0);
    creditUnavailable = true;
    const pending = await checkAgain();
    assert.equal(pending.exitCode, 0);
    assert.equal(JSON.parse(pending.output).reconciled, 1);
    assert.ok(dwollaCalls.includes(`GET ${customerPath}/transfers?correlationId=${correlationId}`));
    assert.deepEqual(await summary(), { id: correlationId, status: 'pending', provider_transfer_id: debit,
      provider_id_verified: true, credit_leg_seen: true, committed_cents: 5000 });

    // The provider next omits its credit link and reports a debit return.
    // The earlier verified link prevents closing a potentially stranded debit.
    debitReturnedWithoutCredit = true;
    assert.equal((await checkAgain()).exitCode, 3);
    const [conflict] = JSON.parse((await operator(['review'])).output);
    assert.equal(conflict.occurrence, correlationId);
    assert.equal(conflict.requiresReview, true);
    assert.equal((await summary()).status, 'unknown');
    assert.equal(await rpc(db, 'automated_savings_deletion_blocked', alice), true);
    await assert.rejects(operator(['resolve', '--occurrence', correlationId, '--evidence', fixtureId(9),
      '--resolution', 'no-transfer', '--confirm-provider-evidence']), /Could not record provider evidence/);

    // A corrected provider disposition can be rechecked without another debit.
    assert.equal((await operator(['resolve', '--occurrence', correlationId, '--evidence', fixtureId(9),
      '--resolution', 'recheck', '--confirm-provider-evidence'])).exitCode, 0);
    debitReturnedWithoutCredit = false;
    creditUnavailable = false;
    creditStatus = 'processed';
    const settled = await tick();
    assert.equal(settled.exitCode, 0);
    assert.equal(JSON.parse(settled.output).reconciled, 1);
    assert.deepEqual(await summary(), { id: correlationId, status: 'settled', provider_transfer_id: debit,
      provider_id_verified: true, credit_leg_seen: true, committed_cents: 5000 });
    assert.equal(transferPosts.length, 1);
    assert.deepEqual((await db.query('select current_balance_cents::int from accounts where id in ($1, $2)', [source, destination])).rows,
      [{ current_balance_cents: 1234 }, { current_balance_cents: 1234 }]);
    assert.deepEqual((await db.query('select id from transactions')).rows, []);
  });
});

test('sandbox reconciliation preserves settlement during an outage and blocks further debits on confirmed ambiguity', async () => {
  await withDatabase(async (db, household) => {
    const provider = 'dwolla-sandbox';
    const source = await seedAccount(db, household, 'Checking', 'checking', alice, 0, 'settle', provider);
    const destination = await seedAccount(db, household, 'Savings', 'savings', alice, 0, 'settle', provider);
    const otherAccount = await seedAccount(db, household, 'Bob savings', 'savings', bob, 0, 'settle', provider);
    await enableProgram(db, household, provider);
    const customer = '00000000-bbbb-4000-8000-000000000001';
    const attestation = '00000000-bbbb-4000-8000-000000000002';
    const checkingFunding = '00000000-bbbb-4000-8000-000000000003';
    const savingsFunding = '00000000-bbbb-4000-8000-000000000004';
    const proof = [household, alice, customer, attestation];
    const enroll = [household, alice, customer, attestation, source, destination, checkingFunding, savingsFunding];
    const operator = (operation, ...args) => asRole(db, 'service_role', null, () => rpc(db, operation, ...args));
    await assert.rejects(operator('configure_automated_savings_sandbox_enrollment', ...enroll, true), { code: '42501' });
    await assert.rejects(operator('record_automated_savings_customer_attestation', ...proof, false), { code: '22023' });
    await assert.rejects(asRole(db, 'authenticated', alice, () =>
      rpc(db, 'record_automated_savings_customer_attestation', ...proof, true)), { code: '42501' });
    assert.equal(await operator('record_automated_savings_customer_attestation', ...proof, true), true);
    assert.equal(await operator('check_automated_savings_customer_attestation', ...proof), true);
    await assert.rejects(operator('record_automated_savings_customer_attestation', household, bob, customer,
      '00000000-bbbb-4000-8000-000000000005', true), { code: '42501' });
    await assert.rejects(operator('configure_automated_savings_sandbox_enrollment',
      ...proof, source, otherAccount, checkingFunding, savingsFunding, true), { code: '42501' });
    // The ordinary Mintea form creates unclassified depository accounts.
    await db.query('update accounts set subtype = null where id in ($1, $2)', [source, destination]);
    assert.equal(await operator('configure_automated_savings_sandbox_enrollment', ...enroll, false), true);
    assert.deepEqual((await db.query('select * from automated_savings_bindings')).rows, []);
    assert.equal(await operator('configure_automated_savings_sandbox_enrollment', ...enroll, true), true);
    assert.equal(await operator('configure_automated_savings_sandbox_enrollment', ...enroll, true), true);

    const unlinked = await privateGoal(db, null, 'before-link');
    assert.deepEqual((await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'read_automated_savings', household, unlinked.id))).eligibleSavingsNames, ['Savings']);
    const goal = await privateGoal(db, destination, 'external');
    const rule = await activate(db, household, goal, source);
    const { rows: [activation] } = await db.query(`
      select rule.terms_version, event.revision, rule.next_due_on > current_date as future
      from automated_savings_rules rule
      join automated_savings_rule_events event on event.rule_id = rule.id
      where rule.id = $1 and rule.owner_user_id = $2 and rule.household_id = $3 and rule.accepted_at is not null
        and event.action = 'activated' and event.recorded_at = rule.accepted_at`, [rule.id, alice, household]);
    assert.equal(activation.future, true);
    const noticeHistory = [
      { type: 'consent', rule: 1, termsVersion: activation.terms_version },
      { type: 'schedule', rule: 1, revision: activation.revision, occurrence: 1, replaces: null },
    ];
    const noticeKinds = () => deriveTransferNotices(noticeHistory).map(({ kind }) => kind);
    const observeNoticeHistory = async (evidenceId = null) => {
      const { rows: [entry] } = await db.query(`
        select occurrence.status, occurrence.reason, occurrence.authorized_at is not null as authorized,
          occurrence.submit_by is not null as dispatch_reserved, occurrence.provider_id_verified as "verifiedDebit",
          occurrence.credit_leg_seen as "linkedCredit", occurrence.review_required as "reviewRequired",
          evidence.resolution as recovery
        from automated_savings_occurrences occurrence
        left join automated_savings_recovery_evidence evidence
          on evidence.occurrence_id = occurrence.id and evidence.evidence_id = $2::uuid
        where occurrence.rule_id = $1`, [rule.id, evidenceId]);
      const { dispatch_reserved: dispatchReserved, ...snapshot } = entry;
      const observed = { type: 'occurrence', rule: 1, occurrence: 1, ...snapshot };
      if (noticeHistory.length === 2) {
        // The real dispatch reservation precedes the first mutable outcome.
        assert.equal(snapshot.authorized && dispatchReserved, true);
        noticeHistory.push({ ...observed, status: 'submitting', reason: null });
      }
      noticeHistory.push(observed);
    };
    await setDue(db, rule.id);

    let writes = 0;
    let next = { state: 'pending', transferId: 'synthetic-debit', linkedCreditSeen: true };
    let legacyLocator = true;
    const processor = () => ({
      readAvailability: async () => ({ availableCents: 50000, observedAt: new Date().toISOString() }),
      submit: async (_intent, authorizeBy) => {
        assert.ok(Date.parse(authorizeBy) > Date.now());
        assert.ok(Date.parse(authorizeBy) <= Date.now() + 45000);
        writes += 1;
        return { state: 'unknown', transferId: null };
      },
      lookup: async (_intent, transferId, verified) => {
        assert.equal(transferId, legacyLocator ? 'old-location-hint' : 'synthetic-debit');
        assert.equal(verified, !legacyLocator);
        return next;
      },
    });
    const state = async () => {
      const { rows: [entry] } = await db.query(
        `select status, check_after is not null as monitored, review_required, provider_id_verified
          from automated_savings_occurrences where rule_id = $1`, [rule.id]);
      return entry;
    };
    async function checkAgain() {
      await db.query(`update automated_savings_occurrences set check_after = now() - interval '1 second' where rule_id = $1`, [rule.id]);
      assert.equal((await work(db, processor, provider)).reconciled, 1);
    }

    assert.equal((await work(db, processor, provider)).submitted, 1);
    await observeNoticeHistory();
    assert.deepEqual(noticeKinds(), ['transfer_consent_confirmed', 'transfer_debit_scheduled']);
    await db.query(`update automated_savings_occurrences set provider_transfer_id = 'old-location-hint' where rule_id = $1`, [rule.id]);
    await checkAgain();
    legacyLocator = false;
    assert.deepEqual(await state(), { status: 'pending', monitored: true, review_required: false, provider_id_verified: true });
    await observeNoticeHistory();
    assert.equal(noticeKinds().length, 2);
    // A cached debit-only return cannot erase a credit leg already observed.
    next = { state: 'returned', transferId: 'synthetic-debit' };
    await checkAgain();
    const underReview = { status: 'unknown', monitored: false, review_required: true, provider_id_verified: true };
    assert.deepEqual(await state(), underReview);
    await observeNoticeHistory();
    assert.equal(noticeKinds().length, 2);
    const { rows: [linkedReview] } = await db.query('select * from automated_savings_review_queue()');
    const recheckEvidence = '00000000-bbbb-4000-8000-000000000008';
    assert.equal(await operator('record_automated_savings_recovery', linkedReview.occurrence_id, recheckEvidence, 'recheck', true), true);
    await observeNoticeHistory(recheckEvidence);
    next = { state: 'settled', transferId: 'synthetic-debit' };
    await checkAgain();
    const settled = { status: 'settled', monitored: true, review_required: false, provider_id_verified: true };
    assert.deepEqual(await state(), settled);
    await observeNoticeHistory();
    assert.equal(noticeKinds().at(-1), 'transfer_settled');
    const remove = () => asRole(db, 'authenticated', alice, () =>
      rpc(db, 'delete_scoped_savings_goal', alice, household, goal.id, goal.revision));
    await assert.rejects(asRole(db, 'authenticated', bob, () => rpc(db, 'delete_savings_goal', goal.id, goal.revision)),
      { code: '40001' });
    await assert.rejects(remove(), { code: 'MT423', message: /still has return checks/ });
    assert.deepEqual(await state(), settled);
    assert.equal(await operator('revoke_automated_savings_sandbox_enrollment', ...proof), true);
    assert.equal(await operator('check_automated_savings_customer_attestation', ...proof), false);
    const { rows: [enrollment] } = await db.query(`
      select customer.revoked_at is not null as withdrawn
      from automated_savings_verified_customers customer
      join automated_savings_rules rule on rule.customer_reference = customer.customer_reference::text
        and rule.owner_user_id = customer.owner_user_id and rule.household_id = customer.household_id
      where rule.id = $1`, [rule.id]);
    assert.equal(enrollment.withdrawn, true);
    noticeHistory.push({ type: 'withdrawal', rule: 1 });
    const stopped = await asRole(db, 'authenticated', alice, () => rpc(db, 'read_automated_savings', household, goal.id));
    assert.equal(stopped.setup, null);
    assert.equal(stopped.rule.ready, false);
    // Revoking the connector cannot remove the obligation to finish already
    // authorized observations, including after a previously seen settlement.
    next = { state: 'unknown', transferId: null };
    await checkAgain();
    assert.deepEqual(await state(), settled);
    next = { state: 'unknown', transferId: 'synthetic-debit', requiresReview: true };
    await checkAgain();
    assert.deepEqual(await state(), underReview);
    await observeNoticeHistory();
    assert.equal(noticeKinds().at(-1), 'transfer_authorization_withdrawn');
    assert.equal(await rpc(db, 'automated_savings_deletion_blocked', alice), true);
    await assert.rejects(remove(), { code: '55000' });
    const { rows: [reviewItem] } = await db.query('select * from automated_savings_review_queue()');
    const reviewHistory = await asRole(db, 'authenticated', alice, () => rpc(db, 'read_automated_savings', household, goal.id));
    assert.equal(reviewHistory.history[0].requiresReview, true);
    assert.equal(JSON.stringify(reviewHistory).includes('synthetic-debit'), false);
    const evidence = '00000000-bbbb-4000-8000-000000000007';
    // A late, nominally successful read cannot overwrite the known conflict.
    next = { state: 'settled', transferId: 'synthetic-debit' };
    await checkAgain();
    assert.deepEqual(await state(), underReview);
    assert.equal(await operator('record_automated_savings_recovery', reviewItem.occurrence_id, evidence, 'no-transfer', true), false);
    await assert.rejects(operator('record_automated_savings_recovery', reviewItem.occurrence_id, evidence, 'returned', false),
      { code: '22023' });
    await assert.rejects(asRole(db, 'authenticated', alice, () =>
      rpc(db, 'record_automated_savings_recovery', reviewItem.occurrence_id, evidence, 'returned', true)), { code: '42501' });
    assert.equal(await operator('record_automated_savings_recovery', reviewItem.occurrence_id, evidence, 'returned', true), true);
    assert.equal(await operator('record_automated_savings_recovery', reviewItem.occurrence_id, evidence, 'returned', true), true);
    assert.deepEqual(await state(), { status: 'returned', monitored: false, review_required: false, provider_id_verified: true });
    await observeNoticeHistory(evidence);
    assert.deepEqual(noticeKinds(), ['transfer_consent_confirmed', 'transfer_debit_scheduled', 'transfer_settled',
      'transfer_authorization_withdrawn', 'transfer_reversed']);
    assert.equal(await rpc(db, 'automated_savings_deletion_blocked', alice), false);
    assert.equal(writes, 1);
    await assert.rejects(operator('record_automated_savings_customer_attestation', ...proof, true), { code: '40001' });
    const renewal = [household, alice, customer, '00000000-bbbb-4000-8000-000000000006'];
    assert.equal(await operator('record_automated_savings_customer_attestation', ...renewal, true), true);
    assert.equal(await operator('configure_automated_savings_sandbox_enrollment', ...renewal,
      source, destination, checkingFunding, savingsFunding, true), true);
    const reenrolled = await asRole(db, 'authenticated', alice, () => rpc(db, 'read_automated_savings', household, goal.id));
    assert.equal(reenrolled.setup.provider, provider);
    assert.equal(reenrolled.rule.ready, false);
    await remove();
    assert.equal(await state(), undefined);
  });
});

test('the owner sees a revoked schedule’s unresolved transfer outside its first activity page', async () => {
  await withDatabase(async (db, household) => {
    const goal = await privateGoal(db, null, 'unresolved-outside-page');
    const otherGoal = await privateGoal(db, null, 'unresolved-other-goal');
    const source = await seedAccount(db, household, 'Original checking', 'checking', alice, 100_000, undefined, 'dwolla-sandbox');
    const replacement = await seedAccount(db, household, 'Replacement checking', 'checking', alice, 100_000, undefined, 'dwolla-sandbox');
    const { rows: rules } = await db.query(`
      insert into automated_savings_rules (
        id, goal_id, household_id, owner_user_id, timezone, provider, customer_reference, source_id, destination_id,
        source_reference, destination_reference, source_verification_id, destination_verification_id, amount_cents,
        reserve_cents, cap_cents, cadence, start_on, end_on, terms_version, accepted_at, status, changed_at
      ) select gen_random_uuid(), $1::uuid, $2::uuid, $3::uuid, 'UTC', 'dwolla-sandbox', 'synthetic-customer', checking.id,
        gen_random_uuid(), checking.id::text, 'synthetic-destination', gen_random_uuid(), gen_random_uuid(),
        100, 2500, 10000, 'weekly', date '2026-01-01', date '2026-12-31', 1, now(), checking.status, now()
      from (values ($4::uuid, 'revoked'), ($5::uuid, 'active')) checking(id, status)
      returning id, source_id, status`, [goal.id, household, alice, source, replacement]);
    const rule = rules.find(({ status }) => status === 'revoked');
    const { rows: [pending, conflict] } = await db.query(`
      insert into automated_savings_occurrences (
        rule_id, due_on, amount_cents, provider, source_id, status, authorized_at, provider_transfer_id, review_required
      ) values
        ($1, '2026-01-01', 700, 'dwolla-sandbox', $2, 'pending', now(), 'synthetic-pending', false),
        ($1, '2026-01-02', 830, 'dwolla-sandbox', $2, 'unknown', now(), 'synthetic-conflict', true)
      returning id`, [rule.id, rule.source_id]);
    await db.query(`
      insert into automated_savings_occurrences (rule_id, due_on, amount_cents, provider, source_id, status, reason)
      select $1, date '2026-01-02' + n, 100, 'dwolla-sandbox', $2, 'skipped', 'another-transfer'
      from generate_series(1, 21) n`, [rule.id, rule.source_id]);

    const read = (workspace, goalId, ...cursor) => rpc(db, 'read_automated_savings', workspace, goalId, ...cursor);
    await asRole(db, 'authenticated', alice, async () => {
      const first = await read(household, goal.id);
      assert.equal(first.rule.status, 'active');
      assert.equal(first.rule.sourceName, 'Replacement checking');
      assert.equal(first.history.length, 21);
      assert.ok(first.history.every((entry) => entry.status === 'skipped'));
      assert.deepEqual(first.unresolvedTransfer, {
        date: '2026-01-02', amountCents: 830, status: 'unknown', requiresReview: true, sourceName: 'Original checking',
      });
      const cursor = first.history[19];
      const older = await read(household, goal.id, cursor.date, cursor.id);
      assert.equal(Object.hasOwn(older, 'unresolvedTransfer'), false);
      assert.equal(older.history.find((entry) => entry.id === conflict.id)?.requiresReview, true);
      assert.equal((await read(household, otherGoal.id)).unresolvedTransfer, null);
      await assert.rejects(read(alice, goal.id), { code: '42501' });
    });
    await asRole(db, 'authenticated', bob, () => assert.rejects(read(household, goal.id), { code: '42501' }));
    await asRole(db, 'anon', null, () => assert.rejects(read(household, goal.id), { code: '42501' }));
    await asRole(db, 'service_role', null, () => assert.rejects(read(household, goal.id), { code: '42501' }));

    await db.query(`update automated_savings_occurrences set status = 'returned', review_required = false where id = $1`, [conflict.id]);
    const readAttention = async () => (await asRole(db, 'authenticated', alice, () => read(household, goal.id))).unresolvedTransfer;
    const pendingSummary = { date: '2026-01-01', amountCents: 700, status: 'pending', requiresReview: false };
    assert.deepEqual(await readAttention(), { ...pendingSummary, sourceName: 'Original checking' });
    await db.query('update accounts set is_hidden = true where id = $1', [source]);
    assert.deepEqual(await readAttention(), { ...pendingSummary, sourceName: null });
    await db.query('update accounts set is_hidden = false, deleted_at = now() where id = $1', [source]);
    assert.deepEqual(await readAttention(), { ...pendingSummary, sourceName: null });

    const { rows: [otherFamily] } = await db.query("insert into households (name) values ('Unrelated fixture') returning id");
    const outside = await seedAccount(db, otherFamily.id, 'Outside Family checking', 'checking', alice, 100_000, undefined, 'dwolla-sandbox');
    const otherOwner = await seedAccount(db, household, 'Other owner checking', 'checking', bob, 100_000, undefined, 'dwolla-sandbox');
    await asRole(db, 'authenticated', bob, () => db.query("update accounts set visibility = 'private' where id = $1", [otherOwner]));
    for (const inaccessible of [outside, otherOwner]) {
      await db.query('update automated_savings_occurrences set source_id = $2 where id = $1', [pending.id, inaccessible]);
      assert.deepEqual(await readAttention(), { ...pendingSummary, sourceName: null });
    }
    await db.query(`insert into auth.mfa_factors values ($1, 'verified')`, [alice]);
    await asRole(db, 'authenticated', alice, () => assert.rejects(read(household, goal.id), { code: '42501' }));
    const session = '00000000-aaaa-4000-8000-000000000003';
    await db.query(`insert into auth.sessions values ($1, $2, 'aal2')`, [session, alice]);
    await db.query(`select set_config('request.jwt.claims', $1, false)`, [JSON.stringify({ aal: 'aal2', session_id: session })]);
    await db.query(`update automated_savings_occurrences set status = 'settled' where id = $1`, [pending.id]);
    assert.equal((await asRole(db, 'authenticated', alice, () => read(household, goal.id))).unresolvedTransfer, null);
  });
});

async function settledOccurrence(db, goal, owner, household, checkIn, provider = 'dwolla-sandbox') {
  const { rows: [occurrence] } = await db.query(`
    with rule as (
      insert into automated_savings_rules (
        id, goal_id, household_id, owner_user_id, timezone, provider, customer_reference, source_id, destination_id,
        source_reference, destination_reference, source_verification_id, destination_verification_id, amount_cents,
        reserve_cents, cap_cents, cadence, start_on, end_on, terms_version, accepted_at, status, changed_at
      ) values (gen_random_uuid(), $1, $2, $3, 'UTC', $5, 'synthetic-customer', gen_random_uuid(),
        gen_random_uuid(), 'synthetic-source', 'synthetic-destination', gen_random_uuid(), gen_random_uuid(),
        100, 2500, 10000, 'weekly', current_date - 66, current_date, 1, now() - interval '66 days', 'revoked', now())
      returning id, source_id
    )
    insert into automated_savings_occurrences (
      id, rule_id, due_on, amount_cents, provider, source_id, status, authorized_at, provider_transfer_id,
      provider_id_verified, credit_leg_seen, check_after
    ) select gen_random_uuid(), rule.id, current_date - 65, 100, $5, rule.source_id,
      'settled', now() - interval '65 days 1 minute', 'synthetic-debit-' || rule.id, true, true, now() + $4::interval
      from rule returning id, provider_transfer_id`, [goal.id, household, owner, checkIn, provider]);
  return occurrence;
}

test('goal removal waits for a verified final Dwolla return check and full account deletion remains available', async () => {
  await withDatabase(async (db, household) => {
    const provider = 'dwolla-sandbox';
    const goal = await privateGoal(db, null, 'settled-last-check');
    const occurrence = await settledOccurrence(db, goal, alice, household, '-2 minutes');
    const operator = (operation, ...args) => asRole(db, 'service_role', null, () => rpc(db, operation, ...args));
    let claim = await operator('claim_automated_savings', provider);
    assert.equal(claim.kind, 'reconcile');
    assert.equal(claim.checkAvailability, false);
    assert.equal(claim.intent.id, occurrence.id);
    const remove = (owner, draft) => asRole(db, 'authenticated', owner, () =>
      rpc(db, 'delete_savings_goal', draft.id, draft.revision));
    await assert.rejects(remove(alice, goal), { code: 'MT423' });
    assert.equal(await operator('authorize_automated_savings_submission', occurrence.id, claim.leaseToken, 50000,
      new Date().toISOString()), null);
    const observe = (status, transferId) => operator('record_automated_savings_observation', occurrence.id,
      claim.leaseToken, status, transferId, false, false);
    assert.equal(await observe('settled', occurrence.provider_transfer_id), true);
    const { rows: [{ finalCheckDue }] } = await db.query(`
      select check_after = authorized_at + interval '65 days' as "finalCheckDue"
      from automated_savings_occurrences where id = $1`, [occurrence.id]);
    assert.equal(finalCheckDue, true);
    await assert.rejects(remove(alice, goal), { code: 'MT423' });
    claim = await operator('claim_automated_savings', provider);
    const observations = [
      ['unknown', null, '00:05:00'],
      ['pending', occurrence.provider_transfer_id, '00:10:00'],
      ['settled', 'unrelated-debit', '00:20:00'],
    ];
    for (const [status, transferId, delay] of observations) {
      assert.equal(await observe(status, transferId), true);
      const { rows: [saved] } = await db.query(`
        select status, provider_transfer_id, (check_after - updated_at)::text as delay
        from automated_savings_occurrences where id = $1`, [occurrence.id]);
      assert.deepEqual(saved, { status: 'settled', provider_transfer_id: occurrence.provider_transfer_id, delay });
      await assert.rejects(remove(alice, goal), { code: 'MT423' });
      assert.equal(await operator('claim_automated_savings', provider), null);
      await db.query('update automated_savings_occurrences set check_after = clock_timestamp() where id = $1', [occurrence.id]);
      claim = await operator('claim_automated_savings', provider);
      assert.equal(claim.kind, 'reconcile');
      assert.equal(claim.intent.id, occurrence.id);
    }
    assert.equal(await observe('settled', occurrence.provider_transfer_id), true);
    await remove(alice, goal);
    assert.deepEqual((await db.query('select id from automated_savings_occurrences where id = $1', [occurrence.id])).rows, []);

    const otherOwner = '00000000-aaaa-4000-8000-000000000003';
    await db.query("insert into auth.users (id, email) values ($1, 'owner@example.com')", [otherOwner]);
    const { rows: [profile] } = await db.query('select household_id from profiles where id = $1', [otherOwner]);
    const otherGoal = await privateGoal(db, null, 'settled-delete-account', otherOwner);
    const held = await settledOccurrence(db, otherGoal, otherOwner, profile.household_id, '1 day');
    await assert.rejects(remove(otherOwner, otherGoal), { code: 'MT423' });
    const review = await operator('review_account_deletion', otherOwner);
    assert.equal(review.blockedReason, null);
    assert.equal(review.outcome, 'household-deleted');
    assert.deepEqual(await operator('prepare_reviewed_account_deletion', otherOwner, review.reviewRevision),
      { blockedReason: null, itemIds: [] });
    assert.equal((await operator('finish_account_deletion', otherOwner)).outcome, 'household-deleted');
    assert.deepEqual((await db.query('select id from automated_savings_occurrences where id = $1', [held.id])).rows, []);
  });
});

test('legacy Dwolla settlements get one read-only final recheck when the upgrade cannot prove the prior outcome', async () => {
  await withDatabase(async (db, household) => {
    async function seed(suffix, checkIn, provider) {
      const goal = await privateGoal(db, null, suffix);
      return { goal, ...await settledOccurrence(db, goal, alice, household, checkIn, provider) };
    }
    const uncertain = await seed('legacy-inconclusive', '-2 minutes');
    const settled = await seed('legacy-matching', '-1 minute');
    const scheduled = await seed('existing-monitor', '1 day');
    const simulator = await seed('closed-simulator', null, 'simulator');
    const returned = await seed('already-returned', null);
    await db.query(`update automated_savings_occurrences set provider_transfer_id = null, provider_id_verified = false
      where id = $1`, [uncertain.id]);
    await db.query("update automated_savings_occurrences set status = 'returned' where id = $1", [returned.id]);
    const operator = (operation, ...args) => asRole(db, 'service_role', null, () => rpc(db, operation, ...args));
    const snapshot = async () => new Map((await db.query(`
      select work.id, to_jsonb(work) - 'check_after' as state, work.check_after::text as next_check,
        rule.status as rule_status, rule.next_due_on
      from automated_savings_occurrences work join automated_savings_rules rule on rule.id = work.rule_id`
    )).rows.map((row) => [row.id, row]));
    const remove = ({ goal }) => asRole(db, 'authenticated', alice, () =>
      rpc(db, 'delete_savings_goal', goal.id, goal.revision));

    for (const [entry, state, transferId] of [
      [uncertain, 'unknown', null], [settled, 'settled', settled.provider_transfer_id],
    ]) {
      const claim = await operator('claim_automated_savings', 'dwolla-sandbox');
      assert.equal(claim.intent.id, entry.id);
      assert.equal(await operator('record_automated_savings_observation', entry.id,
        claim.leaseToken, state, transferId, false, false), true);
    }
    const before = await snapshot();
    for (const entry of [uncertain, settled, simulator, returned]) {
      assert.equal(before.get(entry.id).next_check, null);
    }

    const remaining = (await readdir(migrations)).sort()
      .filter((file) => file.endsWith('.sql') && file >= finalReturnMigration && file <= legacyRecheckMigration);
    for (const file of remaining) await db.exec(await readFile(new URL(file, migrations), 'utf8'));
    const after = await snapshot();
    for (const entry of [uncertain, settled]) {
      const { next_check, ...preserved } = after.get(entry.id);
      assert.ok(next_check);
      assert.deepEqual({ ...preserved, next_check: null }, before.get(entry.id));
      await assert.rejects(remove(entry), { code: 'MT423' });
    }
    for (const entry of [scheduled, simulator, returned]) {
      assert.deepEqual(after.get(entry.id), before.get(entry.id));
    }

    const lookups = [];
    const reconcile = () => asRole(db, 'service_role', null, () => runSavingsWorker({
      ...store(db), authorize: async () => assert.fail('A final recheck cannot authorize a submission'),
    }, 'dwolla-sandbox', (claim) => {
      assert.equal(claim.kind, 'reconcile');
      assert.equal(claim.checkAvailability, false);
      return {
        readAvailability: async () => assert.fail('A final recheck does not need a balance'),
        submit: async () => assert.fail('A final recheck cannot submit a transfer'),
        lookup: async (intent, transferId, isVerified) => {
          const prior = before.get(intent.id).state;
          assert.equal(isVerified, prior.provider_id_verified);
          assert.equal(transferId, prior.provider_transfer_id);
          const firstUncertain = intent.id === uncertain.id && !lookups.includes(intent.id);
          lookups.push(intent.id);
          return firstUncertain ? { state: 'unknown', transferId: null }
            : { state: 'settled', transferId: transferId ?? 'synthetic-debit-read-by-correlation' };
        },
      };
    }));
    assert.deepEqual(await reconcile(), { staged: 0, submitted: 0, reconciled: 2, skipped: 0, uncertain: 1, unsuccessful: 0 });
    assert.deepEqual(new Set(lookups), new Set([uncertain.id, settled.id]));
    await remove(settled);
    await assert.rejects(remove(uncertain), { code: 'MT423' });
    await db.query('update automated_savings_occurrences set check_after = clock_timestamp() where id = $1', [uncertain.id]);
    assert.equal((await reconcile()).reconciled, 1);
    assert.equal((await snapshot()).get(uncertain.id).state.provider_id_verified, true);
    assert.equal((await reconcile()).reconciled, 0);

    const migrationSql = await readFile(new URL(legacyRecheckMigration, migrations), 'utf8');
    await assert.rejects(db.exec(migrationSql), /Could not verify the previous Mintea backend contract/);
    assert.equal((await reconcile()).reconciled, 0);
    await remove(uncertain);
  }, { beforeMigration: finalReturnMigration });
});

test('the Sandbox recovery operator reads a complete consistent queue beyond the legacy 50-row limit', async () => {
  await withDatabase(async (db, household) => {
    const servicePage = (after = null, snapshot = null) =>
      asRole(db, 'service_role', null, () => rpc(db, 'automated_savings_review_queue_page', after, snapshot));
    const empty = await servicePage();
    assert.deepEqual(empty.rows, []);
    assert.equal(empty.next, null);
    assert.equal(empty.total, 0);
    for (const role of ['anon', 'authenticated']) {
      await assert.rejects(asRole(db, role, alice, () => rpc(db, 'automated_savings_review_queue_page', null, null)),
        { code: '42501' });
    }

    const provider = 'dwolla-sandbox';
    const source = await seedAccount(db, household, 'Queue Checking', 'checking', alice, 0, 'settle', provider);
    const destination = await seedAccount(db, household, 'Queue Savings', 'savings', alice, 0, 'settle', provider);
    const goal = await privateGoal(db, null, 'review-queue');
    const { rows: [rule] } = await db.query(`
      insert into automated_savings_rules (
        id, goal_id, household_id, owner_user_id, timezone, provider, customer_reference, source_id, destination_id,
        source_reference, destination_reference, source_verification_id, destination_verification_id, amount_cents,
        reserve_cents, cap_cents, cadence, start_on, end_on, terms_version, accepted_at, status, changed_at
      ) values (gen_random_uuid(), $1, $2, $3, 'UTC', 'dwolla-sandbox', 'synthetic-private-customer',
        $4, $5, 'synthetic-private-source', 'synthetic-private-destination', gen_random_uuid(), gen_random_uuid(),
        100, 2500, 10000, 'weekly', '2026-01-01', '2026-12-31', 1, now(), 'revoked', now())
      returning id`, [goal.id, household, alice, source, destination]);
    await db.query(`
      insert into automated_savings_occurrences (
        id, rule_id, due_on, amount_cents, provider, source_id, status, authorized_at,
        provider_transfer_id, provider_id_verified, review_required, check_after
      ) select ('87650000-0000-4000-8000-' || lpad(n::text, 12, '0'))::uuid, $1, date '2026-01-01' + n, 100,
        case when n = 127 then 'simulator' else 'dwolla-sandbox' end, $2,
        case when n = 126 then 'settled' when n <= 56 then 'unknown'
          when n % 3 = 0 then 'submitting' else 'pending' end,
        case when n % 7 <> 0 then timestamp with time zone '2026-01-02 03:04:05+00' end,
        'synthetic-private-provider-' || n::text, n % 2 = 0, n <= 56,
        case when n > 56 then timestamp with time zone '2026-02-10 01:00:00+00' end
      from generate_series(1, 127) n`, [rule.id, source]);
    const { rows: ordered } = await db.query(`
      select id from automated_savings_occurrences
      where provider = 'dwolla-sandbox' and status in ('submitting','pending','unknown')
      order by review_required desc, authorized_at, id`);
    const first = await servicePage();
    assert.deepEqual(Object.keys(first.rows[0]).sort(), ['due_on', 'next_check_at', 'occurrence_id',
      'operator_review_required', 'status', 'verified_provider_id']);
    assert.doesNotMatch(JSON.stringify(first), /synthetic-private|authorized_at|source_id|lease_token/);
    const second = await servicePage(first.next, first.snapshot);
    const last = await servicePage(second.next, second.snapshot);
    assert.deepEqual([first, second, last].map(({ rows, total }) => [rows.length, total]), [[50, 125], [50, 125], [25, 125]]);
    assert.equal(last.next, null);
    assert.equal(last.snapshot, first.snapshot);
    assert.deepEqual([...first.rows, ...second.rows, ...last.rows].map(({ occurrence_id }) => occurrence_id), ordered.map(({ id }) => id));
    const legacy = await asRole(db, 'service_role', null, () => db.query('select * from public.automated_savings_review_queue()'));
    assert.deepEqual(legacy.rows.map(({ occurrence_id }) => occurrence_id), ordered.slice(0, 50).map(({ id }) => id));
    await assert.rejects(servicePage(first.next), { code: '22023' });
    await assert.rejects(servicePage(first.next, 'invalid'), { code: '22023' });
    await assert.rejects(servicePage('87650000-0000-4000-8000-000000000127', first.snapshot), { code: '40001' });

    const requests = [];
    const operator = (respond) => runSavingsOperator(['review'], {
      env: (name) => ({ SUPABASE_URL: 'http://127.0.0.1', SUPABASE_SERVICE_ROLE_KEY: 'synthetic-local-role' })[name],
      request: (url, init) => {
        assert.equal(url, 'http://127.0.0.1/rest/v1/rpc/automated_savings_review_queue_page');
        const body = JSON.parse(init.body);
        requests.push(body);
        return respond(body);
      },
    });
    const readPage = async ({ p_after_id, p_snapshot }) => Response.json(await servicePage(p_after_id, p_snapshot));
    const { output, exitCode } = await operator(readPage);
    assert.equal(exitCode, 0);
    const rows = JSON.parse(output);
    assert.deepEqual(rows.map(({ occurrence }) => occurrence), ordered.map(({ id }) => id));
    assert.deepEqual(Object.keys(rows[0]).sort(), ['nextCheck', 'occurrence', 'providerIdVerified', 'requiresReview', 'scheduledOn', 'status']);
    assert.doesNotMatch(output, /synthetic-private|source|authorized_at|snapshot/);
    assert.deepEqual(requests, [
      { p_after_id: null, p_snapshot: null },
      { p_after_id: first.next, p_snapshot: first.snapshot },
      { p_after_id: second.next, p_snapshot: first.snapshot },
    ]);

    // Keep the total unchanged but reorder a row ahead of the first cursor.
    const promoted = '87650000-0000-4000-8000-000000000125';
    await assert.rejects(operator(async (body) => {
      if (body.p_after_id !== null) {
        await db.query(`update automated_savings_occurrences set review_required = true, status = 'unknown' where id = $1`, [promoted]);
        await assert.rejects(servicePage(body.p_after_id, body.p_snapshot), { code: '40001' });
        return new Response(null, { status: 409 });
      }
      return readPage(body);
    }), /Could not read the complete Sandbox savings recovery queue/);
    const refreshed = await operator(readPage);
    const refreshedRows = JSON.parse(refreshed.output);
    assert.equal(new Set(refreshedRows.map(({ occurrence }) => occurrence)).size, 125);
    assert.equal(refreshedRows.find(({ occurrence }) => occurrence === promoted).requiresReview, true);

    for (const malformed of [
      (page) => ({ ...page, next: page.rows[0].occurrence_id }),
      (page) => ({ ...page, rows: page.rows.slice(0, -1) }),
      (page) => ({ ...page, rows: [first.rows[0], ...page.rows.slice(1)] }),
    ]) {
      await assert.rejects(operator(async (body) => {
        const response = await readPage(body);
        return body.p_after_id === null ? response : Response.json(malformed(await response.json()));
      }), /Could not read the complete Sandbox savings recovery queue/);
    }
  });
});

test('a worker returning after its dispatch deadline makes no provider write', async () => {
  let claimed = false;
  let observed;
  const result = await runSavingsWorker({
    stage: async () => 0,
    claim: async () => {
      if (claimed) return null;
      claimed = true;
      return { kind: 'evaluate', checkAvailability: true, intent: { provider: 'simulator' } };
    },
    authorize: async () => new Date(Date.now() - 1000).toISOString(),
    observe: async (_work, observation) => { observed = observation; return true; },
  }, 'simulator', () => ({
    readAvailability: async () => ({ availableCents: 20000, observedAt: new Date().toISOString() }),
    submit: async () => { assert.fail('Expired work attempted a provider write'); },
    lookup: async () => { assert.fail('The authorized call has not reached reconciliation'); },
  }));
  assert.deepEqual(observed, { state: 'failed', transferId: null });
  assert.equal(result.skipped, 1);
  assert.equal(result.submitted, 0);
  assert.equal(result.unsuccessful, 1);
});

test('a failure inside the adapter before a provider write counts as an unsuccessful attempt', async () => {
  let claimed = false;
  const result = await runSavingsWorker({
    stage: async () => 0,
    claim: async () => {
      if (claimed) return null;
      claimed = true;
      return { kind: 'evaluate', checkAvailability: true, intent: { provider: 'dwolla-sandbox' } };
    },
    authorize: async () => new Date(Date.now() + 1000).toISOString(),
    observe: async (_work, observation) => {
      assert.deepEqual(observation, { state: 'failed', transferId: null });
      return true;
    },
  }, 'dwolla-sandbox', () => ({
    readAvailability: async () => ({ availableCents: 20000, observedAt: new Date().toISOString() }),
    submit: async () => ({ state: 'failed', transferId: null }),
    lookup: async () => { assert.fail('The authorized call has not reached reconciliation'); },
  }));
  assert.deepEqual(result, { staged: 0, submitted: 1, reconciled: 0, skipped: 0, uncertain: 0, unsuccessful: 1 });
});

test('revocation during a balance check stops authorization and preserves a replacement draft', async () => {
  await withDatabase(async (db, household) => {
    const source = await seedAccount(db, household, 'Test checking', 'checking', alice, 50000);
    const destination = await seedAccount(db, household, 'Test savings', 'savings', alice, 1000);
    const goal = await privateGoal(db, destination, 'revoke-during-balance');
    await enableProgram(db, household);
    const rule = await activate(db, household, goal, source);
    await setDue(db, rule.id);
    const pipeline = store(db);
    const service = (execute) => asRole(db, 'service_role', null, execute);
    assert.equal(await service(() => pipeline.stage('simulator')), 1);
    const claim = await service(() => pipeline.claim('simulator'));
    assert.equal(claim.kind, 'evaluate');
    const availability = await service(() => simulator(db, claim).readAvailability());
    assert.ok(availability.availableCents >= 7500);

    const revoked = await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'change_automated_savings', household, goal.id, rule.id, rule.revision, 'revoke'));
    assert.equal(revoked.status, 'revoked');
    assert.equal(await service(() => pipeline.authorize(claim, availability)), null);
    assert.deepEqual((await db.query(`select status, authorized_at, provider_transfer_id
      from automated_savings_occurrences where id = $1`, [claim.intent.id])).rows,
    [{ status: 'skipped', authorized_at: null, provider_transfer_id: null }]);
    assert.deepEqual((await db.query('select * from automated_savings_simulator_entries')).rows, []);
    const replacement = await asRole(db, 'authenticated', alice, () => preview(db, household, goal, source));
    assert.notEqual(replacement.id, rule.id);
    assert.deepEqual((await db.query(`select status, committed_cents::int from automated_savings_rules where goal_id = $1`,
      [goal.id])).rows, [{ status: 'revoked', committed_cents: 0 }]);
  });
});

test('Expired leases, a paused schedule, and a lost worker cannot create another debit or extend the cap', async () => {
  await withDatabase(async (db, household) => {
    const source = await seedAccount(db, household, 'Test checking', 'checking', alice, 50000);
    const destination = await seedAccount(db, household, 'Test savings', 'savings', alice, 1000);
    const goal = await privateGoal(db, destination, 'shutdown');
    await enableProgram(db, household);
    const offer = await asRole(db, 'authenticated', alice, () => preview(db, household, goal, source, { cap: 5000 }));
    const rule = await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'activate_automated_savings', household, goal.id, offer.id, 1, true));
    const paused = await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'change_automated_savings', household, goal.id, rule.id, rule.revision, 'pause'));

    await setDue(db, rule.id, 14);
    assert.deepEqual(await work(db), { staged: 0, submitted: 0, reconciled: 0, skipped: 0, uncertain: 0, unsuccessful: 0 });
    const resumed = await asRole(db, 'authenticated', alice, () =>
      rpc(db, 'change_automated_savings', household, goal.id, rule.id, paused.revision, 'resume'));
    assert.ok(resumed.nextOn > new Date().toISOString().slice(0, 10));
    const { rows: skipped } = await db.query('select status, reason from automated_savings_occurrences where rule_id = $1', [rule.id]);
    assert.deepEqual(skipped, Array.from({ length: 3 }, () => ({ status: 'skipped', reason: 'inactive' })));

    // Advance the synthetic clock to the next run without changing the
    // real clock. The direct fixture edits never reach the product or ledger.
    await db.query(`delete from automated_savings_occurrences where rule_id = $1 and due_on = current_date`, [rule.id]);
    await db.query(`update automated_savings_rules set next_due_on = current_date where id = $1`, [rule.id]);
    const pipeline = store(db);
    assert.equal(await pipeline.stage('simulator'), 1);
    const firstClaim = await pipeline.claim('simulator');
    assert.equal(await pipeline.claim('simulator'), null);
    await db.query(`update automated_savings_occurrences set lease_until = now() - interval '1 second' where id = $1`, [firstClaim.intent.id]);
    const replacement = await pipeline.claim('simulator');
    assert.notEqual(firstClaim.leaseToken, replacement.leaseToken);
    const availability = await simulator(db, replacement).readAvailability();
    assert.equal(await pipeline.authorize(firstClaim, availability), null);
    assert.ok(await pipeline.authorize(replacement, availability));

    // Simulate a worker termination right after database authorization.
    // The new claim must reconcile rather than invoke submit.
    await db.query(`update automated_savings_occurrences set lease_until = now() - interval '1 second' where id = $1`, [firstClaim.intent.id]);
    assert.deepEqual(await work(db), { staged: 0, submitted: 0, reconciled: 1, skipped: 0, uncertain: 0, unsuccessful: 1 });
    const { rows: [finished] } = await db.query(`select status, committed_cents::int, reason
      from automated_savings_rules where id = $1`, [rule.id]);
    assert.deepEqual(finished, { status: 'completed', committed_cents: 5000, reason: 'cap' });
    assert.equal((await db.query('select * from automated_savings_simulator_entries')).rows.length, 0);
  });
});
