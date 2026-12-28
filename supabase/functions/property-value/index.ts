/** One-time estimate requests require disclosure consent. Bulk requests only
 * refresh owned properties with saved consent and a stale valuation. */
import { handler, json, HttpError } from '../_shared/http.ts';
import { externalPropertyLookupsOpen, privatePropertyResponse, readPropertyRequest } from '../_shared/propertyProviderHttp.ts';
import {
  fetchValueEstimate, requireRentCast, reserveRentCastEstimate, RentCastReservationError,
  type RentCastEstimateScope, type ValueEstimateRequest,
} from '../_shared/rentcast.ts';
import { requireCaller, requireCallerSession } from '../_shared/supabase.ts';
import { respondToMonthlyConsent } from './monthlyConsent.ts';

type Body = {
  accountId?: unknown;
  expectedRevision?: unknown;
  address?: unknown;
  propertyType?: unknown;
  bedrooms?: unknown;
  bathrooms?: unknown;
  squareFootage?: unknown;
  providerConsent?: unknown;
  monthly?: unknown;
};

type PropertyRow = {
  account_id: string;
  address_line: string;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  property_type: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  square_footage: number | null;
  last_valued_at: string | null;
  rentcast_consent_at: string | null;
  updated_at: string;
};

const BULK_MIN_AGE_DAYS = 25;
const MAX_BULK_PROPERTIES = 3;
const UUID = /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i;
const PROPERTY_TYPES = new Set(['Single Family', 'Condo', 'Townhouse', 'Multi-Family', 'Manufactured', 'Apartment', 'Land']);

function providerNumber(value: unknown, maximum: number, whole?: boolean) {
  if (value == null) return null;
  if (typeof value !== 'number' || value < (whole ? 1 : 0) || value > maximum ||
      !Number.isInteger(whole ? value : value * 10)) {
    throw new HttpError(400, 'Check the optional property details.');
  }
  return value;
}

function previewInput(body: Body): ValueEstimateRequest {
  if (body.providerConsent !== true) throw new HttpError(400, 'Confirm sharing the address with RentCast to get an estimate.');
  const address = typeof body.address === 'string' ? body.address.trim() : '';
  if (address.length < 7 || address.length > 300 || /[\u0000-\u001f\u007f]/.test(address)) {
    throw new HttpError(400, 'Enter a complete US address.');
  }
  const propertyType = body.propertyType ?? null;
  if (propertyType !== null && (typeof propertyType !== 'string' || !PROPERTY_TYPES.has(propertyType))) {
    throw new HttpError(400, 'Choose a supported property type.');
  }
  return {
    address, propertyType,
    bedrooms: providerNumber(body.bedrooms, 999.9),
    bathrooms: providerNumber(body.bathrooms, 999.9),
    squareFootage: providerNumber(body.squareFootage, 2147483647, true),
  };
}

export type PropertyValueResult = {
  refreshed: number;
  skipped: number;
  failed: number;
  deferred: number;
  errors: Array<{ accountId: string; message: string }>;
};

async function propertyValue(req: Request, allowExternalLookups: boolean) {
  if (req.method !== 'POST') throw new HttpError(405, 'Use POST to request a property estimate.');
  const caller = await requireCaller(req);
  const input = await readPropertyRequest(req);
  const consentAction = Object.hasOwn(input, 'action');
  if (!allowExternalLookups && (!consentAction || input.action === 'allow-monthly-estimates')) {
    return json({ code: 'paused', error: 'Property estimates are paused. Enter the property value manually.' }, 503);
  }
  if (consentAction) {
    return await respondToMonthlyConsent(caller, await requireCallerSession(req, caller), input, req.signal);
  }
  const body: Body = input;
  const { data: member, error: memberError } = await caller.admin.from('household_members')
    .select('user_id').eq('household_id', caller.householdId).eq('user_id', caller.userId).maybeSingle();
  if (memberError || !member) throw new HttpError(403, 'Could not verify this household.');

  const session = await requireCallerSession(req, caller);
  const requestEstimate = (input: ValueEstimateRequest, scope: RentCastEstimateScope) => fetchValueEstimate(input, {
    signal: req.signal,
    reserve: () => reserveRentCastEstimate(caller, session, scope, req.signal),
  });

  if (body.address !== undefined) {
    if (body.accountId !== undefined || body.expectedRevision !== undefined || body.monthly !== undefined) {
      throw new HttpError(400, 'Choose a preview or a saved property.');
    }
    const input = previewInput(body);
    return json({ preview: await requestEstimate(input, { p_mode: 'preview', p_account_id: null, p_expected_updated_at: null }) });
  }

  let accountId: string | undefined;
  if (body.accountId !== undefined) {
    if (typeof body.accountId !== 'string' || !UUID.test(body.accountId)) throw new HttpError(400, 'Choose a property to refresh.');
    if (body.providerConsent !== true) throw new HttpError(400, 'Confirm sharing the address with RentCast to get an estimate.');
    if (typeof body.expectedRevision !== 'string' || !body.expectedRevision) {
      throw new HttpError(409, 'Update Mintea, then reopen and review this property before sending its address.');
    }
    if (body.monthly !== undefined && typeof body.monthly !== 'boolean') throw new HttpError(400, 'Choose how to refresh the estimate.');
    accountId = body.accountId;
  } else if (Object.keys(body).length > 0) {
    throw new HttpError(400, 'Choose how to request a property estimate.');
  }
  requireRentCast();

  const result: PropertyValueResult = { refreshed: 0, skipped: 0, failed: 0, deferred: 0, errors: [] };
  let accounts = caller.admin.from('accounts').select('id')
    .eq('owner_user_id', caller.userId).eq('household_id', caller.householdId)
    .eq('type', 'real_estate').eq('is_manual', true).eq('is_asset', true).eq('currency', 'USD')
    .is('deleted_at', null).is('plaid_item_id', null);
  if (accountId) accounts = accounts.eq('id', accountId);
  const { data: owned, error: accountError } = await accounts;
  if (accountError) throw new HttpError(500, 'Could not load your properties.');
  if (!owned?.length) {
    if (accountId) throw new HttpError(404, 'This property is unavailable for RentCast estimates.');
    return json(result);
  }

  let query = caller.admin.from('property_details').select(
    'account_id,address_line,city,state,postal_code,property_type,bedrooms,bathrooms,square_footage,last_valued_at,rentcast_consent_at,updated_at'
  ).eq('household_id', caller.householdId).in('account_id', owned.map((row) => row.id));
  if (!accountId) query = query.not('rentcast_consent_at', 'is', null).order('updated_at').order('account_id');
  const { data, error } = await query;
  if (error) throw new HttpError(500, 'Could not load property details.');
  if (accountId && !data?.length) throw new HttpError(404, 'Property details are unavailable.');
  // The browser and this worker read the same PostgREST timestamp. Keep
  // microseconds so a change cannot silently reuse an earlier confirmation.
  if (accountId && (data?.length !== 1 || data[0].updated_at !== body.expectedRevision)) {
    throw new HttpError(409, 'The property changed before sending. Review the current details first.');
  }
  if (!data?.length) return json(result);

  let processed = 0;
  let throttled = false;
  for (const property of data as PropertyRow[]) {
    if (!accountId && property.last_valued_at &&
        (Date.now() - Date.parse(property.last_valued_at)) / 86_400_000 < BULK_MIN_AGE_DAYS) {
      result.skipped += 1;
      continue;
    }
    if (req.signal.aborted || (!accountId && (processed >= MAX_BULK_PROPERTIES || throttled))) {
      result.deferred += 1;
      continue;
    }
    processed += 1;

    try {
      const address = [property.address_line, property.city, property.state, property.postal_code]
        .map((part) => part?.trim()).filter(Boolean).join(', ');
      if (address.length < 7 || address.length > 300 || /[\u0000-\u001f\u007f]/.test(address)) {
        throw new HttpError(400, 'The saved address is unavailable for an estimate.');
      }
      const estimate = await requestEstimate({
        address,
        propertyType: property.property_type,
        bedrooms: property.bedrooms,
        bathrooms: property.bathrooms,
        squareFootage: property.square_footage,
      }, { p_mode: accountId ? 'single' : 'bulk', p_account_id: property.account_id, p_expected_updated_at: property.updated_at });
      const { error: saveError } = await caller.admin.rpc('save_rentcast_property_value', {
        p_household_id: caller.householdId,
        p_account_id: property.account_id,
        p_owner_id: caller.userId,
        p_expected_updated_at: property.updated_at,
        p_value_cents: estimate.priceCents,
        p_low_cents: estimate.lowCents,
        p_high_cents: estimate.highCents,
        p_monthly: accountId ? (body.monthly ?? Boolean(property.rentcast_consent_at)) : true,
        p_bulk: !accountId,
      });
      if (saveError) {
        if (saveError.code === '40001') throw new HttpError(409, 'The property changed before the estimate was saved.');
        throw new HttpError(500, 'Could not save the new valuation.');
      }
      result.refreshed += 1;
    } catch (caught) {
      const failure = caught instanceof HttpError ? caught : new HttpError(502, 'RentCast could not return a valuation.');
      if (accountId) throw failure;
      if (req.signal.aborted) {
        result.deferred += 1;
        continue;
      }
      if (failure instanceof RentCastReservationError) {
        if (failure.reason === 'scope_changed') result.skipped += 1;
        else {
          if (failure.reason !== 'in_progress') throttled = true;
          result.deferred += 1;
        }
        continue;
      }
      if (failure.status === 429) throttled = true;
      result.failed += 1;
      result.errors.push({ accountId: property.account_id, message: failure.message });
      await caller.admin.from('property_details').update({ valuation_error: failure.message })
        .eq('account_id', property.account_id).eq('household_id', caller.householdId)
        .eq('updated_at', property.updated_at).not('rentcast_consent_at', 'is', null);
    }
  }

  return json(result);
}

export function propertyValueHandler(allowExternalLookups: boolean) {
  return privatePropertyResponse(handler(async (req) => {
    try {
      return await propertyValue(req, allowExternalLookups);
    } catch (error) {
      if (error instanceof RentCastReservationError) {
        return json({ error: error.message, code: error.reason }, error.status);
      }
      throw error;
    }
  }));
}

Deno.serve(propertyValueHandler(externalPropertyLookupsOpen));
