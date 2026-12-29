import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { sendEmail, type EmailConfig } from '../_shared/email.ts';
import type { Caller } from '../_shared/supabase.ts';
import { dispatchRecipient } from './delivery.ts';
import { createNotificationDispatchHandler, isScheduler } from './handler.ts';

const request = (method = 'POST') => new Request('https://example.test/notification-dispatch', { method });

Deno.test('optional dispatch authorizes the frozen tag for the delivery row and current version', async () => {
  const userId = 'reader';
  const householdId = 'family';
  const providerId = '382a0000-0310-4000-a000-000000000001';
  const review = {
    review_id: '382a0000-0310-4000-a000-000000000002', sender: 'dispatch@example.test', reply_to: 'support@example.test',
    legal_name: 'Fictional Sender', postal_address: '1 Fixture Lane, Testville', app_origin: 'https://mintea.example.com',
    project_origin: 'https://database.example.com',
  };
  const delivery = {
    id: '9AFC0000-0310-4000-A000-000000000001', notification_version: 7, attempts: 2,
    notification_kind: 'weekly-review', idempotency_key: 'notification/different-notification/7',
  };
  const query = {
    select: () => query, eq: () => query, is: () => query, order: () => query,
    limit: async () => ({ data: [] }),
    single: async () => ({ data: { timezone: 'UTC' } }),
    in: async () => ({ data: ['connection-health', 'budget'].map((notification_kind) =>
      ({ notification_kind, in_app_enabled: false, email_enabled: false })) }),
  };
  const calls: string[] = [];
  let digest: unknown;
  let providerRequest: RequestInit | undefined;
  const admin = {
    from(table: string) {
      assert.ok(['notification_preferences', 'notifications', 'households'].includes(table), table);
      return query;
    },
    async rpc(name: string, args: Record<string, unknown>) {
      if (name === 'read_optional_email_review') return { data: review };
      if (name === 'refresh_connection_notifications') {
        assert.deepEqual(args, { p_household_id: householdId, p_user_id: userId });
        return { data: { upserted: 0, resolved: 0 } };
      }
      if (name === 'refresh_weekly_review_notification') return { data: 0 };
      if (name === 'notification_email_page') return { data: [delivery] };
      calls.push(name);
      assert.equal(args.p_delivery_id, delivery.id);
      assert.equal(args.p_version, delivery.notification_version);
      assert.equal(args.p_attempt, 3);
      if (name === 'begin_notification_email_handoff') {
        assert.equal(args.p_sender_review_id, review.review_id);
        digest = args.p_payload_digest;
        return { data: 'ready' };
      }
      assert.equal(name, 'accept_notification_email_handoff');
      assert.equal(args.p_provider_id, providerId);
      return { data: true };
    },
    auth: { admin: { getUserById: async () => ({
      data: { user: { id: userId, email: 'reader@example.test', email_confirmed_at: '2026-12-25T00:00:00Z' } },
    }) } },
  } as unknown as Caller['admin'];
  const settings: Record<string, string> = {
    MINTEA_APP_URL: 'https://mintea.example.com', SUPABASE_URL: 'https://database.example.com',
    MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'bc'.repeat(32), MINTEA_OPTIONAL_EMAIL_REVIEW_ID: review.review_id,
  };
  const result = await dispatchRecipient({ admin, userId, householdId },
    { deliveryMode: 'send', apiKey: 'fixture-key', from: review.sender, replyTo: review.reply_to }, {
      env: (name) => settings[name],
      fetcher: async (_url, init) => {
        calls.push('provider request');
        providerRequest = init;
        return Response.json({ id: providerId });
      },
    });
  assert.deepEqual(calls, ['begin_notification_email_handoff', 'provider request', 'accept_notification_email_handoff']);
  assert.deepEqual(result, { attempted: 1, sent: 1, suppressed: 0, failed: 0 });
  assert.ok(providerRequest);
  const body = String(providerRequest.body);
  const payload = JSON.parse(body);
  const reference = createHash('sha256').update('mintea-mail:v1:9afc0000-0310-4000-a000-000000000001:7').digest('hex');
  assert.deepEqual(payload.tags, [{ name: 'mintea_delivery', value: reference }]);
  assert.equal(digest, createHash('sha256').update(body).digest('hex'));
  assert.match(payload.headers['List-Unsubscribe'], /[?]token=[0-9a-f]{64}>$/);
  const token = new URL(payload.headers['List-Unsubscribe'].slice(1, -1)).searchParams.get('token');
  for (const content of [payload.html, payload.text]) {
    assert.ok(content.includes(review.app_origin + '/static/email/withdrawal#token=' + token));
    assert.ok(content.includes(review.legal_name));
    assert.ok(content.includes(review.postal_address));
    assert.ok(content.includes(review.reply_to));
  }
  assert.equal(payload.reply_to, review.reply_to);
  assert.equal(new Headers(providerRequest.headers).get('Idempotency-Key'), delivery.idempotency_key);
});

Deno.test('paused dispatch leaves the same queued delivery available until explicitly enabled for live sending', async () => {
  let enabled = false;
  let config: EmailConfig = { deliveryMode: 'send', apiKey: 'fixture-key', from: 'dispatch@example.test' };
  let providerRequests = 0;
  let reads = 0;
  const queued = [{ state: 'pending', id: 'original-notification' }];
  const dispatch = createNotificationDispatchHandler(async (_request, checkedConfig) => {
    for (const delivery of queued.filter(({ state }) => state === 'pending')) {
      const result = await sendEmail({
        to: 'recipient@example.test', subject: 'A synthetic alert', text: 'Alert', html: '<p>Alert</p>',
        idempotencyKey: delivery.id,
      }, {
        config: checkedConfig,
        fetcher: (_url, options) => {
          providerRequests++;
          assert.equal(new Headers(options?.headers).get('Idempotency-Key'), 'original-notification');
          return Promise.resolve(Response.json({ id: 'synthetic-provider-id' }));
        },
      });
      assert.equal(result.id, 'synthetic-provider-id');
      delivery.state = 'sent';
    }
    return Response.json({ sent: providerRequests });
  }, { enabled: () => enabled, readConfig: () => { reads++; return config; } });

  const disabled = await dispatch(request());
  assert.equal(disabled.status, 503);
  assert.equal(disabled.headers.get('Retry-After'), '60');
  assert.equal(disabled.headers.get('Cache-Control'), 'no-store');
  assert.equal(reads, 0);

  enabled = true;
  config = { deliveryMode: 'log' };
  assert.equal((await dispatch(request())).status, 503);
  assert.equal(queued[0].state, 'pending');
  assert.equal(providerRequests, 0);

  config = { deliveryMode: 'send', apiKey: 'fixture-key', from: 'dispatch@example.test' };
  assert.deepEqual(await (await dispatch(request())).json(), { sent: 1 });
  assert.deepEqual(await (await dispatch(request())).json(), { sent: 1 });
  assert.deepEqual(queued, [{ state: 'sent', id: 'original-notification' }]);
});

Deno.test('preflights still identify the release, and missing provider configuration never starts dispatch', async () => {
  const dispatch = createNotificationDispatchHandler(() => {
    assert.fail('The outbox must stay untouched');
  }, {
    enabled: () => true,
    readConfig: () => { throw new Error('Missing provider configuration'); },
  });
  const preflight = await dispatch(request('OPTIONS'));
  assert.equal(preflight.status, 200);
  assert.equal(preflight.headers.get('X-Mintea-Release'), 'local');
  assert.equal((await dispatch(request('GET'))).status, 405);
  assert.equal((await dispatch(request())).status, 500);
});

Deno.test('the exact access routes require the scheduler bearer and a separate send switch', async () => {
  let accessEnabled = false;
  let optionalEnabled = true;
  let config: EmailConfig = { deliveryMode: 'send', apiKey: 'fixture-key', from: 'dispatch@example.test' };
  let accessRuns = 0;
  let optionalRuns = 0;
  const dispatch = createNotificationDispatchHandler(() => {
    optionalRuns++;
    return Promise.resolve(Response.json({ sent: 0 }));
  }, {
    enabled: () => optionalEnabled,
    accessEnabled: () => accessEnabled,
    authorizeAccess: req => isScheduler(req, 'service-key'),
    readConfig: () => config,
    dispatchAccess: () => {
      accessRuns++;
      return Promise.resolve(Response.json({ sent: 0 }));
    },
  });
  const call = (path: string, authorization = 'Bearer service-key', method = 'POST') =>
    dispatch(new Request('https://example.test' + path, { method, headers: { authorization } }));

  assert.equal((await call('/notification-dispatch/access')).status, 503);
  assert.equal((await call('/functions/v1/notification-dispatch')).status, 200);
  optionalEnabled = false;
  accessEnabled = true;
  for (const bearer of ['', 'Bearer ordinary-user', 'Bearer service-kex', 'bearer service-key']) {
    assert.equal((await call('/notification-dispatch/access', bearer)).status, 401);
  }
  for (const path of ['/notification-dispatch/access/', '/notification-dispatch/Access',
    '/notification-dispatch/other', '/functions/v1/notification-dispatch/access/extra']) {
    assert.equal((await call(path)).status, 404);
  }
  assert.equal((await call('/notification-dispatch/access', 'Bearer service-key', 'GET')).status, 405);
  config = { deliveryMode: 'log' };
  assert.equal((await call('/functions/v1/notification-dispatch/access')).status, 503);
  assert.equal(accessRuns, 0);
  config = { deliveryMode: 'send' };
  assert.equal((await call('/notification-dispatch/access')).status, 200);
  assert.equal((await call('/functions/v1/notification-dispatch/access')).status, 200);
  assert.equal((await call('/notification-dispatch')).status, 503);
  assert.equal(optionalRuns, 1);
  assert.equal(accessRuns, 2);
});


Deno.test('optional dispatch closes before recipient lookup on missing, restored or mismatched sender review', async () => {
  const active = {
    review_id: '382a0000-0310-4000-a000-000000000002', sender: 'dispatch@example.test', reply_to: 'support@example.test',
    legal_name: 'Fictional Sender', postal_address: '1 Fixture Lane, Testville',
    app_origin: 'https://mintea.example.com', project_origin: 'https://database.example.com',
  };
  const config = { deliveryMode: 'send', apiKey: 'fixture-key', from: active.sender, replyTo: active.reply_to } as const;
  for (const { data, env = {}, override = {} } of [
    { data: null },
    { data: { ...active, postal_address: '' } },
    { data: { ...active, legal_name: '' } },
    { data: { ...active, app_origin: 'https://different.example.com' } },
    { data: { ...active, project_origin: 'https://different.example.com' } },
    { data: active, env: { MINTEA_OPTIONAL_EMAIL_REVIEW_ID: undefined } },
    { data: active, env: { MINTEA_OPTIONAL_EMAIL_REVIEW_ID: '382a0000-0310-4000-a000-000000000003' } },
    { data: active, override: { from: 'other@example.test' } },
    { data: active, override: { replyTo: undefined } },
  ]) {
    const settings: Record<string, string | undefined> = {
      MINTEA_APP_URL: active.app_origin, SUPABASE_URL: active.project_origin,
      MINTEA_ALERT_UNSUBSCRIBE_SECRET: 'bc'.repeat(32), MINTEA_OPTIONAL_EMAIL_REVIEW_ID: active.review_id, ...env,
    };
    const calls: string[] = [];
    const admin = {
      rpc: (name: string) => { calls.push(name); return Promise.resolve({ data }); },
      from: () => assert.fail('Must not read recipient settings'),
    } as unknown as Caller['admin'];
    const result = await dispatchRecipient({ admin, userId: 'reader', householdId: 'family' }, { ...config, ...override }, {
      env: name => settings[name],
      fetcher: () => assert.fail('Must not reach the provider'),
    });
    assert.deepEqual(result, { attempted: 0, sent: 0, suppressed: 0, failed: 0, deferred: 1, retryAfterSeconds: 3600 });
    assert.deepEqual(calls, ['read_optional_email_review']);
  }
});
