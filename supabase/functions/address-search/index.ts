/** Explicit address lookup through Photon and the US Census Geocoder. */
import { handler, json, HttpError } from '../_shared/http.ts';
import { searchAddresses } from '../_shared/geocode.ts';
import { requireCaller } from '../_shared/supabase.ts';
import { externalPropertyLookupsOpen, privatePropertyResponse, readPropertyRequest } from '../_shared/propertyProviderHttp.ts';

export function addressSearchHandler(allowExternalLookups: boolean) {
  return privatePropertyResponse(handler(async (req) => {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST to search for an address.');
    // Still gated on a session: this is an authenticated app, and an open
    // proxy is an invitation to use us as free geocoding infrastructure.
    await requireCaller(req);
    if (!allowExternalLookups) throw new HttpError(503, 'Address lookup is paused. Enter the address manually.');

    const { query, providerConsent } = await readPropertyRequest(req);
    if (providerConsent !== true) {
      throw new HttpError(400, 'Confirm sharing this query with the address lookup providers.');
    }
    const trimmed = typeof query === 'string' ? query.trim() : '';

    // Low, because the primary provider does prefix matching — "17614 88th"
    // is enough to find a house. Below four characters it's all noise.
    if (trimmed.length < 4) return json({ matches: [] });

    if (trimmed.length > 200 || /[\u0000-\u001f\u007f]/.test(trimmed)) {
      throw new HttpError(400, 'Enter a street address, city, and state in up to 200 characters.');
    }

    return json({ matches: await searchAddresses(trimmed, { signal: req.signal }) });
  }));
}

Deno.serve(addressSearchHandler(externalPropertyLookupsOpen));
