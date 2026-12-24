import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { createWebAuthStorage } from '../apps/mintea/lib/webAuthStorage.ts';

const moduleUrl = new URL('../apps/mintea/lib/webDownload.ts', import.meta.url);
const hooks = registerHooks({ resolve(name, context, nextResolve) {
  return nextResolve(context.parentURL === moduleUrl.href && name === './webAuthStorage' ? name + '.ts' : name, context);
} });
const { downloadWebFile } = await import(moduleUrl);
hooks.deregister();

function setup(t) {
  const actions = [];
  let held = false;
  let stored = 'original';
  const requested = Promise.withResolvers();
  const release = Promise.withResolvers();
  const previous = Object.fromEntries(['navigator', 'document', 'window'].map((key) =>
    [key, Object.getOwnPropertyDescriptor(globalThis, key)]));
  t.after(() => {
    for (const [key, value] of Object.entries(previous)) {
      if (value) Object.defineProperty(globalThis, key, value);
      else delete globalThis[key];
    }
  });
  let previousLock = Promise.resolve();
  const locks = {
    request(name, options, run) {
      assert.equal(name, 'mintea:auth-storage:v1');
      assert.equal(options.mode, 'exclusive');
      requested.resolve();
      const result = previousLock.then(async () => {
        await release.promise;
        held = true;
        try { return await run({ name }); }
        finally { held = false; }
      });
      previousLock = result.catch(() => {});
      return result;
    },
  };
  Object.defineProperty(globalThis, 'navigator', { value: { locks }, configurable: true });
  globalThis.document = {
    body: { appendChild() { actions.push('append'); } },
    createElement: () => ({
      click() { assert.ok(held); actions.push('click'); },
      remove() { actions.push('remove'); },
    }),
  };
  globalThis.window = { setTimeout: (callback) => callback() };
  t.mock.method(URL, 'createObjectURL', () => { actions.push('url'); return 'blob:fixture'; });
  t.mock.method(URL, 'revokeObjectURL', () => { actions.push('revoke'); });
  const auth = createWebAuthStorage(() => ({
    getItem: () => stored,
    setItem: (_name, value) => { assert.ok(held); stored = value; actions.push('changed'); },
    removeItem: () => { assert.ok(held); stored = null; actions.push('removed'); },
  }));
  const download = () => downloadWebFile('synthetic.csv', new Blob(['example']), () => stored === 'original');
  return { requested: requested.promise, release: release.resolve, actions, download, auth, locks };
}

test('a sign-out or replacement ahead of the download in the auth lock cancels the click', async (t) => {
  for (const operation of ['replace', 'remove']) {
    await t.test(operation, async (t) => {
      const fixture = setup(t);
      const change = operation === 'replace' ? fixture.auth.setItem('login', 'next') : fixture.auth.removeItem('login');
      await fixture.requested;
      const pending = fixture.download();
      fixture.release();
      await change;
      assert.equal(await pending, false);
      assert.deepEqual(fixture.actions, ['url', operation === 'replace' ? 'changed' : 'removed', 'revoke']);
    });
  }
});

test('the browser click finishes before another tab can change the login', async (t) => {
  const fixture = setup(t);
  const pending = fixture.download();
  await fixture.requested;
  const change = fixture.auth.setItem('login', 'next');
  fixture.release();
  assert.equal(await pending, true);
  await change;
  assert.equal(fixture.actions.filter((item) => item === 'click').length, 1);
  assert.ok(fixture.actions.indexOf('changed') > fixture.actions.indexOf('click'));
  assert.ok(fixture.actions.includes('remove'));
  assert.ok(fixture.actions.includes('revoke'));
});

test('a denied lock releases the unused download URL without an unlocked fallback', async (t) => {
  const fixture = setup(t);
  fixture.locks.request = () => Promise.reject(new Error('Lock unavailable'));
  await assert.rejects(fixture.download(), /sign-in storage/);
  assert.deepEqual(fixture.actions, ['url', 'revoke']);
});
