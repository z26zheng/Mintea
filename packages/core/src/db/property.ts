import { unwrap, type MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import type { AccountVisibility, PropertyDetailsRow } from '../types/database';
import type { Cents } from '../domain/money';
import type { IsoDate } from '../domain/dates';
import type { PropertyType } from '../domain/property';
import type { ValuePreview } from '../property';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function fetchProperties(client: MinteaClient): Promise<PropertyDetailsRow[]> {
  return unwrap(await client.from('property_details').select('*'));
}

export async function fetchProperty(client: MinteaClient, accountId: string): Promise<PropertyDetailsRow | null> {
  const { data, error } = await client.from('property_details').select('*').eq('account_id', accountId).maybeSingle();
  if (error) throw new Error(error.message);
  return data;
}

export type CreatePropertyInput = {
  householdId: string;
  requestId: string;
  name: string;
  addressLine: string;
  city: string;
  state: string;
  postalCode: string;
  propertyType?: PropertyType | null;
  bedrooms?: number | null;
  bathrooms?: number | null;
  squareFootage?: number | null;
  estimatedValueCents: Cents;
  purchasePriceCents?: Cents | null;
  purchaseDate?: IsoDate | null;
  visibility: AccountVisibility;
  expectedReaders?: string[];
  estimate?: ValuePreview;
  monthly?: boolean;
};

export async function createProperty(client: MinteaClient, input: CreatePropertyInput, signal?: RequestSignal) {
  rejectPaymentCardText(input.name);
  const estimate = input.estimate;
  const request = client.rpc('create_property_account', {
    p_household_id: input.householdId,
    p_request_id: input.requestId,
    ...(input.expectedReaders ? { p_expected_readers: input.expectedReaders } : {}),
    p_details: {
      name: input.name,
      address_line: input.addressLine,
      city: input.city,
      state: input.state,
      postal_code: input.postalCode,
      property_type: input.propertyType,
      bedrooms: input.bedrooms,
      bathrooms: input.bathrooms,
      square_footage: input.squareFootage,
      value_cents: input.estimatedValueCents,
      purchase_price_cents: input.purchasePriceCents,
      purchase_date: input.purchaseDate,
      currency: 'USD',
      visibility: input.visibility,
      monthly: input.monthly ?? false,
      estimate: estimate ? { price_cents: estimate.priceCents, low_cents: estimate.lowCents, high_cents: estimate.highCents } : null,
    },
  });
  return unwrap(await (signal ? request.abortSignal(signal) : request).single());
}

/** Saves the current value, manual provenance, and reporting-date snapshot together. */
export async function setPropertyValue(client: MinteaClient, input: {
  householdId: string;
  accountId: string;
  valueCents: Cents;
  expectedUpdatedAt?: string;
}): Promise<void> {
  const { error } = await client.rpc('save_manual_property_value', {
    p_household_id: input.householdId,
    p_account_id: input.accountId,
    p_value_cents: input.valueCents,
    p_expected_updated_at: input.expectedUpdatedAt,
  });
  if (error) throw new Error(error.message);
}

export async function disablePropertyAutoValuation(
  client: MinteaClient,
  input: { accountId: string; householdId: string },
): Promise<void> {
  const { error } = await client.rpc('disable_property_auto_valuation', {
    p_household_id: input.householdId,
    p_account_id: input.accountId,
  });
  if (error) throw new Error(error.message);
}
