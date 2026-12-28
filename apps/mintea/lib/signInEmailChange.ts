import type { User } from '@supabase/supabase-js';
import { httpsSiteOrigin, isPublishedMinteaOrigin, loopbackSiteOrigin } from './siteUrl.js';

export const SIGN_IN_EMAIL_CHANGE_PATH = '/auth/email-change';

/** Keep only a fixed unavailable marker. An email-change return never signs a reader in. */
export function emailChangeReturnPath(href: string) {
  const url = new URL(href, 'https://mintea.invalid');
  const fragment = new URLSearchParams(url.hash.slice(1));
  const unavailable = url.searchParams.getAll('status').includes('unavailable') ||
    ['error', 'error_code', 'error_description'].some((key) => url.searchParams.has(key) || fragment.has(key));
  return unavailable ? `${SIGN_IN_EMAIL_CHANGE_PATH}?status=unavailable` as const : SIGN_IN_EMAIL_CHANGE_PATH;
}

export function signInEmailChangeRedirect({ authUrl, webOrigin, hostedVerified, localTest, siteUrl }: {
  authUrl: string;
  webOrigin?: string;
  hostedVerified: boolean;
  localTest: boolean;
  siteUrl?: string;
}): string | null {
  const local = Boolean(loopbackSiteOrigin(authUrl));
  const web = local ? loopbackSiteOrigin(webOrigin) : httpsSiteOrigin(webOrigin);
  if (local ? !localTest : !httpsSiteOrigin(authUrl) || !hostedVerified) return null;
  if (webOrigin !== undefined && (!web || (!local && !isPublishedMinteaOrigin(web, siteUrl)))) return null;
  return web ? `${web}${SIGN_IN_EMAIL_CHANGE_PATH}` : `mintea://${SIGN_IN_EMAIL_CHANGE_PATH.slice(1)}`;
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
