// Metro config for an npm-workspaces monorepo + NativeWind.
//
// Expo SDK 57's `getDefaultConfig` watches the workspace root
// and resolves through both node_modules trees — so the manual `watchFolders`,
// `nodeModulesPaths` and `disableHierarchicalLookup` overrides that used to
// live here now only disagree with it. `expo-doctor` reports the disagreement,
// and `disableHierarchicalLookup: true` in particular was pinning resolution to
// two directories in a layout the default already resolves correctly.

const { createHash } = require('node:crypto');
const { getDefaultConfig } = require('expo/metro-config');
const { withNativeWind } = require('nativewind/metro');

const { assertPublicClient, checkIosStoreSignIn, checkProductionClientTarget, isStoreBuild } = require('../../scripts/public-client.cjs');

// Guard the source before Metro transforms any route on web, iOS or Android.
if (isStoreBuild(process.env)) {
  if (/^(1|true)$/i.test(process.env.EXPO_NO_CLIENT_ENV_VARS ?? '')) {
    throw new Error('Enable Expo public client values for production EAS builds.');
  }
  checkProductionClientTarget(process.env);
  checkIosStoreSignIn(process.env);
} else {
  assertPublicClient(process.env);
}
// Derive the label during every transform so a cached company build cannot
// be mistaken for a personal site after both contact settings are cleared.
if (!/^(1|true)$/i.test(process.env.EXPO_NO_CLIENT_ENV_VARS ?? '')) {
  process.env.EXPO_PUBLIC_MINTEA_SITE_MODE =
    process.env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME || process.env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL
      ? 'mintea-publisher-site-v1' : 'mintea-personal-site-v1';
}
const config = getDefaultConfig(__dirname);

// Expo inlines the public client values during transformation. Switching
// between a local fixture, the demo and a hosted project can otherwise reuse
// the previous project's Supabase client in a production export. NativeWind
// also resolves the CSS input by its absolute path. A cached transform from
// another checkout can leave the raw @tailwind directives in the browser.
const environment = Object.keys(process.env)
  .filter((key) => key.startsWith('EXPO_PUBLIC_') || key === 'EXPO_NO_CLIENT_ENV_VARS')
  .sort()
  .map((key) => [key, process.env[key]]);
const fingerprint = createHash('sha256').update(JSON.stringify([__dirname, environment])).digest('hex');
config.cacheVersion = `${config.cacheVersion}:mintea:${fingerprint}`;

module.exports = withNativeWind(config, { input: './global.css' });
