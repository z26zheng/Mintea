import { deepStrictEqual as equal, ok, rejects } from 'node:assert/strict';
import { createClient } from 'npm:@supabase/supabase-js@2.120.1';
import { HttpError } from './http.ts';
import { searchAddresses } from './geocode.ts';
import { fetchValueEstimate, reserveRentCastEstimate } from './rentcast.ts';
import { privatePropertyResponse, PropertyProviderError, readPropertyRequest, requestPropertyProviderJson } from './propertyProviderHttp.ts';

const address = '12 Example Way, Seattle, WA';
const photonKey = 'MINTEA_PROPERTY_PHOTON_ENABLED';
const censusKey = 'MINTEA_PROPERTY_CENSUS_ENABLED';
const rentCastKey = 'MINTEA_PROPERTY_RENTCAST_ENABLED';

function provider(settings: Record<string, string | undefined>, ...responses: Response[]) {
  const calls: { url: URL; headers: Headers }[] = [];
  const fetcher: typeof fetch = (input, options) => {
    equal(options?.redirect, 'error');
    equal(options?.cache, 'no-store');
    equal(options?.referrerPolicy, 'no-referrer');
    equal(options?.credentials, 'omit');
    ok(options?.signal);
    calls.push({ url: new URL(String(input)), headers: new Headers(options?.headers) });
    const response = responses.shift();
    return response ? Promise.resolve(response) : Promise.reject(new Error(address));
  };
  let reservations = 0;
  return { calls, fetcher, env: (name: string) => settings[name], signal: new AbortController().signal,
    reserve: () => { reservations++; return Promise.resolve(Date.now() + 10_000); },
    reservations: () => reservations };
}

const noMatches = () => Response.json({ features: [] });
const censusMatch = () => Response.json({
  result: { addressMatches: [{
    matchedAddress: '12 EXAMPLE WAY, SEATTLE, WA, 98101',
    addressComponents: { city: 'SEATTLE', state: 'WA', zip: '98101' },
    coordinates: { x: -122.33, y: 47.60 },
  }] },
});
const isHttpError = (status: number, message: RegExp) => (error: unknown) =>
  error instanceof HttpError && error.status === status && message.test(error.message) && !error.message.includes(address);

Deno.test('each address provider requires an explicit enablement before it receives a lookup', async () => {
  const disabled = provider({ [photonKey]: 'TRUE', [censusKey]: 'false' });
  await rejects(searchAddresses(address, disabled), isHttpError(503, /Enter the address manually/));
  equal(disabled.calls, []);

  const photon = provider({ [photonKey]: 'true' }, noMatches());
  equal(await searchAddresses(address, photon), []);
  equal(photon.calls.map(({ url }) => [url.hostname, url.searchParams.get('q')]), [['photon.komoot.io', address]]);

  const census = provider({ [censusKey]: 'true' }, censusMatch());
  const matches = await searchAddresses(address, census);
  equal(census.calls.map(({ url }) => [url.hostname, url.searchParams.get('address')]), [['geocoding.geo.census.gov', address]]);
  equal(matches, [{
    line: '12 Example Way', city: 'Seattle', state: 'WA', postalCode: '98101',
    formatted: '12 Example Way, Seattle, WA 98101', latitude: null, longitude: null,
  }]);
});

Deno.test('Census only gets a follow-up after an enabled Photon returns a valid response with no usable match', async () => {
  const settings = { [photonKey]: 'true', [censusKey]: 'true' };
  const photonMatch = Response.json({ features: [{
    geometry: { coordinates: [-122.33, 47.6] },
    properties: { housenumber: '12', street: 'Example Way', city: 'Seattle', state: 'Washington', postcode: '98101', countrycode: 'US' },
  }] });
  const success = provider(settings, photonMatch);
  equal((await searchAddresses(address, success))[0].latitude, null);
  equal(success.calls.map(({ url }) => url.hostname), ['photon.komoot.io']);

  const noMatch = provider(settings, noMatches(), censusMatch());
  equal((await searchAddresses(address, noMatch)).length, 1);
  equal(noMatch.calls.map(({ url }) => url.hostname), ['photon.komoot.io', 'geocoding.geo.census.gov']);

  for (const reply of [
    Response.redirect('https://example.test/redirect?query=' + encodeURIComponent(address)),
    Response.json({ error: address }, { status: 429 }),
    Response.json({ error: address }),
  ]) {
    const failed = provider(settings, reply);
    await rejects(searchAddresses(address, failed), isHttpError(502, /Enter the address manually/));
    equal(failed.calls.map(({ url }) => url.hostname), ['photon.komoot.io']);
  }
});

Deno.test('a legacy RentCast key does not enable disclosure, and estimates return only the necessary price fields', async () => {
  for (const settings of [{ RENTCAST_API_KEY: 'fixture' }, { [rentCastKey]: 'true', RENTCAST_API_KEY: ' ' }]) {
    const disabled = provider(settings);
    await rejects(fetchValueEstimate({ address }, disabled), isHttpError(503, /Enter the property value manually/));
    equal(disabled.calls, []);
    equal(disabled.reservations(), 0);
  }

  const settings = { [rentCastKey]: 'true', RENTCAST_API_KEY: 'fixture' };
  const enabled = provider(settings, Response.json({
    price: 500000.33, priceRangeLow: 490000, priceRangeHigh: 510000,
    formattedAddress: address, latitude: 47.60, longitude: -122.33,
  }));
  equal(await fetchValueEstimate({ address, bedrooms: 3, propertyType: 'Single Family' }, enabled), {
    priceCents: 50000033, lowCents: 49000000, highCents: 51000000,
    formattedAddress: null, latitude: null, longitude: null,
  });
  const [call] = enabled.calls;
  equal(enabled.reservations(), 1);
  equal(call.url.origin + call.url.pathname, 'https://api.rentcast.io/v1/avm/value');
  equal([...call.url.searchParams.entries()], [['address', address], ['propertyType', 'Single Family'], ['bedrooms', '3']]);
  equal(call.headers.get('X-Api-Key'), 'fixture');
  const throttled = provider(settings, Response.json({ error: address }, { status: 429 }));
  await rejects(fetchValueEstimate({ address }, throttled), isHttpError(429, /Enter the value manually/));
  equal(throttled.calls.length, 1);
  equal(throttled.reservations(), 1);
});

Deno.test('RentCast never dispatches an expired, malformed, denied or abandoned reservation', async () => {
  const settings = { [rentCastKey]: 'true', RENTCAST_API_KEY: 'fixture' };
  const session = { p_session_id: 'fixture-session', p_aal: 'aal1' };
  const scope = { p_mode: 'preview', p_account_id: null, p_expected_updated_at: null } as const;
  for (const [response, status] of [
    [{ status: 'limited', expires_at: null }, 429],
    [{ status: 'scope_changed', expires_at: null }, 409],
    [{ status: 'paused', expires_at: null }, 503],
    [{ status: 'granted', expires_at: 'expired' }, 503],
    [{ status: 'granted', expires_at: '2000-01-01T00:00:00Z' }, 503],
    [{ status: 'unknown', expires_at: new Date(Date.now() + 30_000).toISOString() }, 503],
  ] as const) {
    const upstream = provider(settings);
    const admin = createClient('https://fixture-db.example.test', 'fixture', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (input, init) => {
        equal(new URL(String(input)).pathname, '/rest/v1/rpc/claim_rentcast_estimate');
        equal(JSON.parse(String(init?.body)), { p_owner_id: 'fixture-owner', p_household_id: 'fixture-home', ...session, ...scope });
        ok(init?.signal);
        return Promise.resolve(Response.json(response));
      } },
    });
    await rejects(fetchValueEstimate({ address }, { ...upstream, reserve: () =>
      reserveRentCastEstimate({ admin, userId: 'fixture-owner', householdId: 'fixture-home' }, session, scope, upstream.signal),
    }), (error: unknown) => error instanceof HttpError && error.status === status);
    equal(upstream.calls, []);
  }

  const late = provider(settings);
  const originalTimeout = AbortSignal.timeout;
  const deadline = new AbortController();
  try {
    AbortSignal.timeout = (timeout) => {
      equal(timeout, 3_000);
      return deadline.signal;
    };
    const admin = createClient('https://fixture-db.example.test', 'fixture', {
      auth: { persistSession: false, autoRefreshToken: false },
      global: { fetch: (_input, init) => {
        ok(init?.signal);
        deadline.abort();
        equal(init.signal.aborted, true);
        return Promise.resolve(Response.json({ status: 'granted', expires_at: new Date(Date.now() + 30_000).toISOString() }));
      } },
    });
    await rejects(fetchValueEstimate({ address }, { ...late, reserve: () =>
      reserveRentCastEstimate({ admin, userId: 'fixture-owner', householdId: 'fixture-home' }, session, scope, late.signal),
    }), isHttpError(503, /Enter the property value manually/));
    equal(late.calls, []);
  } finally {
    AbortSignal.timeout = originalTimeout;
  }
});

Deno.test('private property requests and provider responses reject oversized streamed bodies', async () => {
  const props = provider({}, Response.json({ ignored: address }, { headers: { 'Content-Length': '1000' } }));
  const url = new URL('https://example.test/property');
  const upstreamError = (error: unknown) => error instanceof PropertyProviderError && error.status === 502 &&
    !error.message.includes('example.test');
  await rejects(requestPropertyProviderJson(url, { ...props, timeoutMs: 1000, maxBytes: 32 }), upstreamError);
  const streamed = provider({}, Response.json({ ignored: address.repeat(3) }));
  await rejects(requestPropertyProviderJson(url, { ...streamed, timeoutMs: 1000, maxBytes: 32 }), upstreamError);

  const request = (body: string) => new Request(url, { method: 'POST', body });
  equal(await readPropertyRequest(request('{}')), {});
  await rejects(readPropertyRequest(request('[]')), isHttpError(400, /valid property request/));
  await rejects(readPropertyRequest(request(JSON.stringify({ query: address.repeat(200) }))), isHttpError(413, /too large/));
  const privateRoute = privatePropertyResponse(async () => Response.json({ error: 'Unavailable' }, { status: 503 }));
  const output = await privateRoute(request('{}'));
  equal(output.status, 503);
  equal(output.headers.get('Cache-Control'), 'private, no-store');
  equal(output.headers.get('X-Content-Type-Options'), 'nosniff');
});

Deno.test('the upstream deadline cancels a provider body that stalls after its headers', async () => {
  let cancelled = false;
  const props = provider({}, new Response(new ReadableStream({
    cancel() { cancelled = true; },
  })));
  const keepAlive = setTimeout(() => {}, 1000);
  try {
    await rejects(requestPropertyProviderJson(new URL('https://example.test/property'), {
      ...props, timeoutMs: 20, maxBytes: 32,
    }), PropertyProviderError);
    ok(cancelled);
  } finally {
    clearTimeout(keepAlive);
  }
});
