// @ts-check

const { projectRef } = require('../../../scripts/production-supabase.json');
const canonicalMinteaOrigin = 'https://mintea-ai.app';
const legacyMinteaOrigin = 'https://mintea-seven.vercel.app';
const productionMinteaAuthOrigin = `https://${projectRef}.supabase.co`;
const reservedSuffixes = new Set(['example', 'home', 'internal', 'invalid', 'lan', 'local', 'localhost', 'onion', 'test']);

/** Read an HTTPS DNS origin as text before URL parsing can normalize a path, port or userinfo.
 * @param {string | undefined} value
 * @returns {string | null}
 */
function httpsSiteOrigin(value) {
  if (!value || value.length > 262 || /[^\x21-\x7e]/.test(value)) return null;
  const host = /^https:\/\/([a-z0-9.-]+)\/?$/i.exec(value)?.[1]?.toLowerCase();
  if (!host || host.length > 253) return null;
  const labels = host.split('.');
  const suffix = labels.at(-1) ?? '';
  if (labels.length < 2 || !/^(?:[a-z]{2,63}|xn--[a-z0-9-]{2,59})$/.test(suffix) || reservedSuffixes.has(suffix) ||
      labels.some((label) => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label))) return null;
  const origin = `https://${host}`;
  // DNS label grammar alone accepts invalid internationalized host encodings.
  try {
    return new URL(origin).origin === origin ? origin : null;
  } catch {
    return null;
  }
}

/** @param {string | undefined} value */
function loopbackSiteOrigin(value) {
  if (!value || /[^\x21-\x7e]/.test(value) ||
      !/^http:\/\/(?:localhost|127\.0\.0\.1|\[::1\])(?::[1-9][0-9]{0,4})?\/?$/.test(value)) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

/** Validate an explicitly configured site without echoing a rejected value.
 * @param {string} [value]
 * @returns {string | null}
 */
function configuredMinteaOrigin(value) {
  if (value === undefined || value === '') return null;
  const origin = httpsSiteOrigin(value);
  if (!origin) throw new Error('Set EXPO_PUBLIC_MINTEA_SITE_URL to an HTTPS DNS origin without a port, path, query or fragment.');
  return origin;
}

function publishedMinteaOrigin(value = process.env.EXPO_PUBLIC_MINTEA_SITE_URL) {
  return configuredMinteaOrigin(value) ?? canonicalMinteaOrigin;
}

/** @param {string | undefined} value */
function isProductionMinteaAuth(value) {
  return value === productionMinteaAuthOrigin || value === productionMinteaAuthOrigin + '/';
}

/** @param {string | undefined} value */
function isPublishedMinteaOrigin(value, siteUrl = process.env.EXPO_PUBLIC_MINTEA_SITE_URL) {
  const origin = httpsSiteOrigin(value);
  return origin !== null && (origin === legacyMinteaOrigin || origin === httpsSiteOrigin(siteUrl));
}

/**
 * The browser may choose between already approved origins. Never use it to
 * establish a new trusted origin. An isolated local Auth stack or explicit
 * loopback preview can use its own origin for the same-browser return.
 * @param {string | undefined} value
 * @param {{ authUrl?: string, siteUrl?: string, previewOrigin?: string }} options
 */
function trustedMinteaWebOrigin(value, {
  authUrl = process.env.EXPO_PUBLIC_SUPABASE_URL,
  siteUrl = process.env.EXPO_PUBLIC_MINTEA_SITE_URL,
  previewOrigin = process.env.EXPO_PUBLIC_MINTEA_WEB_ORIGIN,
} = {}) {
  const origin = httpsSiteOrigin(value);
  if (origin && (isPublishedMinteaOrigin(origin, siteUrl) || origin === httpsSiteOrigin(previewOrigin))) return origin;
  // An independent project must opt in to its own hosted origins explicitly.
  if (origin === canonicalMinteaOrigin && !siteUrl && isProductionMinteaAuth(authUrl)) return origin;
  const local = loopbackSiteOrigin(value);
  return local && (loopbackSiteOrigin(authUrl) || local === loopbackSiteOrigin(previewOrigin)) ? local : null;
}

exports.canonicalMinteaOrigin = canonicalMinteaOrigin;
exports.legacyMinteaOrigin = legacyMinteaOrigin;
exports.httpsSiteOrigin = httpsSiteOrigin;
exports.loopbackSiteOrigin = loopbackSiteOrigin;
exports.configuredMinteaOrigin = configuredMinteaOrigin;
exports.publishedMinteaOrigin = publishedMinteaOrigin;
exports.isProductionMinteaAuth = isProductionMinteaAuth;
exports.isPublishedMinteaOrigin = isPublishedMinteaOrigin;
exports.trustedMinteaWebOrigin = trustedMinteaWebOrigin;
