import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { dispatchAccessNotices } from '../supabase/functions/notification-dispatch/access.ts';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';
import { dispatchScheduledOptionalNotices } from '../supabase/functions/notification-dispatch/scheduler.ts';

const local = { skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000 };
const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', replyTo: fixtureReplyTo, apiKey: 'local-only' };
const env = key => ({
  MINTEA_APP_URL: 'https://accounts.example.com', SUPABASE_URL: 'https://db.example.com',
  MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
})[key];

const inspect = `
  create function public.fixture_mail_usage() returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'product', (select coalesce(sum(product),0) from mintea_mail.send_counts),
      'optional', (select coalesce(sum(optional),0) from mintea_mail.send_counts),
      'receipts', (select count(*) from mintea_mail.handoffs),
      'paused', (select paused_until > now() from mintea_mail.send_capacity),
      'family', (select jsonb_build_array(state, attempts) from mintea_mail.access_outbox where state <> 'grouped'),
      'alerts', (select jsonb_build_array(status, attempts) from public.notification_deliveries where channel = 'email' order by created_at,id limit 1)
    );
  $$;
  revoke all on function public.fixture_mail_usage() from public,anon,authenticated;
  grant execute on function public.fixture_mail_usage() to service_role;
`;
const recover = `
  create function public.fixture_elapsed() returns void
  language sql security definer set search_path = '' as $$
    update mintea_mail.send_capacity set paused_until = 'epoch',recent = '{}';
    update mintea_mail.access_outbox set available_at = now() where state = 'pending';
    update public.notification_deliveries set available_at = now() where status = 'failed';
  $$;
  revoke all on function public.fixture_elapsed() from public,anon,authenticated;
  grant execute on function public.fixture_elapsed() to service_role;
`;

// Create real receipts on the disposable ledger, then retire their jobs.
const priorReceipts = `
  do $seed$
  declare
    target record;
    delivery uuid;
  begin
    for target in
      select u.id,lower(u.email) as email,m.household_id,m.membership_token from auth.users u
        join public.household_members m on m.user_id = u.id
        where u.email in ('owner@example.test','member@example.test')
    loop
      perform mintea_mail.queue_access(target.household_id,target.id,target.membership_token,'role','Earlier notice');
      select id into strict delivery from mintea_mail.access_outbox where recipient_id = target.id;
      if public.begin_access_notice_handoff(delivery,target.id,target.household_id,'role',1,target.email,repeat('a',64)) <> 'ready'
        or not public.finish_access_notice_handoff(delivery,target.id,1,gen_random_uuid())
      then raise exception 'Could not seed an accepted receipt'; end if;
      delete from public.notifications where id = delivery;
    end loop;
  end
  $seed$;
`;

// Wait for an actual blocked claim before making the competing change.
// This runs only in the disposable database and never alters worker code.
const admissionGate = `
  create function public.fixture_capacity_waiting() returns text
  language sql security definer set search_path = '' as $$
    select case when exists (
        select 1 from pg_locks owner join pg_locks waiter on not waiter.granted
        where owner.locktype = 'advisory' and owner.classid = 860 and owner.objid = 1
          and owner.granted and owner.pid = any(pg_blocking_pids(waiter.pid))
      ) then 'claim'
      when not pg_try_advisory_xact_lock(860, 1) then 'capacity' else 'open' end;
  $$;
  create function public.fixture_during_capacity(p_reader uuid, p_reason text) returns boolean
  language plpgsql security definer set search_path = '' as $$
  declare
    provider uuid;
    address text;
    deadline timestamptz := clock_timestamp() + interval '10 seconds';
  begin
    perform 1 from mintea_mail.send_capacity where singleton for update;
    perform pg_advisory_xact_lock(860,1);
    loop
      exit when exists (select 1 from pg_locks l where not l.granted
        and pg_backend_pid() = any(pg_blocking_pids(l.pid)));
      if clock_timestamp() >= deadline then raise exception 'No competing mail claim'; end if;
      perform pg_sleep(0.005);
    end loop;
    if p_reason = 'exit' then
      loop
        exit when not exists (select 1 from mintea_mail.access_outbox j join public.household_members m
          on m.user_id = j.recipient_id and m.membership_token = j.membership_token where j.recipient_id = p_reader);
        if clock_timestamp() >= deadline then raise exception 'No Family exit'; end if;
        perform pg_sleep(0.005);
      end loop;
      return true;
    end if;
    if p_reason = 'quiet' then
      update public.notification_preferences set timezone = 'UTC',
        quiet_hours_start = ((clock_timestamp() at time zone 'UTC') - interval '1 hour')::time,
        quiet_hours_end = ((clock_timestamp() at time zone 'UTC') + interval '1 hour')::time
        where user_id = p_reader and notification_kind = 'family-membership';
      return found;
    end if;
    if p_reason = 'bank-login-required' then
      update public.plaid_items set status = 'login_required', error_code = 'ITEM_LOGIN_REQUIRED'
        where owner_user_id = p_reader and plaid_item_id = 'fictional-admission-bank';
      return found;
    end if;
    if p_reason = 'budget-refund' then
      insert into public.transactions (household_id, account_id, date, amount_cents, description, currency, category_id)
      select n.household_id, n.budget_account_ids[1], (clock_timestamp() at time zone h.timezone)::date,
        750, 'Fictional refund', 'USD', (n.payload->>'category_id')::uuid
      from public.notifications n join public.households h on h.id = n.household_id
      where n.recipient_user_id = p_reader and n.notification_kind = 'budget' and n.resolved_at is null;
      return found;
    end if;
    select h.provider_id, lower(u.email) into strict provider, address
      from mintea_mail.handoffs h join auth.users u on u.id = h.recipient_id
      where u.id = p_reader;
    perform public.record_notification_email_feedback(provider,address,p_reason);
    return exists (select 1 from public.notification_email_suppressions where email = address and reason = p_reason);
  end;
  $$;
  revoke all on function public.fixture_capacity_waiting(),public.fixture_during_capacity(uuid,text) from public,anon,authenticated;
  grant execute on function public.fixture_capacity_waiting(),public.fixture_during_capacity(uuid,text) to service_role;
`;

async function interruptClaim(service, reader, reason, dispatch, whileWaiting) {
  const wait = async stage => {
    const deadline = Date.now() + 5000;
    while (data(await service.rpc('fixture_capacity_waiting')) !== stage) {
      assert.ok(Date.now() < deadline, 'could not reach ' + stage);
      await delay(5);
    }
  };
  const gate = Promise.resolve(service.rpc('fixture_during_capacity', { p_reader: reader.id, p_reason: reason }));
  await wait('capacity');
  const [result, committed] = await Promise.all([dispatch(), gate, whileWaiting && wait('claim').then(whileWaiting)]);
  assert.equal(data(committed), true);
  assert.equal(result.deferred, 1);
  assert.equal(result.attempted, 0);
  assert.equal(result.retryAfterSeconds, 1);
}

const data = response => {
  assert.ifError(response.error);
  return response.data;
};

async function queues({ client, readers: { owner, member }, service }, respond) {
  const { household_id: householdId } = data(await service.from('profiles').select('household_id').eq('id', owner.id).single());
  data(await client(owner).rpc('update_family_member_role', { p_user_id: member.id, p_role: 'owner' }));
  data(await service.from('notification_preferences').upsert({
    user_id: owner.id, notification_kind: 'family-membership', email_enabled: true,
  }));
  data(await service.from('notifications').insert({
    household_id: householdId, recipient_user_id: owner.id, notification_key: randomUUID(),
    notification_class: 'event', notification_kind: 'family-membership', severity: 'info', icon: 'people',
    title: 'Private name', message: 'Private event', action_label: 'Open', href: '/family',
  }));
  const lookup = [], requests = [], denied = [];
  let gate;
  const admin = {
    from: service.from.bind(service),
    rpc(name, args) {
      const call = service.rpc(name, args);
      if (!name.startsWith('begin_')) return call;
      return call.then(res => {
        if (res.error?.code === 'PT429') denied.push({ name, status: res.status, hint: res.error.hint });
        return res;
      });
    },
    auth: { admin: { async getUserById(id) {
      lookup.push(id);
      if (gate) {
        if (lookup.length === 2) gate.resolve();
        await gate.promise;
      }
      const reader = [owner, member].find(r => r.id === id);
      return { data: { user: { id, email: reader.email, email_confirmed_at: new Date().toISOString() } } };
    } } },
  };
  const options = { env, fetcher: async (url, init) => {
    assert.equal(url, 'https://api.resend.com/emails');
    requests.push({ key: new Headers(init.headers).get('idempotency-key'), body: init.body });
    return respond?.(requests.length) ?? Response.json({ id: randomUUID() });
  } };
  const alert = () => dispatchRecipient({ admin, userId: owner.id, householdId }, config, options);
  const security = () => dispatchAccessNotices(admin, config, options);
  return {
    requests, lookup, denied, alert, security,
    schedule: () => dispatchScheduledOptionalNotices(admin, config, null, options),
    usage: () => service.rpc('fixture_mail_usage').then(data),
    async compete() {
      // Both workers have already read eligible pages before either one can claim.
      gate = Promise.withResolvers();
      try { return await Promise.all([alert(), security()]); } finally { gate = undefined; }
    },
  };
}

test('a complaint or hard bounce during a capacity wait cancels both kinds of mail before a POST', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async fixture => {
      const { readers, service } = fixture;
      const q = await queues(fixture);
      const initial = await q.usage();
      assert.deepEqual(initial, { product: 2, optional: 0, receipts: 2, paused: false,
        alerts: ['pending', 0], family: ['pending', 0] });
      for (const [dispatch, reader, reason] of [
        [q.alert, readers.owner, 'complaint'],
        [q.security, readers.member, 'hard-bounce'],
      ]) {
        await interruptClaim(service, reader, reason, dispatch);
        assert.deepEqual(await q.usage(), initial);
        assert.deepEqual(q.requests, []);
      }
      assert.deepEqual(q.denied.map(({ name }) => name), ['begin_notification_email_handoff', 'begin_access_notice_handoff']);
      assert.equal((await q.alert()).suppressed, 1);
      assert.equal((await q.security()).held, 1);
      assert.deepEqual(q.requests, []);
      assert.deepEqual(await q.usage(), { ...initial, alerts: ['suppressed', 1], family: ['held', 0] });
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + priorReceipts + admissionGate });
  });

test('optional quiet hours and a committed Family exit still block a claim stalled on shared capacity', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async fixture => {
      const { client, readers: { owner, member }, service } = fixture;
      const q = await queues(fixture);
      const initial = await q.usage();
      await interruptClaim(service, owner, 'quiet', q.alert);
      assert.deepEqual(await q.usage(), initial);
      assert.equal((await q.alert()).attempted, 0);
      // Restore a non-owner role so the recipient can leave. This replaces
      // the earlier unsent promotion with one current role notice.
      data(await client(owner).rpc('update_family_member_role', { p_user_id: member.id, p_role: 'member' }));
      const actor = client(member);
      const { household_id } = data(await service.from('profiles').select('household_id').eq('id', member.id).single());
      const review = data(await actor.rpc('preview_family_exit', { p_household_id: household_id }).single());
      assert.equal(review.status, 'ready');
      await interruptClaim(service, member, 'exit', q.security, async () => {
        const moved = data(await actor.rpc('commit_family_exit', {
          p_household_id: household_id, p_revision: review.revision,
        }).single());
        assert.notEqual(moved.household_id, household_id);
      });
      assert.equal((await q.security()).held, 1);
      assert.deepEqual(q.requests, []);
      const after = await q.usage();
      assert.deepEqual([after.family, after.receipts, after.product, after.optional], [['held', 0], 0, 0, 0]);
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + admissionGate });
  });

test('a new critical bank alert takes priority over Family mail waiting for capacity', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async fixture => {
      const { readers: { owner }, service } = fixture;
      const q = await queues(fixture);
      const { household_id: householdId } = data(await service.from('profiles')
        .select('household_id').eq('id', owner.id).single());
      data(await service.from('notification_preferences').upsert({
        user_id: owner.id, notification_kind: 'connection-health', email_enabled: true,
      }));
      data(await service.from('plaid_items').insert({
        household_id: householdId, owner_user_id: owner.id, plaid_item_id: 'fictional-admission-bank',
        plaid_environment: 'sandbox', status: 'good', last_synced_at: new Date().toISOString(),
        consent_expires_at: new Date(Date.now() + 60 * 86400000).toISOString(),
      }));
      const initial = await q.usage();

      await interruptClaim(service, owner, 'bank-login-required', q.alert);
      assert.deepEqual(await q.usage(), initial, 'the lower-ranked claim spent no attempt or slot');
      assert.deepEqual(q.requests, []);

      assert.equal((await q.alert()).sent, 1);
      const critical = data(await service.from('notifications').select('id,version,severity')
        .eq('recipient_user_id', owner.id).eq('notification_key', 'condition:connection-reconnect').single());
      assert.equal(critical.severity, 'critical');
      assert.deepEqual(q.requests.map(({ key }) => key), [`notification/${critical.id}/${critical.version}`]);
      const usage = await q.usage();
      assert.deepEqual([usage.product, usage.optional, usage.receipts], [1,1,1]);
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + admissionGate });
  });

const overBudget = `
  do $seed$
  declare
    recipient uuid;
    home uuid;
    report_day date;
    account_id uuid := gen_random_uuid();
    category_group_id uuid := gen_random_uuid();
    category_id uuid := gen_random_uuid();
  begin
    select p.id, h.id, (clock_timestamp() at time zone h.timezone)::date into strict recipient, home, report_day
      from auth.users u join public.profiles p on p.id = u.id
      join public.households h on h.id = p.household_id where u.email = 'owner@example.test';
    insert into public.accounts(id, household_id, owner_user_id, name, type, is_manual, visibility)
      values (account_id, home, recipient, 'Budget mail fixture', 'depository', true, 'private');
    insert into public.category_groups(id, household_id, name, type)
      values (category_group_id, home, 'Budget mail fixture', 'expense');
    insert into public.categories(id, household_id, group_id, name)
      values (category_id, home, category_group_id, 'Budget mail fixture');
    insert into public.budget_category_plans(household_id, category_id, month, planned_cents)
      values (home, category_id, date_trunc('month', report_day)::date, 1000);
    insert into public.transactions(household_id, account_id, date, amount_cents, description, currency, category_id)
      values (home, account_id, report_day, -1500, 'Fictional expense', 'USD', category_id);
    insert into public.notification_preferences(user_id, notification_kind, in_app_enabled, email_enabled)
      values (recipient, 'budget', false, true);
  end
  $seed$;
`;

test('a refund committed while Budget email waits for capacity releases the tentative claim', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async ({ readers: { owner }, service }) => {
      const { household_id: householdId } = data(await service.from('profiles').select('household_id').eq('id', owner.id).single());
      const admin = {
        from: service.from.bind(service),
        rpc: service.rpc.bind(service),
        auth: { admin: { async getUserById(id) {
          assert.equal(id, owner.id);
          return { data: { user: { id, email: owner.email, email_confirmed_at: new Date().toISOString() } } };
        } } },
      };
      const dispatch = () => dispatchRecipient({ admin, userId: owner.id, householdId }, config, {
        env, fetcher: async () => assert.fail('No email request should reach the provider'),
      });
      const usage = () => service.rpc('fixture_mail_usage').then(data);
      await interruptClaim(service, owner, 'budget-refund', dispatch);
      assert.deepEqual(await usage(), { product: 0, optional: 0, receipts: 0,
        paused: false, family: null, alerts: ['pending', 0] });
      assert.equal((await dispatch()).attempted, 0);
      assert.deepEqual(await usage(), { product: 0, optional: 0, receipts: 0,
        paused: false, family: null, alerts: ['suppressed', 0] });
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + admissionGate + overBudget });
  });

test('different workers racing on the last product slot make a single POST and leave the other job untouched', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async fixture => {
      const q = await queues(fixture);
      const [alert, security] = await q.compete();
      assert.equal(alert.sent + security.sent, 1);
      assert.equal(alert.attempted + security.attempted, 1);
      assert.equal(q.requests.length, 1);
      assert.equal(q.lookup.length, 2);
      const lost = alert.sent ? security : alert;
      assert.equal(lost.deferred, 1);
      assert.equal(lost.uncertain ?? 0, 0);
      assert.ok(lost.retryAfterSeconds > 0 && lost.retryAfterSeconds <= 3600);
      assert.deepEqual(q.denied, [{ name: alert.sent ? 'begin_access_notice_handoff' : 'begin_notification_email_handoff',
        status: 429, hint: String(lost.retryAfterSeconds) }]);
      assert.deepEqual(await q.usage(), {
        product: 2, optional: alert.sent, receipts: 1, paused: false,
        alerts: alert.sent ? ['sent',1] : ['pending',0], family: security.sent ? ['sent',1] : ['pending',0],
      });
      assert.equal((await (alert.sent ? q.security() : q.alert())).deferred, 1);
      assert.equal(q.lookup.length, 2, 'a closed queue must not spend an address retry');
      assert.equal(q.requests.length, 1);
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + `
      update mintea_mail.send_capacity set product_24h = 2, optional_24h = 1;
      insert into mintea_mail.send_counts values(date_bin('1 hour',now(),timestamptz 'epoch'),1,0);
      create function public.fixture_slow_commit() returns trigger language plpgsql as $$
        begin perform pg_sleep(0.15); return new; end;
      $$;
      create trigger fixture_slow_commit after insert on mintea_mail.handoffs
        for each row execute function public.fixture_slow_commit();
    ` });
  });

test('a full optional budget preserves a Family slot and the optional scheduler repeats its first page', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async fixture => {
      const q = await queues(fixture);
      const result = await q.schedule();
      assert.equal(result.nextCursor, null);
      assert.equal(result.deferred, 1);
      assert.equal(result.attempted, 0);
      assert.equal(q.lookup.length, 0);
      assert.equal((await q.security()).sent, 1);
      assert.equal(q.requests.length, 1);
      assert.match(q.requests[0].key, /^access\//);
      assert.deepEqual(await q.usage(), { product: 2, optional: 1, receipts: 1, paused: false,
        alerts: ['pending',0], family: ['sent',1] });
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + `
      update mintea_mail.send_capacity set product_24h = 2, optional_24h = 1;
      insert into mintea_mail.send_counts values(date_bin('1 hour',now(),timestamptz 'epoch'),1,1);
    ` });
  });

test('a monthly provider limit pauses both queues and holds a Family notice that expires during the pause', local,
  async ({ signal }) => {
    await withNotificationMailFixture(async fixture => {
      const q = await queues(fixture, () => Response.json({
        statusCode: 429, name: 'monthly_quota_exceeded', message: 'Private message for owner@example.test',
      }, { status: 429, headers: { 'Retry-After': '1' } }));
      const limited = await q.schedule();
      assert.equal(limited.rateLimited, 1);
      assert.equal(limited.retryAfterSeconds, 86_400);
      assert.equal(limited.nextCursor, null);
      assert.doesNotMatch(JSON.stringify(limited), /@|Private|monthly_quota/);
      // Make this retry due without advancing the shared provider pause.
      const retried = data(await fixture.service.from('notification_deliveries')
        .update({ available_at: new Date().toISOString() }).eq('status', 'failed').select('id,idempotency_key,attempts'));
      assert.equal(retried.length, 1);
      for (const send of [q.security, q.alert]) {
        const held = await send();
        assert.equal(held.deferred, 1, send.name);
        assert.equal(held.attempted, 0);
        assert.ok(held.retryAfterSeconds > 86_380 && held.retryAfterSeconds <= 86_400);
      }
      assert.equal(q.lookup.length, 1);
      assert.equal(q.requests.length, 1);
      assert.equal(retried[0].idempotency_key, q.requests[0].key);
      assert.deepEqual(await q.usage(), { product: 1, optional: 1, receipts: 1, paused: true,
        alerts: ['failed', 1], family: ['pending', 0] });

      data(await fixture.service.rpc('fixture_elapse_monthly_pause'));
      const resumed = await q.security();
      assert.equal(resumed.deferred, undefined);
      assert.equal(resumed.attempted, 0);
      assert.equal(q.lookup.length, 1);
      assert.equal(q.requests.length, 1);
      assert.deepEqual(await q.usage(), { product: 1, optional: 1, receipts: 1, paused: false,
        alerts: ['failed', 1], family: ['held', 0] });
      assert.deepEqual(data(await fixture.service.from('notification_deliveries')
        .select('id,idempotency_key,attempts').eq('id', retried[0].id)), retried);
    }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + `
      create function public.fixture_elapse_monthly_pause() returns void
      language sql security definer set search_path = '' as $$
        update mintea_mail.send_capacity
          set paused_until = now() - interval '1 minute', approved_until = now() + interval '1 day', recent = '{}'
          where singleton;
        update mintea_mail.access_outbox set created_at = now() - interval '24 hours 1 minute'
          where state = 'pending' and attempts = 0;
        select mintea_mail.check_capacity(true, false);
      $$;
      revoke all on function public.fixture_elapse_monthly_pause() from public,anon,authenticated;
      grant execute on function public.fixture_elapse_monthly_pause() to service_role;
    ` });
  });

for (const origin of ['security', 'alert']) {
  test('a provider 429 on ' + origin + ' pauses both senders and recovers with the exact original request', local,
    async ({ signal }) => {
      await withNotificationMailFixture(async fixture => {
        const { client, readers, service } = fixture;
        for (const api of [client(null), client(readers.owner)]) {
          assert.equal((await api.rpc('pause_notification_email_provider', { p_seconds: 72 })).error?.code, '42501');
        }
        const q = await queues(fixture, count => count === 1
          ? new Response(null, { status: 429, headers: { 'Retry-After': '137' } }) : undefined);
        const other = origin === 'security' ? 'alert' : 'security';
        const limited = await q[origin]();
        assert.equal(limited.rateLimited, 1);
        assert.equal(limited.retryAfterSeconds, 137);
        assert.equal(limited.attempted, 1);
        assert.equal(limited.failed, 1);
        assert.equal(limited.uncertain ?? 0, 0);
        assert.equal(data(await service.rpc('pause_notification_email_provider', { p_seconds: 1 })), true);
        const before = await q.usage();
        assert.equal(before.paused, true);
        const held = await q[other]();
        assert.equal(held.deferred, 1);
        assert.equal(held.attempted, 0);
        assert.ok(held.retryAfterSeconds > 120 && held.retryAfterSeconds <= 137);
        assert.equal(q.lookup.length, 1);
        assert.equal(q.requests.length, 1);
        assert.deepEqual(await q.usage(), before);
        data(await service.rpc('fixture_elapsed'));
        assert.equal((await q[origin]()).sent, 1);
        assert.ok(q.requests[0].key);
        assert.deepEqual(q.requests[1], q.requests[0]);
        assert.equal((await q[other]()).sent, 1);
        assert.equal(q.requests.length, 3);
        assert.deepEqual(await q.usage(), {
          product: 3, optional: origin === 'security' ? 1 : 2, receipts: 2, paused: false,
          alerts: ['sent',origin === 'security' ? 1 : 2], family: ['sent',origin === 'security' ? 2 : 1],
        });
      }, signal, { serviceAccess: true, project: 'https://db.example.com', fixtureSql: inspect + recover });
    });
}
