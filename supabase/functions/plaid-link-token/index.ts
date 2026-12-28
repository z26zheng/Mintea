/**
 * Creates a Plaid Link token.
 *
 * Two modes:
 *  - New connection: no `itemId`, requests the `transactions` product. An
 *    optional E.164 `phoneNumber` selects a specific Plaid returning-user
 *    profile for this Link session.
 *  - Update mode: `itemId` given, passes that Item's access token so Link
 *    re-authenticates the existing connection instead of creating a duplicate.
 */
import { handler, HttpError, json, readJson } from '../_shared/http.ts';
import { liveBankSetupOpen } from '../_shared/bankLaunchScope.ts';
import { plaid, requireEnv } from '../_shared/plaid.ts';
import { permitsNewPlaidEnrollment, permitsPaidPlaidEnrollment, plaidDispatchBefore, plaidEnrollmentPausedResponse, plaidRepairPausedResponse } from '../_shared/plaidEnrollment.ts';
import {
  minteaAndroidPackageName,
  plaidCallbackReleaseHeaders,
  selectLinkCallback,
} from '../_shared/plaidLinkCallback.ts';
import {
  householdPlaidEnvironment,
  loadItemForCaller,
  requireCaller,
  requireCallerSession,
  type SupabaseClient,
} from '../_shared/supabase.ts';

type Body = {
  itemId?: string;
  redirectUri?: unknown;
  iosRedirectUri?: unknown;
  webRedirectMode?: unknown;
  phoneNumber?: string;
  platform?: 'ios' | 'android' | 'web';
};

/**
 * Package name registered with Plaid for the Android app. It has to be sent on
 * every Android Link session and has to match the Dashboard entry exactly, or
 * OAuth institutions refuse to hand the user back.
 */
const ANDROID_PACKAGE_NAME = Deno.env.get('PLAID_ANDROID_PACKAGE_NAME') ??
  minteaAndroidPackageName;

const iosRedirectUri = Deno.env.get('PLAID_IOS_REDIRECT_URI');
const appUrl = Deno.env.get('MINTEA_APP_URL');

type LinkTokenCreateResponse = {
  link_token: string;
  expiration: string;
};

const reservationUuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const liveLinkToken = /^link-production-[A-Za-z0-9_-]{1,256}$/;
const utcExpiration = /^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(?:Z|\+00:00)$/;
const maximumLinkLifetimeMs = (4 * 60 * 60 + 30) * 1000;
const initialTransactionDays = 90;

type LinkScope = { p_owner_id: string; p_household_id: string; p_session_id: string; p_aal: string };

async function registerTimedLink(
  admin: SupabaseClient,
  scope: LinkScope,
  reservationId: string,
  response: LinkTokenCreateResponse | null,
): Promise<boolean> {
  const linkToken = response?.link_token;
  const expiration = response?.expiration;
  if (typeof linkToken !== 'string' || liveLinkToken.exec(linkToken)?.[0] !== linkToken ||
      typeof expiration !== 'string') return false;
  const parsed = utcExpiration.exec(expiration);
  if (!parsed || parsed[0] !== expiration) return false;
  const expiresAt = Date.parse(expiration);
  const now = Date.now();
  const latest = now + maximumLinkLifetimeMs;
  if (!(expiresAt > now && expiresAt <= latest) ||
      (expiresAt === latest && /[1-9]/.test(parsed[2]?.slice(3) ?? ''))) return false;
  const expiresAtIso = new Date(expiresAt).toISOString();
  // Date.parse accepts some dates by rolling them into the following month.
  if (expiresAtIso.slice(0, 19) !== parsed[1]) return false;

  try {
    const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(linkToken));
    const fingerprint = Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
    const { data, error } = await admin.rpc('register_plaid_pilot_link', {
      ...scope,
      p_reservation_id: reservationId,
      p_link_fingerprint: fingerprint,
      p_expires_at: expiresAtIso,
    });
    return !error && data === true && expiresAt > Date.now();
  } catch {
    return false;
  }
}

Deno.serve(
  handler(async (req) => {
    const caller = await requireCaller(req);
    const body = await readJson<Body>(req);

    // Server-side, from the household. Anything the client sent about an
    // environment is ignored — there is no request field for it by design.
    const environment = await householdPlaidEnvironment(caller);
    if (!body.itemId && environment === 'production' && !liveBankSetupOpen) {
      return plaidEnrollmentPausedResponse();
    }
    const allowPilot = !body.itemId && permitsNewPlaidEnrollment(environment, caller.userId);
    const allowPaid = !body.itemId && permitsPaidPlaidEnrollment(environment);
    if (!body.itemId && !allowPilot && !allowPaid) {
      return plaidEnrollmentPausedResponse();
    }

    const countryCodes = (Deno.env.get('PLAID_COUNTRY_CODES') ?? 'US')
      .split(',')
      .map((code) => code.trim())
      .filter(Boolean);

    // Plaid posts here when new transactions are ready. Publicly reachable and
    // JWT-verified inside the webhook function itself.
    const webhook = `${requireEnv('SUPABASE_URL')}/functions/v1/plaid-webhook`;

    let phoneNumber: string | undefined;

    if (body.phoneNumber !== undefined) {
      if (
        typeof body.phoneNumber !== 'string' ||
        !/^\+[1-9]\d{7,14}$/.test(body.phoneNumber)
      ) {
        throw new HttpError(
          400,
          'Enter a valid phone number including its country code',
        );
      }

      if (body.itemId) {
        throw new HttpError(
          400,
          'A different phone number cannot be used while reconnecting an existing institution',
        );
      }

      phoneNumber = body.phoneNumber;
    }

    const request: Record<string, unknown> = {
      user: {
        client_user_id: caller.userId,
        ...(phoneNumber ? { phone_number: phoneNumber } : {}),
      },
      client_name: 'Mintea',
      language: 'en',
      country_codes: countryCodes,
      webhook,
    };

    let linkEnvironment = environment;

    if (body.itemId) {
      const item = await loadItemForCaller(caller, body.itemId);
      if (item.plaidEnvironment === 'production' && !liveBankSetupOpen) return plaidRepairPausedResponse();
      // Update mode: `products` must be omitted or Plaid rejects the request.
      request.access_token = item.accessToken;
      // Re-authenticating an existing Item must use the environment that Item
      // was created in. It matches the household's today, but an Item outlives
      // any later change to the household flag.
      linkEnvironment = item.plaidEnvironment;
    } else {
      // An institution's country does not establish the reader's residence.
      // This request never offers new Production links outside the US.
      if (environment === 'production') request.country_codes = ['US'];
      request.products = ['transactions'];
      request.transactions = { days_requested: initialTransactionDays };
    }

    const callback = selectLinkCallback({
      platform: body.platform,
      environment: linkEnvironment,
      requestedRedirectUri: body.redirectUri,
      requestedIosRedirectUri: body.iosRedirectUri,
      webRedirectMode: body.webRedirectMode,
      phoneProfile: phoneNumber !== undefined,
      origin: req.headers.get('Origin'),
      sandboxWebRedirectUri: Deno.env.get('PLAID_SANDBOX_WEB_REDIRECT_URI'),
      webRedirectUri: Deno.env.get('PLAID_REDIRECT_URI'),
      iosRedirectUri,
      appUrl,
      androidPackageName: ANDROID_PACKAGE_NAME,
    });

    if (!callback) {
      if (body.platform === 'ios' && body.redirectUri === undefined) {
        throw new HttpError(
          503,
          'Plaid Link for iOS is temporarily unavailable',
        );
      }
      throw new HttpError(400, 'Invalid Plaid Link redirect URI');
    }

    const newLiveLink = !body.itemId && linkEnvironment === 'production';
    let dispatchBefore: number | undefined;
    let reservation: { id: string; scope: LinkScope } | undefined;
    if (newLiveLink) {
      const session = await requireCallerSession(req, caller);
      const scope = { p_owner_id: caller.userId, p_household_id: caller.householdId, ...session };
      req.signal.throwIfAborted();
      const claimStartedAt = performance.now();
      try {
        const request = allowPaid
          ? caller.admin.rpc('claim_plaid_live_link_v3', { ...scope, p_allow_pilot: allowPilot })
          : caller.admin.rpc('claim_plaid_pilot_link_v2', scope);
        const { data: claim, error } = await request.single<{ admitted: boolean; dispatch_budget_ms: number | null; reservation_id: string | null }>();
        if (error || claim?.admitted !== true) return plaidEnrollmentPausedResponse();
        const { dispatch_budget_ms: budgetMs, reservation_id: id } = claim;
        if (budgetMs !== null || id !== null || !allowPilot) {
          if (typeof id !== 'string' || id.length !== 36 || !reservationUuid.test(id)) return plaidEnrollmentPausedResponse();
          dispatchBefore = plaidDispatchBefore(budgetMs, claimStartedAt);
          if (dispatchBefore === undefined || performance.now() >= dispatchBefore) return plaidEnrollmentPausedResponse();
          reservation = { id, scope };
        }
      } catch {
        return plaidEnrollmentPausedResponse();
      }
    }

    let response: LinkTokenCreateResponse;
    try {
      response = await plaid<LinkTokenCreateResponse>(
        '/link/token/create',
        { ...request, ...callback.plaid },
        linkEnvironment,
        newLiveLink ? req.signal : undefined,
        dispatchBefore,
      );
    } catch (error) {
      if (reservation !== undefined) return plaidEnrollmentPausedResponse();
      throw error;
    }

    if (reservation && !await registerTimedLink(caller.admin, reservation.scope, reservation.id, response)) {
      return plaidEnrollmentPausedResponse();
    }
    if (!response.link_token) {
      throw new HttpError(502, 'Plaid did not return a link token');
    }

    const reply = json({
      linkToken: response.link_token,
      expiration: response.expiration,
      ...(callback.acceptedRedirectUri
        ? { redirectUri: callback.acceptedRedirectUri }
        : {}),
      ...(callback.acceptedIosRedirectUri !== undefined
        ? { iosRedirectUri: callback.acceptedIosRedirectUri }
        : {}),
      ...(callback.acceptedWebRedirectMode
        ? { webRedirectMode: callback.acceptedWebRedirectMode }
        : {}),
    });
    reply.headers.set('Cache-Control', 'private, no-store');
    return reply;
  }, plaidCallbackReleaseHeaders({
    androidPackageName: ANDROID_PACKAGE_NAME,
    iosRedirectUri,
    appUrl,
  })),
);
