const { withAppBuildGradle } = require('expo/config-plugins');

// React Native's Gradle task cannot see the Expo environment or all the
// shared workspace inputs. Let Metro check its own cache and client target
// on every embedded bundle, even when the native sources haven't changed.
const bundleRule = `tasks.withType(com.facebook.react.tasks.BundleHermesCTask).configureEach {
    outputs.upToDateWhen { false }
}`;

module.exports = function withAndroidBundle(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== 'groovy') {
      throw new Error('Update the Mintea bundle check for this Android build script.');
    }
    if (!mod.modResults.contents.includes(bundleRule)) {
      mod.modResults.contents += '\n// Recheck public settings and workspace sources with Metro.\n' + bundleRule + '\n';
    }
    return mod;
  });
};
