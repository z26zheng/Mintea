import { HttpError } from './http.ts';
import { PropertyProviderError, propertyProviderEnabled, requestPropertyProviderJson } from './propertyProviderHttp.ts';
import type { Caller } from './supabase.ts';

const BASE_URL = 'https://api.rentcast.io/v1';
const ESTIMATE_UNAVAILABLE = 'RentCast estimates are unavailable. Enter the property value manually.';
const RESERVATION_TIMEOUT_MS = 3_000;

const reservationFailures = {
  scope_changed: [409, 'The property or account access changed. Review it before refreshing.'],
  in_progress: [409, 'An estimate is already in progress. Reload the property before requesting another estimate, or enter a value manually.'],
  paused: [503, ESTIMATE_UNAVAILABLE],
  limited: [429, 'The property estimate allowance is exhausted. Enter the property value manually.'],
  unavailable: [503, ESTIMATE_UNAVAILABLE],
} as const;

export class RentCastReservationError extends HttpError {
  constructor(readonly reason: keyof typeof reservationFailures) {
    const [status, message] = reservationFailures[reason];
    super(status, message);
  }
}

export type RentCastEstimateScope = { p_mode: 'preview'; p_account_id: null; p_expected_updated_at: null } |
  { p_mode: 'single' | 'bulk'; p_account_id: string; p_expected_updated_at: string };

export async function reserveRentCastEstimate(
  { userId, householdId, admin }: Caller,
  session: { p_session_id: string; p_aal: string },
  scope: RentCastEstimateScope,
  signal: AbortSignal,
): Promise<number> {
  const deadline = AbortSignal.any([signal, AbortSignal.timeout(RESERVATION_TIMEOUT_MS)]);
  if (deadline.aborted) throw new RentCastReservationError('unavailable');
  const { data, error } = await admin.rpc('claim_rentcast_estimate', {
    p_owner_id: userId, p_household_id: householdId, ...session, ...scope,
  }).abortSignal(deadline).single<{ status: string; expires_at: string | null }>();
  if (deadline.aborted || error || !data) throw new RentCastReservationError('unavailable');
  if (data.status === 'paused' || data.status === 'limited' || data.status === 'scope_changed' || data.status === 'in_progress') {
    throw new RentCastReservationError(data.status);
  }
  if (data.status !== 'granted' || typeof data.expires_at !== 'string') throw new RentCastReservationError('unavailable');
  return Date.parse(data.expires_at);
}

export function requireRentCast(env = (name: string) => Deno.env.get(name)) {
  const key = env('RENTCAST_API_KEY')?.trim();
  if (!propertyProviderEnabled(env('MINTEA_PROPERTY_RENTCAST_ENABLED')) || !key) {
    throw new HttpError(503, ESTIMATE_UNAVAILABLE);
  }
  return key;
}

export type ValueEstimate = {
  /** Point estimate, in cents. */
  priceCents: number;
  lowCents: number | null;
  highCents: number | null;
  formattedAddress: string | null;
  latitude: number | null;
  longitude: number | null;
};

export type ValueEstimateRequest = {
  address: string;
  propertyType?: string | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  squareFootage?: number | null;
};

/** RentCast returns dollars as floats; this is where they become exact cents. */
const toCents = (dollars: number): number => Math.round(dollars * 100);

export async function fetchValueEstimate(
  request: ValueEstimateRequest,
  options: { signal: AbortSignal; reserve: () => Promise<number>; env?: (name: string) => string | undefined; fetcher?: typeof fetch },
): Promise<ValueEstimate> {
  const apiKey = requireRentCast(options.env);

  const params = new URLSearchParams({ address: request.address });

  // Only send attributes the user actually supplied. RentCast looks up the
  // rest itself, and guessing would make the estimate worse, not better.
  if (request.propertyType) params.set('propertyType', request.propertyType);
  if (request.bedrooms != null) params.set('bedrooms', String(request.bedrooms));
  if (request.bathrooms != null) {
    params.set('bathrooms', String(request.bathrooms));
  }
  if (request.squareFootage != null) {
    params.set('squareFootage', String(request.squareFootage));
  }

  if (options.signal.aborted) throw new RentCastReservationError('unavailable');
  const expiresAt = await options.reserve();
  if (options.signal.aborted || !Number.isFinite(expiresAt) || Date.now() >= expiresAt) {
    throw new RentCastReservationError('unavailable');
  }

  let body: { price?: number; priceRangeLow?: number; priceRangeHigh?: number } | null;
  try {
    const url = new URL(`${BASE_URL}/avm/value`);
    url.search = params.toString();
    body = await requestPropertyProviderJson(url, {
      ...options, headers: { 'X-Api-Key': apiKey }, timeoutMs: 8_000, maxBytes: 512 * 1024,
    }) as typeof body;
  } catch (error) {
    const status = error instanceof PropertyProviderError ? error.status : 502;
    throw new HttpError(status === 404 || status === 429 ? status : 502, describeFailure(status));
  }

  const priceCents = typeof body?.price === 'number' ? toCents(body.price) : 0;
  if (!Number.isSafeInteger(priceCents) || priceCents <= 0) {
    throw new HttpError(
      404,
      'No valuation available for that address. Check the address, or set the value manually.',
    );
  }

  const low = typeof body?.priceRangeLow === 'number' ? toCents(body.priceRangeLow) : null;
  const high = typeof body?.priceRangeHigh === 'number' ? toCents(body.priceRangeHigh) : null;
  return {
    priceCents,
    lowCents: low !== null && Number.isSafeInteger(low) && low >= 0 && low <= priceCents ? low : null,
    highCents: high !== null && Number.isSafeInteger(high) && high >= priceCents ? high : null,
    formattedAddress: null,
    latitude: null,
    longitude: null,
  };
}

/** Turns RentCast's status codes into something worth showing a user. */
function describeFailure(status: number): string {
  switch (status) {
    case 401:
      return ESTIMATE_UNAVAILABLE;
    case 404:
      return 'No property found at that address. Check it, or set the value manually.';
    case 429:
      return 'RentCast is limiting requests. Enter the value manually or try again later.';
    default:
      return 'RentCast could not return an estimate. Enter the property value manually or try again later.';
  }
}
