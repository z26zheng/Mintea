import assert from 'node:assert/strict';
import { sendEmail, type EmailConfig } from '../_shared/email.ts';
import { createNotificationDispatchHandler, isScheduler } from './handler.ts';

const request = (method = 'POST') => new Request('https://example.test/notification-dispatch', { method });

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
