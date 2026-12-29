import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { asUser, owner, rows, scenario } from './support/household.mjs';
import { simulatedAuthColumns } from '../scripts/local-ledger-enrollment.mjs';

const notice = 'manual-account-2026-12-28';
const available = async db => (await rows(db, 'select public.mintea_signup_open() as ready'))[0].ready;
async function check(db, market = 'US', adult = true, version = notice) {
  await db.exec('set role anon');
  try {
    return (await rows(db, 'select public.begin_mintea_signup($1, $2, $3) as ticket', [market, adult, version]))[0].ticket;
  } finally { await db.exec('reset role'); }
}
async function submit(db, ticket, fields = {}) {
  const id = randomUUID();
  const { provider = 'email', invited = false, anonymous = false, sso = false, phone = null, password = 'fixture' } = fields;
  await db.query(`insert into auth.users(id, email, raw_user_meta_data, raw_app_meta_data, invited_at,
      is_anonymous, is_sso_user, phone, encrypted_password)
    values ($1, $2, $3, $4, $5, $6, $7, $8, $9)`, [id, id + '@example.test',
    { timezone: 'America/Toronto', provider: 'email', mintea_signup: ticket, display_name: 'Reader' },
    { provider }, invited ? new Date() : null, anonymous, sso, phone, password]);
  return id;
}
async function counts(db) {
  return (await rows(db, `select (select count(*)::int from auth.users) as users,
    (select count(*)::int from public.profiles) as profiles,
    (select count(*)::int from public.households) as homes,
    (select count(*)::int from mintea_registration.pending_signup) as checks,
    (select count(*)::int from mintea_registration.declarations) as declarations,
    (select used from mintea_registration.policy) as used`))[0];
}
const rejected = { code: 'P0001', message: 'New accounts are unavailable' };
const install = run => scenario(async db => {
  await db.exec(simulatedAuthColumns + 'alter table auth.users enable trigger on_auth_user_created;');
  await run(db);
}, { launchHold: true });

test('the default hold covers every new Auth row and keeps existing users and the lifetime policy intact', () => install(async db => {
  const initial = await counts(db);
  assert.deepEqual(initial, { users: 3, profiles: 3, homes: 2, checks: 0, declarations: 0, used: 0 });
  assert.equal(await available(db), false);
  for (const market of ['US', 'CA-excluding-QC', 'QC', null]) assert.equal(await check(db, market), null);
  for (const fields of [{}, { provider: 'google' }, { provider: 'apple' }, { anonymous: true },
    { invited: true }, { provider: 'phone' }, { sso: true }]) {
    await assert.rejects(submit(db, randomUUID(), fields), rejected);
  }
  assert.deepEqual(await counts(db), initial);
  await asUser(db, owner, async () => {
    await db.exec("update public.profiles set display_name = 'Still here' where id = auth.uid()");
    assert.equal((await rows(db, 'select display_name from public.profiles where id=auth.uid()'))[0].display_name, 'Still here');
    await db.exec('select public.withdraw_mintea_declaration()');
    await assert.rejects(db.exec("select public.begin_mintea_signup('US',true,'anything')"), { code: '42501' });
  });
  for (const role of ['anon','authenticated','service_role']) {
    await db.exec('set role ' + role);
    try {
      for (const table of ['launch', 'pending_signup', 'declarations']) {
        await assert.rejects(db.exec('select * from mintea_registration.' + table), { code: '42501' });
      }
      if (role !== 'authenticated') await assert.rejects(db.exec('select public.withdraw_mintea_declaration()'), { code: '42501' });
    } finally { await db.exec('reset role'); }
  }
  assert.deepEqual(await counts(db), initial);
}));

test('preflight admits only declared adults in an approved market and one new password identity per ticket', () => install(async db => {
  await db.exec('update mintea_registration.launch set us_email = true');
  assert.equal(await available(db), true);
  assert.deepEqual(await rows(db, 'select public.mintea_registration_available() as legacy'), [{ legacy: false }]);
  for (const value of ['CA-excluding-QC', 'CA', 'CA-QC', 'QC', 'Québec', 'us', 'US ', '', null, 'MX']) {
    assert.equal(await check(db, value), null);
  }
  for (const value of [null, false]) assert.equal(await check(db, 'US', value), null);
  for (const value of [null, 'previous', '']) assert.equal(await check(db, 'US', true, value), null);
  assert.equal((await counts(db)).checks, 0);
  const ticket = await check(db);
  assert.ok(ticket);
  for (const missing of [null, '', randomUUID(), 'US']) await assert.rejects(submit(db, missing), rejected);
  for (const fields of [{ provider: 'apple' }, { provider: 'google' }, { provider: null }, { phone: '+15550100000' },
    { invited: true }, { sso: true }, { anonymous: true }, { password: '' }, { password: null }]) {
    await assert.rejects(submit(db, ticket, fields), rejected);
  }
  assert.equal((await counts(db)).checks, 1);
  const first = await submit(db, ticket);
  await assert.rejects(submit(db, ticket), rejected);
  assert.deepEqual(await rows(db, 'select market, notice, withdrawn_at from mintea_registration.declarations where user_id=$1', [first]),
    [{ market: 'US', notice, withdrawn_at: null }]);
  await db.exec('update mintea_registration.launch set ca_outside_quebec_email=true');
  const second = await submit(db, await check(db, 'CA-excluding-QC'));
  await asUser(db, second, async () => {
    await db.exec('select public.withdraw_mintea_declaration()');
    await db.exec('select public.withdraw_mintea_declaration()');
  });
  assert.deepEqual(await rows(db, 'select user_id from mintea_registration.declarations where withdrawn_at is not null'), [{ user_id: second }]);
  assert.equal((await counts(db)).profiles, 5);
  assert.equal((await rows(db, 'select timezone from public.profiles where id=$1', [second]))[0].timezone, 'America/Toronto');
  assert.equal((await rows(db, 'select market from mintea_registration.declarations where user_id=$1', [second]))[0].market, 'CA-excluding-QC');
}));

test('expiry, cohort changes and capacity invalidate admissions without charging or losing earlier users', () => install(async db => {
  await db.exec('update mintea_registration.launch set us_email=true');
  const expired = await check(db);
  await db.exec("update mintea_registration.pending_signup set declared_at=clock_timestamp()-interval '15 minutes'");
  await assert.rejects(submit(db, expired), rejected);
  const prior = await check(db);
  assert.equal((await counts(db)).checks, 1);
  await db.exec('update mintea_registration.launch set us_email=false');
  assert.equal(await available(db), false);
  assert.equal((await counts(db)).checks, 0);
  await db.exec('update mintea_registration.launch set us_email=true');
  await assert.rejects(submit(db, prior), rejected);
  await db.exec('update mintea_registration.policy set activated=true, lifetime_limit=1');
  const first = await check(db), second = await check(db);
  const user = await submit(db, first);
  assert.equal(await available(db), false);
  assert.equal(await check(db), null);
  const state = await counts(db);
  await assert.rejects(submit(db, second), rejected);
  assert.deepEqual(await counts(db), state);
  assert.equal(state.used, 1);
  await db.query('delete from auth.users where id=$1', [user]);
  assert.equal((await counts(db)).declarations, 0);
  assert.equal((await counts(db)).used, 1);
}));
