const { checkIosStoreSignIn, isStoreBuild, nativeSignInConfig } = require('../../scripts/public-client.cjs');
const { configuredPlaidIosLink } = require('../../scripts/plaid-ios-link.cjs');

module.exports = ({ config }) => {
  const store = isStoreBuild(process.env);
  if (store) checkIosStoreSignIn(process.env, config.extra?.nativeSignIn);
  const nativeSignIn = nativeSignInConfig(process.env);
  if (nativeSignIn) {
    if (config.scheme !== 'mintea' || !config.plugins?.includes('expo-web-browser')) {
      throw new Error('Native provider sign-in requires the Mintea callback scheme and system browser plugin.');
    }
    config = { ...config, extra: { ...config.extra, nativeSignIn } };
  }
  const plaidIosLink = configuredPlaidIosLink(process.env);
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
  const projectId = process.env.EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID;
  if (process.env.EXPO_PUBLIC_MINTEA_NATIVE_PUSH !== 'true') return config;
  if (!projectId || !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId)) {
    if (store) throw new Error('Enabled store notifications require a valid EAS project.');
    return config;
  }

  const boundProjectId = config.extra?.eas?.projectId;
  if (boundProjectId && boundProjectId !== projectId) {
    throw new Error('The Mintea push project must match this build’s EAS project.');
  }

  const servicesFile = process.env.MINTEA_PUSH_GOOGLE_SERVICES_FILE;
  return {
    ...config,
    extra: { ...config.extra, eas: { ...config.extra?.eas, projectId } },
    android: { ...config.android, ...(servicesFile && { googleServicesFile: servicesFile }) },
    plugins: [...(config.plugins ?? []), ['expo-notifications', {
      mode: store || process.env.MINTEA_PUSH_APNS_ENV === 'production' ? 'production' : 'development',
      defaultChannel: 'mintea-alerts',
      enableBackgroundRemoteNotifications: false,
    }]],
  };
};
