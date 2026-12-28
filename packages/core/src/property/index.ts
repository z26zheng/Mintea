/**
 * Client-side wrappers around the property Edge Functions.
 *
 * The app never calls RentCast directly — the API key lives in the function,
 * for the same reason the Plaid secret does.
 */
import { invokeFunction, type MinteaClient } from '../db/client';

// Keep address lookup and estimate offers out of the market-review release.
export const externalPropertyLookupsOpen: boolean = false;

type RequestSignal = Parameters<typeof invokeFunction>[4];

export type PropertyValueResult = {
  refreshed: number;
  skipped: number;
  failed: number;
  deferred?: number;
  errors: Array<{ accountId: string; message: string }>;
};

export type AddressMatch = {
  /** Full standardised address, e.g. "17614 88th Pl NE, Bothell, WA 98011". */
  formatted: string;
  /** Street line only. */
  line: string;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
};

export type ValuePreview = {
  priceCents: number;
  lowCents: number | null;
  highCents: number | null;
  formattedAddress: string | null;
  latitude: number | null;
  longitude: number | null;
};

/**
 * Sends one explicitly approved address search to the geocoding providers.
 */
export const searchAddresses = (client: MinteaClient, query: string) =>
  invokeFunction<{ matches: AddressMatch[] }>(client, 'address-search', {
    query,
    providerConsent: true,
  }).then((result) => result.matches);

/**
 * Values an address without saving anything, so the add flow can show a real
 * number before the user commits. Costs one RentCast call.
 */
export const previewPropertyValue = (
  client: MinteaClient,
  input: {
    address: string;
    propertyType?: string | null;
    bedrooms?: number | null;
    bathrooms?: number | null;
    squareFootage?: number | null;
  },
  signal?: RequestSignal,
) =>
  invokeFunction<{ preview: ValuePreview }>(client, 'property-value', {
    ...input,
    providerConsent: true,
  }, undefined, signal).then((result) => result.preview);

/**
 * Re-values a saved property from the AVM.
 *
 * An individual request identifies the exact version the owner reviewed.
 * Omit the selection for a bounded batch of older, opted-in properties.
 */
export const refreshPropertyValue = (
  client: MinteaClient,
  selection?: { accountId: string; expectedRevision: string; monthly: boolean },
  signal?: RequestSignal,
) =>
  invokeFunction<PropertyValueResult>(
    client,
    'property-value',
    selection ? { ...selection, providerConsent: true } : {},
    undefined,
    signal,
  );
