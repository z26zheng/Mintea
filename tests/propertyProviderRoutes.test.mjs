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
const origins = ['First', 'Second', 'Third', 'Fourth', 'Fifth'];
const properties = origins.map((word, index) => ({
  account_id: word,
  address_line: `12 ${word} Street`,
  updated_at: `2026-07-0${index + 1}T00:00:00Z`,
  last_valued_at: null,
  rentcast_consent_at: '2026-07-01T00:00:00Z',
}));

function bulkRoute({ revoked = [], rateLimited = false } = {}) {
  const requested = [];
  const saved = [];
  const rechecked = [];
  const admin = {
    from(table) {
      const filters = new Map();
      const chain = {
        select: () => chain, is: () => chain, in: () => chain, not: () => chain, order: () => chain, update: () => chain,
        eq: (column, value) => { filters.set(column, value); return chain; },
        maybeSingle: async () => {
          if (table === 'household_members') return { data: { user_id: 'owner' } };
          assert.equal(table, 'property_details');
          const property = properties.find(({ account_id }) => account_id === filters.get('account_id'));
          assert.equal(filters.get('updated_at'), property.updated_at);
          rechecked.push(property.account_id);
          return { data: revoked.includes(property.account_id) ? null : { account_id: property.account_id } };
        },
        then: (resolve) => resolve({ data: table === 'accounts' ? properties.map(({ account_id }) => ({ id: account_id })) : properties }),
      };
      return chain;
    },
    rpc: async (name, input) => {
      assert.equal(name, 'save_rentcast_property_value');
      saved.push(input.p_account_id);
      return { error: null };
    },
  };
  let route;
  load('property-value/index.ts', {
    '../_shared/http.ts': http,
    '../_shared/propertyProviderHttp.ts': propertyHttp,
    '../_shared/rentcast.ts': {
      requireRentCast() {},
      fetchValueEstimate: async ({ address }) => {
        requested.push(address);
        if (rateLimited) throw new http.HttpError(429, 'RentCast is limiting requests.');
        return { priceCents: 10000000, lowCents: null, highCents: null };
      },
    },
    '../_shared/supabase.ts': { requireCaller: async () => ({ admin, userId: 'owner', householdId: 'home' }) },
  }, { Deno: { serve: (handler) => { route = handler; } } });
  const run = () => route(new Request('https://mintea.example.test/property-value', { method: 'POST', body: '{}' }));
  return { run, requested, rechecked, saved };
}

test('the legacy property refresh rechecks consent and defers work beyond a bounded batch', async () => {
  const fixture = bulkRoute({ revoked: ['First'] });
  const response = await fixture.run();
  assert.equal(response.headers.get('Cache-Control'), 'private, no-store');
  assert.deepEqual(await response.json(), { refreshed: 2, skipped: 1, failed: 0, deferred: 2, errors: [] });
  assert.deepEqual(fixture.rechecked, ['First', 'Second', 'Third']);
  assert.deepEqual(fixture.requested, ['12 Second Street', '12 Third Street']);
  assert.deepEqual(fixture.saved, ['Second', 'Third']);
});

test('the legacy property refresh stops further provider calls after a rate limit', async () => {
  const fixture = bulkRoute({ rateLimited: true });
  const response = await fixture.run();
  assert.deepEqual(await response.json(), {
    refreshed: 0, skipped: 0, failed: 1, deferred: 4,
    errors: [{ accountId: 'First', message: 'RentCast is limiting requests.' }],
  });
  assert.deepEqual(fixture.requested, ['12 First Street']);
  assert.deepEqual(fixture.saved, []);
});
