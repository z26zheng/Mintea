const { createHash } = require('node:crypto');
const { readFileSync } = require('node:fs');
const { resolve } = require('node:path');

function readAndroidFirebaseConfig(file, packageName, projectRoot) {
  const message = 'Enabled Android store notifications require MINTEA_PUSH_GOOGLE_SERVICES_FILE with a Firebase client for the Mintea Android package.';
  if (!file || !packageName) throw new Error(message);
  let config;
  try {
    config = JSON.parse(readFileSync(resolve(projectRoot, file), 'utf8'));
  } catch {
    throw new Error(message);
  }
  const clients = Array.isArray(config?.client) ? config.client.filter(
    (client) => client?.client_info?.android_client_info?.package_name === packageName,
  ) : [];
  const [client] = clients;
  const senderId = config?.project_info?.project_number;
  const projectId = config?.project_info?.project_id;
  const appId = client?.client_info?.mobilesdk_app_id;
  const apiKey = Array.isArray(client?.api_key) ? client.api_key.find((entry) => entry?.current_key)?.current_key : undefined;
  const matches = (value, pattern) => typeof value === 'string' && value === value.trim() && pattern.test(value);
  if (clients.length !== 1 || !matches(senderId, /^[1-9][0-9]+$/) ||
      !matches(projectId, /^[a-z][a-z0-9-]{4,28}[a-z0-9]$/) ||
      !matches(appId, new RegExp(`^1:${senderId}:android:[a-f0-9]+$`)) ||
      !matches(apiKey, /^AIza[A-Za-z0-9_-]{35}$/)) {
    throw new Error(message);
  }
  return { senderId, projectId, appId, apiKeyDigest: createHash('sha256').update(apiKey).digest('hex') };
}

module.exports = { readAndroidFirebaseConfig };
