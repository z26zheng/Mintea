import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { setAlertEmailChoice } from './support/alertChoices.mjs';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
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
    const [db, { alertQuietHoursSnapshot }] = await Promise.all([
      import('../packages/core/src/db/notifications.ts'),
      import('../packages/core/src/domain/notifications.ts'),
    ]);
    return { ...db, alertQuietHoursSnapshot };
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

test('a delayed opt-in cannot undo a verified all-off on another login, including an absent topic', local, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers: { owner, member, outsider }, memberAgain, service }) => {
    const scope = await readerScope(service, member);
    const one = client(member), two = client(memberAgain);
    const read = api => alertClient.fetchAlertPreferences(api, member.id, signal);
    const choose = (api, kind, enabled, expected = null) =>
      alertClient.setAlertEmailPreference(api, { ...scope, kind, enabled, expected, reviewId: mailReviewId, expectedEmail: member.email }, signal);
    const allOff = () => alertClient.turnOffAllAlertEmails(two, member.id, scope.householdId, signal);
    await alertClient.setInAppAlertPreference(one, member.id, 'family-membership', false, signal);
    // The real consent procedure must bind the address shown to this reader.
    await assert.rejects(alertClient.setAlertEmailPreference(one, {
      ...scope, kind: 'family-membership', enabled: true, expected: null,
      reviewId: mailReviewId, expectedEmail: owner.email,
    }, signal), /Could not save the alert email/);
    assert.equal((await read(one)).some(row => row.email_enabled), false);
    await choose(one, 'family-membership', true);
    assert.equal((await read(one)).some(row => row.notification_kind === 'weekly-review'), false);

    // Hold the first client's already-serialized request before PostgREST.
    const started = Promise.withResolvers(), release = Promise.withResolvers();
    const delayed = client(member, transport => async (input, init) => {
      started.resolve();
      await release.promise;
      return transport(input, init);
    });
    const rejected = assert.rejects(choose(delayed, 'weekly-review', true), /Could not save the alert email/);
    let stopped;
    try {
      await started.promise;
      await allOff();
      stopped = await read(two);
      assert.deepEqual(stopped.map(row => row.notification_kind).sort(), topics);
      assert.ok(stopped.every(row => !row.email_enabled && row.email_choice_version));
      assert.equal(stopped.find(row => row.notification_kind === 'family-membership').in_app_enabled, false);
      assert.equal(stopped.find(row => row.notification_kind === 'weekly-review').in_app_enabled, false);
    } finally { release.resolve(); }
    await rejected;
    const ordered = rows => [...rows].sort((a, b) => a.notification_kind.localeCompare(b.notification_kind));
    assert.deepEqual(ordered(await read(one)), ordered(stopped));

    const version = async kind => (await read(one)).find(row => row.notification_kind === kind).email_choice_version;
    const before = await version('weekly-review');
    await allOff(); // Off-to-off still invalidates an earlier screen.
    await assert.rejects(choose(one, 'weekly-review', true, before), /Could not save/);
    const fresh = await version('weekly-review');
    assert.notEqual(fresh, before);
    await choose(one, 'weekly-review', true, fresh);
    const active = await version('weekly-review');
    assert.notEqual(active, fresh);
    await alertClient.setInAppAlertPreference(one, member.id, 'weekly-review', true, signal);
    await alertClient.setAlertQuietHours(one, { ...scope, start: '22:00', end: '07:00', expected: {} }, signal);
    assert.equal(await version('weekly-review'), active);
    await choose(two, 'weekly-review', false, before); // A stale opt-out is safe.
    await assert.rejects(choose(one, 'weekly-review', true, active), /Could not save/);
    const last = (await read(two)).find(row => row.notification_kind === 'weekly-review');
    assert.equal(last.in_app_enabled, true);
    assert.equal(last.email_enabled, false);
    assert.equal(last.quiet_hours_start, '22:00:00');

    await choose(one, 'budget', true, await version('budget'));
    const pref = () => one.from('notification_preferences');
    assert.equal((await pref().update({ notification_kind: 'renamed' }).eq('notification_kind', 'budget')).error?.code, '22023');
    assert.equal((await pref().delete().eq('notification_kind', 'budget')).error?.code, '42501');
    assert.equal((await pref().update({ email_enabled: true }).eq('notification_kind', 'weekly-review')).error?.code, '42501');
    assert.equal((await one.rpc('set_weekly_review_preference', { p_in_app_enabled: null, p_email_enabled: true })).error?.code, '42501');
    data(await pref().update({ email_choice_version: null }).eq('notification_kind', 'weekly-review'));
    assert.equal(await version('weekly-review'), last.email_choice_version);
    const request = { p_user_id: member.id, p_household_id: scope.householdId, p_kind: 'weekly-review',
      p_enabled: true, p_expected: last.email_choice_version };
    const save = (api, change = {}) => api.rpc('set_alert_email_preference', { ...request, ...change });
    for (const api of [client(owner), client(outsider), client(null), service, client({ ...member, session: randomUUID() })]) {
      assert.equal((await save(api)).error?.code, '42501');
    }
    assert.equal((await save(one, { p_household_id: randomUUID() })).error?.code, '42501');
    for (const change of [{ p_kind: null }, { p_kind: 'family-access' }, { p_kind: 'bill-due' }, { p_enabled: null }]) {
      assert.equal((await save(one, change)).error?.code, '22023');
    }
    assert.deepEqual((await read(two)).filter(row => row.email_enabled).map(row => row.notification_kind), ['budget']);
  }, signal, { serviceAccess: true, reviewedConsentFixture: false, app: 'https://app.example.com', project: 'https://project.example.com' });
});

test('an installed client stopping mail also retires delayed opt-ins on absent and already-off topics', local, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers: { owner, member }, memberAgain, service }) => {
    const old = client(member), current = client(memberAgain);
    const scope = await readerScope(service, member);
    const choose = (kind, expected = null) =>
      alertClient.setAlertEmailPreference(current, { ...scope, kind, enabled: true, expected, reviewId: mailReviewId, expectedEmail: member.email }, signal);
    const saved = () => alertClient.fetchAlertPreferences(current, member.id, signal);
    const patch = () => old.from('notification_preferences')
      .update({ email_enabled: false }).eq('user_id', member.id).eq('email_enabled', true).then(data);
    await choose('family-membership');
    await alertClient.setInAppAlertPreference(current, member.id, 'budget', false, signal);
    assert.deepEqual((await saved()).map(row => row.notification_kind).sort(), ['budget', 'family-membership']);
    await patch();
    const stopped = await saved();
    assert.deepEqual(stopped.map(row => row.notification_kind).sort(), topics);
    assert.ok(stopped.every(row => !row.email_enabled && row.email_choice_version));
    assert.equal(stopped.find(row => row.notification_kind === 'budget').in_app_enabled, false);
    assert.equal(stopped.find(row => row.notification_kind === 'weekly-review').in_app_enabled, false);
    for (const kind of ['budget', 'weekly-review']) await assert.rejects(choose(kind), /Could not save/);
    const weekly = rows => rows.find(row => row.notification_kind === 'weekly-review').email_choice_version;
    await patch(); // The old client can send its PATCH after the last topic is already off.
    await assert.rejects(choose('weekly-review', weekly(stopped)), /Could not save/);
    await choose('weekly-review', weekly(await saved()));
    const issued = weekly(await saved());
    data(await old.from('notification_preferences').upsert({
      user_id: member.id, notification_kind: 'budget', email_enabled: false,
    }));
    await alertClient.setInAppAlertPreference(old, member.id, 'budget', true, signal);
    const final = await saved();
    assert.equal(weekly(final), issued);
    assert.deepEqual(final.filter(row => row.email_enabled).map(row => row.notification_kind), ['weekly-review']);
    assert.deepEqual(await alertClient.fetchAlertPreferences(client(owner), owner.id, signal), []);
  }, signal, { serviceAccess: true, reviewedConsentFixture: false, app: 'https://app.example.com', project: 'https://project.example.com' });
});

// Hold an opt-in after it takes the reader lock but before it commits.
// A legacy filtered UPDATE has already taken a statement snapshot at this
// point. Waiting on the lock alone can make it report a false success.
const conflictingChoice = `
  create table public.fixture_choice_release (finished boolean primary key);
  revoke all on public.fixture_choice_release from public,anon,authenticated;
  create function public.fixture_pause_enable() returns trigger
  language plpgsql security definer set search_path = '' as $$
  declare
    deadline timestamptz := clock_timestamp() + interval '6 seconds';
  begin
    perform pg_advisory_xact_lock(151,955);
    while not exists (select 1 from public.fixture_choice_release) loop
      if clock_timestamp() >= deadline then raise exception 'No release of concurrent opt-in'; end if;
      perform pg_sleep(0.01);
    end loop;
    return new;
  end;
  $$;
  create trigger pause_enable after insert or update on public.notification_preferences
    for each row when (new.email_enabled) execute function public.fixture_pause_enable();
  create function public.fixture_choice_stage() returns text
  language sql security definer set search_path = '' as $$
    select case when exists (
        select 1 from pg_locks holder join pg_locks waiter on not waiter.granted
        where holder.locktype = 'advisory' and holder.classid = 151 and holder.objid = 955
          and holder.granted and holder.pid = any(pg_blocking_pids(waiter.pid))
      ) then 'blocked'
      when not pg_try_advisory_xact_lock(151,955) then 'active' else 'idle' end;
  $$;
  revoke all on function public.fixture_choice_stage(),public.fixture_pause_enable() from public,anon,authenticated;
  grant execute on function public.fixture_choice_stage() to service_role;
`;

test('an installed opt-out cannot report success from an older snapshot during a concurrent enrollment', local, async ({ signal }) => {
  await withLedgerFixture(async ({ client, readers: { member }, memberAgain, service }) => {
    const old = client(member), current = client(memberAgain);
    const scope = await readerScope(service, member);
    const patch = () => old.from('notification_preferences')
      .update({ email_enabled: false }).eq('user_id', member.id).eq('email_enabled', true);
    const enable = current.rpc('set_alert_email_preference', {
      p_user_id: member.id, p_household_id: scope.householdId,
      p_kind: 'weekly-review', p_enabled: true, p_expected: null,
    }).then(reply => reply);
    let pending, replied = false;
    try {
      for (let i = 0; data(await service.rpc('fixture_choice_stage')) !== 'active'; i++) {
        assert.ok(i < 200, 'opt-in did not take the reader lock');
        await delay(10, undefined, { signal });
      }
      pending = patch().then(response => { replied = true; return response; });
      for (let i = 0; !replied && data(await service.rpc('fixture_choice_stage')) !== 'blocked'; i++) {
        assert.ok(i < 200, 'concurrent opt-out did not arrive');
        await delay(10, undefined, { signal });
      }
    } finally {
      data(await service.from('fixture_choice_release').insert({ finished: true }));
      data(await enable);
    }
    const saved = () => alertClient.fetchAlertPreferences(current, member.id, signal);
    assert.equal((await saved()).some(row => row.email_enabled), true);
    assert.equal((await pending).error?.code, '40001');
    data(await patch());
    const reloaded = await saved();
    assert.equal(reloaded.length, topics.length);
    assert.ok(reloaded.every(row => !row.email_enabled && row.email_choice_version));
  }, signal, { serviceAccess: true, app: 'https://app.example.com', project: 'https://project.example.com', fixtureSql: conflictingChoice });
});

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
  }, signal, { serviceAccess: true, app: 'https://app.example.com', project: 'https://project.example.com' });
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
  const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', replyTo: fixtureReplyTo, apiKey: 'local-only' };
  const admin = {
    from: service.from.bind(service), rpc: service.rpc.bind(service),
    auth: { admin: { async getUserById(id) {
      assert.equal(id, reader.id);
      return { data: { user: { id, email: reader.email, email_confirmed_at: new Date().toISOString() } }, error: null };
    } } },
  };
  const options = {
    env: name => ({ MINTEA_APP_URL: 'https://app.example.com', SUPABASE_URL: 'https://project.example.com',
      MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32) })[name],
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
    data(await api.from('notification_preferences').upsert({
      user_id: member.id, notification_kind: 'family-membership', in_app_enabled: true,
    }));
    const optIn = enabled => setAlertEmailChoice(api, member.id, scope.householdId, 'family-membership', enabled);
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
  }, signal, { serviceAccess: true, app: 'https://app.example.com', project: 'https://project.example.com', fixtureSql });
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
        user_id: reader.id, notification_kind: 'family-membership', in_app_enabled: true,
      }));
      await setAlertEmailChoice(api, reader.id, scope.householdId, 'family-membership', true);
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
  }, signal, { serviceAccess: true, app: 'https://app.example.com', project: 'https://project.example.com', fixtureSql });
});
