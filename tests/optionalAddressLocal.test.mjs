import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { dispatchRecipient } from '../supabase/functions/notification-dispatch/delivery.ts';

const config = { deliveryMode: 'send', from: 'Mintea <alerts@example.test>', replyTo: fixtureReplyTo, apiKey: 'local-only' };
const env = name => ({
  MINTEA_APP_URL: 'https://accounts.example.com',
  SUPABASE_URL: 'https://mintea.example.com',
  MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'ab'.repeat(32),
})[name];
const data = response => {
  assert.ifError(response.error);
  return response.data;
};

const fixtureSql = `
  create function public.fixture_change_optional_address(p_user uuid, p_email text) returns void
  language sql security definer set search_path = '' as $$
    update auth.users set email = p_email, email_confirmed_at = clock_timestamp() where id = p_user;
  $$;
  create function public.fixture_optional_handoffs(p_user uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    select coalesce(jsonb_agg(jsonb_build_object('id', delivery_id, 'admitted', admitted_attempts, 'provider_id', provider_id)), '[]'::jsonb)
    from mintea_mail.handoffs where recipient_id = p_user and not access_notice;
  $$;
  revoke all on function public.fixture_change_optional_address(uuid,text), public.fixture_optional_handoffs(uuid) from public;
  grant execute on function public.fixture_change_optional_address(uuid,text), public.fixture_optional_handoffs(uuid) to service_role;
`;

async function optionalNotice(service, reader) {
  const { household_id: householdId } = data(await service.from('profiles').select('household_id').eq('id', reader.id).single());
  data(await service.from('notification_preferences').upsert({
    user_id: reader.id, notification_kind: 'family-membership', email_enabled: true,
  }));
  const notice = randomUUID();
  data(await service.from('notifications').insert({
    id: notice, household_id: householdId, recipient_user_id: reader.id, notification_key: 'fixture:' + notice,
    notification_kind: 'family-membership', notification_class: 'event', severity: 'info', icon: 'people',
    title: 'Fixture', message: 'Fixture', action_label: 'Open', href: '/family',
  }));

  let address = reader.email;
  const requests = [];
  const providerId = randomUUID();
  return {
    requests, providerId,
    state: () => service.from('notification_deliveries').select('id,status,attempts,idempotency_key')
      .eq('notification_id', notice).eq('channel', 'email').single().then(data),
    handoffs: () => service.rpc('fixture_optional_handoffs', { p_user: reader.id }).then(data),
    due: () => service.from('notification_deliveries').update({ available_at: new Date(0).toISOString() })
      .eq('notification_id', notice).eq('channel', 'email').then(data),
    dispatch({ lookupEmail = address, changeDuringLookup, loseReply = false } = {}) {
      const admin = {
        from: service.from.bind(service), rpc: service.rpc.bind(service),
        auth: { admin: { async getUserById(id) {
          assert.equal(id, reader.id);
          const user = { id, email: lookupEmail, email_confirmed_at: new Date().toISOString() };
          if (changeDuringLookup) {
            // The lookup keeps its old snapshot. The claim sees the completed change.
            data(await service.rpc('fixture_change_optional_address', { p_user: id, p_email: changeDuringLookup }));
            address = changeDuringLookup;
          }
          return { data: { user }, error: null };
        } } },
      };
      return dispatchRecipient({ admin, userId: reader.id, householdId }, config, {
        env,
        fetcher: async (url, request) => {
          assert.equal(url, 'https://api.resend.com/emails');
          requests.push({ to: JSON.parse(request.body).to, key: new Headers(request.headers).get('idempotency-key') });
          if (loseReply) throw new Error('Fixture lost the response after provider acceptance');
          return Response.json({ id: providerId });
        },
      });
    },
  };
}

test('an optional alert refreshes a stale address without reusing earlier consent or handoff', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ service, readers }) => {
    // Auth can return an older snapshot even when the verified inbox and grant
    // have not changed. Only that transient lookup mismatch may be retried.
    const stale = await optionalNotice(service, readers.newcomer);
    const pending = await stale.state();
    assert.equal((await stale.dispatch({ lookupEmail: 'old@example.test' })).failed, 1);
    assert.deepEqual(await stale.state(), { ...pending, status: 'failed', attempts: 1 });
    assert.deepEqual(stale.requests, []);
    assert.deepEqual(await stale.handoffs(), [], 'the stale lookup used no email slot');
    assert.equal((await stale.dispatch()).attempted, 0, 'respect the Auth retry delay');
    await stale.due();
    assert.equal((await stale.dispatch()).sent, 1);
    assert.deepEqual(stale.requests, [{ to: readers.newcomer.email, key: pending.idempotency_key }]);

    // A real change retires the pending job at the time Auth updates the
    // inbox. A worker with the earlier page cannot count or retry that job.
    const owner = await optionalNotice(service, readers.owner);
    const original = await owner.state();
    const replacement = 'replacement-owner@example.test';
    assert.equal((await owner.dispatch({ changeDuringLookup: replacement })).attempted, 0);
    assert.deepEqual(await owner.state(), { ...original, status: 'suppressed', attempts: 0 });
    await owner.due();
    assert.equal((await owner.dispatch()).attempted, 0);
    assert.deepEqual(owner.requests, []);
    assert.deepEqual(await owner.handoffs(), [], 'address change requires new reviewed consent');

    const member = await optionalNotice(service, readers.member);
    const memberOriginal = await member.state();
    assert.equal((await member.dispatch({ loseReply: true })).failed, 1);
    const admitted = [{ id: memberOriginal.id, admitted: [1], provider_id: null }];
    assert.deepEqual(await member.handoffs(), admitted);
    await member.due();
    assert.equal((await member.dispatch({ changeDuringLookup: 'replacement-member@example.test' })).attempted, 0);
    assert.deepEqual(await member.state(), { ...memberOriginal, status: 'suppressed', attempts: 1 });
    assert.equal((await member.dispatch()).attempted, 0);
    assert.deepEqual(member.requests, [{ to: readers.member.email, key: memberOriginal.idempotency_key }]);
    assert.deepEqual(await member.handoffs(), admitted, 'the uncertain handoff retains only its original admission');
  }, signal, { serviceAccess: true, fixtureSql });
});
