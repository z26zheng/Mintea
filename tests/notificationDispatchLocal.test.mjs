import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { toIsoDateInTimeZone } from '../packages/core/src/domain/dates.ts';
import { assessConnection } from '../packages/core/src/domain/connectionHealth.ts';
import { buildDerivedNotifications } from '../packages/core/src/domain/notifications.ts';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { refreshNotificationConditions } from '../supabase/functions/_shared/notificationEvaluation.ts';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';
import { enableWeeklyReviewEmail, setAlertEmailChoice } from './support/alertChoices.mjs';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';

// Only PostgREST is real. Neither the Auth adapter nor the provider stub has a network path.
const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', replyTo: fixtureReplyTo, apiKey: 'local-only' };
const env = name => ({
  SUPABASE_URL: 'https://mintea.example.com',
  MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
  MINTEA_APP_URL: 'https://accounts.example.com',
})[name];
const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const enabled = process.env.MINTEA_LOCAL_LEDGER_QA === '1';
const digest = value => createHash('sha256').update(value).digest('hex');
const unsubscribeDigest = body => {
  const url = new URL(body.headers['List-Unsubscribe'].slice(1, -1));
  const token = url.searchParams.get('token');
  assert.match(token, /^[0-9a-f]{64}$/);
  return digest(token);
};

async function fixture(service, reader, count) {
  const alertSources = ['family-membership','connection-health','budget','weekly-review'];
  const { household_id: householdId } = data(await service.from('profiles')
    .select('household_id').eq('id', reader.id).single());
  data(await service.from('notification_preferences').upsert(alertSources.map(kind => ({
    user_id: reader.id, notification_kind: kind, email_enabled: kind === 'family-membership', in_app_enabled: true,
  }))));
  const seed = async n => data(await service.from('notifications').insert(Array.from({ length: n }, () => ({
    household_id: householdId, recipient_user_id: reader.id, notification_key: randomUUID(),
    notification_kind: 'family-membership', notification_class: 'event', severity: 'info', icon: 'people',
    title: 'PRIVATE FAMILY NAME', message: 'PRIVATE ACCOUNT NUMBER', action_label: 'Open', href: '/family',
  }))));
  if (count) await seed(count);
  let checks = 0;
  let verified = true;
  const admin = {
    from: service.from.bind(service), rpc: service.rpc.bind(service),
    auth: { admin: { async getUserById(user) {
      assert.equal(user, reader.id);
      checks++;
      return { data: { user: { id: user, email: reader.email, email_confirmed_at: verified ? new Date().toISOString() : null } },
        error: null };
    } } },
  };
  return {
    seed, scope: { admin, userId: reader.id, householdId }, checks: () => checks,
    verify: value => { verified = value; },
    deliveries: async () => data(await service.from('notification_deliveries')
      .select('id,notification_version,status,attempts,provider_id,last_error').eq('recipient_user_id', reader.id)),
  };
}

test('two real concurrent dispatchers drain a 25-alert page with only one private email, then the recipient can stop future mail', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers, service }) => {
    const owner = await fixture(service, readers.owner, 25);
    const second = await fixture(service, readers.member, 1);
    const sent = [];
    const options = { env, fetcher: (url, init) => {
      assert.equal(url, 'https://api.resend.com/emails');
      const body = JSON.parse(init.body);
      assert.doesNotMatch(init.body, /PRIVATE FAMILY NAME|PRIVATE ACCOUNT NUMBER/);
      assert.equal(body.headers['List-Unsubscribe-Post'], 'List-Unsubscribe=One-Click');
      assert.match(body.html, /notifications\?pane=preferences/);
      sent.push(body);
      return Promise.resolve(Response.json({ id: randomUUID() }));
    } };
    const dispatch = scope => dispatchRecipient(scope, config, options);
    await assert.rejects(dispatchRecipient(owner.scope, config, { ...options, env: () => undefined }));
    assert.equal(owner.checks(), 0);
    const results = await Promise.all([dispatch(owner.scope), dispatch(owner.scope)]);
    assert.equal(results.reduce((sum, result) => sum + result.sent, 0), 1);
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, readers.owner.email);
    assert.ok(owner.checks() <= 2, 'no per-alert Auth calls');
    const deliveries = await owner.deliveries();
    assert.equal(deliveries.filter(item => item.status === 'sent' && item.provider_id).length, 1);
    assert.equal(deliveries.filter(item => item.status === 'suppressed' &&
      item.last_error === 'Shared alert email limit reached').length, 24);
    assert.equal((await dispatch(second.scope)).sent, 1);
    assert.equal(sent[1].to, readers.member.email);
    assert.equal((await dispatch(owner.scope)).attempted, 0);

    const url = new URL(sent[0].headers['List-Unsubscribe'].slice(1,-1));
    assert.equal(url.pathname, '/functions/v1/notification-email-feedback/unsubscribe');
    const token = url.searchParams.get('token');
    assert.match(token, /^[a-f0-9]{64}$/);
    const p_token_digest = createHash('sha256').update(token).digest('hex');
    const stop = api => api.rpc('unsubscribe_notification_email', { p_token_digest });
    assert.equal((await stop(client(readers.owner))).error?.code, '42501');
    await owner.seed(1);
    assert.equal(data(await stop(service)), true);
    assert.equal(data(await stop(service)), false);
    assert.equal((await dispatch(owner.scope)).attempted, 0);
    await owner.seed(1);
    assert.equal((await owner.deliveries()).length, 26);
    assert.equal((await owner.deliveries()).filter(item => item.status === 'pending').length, 0);
    assert.equal(sent.length, 2);
    const choice = async reader => data(await client(reader).from('notification_preferences').select('email_enabled,in_app_enabled')
      .eq('user_id', reader.id).eq('notification_kind','family-membership').single());
    assert.deepEqual(await choice(readers.owner), { email_enabled: false, in_app_enabled: true });
    assert.deepEqual(await choice(readers.member), { email_enabled: true, in_app_enabled: true });
  }, signal, { serviceAccess: true });
});

test('a lost provider reply retries the same message and cannot open another slot', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ readers, service }) => {
    const owner = await fixture(service, readers.owner, 1);
    const attempts = [];
    const providerId = randomUUID();
    const dispatch = () => dispatchRecipient(owner.scope, config, { env, fetcher: async (_url, init) => {
      attempts.push({ body: init.body, key: new Headers(init.headers).get('idempotency-key') });
      if (attempts.length === 1) throw new Error('Synthetic lost response');
      return Response.json({ id: providerId });
    } });
    owner.verify(false);
    assert.equal((await dispatch()).failed, 1);
    assert.equal(attempts.length, 0);
    owner.verify(true);
    const due = () => service.from('notification_deliveries').update({ available_at: new Date(0).toISOString() })
      .eq('recipient_user_id', readers.owner.id).eq('status', 'failed').then(data);
    await due();
    assert.equal((await dispatch()).failed, 1);
    assert.equal(attempts.length, 1);
    await owner.seed(1);
    assert.equal((await dispatch()).suppressed, 1);
    await due();
    assert.equal((await dispatch()).sent, 1);
    assert.equal(attempts.length, 2);
    assert.ok(attempts[0].key);
    assert.deepEqual(attempts[0], attempts[1]);
    const queue = await owner.deliveries();
    assert.equal(queue.filter(item => item.provider_id === providerId).length, 1);
    assert.equal(queue.filter(item => item.status === 'suppressed').length, 1);

    // A release can change the body during the provider's idempotency window.
    // Retire the conflicting retry without ever submitting the altered bytes.
    const member = await fixture(service, readers.member, 1);
    const lost = async () => { throw new Error('Uncertain response'); };
    assert.equal((await dispatchRecipient(member.scope, config, { env, fetcher: lost })).failed, 1);
    data(await service.from('notification_deliveries').update({ available_at: new Date(0).toISOString() })
      .eq('recipient_user_id', readers.member.id).eq('status', 'failed'));
    let calls = 0;
    const nextSite = 'https://changed.example.com';
    const nextReview = randomUUID();
    const runAtSite = review => dispatchRecipient(member.scope, config, {
      env: key => key === 'MINTEA_APP_URL' ? nextSite : key === 'MINTEA_OPTIONAL_EMAIL_REVIEW_ID' ? review : env(key),
      fetcher: () => { calls++; return Response.json({ id: randomUUID() }); },
    });
    const mismatched = await runAtSite(mailReviewId);
    assert.equal(mismatched.deferred, 1);
    assert.equal(calls, 0);
    data(await service.rpc('fixture_replace_mail_review', { p_review: nextReview, p_app: nextSite }));
    const changed = await runAtSite(nextReview);
    assert.equal(changed.suppressed, 1);
    assert.equal(calls, 0);
  }, signal, { serviceAccess: true, fixtureSql: `
    create function public.fixture_replace_mail_review(p_review uuid,p_app text) returns void
    language sql security definer set search_path = '' as $$
      update mintea_mail.optional_sender_review set review_id=p_review,app_origin=p_app where singleton;
    $$;
    revoke all on function public.fixture_replace_mail_review(uuid,text) from public,anon,authenticated;
    grant execute on function public.fixture_replace_mail_review(uuid,text) to service_role;
  ` });
});

test('a later critical connection beats a full page of routine alerts and stale callers cannot consume a new household queue', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers, service }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 26);
    const request = { p_recipient_user_id: owner.id, p_household_id: view.scope.householdId };
    const page = async args => data(await service.rpc('notification_email_page', args));
    const anotherHome = { ...request, p_household_id: randomUUID() };
    assert.deepEqual(await page(anotherHome), []);
    const [first] = await page(request);
    const staleClaim = { p_sender_review_id: mailReviewId,
      ...request, p_delivery_id: first.id, p_attempt: 1, p_version: first.notification_version,
      p_email: owner.email, p_token_digest: digest('receipt'), p_payload_digest: digest('message'),
    };
    assert.equal(data(await service.rpc('begin_notification_email_handoff', { ...staleClaim, ...anotherHome })), 'skipped');
    assert.equal((await client(owner).rpc('begin_notification_email_handoff', staleClaim)).error?.code, '42501');
    assert.ok((await view.deliveries()).every(row => row.status === 'pending' && row.attempts === 0));

    data(await service.from('notification_preferences').update({ email_enabled: true })
      .eq('user_id', owner.id).eq('notification_kind', 'connection-health'));
    data(await service.from('plaid_items').insert({
      household_id: view.scope.householdId, owner_user_id: owner.id, plaid_item_id: randomUUID(),
      plaid_environment: 'sandbox', status: 'login_required',
    }));
    const sent = [];
    const dispatch = () => dispatchRecipient(view.scope, config, { env, fetcher: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: randomUUID() });
    } });
    // Both workers see the proposed winner. Deliberately try the stale
    // lower-priority claim before the first winner reaches the database.
    const rpc = view.scope.admin.rpc;
    let challenged = false;
    view.scope.admin.rpc = (name, args) => {
      if (name !== 'begin_notification_email_handoff' || challenged) return rpc(name, args);
      challenged = true;
      return (async () => {
        assert.equal((await page(request))[0].notification_kind, 'connection-health');
        assert.equal(data(await rpc(name, staleClaim)), 'skipped');
        return rpc(name, args);
      })();
    };
    await dispatch();
    await dispatch();
    assert.equal(challenged, true);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /\/settings\?section=banks&task=connections/);
    assert.equal((await view.deliveries()).filter(row => row.status === 'suppressed').length, 26);
  }, signal, { serviceAccess: true });
});

test('provider acceptance and delayed feedback survive unsubscribe during the send, outbox retirement and address change', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ readers, service }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 1);
    const provider = randomUUID();
    const feedback = (email = owner.email, reason = 'complaint') => service.rpc('record_notification_email_feedback', {
      p_provider_id: provider, p_email: email, p_reason: reason,
    }).then(data);
    const suppressions = () => service.from('notification_email_suppressions').select('email,reason').then(data);
    const outcome = await dispatchRecipient(view.scope, config, { env, fetcher: async (_url, init) => {
      const p_token_digest = unsubscribeDigest(JSON.parse(init.body));
      assert.equal(data(await service.rpc('unsubscribe_notification_email', { p_token_digest })), true);
      assert.equal((await view.deliveries())[0].status, 'suppressed');
      assert.equal(await feedback(), 'retry');
      return Response.json({ id: provider });
    } });
    assert.equal(outcome.sent, 1);
    const [delivery] = await view.deliveries();
    assert.equal(delivery.status, 'suppressed');
    data(await service.from('notification_deliveries').delete().eq('id', delivery.id));
    data(await service.rpc('fixture_mail_change', { p_user: owner.id }));
    assert.equal(await feedback('another@example.test'), 'acknowledged');
    assert.deepEqual(await suppressions(), []);
    assert.equal(await feedback(), 'acknowledged');
    assert.deepEqual(await suppressions(), [{ email: owner.email, reason: 'complaint' }]);
    data(await service.from('notification_email_suppressions').delete().eq('email', owner.email));
    assert.equal(await feedback(), 'acknowledged');
    assert.deepEqual(await suppressions(), [], 'replay cannot undo manual clearance');
    assert.equal(await feedback(owner.email, 'hard-bounce'), 'acknowledged');
    assert.deepEqual(await suppressions(), [{ email: owner.email, reason: 'hard-bounce' }]);
  }, signal, { serviceAccess: true, fixtureSql: `
    create function public.fixture_mail_change(p_user uuid) returns void
    language sql security definer set search_path = '' as $$
      update auth.users set email = 'another@example.test' where id = p_user;
    $$;
    revoke all on function public.fixture_mail_change(uuid) from public;
    grant execute on function public.fixture_mail_change(uuid) to service_role;` });
});

// Test-only transaction barriers. The second connection waits for an
// explicit database signal before issuing an overlapping preference change.
const barriers = `
  create table public.fixture_release (phase text primary key);
  revoke all on public.fixture_release from public, anon, authenticated;
  create function public.fixture_waiting() returns boolean language sql volatile security definer set search_path = '' as $$
    select not pg_try_advisory_xact_lock(4111, 803);
  $$;
  create function public.fixture_hold(p_reader uuid, p_phase text) returns boolean
  language plpgsql security definer set search_path = '' as $$
  declare until_at timestamptz := clock_timestamp() + interval '20 seconds';
  begin
    if p_phase = 'join' then
      insert into public.notifications (household_id,recipient_user_id,notification_key,notification_kind,notification_class,
        severity, icon, title, message, action_label, href)
      select household_id, id, gen_random_uuid()::text, 'family-membership','event','info','people','Fixture','Fixture','Open','/family'
      from public.profiles where id = p_reader;
    elsif p_phase = 'consent' then
      update public.notification_preferences set email_enabled = true
        where user_id = p_reader and notification_kind = 'budget';
    else raise exception 'Unknown phase'; end if;
    perform pg_advisory_xact_lock(4111, 803);
    while not exists (select 1 from public.fixture_release where phase = p_phase) loop
      if clock_timestamp() > until_at then raise exception 'Fixture deadline'; end if;
      perform pg_sleep(0.025);
    end loop;
    return true;
  end;
  $$;
  revoke all on function public.fixture_waiting(), public.fixture_hold(uuid,text) from public;
  grant execute on function public.fixture_waiting(), public.fixture_hold(uuid,text) to service_role;
`;

test('only the committed opt-ins at issue can be stopped, and re-enabling never revives a concurrently queued alert', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ client, readers, service }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 1);
    async function overlap(phase, operation) {
      const pending = service.rpc('fixture_hold', { p_reader: owner.id, p_phase: phase }).then(result => result);
      try {
        for (let index = 0; index < 160; index++) {
          if (data(await service.rpc('fixture_waiting'))) return await operation();
          await delay(25, undefined, { signal });
        }
        assert.fail('The database did not reach its transaction barrier');
      } finally {
        data(await service.from('fixture_release').insert({ phase }));
        assert.equal(data(await pending), true);
      }
    }
    let token;
    let calls = 0;
    const dispatch = () => dispatchRecipient(view.scope, config, { env, fetcher: async (_url, init) => {
      calls++;
      token = unsubscribeDigest(JSON.parse(init.body));
      return Response.json({ id: randomUUID() });
    } });
    await overlap('consent', async () => assert.equal((await dispatch()).sent, 1));
    await overlap('join', async () => {
      assert.equal(data(await service.rpc('unsubscribe_notification_email', { p_token_digest: token })), true);
    });
    const api = client(owner);
    const selected = data(await api.from('notification_preferences').select('notification_kind')
      .eq('user_id', owner.id).eq('email_enabled', true));
    assert.deepEqual(selected, [{ notification_kind: 'budget' }]);
    await setAlertEmailChoice(api, owner.id, view.scope.householdId, 'family-membership', true);
    assert.equal((await view.deliveries()).filter(item => item.status === 'pending').length, 1);
    assert.equal((await dispatch()).suppressed, 1);
    assert.equal(calls, 1);
    assert.equal((await view.deliveries()).find(row => row.status === 'suppressed')?.last_error,
      'Notification no longer current or eligible', 'blocked by the changed consent, independent of the rolling cap');
  }, signal, { serviceAccess: true, fixtureSql: barriers });
});

// Pick a zone past Monday 09:00 even if the runner starts on Monday morning.
function availableReviewZone() {
  const now = new Date();
  return now.getUTCDay() === 1 && now.getUTCHours() < 9 ? 'Etc/GMT+12' : 'UTC';
}

test('a real escalation reopens a read connection warning once, ahead of weekly mail and within the same limits', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ readers, service, client }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 0);
    const { householdId } = view.scope;
    data(await service.from('households').update({ timezone: availableReviewZone() }).eq('id', householdId));
    data(await service.from('notification_preferences').update({ email_enabled: true })
      .eq('user_id', owner.id).eq('notification_kind', 'connection-health'));
    const { id: item } = data(await service.from('plaid_items').insert({
      household_id: householdId, owner_user_id: owner.id, plaid_item_id: randomUUID(), plaid_environment: 'sandbox',
      status: 'good', consent_expires_at: new Date(Date.now() + 5 * 86400000).toISOString(),
    }).select('id').single());
    // Keep the owner's in-app cards and the two outbound channels aligned.
    // Incomplete setup and balance-only limitations do not by themselves
    // indicate that a bank requires another login.
    const asOf = new Date();
    const hours = n => new Date(asOf.getTime() + n * 3600000).toISOString();
    const evidence = { p_household_id: householdId, p_user_id: owner.id, p_as_of: asOf.toISOString() };
    for (const [status, error_code, expiry, sync] of [
      ['good', null, null, -119], ['good', null, null, -120], ['good', null, 336, -120],
      ['good', null, 0, -120], ['pending_expiration', null, 3], ['pending_expiration', 'ITEM_NOT_SUPPORTED'],
      ['pending_expiration',null,0], ['pending_expiration',null,-1], ['pending_expiration',null,null],
      ['login_required'], ['error'], ['error', 'SETUP_ACCOUNTS_UNSUPPORTED'],
      ...['BALANCE_REFRESH_UNSUPPORTED','INITIAL_SETUP_PENDING'].flatMap(code =>
        [null, 337, 336, 0].map(expiry => ['error', code, expiry, -121])),
    ]) {
      const facts = { status, error_code: error_code ?? null, consent_expires_at: expiry == null ? null : hours(expiry),
        last_synced_at: sync == null ? null : hours(sync) };
      data(await service.from('plaid_items').update(facts).eq('id', item));
      const cards = buildDerivedNotifications([{ id: item, health: assessConnection(facts, asOf) }], 0);
      const eligibility = data(await service.rpc('notification_connection_conditions', evidence).single());
      assert.deepEqual(eligibility, {
        reconnect: cards.some(card => card.key === 'condition:connection-reconnect'),
        critical: cards.some(card => card.severity === 'critical'),
        stale: cards.some(card => card.key === 'condition:connection-stale'),
      }, JSON.stringify(facts));
    }
    data(await service.from('plaid_items').update({ status: 'good', error_code: null,
      last_synced_at: null, consent_expires_at: hours(120) }).eq('id', item));
    const key = 'condition:connection-reconnect';
    const source = async () => data(await service.from('notifications').select('id,version,severity,occurred_at')
      .eq('recipient_user_id', owner.id).eq('notification_key', key).single());
    const interaction = { household_id: householdId, user_id: owner.id, notification_key: key };
    const readArgs = { p_household_id: householdId, p_user_id: owner.id, p_key: key, p_severity: 'warning' };
    const read = (extra = {}, api = client(owner)) => api.rpc('mark_connection_notification_read', { ...readArgs, ...extra });
    const refresh = (api = service) => api.rpc('refresh_connection_notifications', {
      p_household_id: householdId, p_user_id: owner.id,
    });
    assert.equal((await refresh(client(owner))).error?.code, '42501');
    assert.equal((await read({}, service)).error?.code, '42501');
    assert.equal((await read({}, client(readers.member))).error?.code, '42501');
    assert.equal((await read({ p_key: 'weekly-review:test' })).error?.code, '22023');
    assert.equal((await read({ p_household_id: randomUUID() })).error?.code, '40001');
    const change = async status => data(await service.from('plaid_items').update({ status }).eq('id', item));
    const setState = async patch => data(await service.from('notification_states')
      .upsert({ ...interaction, ...patch }, { onConflict: 'user_id,notification_key' }));
    const state = async () => data(await service.from('notification_states').select('read_at,dismissed_until,connection_read_severity')
      .eq('user_id', owner.id).eq('notification_key', key).maybeSingle());
    const sent = [];
    const dispatch = () => dispatchRecipient(view.scope, config, { env, fetcher: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: randomUUID() });
    } });

    data(await service.from('notification_preferences').update({ in_app_enabled: false })
      .eq('user_id', owner.id).eq('notification_kind', 'weekly-review'));
    const earlier = new Date(Date.now() - 2 * 86400000);
    await refreshNotificationConditions(view.scope, earlier);
    const warning = await source();
    assert.equal(warning.severity, 'warning');
    assert.equal(data(await read()).connection_read_severity, 'warning');
    await dispatch();
    assert.equal(sent.length, 0);
    data(await service.from('notification_preferences').update({ email_enabled: true })
      .eq('user_id', owner.id).eq('notification_kind', 'weekly-review'));
    await change('login_required');
    assert.equal((await read()).error?.code, '40001', 'a cached warning cannot acknowledge the live failure');
    assert.deepEqual(await source(), warning, 'the stale read rolls back its evaluation');
    await Promise.all([dispatch(), dispatch()]);
    const critical = await source();
    assert.equal(critical.version, warning.version + 1);
    assert.equal(critical.severity, 'critical');
    assert.ok(Date.parse(critical.occurred_at) > Date.parse(warning.occurred_at));
    assert.equal(await state(), null);
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /settings\?section=banks&task=connections/);
    assert.equal((await view.deliveries()).filter(row => row.last_error === 'Shared alert email limit reached').length, 1);

    // A late warning from an older evaluator must not demote a live failure
    // and make the next pass look like a second escalation.
    data(await service.from('notifications').update({ severity: 'warning', occurred_at: earlier.toISOString() }).eq('id', critical.id));
    await dispatch();
    assert.deepEqual(await source(), critical);
    await change('good');
    await refreshNotificationConditions(view.scope);
    await change('error');
    await dispatch();
    assert.equal(sent.length, 1, 'a fresh failure still shares the daily limit');

    await change('good');
    await refreshNotificationConditions(view.scope);
    await change('login_required');
    // The inbox uses live bank data. If it showed the failure before the
    // next scheduled evaluation, retain the reader's newer acknowledgment.
    const readFailure = data(await read({ p_severity: 'critical' }));
    assert.ok(readFailure.read_at);
    assert.equal(readFailure.connection_read_severity, 'critical');
    data(await service.from('plaid_items').update({ last_synced_at: new Date().toISOString() }).eq('id', item));
    await refreshNotificationConditions(view.scope);
    assert.equal((await state())?.read_at, readFailure.read_at);
    assert.equal(data(await read({ p_severity: 'critical' })).read_at, readFailure.read_at, 'a retry keeps the same read');
    await change('good');
    await refreshNotificationConditions(view.scope);
    assert.equal((await state()).connection_read_severity, 'warning', 'a later failure gets a new read');
    data(await client(owner).from('notification_states').update({ read_at: null })
      .eq('user_id', owner.id).eq('notification_key', key));
    assert.equal((await state()).connection_read_severity, null);
    data(await client(owner).from('notification_states')
      .update({ read_at: new Date().toISOString(), connection_read_severity: 'critical' })
      .eq('user_id', owner.id).eq('notification_key', key));
    assert.equal((await state()).connection_read_severity, null, 'direct writes cannot assign a severity');

    await change('good');
    await refreshNotificationConditions(view.scope);
    const snooze = new Date(Date.now() + 3600000).toISOString();
    await setState({ read_at: null, dismissed_until: snooze });
    await change('login_required');
    await dispatch();
    assert.equal(Date.parse((await state()).dismissed_until), Date.parse(snooze));
    assert.equal((await read({ p_severity: 'critical' })).error?.code, '42501');
    assert.equal(Date.parse((await state()).dismissed_until), Date.parse(snooze));
    assert.equal(sent.length, 1);

    data(await service.from('notification_states').delete().eq('user_id', owner.id).eq('notification_key', key));
    data(await service.from('plaid_items').update({ status: 'pending_expiration', consent_expires_at: hours(1) }).eq('id', item));
    data(await refresh());
    const pending = await source();
    assert.equal(pending.severity, 'warning');
    data(await read());
    data(await service.from('plaid_items').update({ consent_expires_at: hours(0) }).eq('id', item));
    await Promise.all([refresh().then(data), refresh().then(data)]);
    assert.equal((await source()).severity, 'critical');
    assert.equal((await source()).version, pending.version + 1);
    assert.equal(await state(), null);

    // Finish a worker with an old clean result only after a second worker
    // has persisted a new failure. The first no longer has a retire step.
    data(await service.from('plaid_items').update({ status: 'good', consent_expires_at: null }).eq('id', item));
    const previous = view.scope.admin.rpc;
    let later;
    const delayed = async (name, args) => {
      const result = await previous(name, args);
      if (name === 'refresh_connection_notifications') {
        assert.equal(data(result).resolved, 1);
        await change('login_required');
        assert.equal(data(await refresh()).upserted, 1);
        later = await source();
      }
      return result;
    };
    const admin = view.scope.admin;
    // The two other RPCs retain their standard PostgREST builders.
    admin.rpc = (name, args) => name === 'refresh_connection_notifications' ? delayed(name, args) : previous(name, args);
    await refreshNotificationConditions(view.scope);
    admin.rpc = previous;
    assert.ok(later);
    assert.deepEqual(await source(), later);
    assert.equal((await view.deliveries()).find(d => d.notification_version === later.version)?.status, 'pending');
    assert.deepEqual(data(await refresh()), { upserted: 1, resolved: 0 });
    assert.deepEqual(await source(), later);
    data(await service.from('notification_preferences').update({ email_enabled: false, in_app_enabled: false })
      .eq('user_id', owner.id).eq('notification_kind','connection-health'));
    assert.deepEqual(data(await refresh()), { upserted: 0, resolved: 1 });
    assert.equal((await read({ p_severity: 'critical' })).error?.code, '40001');
    assert.equal((await view.deliveries()).find(d => d.notification_version === later.version)?.status, 'suppressed');

    // Withdrawal closes the permission grant for this Item. A late worker
    // writing "good" is not evidence that the bank restored permission.
    await change('revoked');
    for (const status of ['revoked', 'good']) {
      if (status === 'good') await change(status);
      const visible = data(await client(owner).rpc('get_visible_bank_connections')).find(row => row.id === item);
      assert.equal(assessConnection(visible, asOf).severity, 'critical');
      assert.deepEqual(data(await service.rpc('notification_connection_conditions', evidence).single()),
        { reconnect: true, critical: true, stale: false }, status);
    }
  }, signal, { serviceAccess: true });
});

test('opening a weekly push cancels pending mail once, including a lost-reply retry, without consuming another alert', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ readers, memberAgain, service, client }) => {
    const { member } = readers;
    const view = await fixture(service, member, 0);
    const { householdId: home } = view.scope;
    const project = randomUUID(), device = randomUUID();
    const api = client(member);
    const binding = { p_id: device, p_installation_id: randomUUID(), p_project_id: project, p_proof: 'ab'.repeat(32) };
    data(await service.from('households').update({ timezone: availableReviewZone() }).eq('id', home));
    data(await service.from('native_push_projects').insert({ id: project, enabled: true }));
    assert.equal(data(await api.rpc('reserve_native_push_device', binding)), true);
    assert.equal(data(await api.rpc('activate_native_push_device', { p_id: device, p_token: 'ExpoPushToken[LocalOnly123]' })), true);
    await enableWeeklyReviewEmail(api, member.id, home);
    await refreshNotificationConditions(view.scope);
    const target = { p_user_id: member.id, p_household_id: home };
    assert.equal(data(await service.rpc('enqueue_native_push_deliveries', target)), 1);
    const [{ id }] = data(await service.rpc('begin_native_push_handoff', target));
    const args = { p_id: id, p_device_id: device };
    const open = async reader => data(await client(reader).rpc('open_native_push_delivery', args));
    const state = async () => data(await service.from('notification_states').select('read_at,notification_key')
      .eq('user_id', member.id).like('notification_key','weekly-review:%').maybeSingle());
    const mail = async () => (await view.deliveries())[0];
    assert.equal(await open(readers.owner), null);
    assert.equal(await open(memberAgain), null);
    assert.equal(data(await api.rpc('open_native_push_delivery', { ...args, p_device_id: randomUUID() })), null);
    assert.equal((await mail()).status, 'pending');
    assert.equal(await state(), null, 'handoff alone is not a read');
    // The tap can reach the server before Expo returns a ticket.
    assert.deepEqual(await Promise.all([open(member), open(member)]), ['review','review']);
    const first = await state();
    assert.ok(first?.read_at);
    assert.equal((await mail()).status, 'suppressed');
    assert.equal(await open(memberAgain), null);
    assert.equal(await open(member), 'review');
    const zone = availableReviewZone();
    assert.equal(data(await api.rpc('acknowledge_weekly_review', {
      ...target, p_report_day: toIsoDateInTimeZone(new Date(), zone), p_timezone: zone,
    })), false, 'the review itself preserves the push timestamp');
    assert.equal(await open(member), 'review');
    assert.deepEqual(await state(), first);
    data(await service.from('native_push_projects').update({ enabled: false }).eq('id', project));
    assert.equal(await open(member), null, 'no route after the operator pauses this project');
    data(await service.from('native_push_projects').update({ enabled: true }).eq('id', project));
    data(await api.rpc('set_weekly_review_preference', { p_in_app_enabled: false, p_email_enabled: null }));
    assert.equal(await open(member), null, 'an earlier tap cannot reopen a disabled topic');
    data(await api.rpc('set_weekly_review_preference', { p_in_app_enabled: true, p_email_enabled: null }));
    assert.equal(await open(member), 'review');
    data(await api.from('notification_states').update({ read_at: null }).eq('user_id', member.id)
      .eq('notification_key', first.notification_key));
    assert.equal(await open(member), null);
    assert.equal((await state()).read_at, null, 'replaying the tap cannot undo Mark unread');
    const sent = [];
    const dispatch = () => dispatchRecipient(view.scope, config, { env, fetcher: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: randomUUID() });
    } });
    await dispatch();
    assert.equal(sent.length, 0);
    await view.seed(1);
    assert.equal(data(await service.rpc('enqueue_native_push_deliveries', target)), 1);
    const [other] = data(await service.rpc('begin_native_push_handoff', target));
    assert.equal(data(await api.rpc('open_native_push_delivery', { ...args, p_id: other.id })), 'alerts');
    await dispatch();
    assert.equal(sent.length, 1);
    assert.match(sent[0].text, /Review Family/);
  }, signal, { serviceAccess: true });
});

// Delay the first read until its final insert conflicts with an uncommitted
// unread row. The session can be revoked during that wait. Roll back the
// read, delivery timestamp and suppression as a unit.
const tapBarrier = `
  alter table auth.sessions add column not_after timestamptz;
  create table public.fixture_tap_release (done boolean primary key);
  revoke all on public.fixture_tap_release from public, anon, authenticated;
  create function public.fixture_hold_alert(p_reader uuid, p_block_mail boolean) returns boolean
  language plpgsql security definer set search_path = '' as $$
  declare until_at timestamptz := clock_timestamp() + interval '20 seconds';
  begin
    if p_block_mail then
      perform 1 from public.notification_deliveries d join public.notifications n on n.id = d.notification_id
        where d.recipient_user_id = p_reader and n.notification_kind = 'weekly-review' and d.status = 'pending'
        for update of d;
    else
      insert into public.notification_states(user_id,household_id,notification_key)
        select p_reader,household_id,notification_key from public.notifications
          where recipient_user_id = p_reader and notification_kind = 'weekly-review' and resolved_at is null;
    end if;
    if not found then raise exception 'Missing fixture reminder'; end if;
    perform pg_advisory_xact_lock(4111,804);
    while not exists (select 1 from public.fixture_tap_release) loop
      if clock_timestamp() > until_at then raise exception 'Fixture deadline'; end if;
      perform pg_sleep(0.02);
    end loop;
    return true;
  end;
  $$;
  create function public.fixture_tap_stage() returns integer language sql volatile security definer set search_path = '' as $$
    select coalesce(max(case when exists (
      select 1 from pg_stat_activity a where l.pid = any(pg_blocking_pids(a.pid))
    ) then 2 else 1 end),0)
    from pg_locks l where locktype = 'advisory' and granted and classid = 4111 and objid = 804;
  $$;
  create function public.fixture_expire_session(p_session uuid) returns void
    language sql security definer set search_path = '' as $$
      update auth.sessions set not_after = clock_timestamp() where id = p_session;
    $$;
  revoke all on function public.fixture_hold_alert(uuid,boolean), public.fixture_tap_stage(),
    public.fixture_expire_session(uuid) from public, anon, authenticated;
  grant execute on function public.fixture_hold_alert(uuid,boolean), public.fixture_tap_stage(),
    public.fixture_expire_session(uuid) to service_role;
`;

async function expireDuringRead(service, owner, signal, blockMail, read) {
  const waitFor = async stage => {
    for (let attempt = 0; attempt < 160; attempt++) {
      if (data(await service.rpc('fixture_tap_stage')) === stage) return;
      await delay(25, undefined, { signal });
    }
    assert.fail('A concurrent read did not reach the expected stage');
  };
  const hold = service.rpc('fixture_hold_alert', { p_reader: owner.id, p_block_mail: blockMail }).then(result => result);
  let pending;
  try {
    await waitFor(1);
    pending = read().then(result => result);
    await waitFor(2);
    data(await service.rpc('fixture_expire_session', { p_session: owner.session }));
  } finally {
    data(await service.from('fixture_tap_release').insert({ done: true }));
    assert.equal(data(await hold), true);
  }
  return data(await pending);
}

test('a weekly tap stalled at its first read cannot consume email after the login expires', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ readers, service, client }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 0);
    const { householdId } = view.scope;
    const project = randomUUID(), device = randomUUID();
    const api = client(owner);
    const binding = { p_id: device, p_installation_id: randomUUID(), p_project_id: project, p_proof: 'ba'.repeat(32) };
    data(await service.from('households').update({ timezone: availableReviewZone() }).eq('id', householdId));
    data(await service.from('native_push_projects').insert({ id: project, enabled: true }));
    assert.equal(data(await api.rpc('reserve_native_push_device', binding)), true);
    assert.equal(data(await api.rpc('activate_native_push_device', { p_id: device, p_token: 'ExpoPushToken[LocalOnly456]' })), true);
    await enableWeeklyReviewEmail(api, owner.id, householdId);
    await refreshNotificationConditions(view.scope);
    const target = { p_user_id: owner.id, p_household_id: householdId };
    assert.equal(data(await service.rpc('enqueue_native_push_deliveries', target)), 1);
    const [{ id }] = data(await service.rpc('begin_native_push_handoff', target));
    const tap = await expireDuringRead(service, owner, signal, false, () =>
      api.rpc('open_native_push_delivery', { p_id: id, p_device_id: device }));
    assert.equal(tap, null);
    assert.equal(data(await service.from('notification_states').select('read_at').eq('user_id', owner.id).single()).read_at, null);
    assert.equal(data(await service.from('native_push_deliveries').select('weekly_opened_at').eq('id', id).single()).weekly_opened_at, null);
    assert.equal((await view.deliveries())[0].status, 'pending');
    const sent = [];
    await dispatchRecipient(view.scope, config, { env, fetcher: async (_url, init) => {
      sent.push(JSON.parse(init.body));
      return Response.json({ id: randomUUID() });
    } });
    assert.equal(sent.length, 1);
    assert.equal(sent[0].to, owner.email);
    assert.match(sent[0].text, /\/review/);
  }, signal, { serviceAccess: true, fixtureSql: tapBarrier });
});

// A read can come from the dashboard or a bookmark without opening the
// Alerts inbox. Only the current reader's first complete view counts.
test('direct weekly reviews honor the household day and opt-in, race safely and preserve explicit unread', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withLedgerFixture(async ({ readers, memberAgain, service, client }) => {
    const { owner, member, outsider } = readers;
    const view = await fixture(service, owner, 0);
    const { householdId: home } = view.scope;
    const timezone = availableReviewZone();
    data(await service.from('households').update({ timezone }).eq('id', home));
    const day = toIsoDateInTimeZone(new Date(), timezone);
    const args = { p_user_id: member.id, p_household_id: home, p_report_day: day, p_timezone: timezone };
    const open = async (reader, patch = {}) =>
      data(await client(reader).rpc('acknowledge_weekly_review', { ...args, ...patch }));
    const states = async user => data(await service.from('notification_states').select('notification_key,read_at,dismissed_until')
      .eq('user_id', user.id).like('notification_key','weekly-review:%'));
    assert.equal(await open(member), false, 'no preference');
    const memberApi = client(member);
    data(await memberApi.rpc('set_weekly_review_preference', { p_in_app_enabled: false, p_email_enabled: false }));
    assert.equal(await open(member), false, 'both channels off');
    await enableWeeklyReviewEmail(memberApi, member.id, home, false);
    for (const api of [client(null), service]) {
      assert.equal((await api.rpc('acknowledge_weekly_review', args)).error?.code, '42501');
    }
    for (const reader of [owner, outsider]) assert.equal(await open(reader), false);
    assert.equal(await open(outsider, { p_user_id: outsider.id }), false);
    assert.equal(await open(member, { p_household_id: randomUUID() }), false);
    assert.equal(await open(member, { p_report_day: '2000-01-01' }), false);
    assert.equal(await open(member, { p_report_day: null }), false);
    assert.equal(await open(member, { p_timezone: 'Etc/UTC' }), false);
    assert.equal(await open(member, { p_timezone: 'not-a-real-zone' }), false);
    const oldLogin = await client({ ...member, session: randomUUID() }).rpc('acknowledge_weekly_review', args);
    assert.ok(oldLogin.data === false || oldLogin.error?.code === '42501');
    assert.deepEqual(await states(member), []);
    const refresh = () => service.rpc('refresh_weekly_review_notification', {
      p_household_id: home, p_recipient_user_id: member.id,
    });
    assert.equal(data(await refresh()), 1);
    const memberMail = async () => data(await service.from('notification_deliveries').select('status')
      .eq('recipient_user_id', member.id).single()).status;
    assert.equal(await memberMail(), 'pending', 'email-only reader has a reminder');
    assert.deepEqual((await Promise.all([open(member), open(memberAgain)])).sort(), [false, true]);
    const [read] = await states(member);
    const monday = new Date(day + 'T00:00:00Z');
    monday.setUTCDate(monday.getUTCDate() - ((monday.getUTCDay() + 6) % 7));
    assert.equal(read.notification_key, 'weekly-review:' + home + ':' + monday.toISOString().slice(0,10));
    assert.ok(read.read_at);
    assert.deepEqual(await states(owner), []);
    assert.equal(await memberMail(), 'suppressed');
    assert.equal(await open(member), false);
    assert.deepEqual(await states(member), [read]);
    data(await memberApi.rpc('set_weekly_review_preference', { p_in_app_enabled: true, p_email_enabled: null }));
    const edit = patch => client(member).from('notification_states').update(patch).eq('notification_key', read.notification_key);
    data(await edit({ read_at: null }));
    assert.equal(await open(memberAgain), false);
    assert.equal((await states(member))[0].read_at, null, 'another login cannot undo Mark unread');
    data(await edit({ dismissed_until: new Date(Date.now() + 86_400_000).toISOString() }));
    const snoozed = await states(member);
    assert.equal(await open(member), false);
    assert.deepEqual(await states(member), snoozed);
    assert.equal(data(await refresh()), 0);
    assert.equal(await memberMail(), 'suppressed');
    assert.equal(await open(owner, { p_user_id: owner.id }), true, 'in-app-only preference');
    assert.deepEqual(await view.deliveries(), []);
  }, signal, { serviceAccess: true });
});

test('a direct weekly review before generation stops future delivery and uses local Monday even before 9 AM', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withLedgerFixture(async ({ readers, service, client }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 0);
    const { householdId: home } = view.scope;
    const api = client(owner);
    data(await service.from('households').update({ timezone: 'America/Los_Angeles' }).eq('id', home));
    await enableWeeklyReviewEmail(api, owner.id, home);
    const before = 'weekly-review:' + home + ':2026-03-02';
    const after = 'weekly-review:' + home + ':2026-03-09';
    const key = async (time, date) => data(await api.rpc('fixture_review_key', {
      p_home: home, p_at: time, p_day: date,
    }));
    assert.equal(await key('2026-03-09T06:59:59Z', '2026-03-08'), before);
    assert.equal(await key('2026-03-09T07:00:00Z', '2026-03-08'), null, 'stale Sunday after daylight saving');
    assert.equal(await key('2026-03-09T07:00:00Z', '2026-03-09'), after);
    assert.equal(await key('2026-03-09T15:59:59Z', '2026-03-09'), after);
    assert.equal(await key('2026-03-09T16:00:00Z', '2026-03-09'), after);
    const timezone = availableReviewZone();
    data(await service.from('households').update({ timezone }).eq('id', home));
    assert.equal(data(await api.rpc('acknowledge_weekly_review', {
      p_user_id: owner.id, p_household_id: home, p_report_day: toIsoDateInTimeZone(new Date(), timezone), p_timezone: timezone,
    })), true);
    const notices = async () => data(await service.from('notifications').select('notification_key')
      .eq('recipient_user_id', owner.id).eq('notification_kind', 'weekly-review'));
    assert.deepEqual(await notices(), [], 'no notification generated by the view');
    await refreshNotificationConditions(view.scope);
    assert.equal((await notices()).length, 1);
    assert.deepEqual(await view.deliveries(), [], 'the later evaluator sees the earlier read');
    let calls = 0;
    await dispatchRecipient(view.scope, config, { env, fetcher: async () => {
      calls++;
      return Response.json({ id: randomUUID() });
    } });
    assert.equal(calls, 0);
  }, signal, { serviceAccess: true, fixtureSql: `
    create function public.fixture_review_key(p_home uuid,p_at timestamptz,p_day date) returns text
    language sql security definer set search_path = '' as $$
      select mintea_mail.review_key(auth.uid(),p_home,p_day,'America/Los_Angeles',p_at);
    $$;
    revoke all on function public.fixture_review_key(uuid,timestamptz,date) from public,anon,service_role;
    grant execute on function public.fixture_review_key(uuid,timestamptz,date) to authenticated;` });
});

test('a direct weekly review rolls back its read and pending email suppression when the login expires mid-write', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withLedgerFixture(async ({ readers, service, client }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 0);
    const { householdId: home } = view.scope;
    const timezone = availableReviewZone();
    const api = client(owner);
    data(await service.from('households').update({ timezone }).eq('id', home));
    await enableWeeklyReviewEmail(api, owner.id, home);
    await refreshNotificationConditions(view.scope);
    const saved = await expireDuringRead(service, owner, signal, true, () => api.rpc('acknowledge_weekly_review', {
      p_user_id: owner.id, p_household_id: home, p_report_day: toIsoDateInTimeZone(new Date(), timezone), p_timezone: timezone,
    }));
    assert.equal(saved, false);
    assert.deepEqual(data(await service.from('notification_states').select('read_at').eq('user_id', owner.id)), []);
    assert.equal((await view.deliveries())[0].status, 'pending');
  }, signal, { serviceAccess: true, fixtureSql: tapBarrier });
});
