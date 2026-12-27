// This is an export safety check. Authentication and JWT signature validation
// remain the responsibility of Supabase. Never echo a rejected value.
const { createHash } = require('node:crypto');
const releaseIdentity = require('./production-identity.json');
const productionSupabase = require('./production-supabase.json');
const { configuredMinteaOrigin, legacyMinteaOrigin } = require('../apps/mintea/lib/siteUrl.js');

function isStoreBuild(env) {
  return env.EAS_BUILD_PROFILE === 'production' || env.MINTEA_STORE_BUILD === '1';
}

function checkStoreSupportContact(env) {
  const { validatePublicSupportContact } = require('../apps/mintea/lib/publicSupportContact.js');
  const contact = validatePublicSupportContact({
    publisherName: env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME,
    email: env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL,
  });
  if (!contact) {
    throw new Error('Store builds require a valid public publisher name and support email. Set EXPO_PUBLIC_MINTEA_PUBLISHER_NAME and EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL.');
  }
  return contact;
}

function checkStorePublicConfig(env) {
  const contact = checkStoreSupportContact(env);
  const origin = configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL);
  if (!origin || origin === legacyMinteaOrigin) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_SITE_URL to the approved custom HTTPS site origin for store release.');
  }
  return { origin, contact };
}

function checkReleaseIdentity(env) {
  const config = checkStorePublicConfig(env);
  // Validate the submitted spelling before display or URL normalization.
  const origin = env.EXPO_PUBLIC_MINTEA_SITE_URL.replace(/\/$/, '');
  const fields = [env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME, env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL, origin];
  if (origin !== releaseIdentity.origin || fields.some((value) => /[\r\n]/.test(value)) ||
      createHash('sha256').update(fields.join('\n'), 'utf8').digest('hex') !== releaseIdentity.sha256) {
    throw new Error('Check the publisher, support email and site against the approved Mintea release identity.');
  }
  return config;
}

function checkIosStoreSignIn(env, settings) {
  // Store config can be evaluated before EAS supplies a platform, and local
  // exports can omit it. The iOS provider switch belongs to non-store builds.
  if (env.EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN === 'true' || settings?.iosGoogleAndApple === true) {
    throw new Error('Keep iOS store provider sign-in off until Apple token revocation is available on account deletion. Set EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN to false.');
  }
}

function checkProductionClientTarget(env, { store = false } = {}) {
  const { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: key } = env;
  if (!url || !key?.trim() || key !== key.trim()) throw new Error('Supply both public client values for production.');

  const target = `https://${productionSupabase.projectRef}.supabase.co`;
  if (url !== target && url !== `${target}/`) {
    throw new Error('The production client URL must be the HTTPS root of the Supabase project targeted for deployment.');
  }
  assertPublicClient(env, productionSupabase.projectRef);
  if (store || isStoreBuild(env)) checkReleaseIdentity(env);
}

function nativeBillingKey(env, platform) {
  const ios = platform === 'ios';
  const name = ios ? 'EXPO_PUBLIC_REVENUECAT_IOS_KEY' : 'EXPO_PUBLIC_REVENUECAT_ANDROID_KEY';
  const key = env[name];
  if (!key) return;
  const pattern = ios ? /^appl_[A-Za-z0-9_-]+$/ : /^goog_[A-Za-z0-9_-]+$/;
  if (key.trim() !== key || !pattern.test(key)) {
    throw new Error(`Supply a RevenueCat public app key for ${name}, or omit it.`);
  }
  return key;
}

function assertPublicClient(env, requiredProject) {
  nativeBillingKey(env, 'ios');
  nativeBillingKey(env, 'android');
  const connect = env.EXPO_PUBLIC_MINTEA_CONNECT;
  if (connect && !['true', 'false'].includes(connect)) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_CONNECT to true or false.');
  }
  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  const webGoogle = env.EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN;
  if (webGoogle && !['true', 'false'].includes(webGoogle)) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_WEB_GOOGLE_SIGN_IN to true or false.');
  }
  const sandboxReturn = env.EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH;
  if (sandboxReturn && !['true', 'false'].includes(sandboxReturn)) {
    throw new Error('Set EXPO_PUBLIC_MINTEA_PLAID_WEB_OAUTH to true or false.');
  }
  if (sandboxReturn === 'true') {
    if (requiredProject || isStoreBuild(env) || env.VERCEL_ENV === 'production') {
      throw new Error('Disable Plaid Sandbox web returns for production and store builds.');
    }
    if (!url || !key || !configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL)) {
      throw new Error('Plaid Sandbox web returns require a configured client and an explicit HTTPS website.');
    }
  }
  if (!url && !key && !requiredProject) return; // Fully offline demo.
  configuredMinteaOrigin(env.EXPO_PUBLIC_MINTEA_SITE_URL);
  if (!url || !key?.trim() || key !== key.trim()) {
    throw new Error('Supply both public client values, or omit both for an offline demo.');
  }
  const target = URL.parse(url);
  if (!target || target.username || target.password || target.hash || target.search ||
      !['https:', 'http:'].includes(target.protocol)) {
    throw new Error('Choose a Supabase project URL without credentials or parameters.');
  }
  if (/^sb_publishable_[A-Za-z0-9_-]+$/.test(key)) return;

  // Older projects use an anon JWT instead of a publishable key. A user
  // session JWT and a service-role JWT are both unsafe in a public bundle.
  if (/^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/.test(key)) {
    const [header, payload] = key.split('.');
    try {
      const metadata = JSON.parse(Buffer.from(header, 'base64url').toString());
      const claims = JSON.parse(Buffer.from(payload, 'base64url').toString());
      const project = requiredProject ?? /^([a-z0-9]+)\.supabase\.co$/.exec(target.hostname)?.[1];
      if (metadata?.alg && metadata.alg !== 'none' && claims?.role === 'anon' &&
          (!project || claims.ref === project)) return;
    } catch {
      // A parse error may include the input. Report a fixed message below.
    }
  }
  throw new Error('Only a Supabase publishable key or the project’s legacy anon key may be bundled in Mintea.');
}

function nativeSignInConfig(env) {
  const android = env.EXPO_PUBLIC_MINTEA_ANDROID_GOOGLE_SIGN_IN;
  const ios = env.EXPO_PUBLIC_MINTEA_IOS_GOOGLE_APPLE_SIGN_IN;
  if ([android, ios].some((value) => value && value !== 'true' && value !== 'false')) {
    throw new Error('Set native sign-in switches to true or false.');
  }
  if (android !== 'true' && ios !== 'true') return;

  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  const target = url && URL.parse(url);
  if (!target || target.protocol !== 'https:' || target.pathname !== '/' || !env.EXPO_PUBLIC_SUPABASE_ANON_KEY) {
    throw new Error('Native provider sign-in requires a configured HTTPS Supabase project.');
  }
  assertPublicClient(env);
  return { androidGoogle: android === 'true', iosGoogleAndApple: ios === 'true' };
}

module.exports = {
  assertPublicClient, checkIosStoreSignIn, checkProductionClientTarget, checkReleaseIdentity,
  checkStorePublicConfig, checkStoreSupportContact, isStoreBuild, nativeBillingKey, nativeSignInConfig,
};
