import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const file = new URL('../apps/mintea/app.config.js', import.meta.url);
const require = createRequire(file);
const appRoot = fileURLToPath(new URL('.', file));
const evaluate = new Function('process', 'module', 'require', '__dirname', readFileSync(file, 'utf8'));
const { expo } = require('./app.json');
const projectId = '71a3f060-43d2-4cb5-8af2-ca25643bddb6';
const otherId = 'f7228bba-a3de-43f1-8fd9-f49248f50fc3';

function config(env, input = expo) {
  const module = {};
  evaluate({ env }, module, require, appRoot);
  return module.exports({ config: input });
}

function notifications(result) {
  return result.plugins.find((plugin) => Array.isArray(plugin) && plugin[0] === 'expo-notifications');
}

test('Wallet review requires an explicit iOS picker opt-in and never requests direct financial data access', () => {
  const picker = 'com.apple.developer.financekit.transaction-picker';
  const input = { ...expo, ios: { ...expo.ios, entitlements: { 'aps-environment': 'production' },
    infoPlist: { NSFaceIDUsageDescription: 'Unlock Mintea' } } };
  for (const setting of [undefined, '', '0']) assert.deepEqual(config({ MINTEA_WALLET_PICKER: setting }, input), input);
  for (const setting of ['true', 'yes', ' 1', 1, true]) {
    assert.throws(() => config({ MINTEA_WALLET_PICKER: setting }, input), /MINTEA_WALLET_PICKER/);
  }
  const on = { MINTEA_WALLET_PICKER: '1', MINTEA_STORE_BUILD: '1', EAS_BUILD_PLATFORM: 'ios' };
  const enabled = config(on, input);
  assert.deepEqual(enabled.ios.entitlements, { 'aps-environment': 'production', [picker]: true });
  assert.equal(enabled.ios.infoPlist.MinteaWalletPickerEnabled, true);
  assert.equal(enabled.ios.infoPlist.NSFaceIDUsageDescription, 'Unlock Mintea');
  assert.equal(enabled.ios.infoPlist.NSAppTransportSecurity.NSAllowsArbitraryLoads, false);
  assert.deepEqual(config(on, enabled).ios, enabled.ios);
  assert.throws(() => config({}, enabled), /MINTEA_WALLET_PICKER/);
  for (const overrides of [
    { infoPlist: { MinteaWalletPickerEnabled: 1 } }, { infoPlist: { NSFinancialDataUsageDescription: 'Direct access' } },
    { entitlements: { [picker]: 'true' } }, { entitlements: { 'com.apple.developer.financekit': true } },
  ]) {
    for (const env of [on, {}]) {
      assert.throws(() => config(env, { ...input, ios: { ...input.ios, ...overrides } }), /MINTEA_WALLET_PICKER/);
    }
  }
  assert.equal(input.ios.entitlements[picker], undefined);
});

test('native SimpleFIN requires a reviewed literal opt-in and preserves unrelated build settings', () => {
  const input = { ...expo, extra: { eas: { projectId } } };
  for (const EAS_BUILD_PLATFORM of ['ios', 'android', undefined]) {
    const store = { EAS_BUILD_PLATFORM, MINTEA_STORE_BUILD: '1' };
    assert.equal(config(store, input).extra.nativeSimplefin, undefined);
    assert.equal(config({ ...store, MINTEA_NATIVE_SIMPLEFIN: 'false' }, input).extra.nativeSimplefin, undefined);
    const on = { ...store, MINTEA_NATIVE_SIMPLEFIN: 'true' };
    const result = config(on, input);
    assert.deepEqual(result.extra, { eas: { projectId }, nativeSimplefin: true });
    assert.deepEqual(config(on, result).extra, result.extra);
    assert.throws(() => config(store, result), /MINTEA_NATIVE_SIMPLEFIN/);
    for (const value of ['TRUE', '1', '', ' true', true]) {
      assert.throws(() => config({ ...store, MINTEA_NATIVE_SIMPLEFIN: value }, input), /MINTEA_NATIVE_SIMPLEFIN/);
    }
  }
  assert.deepEqual(input.extra, { eas: { projectId } });
});

test('binds the Expo project independently of native push', () => {
  const unbound = { ...expo, extra: { eas: { build: { fixture: true } } } };
  const result = config({ MINTEA_EAS_PROJECT_ID: projectId, MINTEA_STORE_BUILD: '1' }, unbound);
  assert.deepEqual(result.extra.eas, { build: { fixture: true }, projectId });
  assert.equal(notifications(result), undefined);
  assert.deepEqual(unbound.extra, { eas: { build: { fixture: true } } });
  assert.deepEqual(config({ MINTEA_EAS_PROJECT_ID: '' }), expo);

  const linked = { ...expo, extra: { eas: { projectId } } };
  assert.deepEqual(config({}, linked), linked);
  assert.deepEqual(config({ MINTEA_EAS_PROJECT_ID: projectId }, linked), linked);
});

test('only the production EAS worker embeds the job and full source revision', () => {
  const revision = 'ab'.repeat(20);
  const worker = {
    EAS_BUILD: 'true', EAS_BUILD_RUNNER: 'eas-build', EAS_BUILD_PROJECT_ID: projectId,
    EAS_BUILD_ID: otherId, EAS_BUILD_GIT_COMMIT_HASH: revision,
  };
  for (const EAS_BUILD_PLATFORM of ['android', 'ios']) {
    const env = { ...worker, EAS_BUILD_PLATFORM, EAS_BUILD_PROFILE: 'production', MINTEA_EAS_PROJECT_ID: projectId };
    const result = config(env);
    assert.deepEqual(result.extra.storeBuild, { id: otherId, revision });
    assert.equal(result.extra.eas.projectId, projectId);
    assert.deepEqual(config(env, result).extra, result.extra);
    assert.equal(config({ ...env, EAS_BUILD_PROFILE: 'preview' }, result).extra.storeBuild, undefined);
    assert.equal(config({ ...env, EAS_BUILD_RUNNER: 'local-build-plugin' }, result).extra.storeBuild, undefined);
    assert.equal(config({}, result).extra.storeBuild, undefined);
    assert.deepEqual(result.extra.storeBuild, { id: otherId, revision });
    assert.equal(config({ ...env, EAS_BUILD: undefined }).extra?.storeBuild, undefined);
    assert.equal(config({ ...env, EAS_BUILD_RUNNER: 'local-build-plugin' }).extra?.storeBuild, undefined);
  }
  assert.equal(config({ EAS_BUILD_PROFILE: 'production' }).extra?.storeBuild, undefined);
  assert.equal(config({ MINTEA_STORE_BUILD: '1' }).extra?.storeBuild, undefined);
});

test('production worker refuses missing or invalid build and source metadata', () => {
  const env = {
    EAS_BUILD: 'true', EAS_BUILD_RUNNER: 'eas-build', EAS_BUILD_PROJECT_ID: projectId,
    EAS_BUILD_PROFILE: 'production', EAS_BUILD_ID: otherId, EAS_BUILD_GIT_COMMIT_HASH: 'ab'.repeat(20),
  };
  for (const changed of [
    { EAS_BUILD_ID: undefined },
    { EAS_BUILD_ID: 'unapproved' },
    { EAS_BUILD_GIT_COMMIT_HASH: undefined },
    { EAS_BUILD_GIT_COMMIT_HASH: 'abcdef0' },
    { EAS_BUILD_GIT_COMMIT_HASH: env.EAS_BUILD_GIT_COMMIT_HASH + '\n' },
  ]) {
    assert.throws(() => config({ ...env, ...changed }), /supply a build UUID and full Git revision/);
  }
  assert.equal(config(env).extra.eas.projectId, projectId);
  assert.throws(() => config({ ...env, EAS_BUILD_PROJECT_ID: undefined }), /must supply the EAS project UUID/);
  assert.throws(() => config({ ...env, MINTEA_EAS_PROJECT_ID: otherId }), /worker project must match/);
  assert.throws(() => config(env, { ...expo, extra: { eas: { projectId: otherId } } }), /worker project must match/);
});

test('a stale push marker cannot enable enrollment on a disabled or conflicting build', () => {
  const stale = { ...expo, extra: { nativePushProjectId: otherId } };
  for (const flags of [{}, { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'false' }, {
    EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: projectId,
  }]) assert.throws(() => config(flags, stale), /embedded push project/);
});

test('rejects malformed EAS bindings and conflicts', () => {
  for (const malformed of ['project-fixture', projectId + '\n']) {
    assert.throws(() => config({ MINTEA_EAS_PROJECT_ID: malformed }),
      (error) => /EAS project UUID/.test(error.message) && !error.message.includes(malformed));
  }
  assert.throws(() => config({}, { ...expo, extra: { eas: { projectId: 'malformed' } } }), /EAS project UUID/);
  assert.throws(() => config({ MINTEA_EAS_PROJECT_ID: projectId }, { ...expo, extra: { eas: { projectId: otherId } } }),
    /existing EAS project binding/);
});

test('retains the push-only legacy binding and requires enabled push to use the EAS project', () => {
  const push = { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: projectId };
  for (const env of [push, { ...push, MINTEA_EAS_PROJECT_ID: projectId }]) {
    const result = config({ ...env, MINTEA_STORE_BUILD: '1' });
    assert.equal(result.extra.eas.projectId, projectId);
    assert.equal(result.extra.nativePushProjectId, projectId);
    assert.equal(notifications(result)[1].mode, 'production');
  }
  assert.throws(() => config({ ...push, MINTEA_EAS_PROJECT_ID: otherId }), /push project must match/);
  assert.throws(() => config(push, { ...expo, extra: { eas: { projectId: otherId } } }), /push project must match/);
  assert.equal(notifications(config({ ...push, MINTEA_EAS_PROJECT_ID: otherId, EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'false' })), undefined);
});

test('only store builds with Android push off block the SDK notification permission', () => {
  const permission = 'android.permission.POST_NOTIFICATIONS';
  const blocked = expo.android.blockedPermissions;
  const store = { MINTEA_STORE_BUILD: '1' };
  for (const env of [store, { EAS_BUILD_PROFILE: 'production', EAS_BUILD_PLATFORM: 'android' }]) {
    const result = config(env);
    assert.deepEqual(result.android.blockedPermissions, [...blocked, permission]);
    assert.deepEqual(config(env, result).android.blockedPermissions, [...blocked, permission]);
  }
  const push = { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: projectId };
  assert.deepEqual(config({ ...store, ...push }).android.blockedPermissions, blocked);
  assert.deepEqual(config({ EAS_BUILD_PROFILE: 'preview' }).android.blockedPermissions, blocked);
  assert.equal(blocked.includes(permission), false);
});

test('Android delivers text-size changes to the running Mintea activity without restarting the review', async () => {
  const plugin = './plugins/withAndroidBundle.cjs';
  assert.equal(expo.plugins.filter(item => item === plugin).length, 1);
  const config = require(plugin)({});
  const key = 'android:configChanges';
  const original = 'keyboard|keyboardHidden|orientation|screenSize|screenLayout|uiMode|smallestScreenSize|assetsPaths';
  const evaluate = async activities => (await config.mods.android.manifest({
    ...config, modRequest: {}, modResults: { manifest: { $: {}, application: [{ activity: activities }] } },
  })).modResults.manifest.application[0].activity;
  for (const [before, expected] of [
    [original, original + '|fontScale'],
    ['uiMode|fontScale|keyboard', 'uiMode|fontScale|keyboard'],
    [undefined, 'fontScale'],
  ]) {
    const activities = [
      { $: { 'android:name': '.ShortcutActivity', 'android:exported': 'true' } },
      { $: { 'android:name': '.MainActivity', 'android:launchMode': 'singleTask',
        'android:windowSoftInputMode': 'adjustResize', ...(before && { [key]: before }) } },
      { $: { 'android:name': 'sample.provider.Activity', [key]: 'orientation' } },
    ];
    const desired = structuredClone(activities);
    desired[1].$[key] = expected;
    const updated = await evaluate(activities);
    assert.deepEqual(updated, desired);
    assert.deepEqual(await evaluate(updated), desired);
  }
  await assert.rejects(evaluate([{ $: { 'android:name': '.ShortcutActivity' } }]), /MainActivity/);
});

test('Android updates the active surface and DeviceInfo together on a live font resize', async () => {
  const config = require('./plugins/withAndroidBundle.cjs')({});
  const generate = async (contents, language = 'kt') => (await config.mods.android.mainActivity({
    ...config, modRequest: {}, modResults: { language, contents },
  })).modResults.contents;
  const template = [
    'class MainActivity : ReactActivity() {',
    '  override fun onCreate(savedInstanceState: Bundle?) {',
    '    super.onCreate(null)',
    '  }',
    '}',
  ].join('\n');
  const { protectRecents } = require('./plugins/withRecentsPrivacy.cjs');
  for (const input of [template, protectRecents(template)]) {
    const generated = await generate(input);
    assert.equal(await generate(generated), generated);
    assert.equal(generated.match(/override fun onConfigurationChanged\(/g)?.length, 1);
    assert.match(generated, /super\.onCreate\(null\)[\s\S]*minteaFontScale = resources\.configuration\.fontScale/);
    assert.match(generated, /super\.onConfigurationChanged\(newConfig\)[\s\S]*newConfig\.fontScale == minteaFontScale[\s\S]*minteaFontScale = newConfig\.fontScale/);
    assert.match(generated, /reactRootView\?\.requestLayout\(\)/);
    assert.match(generated, /currentActivity !== this[\s\S]*LifecycleState\.RESUMED[\s\S]*hasActiveReactInstance\(\)/);
    assert.match(generated, /context\.getNativeModule\("DeviceInfo"\)[\s\S]*LifecycleEventListener\s+deviceInfo\?\.onHostResume\(\)/);
    assert.equal(generated.match(/onHostResume\(/g)?.length, 1);
    assert.doesNotMatch(generated, /recreate\(|emitDeviceEvent\(|\.reload\(|onHostPause\(/);
    assert.equal(protectRecents(protectRecents(generated)), protectRecents(generated));
  }
  await assert.rejects(generate(template, 'java'), /Kotlin/);
  await assert.rejects(generate(template.replace('super.onCreate(null)', 'init()')), /onCreate/);
  await assert.rejects(generate(template.replace('}', '}\n  override fun onConfigurationChanged(config: Configuration) {}')), /configuration/i);
});

test('Android manifest keeps camera hardware optional without changing permissions or unrelated features', async () => {
  const withAndroidBundle = require('./plugins/withAndroidBundle.cjs');
  const config = withAndroidBundle({});
  const names = ['android.hardware.camera', 'android.hardware.camera.autofocus', 'android.hardware.camera.any'];
  const declaration = (name, required) => ({ $: { 'android:name': name, 'android:required': required } });
  const unrelated = declaration('android.hardware.usb.host', 'true');
  const permissions = [{ $: { 'android:name': 'android.permission.CAMERA' } }];
  const expectedPermissions = structuredClone(permissions);
  const evaluate = (manifest) => config.mods.android.manifest({
    ...config, modRequest: {}, modResults: {
      manifest: { application: [{ activity: [{ $: { 'android:name': '.MainActivity' } }] }], ...manifest },
    },
  });
  const expected = names.map((name) => ({ $: { 'android:name': name, 'android:required': 'false', 'tools:node': 'replace' } }));

  const empty = (await evaluate({ $: {} })).modResults.manifest;
  assert.deepEqual(empty['uses-feature'], expected);
  assert.equal(empty['uses-permission'], undefined);

  const existing = {
    $: { 'xmlns:android': 'http://schemas.android.com/apk/res/android' },
    'uses-feature': [declaration(names[0], 'true'), declaration(names[0], 'false'), declaration(names[1], 'true'), unrelated],
    'uses-permission': permissions,
  };
  const result = (await evaluate(existing)).modResults.manifest;
  assert.equal(result.$['xmlns:tools'], 'http://schemas.android.com/tools');
  assert.deepEqual(result['uses-feature'], [unrelated, ...expected]);
  assert.deepEqual(result['uses-permission'], expectedPermissions);
  assert.deepEqual((await evaluate(result)).modResults.manifest['uses-feature'], [unrelated, ...expected]);
});

test('Android store push requires a readable Firebase file with the Mintea package and matching project', async (t) => {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-firebase-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'google-services.json');
  const push = { EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true', EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: projectId };
  const store = { ...push, MINTEA_STORE_BUILD: '1', EAS_BUILD_PLATFORM: 'android' };
  const withFile = { ...store, MINTEA_PUSH_GOOGLE_SERVICES_FILE: path };
  assert.throws(() => config(store), /MINTEA_PUSH_GOOGLE_SERVICES_FILE/);
  assert.throws(() => config(withFile), /MINTEA_PUSH_GOOGLE_SERVICES_FILE/);
  assert.doesNotThrow(() => config({ ...store, EAS_BUILD_PLATFORM: 'ios' }));
  assert.doesNotThrow(() => config({ ...push, EAS_BUILD_PLATFORM: 'android' }));
  assert.doesNotThrow(() => config({ ...store, EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'false' }));

  const packageName = expo.android.package;
  const senderId = '123456789012';
  const validClient = {
    client_info: { android_client_info: { package_name: packageName }, mobilesdk_app_id: `1:${senderId}:android:0123456789abcdef` },
    api_key: [{ current_key: 'AIza' + '0'.repeat(35) }],
  };
  const firebase = { project_info: { project_number: senderId, project_id: 'mintea-test' }, client: [validClient] };
  for (const input of [
    '{invalid',
    JSON.stringify({ ...firebase, client: [{ ...validClient, client_info: { ...validClient.client_info,
      android_client_info: { package_name: 'com.example.other' } } }] }),
    JSON.stringify({ ...firebase, project_info: { ...firebase.project_info, project_number: '777777777777' } }),
    JSON.stringify({ ...firebase, client: [validClient, validClient] }),
    JSON.stringify({ ...firebase, client: [{ ...validClient, api_key: [] }] }),
  ]) {
    writeFileSync(path, input);
    assert.throws(() => config(withFile), /MINTEA_PUSH_GOOGLE_SERVICES_FILE/);
  }
  writeFileSync(path, JSON.stringify(firebase));
  assert.equal(config(withFile).android.googleServicesFile, path);

  const pluginPath = new URL('./plugins/withAndroidBundle.cjs', file);
  const evaluatePlugin = new Function('process', 'module', 'require', readFileSync(pluginPath, 'utf8'));
  const module = {};
  evaluatePlugin({ env: { ...push, MINTEA_STORE_BUILD: '1' } }, module, createRequire(pluginPath));
  const generate = async (appConfig) => {
    const checked = module.exports(appConfig);
    return checked.mods.android.appBuildGradle({ ...checked,
      modRequest: { projectRoot: appRoot }, modResults: { language: 'groovy', contents: '' } });
  };
  await assert.rejects(generate(config({ ...push, MINTEA_STORE_BUILD: '1' })), /MINTEA_PUSH_GOOGLE_SERVICES_FILE/);
  await assert.doesNotReject(generate(config(withFile)));
});
