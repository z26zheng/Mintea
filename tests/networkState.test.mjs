import assert from 'node:assert/strict';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';

import { observeDeviceNetwork } from '../apps/mintea/lib/networkState.ts';

function device() {
  const readings = [];
  const calls = [];
  const changes = new Set();
  const lifecycle = new Set();
  const subscribe = (set, listener) => {
    set.add(listener);
    return { remove: () => set.delete(listener) };
  };
  const stop = observeDeviceNetwork({
    getNetworkStateAsync: () => new Promise((resolve, reject) => readings.push({ resolve, reject })),
    addNetworkStateListener: (listener) => subscribe(changes, listener),
  }, {
    addEventListener: (_, listener) => subscribe(lifecycle, listener),
  }, (connected) => calls.push(connected));
  return {
    stop, readings, calls, changes, lifecycle,
    event: (state) => changes.forEach((listener) => listener(state)),
    app: (state) => lifecycle.forEach((listener) => listener(state)),
  };
}

test('native reachability follows real connection events even when the launch query resolves late', async () => {
  const { stop, readings, calls, event } = device();
  event({ type: 'NONE' });
  readings[0].resolve({ type: 'WIFI', isConnected: true });
  await flush();
  assert.deepEqual(calls, [false]);
  event({ type: 'UNKNOWN' });
  event({ isConnected: true, isInternetReachable: false });
  event({ type: 'VPN', isInternetReachable: true });
  assert.deepEqual(calls, [false, false, true]);
  stop();
});

test('foreground refreshes do not revive stale reads after newer events or disposal', async () => {
  const { stop, readings, calls, changes, lifecycle, app, event } = device();
  readings[0].resolve({ isConnected: false });
  await flush();
  app('background');
  assert.equal(readings.length, 1);
  app('active');
  app('active');
  readings[2].resolve({ isInternetReachable: true });
  readings[1].resolve({ isConnected: false });
  await flush();
  assert.deepEqual(calls, [false, true]);
  app('active');
  event({ isConnected: false });
  readings[3].resolve({ isInternetReachable: true });
  await flush();
  app('active');
  stop();
  readings[4].resolve({ isConnected: true });
  await flush();
  assert.deepEqual(calls, [false, true, false]);
  assert.equal(changes.size + lifecycle.size, 0);
});

test('failed network reads keep the last known state while the OS listener can recover', async () => {
  const { stop, readings, calls, app, event } = device();
  readings[0].reject(new Error('reading unavailable'));
  await flush();
  assert.deepEqual(calls, []);
  event({ isInternetReachable: false });
  app('active');
  readings[1].reject(new Error('foreground read unavailable'));
  await flush();
  event({ isConnected: true });
  assert.deepEqual(calls, [false, true]);
  stop();
});
