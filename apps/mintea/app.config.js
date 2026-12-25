const { checkIosStoreSignIn, isStoreBuild, nativeSignInConfig } = require('../../scripts/public-client.cjs');
const { configuredPlaidIosLink } = require('../../scripts/plaid-ios-link.cjs');
const { readAndroidFirebaseConfig } = require('../../scripts/android-firebase.cjs');

const easProjectId = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;

module.exports = ({ config }) => {
  const store = isStoreBuild(process.env);
  if (store) checkIosStoreSignIn(process.env, config.extra?.nativeSignIn);
  const simplefin = process.env.MINTEA_NATIVE_SIMPLEFIN ?? 'false';
  if (!['true', 'false'].includes(simplefin)) {
    throw new Error('Set MINTEA_NATIVE_SIMPLEFIN to true or false.');
  }
  if (config.extra?.nativeSimplefin !== undefined && config.extra.nativeSimplefin !== (simplefin === 'true')) {
    throw new Error('The embedded SimpleFIN setting conflicts with MINTEA_NATIVE_SIMPLEFIN.');
  }
  if (simplefin === 'true') {
    config = { ...config, extra: { ...config.extra, nativeSimplefin: true } };
  }
  const nativeSignIn = nativeSignInConfig(process.env);
  if (nativeSignIn) {
    if (config.scheme !== 'mintea' || !config.plugins?.includes('expo-web-browser')) {
      throw new Error('Native provider sign-in requires the Mintea callback scheme and system browser plugin.');
    }
    config = { ...config, extra: { ...config.extra, nativeSignIn } };
  }
  const plaidIosLink = configuredPlaidIosLink(process.env);
  if (config.extra?.plaidIosLink !== undefined && config.extra.plaidIosLink !== plaidIosLink?.redirectUri) {
    throw new Error('The embedded iOS Plaid callback must match the configured Associated Domain.');
  }
  if (plaidIosLink) {
    config = {
      ...config,
      ios: { ...config.ios, associatedDomains: [plaidIosLink.associatedDomain] },
      extra: { ...config.extra, plaidIosLink: plaidIosLink.redirectUri },
    };
  }
  if (store) {
    const infoPlist = config.ios?.infoPlist;
    config = {
      ...config,
      ios: {
        ...config.ios,
        infoPlist: {
          ...infoPlist,
          NSAppTransportSecurity: { NSAllowsArbitraryLoads: false, NSAllowsLocalNetworking: false },
        },
      },
    };
  }
  const configuredProject = process.env.MINTEA_EAS_PROJECT_ID;
  const linkedProject = config.extra?.eas?.projectId;
  if ((configuredProject && !easProjectId.test(configuredProject)) ||
      (linkedProject !== undefined && (typeof linkedProject !== 'string' || !easProjectId.test(linkedProject)))) {
    throw new Error('Supply a valid Mintea EAS project UUID for MINTEA_EAS_PROJECT_ID and any existing project binding.');
  }
  if (configuredProject && linkedProject && configuredProject !== linkedProject) {
    throw new Error('MINTEA_EAS_PROJECT_ID must match this build’s existing EAS project binding.');
  }
  if (configuredProject && !linkedProject) {
    config = { ...config, extra: { ...config.extra, eas: { ...config.extra?.eas, projectId: configuredProject } } };
  }

  const pushEnabled = process.env.EXPO_PUBLIC_MINTEA_NATIVE_PUSH === 'true';
  const projectId = process.env.EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID;
  const marker = config.extra?.nativePushProjectId;
  if (marker !== undefined && (!pushEnabled || marker !== projectId || !easProjectId.test(projectId))) {
    throw new Error('The embedded push project conflicts with the native notification settings.');
  }
  if (!pushEnabled) {
    if (!store) return config;
    // The notifications SDK declares this permission even without its Expo plugin.
    const blockedPermissions = new Set(config.android?.blockedPermissions);
    blockedPermissions.add('android.permission.POST_NOTIFICATIONS');
    return { ...config, android: { ...config.android, blockedPermissions: [...blockedPermissions] } };
  }

  if (!projectId || !easProjectId.test(projectId)) {
    if (store) throw new Error('Enabled store notifications require a valid EAS project.');
    return config;
  }

  const boundProjectId = configuredProject || linkedProject;
  if (boundProjectId && boundProjectId !== projectId) {
    throw new Error('The Mintea push project must match this build’s EAS project.');
  }

  const servicesFile = process.env.MINTEA_PUSH_GOOGLE_SERVICES_FILE;
  if (store && process.env.EAS_BUILD_PLATFORM === 'android') {
    readAndroidFirebaseConfig(servicesFile, config.android?.package, __dirname);
  }
  return {
    ...config,
    extra: { ...config.extra, eas: { ...config.extra?.eas, projectId }, nativePushProjectId: projectId },
    android: { ...config.android, ...(servicesFile && { googleServicesFile: servicesFile }) },
    plugins: [...(config.plugins ?? []), ['expo-notifications', {
      mode: store || process.env.MINTEA_PUSH_APNS_ENV === 'production' ? 'production' : 'development',
      defaultChannel: 'mintea-alerts',
      enableBackgroundRemoteNotifications: false,
    }]],
  };
};
