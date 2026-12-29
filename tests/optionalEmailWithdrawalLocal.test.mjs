import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import {
  fixtureAppOrigin, fixtureReplyTo, fixtureSender, mailReviewId, withNotificationMailFixture,
} from './support/notificationMailCapacity.mjs';
import { withLedgerEdgeWorker } from './support/ledgerEdgeWorker.mjs';

const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const fixtureSql = `
  create function public.fixture_optional_link_age(p_user uuid,p_hours integer,p_provider uuid) returns void
  language plpgsql security definer set search_path = '' as $$
  begin
    update mintea_mail.handoffs h
      set first_at = clock_timestamp()-make_interval(hours=>p_hours+1),
          last_at = clock_timestamp()-make_interval(hours=>p_hours), provider_id = p_provider
      where h.delivery_id = (select most_recent.delivery_id from mintea_mail.handoffs most_recent
        where most_recent.recipient_id=p_user and not most_recent.access_notice
        order by most_recent.last_at desc limit 1)
      and h.recipient_id=p_user;
  end
  $$;
  create function public.fixture_optional_advance(p_reference text, p_hours integer) returns jsonb
  language sql security definer set search_path = '' as $$
    update mintea_mail.handoffs h set
      first_at = h.first_at - make_interval(hours=>p_hours),
      last_at = h.last_at - make_interval(hours=>p_hours),
      provider_sent_at = h.provider_sent_at - make_interval(hours=>p_hours),
      withdrawal_extended_at = h.withdrawal_extended_at - make_interval(hours=>p_hours),
      provider_outcome_at = h.provider_outcome_at - make_interval(hours=>p_hours)
    where h.feedback_reference=p_reference and not h.access_notice
    returning jsonb_build_object('accepted', h.provider_id is not null, 'sent', h.provider_sent_at is not null,
      'outcome', h.provider_outcome, 'extended', h.withdrawal_extended_at is not null, 'active', h.token_digest is not null);
  $$;
  create function public.fixture_optional_link_suspension(p_user uuid,p_active boolean) returns void
  language sql security definer set search_path = '' as $$
    update auth.users set banned_until = case when p_active then clock_timestamp() + interval '1 day' end where id=p_user;
  $$;
  revoke all on function public.fixture_optional_link_age(uuid,integer,uuid),
    public.fixture_optional_advance(text,integer), public.fixture_optional_link_suspension(uuid,boolean)
    from public,anon,authenticated;
  grant execute on function public.fixture_optional_link_age(uuid,integer,uuid),
    public.fixture_optional_advance(text,integer), public.fixture_optional_link_suspension(uuid,boolean)
    to service_role;
`;

test('signed-out browser and inbox POSTs survive cleanup through day 60, including a delayed send or lost provider reply', {
  skip: process.env.MINTEA_LOCAL_OPTIONAL_WITHDRAWAL !== '1', timeout: 120_000,
}, async ({ signal }) => {
  await withNotificationMailFixture(async ({ readers, edge, client, service }) => {
    const { owner } = readers;
    const reader = client(owner);
    const home = data(await reader.from('profiles').select('household_id').eq('id', owner.id).single()).household_id;
    const signing = randomBytes(32);
    const sent = [];
    const providerSecret = 'whsec_' + signing.toString('base64');
    await withLedgerEdgeWorker({
      readers, edge, signal, script: new URL('../scripts/local-notification-workers.mjs', import.meta.url),
      variables: {
        MINTEA_NOTIFICATION_EMAIL_ENABLED: 'true', EMAIL_DELIVERY_MODE: 'send',
        RESEND_API_KEY: 'fictional', EMAIL_FROM: fixtureSender, EMAIL_REPLY_TO: fixtureReplyTo,
        MINTEA_APP_URL: fixtureAppOrigin, MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId,
        MINTEA_ALERT_UNSUBSCRIBE_SECRET: randomBytes(32).toString('hex'), RESEND_NOTIFICATION_WEBHOOK_SECRET: providerSecret,
      },
      provider: ({ url, headers, body }) => {
        if (url.pathname.startsWith('/fixture/reader/')) {
          assert.ok(url.pathname.endsWith(owner.id));
          return { id: owner.id, email: owner.email, email_confirmed_at: new Date().toISOString() };
        }
        assert.equal(url.pathname, '/fixture/mail');
        sent.push({ key: headers['idempotency-key'], providerId: randomUUID(), ...JSON.parse(body) });
        return { id: sent.at(-1).providerId };
      },
    }, async ({ address }) => {
      const dispatch = async () => {
        const result = await fetch(address + 'notification-dispatch', {
          method: 'POST', signal, body: '{}', headers: {
            Authorization: 'Bearer ' + edge.serviceToken, 'Content-Type': 'application/json',
          },
        });
        assert.equal(result.status, 200);
        return result.json();
      };
      const preference = async () => data(await reader.from('notification_preferences')
        .select('email_enabled,email_choice_version').eq('user_id', owner.id).eq('notification_kind','family-membership').maybeSingle());
      const withdrawInbox = async fixture => fetch(new URL(fixture.pathname + fixture.search, address), {
        method: 'POST', signal, body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }),
      });
      const withdrawPage = (token, origin = fixtureAppOrigin) => fetch(address + 'notification-email-feedback/withdrawal', {
        method: 'POST', signal, body: new URLSearchParams({ token }), headers: { Origin: origin },
      });
      for (const [day, browser, accepted, suspended, eventType, lag = 0, elapsed = 0, followUp = 0] of [
        [44, false, false, false, false], [45, true, true, false, false], [46, false, false, false, false],
        [59, true, true, true, false], [60, false, true, false, false], [61, true, false, false, false],
        // Age a real admitted handoff first, then prune BEFORE the callback.
        // The event time is lag days before receipt. Advance by elapsed days
        // after receipt, so the opt-out occurs lag + elapsed days after the event.
        [46, true, false, false, 'email.delivered', 6, 54],
        [46, false, false, true, 'email.delivered', 0, 60],
        [46, true, false, false, 'email.sent', 0, 60],
        [46, false, true, false, 'email.sent', 6, 54],
        [46, true, true, false, 'email.delivery_delayed', 0, 60],
        [46, false, false, false, 'email.sent', 6, 70],
        // Signed delay on day 60 keeps the link active past the usual
        // receipt window. A day-100 event can reach us on day 100 or 102.
        [60, true, false, false, 'email.delivered', 0, 60, 40],
        [60, false, false, false, 'email.sent', 2, 58, 42],
        [60, false, true, true, 'email.delivered', 0, 74, 40],
        [60, true, true, false, 'email.sent', 2, 74, 42],
        [76, false, false, false, false],
      ]) {
        data(await reader.rpc('consent_optional_notification_email', {
          p_user_id: owner.id, p_household_id: home, p_kind: 'family-membership',
          p_expected: (await preference())?.email_choice_version ?? null,
          p_disclosure: 'optional-alerts-v1', p_review_id: mailReviewId, p_expected_email: owner.email,
        }));
        data(await service.from('notifications').insert({
          household_id: home, recipient_user_id: owner.id, notification_key: randomUUID(), notification_class: 'event',
          notification_kind: 'family-membership', severity: 'info', icon: 'people',
          title: 'Do not expose test titles', message: 'Do not expose test messages', action_label: 'Open', href: '/family',
        }));
        const count = sent.length;
        assert.equal((await dispatch()).failed, 1, 'the provider received one fictional attempt but the reply was lost');
        assert.equal(sent.length, count + 1);
        const { html, text, headers, providerId, tags } = sent.at(-1);
        const inbox = new URL(headers['List-Unsubscribe'].slice(1, -1));
        const token = inbox.searchParams.get('token');
        assert.match(token, /^[0-9a-f]{64}$/);
        for (const content of [html, text]) {
          assert.ok(content.includes(fixtureAppOrigin + '/static/email/withdrawal#token=' + token));
          assert.doesNotMatch(content, /Do not expose test/);
        }
        const safelyOpened = await fetch(new URL(inbox.pathname + inbox.search, address), { redirect: 'manual', signal });
        assert.equal(safelyOpened.status, 303);
        assert.equal(safelyOpened.headers.get('location'), fixtureAppOrigin + '/static/email/withdrawal#token=' + token);
        assert.equal((await preference()).email_enabled, true);

        data(await service.rpc('fixture_optional_link_age', {
          p_user: owner.id, p_hours: day * 24, p_provider: accepted ? providerId : null,
        }));
        const reference = tags[0].value;
        const advance = async hours => data(await service.rpc('fixture_optional_advance', { p_reference: reference, p_hours: hours }));
        const report = async (type, daysAgo) => {
          const event = JSON.stringify({ type, created_at: new Date(Date.now() - daysAgo * 86400_000).toISOString(),
            data: { email_id: providerId, to: [owner.email], tags: { mintea_delivery: tags[0].value } } });
          const id = 'msg_' + randomUUID();
          const time = Math.floor(Date.now() / 1000);
          const signature = createHmac('sha256', signing).update(id + '.' + time + '.' + event).digest('base64');
          assert.equal((await fetch(address + 'notification-email-feedback', {
            method: 'POST', signal, body: event, headers: {
              'Content-Type': 'application/json', 'svix-id': id, 'svix-timestamp': String(time), 'svix-signature': 'v1,' + signature,
            },
          })).status, 200);
        };
        if (eventType) {
          data(await service.rpc('prune_notification_email_history'));
          assert.equal((await advance(0)).accepted, accepted);
          if (followUp) {
            await report('email.delivery_delayed', 0);
            assert.deepEqual(await advance(followUp * 24), {
              accepted: true, sent: false, extended: true, active: true, outcome: 'delayed',
            });
            data(await service.rpc('prune_notification_email_history'));
            assert.equal((await advance(0)).active, true);
          }
          await report(eventType, lag);
          assert.deepEqual(await advance(elapsed * 24), {
            accepted: true, sent: eventType === 'email.sent', extended: !!followUp || eventType !== 'email.sent', active: true,
            outcome: eventType === 'email.delivered' ? 'delivered' : eventType === 'email.delivery_delayed' || followUp ? 'delayed' : null,
          });
        }
        data(await service.rpc('prune_notification_email_history'));
        if (suspended) data(await service.rpc('fixture_optional_link_suspension', { p_user: owner.id, p_active: true }));
        assert.equal((await withdrawPage(token, 'https://wrong.example.com')).status, 403);
        assert.equal((await withdrawPage((token[0] === 'a' ? 'b' : 'a') + token.slice(1))).status, 200);
        const stop = () => browser ? withdrawPage(token) : withdrawInbox(inbox);
        assert.equal((await stop()).status, 200);
        assert.equal((await stop()).status, 200);
        if (suspended) data(await service.rpc('fixture_optional_link_suspension', { p_user: owner.id, p_active: false }));
        const expired = eventType ? lag + elapsed >= 75 : day >= 75;
        assert.equal((await preference()).email_enabled, expired, 'choice after ' + (day + followUp) + ' days and ' + (eventType || 'no event'));
        const evidence = await advance(0);
        if (evidence) assert.deepEqual([evidence.sent, evidence.extended, evidence.active], [false, false, false]);
        assert.equal(sent.length, count + 1, 'none of the withdrawal operations invokes a provider');
      }
    });
  }, signal, { serviceAccess: true, edgeAccess: true, project: 'https://disposable.example.com', reviewedConsentFixture: false, fixtureSql });
});
