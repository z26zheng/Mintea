const { withAppBuildGradle } = require('@expo/config-plugins');

const MARKER = '// @mintea-google-play-billing-v8';

/**
 * RevenueCat brings the Play Billing dependency transitively. Keep the
 * resolved version explicit in every generated native build so an SDK update
 * cannot silently select a pre-v8 client.
 */
module.exports = function withGooglePlayBillingVersion(config) {
  return withAppBuildGradle(config, (mod) => {
    if (mod.modResults.language !== 'groovy') return mod;
    if (mod.modResults.contents.includes(MARKER)) return mod;

    mod.modResults.contents += `\n${MARKER}
configurations.all {
    resolutionStrategy.force(
        'com.android.billingclient:billing:8.0.0',
        'com.android.billingclient:billing-ktx:8.0.0'
    )
}
`;

    return mod;
  });
};
