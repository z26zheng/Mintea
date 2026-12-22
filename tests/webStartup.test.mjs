import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import { createElement, Suspense } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import ts from 'typescript';

const read = (path) => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const require = createRequire(import.meta.url);

test('web release splitting is opt-in only for production web and the generated startup state works before React', () => {
  const { expo } = JSON.parse(read('apps/mintea/app.json'));
  const router = expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-router');
  assert.deepEqual(router[1].asyncRoutes, { web: 'production', default: false });
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-startup-'));
  try {
    mkdirSync(join(cwd, 'dist'));
    const page = join(cwd, 'dist/index.html');
    writeFileSync(page, '<html><head><title>Mintea</title></head><body><div id="root"></div><script src="/entry.js" defer></script></body></html>');
    const decorate = () => execFileSync(process.execPath, [fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url))], { cwd });
    decorate();
    const first = readFileSync(page, 'utf8');
    decorate();
    assert.equal(readFileSync(page, 'utf8'), first);
    assert.equal((first.match(/id="mintea-opening"/g) ?? []).length, 1);
    assert.match(first, /role="status">Opening Mintea/);
    assert.match(first, /<a href="" referrerpolicy="no-referrer">Reload Mintea/);
    assert.doesNotMatch(first, /http-equiv="refresh"|location\.(?:href|reload)|window\.|<script>/i);
    assert.ok(first.indexOf('id="mintea-opening"') < first.indexOf('id="root"'));
    assert.match(first, /<div id="root"><\/div><script src="\/entry.js" defer>/);
    assert.equal((first.match(/property="og:title"/g) ?? []).length, 1);
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

function loadRecovery(canGoBack = false) {
  const events = [];
  const { outputText } = ts.transpileModule(read('apps/mintea/components/WebRouteRecovery.tsx'), {
    fileName: 'WebRouteRecovery.tsx',
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const ui = {};
  let opening = { remove() { events.push('removed'); opening = null; } };
  const document = { getElementById(id) { assert.equal(id, 'mintea-opening'); return opening; } };
  const window = { location: { reload() { events.push('reload'); } } };
  const resolve = (name) => name === 'react' ? { useEffect: (effect) => effect() }
    : name === 'expo-router' ? { useRouter: () => ({ canGoBack: () => canGoBack, back: () => events.push('back') }) }
      : require(name);
  new Function('require', 'exports', 'document', 'window', outputText)(resolve, ui, document, window);
  const render = (name) => ui.WebRouteRecovery({
    error: { name, message: 'mock-private-value', request: '/private?mock-secret' },
    retry: () => events.push('retry'),
  });
  return { ui, events, render };
}

test('a rejected download has a manual reload, keeps errors private, and never repeats an operation automatically', () => {
  const { events, render } = loadRecovery();
  const screen = render('AsyncRequireError');
  const html = renderToStaticMarkup(screen);
  assert.match(html, /role="alert"/);
  assert.match(html, /Reload Mintea/);
  assert.match(html, /unsaved/);
  assert.doesNotMatch(html, /mock-private|mock-secret|Try again/);
  assert.deepEqual(events, ['removed']);
  const actions = screen.props.children.props.children.at(-1).props.children;
  actions.at(-1).props.onClick();
  assert.deepEqual(events, ['removed', 'reload']);
});

test('a recoverable screen can retry in place and the existing calendar recovery remains in charge of time zones', () => {
  const { ui, events, render } = loadRecovery();
  ui.finishWebStartup();
  const screen = render('TypeError');
  assert.match(renderToStaticMarkup(screen), /Try again/);
  screen.props.children.props.children.at(-1).props.children[0].props.onClick();
  assert.deepEqual(events, ['removed', 'retry']);
  const error = Object.assign(new RangeError('unavailable'), { name: 'ReportingTimeZoneError' });
  assert.throws(() => ui.WebScreenError({ error }), (cause) => cause === error);
  assert.equal(ui.WebScreenError({ error: new Error() }).type, ui.WebRouteRecovery);
  assert.equal(ui.WebScreenError({ error: new Error() }).props.onBack, undefined);
});

test('a standalone route chunk failure can return to the previous page without reloading', () => {
  const { ui, events } = loadRecovery(true);
  const wrap = ui.WebScreenError({ error: { name: 'ChunkLoadError' }, retry: () => events.push('retry') });
  const screen = wrap.type(wrap.props);
  assert.match(renderToStaticMarkup(screen), /This page couldn’t load.*Go back.*Reload Mintea/);
  const actions = screen.props.children.props.children.at(-1).props.children;
  actions.find((action) => action?.props.children === 'Go back').props.onClick();
  assert.deepEqual(events, ['removed', 'back']);
});

test('a cold standalone web route gets a delayed status while the route Suspense fallback is empty', () => {
  const { outputText } = ts.transpileModule(read('apps/mintea/components/WebDetailScene.web.tsx'), {
    fileName: 'WebDetailScene.web.tsx', compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const ui = {};
  let waiting = false;
  let focused = true;
  let effect;
  const timers = new Map();
  const resolve = (name) => {
    if (name === 'react') return { useState: () => [waiting, (value) => { waiting = value; }], useEffect: (fn) => { effect = fn; } };
    if (name === 'expo-router') return { useIsFocused: () => focused };
    if (name === './WebDestinationTitle') return { webDestinationTitle: (route) => route === 'account/new' ? 'Add manual account' : undefined };
    if (name === './webDetailScene.css') return {};
    return require(name);
  };
  new Function('require', 'exports', 'setTimeout', 'clearTimeout', outputText)(resolve, ui, (fn, delay) => {
    assert.equal(delay, 120);
    timers.set(1, fn);
    return 1;
  }, (id) => timers.delete(id));

  const pending = new Promise(() => {});
  const LazyAccount = () => { throw pending; };
  const cold = createElement(Suspense, { fallback: null }, createElement(LazyAccount));
  const show = (children = cold, route = 'account/new') => renderToStaticMarkup(ui.WebDetailScene({ route, children }));

  assert.equal(show(), '<div class="mintea-detail-scene"><div class="mintea-detail-loading" role="status"></div></div>');
  const cleanup = effect();
  assert.equal(timers.size, 1);
  timers.get(1)();
  assert.match(show(), /role="status".*Add manual account.*Opening page…/);
  const content = '<main>Account form</main>';
  assert.ok(show(createElement('main', null, 'Account form')).includes(`${content}<div class="mintea-detail-loading"`));
  assert.doesNotMatch(show(cold, 'unrecognized-private-string'), /unrecognized-private-string/);
  const css = read('apps/mintea/components/webDetailScene.css');
  assert.match(css, /\.mintea-detail-loading\s*\{\s*display: none;/);
  assert.match(css, /\.mintea-detail-loading:only-child\s*\{\s*display: grid;/);
  assert.doesNotMatch(css, /animation|transition/);

  focused = false;
  assert.doesNotMatch(show(), /role="status"/);
  cleanup();
  effect();
  assert.equal(timers.size, 0);
  assert.equal(waiting, false);
});
