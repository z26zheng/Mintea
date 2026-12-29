import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createNativeLinkQueue, initialNativeUrl, installNativeAuthPrimitives, NATIVE_OAUTH_CALLBACK, readNativeOAuthReturn,
  socialProviders, watchNativeTokenRefresh,
} from '../apps/mintea/lib/nativeAuth.ts';

test('native browser providers default off and iOS exposes Google and Apple together', () => {
  assert.deepEqual(socialProviders('web'), ['google']);
  assert.deepEqual(socialProviders('ios'), []);
  assert.deepEqual(socialProviders('android'), []);
  assert.deepEqual(socialProviders('ios', { androidGoogle: true }), []);
  assert.deepEqual(socialProviders('android', { iosGoogleAndApple: true }), []);
  assert.deepEqual(socialProviders('android', { androidGoogle: true }), ['google']);
  assert.deepEqual(socialProviders('ios', { iosGoogleAndApple: true }), ['google', 'apple']);
});

test('Web Google supports explicit opt-out independently of native provider flags', () => {
  const flags = { webGoogle: false, androidGoogle: true, iosGoogleAndApple: true };
  assert.deepEqual(socialProviders('web', flags), []);
  assert.deepEqual(socialProviders('web', { webGoogle: true }), ['google']);
  assert.deepEqual(socialProviders('android', flags), ['google']);
  assert.deepEqual(socialProviders('ios', flags), ['google', 'apple']);
  assert.deepEqual(socialProviders('expo-go', flags), []);
});

test('native browser returns require the issued scheme, route, flow and one attempt', () => {
  const attempt = 'e573e40f-5241-4b8f-a2b7-98b39268dcd5';
  const callback = `${NATIVE_OAUTH_CALLBACK}?flow=oauth&attempt=${attempt}`;
  assert.deepEqual(readNativeOAuthReturn(`${callback}&code=fixture`), { attempt, code: 'fixture' });
  assert.deepEqual(readNativeOAuthReturn(`${callback.replace('://', ':///')}&code=fixture`), { attempt, code: 'fixture' });
  for (const url of [
    `${callback.replace('mintea:', 'other:')}&code=fixture`,
    `${callback.replace('/native-callback', '/callback')}&code=fixture`,
    `${callback.replace('flow=oauth', 'flow=recovery')}&code=fixture`,
    `${callback.replace(attempt, 'missing')}&code=fixture`,
    `${callback}&attempt=${attempt}&code=fixture`,
    `${callback}&flow=oauth&code=fixture`,
    `${callback}#attempt=${attempt}&code=fixture`,
  ]) assert.equal(readNativeOAuthReturn(url), null, url);
  for (const suffix of [
    '&code=one&code=two', '&code=one#code=two', '&code=one&access_token=fixture',
    '&code=one&type=recovery', '#error_description=untrusted', '#code=fixture',
  ]) assert.deepEqual(readNativeOAuthReturn(`${callback}${suffix}`), { attempt, code: null });
});

const settle = () => new Promise((done) => setImmediate(done));
function app(initial) {
  const callbacks = new Set();
  return {
    currentState: initial,
    addEventListener(event, handler) {
      assert.equal(event, 'change');
      callbacks.add(handler);
      return { remove: () => callbacks.delete(handler) };
    },
    change(state) { for (const handler of callbacks) handler(state); },
  };
}

test('native session renewal follows visibility, stops on unmount and ignores stale events', async () => {
  const state = app(null);
  const events = [];
  const stop = watchNativeTokenRefresh({
    startAutoRefresh: async () => { events.push('on'); },
    stopAutoRefresh: async () => { events.push('off'); },
  }, state);
  await settle();
  state.change('active');
  state.change('active');
  await settle();
  state.change('inactive');
  state.change('background');
  await settle();
  state.change('active');
  state.change('inactive');
  state.change('active');
  await settle();
  await stop();
  state.change('active');
  await settle();
  assert.deepEqual(events, ['off', 'on', 'off', 'on', 'off']);
});

test('background cleanup follows a delayed start and handles temporary failures', async () => {
  const state = app('active');
  const events = [];
  const blocked = Promise.withResolvers();
  const stop = watchNativeTokenRefresh({
    startAutoRefresh: async () => {
      events.push('start');
      if (events.length === 1) throw Error('transient');
      await blocked.promise;
      events.push('started');
    },
    stopAutoRefresh: async () => { events.push('off'); },
  }, state);
  await settle();
  state.change('active');
  await settle();
  const done = stop();
  assert.deepEqual(events, ['start', 'start']);
  blocked.resolve();
  await done;
  assert.deepEqual(events, ['start', 'start', 'started', 'off']);
});

test('native auth uses platform primitives and preserves any existing implementations', async () => {
  const runtime = {};
  const bytes = new Uint8Array([4, 8, 15, 16]);
  const native = {
    randomUUID: () => 'device',
    getRandomValues: (values) => values.fill(4),
    sha256: async (source) => source,
  };
  installNativeAuthPrimitives(runtime, native);
  assert.equal(runtime.crypto.randomUUID(), 'device');
  assert.deepEqual([...runtime.crypto.getRandomValues(new Uint32Array(2))], [4, 4]);
  assert.equal(await runtime.crypto.subtle.digest('SHA-256', bytes), bytes);
  assert.equal(await runtime.crypto.subtle.digest({ name: 'sha-256' }, bytes), bytes);
  await assert.rejects(runtime.crypto.subtle.digest('other', bytes), /Unsupported/);
  const existing = { randomUUID: () => 'existing', getRandomValues: () => bytes, subtle: { digest: () => 'preserved' } };
  const system = { crypto: existing };
  installNativeAuthPrimitives(system, native);
  assert.equal(system.crypto, existing);
  assert.equal(system.crypto.randomUUID(), 'existing');
  assert.equal(system.crypto.getRandomValues(), bytes);
  assert.equal(system.crypto.subtle.digest(), 'preserved');
});

test('a cold iOS scene URL reaches the same exchange path when the native initial URL is empty', async () => {
  const scene = 'mintea://auth/callback?code=synthetic';
  const queued = createNativeLinkQueue();
  let reactNativeRead = 0;
  let exchanged = 0;
  const links = {
    getInitialURL: async () => { reactNativeRead++; return null; },
    getLinkingURL: () => scene,
  };
  const url = await initialNativeUrl('ios', links);
  assert.equal(reactNativeRead, 0);
  assert.equal(url, scene);
  const exchange = (link) => queued(async () => link, async () => { exchanged++; return true; });
  await Promise.all([exchange(url), exchange(scene)]);
  assert.equal(exchanged, 1);
  assert.equal(await initialNativeUrl('ios', { ...links, getLinkingURL: () => null }), null);
  assert.equal(reactNativeRead, 1);
});

test('Android reads its cached cold callbacks without waiting for Activity access', async () => {
  let initial = null;
  const links = {
    getInitialURL: () => assert.fail('Android must use the synchronous Expo Activity cache'),
    getLinkingURL: () => initial,
  };
  assert.equal(await initialNativeUrl('android', links), null);
  for (const url of [
    'mintea://reset-password?flow=recovery&code=synthetic',
    'mintea://auth/callback?flow=signup&code=synthetic',
    'mintea://auth/callback?flow=oauth&code=synthetic',
  ]) {
    initial = url;
    assert.equal(await initialNativeUrl('android', links), url);
  }
});

test('duplicate auth events exchange once and only suppress a successful return briefly', async () => {
  let time = 20;
  const queue = createNativeLinkQueue(() => time);
  const events = [];
  const collect = (key) => queue(async () => key, async () => { events.push(key); return true; });
  await Promise.all([collect('same'), collect('same'), collect('next')]);
  await collect('same');
  assert.deepEqual(events, ['same', 'next']);
  time += 60_000;
  await collect('same');
  assert.deepEqual(events, ['same', 'next', 'same']);
  for (let id = 0; id < 8; id++) await collect(String(id));
  await collect('same');
  assert.equal(events.length, 12);
});

test('unsuccessful callback processing leaves the native link queue available', async () => {
  const queue = createNativeLinkQueue();
  let calls = 0;
  const deliver = () => queue(async () => 'same', async () => {
    calls++;
    if (calls === 1) throw Error('offline');
    return calls > 2;
  });
  await assert.rejects(deliver(), /offline/);
  await deliver();
  await deliver();
  await deliver();
  assert.equal(calls, 3);
  await assert.rejects(queue(async () => { throw Error('unavailable'); }, () => false), /unavailable/);
  await queue(async () => 'other', async () => { calls++; return true; });
  assert.equal(calls, 4);
});

test('native returns queued in a prior session do not exchange after sign-out', async () => {
  const queue = createNativeLinkQueue();
  const started = Promise.withResolvers();
  const blocking = Promise.withResolvers();
  const calls = [];
  let sessionGeneration = 0;
  const queueReturn = (code) => {
    const received = sessionGeneration;
    return queue(async () => code, async () => { calls.push(code); return true; },
      () => received === sessionGeneration);
  };

  const active = queue(async () => 'already-active', () => {
    started.resolve();
    return blocking.promise;
  });
  await started.promise;
  const stale = queueReturn('earlier-link');
  sessionGeneration++;
  blocking.resolve(true);
  await Promise.all([active, stale]);
  assert.deepEqual(calls, []);

  // A later deliberate tap can still complete an unused code.
  await queueReturn('earlier-link');
  assert.deepEqual(calls, ['earlier-link']);
});

test('sign-out during native fingerprinting invalidates the return before exchange', async () => {
  const queue = createNativeLinkQueue();
  const started = Promise.withResolvers();
  const fingerprint = Promise.withResolvers();
  let current = true;
  const pending = queue(() => {
    started.resolve();
    return fingerprint.promise;
  }, async () => assert.fail('exchanged after sign-out'), () => current);
  await started.promise;
  current = false;
  fingerprint.resolve('old-session-return');
  await pending;
});
