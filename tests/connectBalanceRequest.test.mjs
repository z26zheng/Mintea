import assert from 'node:assert/strict';
import { test } from 'node:test';
import { balanceController } from '../apps/mintea/lib/connectBalanceRequest.ts';

const target = { itemId: 'bank', ownerId: 'reader', householdId: 'home' };
const reset = '2099-02-01T00:00:00.000Z';
const tick = () => new Promise(resolve => setImmediate(resolve));
const response = (status, overrides) => ({ status, resetsAt: reset,
  observedAt: status === 'completed' ? '2026-12-23T12:00:00.000Z' : null, ...overrides });

async function setup(t, ...results) {
  const calls = [];
  let live = true, seq = 0, updates = 0;
  const session = {
    viewer: 'reader', household: 'home', scope: {},
    current: () => live, visible: () => live,
    refreshBankData: () => updates++,
    send: async (endpoint, body, guard) => {
      assert.equal(endpoint, 'connect-balance');
      if (guard && !guard()) throw new Error('Not confirmed');
      calls.push(body);
      const result = results.shift();
      if (typeof result === 'function') return result();
      return typeof result === 'string' ? response(result) : result;
    },
  };
  const mount = async (scope = session, selected = target) => {
    const controller = balanceController(scope, selected, () => 'confirmed-' + (++seq));
    const stop = controller.subscribe(() => {});
    t.after(stop);
    await tick();
    return { read: controller.read, stop };
  };
  return { ...await mount(), calls, mount, session, signOut: () => { live = false; }, updates: () => updates };
}

test('balance dispatch requires an exact displayed month and current confirmation, double taps spend one request', async t => {
  const { read, calls, updates } = await setup(t, 'available', 'completed');
  const request = read().request;
  request('2099-03-01T00:00:00.000Z', () => true);
  assert.equal(calls.length, 1);
  request(reset, () => true);
  request(reset, () => true);
  read().checkStatus();
  assert.equal(read().state.kind, 'submitting');
  await tick();
  assert.equal(read().state.kind, 'updated');
  assert.equal(updates(), 1);
  assert.deepEqual(calls, [{ action: 'status', itemId: 'bank' }, {
    action: 'refresh', itemId: 'bank', requestId: 'confirmed-1', expectedResetsAt: reset, confirmed: true,
  }]);
  assert.equal(read().request, undefined);
});

test('a late or lost commit reply is recovered by a read on the same login without a second bank call', async t => {
  for (const lost of ['unconfirmed', () => Promise.reject(new Error('network'))]) {
    const { read, calls, stop, mount, session, updates } = await setup(t, 'available', lost, 'in_progress', 'completed', 'used');
    read().request(reset, () => true);
    await tick();
    assert.equal(read().state.kind, 'uncertain');
    stop();
    const resumed = await mount();
    assert.deepEqual(calls[2], { action: 'status', itemId: 'bank', requestId: 'confirmed-1' });
    assert.equal(resumed.read().state.kind, 'uncertain');
    resumed.read().checkStatus();
    await tick();
    assert.equal(resumed.read().state.kind, 'updated');
    assert.equal(updates(), 1);
    assert.equal(calls.filter(c => c.action === 'refresh').length, 1);
    await mount({ ...session, scope: {} });
    assert.equal(calls.at(-1).requestId, undefined);
  }
});

test('failed observations never spend a successful result or automatically retry the provider', async t => {
  for (const failed of ['failed', 'incomplete']) {
    const { read, calls, updates } = await setup(t, 'available', failed, 'available', 'failed', 'unavailable');
    read().request(reset, () => true);
    await tick();
    assert.equal(read().state.kind, 'failed');
    read().checkStatus();
    await tick();
    assert.equal(calls[2].requestId, undefined);
    assert.equal(read().state.kind, 'ready');
    read().request(reset, () => true);
    await tick();
    assert.equal(calls[3].requestId, 'confirmed-2');
    read().checkStatus();
    await tick();
    assert.equal(read().state.kind, 'unavailable');
    assert.equal(read().request, undefined);
    assert.equal(updates(), 0);
  }
});

test('expired, malformed, cooldown and unauthorized responses cannot open a balance action', async t => {
  for (const state of ['used', 'disabled', 'cooldown', 'period_changed', 'completed', 'unknown',
    response('available', { resetsAt: '2020-02-01T00:00:00.000Z' }), response('available', { resetsAt: '2099-03-02' })]) {
    const { read, calls, mount, session } = await setup(t, state);
    assert.equal(read().request, undefined);
    await mount({ ...session, viewer: 'other' });
    await mount({ ...session, household: 'another' });
    assert.equal(calls.length, 1);
  }
});

test('loss of focus cancels handoff and stale receipts cannot change another account', async t => {
  const a = await setup(t, 'available');
  a.read().request(reset, () => false);
  await tick();
  assert.equal(a.calls.length, 1);
  let finish;
  const b = await setup(t, 'available', () => new Promise(resolve => { finish = resolve; }));
  b.read().request(reset, () => true);
  b.signOut();
  finish(response('completed'));
  await tick();
  assert.equal(b.updates(), 0);
  assert.equal(b.calls.length, 2);
});
