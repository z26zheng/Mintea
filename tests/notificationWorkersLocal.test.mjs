import assert from 'node:assert/strict';
import { createHmac, randomBytes, randomUUID } from 'node:crypto';
import test from 'node:test';
import { withLedgerFixture } from '../scripts/local-ledger-fixture.mjs';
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
  revoke all on function public.fixture_late_feedback(uuid) from public, anon, authenticated;
  grant execute on function public.fixture_late_feedback(uuid) to service_role;`;

// Real dispatch, signed callback and one-click routes. All network calls
// terminate on loopback and every provider POST loses its response.
test('signed callbacks recover both lost sends after opt-out and an address change without suppressing unrelated mail', {
  skip: process.env.MINTEA_LOCAL_MAIL_WORKERS !== '1', timeout: 120_000,
}, async ({ signal }) => {
  await withLedgerFixture(async ({ readers, edge, service, client }) => {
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
        RESEND_API_KEY: 'fictional', EMAIL_FROM: 'Mintea <alerts@example.test>',
        MINTEA_ALERT_UNSUBSCRIBE_SECRET: randomBytes(32).toString('hex'),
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
      assert.equal((await fetch(target, { signal })).status, 405);
      assert.equal(await optedIn(), true);
      assert.equal((await fetch(target, {
        method: 'POST', signal, body: new URLSearchParams({ 'List-Unsubscribe': 'One-Click' }),
      })).status, 204);
      assert.equal(await optedIn(), false);
      data(await service.rpc('fixture_late_feedback', { p_member: member.id }));

      const feedback = async (email, { to = email.to, id = email.provider, tag = email.tags[0].value, tamper = false } = {}) => {
        const eventId = 'msg_' + randomUUID();
        const timestamp = Math.floor(Date.now() / 1000);
        const bounce = email === alert;
        const body = JSON.stringify({
          type: bounce ? 'email.bounced' : 'email.complained',
          data: { email_id: id, to: [to], tags: { mintea_delivery: tag }, ...(bounce ? { bounce: { type: 'Permanent' } } : {}) },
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
      assert.equal((await (await post('notification-dispatch/access')).json()).attempted, 0);
      assert.equal((await (await post('notification-dispatch')).json()).attempted, 0);
      assert.equal(sent.length, 2);
    });
  }, signal, { serviceAccess: true, edgeAccess: true, fixtureSql });
});
