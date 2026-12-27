import assert from 'node:assert/strict';
import { sendEmail, type EmailConfig } from '../_shared/email.ts';
import { createNotificationDispatchHandler } from './handler.ts';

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
