import type { User } from '@supabase/supabase-js';

export const SIGN_IN_EMAIL_CHANGE_PATH = '/auth/email-change';
const productionOrigin = 'https://mintea-seven.vercel.app';
const loopback = new Set(['localhost', '127.0.0.1', '[::1]']);

export function signInEmailChangeRedirect({ authUrl, webOrigin, hostedVerified, localTest }: {
  authUrl: string;
  webOrigin?: string;
  hostedVerified: boolean;
  localTest: boolean;
}): string | null {
  try {
    const auth = new URL(authUrl);
    const web = webOrigin ? new URL(webOrigin) : null;
    if (auth.username || auth.password || auth.search || auth.hash || auth.pathname !== '/' ||
        (web && (web.username || web.password || web.search || web.hash || web.pathname !== '/'))) return null;
    const local = auth.protocol === 'http:' && loopback.has(auth.hostname);
    if (local) {
      if (!localTest || (web && (web.protocol !== 'http:' || !loopback.has(web.hostname)))) return null;
    } else if (auth.protocol !== 'https:' || loopback.has(auth.hostname) || !hostedVerified ||
      (web && web.origin !== productionOrigin)) return null;
    return web ? `${web.origin}${SIGN_IN_EMAIL_CHANGE_PATH}` : `mintea://${SIGN_IN_EMAIL_CHANGE_PATH.slice(1)}`;
  } catch {
    return null;
  }
}

export function isNativeEmailChangePath(path: string): boolean {
  return /^(?:mintea:\/\/\/?|\/)auth\/email-change\/?(?:[?#].*)?$/i.test(path);
}

export function emailChangeEligible(user: User | null | undefined): boolean {
  if (!user?.email?.trim() || !user.email_confirmed_at) return false;
  const providers = new Set([
    ...(user.app_metadata?.provider ? [user.app_metadata.provider] : []),
    ...(Array.isArray(user.app_metadata?.providers) ? user.app_metadata.providers : []),
    ...(user.identities ?? []).map(({ provider }) => provider),
  ]);
  return providers.size === 1 && providers.has('email');
}

export type SignInEmailStatus = { email: string; pendingEmail: string | null };
