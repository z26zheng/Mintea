import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { setImmediate as flush } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';

import { createWebPlaidLauncher, loadPlaidWeb } from '../apps/mintea/lib/webPlaidLink.ts';

function fixture(load, timeout) {
  const calls = [];
  const handlers = [];
  const sdk = {
    create(config) {
      const handler = {
        open: () => calls.push(['open', config.token]),
        exit: () => { calls.push(['exit', config.token]); config.onExit(null); },
        destroy: () => calls.push(['destroy', config.token]),
      };
      handlers.push(config);
      return handler;
    },
  };
  const launcher = createWebPlaidLauncher(load ?? (async () => sdk), timeout);
  function attempt(token) {
    return {
      requestToken: async () => token,
      presentation: async () => true,
      complete: async (publicToken) => { calls.push(['complete', token, publicToken]); },
      reset: () => calls.push(['reset', token]),
      fail: () => calls.push(['fail', token]),
      settled: () => calls.push(['settled', token]),
    };
  }
  return { launcher, sdk, calls, handlers, attempt };
}

test('a failed Plaid script is removed and the next launch can load it again', async () => {
  const tags = [];
  const browser = {
    document: {
      createElement: () => ({ remove() { this.removed = true; } }),
      head: { appendChild: (script) => tags.push(script) },
    },
  };
  const signal = new AbortController().signal;
  const failed = loadPlaidWeb(signal, browser);
  tags[0].onerror();
  await assert.rejects(failed, /could not load/i);
  assert.equal(tags[0].removed, true);
  const canceled = new AbortController();
  const interrupted = loadPlaidWeb(canceled.signal, browser);
  canceled.abort();
  await assert.rejects(interrupted);
  assert.equal(tags[1].removed, true);
  const retry = loadPlaidWeb(signal, browser);
  assert.equal(tags[2].src, 'https://cdn.plaid.com/link/v2/stable/link-initialize.js');
  browser.Plaid = { create() {} };
  tags[2].onload();
  assert.equal(await retry, browser.Plaid);
  assert.equal(await loadPlaidWeb(signal, browser), browser.Plaid);
  assert.equal(tags.length, 3);
});

test('a stalled web script request or iframe load releases setup and ignores stale events', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const pending = Promise.withResolvers();
  let signal;
  let load = (value) => { signal = value; return pending.promise; };
  const { launcher, sdk, calls, handlers, attempt } = fixture((args) => load(args), 50);
  launcher.start(attempt('no-script'));
  await flush();
  t.mock.timers.tick(50);
  await flush();
  assert.equal(signal.aborted, true);
  assert.equal(launcher.getSnapshot(), 'idle');

  load = async () => sdk;
  assert.equal(launcher.start(attempt('no-iframe')), true);
  await flush();
  t.mock.timers.tick(50);
  await flush();
  assert.equal(launcher.getSnapshot(), 'idle');
  assert.equal(launcher.start(attempt('retry')), true);
  await flush();
  pending.resolve(sdk);
  handlers[0].onLoad();
  handlers[0].onSuccess('old-token');
  handlers[1].onLoad();
  handlers[1].onLoad();
  await flush();
  handlers[1].onSuccess('fresh-token');
  handlers[1].onSuccess('duplicate-token');
  await flush();
  assert.deepEqual(calls, [
    ['fail', 'no-script'], ['settled', 'no-script'],
    ['destroy', 'no-iframe'], ['fail', 'no-iframe'], ['settled', 'no-iframe'],
    ['open', 'retry'], ['destroy', 'retry'], ['complete', 'retry', 'fresh-token'], ['settled', 'retry'],
  ]);
});

test('opening web Link stops the deadline and explicit cancel disposes the same handler', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const { launcher, calls, handlers, attempt } = fixture(undefined, 50);
  launcher.start(attempt('first'));
  await flush();
  handlers[0].onLoad();
  await flush();
  t.mock.timers.tick(120_000);
  assert.equal(launcher.getSnapshot(), 'open');
  assert.equal(launcher.start(attempt('too-soon')), false);
  launcher.cancel();
  await flush();
  assert.deepEqual(calls, [['open', 'first'], ['exit', 'first'], ['destroy', 'first'], ['reset', 'first'], ['settled', 'first']]);
  assert.equal(launcher.start(attempt('second')), true);
  await flush();
  handlers[0].onSuccess('old-token');
  handlers[1].onLoad();
  await flush();
  handlers[1].onSuccess('new-token');
  await flush();
  assert.deepEqual(calls.filter(([name]) => name === 'complete'), [['complete', 'second', 'new-token']]);
});

test('a late link token cannot restore canceled setup or replace the new request', async () => {
  const source = await readFile(new URL('../apps/mintea/lib/usePlaidConnect.ts', import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { compilerOptions: { module: ts.ModuleKind.CommonJS } });
  const updates = [];
  const pending = [Promise.withResolvers(), Promise.withResolvers()];
  let calls = 0;
  const modules = {
    react: {
      useCallback: (callback) => callback,
      useRef: (current) => ({ current }),
      useState: (initial) => [initial, (value) => updates.push(value)],
    },
    'react-native': { Platform: { OS: 'web' } },
    '@tanstack/react-query': {
      useQueryClient: () => ({}),
      useQuery: () => ({ data: { id: 'reader', household_id: 'household' } }),
    },
    '@mintea/core': { profileQuery: () => ({}), createLinkToken: () => pending[calls++].promise },
    './auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((id) => modules[id], exports);
  const hook = exports.usePlaidConnect();
  const stale = hook.begin();
  hook.failToOpen('Setup expired.');
  const current = hook.begin();
  pending[1].resolve({ linkToken: 'new-link' });
  assert.equal(await current, 'new-link');
  const afterCurrent = [...updates];
  pending[0].resolve({ linkToken: 'old-link' });
  assert.equal(await stale, null);
  assert.deepEqual(updates, afterCurrent);
});
