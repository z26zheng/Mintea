import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as React from 'react';

import { mountDomFixture } from './support/mountDomFixture.mjs';

const app = fileURLToPath(new URL('../apps/mintea/', import.meta.url));
const require = createRequire(app + 'package.json');
const { transform } = require('@expo/metro-config/babel-transformer.js');
const generate = require('@babel/generator').default;
const { cssToReactNativeRuntime } = require('react-native-css-interop/css-to-rn');
const interop = require.resolve('react-native-css-interop/dist/runtime/native/native-interop');

function compile(platform, filename, src = readFileSync(filename, 'utf8')) {
  const { ast } = transform({
    filename, src,
    options: { projectRoot: app, platform, dev: false, enableBabelRCLookup: true, hermesParser: true },
  });
  return generate(ast).code;
}

// Run the installed native style engine with a fresh module cache per device.
// Only platform events and the final native view are simulated.
function nativeStyles(os) {
  let scheme = 'dark';
  let appearance;
  let activate;
  let resize;
  const native = {
    Platform: { OS: os },
    AppState: {
      currentState: 'active',
      addEventListener(_, listener) { activate = listener; },
    },
    Appearance: {
      getColorScheme: () => scheme,
      addChangeListener(listener) { appearance = listener; },
    },
    AccessibilityInfo: { isReduceMotionEnabled: () => Promise.resolve(false), addEventListener() {} },
    Dimensions: { get: () => ({ width: 390, height: 844 }), addEventListener(_, listener) { resize = listener; } },
    StyleSheet: {},
  };
  const compiled = compile(os, interop);
  const modules = new Map();
  const globals = {};
  function load(file) {
    if (modules.has(file)) return modules.get(file).exports;
    const module = { exports: {} };
    modules.set(file, module);
    const from = createRequire(file);
    const source = file === interop ? compiled : readFileSync(file, 'utf8');
    new Function('require', 'module', 'exports', 'global', 'process', source)(name => {
      if (name === 'react-native') return native;
      return name.startsWith('.') ? load(from.resolve(name)) : from(name);
    }, module, module.exports, globals, { env: { NODE_ENV: 'production' } });
    return module.exports;
  }

  const runtime = load(dirname(interop) + '/api.js');
  runtime.StyleSheet.registerCompiled(cssToReactNativeRuntime(Buffer.from(
    '.panel { background-color: white; } .sized { width: 50vw; } @media (prefers-color-scheme: dark) { .night { background-color: black; } }'
  ), {}));
  return {
    ...runtime,
    resize(width) { resize({ window: { width, height: 844 } }); },
    setScheme(value) { scheme = value; appearance({ colorScheme: scheme }); },
    setState(state) { native.AppState.currentState = state; activate(state); },
  };
}

for (const os of ['ios', 'android']) {
  test(os + ' retains native class styles and draft state across a hidden account check', async (t) => {
    const { root, visibleNodes } = mountDomFixture(t);
    const phone = nativeStyles(os);
    let setDraft;
    function Panel({ style }) {
      const [draft, update] = React.useState('');
      setDraft = update;
      return React.createElement('p', { 'data-bg': style.backgroundColor }, draft);
    }
    const Surface = phone.cssInterop(Panel, { className: 'style' });
    const content = React.createElement(Surface, { className: 'panel night' });
    const display = mode => React.act(() => root.render(React.createElement(React.Activity, { mode }, content)));
    const panel = () => visibleNodes().find(node => node.tagName === 'P');
    const color = () => panel().getAttribute('data-bg');

    await display('visible');
    const dark = color();
    assert.ok(dark);
    await React.act(() => { setDraft('unsaved'); phone.setScheme('light'); });
    const light = color();
    assert.ok(light);
    assert.notEqual(light, dark);
    await React.act(() => phone.setScheme('dark'));
    assert.equal(color(), dark);

    for (const [scheme, expected] of [['light', light], ['dark', dark]]) {
      phone.setState('background');
      await display('hidden');
      await React.act(() => { phone.setScheme(scheme); phone.setState('active'); });
      assert.equal(phone.colorScheme.get(), scheme);
      assert.equal(panel(), undefined, 'private form must remain covered until verification');
      await display('visible');
      assert.equal(panel().textContent, 'unsaved');
      assert.equal(color(), expected, 'class styles must match the foreground scheme');
    }
    await React.act(() => phone.setScheme('light'));
    assert.equal(color(), light, 'a later live change must still reach the mounted view');
  });

  test(os + ' restores layout subscriptions even without a theme change', async (t) => {
    const { root, visibleNodes } = mountDomFixture(t);
    const phone = nativeStyles(os);
    const Surface = phone.cssInterop(({ style }) => React.createElement('p', null, style.width), { className: 'style' });
    const content = React.createElement(Surface, { className: 'sized' });
    const display = mode => React.act(() => root.render(React.createElement(React.Activity, { mode }, content)));
    const width = () => visibleNodes().find(node => node.tagName === 'P')?.textContent;
    await display('visible');
    assert.equal(width(), '195');
    await display('hidden');
    await React.act(() => phone.resize(640));
    assert.equal(width(), undefined);
    await display('visible');
    assert.equal(width(), '320');
    await React.act(() => phone.resize(400));
    assert.equal(width(), '200');
    await display('hidden');
    await React.act(() => root.render(null));
    await React.act(() => phone.resize(600));
    assert.equal(width(), undefined);
  });
}

test('the native compatibility fix leaves application effects and web alone', () => {
  assert.doesNotMatch(compile('web', interop), /minteaDetachedStyles/);
  const appEffect = 'const React = require("react"); React.useEffect(() => {}, []);';
  for (const os of ['ios', 'android']) {
    assert.match(compile(os, app + 'app/index.js', appEffect), /\.useEffect/);
    assert.throws(() => compile(os, interop, appEffect), /Review the NativeWind style cleanup/);
  }
});
