import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';

import launcherPlugin from '../apps/mintea/plugins/withAndroidLauncherIcon.cjs';

const root = new URL('../', import.meta.url);
const read = (name) => readFile(new URL(name, root), 'utf8');

test('Expo uses the Android vector launcher plugin and keeps the existing color and API floor', async () => {
  const { expo } = JSON.parse(await read('apps/mintea/app.json'));
  assert.deepEqual(expo.android.adaptiveIcon, { backgroundColor: '#0E5C4A' });
  assert.ok(expo.plugins.includes('./plugins/withAndroidLauncherIcon.cjs'));
  const [, { android }] = expo.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-build-properties');
  assert.equal(android.minSdkVersion, 26);
});

test('prebuild mod replaces both launcher resources and the native check rejects an opaque foreground', async (t) => {
  const platformProjectRoot = await mkdtemp(join(tmpdir(), 'mintea-launcher-test-'));
  t.after(() => rm(platformProjectRoot, { recursive: true, force: true }));
  const app = { 'android:name': '.MainApplication', 'android:allowBackup': 'false' };
  const manifest = { manifest: { application: [{ $: app }] } };
  const config = launcherPlugin({});
  const apply = (introspect) => config.mods.android.manifest({
    ...config, modRequest: { platformProjectRoot, introspect }, modResults: manifest,
  });
  const source = join(platformProjectRoot, 'app/src/main');
  const res = join(source, 'res');
  const iconPath = join(res, 'mipmap-anydpi-v26/ic_launcher.xml');
  const foreground = join(res, 'drawable/ic_launcher_foreground.xml');
  const monochrome = join(res, 'drawable/ic_launcher_monochrome.xml');

  await apply(true);
  await assert.rejects(readFile(iconPath), { code: 'ENOENT' });
  await mkdir(join(res, 'mipmap-anydpi-v26'), { recursive: true });
  await writeFile(iconPath, '<adaptive-icon>old Expo output</adaptive-icon>');
  await apply(false);
  const generatedIcon = await readFile(iconPath, 'utf8');
  await apply(false);
  assert.equal(await readFile(iconPath, 'utf8'), generatedIcon);
  assert.deepEqual(Object.keys(config.mods), ['android']);
  assert.deepEqual(app, {
    'android:name': '.MainApplication', 'android:allowBackup': 'false',
    'android:icon': '@mipmap/ic_launcher', 'android:roundIcon': '@mipmap/ic_launcher_round',
  });

  const { monogram, leaf } = JSON.parse(await read('apps/mintea/assets/mintea-mark.json'));
  assert.equal(monogram.path, 'M14.5 43.5 22.5 18 32 37.5 41.5 18l8 25.5');
  assert.equal(leaf.path, 'M41.5 13.5c4-4.6 8.2-4.8 11.7-3.2-1 5.6-4.3 8.8-10.4 9.2');
  const foregroundXml = await readFile(foreground, 'utf8');
  const monoXml = await readFile(monochrome, 'utf8');
  for (const mark of [monogram, leaf]) {
    assert.ok(foregroundXml.includes('android:pathData="' + mark.path + '" android:fillColor="#00000000"'));
    assert.ok(monoXml.includes('android:pathData="' + mark.path + '" android:fillColor="#00000000"'));
  }

  // Include the stroke radii and the leaf's Bezier control points in the outer bounds.
  assert.equal(monogram.width, 6.5);
  assert.equal(leaf.width, 2.6);
  const geometry = Object.fromEntries([...foregroundXml.matchAll(/android:(pivot[XY]|scale[XY]|translate[XY])="([^"]+)"/g)]
    .map(([, key, value]) => [key, Number(value)]));
  for (const x of [11.25, 54.5]) {
    for (const y of [7.4, 46.75]) {
      const dx = (x - geometry.pivotX) * geometry.scaleX + geometry.pivotX + geometry.translateX - 54;
      const dy = (y - geometry.pivotY) * geometry.scaleY + geometry.pivotY + geometry.translateY - 54;
      assert.ok(Math.hypot(dx, dy) < 33, 'stroked mark fits the 66dp circle');
    }
  }

  // Supply the manifest and theme color that Expo ordinarily writes after its mods.
  await mkdir(join(res, 'values'), { recursive: true });
  await writeFile(join(res, 'values/colors.xml'), '<resources><color name="iconBackground">#0E5C4A</color></resources>');
  const attributes = Object.entries(app).map(([key, value]) => key + '="' + value + '"').join(' ');
  await writeFile(join(source, 'AndroidManifest.xml'), '<manifest xmlns:android="http://schemas.android.com/apk/res/android"><application ' + attributes + '/></manifest>');
  const check = () => spawnSync('python3',
    [fileURLToPath(new URL('scripts/check-native-projects.py', root)), '--android-launcher', source], { encoding: 'utf8' });
  const valid = check();
  assert.equal(valid.status, 0, valid.stderr || valid.stdout);
  await writeFile(foreground, foregroundXml.replace('android:fillColor="#00000000"', 'android:fillColor="#FFFFFF"'));
  const invalid = check();
  assert.equal(invalid.status, 1);
  assert.match(invalid.stderr, /Draw only the Mintea monogram and leaf/);
});
