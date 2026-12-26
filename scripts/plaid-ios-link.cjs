const { httpsSiteOrigin, legacyMinteaOrigin } = require('../apps/mintea/lib/siteUrl.js');

const PLAID_IOS_CALLBACK_PATH = '/link/ios';

function configuredPlaidIosLink(env) {
  const teamId = env.MINTEA_PLAID_IOS_TEAM_ID;
  if (teamId === undefined || teamId === '') return null;
  if (typeof teamId !== 'string' || teamId.length !== 10 || /[^A-Z0-9]/.test(teamId)) {
    throw new Error('Set MINTEA_PLAID_IOS_TEAM_ID to a ten-character Apple Developer Team ID.');
  }

  const origin = httpsSiteOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL);
  if (!origin || origin === legacyMinteaOrigin) {
    throw new Error('Plaid on iOS requires EXPO_PUBLIC_MINTEA_SITE_URL to use the approved custom HTTPS origin.');
  }

  return {
    teamId,
    origin,
    associatedDomain: `applinks:${new URL(origin).hostname}`,
    redirectUri: origin + PLAID_IOS_CALLBACK_PATH,
  };
}

module.exports = { configuredPlaidIosLink, PLAID_IOS_CALLBACK_PATH };
