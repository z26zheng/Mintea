/** Explicit address lookup through Photon and the US Census Geocoder. */
import { handler, json, readJson, HttpError } from '../_shared/http.ts';
import { searchAddresses } from '../_shared/geocode.ts';
import { requireCaller } from '../_shared/supabase.ts';

type Body = { query?: unknown; providerConsent?: unknown };

Deno.serve(
  handler(async (req) => {
    // Still gated on a session: this is an authenticated app, and an open
    // proxy is an invitation to use us as free geocoding infrastructure.
    await requireCaller(req);

    const { query, providerConsent } = await readJson<Body | null>(req) ?? {};
    if (providerConsent !== true) {
      throw new HttpError(400, 'Confirm sharing this query with the address lookup providers.');
    }
    const trimmed = typeof query === 'string' ? query.trim() : '';

    // Low, because the primary provider does prefix matching — "17614 88th"
    // is enough to find a house. Below four characters it's all noise.
    if (trimmed.length < 4) return json({ matches: [] });

    if (trimmed.length > 200) {
      throw new HttpError(400, 'That address is too long');
    }

    return json({ matches: await searchAddresses(trimmed) });
  }),
);
