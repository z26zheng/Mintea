import assert from 'node:assert/strict';
import test from 'node:test';

import { createPushEnrollment, pushDeliveryId, waitForPushPermissionReturn } from '../apps/mintea/lib/nativePushState.ts';
import { handoffNativePush, readNativePushReceipts } from '../supabase/functions/_shared/expoPush.ts';

const id = '7ba2fe74-ed45-46b1-9b84-607d72af59aa';
const installationId = '593384e6-c673-41f7-b387-3f1d57cf64cc';
const proof = 'a'.repeat(64);
const reader = { userId: 'viewer', sessionId: 'session' };
const providerToken = 'ExpoPushToken[synthetic]';

function fakeEnrollment(overrides = {}) {
  let stored = null;
  const events = [];
  const enrollment = createPushEnrollment({
    load: async () => stored,
    save: async (value) => { stored = value; events.push(value?.phase ?? 'cleared'); },
    identifiers: async () => ({ id, installationId, proof }),
    requestPermission: async () => { events.push('permission'); return true; },
    getToken: async () => { events.push('token'); return providerToken; },
    revokeRemote: async () => { events.push('revoke'); },
    ...overrides,
  });
  const registration = {
    reserve: async (bindingId, device, revokeProof) => {
      assert.deepEqual([bindingId, device, revokeProof], [id, installationId, proof]);
      events.push('reserve');
      return true;
    },
    activate: async (bindingId, token) => {
      assert.deepEqual([bindingId, token], [id, providerToken]);
      events.push('activate');
      return true;
    },
  };
  return { enrollment, events, registration, stored: () => stored };
}

function reconcile(enrollment, args = {}) {
  return enrollment.reconcile({
    reader, userId: reader.userId, identityKnown: true, available: true, canReconcile: () => true, canRenew: () => true,
    getPermission: async () => true, renew: async () => true,
    ...args,
  });
}

test('foreground never prompts and opt-in reserves before asking for permission', async () => {
  const { enrollment, events, registration, stored } = fakeEnrollment();
  await reconcile(enrollment);
  assert.deepEqual(events, []);
  await enrollment.enable(reader, registration, () => false);
  assert.deepEqual(events, []);
  await enrollment.enable(reader, registration, () => true);
  assert.deepEqual(events, ['pending', 'reserve', 'permission', 'token', 'activate', 'active']);
  assert.deepEqual(stored(), { ...reader, id, proof, phase: 'active' });
  let renewed = false;
  await reconcile(enrollment, { renew: async (deviceId) => { renewed = deviceId === id; return true; } });
  assert.equal(renewed, true);
  await reconcile(enrollment, { getPermission: async () => false });
  assert.deepEqual(events.slice(-3), ['revoking', 'revoke', 'cleared']);
});

test('a canceled permission request or a new reader cannot activate a reserved binding', async () => {
  let granted;
  let started;
  const asked = new Promise((resolve) => { started = resolve; });
  const permission = new Promise((resolve) => { granted = resolve; });
  const { enrollment, events, registration, stored } = fakeEnrollment({
    requestPermission: async () => { started(); return permission; },
  });
  const enablement = enrollment.enable(reader, registration, () => true);
  await asked;
  await reconcile(enrollment, { reader: null, userId: 'someone-else', identityKnown: false });
  granted(true);
  await enablement;
  assert.deepEqual(events, ['pending', 'reserve', 'revoking', 'revoke', 'cleared']);
  assert.equal(stored(), null);

  const denied = fakeEnrollment({ requestPermission: async () => false });
  await denied.enrollment.enable(reader, denied.registration, () => true);
  assert.equal(denied.events.includes('token'), false);
  assert.deepEqual(denied.enrollment.getSnapshot().permissionDeniedFor, reader);
});

test('a permission grant waits for active account access and never activates after cancellation', async () => {
  for (const result of ['ready', 'canceled']) {
    let access = 'ready';
    const waiting = Promise.withResolvers();
    let notify;
    const { enrollment, events, registration } = fakeEnrollment({
      requestPermission: async () => { access = 'waiting'; return true; },
    });
    const enabled = enrollment.enable(reader, {
      ...registration,
      waitForPermissionReturn: () => waitForPushPermissionReturn(() => access, (update) => {
        notify = update;
        waiting.resolve();
        return () => { notify = undefined; };
      }),
    }, () => access === 'ready');
    await waiting.promise;
    assert.deepEqual(events, ['pending', 'reserve']);
    assert.equal(enrollment.getSnapshot().busy, true);
    access = result;
    notify();
    await enabled;
    assert.equal(notify, undefined);
    assert.deepEqual(events.slice(2), result === 'ready' ? ['token', 'activate', 'active'] : ['revoking', 'revoke', 'cleared']);
  }
});

test('a failed revocation disables local enrollment and is retried on foreground', async () => {
  let online = false;
  const { enrollment, registration } = fakeEnrollment({
    revokeRemote: async () => { if (!online) throw new Error('offline'); },
  });
  await enrollment.enable(reader, registration, () => true);
  assert.equal(await enrollment.revoke(), false);
  assert.equal(enrollment.getSnapshot().binding.phase, 'revoking');
  online = true;
  await reconcile(enrollment, { reader: null, userId: null });
  assert.equal(enrollment.getSnapshot().binding, null);
});

test('provider message uses generic copy and one opaque ID', async () => {
  const result = await handoffNativePush('fake-server-key', providerToken, id, async (url, options) => {
    assert.equal(url, 'https://exp.host/--/api/v2/push/send');
    assert.equal(options.redirect, 'error');
    assert.deepEqual(JSON.parse(options.body), {
      to: providerToken, title: 'Mintea', body: 'Open Mintea to check your alerts.',
      channelId: 'mintea-alerts', priority: 'normal', ttl: 300, data: { deliveryId: id },
    });
    return Response.json({ data: { status: 'ok', id } });
  });
  assert.deepEqual(result, { outcome: 'ticketed', ticketId: id });
  assert.equal(pushDeliveryId({ deliveryId: id }), id);
  assert.equal(pushDeliveryId({ deliveryId: 'mintea://review' }), null);
  assert.equal(pushDeliveryId({ href: '/review' }), null);
});

test('ambiguous handoffs never retry and only explicit provider rejection can retry', async () => {
  const send = (response) => handoffNativePush('fake-server-key', providerToken, id, response);
  assert.equal((await send(async () => { throw new Error('timeout'); })).outcome, 'unknown');
  assert.equal((await send(async () => new Response(null, { status: 503 }))).outcome, 'unknown');
  assert.equal((await send(async () => new Response(null, { status: 429 }))).outcome, 'retry');
  assert.equal((await send(async () => Response.json({
    data: { status: 'error', details: { error: 'MessageRateExceeded' } },
  }))).outcome, 'retry');
  assert.equal((await send(async () => Response.json({
    data: { status: 'error', details: { error: 'DeviceNotRegistered' } },
  }))).outcome, 'unregistered');
  const receipts = await readNativePushReceipts('fake-server-key', [id, 'waiting', 'ok'], async (url, options) => {
    assert.equal(url, 'https://exp.host/--/api/v2/push/getReceipts');
    assert.deepEqual(JSON.parse(options.body), { ids: [id, 'waiting', 'ok'] });
    return Response.json({ data: {
      [id]: { status: 'error', details: { error: 'DeviceNotRegistered' } },
      ok: { status: 'ok' },
    } });
  });
  assert.deepEqual([...receipts], [[id, 'unregistered'], ['waiting', 'pending'], ['ok', 'delivered']]);
});
