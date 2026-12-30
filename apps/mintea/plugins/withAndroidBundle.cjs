const { AndroidConfig, withAndroidManifest, withAppBuildGradle, withMainActivity } = require('expo/config-plugins');
const { mergeContents } = require('@expo/config-plugins/build/utils/generateCode');
const { readAndroidFirebaseConfig } = require('../../../scripts/android-firebase.cjs');
const { isStoreBuild } = require('../../../scripts/public-client.cjs');

const optionalCameraFeatures = new Set([
  'android.hardware.camera',
  'android.hardware.camera.autofocus',
  'android.hardware.camera.any',
]);

// Fabric measures text using the surface configuration. React Native 0.86
// separately caches the JS scale in DeviceInfo until the activity resumes.
// A change while already resumed needs both updates, without resuming the
// host or causing a second app-state, lock or authentication transition.
const refreshFontScale = `  private var minteaFontScale = 0f

  override fun onConfigurationChanged(newConfig: android.content.res.Configuration) {
    super.onConfigurationChanged(newConfig)
    if (newConfig.fontScale == minteaFontScale) return
    minteaFontScale = newConfig.fontScale

    val delegate = reactDelegate ?: return
    delegate.reactRootView?.requestLayout()
    val context = delegate.currentReactContext ?: return
    if (context.currentActivity !== this ||
        context.lifecycleState != com.facebook.react.common.LifecycleState.RESUMED ||
        !context.hasActiveReactInstance()) return

    val deviceInfo = context.getNativeModule("DeviceInfo") as? com.facebook.react.bridge.LifecycleEventListener
    deviceInfo?.onHostResume()
  }
`;

// React Native's Gradle task cannot see the Expo environment or all the
// shared workspace inputs. Let Metro check its own cache and client target
// on every embedded bundle, even when the native sources haven't changed.
const bundleRule = `tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {
    outputs.upToDateWhen { false }
}`;

// The document picker requests Commons IO 2.6 and the file system requests
// 1.4. Set a minimum only when the app actually resolves the library.
const commonsIoRule = `dependencies {
    constraints {
        implementation('commons-io:commons-io:2.22.0') {
            because 'Use the Commons IO fixes for CVE-2021-29425 and CVE-2024-47554'
        }
    }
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
  config = withMainActivity(config, (mod) => {
    const { language, contents } = mod.modResults;
    if (language !== 'kt') throw new Error('Mintea expects Expo’s Kotlin MainActivity.');
    const initialized = mergeContents({
      src: contents,
      tag: 'mintea-initial-font-scale',
      comment: '    //',
      anchor: /super\.onCreate\(null\)/,
      offset: 1,
      newSrc: '    minteaFontScale = resources.configuration.fontScale',
    }).contents;
    const updated = mergeContents({
      src: initialized,
      tag: 'mintea-font-scale',
      comment: '  //',
      anchor: /^class MainActivity\s*:\s*ReactActivity\(\)\s*\{/,
      offset: 1,
      newSrc: refreshFontScale,
    }).contents;
    if (updated.match(/\bfun\s+onConfigurationChanged\s*\(/g)?.length !== 1) {
      throw new Error('Review MainActivity configuration changes before building Mintea.');
    }
    mod.modResults.contents = updated;
    return mod;
  });

  config = withAndroidManifest(config, (mod) => {
    // Let React Native remeasure existing text on a font-size change. Recreating
    // MainActivity here discards in-memory forms, including unsubmitted imports.
    const activity = AndroidConfig.Manifest.getMainActivityOrThrow(mod.modResults);
    const changes = activity.$['android:configChanges']?.split('|').filter(Boolean) ?? [];
    if (!changes.includes('fontScale')) {
      activity.$['android:configChanges'] = [...changes, 'fontScale'].join('|');
    }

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
    if (!mod.modResults.contents.includes(commonsIoRule)) {
      mod.modResults.contents += '\n' + commonsIoRule + '\n';
    }
    if (!mod.modResults.contents.includes(signingRule)) {
      mod.modResults.contents += '\n' + signingRule + '\n';
    }
    return mod;
  });
};
