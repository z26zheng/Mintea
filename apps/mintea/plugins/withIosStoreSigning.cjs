const { withEntitlementsPlist, withXcodeProject } = require('expo/config-plugins');
const { checkIosStoreSignIn, isStoreBuild } = require('../../../scripts/public-client.cjs');

const phaseName = 'Verify Mintea Store Signing';
const script = [
  'if [ "$MINTEA_REQUIRE_STORE_SIGNATURE" != YES ]; then exit 0; fi',
  'if [ "$CONFIGURATION" != Release ] || [ "$PLATFORM_NAME" != iphoneos ] || [ "$CODE_SIGNING_ALLOWED" != YES ]; then',
  '  echo "error: Store archives require a signed Release build for iOS devices." >&2',
  '  exit 1',
  'fi',
  'case "${EXPANDED_CODE_SIGN_IDENTITY_NAME:-$CODE_SIGN_IDENTITY}" in',
  '  "Apple Distribution"*|"iPhone Distribution"*) ;;',
  '  *) echo "error: Store archives require an Apple Distribution identity." >&2; exit 1 ;;',
  'esac',
].join('\n');

module.exports = function withIosStoreSigning(config) {
  config = withXcodeProject(config, (mod) => {
    const store = isStoreBuild(process.env);
    if (store) checkIosStoreSignIn(process.env, mod.extra?.nativeSignIn);
    const project = mod.modResults;
    const host = project.getFirstTarget();
    const list = project.pbxXCConfigurationList()[host.firstTarget.buildConfigurationList];
    const builds = project.pbxXCBuildConfigurationSection();
    for (const { value } of list.buildConfigurations) {
      builds[value].buildSettings.MINTEA_REQUIRE_STORE_SIGNATURE = store ? 'YES' : 'NO';
    }
    if (!host.firstTarget.buildPhases.some(({ comment }) => comment === phaseName)) {
      project.addBuildPhase([], 'PBXShellScriptBuildPhase', phaseName, host.uuid, {
        shellPath: '/bin/sh',
        shellScript: script,
        alwaysOutOfDate: true,
      });
      host.firstTarget.buildPhases.unshift(host.firstTarget.buildPhases.pop());
    }
    return mod;
  });
  // Expo auto-applies expo-notifications even when push is off. Its mod runs
  // before this one and otherwise leaves a development APNs entitlement.
  return withEntitlementsPlist(config, (mod) => {
    if (!mod.extra?.nativePushProjectId) delete mod.modResults['aps-environment'];
    return mod;
  });
};
