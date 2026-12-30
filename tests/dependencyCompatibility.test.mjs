import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const app = createRequire(new URL('../apps/mintea/package.json', import.meta.url));

// Resolve through each consumer. A working top-level copy can mask a stale
// nested copy in a workspace install.
test('Expo Router can read encoded callback parameters through query-string', () => {
  const router = createRequire(app.resolve('expo-router'));
  const query = router('query-string');
  const data = query.parse('code=test%2Bvalue%3D&return=%2Freset-password&label=caf%C3%A9+time');
  assert.equal(data.code, 'test+value=');
  assert.equal(data.return, '/reset-password');
  assert.equal(data.label, 'café time');
  assert.deepEqual(query.parse(query.stringify(data)), data);
  assert.deepEqual(query.parse('key=one&key=two').key, ['one', 'two']);
});

test('Expo fingerprint patterns still match files and honor exclusions', () => {
  const expo = createRequire(app.resolve('expo'));
  const fingerprint = createRequire(expo.resolve('@expo/fingerprint'));
  const { Minimatch } = fingerprint('minimatch');
  const include = new Minimatch('apps/*/assets/**/*.png', { dot: true });
  const exclude = new Minimatch('!**/.cache/**', { dot: true });
  assert.equal(include.match('apps/mintea/assets/icon.png'), true);
  assert.equal(include.match('apps/mintea/assets/icon.txt'), false);
  assert.equal(exclude.match('assets/icon.png'), true);
  assert.equal(exclude.match('assets/.cache/icon.png'), false);
});

test('React Native SVG can select elements by tag and class', () => {
  const svg = createRequire(app.resolve('react-native-svg'));
  const select = svg('css-select').default;
  const css = createRequire(svg.resolve('css-select'));
  const { Element } = css('domhandler');
  const selected = new Element('path', { class: 'marker' });
  const other = new Element('path', {});
  const group = new Element('svg', {}, [selected, other]);
  selected.parent = other.parent = group;
  assert.deepEqual(select('svg > path.marker', [group], { xmlMode: true }), [selected]);
});

test('Expo, its CLI and React Native resolve the same Metro implementation', () => {
  const expo = createRequire(app.resolve('expo'));
  const native = createRequire(app.resolve('react-native'));
  const cli = createRequire(native.resolve('@react-native/community-cli-plugin'));
  const expected = cli.resolve('metro/package.json');
  const expoCli = createRequire(expo.resolve('@expo/cli'));
  const config = createRequire(expo.resolve('@expo/metro-config'));
  for (const consumer of [expo, expoCli, config]) {
    const bundler = createRequire(consumer.resolve('@expo/metro/package.json'));
    assert.equal(bundler.resolve('metro/package.json'), expected);
  }
});

test('Metro reads app icon dimensions from the file and its bytes', async () => {
  const expo = createRequire(app.resolve('expo'));
  const bundler = createRequire(expo.resolve('@expo/metro/package.json'));
  const { getAssetData, getAssetSize } = bundler('metro/private/Assets');
  const path = fileURLToPath(new URL('../apps/mintea/assets/icon.png', import.meta.url));
  const content = readFileSync(path);
  const width = content.readUInt32BE(16);
  const height = content.readUInt32BE(20);
  assert.ok(width > 0 && height > 0);
  assert.deepEqual(getAssetSize('png', content, path), { width, height });
  const asset = await getAssetData(path, 'icon.png', [], 'ios', '/assets');
  assert.equal(asset.width, width);
  assert.equal(asset.height, height);
});
