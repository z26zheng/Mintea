import assert from 'node:assert/strict';
import { randomBytes, randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { startLocalGoTrue } from '../scripts/local-gotrue-fixture.mjs';

// These helpers exist only in a disposable DB. They expose flags and counts,
// never identities, email addresses, tickets, credentials or grant details.
const fixtureSql = `
  create function public.qa_signup_policy(p_us boolean, p_canada boolean) returns void
  language sql security definer set search_path = '' as $$
    update mintea_registration.launch set us_email=p_us, ca_outside_quebec_email=p_canada where singleton;
  $$;
  create function public.qa_signup_counts() returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'people', (select count(*) from auth.users),
      'identities', (select count(*) from auth.identities),
      'sessions', (select count(*) from auth.sessions),
      'profiles', (select count(*) from public.profiles),
      'homes', (select count(*) from public.households),
      'choices', (select count(*) from mintea_registration.declarations),
      'waiting', (select count(*) from mintea_registration.pending_signup));
  $$;
  revoke all on function public.qa_signup_policy(boolean,boolean),public.qa_signup_counts() from public,anon,authenticated;
  grant execute on function public.qa_signup_policy(boolean,boolean),public.qa_signup_counts() to service_role;
`;
const executable = process.env.MINTEA_LOCAL_AUTH_GOTRUE;
const local = process.env.MINTEA_LOCAL_ENROLLMENT_QA === '1';
test('GoTrue and PostgREST enforce the same signup hold without cutting off a returning customer', {
  skip: !local, timeout: 120000,
}, async t => {
  assert.ok(executable, 'Specify the reviewed local GoTrue binary.');
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(105000)]);
  await withLedgerFixture(async ({ client, service, edge, auth }) => {
    const rpc = async (caller, name, args) => {
      const { data, error } = await caller.rpc(name, args);
      assert.equal(error?.code, undefined, 'Unexpected status for ' + name);
      return data;
    };
    const totals = () => rpc(service, 'qa_signup_counts');
    const policy = (p_us, p_canada) => rpc(service, 'qa_signup_policy', { p_us, p_canada });
    const available = () => rpc(client(null), 'mintea_signup_open');
    const preflight = (market, adult = true) => rpc(client(null), 'begin_mintea_signup',
      { p_market: market, p_adult: adult, p_notice: 'manual-account-2026-12-28' });
    const send = async (endpoint, body, admin = false) => {
      const reply = await fetch(auth + endpoint, {
        signal, method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', Authorization: 'Bearer ' + (admin ? edge.serviceToken : edge.anonToken) },
        body: JSON.stringify(body),
      });
      const data = await reply.json();
      return { status: reply.status, session: Boolean(data.access_token && data.user?.id) };
    };
    const reader = () => ({ email: randomUUID() + '@example.test', password: randomBytes(24).toString('base64url') });
    const signup = (user, ticket) => send('/signup', { ...user, data: { timezone: 'America/Toronto', mintea_signup: ticket } });
    const denied = actual => {
      assert.ok([400, 403, 422, 500].includes(actual.status), 'The operation should be refused');
      assert.equal(actual.session, false);
    };
    const empty = { people: 0, identities: 0, sessions: 0, profiles: 0, homes: 0, choices: 0, waiting: 0 };
    assert.equal(await available(), false);
    assert.equal(await preflight('US'), null);
    assert.equal(await preflight('CA-excluding-QC'), null);
    denied(await signup(reader(), randomUUID()));
    denied(await send('/admin/users', { ...reader(), email_confirm: true }, true));
    denied(await send('/invite', { email: reader().email }, true));
    assert.deepEqual(await totals(), empty);

    await policy(true, false);
    assert.equal(await available(), true);
    assert.equal(await rpc(client(null), 'mintea_registration_available'), false);
    assert.equal(await preflight('CA-excluding-QC'), null);
    assert.equal(await preflight('QC'), null);
    assert.equal(await preflight('US', false), null);
    denied(await signup(reader()));
    const existing = reader();
    const first = await preflight('US');
    assert.equal(typeof first, 'string');
    assert.deepEqual(await signup(existing, first), { status: 200, session: true });
    denied(await signup(reader(), first));
    const one = { people: 1, identities: 1, sessions: 1, profiles: 1, homes: 1, choices: 1, waiting: 0 };
    assert.deepEqual(await totals(), one);
    const previous = await preflight('US');
    await policy(false, false);
    assert.equal(await available(), false);
    denied(await signup(reader(), previous));
    assert.deepEqual(await totals(), one);
    assert.deepEqual(await send('/token?grant_type=password', existing), { status: 200, session: true });
    assert.deepEqual(await totals(), { ...one, sessions: 2 });
    await policy(false, true);
    assert.equal(await preflight('US'), null);
    assert.equal(await preflight('CA-QC'), null);
    const second = await preflight('CA-excluding-QC');
    assert.deepEqual(await signup(reader(), second), { status: 200, session: true });
    assert.deepEqual(await totals(), { people: 2, identities: 2, sessions: 3, profiles: 2, homes: 2, choices: 2, waiting: 0 });
    await policy(false, false);
  }, signal, {
    fixtureSql, serviceAccess: true, edgeAccess: true,
    startAuth: options => startLocalGoTrue(options, resolve(executable), signal),
  });
});
