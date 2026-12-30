import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire, registerHooks } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';

const app = createRequire(new URL('../apps/mintea/package.json', import.meta.url));

// Resolve through each consumer. A working top-level copy can mask a stale
// nested copy in a workspace install.
test('Expo Router can read encoded callback parameters through query-string', () => {
  const router = createRequire(app.resolve('expo-router'));
  const queryRequire = createRequire(router.resolve('query-string'));
  const adapter = fileURLToPath(new URL('../compat/query-string-decoder/index.cjs', import.meta.url));
  assert.equal(queryRequire.resolve('decode-uri-component'), adapter);
  const query = router('query-string');
  const data = query.parse('code=test%2Bvalue%3D&return=%2Freset-password&label=caf%C3%A9+time');
  assert.equal(data.code, 'test+value=');
  assert.equal(data.return, '/reset-password');
  assert.equal(data.label, 'café time');
  assert.deepEqual(query.parse(query.stringify(data)), data);
  assert.deepEqual(query.parse('key=one&key=two').key, ['one', 'two']);
});

test('Expo fingerprints include native inputs and ignore excluded files', async (t) => {
  const expo = createRequire(app.resolve('expo'));
  const { createProjectHashAsync } = expo('@expo/fingerprint');
  const project = mkdtempSync(join(tmpdir(), 'mintea-fingerprint-'));
  t.after(() => rmSync(project, { recursive: true, force: true }));
  mkdirSync(join(project, 'assets', 'generated'), { recursive: true });
  writeFileSync(join(project, 'package.json'), '{"name":"fixture","version":"1.0.0"}');
  writeFileSync(join(project, '.fingerprintignore'), 'assets/generated/**\n');
  const source = join(project, 'assets', 'source.txt');
  const generated = join(project, 'assets', 'generated', 'copy.txt');
  writeFileSync(source, 'one');
  writeFileSync(generated, 'one');
  const fingerprint = () => createProjectHashAsync(project, {
    // This temporary project has no native build or CLI. Do not let Expo
    // fall back to running npx react-native config outside the workspace.
    platforms: [],
    useRNCoreAutolinkingFromExpo: true,
    extraSources: [{ type: 'dir', filePath: 'assets', reasons: ['fixture'] }],
  });
  const initial = await fingerprint();
  writeFileSync(generated, 'two');
  assert.equal(await fingerprint(), initial);
  writeFileSync(source, 'two');
  assert.notEqual(await fingerprint(), initial);
});

test('React Native SVG applies CSS only to the matching path', () => {
  const svg = createRequire(app.resolve('react-native-svg'));
  // Use the installed XML parser and CSS adapter. Stand in for device-only
  // rendering and file loading so the same markup runs under Node.
  const stubs = new Map([
    [app.resolve('react-native-svg'), "module.exports = require('./xml');"],
    [svg.resolve('./xmlTags'), "exports.tags = { svg: 'svg', style: 'style', path: 'path' };"],
    [svg.resolve('./utils/fetchData'), ''],
    [svg.resolve('./css/LocalSvg'), ''],
  ].map(([path, source]) => [pathToFileURL(path).href, source]));
  const hooks = registerHooks({ load(url, context, nextLoad) {
    if (stubs.has(url)) return { format: 'commonjs', source: stubs.get(url), shortCircuit: true };
    return nextLoad(url, context);
  } });
  try {
    const { parse } = svg('./xml');
    const { inlineStyles } = app('react-native-svg/css');
    const document = parse('<svg><style>svg > path.marker { fill: red; }</style>' +
      '<path class="marker" d="M0 0h1"/><path d="M1 1h1"/></svg>', inlineStyles);
    const paths = document.children.filter(child => child.type === 'path');
    assert.equal(paths.length, 2);
    assert.equal(paths[0].props.style.fill, 'red');
    assert.equal(paths[1].props.style?.fill, undefined);
  } finally {
    hooks.deregister();
  }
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
