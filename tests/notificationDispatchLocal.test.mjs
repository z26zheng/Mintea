import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import test from 'node:test';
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
  }, signal, { serviceAccess: true });
});
