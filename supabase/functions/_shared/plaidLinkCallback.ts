import { emailOrigin, legacyMinteaOrigin } from './emailOrigin.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';

const webCallbackPath = '/link/oauth';
const iosCallbackPath = '/link/ios';
export const minteaAndroidPackageName = 'com.mintea.app';

type LinkCallbackOptions = {
  platform: unknown;
  environment: PlaidEnvironment;
  requestedRedirectUri: unknown;
  requestedIosRedirectUri?: unknown;
  webRedirectMode?: unknown;
  phoneProfile?: boolean;
  origin: string | null;
  sandboxWebRedirectUri?: string;
  webRedirectUri?: string;
  iosRedirectUri?: string;
  appUrl?: string;
  androidPackageName: string;
};

type LinkCallback = {
  plaid: { redirect_uri?: string; android_package_name?: string };
  acceptedRedirectUri?: string;
  acceptedIosRedirectUri?: string | null;
  acceptedWebRedirectMode?: 'in-page' | 'sandbox-resume';
};

/** Only this validated public URL may reach Plaid or the release preflight. */
export function approvedIosRedirect(
  iosRedirectUri?: string,
  appUrl?: string,
): string | null {
  if (!iosRedirectUri || !appUrl) return null;
  try {
    const origin = emailOrigin(appUrl);
    return origin !== legacyMinteaOrigin &&
        iosRedirectUri === `${origin}${iosCallbackPath}`
      ? iosRedirectUri
      : null;
  } catch {
    return null;
  }
}

export function plaidCallbackReleaseHeaders(
  { androidPackageName, iosRedirectUri, appUrl }: Pick<
    LinkCallbackOptions,
    'androidPackageName' | 'iosRedirectUri' | 'appUrl'
  >,
): Record<string, string> {
  const headers = {
    'X-Mintea-Plaid-IOS': approvedIosRedirect(iosRedirectUri, appUrl) ??
      'disabled',
  };
  // An unexpected configuration value should never appear in a public header.
  if (androidPackageName !== minteaAndroidPackageName) return headers;
  return { ...headers, 'X-Mintea-Plaid-Android': minteaAndroidPackageName };
}

/** Returns null for an invalid platform, explicit callback, or iOS configuration. */
export function selectLinkCallback({
  platform,
  environment,
  requestedRedirectUri,
  requestedIosRedirectUri,
  webRedirectMode,
  phoneProfile,
  origin,
  sandboxWebRedirectUri,
  webRedirectUri,
  iosRedirectUri,
  appUrl,
  androidPackageName,
}: LinkCallbackOptions): LinkCallback | null {
  if (requestedIosRedirectUri !== undefined && platform !== 'ios') return null;
  if (webRedirectMode !== undefined) {
    if (platform !== 'web') return null;
    // Current clients ask for in-page Link unless they can resume a verified
    // Sandbox redirect. Legacy configuration must never override that choice.
    if (webRedirectMode === 'in-page') {
      return requestedRedirectUri === undefined
        ? { plaid: {}, acceptedWebRedirectMode: webRedirectMode }
        : null;
    }
    if (
      webRedirectMode !== 'sandbox-resume' || requestedRedirectUri === undefined
    ) return null;
  }
  if (requestedRedirectUri !== undefined) {
    if (
      platform !== 'web' ||
      phoneProfile ||
      environment !== 'sandbox' ||
      typeof requestedRedirectUri !== 'string' ||
      requestedRedirectUri !== sandboxWebRedirectUri ||
      !origin ||
      requestedRedirectUri !== `${origin}${webCallbackPath}`
    ) {
      return null;
    }

    try {
      if (emailOrigin(origin) !== origin) return null;
    } catch {
      return null;
    }

    return {
      plaid: { redirect_uri: requestedRedirectUri },
      acceptedRedirectUri: requestedRedirectUri,
      ...(webRedirectMode === 'sandbox-resume'
        ? { acceptedWebRedirectMode: webRedirectMode }
        : {}),
    };
  }

  if (platform === 'android') {
    return { plaid: { android_package_name: androidPackageName } };
  }

  if (platform === 'ios') {
    // A server setting alone cannot prove that the installed build claims
    // this domain. Legacy builds and explicit opt-outs keep ordinary Link.
    if (requestedIosRedirectUri === undefined) return { plaid: {} };
    if (requestedIosRedirectUri === null) {
      return { plaid: {}, acceptedIosRedirectUri: null };
    }
    const approved = approvedIosRedirect(iosRedirectUri, appUrl);
    if (!approved || requestedIosRedirectUri !== approved) return null;
    return {
      plaid: { redirect_uri: approved },
      acceptedIosRedirectUri: approved,
    };
  }

  if (platform !== 'web' && platform !== undefined) return null;
  // A temporary phone choice must stay in this in-page web session. The
  // return record never carries phone numbers across a bank redirect.
  if (phoneProfile || !webRedirectUri) return { plaid: {} };
  // A stale legacy callback must not take a browser to a different deployment.
  // Omitting it lets the user continue with institutions that do not use OAuth.
  try {
    const callback = new URL(webRedirectUri);
    if (
      !['https:', 'http:'].includes(callback.protocol) ||
      webRedirectUri !== `${callback.origin}${webCallbackPath}` ||
      (origin !== null && callback.origin !== origin)
    ) return { plaid: {} };
  } catch {
    return { plaid: {} };
  }
  return { plaid: { redirect_uri: webRedirectUri } };
}
