import { emailOrigin } from './emailOrigin.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';

const webCallbackPath = '/link/oauth';
const iosCallbackPath = '/link/ios';

type LinkCallbackOptions = {
  platform: unknown;
  environment: PlaidEnvironment;
  requestedRedirectUri: unknown;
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
  acceptedWebRedirectMode?: 'in-page' | 'sandbox-resume';
};

/** Returns null for an invalid platform, explicit callback, or iOS configuration. */
export function selectLinkCallback({
  platform,
  environment,
  requestedRedirectUri,
  webRedirectMode,
  phoneProfile,
  origin,
  sandboxWebRedirectUri,
  webRedirectUri,
  iosRedirectUri,
  appUrl,
  androidPackageName,
}: LinkCallbackOptions): LinkCallback | null {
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
    if (!iosRedirectUri) return { plaid: {} };
    if (!appUrl) return null;
    try {
      const appOrigin = emailOrigin(appUrl);
      // The iOS build only claims an explicitly configured custom origin.
      if (
        appOrigin === emailOrigin() ||
        iosRedirectUri !== `${appOrigin}${iosCallbackPath}`
      ) return null;
      return { plaid: { redirect_uri: iosRedirectUri } };
    } catch {
      return null;
    }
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
