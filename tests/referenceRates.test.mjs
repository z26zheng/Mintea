import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import test from 'node:test';
import { PGlite } from '@electric-sql/pglite';
import { pgcrypto } from '@electric-sql/pglite/contrib/pgcrypto';
import { pg_trgm } from '@electric-sql/pglite/contrib/pg_trgm';
import { readReferenceRates } from '../packages/core/src/db/referenceRates.ts';

const migration = (name) => readFile(new URL(`../supabase/migrations/${name}`, import.meta.url), 'utf8');
const [reader, member, session] = [1, 2, 3].map((id) => `de620000-0000-4000-8000-${String(id).padStart(12, '0')}`);
const rates = Object.fromEntries('AUD BRL CAD CHF CNY CZK DKK GBP HKD HUF IDR ILS INR ISK JPY KRW MXN MYR NOK NZD PHP PLN RON SEK SGD THB TRY USD ZAR'
  .split(' ').map((currency) => [currency, currency === 'USD' ? '1.23400' : '1']));
const friday = { published_on: '2026-01-09', rates };
const monday = { published_on: '2026-01-12', rates: { ...rates, USD: '1.23456' } };

const rows = async (db, sql, params) => (await db.query(sql, params)).rows;
const importRates = async (db, publications) => (await rows(db, 'select public.import_ecb_reference_rates($1::json) as added', [
  typeof publications === 'string' ? publications : JSON.stringify(publications),
]))[0].added;
const readRates = (db, date) => rows(db, 'select published_on::text, source, base_currency, rates from public.read_reference_rates($1)', [date]);

async function asRole(db, role, claims, operation) {
  await db.query("select set_config('request.jwt.claims', $1, false)", [JSON.stringify(claims)]);
  await db.exec(`set role ${role}`);
  try { return await operation(); }
  finally { await db.exec('reset role; reset request.jwt.claims'); }
}

test('ECB migration adds a private immutable publication import and an MFA-checked dated read', async (t) => {
  const db = new PGlite({ extensions: { pgcrypto, pg_trgm } });
  t.after(() => db.close());
  await db.exec(`
    create role anon;
    create role authenticated;
    create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text, raw_user_meta_data jsonb default '{}');
    create table auth.mfa_factors (user_id uuid not null, status text not null);
    create table auth.sessions (id uuid primary key, user_id uuid not null, aal text);
    grant usage on schema auth to anon, authenticated;
    create function auth.uid() returns uuid language sql stable as
    $$ select (nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub')::uuid $$;
    alter default privileges in schema public grant all on tables to anon, authenticated, service_role;
    alter default privileges in schema public grant execute on functions to anon, authenticated, service_role;
  `);
  for (const name of [
    '20260727000100_initial_schema.sql', '20260727000200_rls_and_seed.sql', '20261221002900_financial_mfa_gate.sql',
  ]) await db.exec(await migration(name));
  await db.query("insert into auth.users (id,email) values ($1,'reader@example.test'),($2,'member@example.test')", [reader, member]);

  const legacyRead = () => asRole(db, 'authenticated', { sub: reader, aal: 'aal1' }, () =>
    rows(db, 'select id::text, household_id::text, currency from public.profiles'));
  const legacyProfile = await legacyRead();
  assert.equal(legacyProfile.length, 1);
  const sql = await migration('20261221014400_ecb_reference_rates.sql');

  await t.test('migration rollback and empty rollout preserve old reads', async () => {
    await db.exec('begin');
    await db.exec(sql);
    assert.deepEqual(await legacyRead(), legacyProfile);
    assert.deepEqual(await asRole(db, 'authenticated', { sub: reader }, () => readRates(db, friday.published_on)), []);
    await db.exec('rollback');
    assert.deepEqual(await rows(db, "select to_regprocedure('public.read_reference_rates(date)') as rpc"), [{ rpc: null }]);
    assert.deepEqual(await legacyRead(), legacyProfile);
    await db.exec(sql);
  });

  await t.test('daily and historical quotes with different trailing zeros agree across the upgrade', async () => {
    const daily = { ...friday, rates: { ...rates, SEK: '11.2830', CZK: '24.500' } };
    const history = { ...friday, rates: { ...rates, SEK: '11.283', CZK: '24.5' } };
    await db.exec('begin');
    assert.equal(await importRates(db, [daily]), 1);
    await assert.rejects(importRates(db, [history]), { code: '23505' });
    await db.exec('rollback');
    assert.equal(await importRates(db, [friday]), 1);
    await db.exec(await migration('20261221014900_compare_ecb_quote_values.sql'));
    assert.equal(await importRates(db, [{ ...friday, rates: { ...rates, USD: '1.234' } }]), 0);
    const original = await asRole(db, 'authenticated', { sub: reader }, () => readRates(db, friday.published_on));
    assert.equal(original[0].rates.USD, '1.23400');
    await db.exec('begin');
    const replay = (row) => ({ ...row, published_on: '2026-01-06' });
    assert.equal(await importRates(db, [replay(history)]), 1);
    assert.equal(await importRates(db, [replay(daily)]), 0);
    await db.exec('rollback');
  });

  await t.test('import replays exactly and rolls back conflicts, duplicates, and malformed sets', async () => {
    assert.equal(await importRates(db, [monday, friday]), 1);
    assert.equal(await importRates(db, [friday, monday]), 0);
    const thursday = { ...friday, published_on: '2026-01-08' };
    await assert.rejects(importRates(db, [thursday, { ...friday, rates: { ...rates, USD: '1.2340000000000001' } }]), { code: '23505' });
    assert.deepEqual(await rows(db, 'select published_on::text from public.ecb_reference_rate_sets order by published_on'), [
      { published_on: friday.published_on }, { published_on: monday.published_on },
    ]);
    const { GBP: _gbp, ...incomplete } = rates;
    const duplicateRate = JSON.stringify([friday]).replace('"USD":"1.23400"', '"USD":"1.23400","USD":"1.23400"');
    for (const invalid of [
      [], [friday, friday], duplicateRate, [{ ...friday, rates: incomplete }], [{ ...friday, rates: { ...rates, USD: 1.234 } }],
      [{ ...friday, rates: { ...rates, USD: '0.00' } }], [{ ...friday, published_on: '2099-01-09' }],
    ]) await assert.rejects(importRates(db, invalid), { code: '22023' });
  });

  await t.test('signed-in households share dated results through the RPC while direct access and writes stay private', async () => {
    const result = { ...friday, rates: { ...rates, EUR: '1' }, source: 'ecb', base_currency: 'EUR' };
    await asRole(db, 'authenticated', { sub: reader }, async () => {
      assert.deepEqual(await readRates(db, '2026-01-08'), []);
      assert.deepEqual(await readRates(db, '2026-01-11'), [result]);
      assert.deepEqual(await readRates(db, monday.published_on), [{ ...result, ...monday, rates: { ...monday.rates, EUR: '1' } }]);
      assert.deepEqual(await readRates(db, '2026-02-28'), [{ ...result, ...monday, rates: { ...monday.rates, EUR: '1' } }]);
      await assert.rejects(rows(db, 'select * from public.ecb_reference_rate_sets'), { code: '42501' });
      await assert.rejects(importRates(db, [friday]), { code: '42501' });
    });
    await asRole(db, 'authenticated', { sub: member }, async () => assert.deepEqual(await readRates(db, '2026-01-11'), [result]));
    for (const role of ['anon', 'service_role']) await asRole(db, role, {}, async () => {
      await assert.rejects(readRates(db, friday.published_on), { code: '42501' });
      await assert.rejects(importRates(db, [friday]), { code: '42501' });
    });
    await db.query('delete from public.household_members where user_id = $1', [member]);
    await asRole(db, 'authenticated', { sub: member }, () => assert.rejects(readRates(db, friday.published_on), { code: '42501' }));
    await asRole(db, 'authenticated', {}, () => assert.rejects(readRates(db, friday.published_on), { code: '42501' }));

    await db.query("insert into auth.mfa_factors values ($1,'verified')", [reader]);
    await db.query("insert into auth.sessions values ($1,$2,'aal2')", [session, reader]);
    await asRole(db, 'authenticated', { sub: reader, aal: 'aal1' }, () => assert.rejects(readRates(db, friday.published_on), { code: '42501' }));
    await asRole(db, 'authenticated', { sub: reader, aal: 'aal2' }, () => assert.rejects(readRates(db, friday.published_on), { code: '42501' }));
    await asRole(db, 'authenticated', { sub: reader, aal: 'aal2', session_id: session }, async () =>
      assert.deepEqual(await readRates(db, friday.published_on), [result]));
  });
});

test('core read preserves publication date and exact strings and passes the optional abort signal', async () => {
  const asOf = '2026-02-28';
  const signal = new AbortController().signal;
  const row = { published_on: friday.published_on, source: 'ecb', base_currency: 'EUR', rates: { ...rates, EUR: '1' } };
  const client = { rpc(name, params) {
    assert.equal(name, 'read_reference_rates');
    assert.deepEqual(params, { p_as_of: asOf });
    return { abortSignal(value) {
      assert.equal(value, signal);
      return Promise.resolve({ data: [row], error: null });
    } };
  } };
  assert.deepEqual(await readReferenceRates(client, asOf, signal), {
    publishedOn: friday.published_on, source: 'ecb', baseCurrency: 'EUR', rates: row.rates,
  });
  await assert.rejects(readReferenceRates(client, '2026-02-29'), /valid date/);
  assert.equal(await readReferenceRates({ rpc: async () => ({ data: [], error: null }) }, asOf), null);
  await assert.rejects(readReferenceRates({ rpc: async () => ({ data: [{ ...row, rates: { EUR: '1', USD: 1.234 } }] }) }, asOf), /verify/);
});
