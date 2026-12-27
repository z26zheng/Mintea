import assert from 'node:assert/strict';
import { readdir, readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';

const dir = new URL('../supabase/migrations/', import.meta.url);
const id = (n) => 'd62d0000-0000-4000-8000-' + String(n).padStart(12, '0');
const [owner, member, outsider, home, otherHome] = Array.from({ length: 5 }, (_, index) => id(index + 1));
const rows = async (db, sql, params) => (await db.query(sql, params)).rows;

async function scenario(run) {
  const db = new PGlite();
  try {
    await db.exec("create role anon; create role authenticated; create role service_role; create schema auth; grant usage on schema auth to anon, authenticated; "
      + "create table auth.mfa_factors (user_id uuid not null, status text not null); "
      + "create table auth.sessions (id uuid primary key, user_id uuid not null, aal text); "
      + "create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}'); "
      + "create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;");
    for (const path of (await readdir(dir)).filter((file) => file.endsWith('.sql')).sort()) {
      let sql = await readFile(new URL(path, dir), 'utf8');
      if (path === '20260727000100_initial_schema.sql') {
        sql = sql.replace(/create extension if not exists (?:pgcrypto|pg_trgm);\s*/g, '')
          .replace(/create index transactions_description_trgm_idx[\s\S]*?;\s*/g, '');
      }
      await db.exec(sql);
    }
    await db.exec('alter table auth.users disable trigger on_auth_user_created');
    await db.query("insert into auth.users (id, email) values ($1, 'owner@example.test'), ($2, 'member@example.test'), ($3, 'outside@example.test')", [owner, member, outsider]);
    await db.query("insert into households (id,name,timezone,default_currency) values ($1, 'Family', 'Etc/GMT+12', 'CAD'), ($2, 'Outside', 'UTC', 'USD')", [home, otherHome]);
    await db.query("insert into profiles (id,household_id) values ($1,$4),($2,$4),($3,$5)", [owner, member, outsider, home, otherHome]);
    await db.query("insert into household_members (user_id,household_id,role) values ($1,$4,'owner'),($2,$4,'member'),($3,$5,'owner')", [owner, member, outsider, home, otherHome]);
    await run(db);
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

test('property visibility, owner-only edits, and explicit monthly consent are enforced', () => scenario(async (db) => {
  const property = await asUser(db, owner, () => create(db));
  await asUser(db, member, async () => {
    assert.deepEqual(await rows(db, 'select account_id from property_details'), []);
    await assert.rejects(value(db, property.account.id, 0, property.property.updated_at), /Only the property owner/);
  });
  await asUser(db, owner, () => rows(db, "update accounts set visibility = 'family' where id = $1", [property.account.id]));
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
  assert.ok(estimated.rentcast_consent_at);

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
}));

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
