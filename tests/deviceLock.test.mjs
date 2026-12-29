import assert from 'node:assert/strict';
import test from 'node:test';

import { canExitLockedSession, createDeviceLock, deviceLockCoversSession } from '../apps/mintea/lib/deviceLockState.ts';
import recents from '../apps/mintea/plugins/withRecentsPrivacy.cjs';

test('the Android launcher hides stored and live Recents content without blocking ordinary screenshots', () => {
  const before = 'class MainActivity : ReactActivity() {\n  override fun onCreate(savedInstanceState: Bundle?) {\n    super.onCreate(null)\n  }\n}';
  const generated = recents.protectRecents(before);
  assert.equal(recents.protectRecents(generated), generated);
  assert.match(generated, /super\.onCreate\(null\)[\s\S]+if \(android\.os\.Build\.VERSION\.SDK_INT >= 33\) setRecentsScreenshotEnabled\(false\)/);
  assert.match(generated, /override fun onUserLeaveHint\(\) \{\s+minteaLeavingForRecents = true\s+refreshMinteaRecentsPrivacy\(\)\s+super\.onUserLeaveHint\(\)/);
  assert.match(generated, /override fun onWindowFocusChanged\(hasFocus: Boolean\)[\s\S]*?refreshMinteaRecentsPrivacy\(\)/);
  assert.match(generated, /override fun onPause\(\) \{\s+minteaResumedForRecents = false\s+refreshMinteaRecentsPrivacy\(\)/);
  assert.match(generated, /override fun onResume\(\) \{\s+super\.onResume\(\)\s+minteaResumedForRecents = true/);
  assert.match(generated, /override fun onTopResumedActivityChanged\(isTopResumedActivity: Boolean\)/);
  assert.match(generated, /val interactive = minteaResumedForRecents && \(isInMultiWindowMode \|\|\s+\(minteaTopResumedForRecents && !minteaLeavingForRecents && roots.any \{ it.hasWindowFocus\(\) \}\)\)/);
  assert.match(generated, /WindowInspector\.getGlobalWindowViews\(\)\.filter \{ root ->\s+root\.isAttachedToWindow && \(root === decor \|\|\s+\(token != null && root\.applicationWindowToken == token\) \|\| minteaOwnsRecentsRoot\(root\)\)/);
  assert.match(generated, /if \(context is android\.app\.Activity\) return context === this/);
  assert.match(generated, /ColorDrawable\(0xFF[\dA-F]{6}\.toInt\(\)\)\.also \{[\s\S]*?it\.setBounds\(0, 0, root.width, root.height\)\s+root\.overlay\.add\(it\)\s+root\.invalidate\(\)/);
  assert.match(generated, /cover\.setBounds\(0, 0, root.width, root.height\)/);
  assert.match(generated, /minteaRecentsRoots\.toList\(\)\.forEach\(::forgetMinteaRecentsRoot\)/);
  assert.match(generated, /observer\.removeOnWindowFocusChangeListener\(minteaRecentsFocus\)/);
  assert.match(generated, /root\.removeOnLayoutChangeListener\(minteaRecentsLayout\)/);
  assert.match(generated, /if \(interactive\) \{\s+minteaRecentsCovers.remove\(root\)\?\.let \{ root.overlay.remove\(it\) \}/);
  assert.doesNotMatch(generated, /FLAG_SECURE/);
  assert.throws(() => recents.protectRecents('class MainActivity {}'));
});

const success = { success: true };
const canceled = { success: false, error: 'user_cancel' };

function defer() {
  let resolve;
  const promise = new Promise((done) => { resolve = done; });
  return { promise, resolve };
}

function fixture({ optedIn = {}, hooks = {} } = {}) {
  const preferences = new Map(Object.entries(optedIn));
  const prompts = [];
  const writes = [];
  const protection = [];
  let time = 10_000;
  const lock = createDeviceLock({
    appState: 'active',
    readPreference: async (user) => preferences.get(user) ?? false,
    writePreference: async (user, enabled) => {
      preferences.set(user, enabled);
      writes.push([user, enabled]);
    },
    supported: async () => true,
    authenticate: async (kind) => {
      const prompt = defer();
      prompts.push({ ...prompt, kind });
      return prompt.promise;
    },
    privacy: async (enabled) => { protection.push(enabled); },
    now: () => time,
    ...hooks,
  });
  const covered = (user = lock.getSnapshot().userId) => deviceLockCoversSession(lock.getSnapshot(), user);
  return { lock, covered, prompts, writes, protection, advance: (ms) => { time += ms; } };
}

test('turning on and off both require positive device authentication', async () => {
  const { lock, covered, prompts, writes, protection } = fixture();
  await lock.setUser('reader-a');
  assert.equal(covered(), false);

  const declined = lock.action('enable');
  await Promise.resolve();
  prompts[0].resolve(canceled);
  await declined;
  assert.deepEqual(writes, []);
  assert.deepEqual(protection, []);
  assert.match(lock.getSnapshot().error, /canceled/);

  const enable = lock.action('enable');
  await Promise.resolve();
  prompts[1].resolve(success);
  await enable;
  assert.deepEqual(writes, [['reader-a', true]]);
  assert.deepEqual(protection, [true]);
  assert.equal(covered(), false);

  const declineDisable = lock.action('disable');
  await Promise.resolve();
  prompts[2].resolve(canceled);
  await declineDisable;
  assert.deepEqual(writes, [['reader-a', true]]);
  assert.deepEqual(protection, [true]);

  const disable = lock.action('disable');
  await Promise.resolve();
  prompts[3].resolve(success);
  await disable;
  assert.deepEqual(writes, [['reader-a', true], ['reader-a', false]]);
  assert.deepEqual(protection, [true, false]);
  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), false);
});

test('session start and real backgrounding cover every current or newly opened screen', async () => {
  const { lock, covered, prompts } = fixture({ optedIn: { 'reader-a': true } });
  const boot = lock.setUser('reader-a');
  assert.equal(covered(), true);
  await boot;
  assert.equal(covered(), true);

  // Opening or switching routes does not participate in the lock decision.
  for (const destination of ['dashboard', 'transaction modal', 'sign-in callback', 'direct account link']) {
    assert.equal(covered(), true, destination);
  }

  const unlock = lock.action('unlock');
  await Promise.resolve();
  prompts[0].resolve(success);
  await unlock;
  assert.equal(covered(), false);
  lock.updateAppState('inactive');
  lock.updateAppState('active');
  assert.equal(covered(), false);
  assert.equal(prompts.length, 1);

  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), true);
  assert.equal(prompts.length, 1);
});

test('manual lock covers an enabled foreground session immediately and waits for a new explicit unlock', async () => {
  const { lock, covered, prompts, writes, protection } = fixture({ optedIn: { 'reader-a': true } });
  await lock.setUser('reader-a');
  const initial = lock.action('unlock');
  await Promise.resolve();
  prompts[0].resolve(success);
  await initial;
  assert.equal(covered(), false);
  assert.equal(lock.lockNow('reader-b'), false);
  assert.equal(covered(), false);

  assert.equal(lock.lockNow('reader-a'), true);
  assert.equal(covered(), true);
  lock.updateAppState('inactive');
  lock.updateAppState('active');
  assert.equal(covered(), true);
  assert.equal(prompts.length, 1);
  assert.deepEqual(writes, []);
  assert.deepEqual(protection, [true]);

  const next = lock.action('unlock');
  await Promise.resolve();
  prompts[1].resolve(success);
  await next;
  assert.equal(covered(), false);
});

test('manual lock cancels earlier proof and is unavailable without an enabled supported reader', async () => {
  const { lock, covered, prompts } = fixture({ optedIn: { 'reader-a': true } });
  await lock.setUser('reader-a');
  const earlier = lock.action('unlock');
  await Promise.resolve();
  assert.equal(lock.lockNow('reader-a'), true);
  prompts[0].resolve(success);
  await earlier;
  assert.equal(covered(), true);
  assert.equal(lock.getSnapshot().busy, null);

  await lock.setUser('reader-b');
  assert.equal(lock.lockNow('reader-a'), false);
  assert.equal(lock.lockNow('reader-b'), false);
  assert.equal(covered(), false);

  const unavailable = fixture({ optedIn: { 'reader-a': true }, hooks: { supported: async () => false } });
  await unavailable.lock.setUser('reader-a');
  assert.equal(unavailable.lock.lockNow('reader-a'), false);
  assert.equal(unavailable.covered(), true);
});

test('UIKit can force a lock even when React never received the background event', async () => {
  const { lock, covered, prompts } = fixture({ optedIn: { 'reader-a': true } });
  await lock.setUser('reader-a');
  const unlock = lock.action('unlock');
  await Promise.resolve();
  prompts[0].resolve(success);
  await unlock;
  assert.equal(covered(), false);

  lock.observeNativeResume(5);
  assert.equal(lock.getSnapshot().appState, 'active');
  assert.equal(lock.getSnapshot().nativeResumeGeneration, 5);
  assert.equal(covered(), true);
  const nextUnlock = lock.action('unlock');
  await Promise.resolve();
  lock.observeNativeResume(5); // Both the activation event and the native query can report this entry.
  lock.observeNativeResume(4);
  prompts[1].resolve(success);
  await nextUnlock;
  assert.equal(covered(), false);
  lock.observeNativeResume(5);
  assert.equal(covered(), false);

  lock.observeNativeResume(6);
  const interrupted = lock.action('unlock');
  await Promise.resolve();
  lock.observeNativeResume(7);
  prompts[2].resolve(success);
  await interrupted;
  assert.equal(lock.getSnapshot().nativeResumeGeneration, 7);
  assert.equal(covered(), true);
  assert.match(lock.getSnapshot().error, /interrupted/);
});

test('a disabled or signed-out session does not acknowledge native privacy before its configuration settles', async () => {
  const configured = defer();
  const settings = [];
  const { lock, covered } = fixture({ optedIn: { 'reader-a': true }, hooks: {
    synchronizePrivacyOnStart: true,
    privacy: async (enabled) => {
      settings.push(enabled);
      if (!enabled) await configured.promise;
    },
  } });
  assert.equal(lock.getSnapshot().privacyReady, false);
  const startup = lock.setUser(null);
  lock.observeNativeResume(1);
  assert.equal(covered(), false);
  assert.equal(lock.getSnapshot().privacyReady, false);
  configured.resolve();
  await startup;
  assert.equal(lock.getSnapshot().privacyReady, true);

  await lock.setUser('reader-a');
  lock.observeNativeResume(2);
  assert.equal(covered(), true);
  const switchAccount = lock.setUser('reader-b');
  assert.equal(covered('reader-b'), true);
  await switchAccount;
  assert.equal(lock.getSnapshot().preference, 'off');
  assert.equal(lock.getSnapshot().privacyReady, true);
  assert.equal(covered(), false);
  assert.deepEqual(settings, [false, true, false]);
});

test('returning while enabling the lock keeps the workspace covered until storage settles', async () => {
  for (const succeeds of [true, false]) {
    const writeStarted = defer();
    const finishWrite = defer();
    const { lock, covered, prompts, protection } = fixture({ hooks: {
      writePreference: async () => {
        writeStarted.resolve();
        await finishWrite.promise;
        if (!succeeds) throw new Error('Keychain write failed');
      },
    } });
    await lock.setUser('reader-a');
    const enable = lock.action('enable');
    await Promise.resolve();
    assert.equal(covered(), false, 'the workspace stays open when the prompt starts');
    prompts[0].resolve(success);
    await writeStarted.promise;

    lock.updateAppState('background');
    assert.equal(canExitLockedSession(lock.getSnapshot(), 'reader-a'), false);
    lock.updateAppState('active');
    assert.equal(lock.getSnapshot().busy, 'enable');
    assert.equal(covered(), true);
    assert.equal(canExitLockedSession(lock.getSnapshot(), 'reader-a'), true);
    assert.equal(canExitLockedSession(lock.getSnapshot(), 'reader-b'), false);

    finishWrite.resolve();
    await enable;
    assert.equal(lock.getSnapshot().busy, null);
    assert.equal(lock.getSnapshot().preference, succeeds ? 'on' : 'off');
    assert.equal(covered(), succeeds);
    if (succeeds) {
      const unlock = lock.action('unlock');
      await Promise.resolve();
      prompts[1].resolve(success);
      await unlock;
      assert.equal(covered(), false);
    } else {
      assert.deepEqual(protection, [true, false]);
      assert.match(lock.getSnapshot().error, /could not change/i);
      assert.equal(lock.getSnapshot().locked, false);
    }
  }
});

test('the locked session can leave while disabling finishes saving, after device authentication succeeds', async () => {
  const writeStarted = defer();
  const finishWrite = defer();
  const { lock, covered, prompts } = fixture({ optedIn: { 'reader-a': true }, hooks: {
    writePreference: async () => {
      writeStarted.resolve();
      await finishWrite.promise;
    },
  } });
  await lock.setUser('reader-a');
  const unlock = lock.action('unlock');
  await Promise.resolve();
  prompts[0].resolve(success);
  await unlock;
  const disable = lock.action('disable');
  await Promise.resolve();
  assert.equal(canExitLockedSession(lock.getSnapshot(), 'reader-a'), false);
  prompts[1].resolve(success);
  await writeStarted.promise;
  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), true);
  assert.equal(canExitLockedSession(lock.getSnapshot(), 'reader-a'), true);
  finishWrite.resolve();
  await disable;
  assert.equal(covered(), false);
});

test('first enable through an older Android credential activity resumes once after verification', async () => {
  const { lock, covered, prompts, writes } = fixture({ hooks: { usesSeparateCredentialActivity: true } });
  await lock.setUser('reader-a');
  const cancelEnable = lock.action('enable');
  await Promise.resolve();
  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), true);
  assert.equal(canExitLockedSession(lock.getSnapshot(), 'reader-a'), false);
  prompts[0].resolve(canceled);
  await cancelEnable;
  assert.equal(covered(), false);
  assert.deepEqual(writes, []);

  const enable = lock.action('enable');
  await Promise.resolve();
  lock.updateAppState('background');
  prompts[1].resolve(success);
  await enable;
  assert.equal(covered(), true);
  lock.updateAppState('active');
  assert.equal(covered(), false);
  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), true);
});

test('a system passcode activity can resume once after success but cancellation and repeated backgrounds stay locked', async () => {
  const { lock, covered, prompts, advance } = fixture({
    optedIn: { 'reader-a': true }, hooks: { usesSeparateCredentialActivity: true },
  });
  await lock.setUser('reader-a');

  const first = lock.action('unlock');
  assert.equal(lock.getSnapshot().busy, 'unlock');
  await lock.action('unlock');
  assert.equal(prompts.length, 1);
  lock.updateAppState('inactive');
  lock.updateAppState('background');
  prompts[0].resolve(canceled);
  await first;
  lock.updateAppState('active');
  assert.equal(covered(), true);

  const second = lock.action('unlock');
  await Promise.resolve();
  lock.updateAppState('background');
  prompts[1].resolve(success);
  await second;
  assert.equal(covered(), true);
  lock.updateAppState('active');
  assert.equal(covered(), false);
  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), true);

  const late = lock.action('unlock');
  await Promise.resolve();
  lock.updateAppState('background');
  prompts[2].resolve(success);
  await late;
  advance(5_000);
  lock.updateAppState('active');
  assert.equal(covered(), true);
});

test('signing out discards a verified older Android unlock that is still waiting for app resume', async () => {
  const { lock, covered, prompts } = fixture({
    optedIn: { 'reader-a': true }, hooks: { usesSeparateCredentialActivity: true },
  });
  await lock.setUser('reader-a');
  const pending = lock.action('unlock');
  await Promise.resolve();
  lock.updateAppState('background');
  prompts[0].resolve(success);
  await pending;
  assert.equal(covered(), true);
  lock.cancelUnlock();
  lock.updateAppState('active');
  assert.equal(covered(), true);
});

test('late success cannot unlock after an unexpected background or a second credential-activity interruption', async () => {
  for (const usesSeparateCredentialActivity of [false, true]) {
    const { lock, covered, prompts, writes } = fixture({
      optedIn: { 'reader-a': true }, hooks: { usesSeparateCredentialActivity },
    });
    await lock.setUser('reader-a');
    const attempt = lock.action('unlock');
    await Promise.resolve();
    lock.updateAppState('background');
    lock.updateAppState('active');
    if (usesSeparateCredentialActivity) {
      lock.updateAppState('background');
      lock.updateAppState('active');
    }
    prompts[0].resolve(success);
    await attempt;
    assert.equal(covered(), true);
    assert.match(lock.getSnapshot().error, /interrupted/);
    assert.equal(lock.getSnapshot().busy, null);
    assert.deepEqual(writes, []);
    const retry = lock.action('unlock');
    await Promise.resolve();
    prompts[1].resolve(success);
    await retry;
    assert.equal(covered(), false);
  }
});

test('an external activity during the capability check invalidates the pending prompt', async () => {
  let capability;
  const { lock, covered, prompts, writes } = fixture({
    optedIn: { 'reader-a': true },
    hooks: { supported: () => capability?.promise ?? Promise.resolve(true) },
  });
  await lock.setUser('reader-a');
  const unlock = lock.action('unlock');
  await Promise.resolve();
  prompts[0].resolve(success);
  await unlock;
  assert.equal(covered(), false);

  capability = defer();
  const disable = lock.action('disable');
  lock.updateAppState('background');
  lock.updateAppState('active');
  assert.equal(covered(), true);
  capability.resolve(true);
  await disable;
  assert.equal(prompts.length, 1);
  assert.equal(covered(), true);
  assert.deepEqual(writes, []);
  assert.equal(lock.getSnapshot().busy, null);
});

test('changing identity drops late authentication and starts the next opted-in session locked', async () => {
  const { lock, covered, prompts, writes, protection } = fixture({ optedIn: { 'reader-b': true } });
  await lock.setUser('reader-a');
  const first = lock.action('enable');
  await Promise.resolve();
  assert.equal(covered('reader-b'), true);
  await lock.setUser('reader-b');
  assert.equal(covered('reader-b'), true);
  prompts[0].resolve(success);
  await first;
  assert.equal(covered('reader-b'), true);
  assert.deepEqual(writes, []);
  assert.deepEqual(protection, [true]);

  const second = lock.action('unlock');
  await Promise.resolve();
  prompts[1].resolve(success);
  await second;
  assert.equal(covered('reader-b'), false);
  await lock.setUser(null);
  assert.equal(covered(null), false);
  assert.deepEqual(protection, [true, false]);
  await lock.setUser('reader-b');
  assert.equal(covered(), true);
});

test('unsupported credentials do not prompt, change settings, or bypass an existing lock', async () => {
  const { lock, covered, prompts, writes } = fixture({
    optedIn: { 'reader-b': true }, hooks: { supported: async () => false },
  });
  await lock.setUser('reader-a');
  await lock.action('enable');
  assert.equal(covered(), false);
  assert.match(lock.getSnapshot().error, /device passcode/);
  await lock.setUser('reader-b');
  await lock.action('unlock');
  assert.equal(covered(), true);
  assert.deepEqual(prompts, []);
  assert.deepEqual(writes, []);
  await lock.setUser(null);
  assert.equal(covered(null), false);
});

test('an unreadable preference or failed screen protection never reveals an opted-in workspace', async () => {
  const unreadable = fixture({ hooks: { readPreference: async () => { throw new Error('keystore'); } } });
  await unreadable.lock.setUser('reader-a');
  assert.equal(unreadable.covered(), true);
  assert.equal(unreadable.lock.getSnapshot().preference, 'unavailable');
  await unreadable.lock.setUser(null);
  assert.equal(unreadable.covered(), false);

  const unavailable = fixture({
    optedIn: { 'reader-b': true },
    hooks: { privacy: async (enabled) => { if (enabled) throw new Error('screen protection unavailable'); } },
  });
  await unavailable.lock.setUser('reader-b');
  assert.equal(unavailable.covered(), true);
  assert.equal(unavailable.lock.getSnapshot().privacyReady, false);
  const disable = unavailable.lock.action('disable');
  await Promise.resolve();
  unavailable.prompts[0].resolve(success);
  await disable;
  assert.deepEqual(unavailable.writes, [['reader-b', false]]);
  assert.equal(unavailable.covered(), false);
});

test('returning to a reader waits for their pending lock preference write before applying access', async () => {
  let persisted = false;
  const writeStarted = defer();
  const writeGate = defer();
  const reads = [];
  const { lock, covered, prompts } = fixture({ hooks: {
    readPreference: async (reader) => {
      reads.push(reader);
      return reader === 'reader-a' && persisted;
    },
    writePreference: async (_reader, enabled) => {
      writeStarted.resolve();
      await writeGate.promise;
      persisted = enabled;
    },
  } });
  await lock.setUser('reader-a');
  const enable = lock.action('enable');
  await Promise.resolve();
  prompts[0].resolve(success);
  await writeStarted.promise;

  await lock.setUser('reader-b');
  assert.equal(covered(), false);
  const returnToReader = lock.setUser('reader-a');
  assert.equal(covered(), true);
  assert.equal(lock.getSnapshot().preference, 'loading');
  await Promise.resolve();
  assert.deepEqual(reads, ['reader-a', 'reader-b']);

  writeGate.resolve();
  await Promise.all([enable, returnToReader]);
  assert.deepEqual(reads, ['reader-a', 'reader-b', 'reader-a']);
  assert.equal(lock.getSnapshot().preference, 'on');
  assert.equal(covered(), true);
  assert.equal(prompts.length, 1);
});
