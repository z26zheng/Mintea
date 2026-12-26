const { withAndroidManifest, withAppBuildGradle } = require('expo/config-plugins');
const { readAndroidFirebaseConfig } = require('../../../scripts/android-firebase.cjs');
const { isStoreBuild } = require('../../../scripts/public-client.cjs');

const optionalCameraFeatures = new Set([
  'android.hardware.camera',
  'android.hardware.camera.autofocus',
  'android.hardware.camera.any',
]);

// React Native's Gradle task cannot see the Expo environment or all the
// shared workspace inputs. Let Metro check its own cache and client target
// on every embedded bundle, even when the native sources haven't changed.
const bundleRule = `tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {
    outputs.upToDateWhen { false }
}`;

// EAS injects the Release signing configuration after prebuild. Inspect the
// effective configuration at task execution, once EAS has set it.
const signingRule = `if (System.getenv('EAS_BUILD_PROFILE') == 'production' || System.getenv('MINTEA_STORE_BUILD') == '1') {
    def verifyStoreSigning = tasks.register('verifyMinteaStoreSigning') {
        doLast {
            def signing = android.buildTypes.release.signingConfig
            if (!signing?.storeFile?.isFile() || !signing.keyAlias || signing.name == 'debug' ||
                signing.keyAlias.equalsIgnoreCase('androiddebugkey') || signing.storeFile.name == 'debug.keystore') {
                throw new GradleException('Store bundles require an injected Android Release signing configuration.')
            }
        }
    }
    tasks.matching { it.name == 'preReleaseBuild' }.configureEach { dependsOn(verifyStoreSigning) }
}`;

module.exports = function withAndroidBundle(config) {
  config = withAndroidManifest(config, (mod) => {
    const { manifest } = mod.modResults;
    const features = manifest['uses-feature'] ?? [];
    manifest.$['xmlns:tools'] ??= 'http://schemas.android.com/tools';
    // Play infers camera hardware from the receipt capture permission.
    // Replace library declarations so a required camera cannot hide file-only use.
    manifest['uses-feature'] = [
      ...features.filter(({ $ }) => !optionalCameraFeatures.has($?.['android:name'])),
      ...Array.from(optionalCameraFeatures, (name) => ({
        $: { 'android:name': name, 'android:required': 'false', 'tools:node': 'replace' },
      })),
    ];
    return mod;
  });

  return withAppBuildGradle(config, (mod) => {
    // Android prebuild also runs locally without EAS_BUILD_PLATFORM.
    if (isStoreBuild(process.env) && process.env.EXPO_PUBLIC_MINTEA_NATIVE_PUSH === 'true') {
      readAndroidFirebaseConfig(mod.android?.googleServicesFile, mod.android?.package, mod.modRequest.projectRoot);
    }
    if (mod.modResults.language !== 'groovy') {
      throw new Error('Update the Mintea bundle check for this Android build script.');
    }
    if (!mod.modResults.contents.includes(bundleRule)) {
      mod.modResults.contents += '\n// Recheck public settings and workspace sources with Metro.\n' + bundleRule + '\n';
    }
    if (!mod.modResults.contents.includes(signingRule)) {
      mod.modResults.contents += '\n' + signingRule + '\n';
    }
    return mod;
  });
};
