import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import test from 'node:test';
import { setTimeout as delay } from 'node:timers/promises';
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

// Stop inside the real preference UPDATE, after acquiring the preference row
// but before its consent trigger runs. Wait for the concurrent Auth update to
// reach that row. A reversed consent -> preference order now deadlocks.
const concurrentAddressSql = `
  create function public.fixture_before_consent_end() returns trigger
  language plpgsql security definer set search_path = '' as $$
  declare
    deadline timestamptz := clock_timestamp() + interval '10 seconds';
  begin
    -- Nested updates come from the Auth trigger, not the opt-out.
    if pg_trigger_depth() <> 1 then return new; end if;
    perform pg_advisory_xact_lock(91,708);
    while not exists (
      select from pg_locks w where not w.granted and pg_backend_pid() = any(pg_blocking_pids(w.pid))
    ) loop
      if clock_timestamp() > deadline then raise exception 'Address update did not overlap opt-out'; end if;
      perform pg_sleep(0.01);
    end loop;
    return new;
  end;
  $$;
  create trigger fixture_before_consent_end after update of email_enabled on public.notification_preferences
    for each row when (old.email_enabled and not new.email_enabled)
    execute function public.fixture_before_consent_end();
  create function public.fixture_choice_locked() returns boolean
  language sql security definer set search_path = '' as $$
    select not pg_try_advisory_xact_lock(91,708);
  $$;
  create function public.fixture_open_consent_count(p_user uuid) returns integer
  language sql security definer set search_path = '' as $$
    select count(*)::int from mintea_mail.optional_consent where recipient_id = p_user and ended_at is null;
  $$;
  revoke all on function public.fixture_before_consent_end(),public.fixture_choice_locked(),
    public.fixture_open_consent_count(uuid) from public,anon,authenticated;
  grant execute on function public.fixture_choice_locked(),public.fixture_open_consent_count(uuid) to service_role;
`;

test('a concurrent opt-out and verified address change both commit without retaining optional consent', {
  skip: process.env.MINTEA_LOCAL_LEDGER_QA !== '1', timeout: 120_000,
}, async (t) => {
  const { signal } = t;
  await withNotificationMailFixture(async ({ service, client, readers }) => {
    for (const [mode, owner] of [
      ['topic', readers.owner], ['all topics', readers.outsider],
      ['installed client', readers.member], ['one-click', readers.newcomer],
    ]) {
      await t.test(mode, async () => {
        const reader = client(owner);
        const scope = data(await reader.from('profiles').select('household_id').eq('id', owner.id).single());
        const who = { p_user_id: owner.id, p_household_id: scope.household_id };
        const active = () => service.rpc('fixture_open_consent_count', { p_user: owner.id }).then(data);
        // For the filtered opt-outs leave Budget absent. They have to retire
        // the visible choice and also invalidate an earlier empty form.
        const topics = mode === 'topic' ? ['family-membership', 'budget'] : ['family-membership'];
        for (const p_kind of topics) {
          data(await reader.rpc('consent_optional_notification_email', {
            ...who, p_kind, p_expected: null, p_disclosure: 'optional-alerts-v1',
            p_review_id: mailReviewId, p_expected_email: owner.email,
          }));
        }
        assert.equal(await active(), topics.length);
        let request;
        if (mode === 'one-click') {
          const notice = await optionalNotice(service, owner);
          const { id } = await notice.state();
          const token = 'a4'.repeat(32);
          assert.equal(data(await service.rpc('begin_notification_email_handoff', {
            p_delivery_id: id, p_recipient_user_id: owner.id, p_household_id: scope.household_id,
            p_version: 1, p_attempt: 1, p_email: owner.email, p_token_digest: token,
            p_payload_digest: 'b3'.repeat(32), p_sender_review_id: mailReviewId,
          })), 'ready');
          request = service.rpc('unsubscribe_notification_email', { p_token_digest: token });
        } else if (mode === 'installed client') {
          request = reader.from('notification_preferences').update({ email_enabled: false })
            .eq('user_id', owner.id).eq('email_enabled', true);
        } else {
          request = reader.rpc('set_alert_email_preference', {
            ...who, p_kind: mode === 'topic' ? 'family-membership' : null, p_enabled: false, p_expected: null,
          });
        }
        const optOut = request.then(result => result);
        for (let i = 0; !data(await service.rpc('fixture_choice_locked')); i++) {
          assert.ok(i < 250, 'the preference update did not reach its consent trigger');
          await delay(10, undefined, { signal });
        }
        const [off, changed] = await Promise.all([optOut, service.rpc('fixture_change_optional_address', {
          p_user: owner.id, p_email: 'changed-' + owner.email,
        })]);
        data(off);
        if (mode === 'one-click') assert.equal(off.data, true);
        data(changed);
        assert.equal(await active(), 0);
        const preferences = data(await reader.from('notification_preferences')
          .select('email_enabled,email_consent_id,email_choice_version').eq('user_id', owner.id));
        assert.equal(preferences.length, 4);
        assert.ok(preferences.every(p => !p.email_enabled && !p.email_consent_id && p.email_choice_version));
      });
    }
  }, signal, { serviceAccess: true, reviewedConsentFixture: false, fixtureSql: fixtureSql + concurrentAddressSql });
});
