module.exports = ({ config }) => {
  const projectId = process.env.EXPO_PUBLIC_MINTEA_PUSH_PROJECT_ID;
  if (process.env.EXPO_PUBLIC_MINTEA_NATIVE_PUSH !== 'true' || !projectId ||
      !/^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(projectId)) return config;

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
      mode: process.env.MINTEA_PUSH_APNS_ENV === 'production' ? 'production' : 'development',
      defaultChannel: 'mintea-alerts',
      enableBackgroundRemoteNotifications: false,
    }]],
  };
};
