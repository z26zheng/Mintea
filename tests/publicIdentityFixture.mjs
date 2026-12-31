import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, realpathSync, symlinkSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

export function reviewedIdentity(env) {
  const origin = env.EXPO_PUBLIC_MINTEA_SITE_URL;
  const fields = [env.EXPO_PUBLIC_MINTEA_PUBLISHER_NAME, env.EXPO_PUBLIC_MINTEA_SUPPORT_EMAIL, origin];
  return { origin, webSignIn: 'email-only', sha256: createHash('sha256').update(fields.join('\n'), 'utf8').digest('hex') };
}

export function copyPublicVerifier(root, env, webSignIn = 'email-only') {
  for (const path of ['scripts/check-client-export.mjs', 'scripts/auth-email-action.mjs', 'scripts/landing-webp.mjs', 'scripts/web-html.mjs', 'scripts/plaid-ios-association.mjs',
    'scripts/plaid-ios-link.cjs', 'scripts/public-client.cjs', 'scripts/production-supabase.json',
    'scripts/optional-email-withdrawal-page.mjs', 'supabase/functions/_shared/withdrawalPaths.mjs',
    'supabase/functions/_shared/publicSender.mjs',
    'apps/mintea/app.json', 'apps/mintea/lib/siteUrl.js', 'apps/mintea/lib/publicSupportContact.js']) {
    const destination = join(root, path);
    mkdirSync(dirname(destination), { recursive: true });
    copyFileSync(new URL('../' + path, import.meta.url), destination);
  }
  writeFileSync(join(root, 'scripts/production-identity.json'), JSON.stringify({ ...reviewedIdentity(env), webSignIn }));
  mkdirSync(join(root, 'node_modules'), { recursive: true });
  symlinkSync(fileURLToPath(new URL('../node_modules/parse5', import.meta.url)), join(root, 'node_modules/parse5'), 'junction');
  return realpathSync(join(root, 'scripts/check-client-export.mjs'));
}
