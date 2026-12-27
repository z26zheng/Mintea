// Vercel's ignored build step runs before npm ci. Skip only the initial
// production Git build when PostgREST confirms the release RPC is missing.
// Ambiguous responses keep the normal build and full publication checks.
import { pathToFileURL } from 'node:url';
import { checkProductionClientTarget } from './public-client.cjs';
import project from './production-supabase.json' with { type: 'json' };

export async function ignoreLegacyProduction(env, request = fetch) {
  if (env.VERCEL_ENV !== 'production' || env.VERCEL_GIT_COMMIT_REF !== 'main') return false;
  try {
    checkProductionClientTarget(env);
    const url = 'https://' + project.projectRef + '.supabase.co/rest/v1/rpc/mintea_release_version';
    const response = await request(url, {
      headers: { apikey: env.EXPO_PUBLIC_SUPABASE_ANON_KEY },
      signal: AbortSignal.timeout(8000), cache: 'no-store', redirect: 'error',
    });
    if (response.status !== 404) {
      await response.body?.cancel();
      return false;
    }
    return (await response.json())?.code === 'PGRST202';
  } catch {
    return false;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (await ignoreLegacyProduction(process.env)) {
    console.log('Initial database upgrade pending. Rebuild this main revision after the backend is ready.');
    process.exitCode = 0;
  } else {
    // Vercel continues building on a nonzero exit.
    process.exitCode = 1;
  }
}
