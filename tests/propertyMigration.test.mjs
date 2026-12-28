import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { propertyBudgetFixtureSql } from '../scripts/local-ledger-property-budget.mjs';

const dir = new URL('../supabase/migrations/', import.meta.url);
const consentMigration = '20261228074000_version_rentcast_monthly_consent.sql';
const id = (n) => 'd62d0000-0000-4000-8000-' + String(n).padStart(12, '0');
const [owner, member, outsider, home, otherHome] = Array.from({ length: 5 }, (_, index) => id(index + 1));
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function scenario(run, { beforeConsent, priorShare = false } = {}) {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role; create schema auth; grant usage on schema auth to anon, authenticated; "
      + "create table auth.mfa_factors (user_id uuid not null, status text not null); "
      + "create table auth.sessions (id uuid primary key, user_id uuid not null, aal text, not_after timestamptz); "
      + "create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'); "
      + "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    const paths = (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort();
    async function install(path) {
      let sql = await readFile(new URL(path, dir), 'utf8');
      if (path === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
      if (path === consentMigration) {
        assert.deepEqual(await rows(db, 'select contract,revision from mintea_deploy.backend'),
          [{ contract: '20261228074000', revision: null }]);
      }
    }
    const seedBefore = beforeConsent ? consentMigration : '20261228085600_hold_new_family_access.sql';
    const cutoff = paths.indexOf(seedBefore);
    assert.ok(cutoff > 0);
    for (const path of paths.slice(0, cutoff)) await install(path);
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id, email) values ($1, 'owner@example.test'), ($2, 'member@example.test'), ($3, 'outside@example.test')", [owner, member, outsider]);
    await db.exec('alter table auth.users enable trigger on_auth_user_created');
    await db.query("insert into households (id,name,timezone,default_currency) values ($1, 'Family', 'Etc/GMT+12', 'CAD'), ($2, 'Outside', 'UTC', 'USD')", [home, otherHome]);
    await db.query("insert into profiles (id,household_id) values ($1,$4),($2,$4),($3,$5)", [owner, member, outsider, home, otherHome]);
    await db.query("insert into household_members (user_id,household_id,role) values ($1,$4,'owner'),($2,$4,'member'),($3,$5,'owner')", [owner, member, outsider, home, otherHome]);
    if (beforeConsent) await beforeConsent(db);
    const deferred = paths.slice(cutoff);
    async function upgrade() {
      for (const path of deferred) await install(path);
      deferred.length = 0;
    }
    if (!priorShare) await upgrade();
    await run(db, upgrade);
    assert.equal(deferred.length, 0);
  } finally {
    await db.close();
  }
}

async function asUser(db, user, operation) {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [user]);
  await db.exec('set role authenticated');
  try { return await operation(); } finally { await db.exec('reset role'); }
}

async function asService(db, operation) {
  await db.exec('set role service_role');
  try { return await operation(); } finally { await db.exec('reset role'); }
}

const create = async (db, details = {}, request = 'synthetic-property-request-001', household = home) =>
  (await rows(db, 'select * from public.create_property_account($1,$2,$3)', [
    household, request, { name: 'Home', address_line: '123 Example St', city: 'Austin', state: 'TX',
      postal_code: '78701', currency: 'USD', visibility: 'private', value_cents: 50000123, ...details },
  ]))[0];
const value = (db, account, cents, version) => rows(db, 'select public.save_manual_property_value($1,$2,$3,$4)', [home, account, cents, version]);
const automaticValue = (db, account, version, { monthly = false, bulk = false } = {}) =>
  rows(db, 'select public.save_rentcast_property_value($1,$2,$3,$4,50100123,49850123,50350123,$5,$6)',
    [home, account, owner, version, monthly, bulk]);
const today = async (db) => (await rows(db, "select ((now() at time zone 'Etc/GMT+12')::date)::text as date"))[0].date;

test('manual US property, exact USD, and dated snapshots save together and retry once', () => scenario(async (db) => {
  const reportingDate = await today(db);
  await asUser(db, owner, async () => {
    const input = { purchase_price_cents: 42000234, purchase_date: '2024-02-29', bedrooms: 0, bathrooms: 1.5 };
    const saved = await create(db, input);
    assert.equal((await create(db, input)).account.id, saved.account.id);
    assert.equal(saved.account.currency, 'USD');
    await assert.rejects(rows(db, "update accounts set visibility='family' where id=$1", [saved.account.id]),
      { code: '42501', message: /sharing is paused/ });
    assert.equal(saved.account.current_balance_cents, 50000123);
    assert.equal(saved.property.bedrooms, 0);
    assert.equal(saved.property.valuation_source, 'manual');
    assert.equal(saved.property.rentcast_consent_at, null);
    const balances = await rows(db, 'select date::text, balance_cents from account_balances where account_id = $1 order by date', [saved.account.id]);
    assert.deepEqual(balances[0], { date: '2024-02-29', balance_cents: 42000234 });
    assert.deepEqual(balances.at(-1), { date: reportingDate, balance_cents: 50000123 });
    assert.ok(balances.length > 2);
    await assert.rejects(create(db, { ...input, value_cents: 20000 }), /already created a property/);
    for (const bad of [
      { currency: 'CAD' }, { postal_code: 'ABCDE' }, { state: 'XX' }, { city: '' },
      { purchase_price_cents: -1 }, { purchase_date: '9999-12-31' }, { value_cents: 1.5 },
      { bedrooms: 0.25 }, { square_footage: -2 }, { monthly: true },
    ]) await assert.rejects(create(db, bad, 'invalid-property-request-002'), /address|purchase date|RentCast estimate/);
    await assert.rejects(create(db, {}, 'other-property-request-003', otherHome), /verify this household/);
  });
}));

test('property visibility, owner-only edits, and explicit monthly consent are enforced', () => scenario(async (db, upgrade) => {
  const property = await asUser(db, owner, () => create(db));
  await asUser(db, member, async () => {
    assert.deepEqual(await rows(db, 'select account_id from property_details'), []);
    await assert.rejects(value(db, property.account.id, 0, property.property.updated_at), /Only the property owner/);
  });
  await asUser(db, owner, () => rows(db, "update accounts set visibility = 'family' where id = $1", [property.account.id]));
  await upgrade();
  await asUser(db, member, async () => {
    assert.equal((await rows(db, 'select account_id from property_details')).length, 1);
    await assert.rejects(rows(db, "update accounts set visibility = 'private' where id = $1", [property.account.id]), /Only the property owner/);
    await assert.rejects(rows(db, 'update property_details set last_valuation_cents = 0'), /permission denied/);
    await assert.rejects(automaticValue(db, property.account.id, property.property.updated_at), /permission denied/);
  });
  await asUser(db, outsider, async () => assert.deepEqual(await rows(db, 'select account_id from property_details'), []));
  await assert.rejects(asService(db, () => automaticValue(db, property.account.id, property.property.updated_at, { monthly: true, bulk: true })), /property changed/);
  await asService(db, () => automaticValue(db, property.account.id, property.property.updated_at, { monthly: true }));
  const [estimated] = await rows(db, 'select *, updated_at::text as version from property_details where account_id = $1', [property.account.id]);
  assert.equal(estimated.valuation_source, 'rentcast');
  assert.equal(estimated.rentcast_consent_at, null);
  await estimateSessions(db);
  const selected = await asService(db, () => reviewConsent(db, property.account.id));
  await asService(db, () => grantConsent(db, property.account.id, selected, id(80)));

  await asUser(db, owner, async () => {
    await rows(db, 'select disable_property_auto_valuation($1,$2)', [home, property.account.id]);
    await assert.rejects(value(db, property.account.id, 0, estimated.version), /property changed/);
    const [version] = await rows(db, 'select updated_at::text as updated_at from property_details where account_id = $1', [property.account.id]);
    await value(db, property.account.id, 49500123, version.updated_at);
    await assert.rejects(rows(db, 'update account_balances set balance_cents = 1 where account_id = $1', [property.account.id]), /saved with their valuation/);
    const [manual] = await rows(db, 'select valuation_source,rentcast_consent_at,last_valuation_low_cents from property_details');
    assert.deepEqual(manual, { valuation_source: 'manual', rentcast_consent_at: null, last_valuation_low_cents: null });
  });
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id = $1', [property.account.id]), [{ current_balance_cents: 49500123 }]);
  assert.deepEqual(await rows(db, 'select balance_cents from account_balances where account_id = $1', [property.account.id]), [{ balance_cents: 49500123 }]);
}, { priorShare: true }));

test('a failed snapshot rolls back property creation and later manual or RentCast values', () => scenario(async (db) => {
  await db.exec("create function reject_property_snapshot() returns trigger language plpgsql as $$ begin"
    + " if new.balance_cents in (999, 50100123) then raise exception 'Synthetic snapshot failure'; end if; return new; end $$;"
    + ' create trigger reject_property_snapshot before insert or update on account_balances for each row execute function reject_property_snapshot()');
  await asUser(db, owner, async () => {
    await assert.rejects(create(db, { value_cents: 999 }), /Synthetic snapshot failure/);
    assert.deepEqual(await rows(db, 'select id from accounts'), []);
    assert.deepEqual(await rows(db, 'select account_id from property_details'), []);
  });

  const saved = await asUser(db, owner, () => create(db));
  await asUser(db, owner, () => assert.rejects(value(db, saved.account.id, 999, saved.property.updated_at), /Synthetic snapshot failure/));
  await asService(db, () => assert.rejects(automaticValue(db, saved.account.id, saved.property.updated_at, { monthly: true }), /Synthetic snapshot failure/));
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id = $1', [saved.account.id]), [{ current_balance_cents: 50000123 }]);
  assert.deepEqual(await rows(db, 'select valuation_source,rentcast_consent_at,last_valuation_cents from property_details'),
    [{ valuation_source: 'manual', rentcast_consent_at: null, last_valuation_cents: 50000123 }]);
  assert.deepEqual(await rows(db, 'select balance_cents from account_balances where account_id = $1', [saved.account.id]), [{ balance_cents: 50000123 }]);
}));

const [ownerSession, memberSession, outsiderSession] = [id(101), id(102), id(103)];

async function estimateSessions(db) {
  await rows(db, "insert into auth.sessions (id, user_id, aal) values ($1,$4,'aal1'),($2,$5,'aal1'),($3,$6,'aal1')",
    [ownerSession, memberSession, outsiderSession, owner, member, outsider]);
}

async function claimEstimate(db, { reader = owner, household = home, session = ownerSession, aal = 'aal1',
  mode = 'preview', account = null, revision = null } = {}) {
  return (await rows(db, 'select * from public.claim_rentcast_estimate($1,$2,$3,$4,$5,$6,$7)',
    [reader, household, session, aal, mode, account, revision]))[0];
}

async function reviewConsent(db, account, { reader = owner, household = home, session = ownerSession, aal = 'aal1' } = {}) {
  return (await rows(db, 'select public.read_rentcast_monthly_consent($1,$2,$3,$4,$5) as result',
    [reader, household, session, aal, account]))[0].result;
}

async function changeConsent(db, account, decision, reference, version = null, revision = null, aal = 'aal1') {
  return (await rows(db, 'select public.change_rentcast_monthly_consent($1,$2,$3,$4,$5,$6,$7,$8,$9) as result',
    [owner, home, ownerSession, aal, account, decision, version, revision, reference]))[0].result;
}

const grantConsent = (db, account, reviewed, reference, aal) =>
  changeConsent(db, account, 'grant', reference, reviewed.disclosure.version, reviewed.revision, aal);

test('RentCast defaults off and charges both UTC budgets across readers, lost replies and policy toggles', () => scenario(async (db) => {
  await estimateSessions(db);
  const merchantHouse = { reader: member, session: memberSession };
  const otherHouse = { reader: outsider, household: otherHome, session: outsiderSession };
  assert.deepEqual(await asService(db, () => claimEstimate(db)), { status: 'paused', expires_at: null });
  assert.deepEqual(await rows(db, 'select * from mintea_property_estimates.service_usage'), []);
  await assert.rejects(asUser(db, owner, () => claimEstimate(db)), /permission denied/);
  await assert.rejects(asService(db, () => rows(db, 'select * from mintea_property_estimates.household_usage')), /permission denied/);

  await db.exec(`set time zone 'Pacific/Kiritimati';
    update mintea_property_estimates.policy set enabled = true, household_monthly_limit = 1, service_monthly_limit = 2;
    insert into mintea_property_estimates.service_usage values
      ((date_trunc('month', clock_timestamp() at time zone 'UTC') - interval '1 month')::date, 99)`);
  const month = (await rows(db, "select date_trunc('month', clock_timestamp() at time zone 'UTC')::date::text as month"))[0].month;
  const results = await asService(db, async () => {
    assert.equal((await claimEstimate(db, { household: otherHome })).status, 'scope_changed');
    assert.equal((await claimEstimate(db, { session: memberSession })).status, 'scope_changed');
    assert.equal((await claimEstimate(db, { account: id(90) })).status, 'scope_changed');
    return Promise.all([claimEstimate(db), claimEstimate(db, merchantHouse)]);
  });
  assert.equal(results.filter(({ status }) => status === 'granted').length, 1);
  assert.equal(results.filter(({ status }) => status === 'limited').length, 1);
  assert.ok(new Date(results.find(({ status }) => status === 'granted').expires_at).valueOf() > Date.now());

  // Discard the granted result without calling a provider. Turning the policy
  // off and back on does not make that reservation available again.
  await db.exec('update mintea_property_estimates.policy set enabled = false');
  assert.equal((await asService(db, () => claimEstimate(db, otherHouse))).status, 'paused');
  await db.exec('update mintea_property_estimates.policy set enabled = true');
  await asService(db, async () => {
    assert.equal((await claimEstimate(db)).status, 'limited');
    assert.equal((await claimEstimate(db, otherHouse)).status, 'granted');
  });
  await db.exec('update mintea_property_estimates.policy set household_monthly_limit = 2');
  assert.equal((await asService(db, () => claimEstimate(db))).status, 'limited');
  assert.deepEqual(await rows(db, 'select requests from mintea_property_estimates.service_usage where month_start = $1', [month]),
    [{ requests: 2 }]);
  assert.deepEqual(await rows(db, 'select household_id, requests from mintea_property_estimates.household_usage where month_start = $1 order by household_id', [month]),
    [{ household_id: home, requests: 1 }, { household_id: otherHome, requests: 1 }]);
}));

test('stored estimate claims check owner, current session, saved revision, bulk consent and freshness before spending', () => scenario(async (db) => {
  await estimateSessions(db);
  const saved = await asUser(db, owner, () => create(db));
  const account = saved.account.id;
  const revision = saved.property.updated_at;
  const single = { mode: 'single', account, revision };
  const bulk = { ...single, mode: 'bulk' };
  await db.exec('update mintea_property_estimates.policy set enabled = true, household_monthly_limit = 2, service_monthly_limit = 2');
  await asService(db, async () => {
    assert.equal((await claimEstimate(db, { ...single, reader: member, session: memberSession })).status, 'scope_changed');
    assert.equal((await claimEstimate(db, { ...single, revision: '2000-01-01T00:00:00Z' })).status, 'scope_changed');
    assert.equal((await claimEstimate(db, bulk)).status, 'scope_changed');
  });
  await rows(db, "insert into auth.mfa_factors values ($1,'verified')", [owner]);
  assert.equal((await asService(db, () => claimEstimate(db, single))).status, 'scope_changed');
  assert.deepEqual(await rows(db, 'select * from mintea_property_estimates.service_usage'), []);
  await rows(db, "update auth.sessions set aal = 'aal2' where id = $1", [ownerSession]);
  const strongSingle = { ...single, aal: 'aal2' };
  assert.equal((await asService(db, () => claimEstimate(db, strongSingle))).status, 'granted');
  await asService(db, () => automaticValue(db, account, revision, { monthly: true }));
  const reviewed = await asService(db, () => reviewConsent(db, account, { aal: 'aal2' }));
  assert.equal(reviewed.activeGrantId, null);
  assert.equal((await asService(db, () => grantConsent(db, account, reviewed, id(81), 'aal2'))).status, 'granted');
  const consented = () => rows(db, 'select updated_at::text as revision from property_details where account_id = $1', [account]);
  const [fresh] = await consented();
  assert.equal((await asService(db, () => claimEstimate(db, { ...strongSingle, mode: 'bulk', revision: fresh.revision }))).status, 'scope_changed');
  await rows(db, "update mintea_property_estimates.active_property_requests set expires_at = clock_timestamp() - interval '1 second' where account_id = $1", [account]);
  await rows(db, "update property_details set last_valued_at = now() - interval '31 days' where account_id = $1", [account]);
  const [stale] = await consented();
  const staleSingle = { ...strongSingle, revision: stale.revision };
  const staleBulk = { ...staleSingle, mode: 'bulk' };
  assert.equal((await asService(db, () => claimEstimate(db, staleBulk))).status, 'granted');
  assert.equal((await asService(db, () => claimEstimate(db, staleSingle))).status, 'in_progress');
  assert.deepEqual(await rows(db, 'select requests from mintea_property_estimates.service_usage'), [{ requests: 2 }]);
  await assert.rejects(asService(db, () => rows(db, 'select * from mintea_property_estimates.active_property_requests')), /permission denied/);

  // Bulk records a provider failure and advances updated_at. A new revision
  // still shares the outstanding lease with the failed provider attempt.
  await rows(db, "update property_details set valuation_error = 'RentCast is limiting requests.' where account_id = $1", [account]);
  const [failed] = await consented();
  assert.notEqual(failed.revision, stale.revision);
  const retrySingle = { ...staleSingle, revision: failed.revision };
  const retryBulk = { ...retrySingle, mode: 'bulk' };
  await db.exec('update mintea_property_estimates.policy set household_monthly_limit = 3, service_monthly_limit = 3');
  assert.equal((await asService(db, () => claimEstimate(db, retryBulk))).status, 'in_progress');
  assert.equal((await asService(db, () => claimEstimate(db, retrySingle))).status, 'in_progress');
  assert.deepEqual(await rows(db, 'select requests from mintea_property_estimates.service_usage'), [{ requests: 2 }]);

  await db.exec('update mintea_property_estimates.policy set household_monthly_limit = 2, service_monthly_limit = 2');
  await rows(db, "update mintea_property_estimates.active_property_requests set expires_at = clock_timestamp() - interval '1 second' where account_id = $1", [account]);
  assert.equal((await asService(db, () => claimEstimate(db, retrySingle))).status, 'limited');
  await db.exec('update mintea_property_estimates.policy set household_monthly_limit = 3, service_monthly_limit = 3');
  assert.equal((await asService(db, () => claimEstimate(db, retrySingle))).status, 'granted');
  assert.equal((await asService(db, () => claimEstimate(db, retryBulk))).status, 'in_progress');

  // The capped provider feature never gates a reviewed manual value.
  await rows(db, 'delete from auth.mfa_factors where user_id = $1', [owner]);
  await asUser(db, owner, () => value(db, account, 49000000, failed.revision));
  assert.equal((await asService(db, () => reviewConsent(db, account))).activeGrantId, null);
  assert.deepEqual(await rows(db, 'select withdrawn_at is not null as withdrawn from mintea_property_estimates.monthly_consents'),
    [{ withdrawn: true }]);
  assert.deepEqual(await rows(db, 'select current_balance_cents from accounts where id = $1', [account]),
    [{ current_balance_cents: 49000000 }]);
  assert.deepEqual(await rows(db, 'select requests from mintea_property_estimates.service_usage'), [{ requests: 3 }]);
}));

test('an estimate grant expires with its session and an expired session does not spend another unit', () => scenario(async (db) => {
  await db.exec(propertyBudgetFixtureSql);
  const [session] = await asService(db, () => rows(db, 'select qa_start_expiring_property_budget_session($1) as result', [owner]));
  const scope = { session: session.result.id };
  await asService(db, () => rows(db, 'select qa_set_property_budget_policy(true,2,2)'));
  const grant = await asService(db, () => claimEstimate(db, scope));
  assert.equal(grant.status, 'granted');
  assert.equal(new Date(grant.expires_at).toISOString(), new Date(session.result.expires_at).toISOString());

  await rows(db, "update auth.sessions set not_after = clock_timestamp() - interval '1 second' where id = $1", [scope.session]);
  assert.deepEqual(await asService(db, () => claimEstimate(db, scope)), { status: 'scope_changed', expires_at: null });
  assert.deepEqual(await rows(db, 'select requests from mintea_property_estimates.service_usage'), [{ requests: 1 }]);
  const [lock] = await asService(db, () => rows(db, 'select qa_property_budget_locks() as state'));
  assert.equal(lock.state.held, false);
  assert.equal(lock.state.blocked, false);
}));


test('migration clears legacy monthly flags without creating receipts or erasing saved amounts', () => scenario(async (db) => {
  const [property] = await rows(db, 'select account_id, rentcast_consent_at, last_valuation_cents from public.property_details');
  assert.deepEqual(property, { account_id: property.account_id, rentcast_consent_at: null, last_valuation_cents: 50100123 });
  assert.deepEqual(await rows(db, 'select id from mintea_property_estimates.monthly_consents'), []);
}, {
  beforeConsent: async (db) => {
    const saved = await asUser(db, owner, () => create(db));
    await asService(db, () => automaticValue(db, saved.account.id, saved.property.updated_at, { monthly: true }));
    assert.ok((await rows(db, 'select rentcast_consent_at from public.property_details'))[0].rentcast_consent_at);
  },
}));

test('monthly receipts are versioned, same-owner only, replay safe and withdrawn independently of provider work', () => scenario(async (db, upgrade) => {
  await estimateSessions(db);
  const { account } = await asUser(db, owner, () => create(db));
  const accountId = account.id;
  await asUser(db, owner, () => rows(db, "update accounts set visibility='family' where id=$1", [accountId]));
  await upgrade();
  const service = (fn) => asService(db, fn);
  const reviewed = await service(() => reviewConsent(db, accountId));
  assert.equal(reviewed.activeGrantId, null);
  assert.equal(reviewed.disclosure.provider, 'RentCast');
  await assert.rejects(service(() => reviewConsent(db, accountId, { reader: member, session: memberSession })), { code: '42501' });
  await assert.rejects(service(() => reviewConsent(db, accountId, {
    reader: outsider, session: outsiderSession, household: otherHome,
  })), { code: '42501' });
  assert.deepEqual(await service(() => reviewConsent(db, accountId, { session: outsiderSession })), { status: 'scope_changed' });
  await assert.rejects(asUser(db, owner, () => reviewConsent(db, accountId)), { code: '42501' });
  await assert.rejects(service(() => rows(db, 'select * from mintea_property_estimates.monthly_consents')), { code: '42501' });
  assert.deepEqual(await service(() => changeConsent(db, accountId, 'grant', id(83), 'old-notice', reviewed.revision)),
    { status: 'scope_changed' });
  assert.deepEqual(await service(() => changeConsent(db, accountId, 'grant', id(83),
    reviewed.disclosure.version, '2020-01-01T00:00:00Z')), { status: 'scope_changed' });

  const first = await service(() => grantConsent(db, accountId, reviewed, id(83)));
  assert.equal(first.status, 'granted');
  assert.equal(first.grantId, id(83));
  assert.notEqual(first.revision, reviewed.revision);
  assert.deepEqual(await service(() => grantConsent(db, accountId, reviewed, id(83))), first);
  assert.deepEqual(await service(() => grantConsent(db, accountId, reviewed, id(84))), { status: 'scope_changed' });

  await rows(db, "update property_details set last_valued_at = now()-interval '31 days' where account_id=$1", [accountId]);
  await db.exec('update mintea_property_estimates.policy set enabled = true, household_monthly_limit = 3, service_monthly_limit = 3');
  const beforeWithdrawal = await service(() => reviewConsent(db, accountId));
  const permitted = await service(() => claimEstimate(db, { mode: 'bulk', account: accountId, revision: beforeWithdrawal.revision }));
  assert.equal(permitted.status, 'granted');
  const withdrawn = await service(() => changeConsent(db, accountId, 'withdraw', id(83)));
  assert.equal(withdrawn.status, 'withdrawn');
  await assert.rejects(service(() => automaticValue(db, accountId, beforeWithdrawal.revision, { monthly: true, bulk: true })),
    { code: '40001' });
  const closed = await service(() => reviewConsent(db, accountId));
  assert.equal(closed.activeGrantId, null);
  assert.equal((await service(() => claimEstimate(db, { mode: 'bulk', account: accountId, revision: closed.revision }))).status, 'scope_changed');
  assert.deepEqual(await rows(db, 'select requests from mintea_property_estimates.service_usage'), [{ requests: 1 }]);

  const reauthorized = await service(() => grantConsent(db, accountId, closed, id(84)));
  assert.equal(reauthorized.status, 'granted');
  assert.equal((await service(() => grantConsent(db, accountId, reviewed, id(83)))).status, 'withdrawn');
  assert.equal((await service(() => changeConsent(db, accountId, 'withdraw', id(83)))).status, 'withdrawn');
  assert.equal((await service(() => reviewConsent(db, accountId))).activeGrantId, id(84));

  await rows(db, "update property_details set bathrooms=1.5 where account_id=$1", [accountId]);
  const changed = await service(() => reviewConsent(db, accountId));
  assert.equal(changed.activeGrantId, null);
  assert.notEqual(changed.revision, reauthorized.revision);
  const receipts = await rows(db, `select id, disclosure_version, withdrawn_at is not null as withdrawn
    from mintea_property_estimates.monthly_consents order by id`);
  assert.deepEqual(receipts, [id(83), id(84)].map(id => ({ id, disclosure_version: reviewed.disclosure.version, withdrawn: true })));
  assert.equal((await service(() => grantConsent(db, accountId, changed, id(85)))).status, 'granted');

  await rows(db, 'update accounts set deleted_at=clock_timestamp() where id=$1', [accountId]);
  assert.equal((await service(() => claimEstimate(db, { mode: 'bulk', account: accountId, revision: changed.revision }))).status, 'scope_changed');
  await rows(db, 'delete from accounts where id=$1', [accountId]);
  assert.deepEqual(await rows(db, 'select id from mintea_property_estimates.monthly_consents'), []);
}, { priorShare: true }));
