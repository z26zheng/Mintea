import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { fixtureReplyTo, mailReviewId, withNotificationMailFixture } from './support/notificationMailCapacity.mjs';
import { withLedgerEdgeWorker } from './support/ledgerEdgeWorker.mjs';

const data = result => {
  assert.ifError(result.error);
  return result.data;
};
const fixtureSql = `
  create function public.fixture_late_feedback(p_member uuid) returns void
  language plpgsql security definer set search_path = '' as $$
  begin
    update auth.users set email = 'replacement@example.test' where id = p_member;
    update mintea_mail.handoffs set first_at = first_at - interval '3 days',
      last_at = last_at - interval '3 days';
  end
  $$;
  create function public.fixture_mail_outcome(p_reference text) returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object('provider_id', h.provider_id, 'outcome', h.provider_outcome, 'at', h.provider_outcome_at)
      from mintea_mail.handoffs h where h.feedback_reference = p_reference;
  $$;
  create function public.fixture_age_mail_outcome(p_reference text, p_days integer, p_retain_sent boolean default false) returns void
  language plpgsql security definer set search_path = '' as $$
  begin
    update mintea_mail.handoffs set first_at = statement_timestamp() - make_interval(days => p_days),
      last_at = statement_timestamp() - make_interval(days => p_days) where feedback_reference = p_reference;
    if p_retain_sent then
      update public.notification_deliveries d set status = 'sent', provider_id = h.provider_id::text, sent_at = h.last_at
        from mintea_mail.handoffs h where h.feedback_reference = p_reference
          and d.id = h.delivery_id and d.notification_version = h.version and d.recipient_user_id = h.recipient_id;
    end if;
  end
  $$;
  revoke all on function public.fixture_late_feedback(uuid), public.fixture_mail_outcome(text),
    public.fixture_age_mail_outcome(text,integer,boolean) from public, anon, authenticated;
  grant execute on function public.fixture_late_feedback(uuid), public.fixture_mail_outcome(text),
    public.fixture_age_mail_outcome(text,integer,boolean) to service_role;`;

// Real dispatch, signed callback and one-click routes. All network calls
// terminate on loopback and every provider POST loses its response.
const workerLocal = {
  skip: process.env.MINTEA_LOCAL_MAIL_WORKERS !== '1', timeout: 120_000,
};

async function withLostNotificationMail(signal, run) {
  await withNotificationMailFixture(async ({ readers, edge, service, client }) => {
    const { owner, member } = readers;
    const { household_id } = data(await service.from('profiles').select('household_id').eq('id', owner.id).single());
    data(await client(owner).rpc('update_family_member_role', { p_user_id: member.id, p_role: 'owner' }));
    data(await service.from('notification_preferences').upsert({
      user_id: owner.id, notification_kind: 'family-membership', email_enabled: true,
    }));
    data(await service.from('notifications').insert({
      household_id, recipient_user_id: owner.id, notification_key: randomUUID(), notification_class: 'event',
      notification_kind: 'family-membership', severity: 'info', icon: 'people',
      title: 'Sensitive fixture', message: 'Sensitive fixture', action_label: 'Open', href: '/family',
    }));
    const sent = [];
    const signing = randomBytes(32);
    await withLedgerEdgeWorker({
      readers, edge, signal, script: new URL('../scripts/local-notification-workers.mjs', import.meta.url),
      variables: {
        MINTEA_ACCESS_EMAIL_ENABLED: 'true', MINTEA_NOTIFICATION_EMAIL_ENABLED: 'true', EMAIL_DELIVERY_MODE: 'send',
        RESEND_API_KEY: 'fictional', EMAIL_FROM: 'Mintea <alerts@example.test>', EMAIL_REPLY_TO: fixtureReplyTo,
        MINTEA_APP_URL: 'https://accounts.example.com',
        MINTEA_OPTIONAL_EMAIL_REVIEW_ID: mailReviewId, MINTEA_ALERT_UNSUBSCRIBE_SECRET: randomBytes(32).toString('hex'),
        RESEND_NOTIFICATION_WEBHOOK_SECRET: 'whsec_' + signing.toString('base64'),
      },
      provider: ({ url, method, body, headers }) => {
        if (url.pathname.startsWith('/fixture/reader/')) {
          const reader = Object.values(readers).find(reader => url.pathname.endsWith('/' + reader.id));
          assert.equal(method, 'GET');
          return { id: reader.id, email: reader.email, email_confirmed_at: new Date().toISOString() };
        }
        assert.equal(url.pathname, '/fixture/mail');
        assert.equal(method, 'POST');
        sent.push({ key: headers['idempotency-key'], ...JSON.parse(body.toString()), provider: randomUUID() });
        return { id: sent.at(-1).provider };
      },
    }, async ({ address, bearer }) => {
      const post = (path, auth = 'Bearer ' + edge.serviceToken) => fetch(address + path, {
        method: 'POST', body: '{}', signal, headers: { Authorization: auth, 'Content-Type': 'application/json' },
      });
      assert.equal((await post('notification-dispatch/access', bearer(member))).status, 401);
      assert.equal(sent.length, 0);
      const access = await post('notification-dispatch/access');
      assert.equal(access.status, 200);
      assert.deepEqual(await access.json(), { attempted: 1, sent: 0, skipped: 0, held: 0, failed: 1, uncertain: 0 });
      const optional = await post('notification-dispatch');
      assert.equal(optional.status, 200);
      assert.deepEqual(await optional.json(), {
        attempted: 1, sent: 0, suppressed: 0, failed: 1, failedRecipients: 0, nextCursor: null,
      });
      assert.equal(sent.length, 2);
      const [security, alert] = sent;
      assert.deepEqual(sent.map(item => item.to), [member.email, owner.email]);
      assert.match(security.key, /^access\//);
      assert.match(alert.key, /^notification\//);
      assert.equal(security.headers, undefined);
      for (const email of sent) {
        assert.equal(email.tags.length, 1);
        assert.equal(email.tags[0].name, 'mintea_delivery');
        assert.match(email.tags[0].value, /^[a-f0-9]{64}$/);
        assert.doesNotMatch(email.text + email.html, /Sensitive fixture/);
      }
      assert.notEqual(security.tags[0].value, alert.tags[0].value);
      const link = new URL(alert.headers['List-Unsubscribe'].slice(1, -1));
      assert.equal(link.origin, 'https://disposable.example.com');
      const target = new URL(link.pathname + link.search, address);
      const optedIn = async () => data(await service.from('notification_preferences')
        .select('email_enabled').eq('user_id', owner.id).eq('notification_kind', 'family-membership').single()).email_enabled;
      for (const method of ['GET', 'HEAD']) {
        const opened = await fetch(target, { method, redirect: 'manual', signal });
        assert.equal(opened.status, 303);
        assert.equal(opened.headers.get('location'), 'https://accounts.example.com/static/email/withdrawal' + link.search.replace('?', '#'));
        assert.equal(opened.headers.get('referrer-policy'), 'no-referrer');
        assert.equal(opened.headers.get('cache-control'), 'no-store');
        assert.equal(opened.headers.get('access-control-allow-origin'), null);
        assert.equal(await opened.text(), '');
      }
      assert.equal(await optedIn(), true);
      for (let attempt = 0; attempt < 2; attempt++) {
        const reply = await fetch(target, {
          method: 'POST', redirect: 'error', signal, body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }),
        });
        assert.equal(reply.status, 200);
        assert.equal(reply.headers.get('location'), null);
        assert.equal(await reply.text(), '');
      }
      assert.equal(await optedIn(), false);
      const feedback = async (email, { to = email.to, id = email.provider, tag = email.tags[0].value, tamper = false,
        type = email === alert ? 'email.bounced' : 'email.complained', occurredAt = new Date().toISOString(),
      } = {}) => {
        const eventId = 'msg_' + randomUUID();
        const timestamp = Math.floor(Date.now() / 1000);
        const body = JSON.stringify({
          type, created_at: occurredAt,
          data: { email_id: id, to: [to], ...(tag === null ? {} : { tags: { mintea_delivery: tag } }),
            ...(type === 'email.bounced' ? { bounce: { type: 'Permanent' } } : {}) },
        });
        const signature = createHmac('sha256', signing).update(eventId + '.' + timestamp + '.' + body).digest('base64');
        const response = await fetch(address + 'notification-email-feedback', {
          method: 'POST', signal, body: tamper ? body + ' ' : body, headers: {
            'Content-Type': 'application/json', 'svix-id': eventId, 'svix-timestamp': String(timestamp),
            'svix-signature': 'v1,' + signature,
          },
        });
        assert.equal(await response.text(), '');
        return response.status;
      };
      const suppressed = () => service.from('notification_email_suppressions').select('email,reason').order('email').then(data);
      const receipt = email => service.rpc('fixture_mail_outcome', { p_reference: email.tags[0].value }).then(data);
      const age = (email, days, retainSent = false) => service.rpc('fixture_age_mail_outcome', {
        p_reference: email.tags[0].value, p_days: days, p_retain_sent: retainSent,
      }).then(data);
      await run({ security, alert, owner, member, service, client, feedback, suppressed, receipt, age });
      assert.equal((await (await post('notification-dispatch/access')).json()).attempted, 0);
      assert.equal((await (await post('notification-dispatch')).json()).attempted, 0);
      assert.equal(sent.length, 2);
    });
  }, signal, { serviceAccess: true, edgeAccess: true, project: 'https://disposable.example.com', fixtureSql });
}

test('signed callbacks recover both lost sends after opt-out and an address change without suppressing unrelated mail', workerLocal, async ({ signal }) => {
  await withLostNotificationMail(signal, async ({ security, alert, owner, member, service, feedback, suppressed }) => {
    data(await service.rpc('fixture_late_feedback', { p_member: member.id }));
    assert.equal(await feedback(security, { tamper: true }), 401);
    assert.equal(await feedback(security, { to: 'replacement@example.test' }), 200);
    assert.equal(await feedback(alert, { tag: security.tags[0].value }), 200);
    assert.equal(await feedback(security, { tag: 'f'.repeat(64) }), 200);
    assert.deepEqual(await suppressed(), []);

    assert.equal(await feedback(security), 200);
    assert.equal(await feedback(alert, { id: security.provider }), 200);
    assert.deepEqual(await suppressed(), [{ email: member.email, reason: 'complaint' }]);
    assert.equal(await feedback(alert), 200);
    assert.deepEqual(await suppressed(), [
      { email: member.email, reason: 'complaint' }, { email: owner.email, reason: 'hard-bounce' },
    ]);
    assert.equal(data(await service.from('notification_deliveries').select('status')
      .eq('recipient_user_id', owner.id).single()).status, 'suppressed');
    data(await service.from('notification_email_suppressions').delete().in('email', [owner.email, member.email]));
    assert.equal(await feedback(security), 200);
    assert.equal(await feedback(alert), 200);
    assert.equal(await feedback(alert, { id: randomUUID() }), 200);
    assert.deepEqual(await suppressed(), [], 'duplicate or conflicting callbacks must preserve manual clearance');
  });
});

test('signed outcomes recover lost sends and retain only bounded evidence of the original delivery', workerLocal, async ({ signal }) => {
  await withLostNotificationMail(signal, async ({ security, alert, owner, member, service, client, feedback, suppressed, receipt, age }) => {
    const blank = { provider_id: null, outcome: null, at: null };
    const moment = Date.now();
    const timeAt = offset => new Date(moment + offset).toISOString();
    const failure = { type: 'email.failed', occurredAt: timeAt(0) };
    assert.equal((await client(owner).rpc('record_notification_email_outcome', {
      p_provider_id: alert.provider, p_email: alert.to, p_outcome: 'failed', p_occurred_at: timeAt(0), p_reference: alert.tags[0].value,
    })).error?.code, '42501');
    assert.equal(await feedback(security, { ...failure, tag: null }), 503, 'an early untagged event must wait for acceptance');
    assert.deepEqual(await receipt(security), blank);
    await age(security, 45);
    assert.equal(await feedback(security, failure), 200);
    assert.deepEqual(await receipt(security), blank, 'even the exact tag cannot bind a receipt after 45 days');
    await age(security, 0);
    data(await service.rpc('fixture_late_feedback', { p_member: member.id }));

    const delay = { type: 'email.delivery_delayed', occurredAt: timeAt(-1000) };
    assert.equal(await feedback(security, { ...delay, to: 'replacement@example.test' }), 200);
    assert.equal(await feedback(security, { ...delay, tag: alert.tags[0].value }), 200);
    assert.deepEqual(await receipt(security), blank);
    assert.equal(await feedback(security, delay), 200);
    assert.equal((await receipt(security)).provider_id, security.provider, 'the original tagged provider can recover lost acceptance');
    assert.equal((await receipt(security)).outcome, 'delayed');
    assert.equal(await feedback(security, { ...failure, tag: null }), 200);
    const failed = await receipt(security);
    assert.equal(failed.outcome, 'failed', 'acceptance evidence does not mask a later delivery failure');
    assert.equal(new Date(failed.at).toISOString(), timeAt(0));
    assert.equal(await feedback(security, failure), 200);
    assert.equal(await feedback(security, { ...delay, occurredAt: timeAt(500) }), 200);
    assert.equal(await feedback(security, { type: 'email.delivered', occurredAt: timeAt(-1000) }), 200);
    assert.equal(await feedback(security, { type: 'email.delivered', occurredAt: timeAt(0) }), 200);
    assert.deepEqual(await receipt(security), failed, 'replay, stale delivery and delay cannot erase terminal evidence');

    const held = { type: 'email.suppressed', occurredAt: timeAt(0) };
    assert.equal(await feedback(alert, { ...held, id: security.provider }), 200);
    assert.deepEqual(await receipt(alert), blank);
    assert.equal(await feedback(alert, held), 200);
    assert.equal((await receipt(alert)).provider_id, alert.provider);
    assert.equal((await receipt(alert)).outcome, 'suppressed');
    assert.equal(await feedback(alert, { type: 'email.delivered', occurredAt: timeAt(500) }), 200);
    assert.equal((await receipt(alert)).outcome, 'delivered', 'a newer authenticated terminal outcome can correct the record');
    assert.deepEqual(await suppressed(), [], 'delivery outcomes never block future mail to the address');
    assert.equal(data(await service.from('notification_deliveries').select('status')
      .eq('recipient_user_id', owner.id).single()).status, 'suppressed', 'late acceptance leaves optional opt-out in place');

    await age(alert, 90, true);
    assert.equal(await feedback(alert, { ...held, occurredAt: timeAt(1000) }), 200);
    assert.equal((await receipt(alert)).outcome, 'delivered', 'old receipts cannot accept new outcome metadata');
    data(await service.rpc('prune_notification_email_history'));
    assert.deepEqual(await receipt(alert), { ...blank, provider_id: alert.provider }, 'pruning preserves the original protected correlation');
    assert.equal(await feedback(alert, held), 200);
    assert.deepEqual(await receipt(alert), { ...blank, provider_id: alert.provider }, 'a callback cannot restore expired metadata');
  });
});
