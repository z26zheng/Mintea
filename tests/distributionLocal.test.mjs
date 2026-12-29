import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import test from 'node:test';
import { startLocalGoTrue } from '../scripts/local-gotrue-fixture.mjs';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { origin, readyForDistribution, release } from '../scripts/verify-production-readiness.mjs';
import { notificationMailReviewSql } from './support/notificationMailCapacity.mjs';

const revision = 'dc'.repeat(20);
const version = release + '@' + revision;

// Available only inside this disposable fixture. Switches change after
// publication and may change during the check itself. Keep capacity at
// zero so an open market still reports that signup is unavailable.
const fixtureSql = `
  update mintea_registration.policy set activated = true, lifetime_limit = 0;
  create function public.qa_change_distribution(p_setting text) returns void
  language plpgsql security definer set search_path = '' as $$
  begin
    update mintea_deploy.backend set revision = case p_setting
      when 'unpublished' then null when 'changed' then repeat('f',40) else '${revision}' end;
    update mintea_registration.launch set us_email = p_setting = 'us', ca_outside_quebec_email = p_setting = 'ca';
    update mintea_property_estimates.policy set enabled = p_setting = 'property';
    update mintea_receipt_budget.policy set privacy_hold = p_setting <> 'receipts';
    update bill_concierge.settings set enabled = p_setting = 'assistance';
    perform mintea_bridge.set_activity_enabled(p_setting = 'bridge');
    insert into public.native_push_projects (id, enabled)
      values ('52656252-0000-4000-8000-000000000001', p_setting = 'push')
      on conflict (id) do update set enabled = excluded.enabled;
    delete from mintea_mail.optional_sender_review;
    if p_setting = 'mail' then
      ${notificationMailReviewSql()}
    end if;
  end;
  $$;
  revoke all on function public.qa_change_distribution(text) from public, anon, authenticated;
  grant execute on function public.qa_change_distribution(text) to service_role;
`;

test('web and store readiness reflect the current holds even when signup is at capacity and the publication marker still matches', {
  skip: process.env.MINTEA_LOCAL_ENROLLMENT_QA !== '1', timeout: 120000,
}, async t => {
  const executable = process.env.MINTEA_LOCAL_AUTH_GOTRUE;
  assert.ok(executable, 'Specify the reviewed local GoTrue binary.');
  const signal = AbortSignal.any([t.signal, AbortSignal.timeout(105000)]);
  await withLedgerFixture(async ({ edge, service, auth }) => {
    const change = async setting => {
      const { error } = await service.rpc('qa_change_distribution', { p_setting: setting });
      assert.equal(error?.code, undefined, 'Changing fictional setting ' + setting);
    };
    const env = { GITHUB_SHA: revision, EXPO_PUBLIC_SUPABASE_URL: origin, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture' };
    const check = async (during, atFinalRead) => {
      const reads = [];
      const result = await readyForDistribution(env, async (input, init) => {
        const url = new URL(input);
        assert.equal(url.origin, origin);
        if (init.method === 'OPTIONS') return new Response(null, { headers: { 'x-mintea-release': version } });
        if (init.method === 'POST') {
          assert.ok(url.pathname.startsWith('/functions/v1/connect-'));
          return new Response(null, { status: 401 });
        }
        assert.equal(init.method, 'GET');
        assert.deepEqual(init.headers, { apikey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY });
        assert.equal(init.credentials, 'omit');
        assert.equal(init.cache, 'no-store');
        assert.equal(init.redirect, 'error');
        assert.equal(url.search, '');
        reads.push(url.pathname);
        if (url.pathname === '/auth/v1/settings') {
          if (during) await change(during);
          return fetch(auth + '/settings', init);
        }
        if (atFinalRead && url.pathname.endsWith('mintea_distribution_version')) await change(atFinalRead);
        const reply = await edge.transport(edge.origin + url.pathname, init);
        assert.equal(reply.status, 200, url.pathname);
        if (url.pathname.endsWith('signup_open') || url.pathname.endsWith('registration_available')) {
          assert.equal(await reply.clone().json(), false, 'signup at capacity');
        }
        return reply;
      });
      assert.equal(reads.at(-1), '/rest/v1/rpc/mintea_distribution_version');
      return result;
    };
    await change('closed');
    assert.equal(await check(), true);
    for (const setting of ['us', 'ca', 'property', 'receipts', 'assistance', 'bridge', 'push', 'mail']) {
      await change('closed');
      assert.equal(await check(setting), false, setting + ' changed mid-check');
      assert.equal(await check(), false, setting + ' already open');
    }
    await change('closed');
    assert.equal(await check(), true);
    // Simulate a rollout beginning after the second ordinary revision read.
    for (const setting of ['unpublished', 'changed', 'push']) {
      await change('closed');
      assert.equal(await check(undefined, setting), false, setting + ' after the second ordinary marker');
    }
  }, signal, {
    fixtureSql, serviceAccess: true, edgeAccess: true,
    startAuth: options => startLocalGoTrue(options, resolve(executable), signal, {
      mail: { GOTRUE_DISABLE_SIGNUP: 'true', GOTRUE_MAILER_AUTOCONFIRM: 'false' },
    }),
  });
});
