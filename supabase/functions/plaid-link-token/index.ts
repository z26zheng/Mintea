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
import { plaid, PlaidDispatchWindowClosed, requireEnv } from '../_shared/plaid.ts';
import { permitsNewPlaidEnrollment, plaidDispatchBefore, plaidEnrollmentPausedResponse } from '../_shared/plaidEnrollment.ts';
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

Deno.serve(
  handler(async (req) => {
    const caller = await requireCaller(req);
    const body = await readJson<Body>(req);

    // Server-side, from the household. Anything the client sent about an
    // environment is ignored — there is no request field for it by design.
    const environment = await householdPlaidEnvironment(caller);
    if (!body.itemId && !permitsNewPlaidEnrollment(environment, caller.userId)) {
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
      // Update mode: `products` must be omitted or Plaid rejects the request.
      request.access_token = item.accessToken;
      // Re-authenticating an existing Item must use the environment that Item
      // was created in. It matches the household's today, but an Item outlives
      // any later change to the household flag.
      linkEnvironment = item.plaidEnvironment;
    } else {
      request.products = ['transactions'];
      request.transactions = { days_requested: 730 };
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
    if (newLiveLink) {
      const session = await requireCallerSession(req, caller);
      req.signal.throwIfAborted();
      const claimStartedAt = performance.now();
      const { data: claim, error } = await caller.admin.rpc('claim_plaid_pilot_link_v2', {
        p_owner_id: caller.userId, p_household_id: caller.householdId, ...session,
      }).single<{ admitted: boolean; dispatch_budget_ms: number | null }>();
      if (error || claim?.admitted !== true) return plaidEnrollmentPausedResponse();
      dispatchBefore = plaidDispatchBefore(claim.dispatch_budget_ms, claimStartedAt);
      if (dispatchBefore !== undefined && performance.now() >= dispatchBefore) return plaidEnrollmentPausedResponse();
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
      if (dispatchBefore !== undefined && error instanceof PlaidDispatchWindowClosed) return plaidEnrollmentPausedResponse();
      throw error;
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
