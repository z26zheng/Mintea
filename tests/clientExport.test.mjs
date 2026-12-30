import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { checkClientExport, checkProductionClientTarget, checkWebStyles } from '../scripts/check-client-export.mjs';
import { copyPublicVerifier, reviewedIdentity } from './publicIdentityFixture.mjs';
import { styleLink, utilities, writeWebStyles } from './webStylesFixture.mjs';

const local = { EXPO_PUBLIC_SUPABASE_URL: 'http://127.0.0.1:54321', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture-key-one' };
const hosted = { EXPO_PUBLIC_SUPABASE_URL: 'https://example.test', EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_fixture-key-two' };
const { projectRef } = JSON.parse(readFileSync(new URL('../scripts/production-supabase.json', import.meta.url), 'utf8'));
const production = {
  EXPO_PUBLIC_SUPABASE_URL: `https://${projectRef}.supabase.co`,
  EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_production-fixture-key',
};
const storeContact = {
  EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'Mintea Fixtüré Company',
  EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'support@example.test',
};
const storeSite = { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://budget.example.com' };
const storePublicConfig = { ...storeContact, ...storeSite };
const require = createRequire(import.meta.url);

function fixturePublicClient() {
  const file = new URL('../scripts/public-client.cjs', import.meta.url);
  const load = createRequire(file);
  const module = {};
  new Function('module', 'require', readFileSync(file, 'utf8'))(module, (path) =>
    path === './production-identity.json' ? reviewedIdentity(storePublicConfig) : load(path));
  return module.exports;
}

const reviewedPublicClient = fixturePublicClient();

function cacheVersion(env, root = '.') {
  const source = readFileSync(new URL('../apps/mintea/metro.config.js', import.meta.url), 'utf8');
  const config = {};
  const load = (lib) => {
    if (lib === '../../scripts/public-client.cjs') return reviewedPublicClient;
    if (lib === 'expo/metro-config') return { getDefaultConfig: () => ({ cacheVersion: '1.0' }) };
    if (lib === 'nativewind/metro') return { withNativeWind: (cfg) => cfg };
    return require(lib);
  };
  new Function('process', 'module', 'require', '__dirname', source)({ env }, config, load, root);
  return config.exports.cacheVersion;
}

test('a cached Expo transform cannot silently reuse different public build settings', () => {
  const version = cacheVersion(local);
  assert.equal(cacheVersion({ ...local, SERVER_ONLY: 'does not affect client' }), version);
  assert.equal(cacheVersion(Object.fromEntries(Object.entries(local).reverse())), version);
  assert.doesNotMatch(version, /fixture-key|127\.0\.0\.1/);
  for (const different of [
    {}, hosted, { ...local, EXPO_PUBLIC_SUPABASE_URL: hosted.EXPO_PUBLIC_SUPABASE_URL },
    { ...local, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_rotated' },
    { ...local, EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true' }, { ...local, EXPO_NO_CLIENT_ENV_VARS: '1' },
    { ...local, EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'Fixture Company' },
    { ...local, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'help@example.test' },
    { ...local, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false' },
  ]) assert.notEqual(cacheVersion(different), version);
});

test('the web Google switch rejects typos before generating a client', () => {
  for (const value of [undefined, '', 'true', 'false']) {
    assert.doesNotThrow(() => cacheVersion({ ...local, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: value }));
    assert.doesNotThrow(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: value }));
  }
  for (const value of ['False', '0', ' false ', 'disabled']) {
    const flag = { EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: value };
    assert.throws(() => cacheVersion(flag), /MINTEA_WEB_GOOGLE_SIGN_IN to true or false/);
    assert.throws(() => checkProductionClientTarget({ ...production, ...flag }), /MINTEA_WEB_GOOGLE_SIGN_IN to true or false/);
  }
});

test('Connect discovery invalidates Metro transforms and does not require a store key', () => {
  const flag = 'EXPO_PUBLIC_MINTEA_CONNECT';
  assert.notEqual(cacheVersion({ ...local, [flag]: 'false' }), cacheVersion({ ...local, [flag]: 'true' }));
  assert.doesNotThrow(() => checkProductionClientTarget({ ...production, [flag]: 'true' }));
  for (const value of ['TRUE', '1', ' true ']) {
    assert.throws(() => cacheVersion({ ...local, [flag]: value }), /MINTEA_CONNECT to true or false/);
  }
});

test('NativeWind transforms are reusable only within the same checkout and public environment', () => {
  const first = '/work/checkout-one/apps/mintea';
  const second = '/work/checkout-two/apps/mintea';
  const initial = cacheVersion(local, first);
  assert.equal(initial, cacheVersion({ ...local }, first));
  assert.notEqual(initial, cacheVersion(local, second));
  assert.notEqual(initial, cacheVersion(hosted, first));
  assert.doesNotMatch(initial, /checkout-|fixture-key|127\.0\.0\.1/);
});

test('Sandbox bank returns are opt-in for a configured HTTPS site outside production releases', () => {
  const optIn = { EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH: 'true' };
  const site = { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://sandbox.example.com' };
  const configured = { ...hosted, ...site, ...optIn };
  assert.doesNotThrow(() => cacheVersion(configured));
  assert.notEqual(cacheVersion(configured), cacheVersion({ ...hosted, ...site }));
  assert.throws(() => cacheVersion({ ...hosted, ...optIn }), /explicit HTTPS website/);
  assert.throws(() => cacheVersion({ ...site, ...optIn }), /configured client/);
  assert.throws(() => cacheVersion({ ...hosted, EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH: '1' }), /true or false/);
  assert.throws(() => cacheVersion({ ...configured, VERCEL_ENV: 'production' }), /Disable Plaid Sandbox/);
  const release = { ...production, ...storeContact, ...site, ...optIn };
  assert.throws(() => checkProductionClientTarget(release), /Disable Plaid Sandbox/);
  assert.throws(() => cacheVersion({ ...release, MINTEA_STORE_BUILD: '1' }), /Disable Plaid Sandbox/);
  assert.doesNotThrow(() => checkProductionClientTarget({ ...release, EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH: 'false' }));
});

test('Android prebuild always delegates embedded bundle validation to Metro after an environment change', async () => {
  const { expo } = require('../apps/mintea/app.json');
  assert.ok(expo.plugins.includes('./plugins/withAndroidBundle.cjs'));
  const config = require('../apps/mintea/plugins/withAndroidBundle.cjs')({});
  const generate = async (contents, language = 'groovy') => (await config.mods.android.appBuildGradle({
    ...config, modRequest: {}, modResults: { language, contents },
  })).modResults.contents;
  const existing = 'apply plugin: "com.facebook.react"\n';
  const result = await generate(existing);
  assert.equal(result.startsWith(existing), true);
  assert.match(result, /tasks\.withType\(com\.facebook\.react\.tasks\.BundleHermesCTask\)\.configureEach \{\s+outputs\.upToDateWhen \{ false \}/);
  assert.equal(await generate(result), result);
  assert.doesNotMatch(result, /EXPO_PUBLIC_/);
  assert.match(result, /preReleaseBuild.*dependsOn\(verifyStoreSigning\)/);
  assert.match(result, /signing\.name == 'debug'/);
  await assert.rejects(generate(existing, 'kotlin'), /bundle check/);
});

test('Android keeps the Commons IO update scoped to existing application consumers', async () => {
  const config = require('../apps/mintea/plugins/withAndroidBundle.cjs')({});
  const generate = async (contents) => (await config.mods.android.appBuildGradle({
    ...config, modRequest: {}, modResults: { language: 'groovy', contents },
  })).modResults.contents;
  const template = 'apply plugin: "com.android.application"\ndependencies { implementation project(":expo") }\n';
  const result = await generate(template);
  assert.ok(result.startsWith(template));
  assert.match(result, /dependencies\s*\{\s*constraints\s*\{\s*implementation\('commons-io:commons-io:2\.22\.0'\)/);
  assert.equal(result.match(/commons-io:commons-io:/g)?.length, 1);
  assert.doesNotMatch(result, /\b(?:force|strictly|allprojects|subprojects|resolutionStrategy)\b/);
  assert.equal(await generate(result), result);
});

test('only the production EAS profile requires the production Supabase target at Metro startup', () => {
  const store = (env) => cacheVersion({ ...env, EAS_BUILD_PROFILE: 'production' });
  assert.throws(() => store({}), /both public client values for production/);
  assert.throws(() => store({ EXPO_PUBLIC_SUPABASE_URL: production.EXPO_PUBLIC_SUPABASE_URL }), /both public client values for production/);
  for (const url of [local.EXPO_PUBLIC_SUPABASE_URL, hosted.EXPO_PUBLIC_SUPABASE_URL,
    production.EXPO_PUBLIC_SUPABASE_URL.replace('https:', 'http:'), `${production.EXPO_PUBLIC_SUPABASE_URL}/auth/v1`]) {
    assert.throws(() => store({ ...production, EXPO_PUBLIC_SUPABASE_URL: url }), /HTTPS root/);
  }
  for (const disabled of ['1', 'TRUE']) {
    assert.throws(() => store({ ...production, EXPO_NO_CLIENT_ENV_VARS: disabled }), /Enable Expo public client values/);
  }
  assert.doesNotThrow(() => store({ ...production, ...storePublicConfig }));
  assert.doesNotThrow(() => store({ ...production, ...storePublicConfig, EXPO_NO_CLIENT_ENV_VARS: 'false' }));
  assert.doesNotThrow(() => cacheVersion({ EXPO_NO_CLIENT_ENV_VARS: '1' }));
  for (const profile of ['development', 'preview', 'simulator']) {
    const build = (env) => cacheVersion({ ...env, EAS_BUILD_PROFILE: profile });
    for (const env of [{}, local, hosted]) assert.doesNotThrow(() => build(env));
  }
});

test('the explicit store marker protects bundling even without an EAS profile', () => {
  assert.throws(() => cacheVersion({ MINTEA_STORE_BUILD: '1', ...local }), /production client URL/);
  assert.throws(() => cacheVersion({ MINTEA_STORE_BUILD: '1', ...production, EXPO_NO_CLIENT_ENV_VARS: 'true' }),
    /Enable Expo public client values/);
  assert.throws(() => cacheVersion({ MINTEA_STORE_BUILD: '1', ...production, ...storeContact }), /EXPO_PUBLIC_MINTEA_SITE_URL/);
  assert.doesNotThrow(() => cacheVersion({ MINTEA_STORE_BUILD: '1', ...production, ...storePublicConfig }));
});

test('iOS and Android store bundling requires the approved site, publisher and support mailbox', () => {
  for (const EAS_BUILD_PLATFORM of ['android', 'ios']) {
    const store = { ...production, ...storeSite, EAS_BUILD_PROFILE: 'production', EAS_BUILD_PLATFORM };
    assert.throws(() => cacheVersion(store), /publisher name and support email/);
    assert.throws(() => cacheVersion({ ...store, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: storeContact.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL }),
      /publisher name and support email/);
    assert.throws(() => cacheVersion({ ...store, EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: storeContact.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME }),
      /publisher name and support email/);
    assert.throws(() => cacheVersion({ ...store, ...storeContact, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'support@example.test?subject=example' }),
      /publisher name and support email/);
    assert.throws(() => cacheVersion({ ...store, ...storeContact, EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: 'contact@example.test' }),
      /publisher name and support email/);
    assert.throws(() => cacheVersion({ ...store, ...storeContact, EXPO_PUBLIC_MINTEA_SITE_URL: '' }),
      /approved custom HTTPS site origin/);
    assert.doesNotThrow(() => cacheVersion({ ...store, ...storeContact }));
  }
  assert.doesNotThrow(() => cacheVersion({ ...production, EAS_BUILD_PLATFORM: 'ios' }));
  assert.doesNotThrow(() => cacheVersion({ ...production, EAS_BUILD_PLATFORM: 'web' }));
});

test('the store-target preflight validates the explicit site and contact with type stripping disabled', (t) => {
  const root = mkdtempSync(join(tmpdir(), 'mintea-store-target-'));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const script = copyPublicVerifier(root, storePublicConfig);
  const check = (env) => spawnSync(process.execPath, ['--no-experimental-strip-types', script, 'store-target'], { encoding: 'utf8', env });
  const env = { ...production, ...storePublicConfig };
  const valid = check(env);
  assert.equal(valid.status, 0, valid.stderr);
  assert.equal(check({ ...env, EXPO_PUBLIC_MINTEA_SITE_URL: env.EXPO_PUBLIC_MINTEA_SITE_URL + '/' }).status, 0);
  for (const value of Object.values(env)) assert.ok(!(valid.stderr + valid.stdout).includes(value));
  const rejectedAddress = 'support@example.test?subject=private-fixture';
  const rejected = check({ ...env, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: rejectedAddress });
  assert.equal(rejected.status, 1);
  assert.match(rejected.stderr, /publisher name and support email/);
  assert.ok(!(rejected.stderr + rejected.stdout).includes(rejectedAddress));
  assert.equal(check({ ...production, ...storeContact }).status, 1);
  for (const site of ['https://mintea-seven.vercel.app/', 'http://budget.example.com',
    'https://budget.example.com:443', 'https://budget.example.com/private-fixture', 'https://budget.example.com//']) {
    const result = check({ ...env, EXPO_PUBLIC_MINTEA_SITE_URL: site });
    assert.equal(result.status, 1);
    assert.match(result.stderr, /EXPO_PUBLIC_MINTEA_SITE_URL/);
    assert.ok(!(result.stderr + result.stdout).includes(site));
  }
});

test('the approved identity is exact and every store entry point requires it', () => {
  const env = { ...production, ...storePublicConfig };
  const check = reviewedPublicClient.checkProductionClientTarget;
  assert.equal(reviewedPublicClient.checkReleaseIdentity(env).origin, storeSite.EXPO_PUBLIC_MINTEA_SITE_URL);
  assert.doesNotThrow(() => check(env, { store: true }));
  for (const [name, value] of [
    ['EXPO_PUBLIC_MINTEA_PUBLISHER_NAME', storeContact.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME.toUpperCase()],
    ['EXPO_PUBLIC_MINTEA_PUBLISHER_NAME', storeContact.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME + ' '],
    ['EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL', 'different@example.test'],
    ['EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL', storeContact.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL + ' '],
    ['EXPO_PUBLIC_MINTEA_SITE_URL', 'https://other.example.com'],
    ['EXPO_PUBLIC_MINTEA_SITE_URL', storeSite.EXPO_PUBLIC_MINTEA_SITE_URL.toUpperCase()],
  ]) {
    const changed = { ...env, [name]: value };
    const rejected = (error) => /approved Mintea release identity/.test(error.message) && !error.message.includes(value);
    assert.throws(() => check(changed, { store: true }), rejected);
    assert.throws(() => check({ ...changed, MINTEA_STORE_BUILD: '1' }, { store: false }), rejected);
    assert.throws(() => cacheVersion({ ...changed, EAS_BUILD_PROFILE: 'production' }), rejected);
  }
});

test('the production Metro configuration loads with type stripping disabled', () => {
  const cwd = fileURLToPath(new URL('../apps/mintea/', import.meta.url));
  const fixture = `
    const Module = require('node:module');
    const load = Module._load;
    const clientModule = require.resolve('../../scripts/public-client.cjs');
    Module._load = function(request, parent, isMain) {
      if (request === './production-identity.json' && parent?.filename === clientModule) {
        return ${JSON.stringify(reviewedIdentity(storePublicConfig))};
      }
      return load.call(this, request, parent, isMain);
    };
    require('./metro.config.js');
  `;
  const result = spawnSync(process.execPath, ['--no-experimental-strip-types', '-e', fixture], {
    cwd, encoding: 'utf8', env: { ...production, ...storePublicConfig, EAS_BUILD_PROFILE: 'production' },
  });
  assert.equal(result.status, 0, result.stderr);
});

test('production builds use remote store signing and remote per-platform build counters', () => {
  const { cli, build } = require('../apps/mintea/eas.json');
  const store = build.production;
  assert.equal(cli.appVersionSource, 'remote');
  assert.equal(store.env.MINTEA_STORE_BUILD, '1');
  assert.equal(store.distribution, 'store');
  assert.equal(store.channel, 'production');
  assert.equal(store.environment, 'production');
  assert.equal(store.credentialsSource, 'remote');
  assert.equal(store.developmentClient, false);
  assert.deepEqual(store.android, { buildType: 'app-bundle', autoIncrement: 'versionCode' });
  assert.deepEqual(store.ios, { simulator: false, buildConfiguration: 'Release', autoIncrement: 'buildNumber' });
  assert.equal(build.preview.distribution, 'internal');
  assert.equal(build.simulator.ios.simulator, true);
});

const { expo } = require('../apps/mintea/app.json');
function evaluateExpoConfig(env, config = expo) {
  const file = new URL('../apps/mintea/app.config.js', import.meta.url);
  const source = readFileSync(file, 'utf8');
  const module = {};
  new Function('process', 'module', 'require', source)({ env }, module, createRequire(file));
  return module.exports({ config });
}

test('the iOS Plaid opt-in generates one Associated Domain and a public callback URI', () => {
  const teamId = 'AB12CD34EF';
  const origin = 'https://mintea.example.com';
  const env = { MINTEA_PLAID_IOS_TEAM_ID: teamId, EXPO_PUBLIC_MINTEA_SITE_URL: `${origin}/` };
  const { configuredPlaidIosLink, PLAID_IOS_CALLBACK_PATH } = require('../scripts/plaid-ios-link.cjs');
  assert.equal(PLAID_IOS_CALLBACK_PATH, '/link/ios');
  assert.equal(configuredPlaidIosLink({ EXPO_PUBLIC_MINTEA_SITE_URL: origin }), null);
  assert.deepEqual(configuredPlaidIosLink(env), {
    teamId,
    origin,
    associatedDomain: 'applinks:mintea.example.com',
    redirectUri: `${origin}/link/ios`,
  });

  const configured = evaluateExpoConfig(env);
  assert.deepEqual(configured.ios.associatedDomains, ['applinks:mintea.example.com']);
  assert.equal(configured.ios.bundleIdentifier, expo.ios.bundleIdentifier);
  assert.equal(configured.extra.plaidIosLink, `${origin}/link/ios`);
  assert.deepEqual(configured.android, expo.android);
  assert.equal(configured.scheme, expo.scheme);
  assert.equal(JSON.stringify(configured).includes(teamId), false);
  assert.deepEqual(evaluateExpoConfig({ ...env, MINTEA_PLAID_IOS_TEAM_ID: '' }), expo);
  assert.deepEqual(evaluateExpoConfig({ EXPO_PUBLIC_MINTEA_SITE_URL: origin }), expo);

  const embedded = { ...expo, extra: { ...expo.extra, plaidIosLink: `${origin}/link/ios` } };
  assert.throws(() => evaluateExpoConfig({}, embedded), /embedded iOS Plaid callback.*Associated Domain/);
  assert.deepEqual(evaluateExpoConfig(env, embedded), configured);
  assert.throws(() => evaluateExpoConfig(env, {
    ...embedded, extra: { ...embedded.extra, plaidIosLink: 'https://other.example.com/link/ios' },
  }), /embedded iOS Plaid callback.*Associated Domain/);

  for (const value of ['ab12cd34ef', 'AB12CD34E', `${teamId}\n`, ` ${teamId}`]) {
    assert.throws(() => evaluateExpoConfig({ ...env, MINTEA_PLAID_IOS_TEAM_ID: value }),
      (error) => /MINTEA_PLAID_IOS_TEAM_ID/.test(error.message) && !error.message.includes(value));
  }
  for (const value of [undefined, '', 'https://mintea-seven.vercel.app/', 'http://mintea.example.com',
    'https://mintea.example.com:443', 'https://mintea.example.com/link/ios', 'https://mintea.example.com?q=hidden']) {
    assert.throws(() => evaluateExpoConfig({ ...env, EXPO_PUBLIC_MINTEA_SITE_URL: value }),
      /approved custom HTTPS origin/);
  }
});

test('store iOS configuration closes local ATS exceptions and selects production push only if enabled', () => {
  const evaluate = evaluateExpoConfig;
  assert.deepEqual(evaluate({}), expo);
  const store = evaluate({ MINTEA_STORE_BUILD: '1' });
  assert.deepEqual(store.ios.infoPlist.NSAppTransportSecurity, {
    NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false,
  });
  assert.equal(store.plugins.some((plugin) => plugin[0] === 'expo-notifications'), false);
  assert.throws(() => evaluate({ MINTEA_STORE_BUILD: '1', EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true' }), /EAS project/);
  const push = evaluate({ MINTEA_STORE_BUILD: '1', EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true',
    EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: '00000000-0000-0000-0000-000000000001' });
  assert.equal(push.plugins.find((plugin) => plugin[0] === 'expo-notifications')[1].mode, 'production');
});

test('native provider build switches default off and require the configured HTTPS project and callback scheme', () => {
  const android = { EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN: 'true' };
  const ios = { EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN: 'true' };
  assert.equal(evaluateExpoConfig(hosted).extra?.nativeSignIn, undefined);
  assert.deepEqual(evaluateExpoConfig({ ...hosted, ...android }).extra.nativeSignIn,
    { androidGoogle: true, iosGoogleAndApple: false });
  assert.deepEqual(evaluateExpoConfig({ ...production, ...ios, EAS_BUILD_PROFILE: 'preview', EAS_BUILD_PLATFORM: 'ios' }).extra.nativeSignIn,
    { androidGoogle: false, iosGoogleAndApple: true });
  assert.throws(() => evaluateExpoConfig(ios), /configured HTTPS/);
  assert.throws(() => evaluateExpoConfig({ ...local, ...android }), /configured HTTPS/);
  assert.throws(() => evaluateExpoConfig({ ...hosted, ...ios }, { ...expo, scheme: 'other' }), /callback scheme/);
  assert.throws(() => evaluateExpoConfig({ ...hosted, EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN: '1' }), /true or false/);
});

test('store exports reject the iOS provider switch even when Expo has no iOS platform marker', () => {
  const social = { EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN: 'true' };
  const embedded = { ...expo, extra: { ...expo.extra, nativeSignIn: { iosGoogleAndApple: true } } };
  for (const marker of [{ MINTEA_STORE_BUILD: '1' }, { EAS_BUILD_PROFILE: 'production' }]) {
    for (const platform of [{}, { EAS_BUILD_PLATFORM: 'ios' }, { EAS_BUILD_PLATFORM: 'android' }]) {
      const store = { ...production, ...storePublicConfig, ...marker, ...platform };
      assert.throws(() => evaluateExpoConfig({ ...store, ...social }), /Apple token revocation/);
      assert.throws(() => cacheVersion({ ...store, ...social }), /Apple token revocation/);
      assert.throws(() => evaluateExpoConfig(store, embedded), /Apple token revocation/);
      assert.doesNotThrow(() => cacheVersion({ ...store, EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN: 'false' }));
    }
  }
});

test('production config can be evaluated before EAS sets a platform, including with Android Google enabled', () => {
  const store = { ...production, ...storePublicConfig, EAS_BUILD_PROFILE: 'production', MINTEA_STORE_BUILD: '1' };
  assert.equal(evaluateExpoConfig(store).extra?.nativeSignIn, undefined);
  for (const platform of [{}, { EAS_BUILD_PLATFORM: 'android' }]) {
    const android = { ...store, ...platform, EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN: 'true' };
    assert.deepEqual(evaluateExpoConfig(android).extra.nativeSignIn, { androidGoogle: true, iosGoogleAndApple: false });
    assert.doesNotThrow(() => cacheVersion(android));
  }
});

test('iOS store prebuild checks provider policy even without an EAS platform marker', () => {
  const env = { MINTEA_STORE_BUILD: '1', EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN: 'true' };
  const source = readFileSync(new URL('../apps/mintea/plugins/withIosStoreSigning.cjs', import.meta.url), 'utf8');
  const module = {};
  const load = (name) => name === 'expo/config-plugins'
    ? { withXcodeProject: (config, mod) => mod(config) }
    : require('../scripts/public-client.cjs');
  new Function('process', 'module', 'require', source)({ env }, module, load);
  assert.throws(() => module.exports({}), /Apple token revocation/);
});

test('web export requires linked, compiled layout utilities even when a stale stylesheet exists', (t) => {
  const folder = mkdtempSync(join(tmpdir(), 'mintea-style-'));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  writeWebStyles(folder);
  const target = join(folder, '_expo/static/css/global.css');
  const brokenLink = styleLink.replace('web-fixture', 'global');
  const check = (markup) => {
    writeFileSync(join(folder, 'index.html'), '<head>' + markup + '</head>');
    return checkWebStyles(folder);
  };
  assert.doesNotThrow(() => check(styleLink));
  for (const rel of [' stylesheet ', '\tStyleSheet\n', 'preload stylesheet']) {
    assert.doesNotThrow(() => check(styleLink.replace('stylesheet', rel)));
  }
  for (const media of ['screen', ' ALL ', 'print, screen', '', ' ', '\t\n']) {
    assert.doesNotThrow(() => check(styleLink.replace('<link ', '<link media="' + media + '" ')));
  }
  assert.throws(() => check(styleLink + brokenLink), /missing a linked stylesheet/);
  for (const css of ['@tailwind base; @tailwind components; @tailwind utilities;',
    '/*' + utilities + '*/.flex-row{flex-direction:row}', utilities.replace('align-items:center', 'align-items:start')]) {
    writeFileSync(target, css);
    assert.throws(() => check(brokenLink), /missing compiled Mintea styles/);
  }
  writeFileSync(target, '@tailwind utilities;');
  assert.throws(() => check(styleLink + brokenLink), /missing compiled Mintea styles/);
  for (const markup of ['', '<!--' + styleLink + '-->', '<script>' + styleLink + '</script>',
    '<noscript>' + styleLink + '</noscript>', '<template>' + styleLink + '</template>',
    styleLink.replace('stylesheet', 'alternate stylesheet'),
    styleLink.replace('stylesheet', 'preload'), styleLink.replace('<link ', '<link disabled '),
    styleLink.replace('<link ', '<link media="print" '), styleLink.replace('<link ', '<link MEDIA=print '),
    styleLink.replace('<link ', "<link media='screen and (min-width: 800px)' "),
    styleLink.replace('<link ', '<link title=" media=screen " media="not screen" '),
    styleLink.replace('href=', 'data-href='), styleLink.replace('/css/', '/css/../css/')]) {
    assert.throws(() => check(markup), /missing compiled Mintea styles/);
  }
});

test('the export check inspects referenced web and Hermes entries, ignoring stale neighbor files', () => {
  const folder = mkdtempSync(join(tmpdir(), 'mintea-bundles-'));
  const contents = (env) => Buffer.from(Object.values(env).join('\0'));
  try {
    for (const platform of ['ios', 'android', 'web']) {
      const dir = `_expo/static/js/${platform}`;
      mkdirSync(join(folder, dir), { recursive: true });
      const ext = platform === 'web' ? 'js' : 'hbc';
      const entry = `${dir}/entry-d15ea5e.${ext}`;
      writeFileSync(join(folder, entry), contents(hosted));
      writeFileSync(join(folder, dir, `old.${ext}`), contents(local));
      if (platform === 'web') {
        writeFileSync(join(folder, 'index.html'), writeWebStyles(folder) + `<script src="/${entry}" defer></script>`);
      } else {
        writeFileSync(join(folder, 'metadata.json'), JSON.stringify({ fileMetadata: { [platform]: { bundle: entry } } }));
      }
      checkClientExport(platform, folder, hosted);
      assert.throws(() => checkClientExport(platform, folder, local), /expected public client/);
      assert.throws(() => checkClientExport(platform, folder, {}), /both public/);
      assert.throws(() => checkClientExport(platform, folder, { ...hosted, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_publishable_rotated' }),
        (error) => !/rotated|fixture-key|example\.test/.test(error.message));
      if (platform !== 'web') {
        const keyName = platform === 'ios' ? 'EXPO_PUBLIC_REVENUECAT_IOS_KEY' : 'EXPO_PUBLIC_REVENUECAT_ANDROID_KEY';
        const key = platform === 'ios' ? 'appl_mintea_fixture' : 'goog_mintea_fixture';
        const discovery = { ...hosted, EXPO_PUBLIC_MINTEA_CONNECT: 'true' };
        checkClientExport(platform, folder, discovery);
        const billing = { ...discovery, [keyName]: key };
        assert.throws(() => checkClientExport(platform, folder, billing), /missing the configured RevenueCat/);
        writeFileSync(join(folder, entry), contents(billing));
        checkClientExport(platform, folder, billing);
        assert.throws(() => checkClientExport(platform, folder, { ...hosted, [keyName]: 'sk_fixture' }),
          error => error.message.includes(keyName) && !error.message.includes('sk_fixture'));
      }
    }
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});

test('the production target requires both client values and the deployed Supabase HTTPS root', () => {
  assert.doesNotThrow(() => checkProductionClientTarget(production));
  assert.doesNotThrow(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://budget.example.com/' }));
  assert.doesNotThrow(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea-seven.vercel.app' }));
  const badSite = 'https://budget.example.com/private-fixture';
  assert.throws(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_MINTEA_SITE_URL: badSite }),
    (error) => /EXPO_PUBLIC_MINTEA_SITE_URL/.test(error.message) && !error.message.includes(badSite));
  assert.doesNotThrow(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_SUPABASE_URL: `${production.EXPO_PUBLIC_SUPABASE_URL}/` }));
  for (const key of ['', '   ', ' production-fixture-key']) {
    assert.throws(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_SUPABASE_ANON_KEY: key }), /both public client values/);
  }
  for (const url of [local.EXPO_PUBLIC_SUPABASE_URL, hosted.EXPO_PUBLIC_SUPABASE_URL,
    `http://${projectRef}.supabase.co`, `${production.EXPO_PUBLIC_SUPABASE_URL}/auth/v1`,
    `${production.EXPO_PUBLIC_SUPABASE_URL}.example.test`]) {
    assert.throws(() => checkProductionClientTarget({ ...production, EXPO_PUBLIC_SUPABASE_URL: url }),
      (error) => /HTTPS root/.test(error.message) && !error.message.includes(url));
  }
});

test('the operator rehearsal requires the approved contact on the canonical production site', async (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-web-contact-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const env = { ...production, VERCEL_ENV: 'production', GITHUB_REPOSITORY: 'z26zheng/Mintea' };
  const canonical = { ...env, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://mintea-ai.app' };
  const approved = { ...canonical, ...storeContact, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false' };
  const { checkProductionWebSettings } = await import(pathToFileURL(copyPublicVerifier(cwd, approved)).href);
  assert.throws(() => checkProductionWebSettings(env), /approved Mintea domain/);
  assert.throws(() => checkProductionWebSettings(canonical), /valid public publisher name and support email/);
  assert.throws(() => checkProductionWebSettings({ ...approved, EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: '' }),
    /valid public publisher name and support email/);
  assert.throws(() => checkProductionWebSettings({ ...approved, EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'another@example.test' }),
    /approved Mintea release identity/);
  for (const value of [undefined, '', 'true']) {
    for (const mode of ['0', '1']) {
      assert.throws(() => checkProductionWebSettings({
        ...approved, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: value, MINTEA_STORE_BUILD: mode,
      }), /Verify recovery for existing Google accounts/);
    }
  }
  assert.doesNotThrow(() => checkProductionWebSettings(approved));
  assert.throws(() => checkProductionWebSettings({ ...approved, EXPO_PUBLIC_MINTEA_WEB_ORIGIN: 'http://127.0.0.1' }),
    /HTTPS DNS origin/);
  assert.throws(() => checkProductionWebSettings({ ...approved, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'sb_secret_fixture' }),
    /publishable key or the project’s legacy anon key/);
  for (const host of ['mintea-ai.app', 'mintea-seven.vercel.app']) {
    const deployment = { ...canonical, GITHUB_REPOSITORY: undefined, VERCEL_PROJECT_PRODUCTION_URL: host };
    assert.throws(() => checkProductionWebSettings(deployment), /valid public publisher name and support email/);
    assert.doesNotThrow(() => checkProductionWebSettings({ ...deployment, ...storeContact, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false' }));
  }
  const independent = { ...production, ...storeSite, VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'budget.example.com' };
  assert.doesNotThrow(() => checkProductionWebSettings(independent));
});

test('the production command rejects a demo, stale or wrong-target Vercel artifact', () => {
  const output = mkdtempSync(join(tmpdir(), 'mintea-vercel-'));
  try {
    const artifact = join(output, '.vercel', 'output', 'static');
    const folder = '_expo/static/js/web';
    const entry = `${folder}/entry.js`;
    const script = fileURLToPath(new URL('../scripts/check-client-export.mjs', import.meta.url));
    const check = (env = production) => spawnSync(process.execPath, [script, 'production-web', artifact], {
      // This synthetic artifact contains only the two Supabase settings.
      // A configured developer shell can also have site and store metadata.
      encoding: 'utf8', env,
    });
    const writeEntry = (name, env) => writeFileSync(join(artifact, name),
      `const url = ${JSON.stringify(env.EXPO_PUBLIC_SUPABASE_URL)}, key = ${JSON.stringify(env.EXPO_PUBLIC_SUPABASE_ANON_KEY)};`);
    mkdirSync(join(artifact, folder), { recursive: true });
    writeFileSync(join(artifact, 'index.html'), writeWebStyles(artifact) + `<script src="/${entry}" defer></script>`);
    writeEntry(`${folder}/old.js`, production);
    writeEntry(entry, {});
    assert.equal(check().status, 1);
    writeEntry(entry, hosted);
    assert.equal(check().status, 1);
    assert.equal(check(hosted).status, 1);
    writeEntry(entry, production);
    assert.equal(check().status, 0);
    assert.equal(check({ ...production, EXPO_PUBLIC_SUPABASE_ANON_KEY: 'wrong-fixture-key' }).status, 1);
    const result = check({ ...production, EXPO_PUBLIC_SUPABASE_URL: '' });
    assert.equal(result.status, 1);
    assert.doesNotMatch(result.stdout + result.stderr, /production-fixture-key/);
    assert.ok(!(result.stdout + result.stderr).includes(projectRef));
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
});

test('the outer Vercel verification uses only allowlisted production settings and rejects conflicting sources', (t) => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-vercel-public-env-'));
  t.after(() => rmSync(cwd, { recursive: true, force: true }));
  const artifact = join(cwd, '.vercel/output/static');
  const temporaryExport = join(cwd, 'dist');
  const entry = '_expo/static/js/web/entry.js';
  const file = join(cwd, '.vercel/.env.production.local');
  const injector = fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url));
  const supported = {
    ...production, ...storePublicConfig,
    EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: "Mintea Fixtüré & Friends' Budget #1",
    EXPO_PUBLIC_MINTEA_WEB_ORIGIN: 'https://separate.example.com/',
    MINTEA_PLAID_IOS_TEAM_ID: 'AB12CD34EF',
  };
  const canonical = { ...production, EXPO_PUBLIC_MINTEA_SITE_URL: 'https://official.example.com' };
  const script = copyPublicVerifier(cwd, { ...supported, ...canonical });
  const privateValue = 'unrelated-private-fixture';
  const writePulled = (env) => writeFileSync(file, [
    '# Pulled from Vercel Production',
    ...Object.entries(env).map(([key, value]) => `${key}=${JSON.stringify(value)}`),
    `SERVER_SECRET="${privateValue}\nEXPO_PUBLIC_MINTEA_SITE_URL=https://ignored.example.com\n"`,
    'SERVER_COMMAND="$(touch sourced-marker)"',
    'NODE_OPTIONS="--require=./missing-module.cjs"',
  ].join('\n'));
  const prepareArtifact = (env, { personal = false } = {}) => {
    mkdirSync(join(temporaryExport, dirname(entry)), { recursive: true });
    writeFileSync(join(temporaryExport, 'index.html'),
      `<html><head>${writeWebStyles(temporaryExport)}</head><body><div id="root"></div><script src="/${entry}"></script></body></html>`);
    const values = [...Object.values(env), env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN === 'false' ? 'mintea-email-only-v1' : 'mintea-web-google-v1'];
    if (personal) values.push('mintea-personal-site-v1');
    else if (env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME) values.push('mintea-publisher-site-v1');
    writeFileSync(join(temporaryExport, entry), JSON.stringify(values));
    const inject = spawnSync(process.execPath, ['--experimental-strip-types', injector], {
      cwd, encoding: 'utf8', env: { EXPO_NO_DOTENV: '1', ...env },
    });
    assert.equal(inject.status, 0, inject.stderr);
    rmSync(artifact, { recursive: true, force: true });
    renameSync(temporaryExport, artifact);
  };
  const check = (overrides = {}) => {
    const result = spawnSync(process.execPath, [script, 'production-web', '.vercel/output/static', '--vercel-env'], {
      cwd, encoding: 'utf8', env: { ...production, ...overrides },
    });
    for (const value of [...Object.values(supported), canonical.EXPO_PUBLIC_MINTEA_SITE_URL, privateValue]) {
      assert.ok(!(result.stdout + result.stderr).includes(value), 'The verifier must not print environment values');
    }
    assert.ok(!existsSync(join(cwd, 'sourced-marker')));
    return result;
  };

  mkdirSync(dirname(artifact), { recursive: true });
  prepareArtifact(supported);
  assert.match(check().stderr, /Cannot read the pulled Vercel production environment/);
  writePulled(supported);
  const verified = check();
  assert.equal(verified.status, 0, verified.stderr);
  writePulled({ ...supported, EXPO_PUBLIC_MINTEA_CONNECT: 'true' });
  assert.equal(check().status, 0);
  assert.match(check({ EXPO_PUBLIC_MINTEA_CONNECT: 'false' }).stderr,
    /MINTEA_CONNECT differs between the process and the pulled Vercel production environment/);
  writePulled({ ...supported, EXPO_PUBLIC_MINTEA_CONNECT: 'TRUE' });
  assert.match(check().stderr, /MINTEA_CONNECT to true or false/);
  writePulled(supported);
  const deletionPage = join(artifact, 'static/resources/delete-account.html');
  const deletionHtml = readFileSync(deletionPage, 'utf8');
  const reviewLink = /<a href="\/security\/delete-account">[^<]+<\/a>/;
  assert.match(deletionHtml, reviewLink);
  for (const link of ['', '<a hidden href="/security/delete-account">Review</a>',
    '<a download href="/security/delete-account">Review</a>',
    '<a href="/security/delete-account#help">Review</a>',
    '<a href="/security/delete-account?resume=1">Review</a>',
    '<a href="https://elsewhere.example/security/delete-account">Review</a>']) {
    writeFileSync(deletionPage, deletionHtml.replace(reviewLink, link));
    assert.match(check().stderr, /\/delete-account.*browser deletion review/);
  }
  writeFileSync(deletionPage, deletionHtml.replace('</head>', '<base href="https://elsewhere.example/">$&'));
  assert.match(check().stderr, /\/delete-account.*browser deletion review/);
  writeFileSync(deletionPage, deletionHtml);
  const privacyPage = join(artifact, 'static/resources/privacy.html');
  const exportedPrivacy = readFileSync(privacyPage, 'utf8');
  for (const [tag, replacement, field] of [
    [/<title>[^<]*<\/title>/, '<title>Help · Mintea</title>', 'tab title'],
    [/<meta property="og:title"[^>]*>/, '$&$&', 'og:title'],
    [/<meta name="twitter:title"[^>]*>/, '', 'twitter:title'],
    [/<meta property="og:site_name"[^>]*>/, '<meta property="og:site_name" content="unexpected-private-site">', 'og:site_name'],
    [/<meta name="application-name"[^>]*>/, '<meta name="application-name" content="unexpected-private-site">', 'application-name'],
    [/<meta name="apple-mobile-web-app-title"[^>]*>/, '$&$&', 'apple-mobile-web-app-title'],
  ]) {
    assert.match(exportedPrivacy, tag);
    writeFileSync(privacyPage, exportedPrivacy.replace(tag, replacement));
    const rejected = check();
    assert.equal(rejected.status, 1);
    assert.ok(rejected.stderr.includes('/privacy') && rejected.stderr.includes(field));
    assert.doesNotMatch(rejected.stderr, /unexpected-private-site/);
  }
  writeFileSync(privacyPage, exportedPrivacy);
  for (const name of ['EXPO_PUBLIC_SUPABASE_URL', 'EXPO_PUBLIC_SUPABASE_ANON_KEY', 'EXPO_PUBLIC_MINTEA_SITE_URL',
    'EXPO_PUBLIC_MINTEA_WEB_ORIGIN', 'EXPO_PUBLIC_MINTEA_PUBLISHER_NAME', 'MINTEA_PLAID_IOS_TEAM_ID']) {
    const rejected = check({ [name]: '' });
    assert.equal(rejected.status, 1);
    assert.ok(rejected.stderr.includes(`${name} differs between the process and the pulled Vercel production environment`));
  }

  for (const [name, value, error] of [
    ['MINTEA_PLAID_IOS_TEAM_ID', '', /Apple association/],
    ['MINTEA_PLAID_IOS_TEAM_ID', 'ZY98XW76TS', /Apple association/],
    ['EXPO_PUBLIC_MINTEA_SITE_URL', '', /Plaid on iOS requires EXPO_PUBLIC_MINTEA_SITE_URL/],
    ['EXPO_PUBLIC_MINTEA_SITE_URL', 'https://stale.example.com', /missing the configured Mintea website/],
    ['EXPO_PUBLIC_MINTEA_SITE_URL', 'https://budget.example.com/private', /Set EXPO_PUBLIC_MINTEA_SITE_URL/],
    ['EXPO_PUBLIC_MINTEA_WEB_ORIGIN', 'https://stale.example.com', /missing the configured web return origin/],
    ['EXPO_PUBLIC_MINTEA_WEB_ORIGIN', 'https://*.example.com', /Set EXPO_PUBLIC_MINTEA_WEB_ORIGIN/],
    ['EXPO_PUBLIC_MINTEA_WEB_ORIGIN', 'http://localhost:8081', /Set EXPO_PUBLIC_MINTEA_WEB_ORIGIN/],
    ['EXPO_PUBLIC_MINTEA_PUBLISHER_NAME', '', /Set EXPO_PUBLIC_MINTEA_PUBLISHER_NAME and EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL together/],
    ['EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL', 'support@example.test?subject=private', /valid public publisher name and support email/],
  ]) {
    writePulled({ ...supported, [name]: value });
    const rejected = check();
    assert.equal(rejected.status, 1);
    assert.match(rejected.stderr, error);
  }

  const independent = { ...production, EXPO_PUBLIC_MINTEA_WEB_ORIGIN: supported.EXPO_PUBLIC_MINTEA_WEB_ORIGIN };
  prepareArtifact(independent);
  writePulled(independent);
  assert.equal(check().status, 0);
  writePulled({ ...independent, MINTEA_STORE_BUILD: '1' });
  assert.match(check().stderr, /Store builds require a valid public publisher name and support email/);

  const personal = { ...production, ...storeSite, MINTEA_PLAID_IOS_TEAM_ID: supported.MINTEA_PLAID_IOS_TEAM_ID };
  prepareArtifact(personal);
  writePulled(personal);
  assert.equal(check().status, 0);

  const deployed = { GITHUB_REPOSITORY: 'z26zheng/Mintea', VERCEL_ENV: 'production' };
  assert.match(check(deployed).stderr, /approved Mintea domain/);
  writePulled({ ...production, GITHUB_REPOSITORY: 'unrelated/fork' });
  assert.match(check(deployed).stderr, /approved Mintea domain/);
  prepareArtifact(canonical);
  writePulled(canonical);
  assert.equal(check(deployed).status, 1);
  prepareArtifact(canonical, { personal: true });
  assert.match(check(deployed).stderr, /canonical Mintea site requires a valid public publisher name and support email/);
  assert.match(check().stderr, /canonical Mintea site requires a valid public publisher name and support email/);

  prepareArtifact(personal);
  writePulled(personal);
  const personalDeletion = readFileSync(deletionPage, 'utf8');
  writeFileSync(deletionPage, personalDeletion.replace(reviewLink, ''));
  assert.equal(check().status, 0);
  writeFileSync(deletionPage, personalDeletion);
  const staleContact = join(artifact, 'static/resources/privacy.html');
  const personalHtml = readFileSync(staleContact, 'utf8');
  for (const stale of [
    '<section data-mintea-publisher-contact>Old publisher</section>',
    '<p>Published by Old publisher</p>',
    '<a href="mailto:old@example.test">Contact</a>',
  ]) {
    writeFileSync(staleContact, personalHtml.replace('</noscript>', stale + '</noscript>'));
    const result = check();
    assert.equal(result.status, 1);
    assert.match(result.stderr, /still contains a publisher/);
    assert.doesNotMatch(result.stderr, /Old publisher|old@example/);
  }
  writeFileSync(staleContact, personalHtml);
  writePulled({ ...canonical, MINTEA_STORE_BUILD: 'true' });
  assert.match(check(deployed).stderr, /Use 1 for MINTEA_STORE_BUILD/);
  writePulled({ ...canonical, MINTEA_STORE_BUILD: '1' });
  assert.match(check(deployed).stderr, /store builds require/i);
  // A consistent typo in both the build settings and HTML must still fail.
  const wrong = { ...canonical, ...storeContact };
  prepareArtifact(wrong);
  writePulled(wrong);
  assert.match(check(deployed).stderr, /approved Mintea release identity/);
  assert.match(check().stderr, /approved Mintea release identity/);

  const approved = { ...supported, ...canonical, EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false' };
  prepareArtifact(approved);
  writePulled(approved);
  const verifiedCanonical = check(deployed);
  assert.equal(verifiedCanonical.status, 0, verifiedCanonical.stderr);
  const helpPage = join(artifact, 'static/resources/help.html');
  const helpHtml = readFileSync(helpPage, 'utf8');
  const supportLink = /<a href="mailto:[^"]+">[^<]+<\/a>/;
  assert.match(helpHtml, supportLink);
  for (const broken of ['', '<a hidden href="mailto:support@example.test">support@example.test</a>']) {
    writeFileSync(helpPage, helpHtml.replace(supportLink, broken));
    assert.match(check(deployed).stderr, /\/help.*support email/);
  }
  writeFileSync(helpPage, helpHtml);
  writePulled({ ...approved, MINTEA_STORE_BUILD: '1' });
  const verifiedStore = check(deployed);
  assert.equal(verifiedStore.status, 0, verifiedStore.stderr);
  const storeDeletion = readFileSync(deletionPage, 'utf8');
  writeFileSync(deletionPage, storeDeletion.replace(reviewLink, ''));
  assert.match(check(deployed).stderr, /\/delete-account.*browser deletion review/);
  writeFileSync(deletionPage, storeDeletion);
  const liveBundle = join(artifact, entry);
  const publisherEntry = readFileSync(liveBundle, 'utf8');
  for (const wrongMode of ['', 'mintea-web-google-v1', 'mintea-email-only-v1","mintea-web-google-v1']) {
    writeFileSync(liveBundle, publisherEntry.replace('mintea-email-only-v1', wrongMode));
    assert.match(check(deployed).stderr, /email-only sign-in/);
  }
  writeFileSync(liveBundle, publisherEntry);
  // A route split from the executing app may also be left over from an old export.
  writeFileSync(join(dirname(liveBundle), 'unreferenced.js'), publisherEntry);
  for (const wrongMode of ['', 'mintea-personal-site-v1', 'mintea-publisher-site-v1","mintea-personal-site-v1']) {
    writeFileSync(liveBundle, publisherEntry.replace('mintea-publisher-site-v1', wrongMode));
    assert.match(check(deployed).stderr, /personal or publisher site/);
  }
  writeFileSync(liveBundle, publisherEntry);
  writePulled(canonical);
  assert.equal(check(deployed).status, 1);
});

test('Vercel checks production and builds previews offline even with production settings', () => {
  const cwd = mkdtempSync(join(tmpdir(), 'mintea-vercel-build-'));
  try {
    const nativeSettings = {
      EXPO_PUBLIC_REVENUECAT_IOS_KEY: 'appl_mintea-demo-fixture',
      EXPO_PUBLIC_REVENUECAT_ANDROID_KEY: 'goog_mintea-demo-fixture',
      EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN: 'true',
      EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN: 'true',
      MINTEA_WALLET_PICKER: 'invalid',
      MINTEA_NATIVE_SIMPLEFIN: 'invalid',
      MINTEA_EAS_PROJECT_ID: 'invalid',
      EXPO_PUBLIC_MINTEA_NATIVE_PUSH: 'true',
      EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID: '00000000-0000-0000-0000-000000000001',
      MINTEA_PUSH_GOOGLE_SERVICES_FILE: 'fixture-google-services.json',
      MINTEA_PUSH_APNS_ENV: 'production',
    };
    const hostedSettings = {
      ...storePublicConfig,
      EXPO_PUBLIC_MINTEA_CONNECT: 'true',
      EXPO_PUBLIC_MINTEA_WEB_ORIGIN: 'https://returns.example.test',
      EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'invalid',
      EXPO_PUBLIC_MINTEA_LOCAL_EMAIL_CHANGE: 'true',
      EXPO_PUBLIC_MINTEA_VERIFIED_EMAIL_CHANGE: 'true',
      EXPO_PUBLIC_MINTEA_SITE_MODE: 'mintea-publisher-site-v1',
    };
    const scripts = join(cwd, 'scripts');
    const bin = join(cwd, 'bin');
    copyPublicVerifier(cwd, storePublicConfig);
    mkdirSync(join(cwd, 'apps/mintea/plugins'));
    for (const filename of [
      'apps/mintea/app.config.js', 'apps/mintea/plugins/iosStorePrivacy.cjs', 'scripts/android-firebase.cjs', 'vercel.json',
    ]) {
      copyFileSync(new URL(`../${filename}`, import.meta.url), join(cwd, filename));
    }
    mkdirSync(bin);
    for (const filename of ['build-vercel.sh', 'build-production-web.sh', 'build-web-demo.sh']) {
      copyFileSync(new URL(`../scripts/${filename}`, import.meta.url), join(scripts, filename));
    }
    writeFileSync(join(scripts, 'verify-production-readiness.mjs'), `
      import { appendFileSync } from 'node:fs';
      appendFileSync('trace', 'readiness\\n');
      if (process.env.FIXTURE_UNREADY) process.exit(1);
    `);
    writeFileSync(join(bin, 'npm'), '#!/bin/sh\nnode scripts/fake-web-build.mjs "$@"\n', { mode: 0o755 });
    writeFileSync(join(cwd, 'apps/mintea/.env.local'), Object.entries(production).map(([key, value]) => `${key}=${value}`).join('\n'));
    writeFileSync(join(scripts, 'fake-web-build.mjs'), `
      import { spawnSync } from 'node:child_process';
      import { appendFileSync, mkdirSync, unlinkSync, writeFileSync } from 'node:fs';
      import { createRequire } from 'node:module';
      import assert from 'node:assert/strict';
      assert.deepEqual(process.argv.slice(2), ['run', 'build:web', '--workspace=@mintea/app']);
      if (process.env.FIXTURE_EXPECT_DEMO) {
        assert.equal(process.env.EXPO_NO_DOTENV, '1');
        assert.equal(process.env.EXPO_NO_CLIENT_ENV_VARS, '1');
        assert.equal(process.env.EXPO_PUBLIC_SUPABASE_URL, undefined);
        assert.equal(process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY, undefined);
        assert.equal(process.env.MINTEA_STORE_BUILD, undefined);
        assert.equal(process.env.MINTEA_PLAID_IOS_TEAM_ID, undefined);
        assert.equal(process.env.EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH, undefined);
        assert.equal(process.env.EAS_BUILD_PROFILE, undefined);
      }
      if (process.env.EXPO_NO_DOTENV !== '1') process.loadEnvFile('apps/mintea/.env.local');
      appendFileSync('trace', 'build\\n');
      const require = createRequire(import.meta.url);
      const { expo } = require('../apps/mintea/app.json');
      const config = require('../apps/mintea/app.config.js')({ config: expo });
      if (process.env.FIXTURE_EXPECT_DEMO) {
        for (const variable of ${JSON.stringify(Object.keys({ ...nativeSettings, ...hostedSettings }))}) {
          assert.equal(process.env[variable], undefined, variable);
        }
        assert.deepEqual(config, expo);
      }
      const root = 'apps/mintea/dist', js = '_expo/static/js/web/entry.js';
      mkdirSync(root + '/_expo/static/js/web', { recursive: true });
      mkdirSync(root + '/_expo/static/css', { recursive: true });
      writeFileSync(root + '/_expo/static/css/web-fixture.css', ${JSON.stringify(utilities)});
      const script = ${JSON.stringify(styleLink)} + '<script src="/' + js + '"></script>';
      writeFileSync(root + '/index.html', script);
      if (process.env.FIXTURE_EXPECT_DEMO) {
        writeFileSync(root + '/index.html', '<html><head>' + script + '</head><body><div id="root"></div></body></html>');
        writeFileSync(root + '/' + js, 'const offline = !process.env.EXPO_PUBLIC_SUPABASE_URL;');
        const metadata = spawnSync(process.execPath, [
          '--experimental-strip-types', ${JSON.stringify(fileURLToPath(new URL('../scripts/inject-web-metadata.mjs', import.meta.url)))},
        ], { cwd: 'apps/mintea', encoding: 'utf8', env: process.env });
        assert.equal(metadata.status, 0, metadata.stderr);
        if (process.env.FIXTURE_DEMO_CHUNK) {
          writeFileSync(root + '/_expo/static/js/web/fixture-route.js', process.env.FIXTURE_DEMO_CHUNK);
        }
        if (process.env.FIXTURE_MISSING_HELP) unlinkSync(root + '/static/resources/help.html');
        process.exit(0);
      }
      writeFileSync(root + '/' + js, process.env.FIXTURE_DEMO_EXPORT ? '' :
        JSON.stringify([process.env.EXPO_PUBLIC_SUPABASE_URL, process.env.EXPO_PUBLIC_SUPABASE_ANON_KEY,
          process.env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME, process.env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL,
          process.env.EXPO_PUBLIC_MINTEA_SITE_URL,
          process.env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN === 'false' ? 'mintea-email-only-v1' : 'mintea-web-google-v1',
          process.env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME ? 'mintea-publisher-site-v1' : 'mintea-personal-site-v1']));
      if (process.env.FIXTURE_STORE_PAGES) {
        const dir = root + '/static/resources';
        mkdirSync(dir, { recursive: true });
        const pageTitles = {
          home: 'Mintea — Free budgeting and personal finance',
          help: 'Help · Mintea',
          privacy: 'Privacy policy · Mintea',
          terms: 'Connect terms · Mintea',
          'delete-account': 'Delete your Mintea account · Mintea',
        };
        for (const [route, title] of Object.entries(pageTitles)) {
          const home = route === 'home';
          const url = new URL(process.env.EXPO_PUBLIC_MINTEA_SITE_URL).origin + '/' + (home ? '' : route);
          const header = '<head><link rel="canonical" href="' + url + '" /><title>' + title + '</title>' +
            '<meta name="application-name" content="Mintea"><meta name="apple-mobile-web-app-title" content="Mintea">' +
            '<meta property="og:site_name" content="Mintea"><meta property="og:title" content="' + title + '">' +
            '<meta name="twitter:title" content="' + title + '"></head>';
          const about = '<main class="mintea-resource"><section id="about">' +
            '<p data-mintea-publisher-contact>Mintea is operated by Mintea Fixtüré Company.</p>';
          const resource = '<main class="mintea-resource" data-mintea-resource="' + route +
            '"><section data-mintea-publisher-contact><p>Published by Mintea Fixtüré Company</p>';
          const deletionReview = route === 'delete-account'
            ? '<a href="/security/delete-account">Open the signed-in deletion review</a>' : '';
          writeFileSync(dir + '/' + route + '.html', header + '<noscript>' + (home ? about : resource) +
            '<a href="mailto:support@example.test">support@example.test</a></section>' + deletionReview + '</main></noscript>' + script);
        }
      }
    `);
    const config = JSON.parse(readFileSync(new URL('../vercel.json', import.meta.url), 'utf8'));
    const { buildCommand } = config;
    let diagnostics;
    const run = (vars, command = buildCommand) => {
      rmSync(join(cwd, 'apps/mintea/dist'), { recursive: true, force: true });
      writeFileSync(join(cwd, 'trace'), '');
      const result = spawnSync('sh', ['-c', command], {
        cwd, encoding: 'utf8', env: { PATH: `${bin}:${dirname(process.execPath)}:/usr/bin:/bin`, ...vars },
      });
      diagnostics = result.stderr;
      return [result.status, readFileSync(join(cwd, 'trace'), 'utf8')];
    };

    assert.deepEqual(run(production), [1, '']);
    assert.deepEqual(run({ ...production, VERCEL_ENV: 'unknown' }), [1, '']);
    const demo = { ...production, ...nativeSettings, ...hostedSettings, FIXTURE_EXPECT_DEMO: '1',
      MINTEA_STORE_BUILD: '1', EAS_BUILD_PROFILE: 'production', MINTEA_PLAID_IOS_TEAM_ID: 'AB12CD34EF',
      EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH: 'true' };
    const preview = { ...demo, VERCEL_ENV: 'preview', VERCEL_URL: 'mintea-review-fixture.vercel.app',
      VERCEL_PROJECT_PRODUCTION_URL: 'mintea-seven.vercel.app' };
    const resource = (page) => readFileSync(join(cwd, 'apps/mintea/dist/static/resources', page + '.html'), 'utf8');
    for (const vercelEnv of ['preview', 'development']) {
      assert.deepEqual(run({ ...demo, VERCEL_ENV: vercelEnv }), [0, 'build\n'], diagnostics);
      assert.doesNotMatch(resource('help'), /name="canonical"|property="og:(url|image)"|mailto:support@example\.test/);
    }
    assert.deepEqual(run(demo, 'sh scripts/build-web-demo.sh'), [0, 'build\n'], diagnostics);
    assert.deepEqual(run(preview), [0, 'build\n'], diagnostics);
    const confirm = readFileSync(join(cwd, 'apps/mintea/dist/static/auth/confirm.html'), 'utf8');
    assert.match(confirm, /This is a preview/);
    assert.doesNotMatch(confirm, /supabase\.co|auth\/v1|location\.replace|redirect_to/);
    assert.match(resource('help'), /property="og:url" content="https:\/\/mintea-review-fixture\.vercel\.app\/help"/);
    assert.match(resource('home'), /property="og:image" content="https:\/\/mintea-review-fixture\.vercel\.app\/og\.png"/);
    assert.doesNotMatch(resource('help'), /rel="canonical"/);
    assert.deepEqual(run({ ...preview, VERCEL_URL: preview.VERCEL_PROJECT_PRODUCTION_URL }), [0, 'build\n'], diagnostics);
    assert.doesNotMatch(resource('help'), /property="og:(url|image)"/);
    assert.doesNotMatch(readFileSync(join(cwd, 'apps/mintea/dist/_expo/static/js/web/entry.js'), 'utf8'),
      /supabase\.co|production-fixture-key/);
    const syntheticKey = 'sb_publishable_late-route-fixture';
    const fakeJwt = Buffer.from('{"alg":"HS256"}').toString('base64url') + '.' +
      Buffer.from('{"role":"service_role"}').toString('base64url') + '.fixture';
    for (const credential of [syntheticKey, fakeJwt, production.EXPO_PUBLIC_SUPABASE_URL, 'nativeSimplefin:!0,',
      nativeSettings.EXPO_PUBLIC_REVENUECAT_IOS_KEY, nativeSettings.EXPO_PUBLIC_REVENUECAT_ANDROID_KEY]) {
      assert.deepEqual(run({ ...preview, FIXTURE_DEMO_CHUNK: credential }), [1, 'build\n']);
      assert.match(diagnostics, /provider credential or enabled native configuration/);
      assert.ok(!diagnostics.includes(credential));
    }
    assert.deepEqual(run({ ...demo, VERCEL_ENV: 'preview', FIXTURE_MISSING_HELP: '1' }), [1, 'build\n']);
    assert.match(diagnostics, /help\.html/);
    const wrongRoute = { ...config, rewrites: config.rewrites.filter(({ source }) => source !== '/help') };
    writeFileSync(join(cwd, 'vercel.json'), JSON.stringify(wrongRoute));
    assert.deepEqual(run(preview), [1, 'build\n']);
    assert.match(diagnostics, /\/help demo route/);
    writeFileSync(join(cwd, 'vercel.json'), JSON.stringify(config));
    assert.deepEqual(run({ VERCEL_ENV: 'production' }), [1, '']);
    assert.deepEqual(run({ VERCEL_ENV: 'production', ...production, FIXTURE_UNREADY: '1' }), [1, 'build\nreadiness\n']);
    assert.deepEqual(run({ VERCEL_ENV: 'production', ...production, FIXTURE_DEMO_EXPORT: '1' }), [1, 'build\n']);
    assert.deepEqual(run({ VERCEL_ENV: 'production', ...production }), [0, 'build\nreadiness\n']);
    assert.deepEqual(run({ VERCEL_ENV: 'production', ...production, MINTEA_WALLET_PICKER: 'invalid' }), [1, 'build\n']);
    const store = { VERCEL_ENV: 'production', ...production, MINTEA_STORE_BUILD: '1', EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN: 'false' };
    assert.deepEqual(run(store), [1, '']);
    assert.deepEqual(run({ ...store, ...storeContact }), [1, '']);
    assert.deepEqual(run({ ...store, ...storePublicConfig }), [1, 'build\n']);
    assert.deepEqual(run({ ...store, ...storePublicConfig, FIXTURE_STORE_PAGES: '1' }), [0, 'build\nreadiness\n']);

    const git = { VERCEL_GIT_REPO_OWNER: 'Z26Zheng', VERCEL_GIT_REPO_SLUG: 'Mintea' };
    assert.deepEqual(run({ ...git, VERCEL_ENV: 'production', ...production }), [1, 'build\n']);
    assert.deepEqual(run({ VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'mintea-seven.vercel.app', ...production }), [1, 'build\n']);
    assert.deepEqual(run({ ...git, VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'independent.example.com',
      ...production }), [0, 'build\nreadiness\n']);
    assert.deepEqual(run({ ...git, VERCEL_ENV: 'production', VERCEL_PROJECT_PRODUCTION_URL: 'independent.example.com',
      GITHUB_REPOSITORY: 'z26zheng/Mintea', ...production }), [1, 'build\n']);
    const approved = { ...git, ...store, ...storePublicConfig, FIXTURE_STORE_PAGES: '1' };
    assert.deepEqual(run(approved), [0, 'build\nreadiness\n']);
    assert.deepEqual(run({ ...approved, EXPO_PUBLIC_MINTEA_SITE_URL: storeSite.EXPO_PUBLIC_MINTEA_SITE_URL + '/' }), [0, 'build\nreadiness\n']);
    const publisher = storeContact.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME;
    for (const edit of [
      { EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher.toUpperCase() },
      { EXPO_PUBLIC_MINTEA_PUBLISHER_NAME: publisher + ' ' },
      { EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL: 'another@example.test' },
      { EXPO_PUBLIC_MINTEA_SITE_URL: 'https://other.example.com' },
    ]) {
      assert.deepEqual(run({ ...approved, ...edit }), [1, '']);
    }
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
});

test('production deploys require the actual current main revision on origin', () => {
  const root = mkdtempSync(join(tmpdir(), 'mintea-current-main-'));
  try {
    const repository = join(root, 'repository');
    mkdirSync(repository);
    const git = (...args) => {
      const result = spawnSync('git', args, { cwd: repository, encoding: 'utf8' });
      assert.equal(result.status, 0, result.stderr);
    };
    const commit = () => git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.test',
      'commit', '--allow-empty', '-m', 'fixture change');
    git('init', '--initial-branch=main');
    git('init', '--bare', join(root, 'origin.git'));
    git('remote', 'add', 'origin', join(root, 'origin.git'));
    commit();
    git('push', 'origin', 'main');
    const guard = fileURLToPath(new URL('../scripts/check-current-main.sh', import.meta.url));
    const check = () => spawnSync('sh', [guard], { cwd: repository, encoding: 'utf8' });
    assert.equal(check().status, 0);
    commit();
    git('push', 'origin', 'main');
    git('checkout', '--detach', 'HEAD^');
    git('update-ref', 'refs/remotes/origin/main', 'HEAD');
    const stale = check();
    assert.equal(stale.status, 1);
    assert.match(stale.stderr, /no longer the current main revision/);
    git('remote', 'set-url', 'origin', join(root, 'missing.git'));
    const unavailable = check();
    assert.equal(unavailable.status, 1);
    assert.match(unavailable.stderr, /Could not verify/);
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

test('Metro and production reject privileged, wrong-project and personal keys before transforming client code', () => {
  const encode = (value) => Buffer.from(JSON.stringify(value)).toString('base64url');
  const legacy = (role, ref = projectRef) => [
    encode({ alg: 'HS256', typ: 'JWT' }), encode({ role, ref }), encode('test-placeholder'),
  ].join('.');
  const withKey = (key) => ({ ...production, EXPO_PUBLIC_SUPABASE_ANON_KEY: key });
  const productionMetro = (env) => cacheVersion({ ...env, ...storePublicConfig, EAS_BUILD_PROFILE: 'production' });
  for (const value of [withKey(legacy('anon')), production]) {
    assert.doesNotThrow(() => checkProductionClientTarget(value));
    assert.doesNotThrow(() => cacheVersion(value));
    assert.doesNotThrow(() => productionMetro(value));
  }
  for (const key of [legacy('service_role'), legacy('authenticated'), legacy('anon', 'elsewhere'),
    'invalid.private.fixture', 'sb_secret_fixture', 'private-value', 'sb_publishable_']) {
    for (const check of [checkProductionClientTarget, cacheVersion, productionMetro]) {
      assert.throws(() => check(withKey(key)), (error) =>
        /publishable key/.test(error.message) && !error.message.includes(key));
    }
  }
  assert.throws(() => cacheVersion({ EXPO_PUBLIC_SUPABASE_ANON_KEY: production.EXPO_PUBLIC_SUPABASE_ANON_KEY }), /both public/);
  assert.throws(() => cacheVersion({ ...production, EXPO_PUBLIC_SUPABASE_URL: 'https://user:fixture@example.test' }),
    (error) => !error.message.includes('fixture'));
  assert.doesNotThrow(() => cacheVersion({}));
});
