import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { dispatchAccessNotices } from '../supabase/functions/notification-dispatch/access.ts';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';
import { dispatchScheduledOptionalNotices } from '../supabase/functions/notification-dispatch/scheduler.ts';

const local = { skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000 };
const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', apiKey: 'local-only' };
const env = key => ({
  MINTEA_APP_URL: 'https://accounts.example.com', SUPABASE_URL: 'https://db.example.com',
  MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
})[key];

const inspect = `
  create function public.fixture_mail_usage() returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'product', (select coalesce(sum(product),0) from mintea_mail.send_counts),
      'optional', (select coalesce(sum(optional),0) from mintea_mail.send_counts),
      'receipts', (select count(*) from mintea_mail.handoffs),
      'paused', (select paused_until > now() from mintea_mail.send_capacity),
      'family', (select jsonb_build_array(state, attempts) from mintea_mail.access_outbox),
      'alerts', (select jsonb_build_array(status, attempts) from public.notification_deliveries where channel = 'email')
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
    }, signal, { serviceAccess: true, fixtureSql: inspect + `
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
    }, signal, { serviceAccess: true, fixtureSql: inspect + `
      update mintea_mail.send_capacity set product_24h = 2, optional_24h = 1;
      insert into mintea_mail.send_counts values(date_bin('1 hour',now(),timestamptz 'epoch'),1,1);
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
      }, signal, { serviceAccess: true, fixtureSql: inspect + recover });
    });
}
