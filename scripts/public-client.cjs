// This is an export safety check. Authentication and JWT signature validation
// remain the responsibility of Supabase. Never echo a rejected value.
const productionSupabase = require('./production-supabase.json');

function isStoreBuild(env) {
  return env.EAS_BUILD_PROFILE === 'production' || env.MINTEA_STORE_BUILD === '1';
}

function checkProductionClientTarget(env) {
  const { EXPO_PUBLIC_SUPABASE_URL: url, EXPO_PUBLIC_SUPABASE_ANON_KEY: key } = env;
  if (!url || !key?.trim() || key !== key.trim()) throw new Error('Supply both public client values for production.');

  const target = `https://${productionSupabase.projectRef}.supabase.co`;
  if (url !== target && url !== `${target}/`) {
    throw new Error('The production client URL must be the HTTPS root of the Supabase project targeted for deployment.');
  }
  assertPublicClient(env, productionSupabase.projectRef);
}

function assertPublicClient(env, requiredProject) {
  const url = env.EXPO_PUBLIC_SUPABASE_URL;
  const key = env.EXPO_PUBLIC_SUPABASE_ANON_KEY;
  if (!url && !key && !requiredProject) return; // Fully offline demo.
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

module.exports = { assertPublicClient, checkProductionClientTarget, isStoreBuild };
