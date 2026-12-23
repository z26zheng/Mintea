import assert from 'node:assert/strict';
import test from 'node:test';

import {
  applySessionEvent,
  initialSessionState,
  observeBrowserSession,
  storedIdentity,
} from '../apps/mintea/lib/sessionState.ts';

const firstSession = { user: { id: 'first-user' } };
const secondSession = { user: { id: 'second-user' } };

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

function tabFixture() {
  const handlers = new Map();
  const key = 'test-auth-key';
  const first = { ...firstSession, access_token: 'first' };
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
    });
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

test('a token rotation in a sibling tab preserves the active screen and drafts', async () => {
  const tab = tabFixture();
  const next = { ...tab.first, access_token: 'renewed' };
  tab.save(next);
  tab.changed();
  assert.equal(tab.current(), tab.first);
  tab.reads[0](next);
  await Promise.resolve();
  assert.deepEqual(tab.events, [['TOKEN_REFRESHED', 'first-user']]);
});
