import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import xcode from 'xcode';
import { buildImportRows, detectColumns, parseTransactionCsvForReview } from '../packages/core/src/domain/csvImport.ts';

const require = createRequire(import.meta.url);
const { default: plist } = require('@expo/plist');
const { IOSConfig, withPlugins } = require('expo/config-plugins');
const configFile = new URL('../apps/mintea/app.config.js', import.meta.url);
const { expo } = require('../apps/mintea/app.json');
const privacyTypes = [
  'Name', 'EmailAddress', 'PhoneNumber', 'UserID', 'OtherFinancialInfo', 'PurchaseHistory', 'CreditInfo',
  'PhysicalAddress', 'PhotosorVideos', 'OtherUserContent', 'SearchHistory', 'ProductInteraction',
];
const appFunctionality = 'NSPrivacyCollectedDataTypePurposeAppFunctionality';

function expoConfig(env) {
  const module = {};
  const evaluate = new Function('process', 'module', 'require', '__dirname', readFileSync(configFile, 'utf8'));
  evaluate({ env }, module, createRequire(configFile), dirname(fileURLToPath(configFile)));
  return module.exports({ config: structuredClone(expo) });
}

test('iOS store privacy covers app collection and adds device identifiers only when push is enabled', () => {
  const store = { MINTEA_STORE_BUILD: '1' };
  const iosStore = { ...store, EAS_BUILD_PLATFORM: 'ios' };
  assert.equal(expoConfig({}).ios.privacyManifests, undefined);
  assert.equal(expoConfig({ ...store, EAS_BUILD_PLATFORM: 'android' }).ios.privacyManifests, undefined);
  assert.deepEqual(expoConfig(store).ios.privacyManifests, expoConfig(iosStore).ios.privacyManifests);

  for (const push of [false, true]) {
    const config = expoConfig({
      ...iosStore,
      EXPO_PUBLIC_MINTEA_NATIVE_PUSH: String(push),
      EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: '22ae6da9-67e7-477f-8eda-fdb837a3c4ab',
    });
    const manifest = config.ios.privacyManifests;
    assert.equal(manifest.NSPrivacyTracking, false);
    assert.equal(manifest.NSPrivacyAccessedAPITypes, undefined);
    const types = push ? [...privacyTypes, 'DeviceID'] : privacyTypes;
    assert.deepEqual(manifest.NSPrivacyCollectedDataTypes, types.map((type) => ({
      NSPrivacyCollectedDataType: `NSPrivacyCollectedDataType${type}`,
      NSPrivacyCollectedDataTypeLinked: true,
      NSPrivacyCollectedDataTypeTracking: false,
      NSPrivacyCollectedDataTypePurposes: [appFunctionality],
    })));
  }
});

test('iOS prebuild keeps APNs scoped to the configured push project even with Expo auto-linking', async () => {
  const projectRoot = dirname(fileURLToPath(configFile));
  const project = '22ae6da9-67e7-477f-8eda-fdb837a3c4ab';
  const unrelated = {
    'com.apple.developer.associated-domains': ['applinks:fixture.example'],
    'com.apple.developer.financekit.transaction-picker': true,
  };
  for (const env of [{}, { MINTEA_STORE_BUILD: '1' }, { EAS_BUILD_PROFILE: 'production' }]) {
    for (const enabled of [false, true]) {
      const config = expoConfig({
        ...env, MINTEA_EAS_PROJECT_ID: project,
        EXPO_PUBLIC_MINTEA_NATIVE_PUSH: String(enabled), EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: project,
      });
      // Expo also applies the installed notifications plugin after the app's explicit plugins.
      const prepared = withPlugins({ ...config, _internal: { projectRoot } }, [...config.plugins, 'expo-notifications']);
      const generate = async (existing) => (await prepared.mods.ios.entitlements({
        ...prepared, modRequest: { projectRoot }, modResults: structuredClone(existing),
      })).modResults;
      const mode = env.MINTEA_STORE_BUILD || env.EAS_BUILD_PROFILE ? 'production' : 'development';
      const expected = enabled ? { ...unrelated, 'aps-environment': mode } : unrelated;
      assert.deepEqual(await generate(unrelated), expected);
      assert.deepEqual(await generate(expected), expected);
      if (!enabled) {
        for (const prior of ['development', 'production']) {
          assert.deepEqual(await generate({ ...unrelated, 'aps-environment': prior }), unrelated);
        }
      }
    }
  }
});

test('Expo embeds the iOS privacy manifest in the main app and preserves required reasons', async (t) => {
  const projectRoot = await mkdtemp(join(tmpdir(), 'mintea-ios-privacy-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const platformProjectRoot = join(projectRoot, 'ios');
  const projectFile = 'ios/HelloWorld.xcodeproj/project.pbxproj';
  const appSource = 'ios/HelloWorld';
  execFileSync('tar', [
    '-xf', require.resolve('expo/template.tgz'), '--strip-components', '1',
    `package/${projectFile}`, `package/${appSource}/AppDelegate.swift`,
  ], { cwd: projectRoot });
  const project = xcode.project(join(projectRoot, projectFile)).parseSync();
  const manifestPath = join(projectRoot, appSource, 'PrivacyInfo.xcprivacy');
  const { withPrivacyInfo } = IOSConfig.PrivacyInfo;
  const config = withPrivacyInfo(expoConfig({ MINTEA_STORE_BUILD: '1', EAS_BUILD_PLATFORM: 'ios' }));
  const apply = () => config.mods.ios.xcodeproj({
    ...config, modRequest: { projectRoot, platformProjectRoot }, modResults: project,
  });
  const readManifest = async () => structuredClone(plist.parse(await readFile(manifestPath, 'utf8')));
  await apply();
  const first = await readManifest();
  assert.deepEqual(first.NSPrivacyCollectedDataTypes, config.ios.privacyManifests.NSPrivacyCollectedDataTypes);

  // Reproduce the file after native dependency aggregation.
  const sdkReasons = [{
    NSPrivacyAccessedAPIType: 'NSPrivacyAccessedAPICategoryFileTimestamp',
    NSPrivacyAccessedAPITypeReasons: ['C617.1'],
  }];
  await writeFile(manifestPath, plist.build({ ...first, NSPrivacyAccessedAPITypes: sdkReasons }));
  const initialProject = project.writeSync();
  await apply();
  assert.equal(project.writeSync(), initialProject);
  const merged = await readManifest();
  assert.deepEqual(merged.NSPrivacyAccessedAPITypes, sdkReasons);
  assert.deepEqual(merged.NSPrivacyCollectedDataTypes, first.NSPrivacyCollectedDataTypes);

  const host = project.getFirstTarget();
  const resources = project.pbxResourcesBuildPhaseObj(host.uuid);
  assert.equal(resources.files.filter(({ comment }) => comment === 'PrivacyInfo.xcprivacy in Resources').length, 1);
});

test('iOS Settings links the CocoaPods notices once and preserves existing preferences', async (t) => {
  const plugin = './plugins/withIosAcknowledgements.cjs';
  assert.ok(expo.plugins.includes(plugin));
  const config = createRequire(configFile)(plugin)(structuredClone(expo));
  const projectRoot = await mkdtemp(join(tmpdir(), 'mintea-ios-notices-'));
  t.after(() => rm(projectRoot, { recursive: true, force: true }));
  const platformProjectRoot = join(projectRoot, 'ios');
  const projectFile = 'ios/HelloWorld.xcodeproj/project.pbxproj';
  execFileSync('tar', [
    '-xf', require.resolve('expo/template.tgz'), '--strip-components', '1',
    `package/${projectFile}`, 'package/ios/HelloWorld/AppDelegate.swift', 'package/ios/Podfile',
  ], { cwd: projectRoot });
  const modRequest = { projectRoot, platformProjectRoot };
  const project = xcode.project(join(projectRoot, projectFile)).parseSync();
  const apply = (introspect = false) => config.mods.ios.xcodeproj({
    ...config, modRequest: { ...modRequest, introspect }, modResults: project,
  });
  const settings = join(platformProjectRoot, 'HelloWorld/Settings.bundle');
  const root = join(settings, 'Root.plist');
  await apply(true);
  await assert.rejects(readFile(root), { code: 'ENOENT' });
  await mkdir(settings);
  const original = { Type: 'PSToggleSwitchSpecifier', Key: 'example', Title: 'Existing', DefaultValue: true };
  await writeFile(root, plist.build({ PreferenceSpecifiers: [original], StringsTable: 'Example' }));
  const child = join(settings, 'MinteaPods.plist');
  await writeFile(child, 'existing pane');
  await assert.rejects(apply(), /existing MinteaPods pane/);
  assert.equal(await readFile(child, 'utf8'), 'existing pane');
  await rm(child);
  await apply();
  const projectText = project.writeSync();
  await apply();
  assert.equal(project.writeSync(), projectText);
  const entry = { Type: 'PSChildPaneSpecifier', Title: 'Acknowledgements', File: 'MinteaPods' };
  assert.deepEqual(structuredClone(plist.parse(await readFile(root, 'utf8'))), {
    PreferenceSpecifiers: [original, entry], StringsTable: 'Example',
  });
  const resources = project.pbxResourcesBuildPhaseObj(project.getFirstTarget().uuid);
  assert.equal(resources.files.filter(({ comment }) => comment === 'Settings.bundle in Resources').length, 1);
  assert.ok(project.hasFile('HelloWorld/Settings.bundle'));
  assert.doesNotMatch(projectText.split('\n').find((line) =>
    line.includes('PBXFileReference') && line.includes('Settings.bundle')), /undefined/);
  await writeFile(root, plist.build({ PreferenceSpecifiers: [entry, entry] }));
  await assert.rejects(apply(), /existing MinteaPods pane/);
  project.hasFile('HelloWorld/Settings.bundle').path = 'Other/Settings.bundle';
  await assert.rejects(apply(), /existing iOS Settings bundle/);

  const update = async (contents) => (await config.mods.ios.podfile({
    ...config, modRequest, modResults: { contents },
  })).modResults.contents;
  const podfile = await update(await readFile(join(platformProjectRoot, 'Podfile'), 'utf8'));
  assert.equal(await update(podfile), podfile);
  assert.ok(podfile.includes('Pods-HelloWorld/Pods-HelloWorld-acknowledgements.plist'));
  assert.ok(podfile.includes('HelloWorld/Settings.bundle/MinteaPods.plist'));
  await assert.rejects(update('post_integrate do |installer|\nend'), /Merge the CocoaPods/);
});

test('the App Review CSV previews two fictional USD purchases without column changes', async () => {
  const statement = await readFile(new URL('../docs/store/apple-review-statement.csv', import.meta.url), 'utf8');
  const { grid, lines } = parseTransactionCsvForReview(statement);
  const preview = buildImportRows(grid, detectColumns(grid[0]), { lines, currency: 'USD' });
  assert.deepEqual(preview.problems, []);
  assert.equal(preview.declaredCurrency, 'USD');
  assert.deepEqual(preview.rows.map(({ description, amountCents }) => [description, amountCents]), [
    ['Sample Bookshop', -1875],
    ['Sample Coffee', -425],
  ]);
});
