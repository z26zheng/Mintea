import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import xcode from 'xcode';
import { buildImportRows, detectColumns, parseTransactionCsvForReview } from '../packages/core/src/domain/csvImport.ts';

const require = createRequire(import.meta.url);
const { default: plist } = require('@expo/plist');
const { IOSConfig } = require('expo/config-plugins');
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
