import { HttpError } from './http.ts';
import { propertyProviderEnabled, requestPropertyProviderJson } from './propertyProviderHttp.ts';

const PHOTON_URL = 'https://photon.komoot.io/api/';
const CENSUS_URL =
  'https://geocoding.geo.census.gov/geocoder/locations/onelineaddress';
const MAX_MATCHES = 8;
const ADDRESS_UNAVAILABLE = 'Address lookup is unavailable. Enter the address manually.';

type AddressLookupOptions = {
  signal: AbortSignal;
  env?: (name: string) => string | undefined;
  fetcher?: typeof fetch;
};

export type AddressMatch = {
  /** Full standardised address, e.g. "17614 88th Pl NE, Bothell, WA 98011". */
  formatted: string;
  /** Street line only, e.g. "17614 88th Pl NE". */
  line: string;
  city: string | null;
  state: string | null;
  postalCode: string | null;
  latitude: number | null;
  longitude: number | null;
};

// Photon returns state names inconsistently — "WA" for one result and
// "Washington" for the next. RentCast wants a two-letter code.
const STATE_CODES: Record<string, string> = {
  alabama: 'AL', alaska: 'AK', arizona: 'AZ', arkansas: 'AR',
  california: 'CA', colorado: 'CO', connecticut: 'CT', delaware: 'DE',
  'district of columbia': 'DC', florida: 'FL', georgia: 'GA', hawaii: 'HI',
  idaho: 'ID', illinois: 'IL', indiana: 'IN', iowa: 'IA', kansas: 'KS',
  kentucky: 'KY', louisiana: 'LA', maine: 'ME', maryland: 'MD',
  massachusetts: 'MA', michigan: 'MI', minnesota: 'MN', mississippi: 'MS',
  missouri: 'MO', montana: 'MT', nebraska: 'NE', nevada: 'NV',
  'new hampshire': 'NH', 'new jersey': 'NJ', 'new mexico': 'NM',
  'new york': 'NY', 'north carolina': 'NC', 'north dakota': 'ND', ohio: 'OH',
  oklahoma: 'OK', oregon: 'OR', pennsylvania: 'PA', 'rhode island': 'RI',
  'south carolina': 'SC', 'south dakota': 'SD', tennessee: 'TN', texas: 'TX',
  utah: 'UT', vermont: 'VT', virginia: 'VA', washington: 'WA',
  'west virginia': 'WV', wisconsin: 'WI', wyoming: 'WY',
};

function normalizeState(value: string | null | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim();
  if (/^[A-Za-z]{2}$/.test(trimmed)) return trimmed.toUpperCase();
  return STATE_CODES[trimmed.toLowerCase()] ?? trimmed;
}

function addressText(value: unknown, maxLength: number) {
  if (typeof value !== 'string' || /[\u0000-\u001f\u007f]/.test(value)) return null;
  const text = value.trim();
  return text && text.length <= maxLength ? text : null;
}

const KEEP_UPPER = new Set([
  'N', 'S', 'E', 'W', 'NE', 'NW', 'SE', 'SW',
]);

/** Census returns SHOUTING CASE; Photon is already mixed case. */
function titleCase(value: string): string {
  return value
    .split(' ')
    .map((word) => {
      if (KEEP_UPPER.has(word.toUpperCase()) && word.length <= 2) {
        return word.toUpperCase();
      }
      if (/^\d+(ST|ND|RD|TH)$/i.test(word)) return word.toLowerCase();
      return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
    })
    .join(' ');
}

function compose(
  line: string,
  city: string | null,
  state: string | null,
  postalCode: string | null,
): string {
  return [line, city, [state, postalCode].filter(Boolean).join(' ')]
    .filter(Boolean)
    .join(', ');
}

// ------------------------------------------------------------------- Photon

type PhotonResponse = {
  features?: Array<{
    properties?: Record<string, unknown>;
  }>;
};

async function searchPhoton(query: string, options: AddressLookupOptions): Promise<AddressMatch[]> {
  const url = new URL(PHOTON_URL);
  url.searchParams.set('q', query);
  url.searchParams.set('limit', String(MAX_MATCHES));
  // Restricts to house-level hits. Without it the results include cities and
  // unrelated streets from across the country.
  url.searchParams.set('layer', 'house');

  const body = await requestPropertyProviderJson(url, { ...options, timeoutMs: 4_000, maxBytes: 256 * 1024 }) as PhotonResponse | null;
  if (!Array.isArray(body?.features)) throw new Error('Invalid address response.');

  return body.features.slice(0, MAX_MATCHES).flatMap((feature) => {
    const p = feature?.properties ?? {};

    // RentCast is US-only, and a result without a house number can't be
    // valued — no point offering either.
    if (p.countrycode !== 'US') return [];
    const houseNumber = addressText(p.housenumber, 32);
    const street = addressText(p.street, 160);
    if (!houseNumber || !street) return [];

    const line = `${houseNumber} ${street}`;
    const city = addressText(p.city, 100) ?? addressText(p.district, 100);
    const state = normalizeState(addressText(p.state, 40));
    const postalCode = addressText(p.postcode, 16);

    return [
      {
        formatted: compose(line, city, state, postalCode),
        line,
        city,
        state,
        postalCode,
        latitude: null,
        longitude: null,
      },
    ];
  });
}

// ------------------------------------------------------------------- Census

type CensusResponse = {
  result?: {
    addressMatches?: Array<{
      matchedAddress?: unknown;
      addressComponents?: Record<string, unknown>;
    }>;
  };
};

async function searchCensus(query: string, options: AddressLookupOptions): Promise<AddressMatch[]> {
  const url = new URL(CENSUS_URL);
  url.searchParams.set('address', query);
  url.searchParams.set('benchmark', 'Public_AR_Current');
  url.searchParams.set('format', 'json');

  const body = await requestPropertyProviderJson(url, { ...options, timeoutMs: 4_000, maxBytes: 256 * 1024 }) as CensusResponse | null;
  const matches = body?.result?.addressMatches;
  if (!Array.isArray(matches)) throw new Error('Invalid address response.');

  return matches.slice(0, MAX_MATCHES).flatMap((match) => {
    const matchedAddress = addressText(match?.matchedAddress, 300);
    if (!matchedAddress) return [];

    const components = match.addressComponents ?? {};
    const line = titleCase(matchedAddress.split(',')[0]!.trim());
    const cityName = addressText(components.city, 100);
    const city = cityName ? titleCase(cityName) : null;
    const state = normalizeState(addressText(components.state, 40));
    const postalCode = addressText(components.zip, 16);

    return [
      {
        formatted: compose(line, city, state, postalCode),
        line,
        city,
        state,
        postalCode,
        latitude: null,
        longitude: null,
      },
    ];
  });
}

// -------------------------------------------------------------------- entry

export async function searchAddresses(query: string, options: AddressLookupOptions): Promise<AddressMatch[]> {
  const env = options.env ?? ((name) => Deno.env.get(name));
  const photonEnabled = propertyProviderEnabled(env('MINTEA_PROPERTY_PHOTON_ENABLED'));
  const censusEnabled = propertyProviderEnabled(env('MINTEA_PROPERTY_CENSUS_ENABLED'));
  if (!photonEnabled && !censusEnabled) throw new HttpError(503, ADDRESS_UNAVAILABLE);

  let results: AddressMatch[];
  try {
    results = photonEnabled ? await searchPhoton(query, options) : [];
    // Send the address again only after a usable Photon response has no matches.
    if (!results.length && censusEnabled) results = await searchCensus(query, options);
  } catch {
    throw new HttpError(502, ADDRESS_UNAVAILABLE);
  }

  // Two providers, and Photon itself can repeat an address across nearby
  // nodes; dedupe on the composed string.
  const seen = new Set<string>();

  return results.filter((match) => {
    const key = match.formatted.toLowerCase();
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}
