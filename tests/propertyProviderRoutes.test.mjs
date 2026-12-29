import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

function load(path, modules = {}, globals = {}) {
  const source = readFileSync(new URL(`../supabase/functions/${path}`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, {
    compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 },
  });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)((id) => modules[id], exports, ...Object.values(globals));
  return exports;
}

const http = load('_shared/http.ts', { './release.ts': { workerRelease: 'fixture' } });
const propertyHttp = load('_shared/propertyProviderHttp.ts', { './http.ts': http });
const providerEnv = { MINTEA_PROPERTY_RENTCAST_ENABLED: 'true', RENTCAST_API_KEY: 'fixture-only' };
const rentcast = load('_shared/rentcast.ts', { './http.ts': http, './propertyProviderHttp.ts': propertyHttp });
const origins = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
const properties = origins.map((word, index) => ({
  account_id: 'a0000000-0000-4000-8000-00000000000' + (index + 1),
  address_line: `12 ${word} Street`,
  updated_at: `2026-07-0${index + 1}T00:00:00Z`,
  last_valued_at: null,
  rentcast_consent_at: '2026-07-01T00:00:00Z',
}));

function valuationRoute({
  revoked = [], pending = [], rateLimited = false, budget = 'granted', settings = providerEnv, useReleaseHold = false,
} = {}) {
  const env = (name) => settings[name];
  const requested = [];
  const saved = [];
  const claims = [];
  const valuationErrors = [];
  const tables = [];
  const admin = {
    from(table) {
      tables.push(table);
      const filters = new Map();
      const lists = new Map();
      const chain = {
        select: () => chain, is: () => chain, not: () => chain, order: () => chain,
        in: (column, values) => { lists.set(column, values); return chain; },
        update: (value) => { valuationErrors.push(value); return chain; },
        eq: (column, value) => { filters.set(column, value); return chain; },
        maybeSingle: async () => {
          if (table === 'household_members') return { data: { user_id: 'owner' } };
          assert.fail('A separate pre-dispatch property permission read does not grant a reservation');
        },
        then: (resolve) => {
          const key = table === 'accounts' ? 'id' : 'account_id';
          const included = properties.filter(({ account_id }) => (!filters.has(key) || filters.get(key) === account_id)
            && (!lists.has(key) || lists.get(key).includes(account_id)));
          resolve({ data: table === 'accounts' ? included.map(({ account_id }) => ({ id: account_id })) : included });
        },
      };
      return chain;
    },
    rpc(name, input) {
      if (name === 'claim_rentcast_estimate') {
        claims.push(input);
        assert.equal(input.p_owner_id, 'owner');
        assert.equal(input.p_household_id, 'home');
        assert.equal(input.p_session_id, 'current-session');
        assert.equal(input.p_aal, 'aal2');
        const property = properties.find(({ account_id }) => account_id === input.p_account_id);
        assert.equal(input.p_expected_updated_at, property?.updated_at ?? null);
        const status = revoked.includes(input.p_account_id) ? 'scope_changed'
          : pending.includes(input.p_account_id) ? 'in_progress' : budget;
        return { abortSignal: (signal) => {
          assert.equal(signal.aborted, false);
          return { single: async () => ({ data: { status, expires_at: new Date(Date.now() + 30_000).toISOString() } }) };
        } };
      }
      assert.equal(name, 'save_rentcast_property_value');
      saved.push(input.p_account_id);
      return Promise.resolve({ error: null });
    },
  };
  let route;
  const { propertyValueHandler } = load('property-value/index.ts', {
    '../_shared/http.ts': http,
    '../_shared/propertyProviderHttp.ts': propertyHttp,
    '../_shared/rentcast.ts': {
      ...rentcast,
      requireRentCast: () => rentcast.requireRentCast(env),
      fetchValueEstimate: (input, options) => rentcast.fetchValueEstimate(input, {
        ...options, env,
        fetcher: async (url) => {
          assert.equal(url.origin, 'https://api.rentcast.io');
          requested.push(url.searchParams.get('address'));
          return rateLimited ? Response.json({}, { status: 429 }) : Response.json({ price: 100000 });
        },
      }),
    },
    '../_shared/supabase.ts': {
      requireCaller: async () => ({ admin, userId: 'owner', householdId: 'home' }),
      requireCallerSession: async () => ({ p_session_id: 'current-session', p_aal: 'aal2' }),
    },
  }, { Deno: { serve: (handler) => { route = handler; } } });
  if (!useReleaseHold) route = propertyValueHandler(true);
  const run = (body = {}) => route(new Request('https://mintea.example.test/property-value', { method: 'POST', body: JSON.stringify(body) }));
  return { run, requested, claims, saved, valuationErrors, tables };
}

test('released workers reject legacy searches, estimates, batches and monthly opt-ins before provider work', async () => {
  const valuation = valuationRoute({ useReleaseHold: true });
  for (const body of [
    {},
    { address: '12 Fictional Street' },
    { address: '12 Fictional Street, Austin, TX, 78701', providerConsent: true, bedrooms: 3 },
    { accountId: properties[0].account_id, monthly: true },
    { accountId: properties[0].account_id, expectedRevision: properties[0].updated_at, providerConsent: true, monthly: true },
    { action: 'allow-monthly-estimates', accountId: properties[0].account_id, version: 'rentcast-monthly-us-fixture',
      expectedRevision: properties[0].updated_at, requestId: 'a0000000-0000-4000-8000-000000000009' },
  ]) {
    const response = await valuation.run(body);
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.deepEqual(await response.json(), { code: 'paused', error: 'Property estimates are paused. Enter the property value manually.' });
  }
  assert.deepEqual(valuation.tables, []);
  assert.deepEqual(valuation.claims, []);
  assert.deepEqual(valuation.requested, []);
  assert.deepEqual(valuation.saved, []);

  let addressRoute;
  const lookups = [];
  const { addressSearchHandler } = load('address-search/index.ts', {
    '../_shared/http.ts': http, '../_shared/propertyProviderHttp.ts': propertyHttp,
    '../_shared/supabase.ts': { requireCaller: async () => {} },
    '../_shared/geocode.ts': { searchAddresses: async query => { lookups.push(query); return []; } },
  }, { Deno: { serve: (handler) => { addressRoute = handler; } } });
  const request = (body) => new Request('https://mintea.example.test/address-search', { method: 'POST', body: JSON.stringify(body) });
  for (const body of [{ query: '12 Fictional' }, { query: '12 Fictional Street', providerConsent: true }]) {
    const response = await addressRoute(request(body));
    assert.equal(response.status, 503);
    assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
    assert.doesNotMatch(await response.text(), /Fictional/);
  }
  assert.deepEqual(lookups, []);
  const syntheticAddressRoute = addressSearchHandler(true);
  assert.equal((await syntheticAddressRoute(request({ query: '12 Fictional Street' }))).status, 400);
  assert.deepEqual(lookups, []);
  assert.equal((await syntheticAddressRoute(request({ query: ' 12 Fictional Street ', providerConsent: true }))).status, 200);
  assert.deepEqual(lookups, ['12 Fictional Street']);
});

test('bulk property refresh rechecks consent in every claim and defers work beyond the batch', async () => {
  const fixture = valuationRoute({ revoked: [properties[0].account_id] });
  const response = await fixture.run();
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), { refreshed: 2, skipped: 1, failed: 0, deferred: 2, errors: [] });
  assert.deepEqual(fixture.claims.map(({ p_mode, p_account_id }) => [p_mode, p_account_id]),
    properties.slice(0, 3).map(({ account_id }) => ['bulk', account_id]));
  assert.deepEqual(fixture.requested, ['12 Second Street', '12 Third Street']);
  assert.deepEqual(fixture.saved, properties.slice(1, 3).map(({ account_id }) => account_id));
});

test('the legacy property refresh stops further provider calls after a rate limit', async () => {
  const fixture = valuationRoute({ rateLimited: true });
  const response = await fixture.run();
  assert.deepEqual(await response.json(), {
    refreshed: 0, skipped: 0, failed: 1, deferred: 4,
    errors: [{ accountId: properties[0].account_id, message: 'RentCast is limiting requests. Enter the value manually or try again later.' }],
  });
  assert.deepEqual(fixture.requested, ['12 First Street']);
  assert.deepEqual(fixture.saved, []);
  assert.equal(fixture.claims.length, 1);
});

test('address preview and a single-property refresh cannot dispatch on a budget denial', async () => {
  const preview = { address: '12 Preview Street', providerConsent: true };
  const single = { accountId: properties[0].account_id, expectedRevision: properties[0].updated_at, providerConsent: true };
  for (const [body, mode, account] of [[preview, 'preview', null], [single, 'single', single.accountId]]) {
    const denied = valuationRoute({ budget: 'limited' });
    const response = await denied.run(body);
    assert.equal(response.status, 429);
    const error = await response.json();
    assert.equal(error.code, 'limited');
    assert.match(error.error, /Enter the property value manually/);
    assert.deepEqual(denied.claims.map(({ p_mode, p_account_id }) => [p_mode, p_account_id]), [[mode, account]]);
    assert.deepEqual(denied.requested, []);
    assert.deepEqual(denied.saved, []);
  }
  const granted = valuationRoute();
  assert.equal((await granted.run(preview)).status, 200);
  assert.deepEqual(granted.requested, [preview.address]);
  assert.deepEqual(granted.saved, []);
  assert.equal((await granted.run(single)).status, 200);
  assert.deepEqual(granted.requested, [preview.address, properties[0].address_line]);
  assert.deepEqual(granted.saved, [single.accountId]);
  assert.equal(granted.claims.length, 2);
});

test('a disabled or unconfigured RentCast worker returns a confirmed pause before claiming or dispatching', async () => {
  for (const settings of [
    { RENTCAST_API_KEY: 'fixture-only' },
    { MINTEA_PROPERTY_RENTCAST_ENABLED: 'true' },
  ]) {
    const fixture = valuationRoute({ settings });
    const property = properties[0];
    for (const body of [
      { address: '12 Preview Street', providerConsent: true },
      { accountId: property.account_id, expectedRevision: property.updated_at, providerConsent: true },
    ]) {
      const response = await fixture.run(body);
      assert.equal(response.status, 503);
      const result = await response.json();
      assert.equal(result.code, 'paused');
      assert.match(result.error, /Enter the property value manually/);
    }
    assert.deepEqual(fixture.claims, []);
    assert.deepEqual(fixture.requested, []);
    assert.deepEqual(fixture.saved, []);
  }
});

test('only the saved property revision the owner reviewed can spend a request or disclose an address', async () => {
  const fixture = valuationRoute();
  const body = { accountId: properties[0].account_id, providerConsent: true };
  const oldClientResponse = await fixture.run({ ...body, monthly: false });
  assert.equal(oldClientResponse.status, 409);
  assert.match((await oldClientResponse.json()).error, /Update Mintea/);
  for (const expectedRevision of [null, '', '2026-07-01T00:00:00.000001Z', properties[1].updated_at]) {
    const response = await fixture.run({ ...body, expectedRevision });
    assert.equal(response.status, 409);
  }
  assert.equal((await fixture.run({ ...body, address: '12 Preview Street' })).status, 400);
  assert.deepEqual(fixture.claims, []);
  assert.deepEqual(fixture.requested, []);
  assert.deepEqual(fixture.saved, []);
});

test('bulk budget exhaustion defers refresh without replacing a current valuation or error', async () => {
  const fixture = valuationRoute({ budget: 'limited' });
  const response = await fixture.run();
  assert.deepEqual(await response.json(), { refreshed: 0, skipped: 0, failed: 0, deferred: 5, errors: [] });
  assert.equal(fixture.claims.length, 1);
  assert.deepEqual(fixture.requested, []);
  assert.deepEqual(fixture.saved, []);
  assert.deepEqual(fixture.valuationErrors, []);
});

test('an ongoing estimate defers that property and bulk can still refresh other properties', async () => {
  const first = properties[0];
  const fixture = valuationRoute({ pending: [first.account_id] });
  const single = await fixture.run({ accountId: first.account_id, expectedRevision: first.updated_at, providerConsent: true });
  assert.equal(single.status, 409);
  assert.equal((await single.json()).code, 'in_progress');
  assert.deepEqual(fixture.requested, []);

  const batch = await fixture.run();
  assert.deepEqual(await batch.json(), { refreshed: 2, skipped: 0, failed: 0, deferred: 3, errors: [] });
  assert.deepEqual(fixture.requested, ['12 Second Street', '12 Third Street']);
  assert.deepEqual(fixture.valuationErrors, []);
});
