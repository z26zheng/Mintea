import assert from 'node:assert/strict';
import test from 'node:test';
import { loadMotionHook } from './support/motionHook.mjs';

function platform(...initial) {
  const pending = [...initial];
  const callbacks = new Set();
  const listeners = [];
  let current;
  const { useMotionAllowed } = loadMotionHook({
    react: {
      useEffect: (effect) => { current.cleanup = effect(); },
      useState: () => {
        const target = current;
        return [false, (value) => { target.allowed = value; }];
      },
    },
    'react-native': {
      Platform: { OS: 'ios' },
      AccessibilityInfo: {
        addEventListener(name, callback) {
          assert.equal(name, 'reduceMotionChanged');
          callbacks.add(callback);
          listeners.push(callback);
          return { remove() { callbacks.delete(callback); } };
        },
        isReduceMotionEnabled() { return pending.shift(); },
      },
    },
  });
  return {
    callbacks, listeners,
    mount(enabled = true) {
      current = {};
      assert.equal(useMotionAllowed(enabled), false);
      return current;
    },
  };
}

test('all loading placeholders share one observation and a preference change outranks an old read', async () => {
  const initial = Promise.withResolvers();
  const device = platform(initial.promise);
  const first = device.mount();
  const second = device.mount();
  assert.equal(device.callbacks.size, 1);
  assert.equal(first.allowed, false);
  device.listeners[0](true);
  initial.resolve(false);
  await initial.promise;
  assert.equal(first.allowed, false);
  device.listeners[0](false);
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, true);
  first.cleanup();
  device.listeners[0](true);
  assert.equal(first.allowed, true);
  assert.equal(second.allowed, false);
  second.cleanup();
  assert.equal(device.callbacks.size, 0);
});

test('unmount, a failed OS read and a disabled chart never enable motion accidentally', async () => {
  const old = Promise.withResolvers();
  const next = Promise.withResolvers();
  const device = platform(old.promise, next.promise);
  device.mount(false);
  assert.equal(device.callbacks.size, 0);
  device.mount().cleanup();
  const mounted = device.mount();
  old.resolve(false);
  next.reject(new Error('Device unavailable'));
  await Promise.allSettled([old.promise, next.promise]);
  device.listeners[0](false);
  assert.equal(mounted.allowed, false);
  device.listeners[1](false);
  assert.equal(mounted.allowed, true);
  mounted.cleanup();
});
