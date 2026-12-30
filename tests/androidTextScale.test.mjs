import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import * as React from 'react';

import { mountDomFixture } from './support/mountDomFixture.mjs';

const app = fileURLToPath(new URL('../apps/mintea/', import.meta.url));
const require = createRequire(app + 'package.json');
const { transform } = require('@expo/metro-config/babel-transformer.js');
const generate = require('@babel/generator').default;
const library = join(dirname(require.resolve('react-native/package.json')), 'Libraries');
const text = join(library, 'Text/Text.js');
const config = join(library, 'Text/TextNativeComponent.js');

function compile(platform, filename, src = readFileSync(filename, 'utf8')) {
  return generate(transform({
    filename, src,
    options: { platform, projectRoot: app, dev: false, enableBabelRCLookup: true, hermesParser: true },
  }).ast).code;
}

// Run the installed Dimensions, Text and Fabric prop diff. Simulate the
// Android metrics, final drawing surface and unrelated platform services.
function phone() {
  const listeners = new Set();
  const views = new Map();
  const metrics = (fontScale, height = 1920) => ({
    windowPhysicalPixels: { width: 1080, height, scale: 2.625, fontScale },
    screenPhysicalPixels: { width: 1080, height: 1920, scale: 2.625, fontScale },
  });
  const host = {
    'react-native-css-interop/jsx-runtime': require('react/jsx-runtime'),
    '../Utilities/Platform': { OS: 'android', select: x => x.android },
    './NativeDeviceInfo': { getConstants: () => ({ Dimensions: metrics(1) }) },
    '../Pressability/PressabilityDebug': {},
    '../Pressability/usePressability': () => null,
    '../StyleSheet/flattenStyle': value => value,
    '../StyleSheet/processColor': value => value,
    '../StyleSheet/StyleSheet': { create: value => value },
    '../../src/private/featureflags/ReactNativeFeatureFlags': { enablePreparedTextLayout: () => true, defaultTextToOverflowHidden: () => false },
    './TextAncestorContext': React.createContext(false),
    '../NativeComponent/ViewConfig': { createViewConfig: value => value },
    '../ReactNative/UIManager': {},
    '../Renderer/shims/createReactNativeComponentClass': (name, getConfig) => {
      const { validAttributes } = getConfig();
      const view = { validAttributes, renders: [] };
      views.set(name, view);
      return props => {
        view.renders.push(props);
        return React.createElement('span', { 'data-kind': name, ref: props.ref }, props.children);
      };
    },
    '../../Utilities/differ/deepDiffer': (a, b) => a !== b,
    '../../StyleSheet/flattenStyle': value => value,
  };
  function load(file) {
    const module = { exports: {} };
    const from = createRequire(file);
    new Function('require', 'module', 'exports', 'global', '__DEV__', compile('android', file))(
      name => host[name] ?? from(name), module, module.exports, { RN$Bridgeless: true }, false,
    );
    return module.exports;
  }
  const emitter = load(join(library, 'vendor/emitter/EventEmitter.js'));
  const device = new emitter.default();
  host['../vendor/emitter/EventEmitter'] = emitter;
  host['../EventEmitter/RCTDeviceEventEmitter'] = device;
  const dimensions = load(join(library, 'Utilities/Dimensions.js'));
  const subscribe = dimensions.default.addEventListener.bind(dimensions.default);
  dimensions.default.addEventListener = (name, listener) => {
    const entry = subscribe(name, listener);
    listeners.add(entry);
    return { remove() { listeners.delete(entry); entry.remove(); } };
  };
  host['../Utilities/Dimensions'] = dimensions;
  host['./TextNativeComponent'] = load(config);
  const { diff } = load(join(library, 'ReactNative/ReactFabricPublicInstance/ReactNativeAttributePayload.js'));
  return {
    Text: load(text).default, views, listeners, diff,
    resize: (scale, height) => device.emit('didUpdateDimensions', metrics(scale, height)),
  };
}

test('Android changes a measured paragraph prop on every real scale change, preserving the mounted label', async t => {
  const { root, visibleNodes, document } = mountDomFixture(t);
  const { Text, views, listeners, diff, resize } = phone();
  const ref = React.createRef();
  const label = React.createElement(Text, { ref, accessibilityLabel: 'Change account' }, 'Change account');
  const display = mode => React.act(() => root.render(React.createElement(React.Activity, { mode }, label)));
  await display('visible');
  const node = ref.current;
  assert.equal(node.textContent, 'Change account');
  node.focus();
  const { renders, validAttributes } = views.get('RCTText');
  assert.equal(validAttributes.fontSizeMultiplier, true);
  assert.equal(renders.at(-1).fontSizeMultiplier, 1);
  for (const scale of [1.5, 2, 1, 0.85, 1]) {
    const prior = renders.at(-1);
    await React.act(() => resize(scale));
    assert.deepEqual(diff(prior, renders.at(-1), validAttributes), { fontSizeMultiplier: scale });
    assert.equal(node, ref.current);
    assert.equal(document.activeElement, node);
    const count = renders.length;
    await React.act(() => resize(scale, 1120));
    assert.equal(renders.length, count, 'opening the keyboard alone must not invalidate text');
  }
  await display('hidden');
  assert.equal(listeners.size, 0);
  await React.act(() => resize(1.75));
  assert.ok(!visibleNodes().includes(node));
  await display('visible');
  assert.equal(listeners.size, 1);
  assert.equal(renders.at(-1).fontSizeMultiplier, 1.75);
  assert.equal(ref.current, node);
  await React.act(() => root.render(null));
  assert.equal(listeners.size, 0);
});

test('Android preserves selectable, pressable and embedded text, including explicit font limits', async t => {
  const { root } = mountDomFixture(t);
  const { Text, views, listeners, resize } = phone();
  const nested = React.createElement(Text, null, 'Mintea');
  await React.act(() => root.render(React.createElement(Text, {
    selectable: true, maxFontSizeMultiplier: 1.35, onPress() {}, numberOfLines: 1,
  }, 'Sign in to ', nested)));
  await React.act(() => resize(2));
  assert.equal(listeners.size, 1, 'an embedded label inherits the outer paragraph scale');
  const outer = views.get('RCTSelectableText');
  assert.equal(outer.validAttributes.fontSizeMultiplier, true);
  const props = outer.renders.at(-1);
  assert.equal(props.fontSizeMultiplier, 2);
  assert.equal(props.maxFontSizeMultiplier, 1.35);
  assert.equal(props.allowFontScaling, true);
  assert.equal(props.isPressable, true);
  assert.equal(props.numberOfLines, 1);
  assert.equal(views.get('RCTVirtualText').renders.at(-1).fontSizeMultiplier, undefined);
  await React.act(() => root.render(React.createElement(Text, { allowFontScaling: false }, '✓')));
  await React.act(() => resize(1.5));
  assert.equal(views.get('RCTText').renders.at(-1).allowFontScaling, false);
});

test('the text compatibility fix is scoped to the supported Android modules', () => {
  for (const file of [text, config]) {
    for (const platform of ['web', 'ios']) {
      assert.doesNotMatch(compile(platform, file), /minteaTextScale|fontSizeMultiplier/);
    }
    assert.throws(() => compile('android', file, 'export default 1;'), /Review.*Android text/);
  }
  for (const file of ['TextInput.js', 'AndroidTextInputNativeComponent.js']) {
    assert.doesNotMatch(compile('android', join(library, 'Components/TextInput', file)), /minteaTextScale/);
  }
  assert.equal(compile('ios', app + 'app/dummy.js', 'export default 1;'),
    compile('android', app + 'app/dummy.js', 'export default 1;'));
});
