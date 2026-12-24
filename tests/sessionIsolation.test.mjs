import assert from 'node:assert/strict';
import test from 'node:test';
import { AuthClient } from '@supabase/supabase-js';
import { revokeCurrentDeviceSession } from '../apps/mintea/lib/authFlow.ts';
import { forgetLocalSession, matchesStoredSession } from '../apps/mintea/lib/authSession.ts';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';

import {
  applySessionEvent,
  initialSessionState,
  interruptedExit,
  interruptedSwitch,
  observeBrowserSession,
  rememberExit,
  storedIdentity,
} from '../apps/mintea/lib/sessionState.ts';

const firstSession = { user: { id: 'first-user' } };
const secondSession = { user: { id: 'second-user' } };

test('the interrupted-exit marker remembers one login only and carries no credentials', (t) => {
  const items = new Map();
  const original = Object.getOwnPropertyDescriptor(globalThis, 'window');
  t.after(() => {
    if (original) Object.defineProperty(globalThis, 'window', original);
    else delete globalThis.window;
  });
  globalThis.window = { sessionStorage: {
    getItem: (key) => items.get(key) ?? null,
    setItem: (key, value) => items.set(key, value),
    removeItem: (key) => items.delete(key),
  } };
  rememberExit('key', 'login-id');
  assert.deepEqual([...items], [['key-interrupted-exit', 'login-id']]);
  assert.equal(interruptedSwitch('key', 'login-id'), false);
  rememberExit('key', 'login-id', true);
  assert.ok(interruptedSwitch('key', 'login-id'));
  assert.equal(interruptedSwitch('key', 'another-login'), false);
  assert.ok(interruptedExit('key', 'login-id'));
  assert.equal(interruptedExit('key', 'new-login'), false);
  assert.equal(items.size, 0);
  rememberExit('key', 'login-id');
  rememberExit('key', null);
  assert.equal(interruptedExit('key', 'login-id'), false);
  Object.defineProperty(window, 'sessionStorage', { get() { throw new Error('Blocked'); } });
  assert.doesNotThrow(() => rememberExit('key', 'login-id'));
  assert.equal(interruptedExit('key', 'login-id'), false);
});

test('local exit precedes revocation and a delayed SDK response cannot erase the next login',
  { timeout: 5000 }, async () => {
    const key = 'fixture-session';
    const first = { ...firstSession, access_token: 'old', refresh_token: 'expired', expires_at: 1 };
    const second = { ...secondSession, access_token: 'new', refresh_token: 'active',
      expires_at: Math.floor(Date.now() / 1000) + 3600, expires_in: 3600 };
    const map = new Map([[key, JSON.stringify(first)]]);
    const store = createWebAuthStorage(() => ({
      getItem: (name) => map.get(name) ?? null,
      setItem: (name, value) => map.set(name, value),
      removeItem: (name) => map.delete(name),
    }), async (write) => write());
    const client = (fetch) => new AuthClient({ url: 'https://example.test/auth/v1',
      storage: store, storageKey: key, autoRefreshToken: false,
      detectSessionInUrl: false, skipAutoInitialize: true, persistSession: true, fetch });
    const started = Promise.withResolvers();
    const reply = Promise.withResolvers();
    const requests = [];
    const exiting = client(async (url, options) => {
      requests.push([new URL(url).searchParams.get('scope'), new Headers(options.headers).get('Authorization')]);
      started.resolve();
      return reply.promise;
    });
    const arriving = client(async () => Response.json(second));
    try {
      let removed = false;
      const saved = await forgetLocalSession(store, key, first, [], () => true, () => {
        removed = true;
        assert.equal(map.has(key), false);
      });
      assert.equal(removed, true);
      const sending = revokeCurrentDeviceSession({ auth: exiting }, saved.accessToken);
      await started.promise;
      assert.deepEqual(requests, [['local', 'Bearer old']]);
      assert.ifError((await arriving.signInWithPassword({ email: 'fictional@example.invalid', password: 'fixture' })).error);
      reply.resolve(new Response(null, { status: 204 }));
      await sending;
      assert.equal(JSON.parse(map.get(key)).user.id, second.user.id);
    } finally {
      reply.resolve(new Response(null, { status: 204 }));
      await Promise.all([exiting.dispose(), arriving.dispose()]);
    }
  });

test('a failed verifier removal never leaves local exit half-committed', async () => {
  const key = 'fixture-session';
  const saved = { ...firstSession, access_token: 'original' };
  const map = new Map([[key, JSON.stringify(saved)]]);
  const store = createWebAuthStorage(() => ({
    getItem: (name) => map.get(name) ?? null,
    removeItem(name) {
      if (name.endsWith('-code-verifier')) throw new Error('Storage unavailable');
      map.delete(name);
    },
  }), async (write) => write());
  await assert.rejects(forgetLocalSession(store, key, saved, [], () => true,
    () => assert.fail('Exit committed despite storage failure')), /sign-in storage/);
  assert.deepEqual(JSON.parse(map.get(key)), saved);
});

test('the initial stored session uses the empty cache and keeps the first screen mount', () => {
  const restored = applySessionEvent(
    initialSessionState,
    'INITIAL_SESSION',
    firstSession,
  );

  assert.equal(restored.session, firstSession);
  assert.equal(restored.version, initialSessionState.version);
});

test('a token refresh or renewed sign-in for the same user keeps the current identity', () => {
  const signedIn = applySessionEvent(initialSessionState, 'SIGNED_IN', firstSession);
  const refreshedSession = { ...firstSession, access_token: 'refreshed-token' };
  const refreshed = applySessionEvent(signedIn, 'TOKEN_REFRESHED', refreshedSession);
  const signedInAgain = applySessionEvent(refreshed, 'SIGNED_IN', refreshedSession);

  assert.equal(refreshed.session, refreshedSession);
  assert.equal(refreshed.version, signedIn.version);
  assert.equal(signedInAgain.version, signedIn.version);
});

test('events for a different user replace the identity immediately', () => {
  const signedIn = applySessionEvent(initialSessionState, 'SIGNED_IN', firstSession);

  for (const event of ['SIGNED_IN', 'TOKEN_REFRESHED']) {
    const switched = applySessionEvent(signedIn, event, secondSession);

    assert.equal(switched.session, secondSession);
    assert.notEqual(switched.version, signedIn.version);
    assert.equal(switched.signOutStatus, null);
  }
});

test('a new login by the same user retires the previous screen and drafts', () => {
  const previous = applySessionEvent(initialSessionState, 'SIGNED_IN', firstSession);
  const next = applySessionEvent(previous, 'SIGNED_IN', firstSession, undefined, true);
  assert.notEqual(previous.version, next.version);
});

test('duplicate exits keep the sign-in form mounted', () => {
  const signedIn = applySessionEvent(initialSessionState, 'SIGNED_IN', firstSession);
  const first = applySessionEvent(signedIn, 'SIGNED_OUT', null, 'switch-account');
  const repeated = applySessionEvent(first, 'SIGNED_OUT', null);
  assert.equal(repeated.version, first.version);
  assert.equal(repeated.signOutStatus, 'switch-account');
});

test('a late initial session cannot replace a newer auth event', () => {
  const signedIn = applySessionEvent(initialSessionState, 'SIGNED_IN', secondSession);
  const signedOut = applySessionEvent(initialSessionState, 'SIGNED_OUT', null);

  assert.equal(applySessionEvent(signedIn, 'INITIAL_SESSION', firstSession), signedIn);
  assert.equal(applySessionEvent(signedOut, 'INITIAL_SESSION', firstSession), signedOut);
});

test('sign-out discards the identity even if the next sign-in uses the same account', () => {
  const signedIn = applySessionEvent(initialSessionState, 'SIGNED_IN', firstSession);
  const signedOut = applySessionEvent(signedIn, 'SIGNED_OUT', null);
  const signedInAgain = applySessionEvent(signedOut, 'SIGNED_IN', firstSession);

  assert.equal(signedOut.session, null);
  assert.equal(signedOut.signOutStatus, null);
  assert.notEqual(signedOut.version, signedIn.version);
  assert.notEqual(signedInAgain.version, signedIn.version);
});

test('the local sign-out status survives duplicate events and clears on sign-in', () => {
  const signedIn = applySessionEvent(initialSessionState, 'SIGNED_IN', firstSession);
  const signedOut = applySessionEvent(signedIn, 'SIGNED_OUT', null, 'switch-account');
  const repeated = applySessionEvent(signedOut, 'SIGNED_OUT', null);
  const switched = applySessionEvent(repeated, 'SIGNED_IN', secondSession);

  assert.equal(signedOut.signOutStatus, 'switch-account');
  assert.equal(repeated.signOutStatus, 'switch-account');
  assert.equal(switched.signOutStatus, null);
});

test('unreadable storage never counts as a valid signed-in account', () => {
  for (const bad of [null, 'malformed', '{}', '{"user":{"id":"no-token"}}', '{"access_token":"no-user"}']) {
    assert.equal(storedIdentity(() => bad), null);
  }
  assert.equal(storedIdentity(() => { throw Error('Site storage denied'); }), null);
});

function credential(login, version = 'first') {
  const claims = Buffer.from(JSON.stringify({ sub: firstSession.user.id, session_id: login })).toString('base64url');
  return { ...firstSession, access_token: `fixture.${claims}.${version}` };
}

function tabFixture() {
  const handlers = new Map();
  const key = 'test-auth-key';
  const first = credential('original');
  const second = { ...secondSession, access_token: 'second' };
  let current = first;
  let saved = first;
  const events = [];
  const reads = [];
  const browser = {
    addEventListener: (name, callback) => handlers.set(name, callback),
    removeEventListener: (name) => handlers.delete(name),
    localStorage: {
      getItem: (name) => name === key && saved ? JSON.stringify(saved) : null,
    },
  };
  const stop = observeBrowserSession(browser, key, () => current,
    () => new Promise((resolve) => { reads.push(resolve); }),
    (event, session) => {
      current = session;
      events.push([event, session?.user.id ?? null]);
    }, matchesStoredSession);
  return {
    first, second, reads, events, handlers, stop,
    current: () => current,
    save(session) { saved = session; },
    changed(name = key) { handlers.get('storage')({ key: name }); },
  };
}

test('a saved logout hides the old household without a messaging channel', () => {
  const tab = tabFixture();
  tab.save(null);
  tab.changed('unrelated-preference');
  assert.equal(tab.current(), tab.first);
  tab.changed();
  assert.equal(tab.current(), null);
  assert.deepEqual(tab.events, [['SIGNED_OUT', null]]);
  assert.equal(tab.reads.length, 0);
});

test('restored tabs hide the original household before waiting for the replacement', async () => {
  const tab = tabFixture();
  tab.save(tab.second);
  tab.handlers.get('pageshow')({ persisted: true });
  assert.equal(tab.current(), null);
  tab.reads[0](tab.second);
  await Promise.resolve();
  assert.equal(tab.current(), tab.second);
  assert.deepEqual(tab.events, [['SIGNED_OUT', null], ['SIGNED_IN', 'second-user']]);

  tab.save(null);
  tab.changed(null);
  assert.equal(tab.current(), null);
});

test('a delayed replacement cannot overtake a logout or an unmounted observer', async () => {
  for (const action of ['clear', 'unmount', 'replace']) {
    const tab = tabFixture();
    tab.save(tab.second);
    tab.changed();
    if (action === 'clear') {
      tab.save(null);
      tab.changed();
    } else if (action === 'unmount') {
      tab.stop();
      assert.equal(tab.handlers.size, 0);
    } else {
      tab.save({ ...tab.second, access_token: 'newer' });
    }
    tab.reads[0](tab.second);
    await Promise.resolve();
    assert.equal(tab.current(), null, action);
  }
});

test('a second login for the same reader clears the old screen before waiting for the new session', async () => {
  for (const event of ['storage', 'pageshow']) {
    const tab = tabFixture();
    const replacement = credential('another');
    tab.save(replacement);
    if (event === 'pageshow') tab.handlers.get(event)({ persisted: true });
    else tab.changed();
    assert.equal(tab.current(), null);
    assert.deepEqual(tab.events, [['SIGNED_OUT', null]]);
    tab.reads[0](replacement);
    await Promise.resolve();
    assert.equal(tab.current(), replacement);
    assert.deepEqual(tab.events, [['SIGNED_OUT', null], ['SIGNED_IN', 'first-user']]);
  }
});

test('a token rotation in a sibling tab preserves the active screen and drafts', async () => {
  const tab = tabFixture();
  const next = credential('original', 'renewed');
  tab.save(next);
  tab.changed();
  assert.equal(tab.current(), tab.first);
  tab.reads[0](next);
  await Promise.resolve();
  assert.deepEqual(tab.events, [['TOKEN_REFRESHED', 'first-user']]);
});
