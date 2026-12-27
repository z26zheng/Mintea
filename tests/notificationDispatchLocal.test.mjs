import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';

// Only PostgREST is real. Neither the Auth adapter nor the provider stub has a network path.
const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', apiKey: 'local-only' };
const env = name => ({
  SUPABASE_URL: 'https://mintea.example.com',
  MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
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
  await seed(count);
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
  await withLedgerFixture(async ({ client, readers, service }) => {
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
  await withLedgerFixture(async ({ readers, service }) => {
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
    const changed = await dispatchRecipient(member.scope, config, {
      env: key => key === 'MINTEA_APP_URL' ? 'https://changed.example.com' : env(key),
      fetcher: () => { calls++; return Response.json({ id: randomUUID() }); },
    });
    assert.equal(changed.suppressed, 1);
    assert.equal(calls, 0);
  }, signal, { serviceAccess: true });
});

test('a later critical connection beats a full page of routine alerts and stale callers cannot consume a new household queue', {
  skip: !enabled, timeout: 120000,
}, async ({ signal }) => {
  await withLedgerFixture(async ({ client, readers, service }) => {
    const { owner } = readers;
    const view = await fixture(service, owner, 26);
    const request = { p_recipient_user_id: owner.id, p_household_id: view.scope.householdId };
    const page = async args => data(await service.rpc('notification_email_page', args));
    const anotherHome = { ...request, p_household_id: randomUUID() };
    assert.deepEqual(await page(anotherHome), []);
    const [first] = await page(request);
    const staleClaim = {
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
  await withLedgerFixture(async ({ readers, service }) => {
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
  await withLedgerFixture(async ({ client, readers, service }) => {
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
    data(await api.from('notification_preferences').update({ email_enabled: true })
      .eq('user_id', owner.id).eq('notification_kind', 'family-membership'));
    assert.equal((await view.deliveries()).filter(item => item.status === 'pending').length, 1);
    assert.equal((await dispatch()).suppressed, 1);
    assert.equal(calls, 1);
    assert.equal((await view.deliveries()).find(row => row.status === 'suppressed')?.last_error,
      'Notification no longer current or eligible', 'blocked by the changed consent, independent of the rolling cap');
  }, signal, { serviceAccess: true, fixtureSql: barriers });
});
