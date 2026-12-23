import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { daily, phone, planning, tools } from '../apps/mintea/lib/appDestinations.ts';
import { usePageIntent as nativeIntent } from '../apps/mintea/components/navigation/usePageIntent.ts';

const source = readFileSync(new URL('../apps/mintea/components/navigation/usePageIntent.web.ts', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
});

function mounted(current = 'dashboard') {
  const calls = [];
  const timers = new Set();
  let cleanup;
  let fail = false;
  const fakeReact = { useEffect: (effect) => { cleanup = effect(); }, useMemo: (make) => make() };
  const document = { visibilityState: 'visible' };
  const navigator = { onLine: true, connection: {} };
  const exports = {};
  const resolve = (path) => {
    if (path === 'react') return fakeReact;
    calls.push(path);
    if (fail) throw new Error('offline');
    return { default() { throw new Error('preparation must not render a page'); } };
  };
  new Function('require', 'exports', 'document', 'navigator', 'setTimeout', 'clearTimeout', outputText)(
    resolve, exports, document, navigator, (fn) => { timers.add(fn); return fn; }, (fn) => timers.delete(fn),
  );
  const bind = exports.usePageIntent(current);
  return {
    calls, bind, document, navigator, cleanup,
    failDownload: (value) => { fail = value; },
    async advance() {
      for (const fn of [...timers]) fn();
      await Promise.resolve();
      await Promise.resolve();
    },
  };
}

test('navigation intent warms only known desktop or phone modules and never mounts their screens', async () => {
  const history = mounted('other');
  const routes = new Set([...daily, ...planning, ...tools, ...phone].map(({ route }) => route));
  for (const route of routes) {
    const link = history.bind(route);
    const before = history.calls.length;
    link.onHoverIn();
    assert.equal(history.calls.length, before);
    await history.advance();
    const path = ['credit', 'help'].includes(route) ? route : ['holdings', 'family'].includes(route) ? route + '/index' : '(tabs)/' + route;
    assert.equal(history.calls.at(-1), '../../app/' + path);
  }
  assert.equal(history.calls.length, routes.size);
  assert.deepEqual(history.bind('account/private-id'), {});
  assert.deepEqual(history.bind('toString'), {});
  assert.deepEqual(nativeIntent('dashboard')('reports'), {});
});

test('passing over a link, tabbing past it or unmounting cancels pending preloads', async () => {
  const { bind, calls, cleanup, advance } = mounted();
  assert.deepEqual(bind('dashboard'), {});
  const budget = bind('budget');
  const reports = bind('reports');
  budget.onHoverIn();
  budget.onHoverOut();
  await advance();
  reports.onFocus();
  reports.onBlur();
  await advance();
  assert.deepEqual(calls, []);
  budget.onHoverIn();
  reports.onFocus();
  budget.onHoverOut();
  await advance();
  assert.deepEqual(calls, ['../../app/(tabs)/reports']);
  budget.onFocus();
  cleanup();
  await advance();
  assert.equal(calls.length, 1);
});

test('a press starts once, ignores failed speculation and permits the next navigation to retry', async () => {
  const page = mounted();
  page.failDownload(true);
  const transactions = page.bind('transactions');
  transactions.onHoverIn();
  transactions.onPressIn();
  await page.advance();
  assert.deepEqual(page.calls, ['../../app/(tabs)/transactions']);
  page.failDownload(false);
  transactions.onPressIn();
  await page.advance();
  assert.equal(page.calls.length, 2);
});

test('background, offline and metered views start no speculative downloads', async () => {
  const { bind, calls, document, navigator, advance } = mounted();
  const link = bind('budget');
  link.onFocus();
  document.visibilityState = 'hidden';
  await advance();
  document.visibilityState = 'visible';
  navigator.onLine = false;
  link.onPressIn();
  navigator.onLine = true;
  for (const connection of [{ saveData: true }, { effectiveType: 'slow-2g' }, { effectiveType: '2g' }]) {
    navigator.connection = connection;
    link.onHoverIn();
    await advance();
  }
  assert.deepEqual(calls, []);
  delete navigator.connection;
  link.onFocus();
  await advance();
  assert.deepEqual(calls, ['../../app/(tabs)/budget']);
});
