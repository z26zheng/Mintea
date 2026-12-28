import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { dispatchAccessNotices } from '../supabase/functions/notification-dispatch/access.ts';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';

const enabled = process.env.MINTEA_LOCAL_LEDGER_QA === '1';
const local = { skip: !enabled, timeout: 120_000 };
const topics = ['budget', 'connection-health', 'family-membership', 'weekly-review'];
const data = (reply) => {
  assert.ifError(reply.error);
  return reply.data;
};

async function loadAlertClient() {
  // The app resolves internal TypeScript imports without extensions. Scope the
  // same resolution to core while loading the real helpers for these tests.
  const core = new URL('../packages/core/src/', import.meta.url).href;
  const hooks = registerHooks({
    resolve(specifier, context, nextResolve) {
      if (context.parentURL?.startsWith(core) && /^\.\.?\//.test(specifier) && !/\.[a-z]+$/i.test(specifier)) {
        return nextResolve(specifier + '.ts', context);
      }
      return nextResolve(specifier, context);
    },
  });
  try {
    const [{ fetchAlertPreferences, setAlertQuietHours }, { alertQuietHoursSnapshot }] = await Promise.all([
      import('../packages/core/src/db/notifications.ts'),
      import('../packages/core/src/domain/notifications.ts'),
    ]);
    return { fetchAlertPreferences, setAlertQuietHours, alertQuietHoursSnapshot };
  } finally {
    hooks.deregister();
  }
}

const alertClient = enabled ? await loadAlertClient() : null;

async function readerScope(service, reader) {
  const profile = data(await service.from('profiles').select('household_id').eq('id', reader.id).single());
  const household = data(await service.from('households').select('timezone').eq('id', profile.household_id).single());
  return { userId: reader.id, householdId: profile.household_id, timeZone: household.timezone };
}

function preferences(service, userId) {
  return service.from('notification_preferences').select(
    'notification_kind, quiet_hours_start, quiet_hours_end, timezone, email_enabled, in_app_enabled, email_consent_id',
  ).eq('user_id', userId).order('notification_kind').then(data);
}

async function snapshot(api, userId, signal) {
  return alertClient.alertQuietHoursSnapshot(await alertClient.fetchAlertPreferences(api, userId, signal));
}

function quietHoursRequest(scope, start, end, expected) {
  return { p_user_id: scope.userId, p_household_id: scope.householdId, p_timezone: scope.timeZone,
    p_start: start, p_end: end, p_expected: expected };
}

test('quiet hours preserve consent and defaults and reject stale or out-of-scope edits', local, async ({ signal }) => {
  await withLedgerFixture(async ({ client, readers: { owner, member, outsider }, service }) => {
    const scope = await readerScope(service, owner);
    const outside = await readerScope(service, outsider);
    const api = client(owner);
    const seed = (user, records) => service.from('notification_preferences')
      .insert(records.map((record) => ({ user_id: user.id, ...record }))).then(data);
    const legacyZone = 'America/Toronto';
    data(await api.rpc('set_alert_quiet_hours', quietHoursRequest(scope, null, null, {})));
    assert.deepEqual(await preferences(service, owner.id), [], 'clearing absent quiet hours does not create settings');
    await seed(owner, [
      { notification_kind: 'connection-health', email_enabled: true, in_app_enabled: false,
        timezone: legacyZone, quiet_hours_start: '21:00', quiet_hours_end: null },
      { notification_kind: 'family-membership', email_enabled: false, in_app_enabled: false, timezone: scope.timeZone },
      { notification_kind: 'family-sharing', email_enabled: false, in_app_enabled: false,
        timezone: legacyZone, quiet_hours_start: '20:00', quiet_hours_end: '07:00' },
    ]);
    await seed(member, [
      { notification_kind: 'budget', email_enabled: true, in_app_enabled: false,
        timezone: legacyZone, quiet_hours_start: '19:00', quiet_hours_end: '05:00' },
    ]);
    const original = await preferences(service, owner.id);
    const otherBefore = await preferences(service, member.id);
    const consent = original.find((row) => row.notification_kind === 'connection-health').email_consent_id;
    assert.ok(consent);
    const expected = await snapshot(api, owner.id, signal);
    assert.deepEqual(expected, { 'connection-health': ['21:00:00', null, legacyZone] });

    await alertClient.setAlertQuietHours(api, { ...scope, start: '22:00', end: '06:00', expected }, signal);
    const saved = await preferences(service, owner.id);
    const selected = saved.filter((row) => topics.includes(row.notification_kind));
    assert.deepEqual(selected.map(({ notification_kind, email_enabled, in_app_enabled, email_consent_id }) =>
      [notification_kind, email_enabled, in_app_enabled, email_consent_id]), [
      ['budget', false, true, null],
      ['connection-health', true, false, consent],
      ['family-membership', false, false, null],
      ['weekly-review', false, false, null],
    ]);
    const savedSnapshot = await snapshot(api, owner.id, signal);
    assert.deepEqual(savedSnapshot, Object.fromEntries(topics.map((kind) => [kind, ['22:00:00', '06:00:00', scope.timeZone]])));

    const request = quietHoursRequest(scope, '23:00', '05:00', savedSnapshot);
    const reject = async (caller, args, code, message) => {
      const { error } = await caller.rpc('set_alert_quiet_hours', args);
      assert.equal(error?.code, code);
      if (message) assert.equal(error.message, message);
    };
    const accountError = 'Verify your account to set quiet hours.';
    const scopeError = 'Refresh your household and time zone before saving quiet hours.';
    const clockError = 'Review both quiet hours times.';
    const staleError = 'Quiet hours changed. Review the saved times and try again.';
    await reject(client(null), request, '42501');
    await reject(client(member), request, '42501', accountError);
    await reject(api, { ...request, p_household_id: outside.householdId }, '42501', scopeError);
    const wrongZone = scope.timeZone === legacyZone ? 'UTC' : legacyZone;
    await reject(api, { ...request, p_timezone: wrongZone }, '42501', scopeError);
    await reject(api, { ...request, p_expected: expected }, '40001', staleError);
    for (const fields of [{ p_start: '24:00' }, { p_start: '9:00' }, { p_start: '05:00' }, { p_end: null }, { p_expected: [] }]) {
      await reject(api, { ...request, ...fields }, '22023', clockError);
    }
    assert.deepEqual(await preferences(service, owner.id), saved);
    assert.deepEqual(await preferences(service, member.id), otherBefore);

    // Competing saves from the same review must leave one complete schedule.
    const submissions = [request, { ...request, p_start: '21:30', p_end: '03:30' }];
    const replies = await Promise.all(submissions.map((args) => api.rpc('set_alert_quiet_hours', args)));
    assert.equal(replies.filter(({ error }) => !error).length, 1);
    assert.equal(replies.find(({ error }) => error).error.message, staleError);
    const winner = submissions[replies.findIndex(({ error }) => !error)];
    const latest = await snapshot(api, owner.id, signal);
    assert.deepEqual(latest, Object.fromEntries(topics.map((kind) => [kind, [`${winner.p_start}:00`, `${winner.p_end}:00`, scope.timeZone]])));

    assert.equal(data(await api.rpc('set_reviewed_reporting_timezone', {
      p_user_id: owner.id, p_household_id: scope.householdId, p_expected_timezone: scope.timeZone, p_timezone: wrongZone,
    })), true);
    await reject(api, quietHoursRequest(scope, null, null, latest), '42501', scopeError);
    await alertClient.setAlertQuietHours(api, { ...scope, timeZone: wrongZone, start: null, end: null, expected: latest }, signal);
    assert.deepEqual(await snapshot(api, owner.id, signal), {});
    assert.deepEqual(await preferences(service, owner.id), saved.map((record) => topics.includes(record.notification_kind)
      ? { ...record, quiet_hours_start: null, quiet_hours_end: null } : record));
    assert.deepEqual(await preferences(service, member.id), otherBefore);
  }, signal, { serviceAccess: true });
});

// Choose fixed UTC offsets so each branch can run at any time of day and
// without setting the host clock. Leave at least 15 minutes from midnight.
const fixtureSql = `
  create function public.fixture_alert_window_zone(p_household uuid, p_before_midnight boolean) returns text
  language plpgsql security definer set search_path = '' as $$
  declare chosen text;
  begin
    select zone.name into strict chosen from pg_catalog.pg_timezone_names zone
      cross join lateral (select (statement_timestamp() at time zone zone.name)::time as value) local
      where zone.name ~ '^Etc/GMT([+-][0-9]+)?$'
        and case when p_before_midnight then local.value between '22:15'::time and '23:45'::time
          else local.value between '00:15'::time and '01:45'::time end
      order by zone.name limit 1;
    update public.households set timezone = chosen where id = p_household;
    return chosen;
  end;
  $$;
  create function public.fixture_alert_push_status(p_notice uuid, p_recipient uuid, p_household uuid) returns text
  language sql stable security definer set search_path = '' as $$
    select public.native_push_source_status(p_notice, 1, p_recipient, p_household, true);
  $$;
  revoke all on function public.fixture_alert_window_zone(uuid,boolean),
    public.fixture_alert_push_status(uuid,uuid,uuid) from public;
  grant execute on function public.fixture_alert_window_zone(uuid,boolean),
    public.fixture_alert_push_status(uuid,uuid,uuid) to service_role;
`;

function mailFixture(service, reader, householdId) {
  const seed = async () => data(await service.from('notifications').insert({
    household_id: householdId, recipient_user_id: reader.id, notification_key: 'fixture:' + randomUUID(),
    notification_class: 'event', notification_kind: 'family-membership', severity: 'info', icon: 'people',
    title: 'Fixture', message: 'Fixture', action_label: 'Open', href: '/family',
  }).select('id,notification_key').single());
  const provider = [];
  const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', apiKey: 'local-only' };
  const admin = {
    from: service.from.bind(service), rpc: service.rpc.bind(service),
    auth: { admin: { async getUserById(id) {
      assert.equal(id, reader.id);
      return { data: { user: { id, email: reader.email, email_confirmed_at: new Date().toISOString() } }, error: null };
    } } },
  };
  const options = {
    env: name => ({ MINTEA_APP_URL: 'https://app.example.com', SUPABASE_URL: 'https://project.example.com',
      MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32) })[name],
    fetcher: async (_url, init) => {
      const id = randomUUID();
      provider.push({ ...JSON.parse(init.body), providerId: id });
      return Response.json({ id });
    },
  };
  const check = () => dispatchRecipient({ admin, userId: reader.id, householdId }, config, options);
  return { seed, provider, check, access: () => dispatchAccessNotices(admin, config, options) };
}

test('quiet hours allow essential Family mail and never replay a handled alert or a previous opt-in', local, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers: { owner, member }, service }) => {
    const api = client(member);
    const scope = await readerScope(service, member);
    scope.timeZone = data(await service.rpc('fixture_alert_window_zone', {
      p_household: scope.householdId, p_before_midnight: true,
    }));
    const optIn = enabled => api.from('notification_preferences').upsert({
      user_id: member.id, notification_kind: 'family-membership', email_enabled: enabled, in_app_enabled: true,
    }).then(data);
    await optIn(true);
    await alertClient.setAlertQuietHours(api, { ...scope, start: '22:00', end: '07:00', expected: {} }, signal);
    const { seed, provider, check, access } = mailFixture(service, member, scope.householdId);
    const retired = await seed();
    assert.equal((await check()).attempted, 0);
    await optIn(false);
    await optIn(true);
    const read = await seed(), dismissed = await seed();
    assert.equal((await check()).attempted, 0);
    assert.equal(provider.length, 0);

    data(await client(owner).rpc('update_family_member_role', { p_user_id: member.id, p_role: 'owner' }));
    assert.equal((await access()).sent, 1);
    assert.equal((await access()).attempted, 0);
    assert.deepEqual(provider.map(message => [message.to, message.subject, message.headers]),
      [[member.email, 'Mintea security notice', undefined]]);

    const now = new Date().toISOString();
    for (const [notice, state] of [[read, { read_at: now }], [dismissed, { dismissed_at: now }]]) {
      data(await api.from('notification_states').insert({ user_id: member.id, household_id: scope.householdId,
        notification_key: notice.notification_key, ...state }));
    }
    await alertClient.setAlertQuietHours(api, { ...scope, start: null, end: null,
      expected: await snapshot(api, member.id, signal) }, signal);
    const ids = [retired.id, read.id, dismissed.id];
    data(await service.from('notification_deliveries').update({ available_at: new Date(0).toISOString() }).in('notification_id', ids));
    assert.equal((await check()).sent, 0);
    const outcomes = data(await service.from('notification_deliveries').select('status').in('notification_id', ids));
    assert.deepEqual(outcomes.map(row => row.status), ['suppressed', 'suppressed', 'suppressed']);
    assert.equal(provider.length, 1);
    await seed();
    assert.equal((await check()).sent, 1, 'the essential message did not spend the optional allowance');
    assert.equal(provider.length, 2);
    assert.equal(provider[1].headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
  }, signal, { serviceAccess: true, fixtureSql });
});

test('saved overnight hours defer email and supported push without spending an email attempt', local, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers: { owner, outsider }, service }) => {
    for (const [reader, beforeMidnight] of [[owner, true], [outsider, false]]) {
      const scope = await readerScope(service, reader);
      scope.timeZone = data(await service.rpc('fixture_alert_window_zone', {
        p_household: scope.householdId, p_before_midnight: beforeMidnight,
      }));
      const api = client(reader);
      data(await api.from('notification_preferences').upsert({
        user_id: reader.id, notification_kind: 'family-membership', email_enabled: true, in_app_enabled: true,
      }));
      await alertClient.setAlertQuietHours(api, { ...scope, start: '22:00', end: '06:00', expected: {} }, signal);
      const { seed, provider, check } = mailFixture(service, reader, scope.householdId);
      const notice = await seed();
      const delivery = () => service.from('notification_deliveries').select('id,status,attempts,last_error,available_at,provider_id')
        .eq('notification_id', notice.id).single().then(data);
      const push = () => service.rpc('fixture_alert_push_status', {
        p_notice: notice.id, p_recipient: reader.id, p_household: scope.householdId,
      }).then(data);

      assert.equal(await push(), 'quiet');
      assert.deepEqual(await check(), { attempted: 0, sent: 0, suppressed: 0, failed: 0 });
      const delayed = await delivery();
      assert.equal(delayed.status, 'pending');
      assert.equal(delayed.attempts, 0);
      assert.equal(delayed.last_error, 'Held for quiet hours');
      assert.ok(Date.parse(delayed.available_at) > Date.now());
      assert.deepEqual(provider, []);

      await alertClient.setAlertQuietHours(api, { ...scope, start: null, end: null,
        expected: await snapshot(api, reader.id, signal) }, signal);
      assert.equal(await push(), 'ready');
      data(await service.from('notification_deliveries').update({ available_at: new Date(0).toISOString() }).eq('id', delayed.id));
      assert.deepEqual(await check(), { attempted: 1, sent: 1, suppressed: 0, failed: 0 });
      const sent = await delivery();
      assert.equal(sent.attempts, 1);
      assert.equal(provider.length, 1);
      assert.equal(sent.provider_id, provider[0].providerId);
      assert.equal(provider[0].to, reader.email);
    }
  }, signal, { serviceAccess: true, fixtureSql });
});
