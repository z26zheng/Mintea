import assert from 'node:assert/strict';
import test from 'node:test';

import { isMxIntegrationInstitutionUrl, readMxIntegrationCoverage } from '../scripts/bank-feed/mx-integration.ts';
import { summarizeMxIntegration } from '../scripts/check-mx-integration.mjs';

const origin = 'https://int-api.mx.com';
const name = 'Fictional River & Harbor Bank';
const guid = 'INS-12345678-1234-1234-1234-123456789abc';
const record = { guid, name, code: 'fictional_river_harbor', self: `/institutions/${guid}`, iso_country_code: 'US',
  status: 'OPERATIONAL', products: ['transactions', 'account_verification'] };
const details = { is_hidden: false, is_disabled_by_client: true, supports_oauth: false, supports_tax_document: null };
const env = { MINTEA_MX_INTEGRATION_CHECK: '1', MINTEA_MX_INTEGRATION_CLIENT_ID: 'fictional-client',
  MINTEA_MX_INTEGRATION_API_KEY: 'fictional-key', MINTEA_MX_INSTITUTION_NAME: name };

function page(institutions, { current_page = 1, per_page = 25, total_entries = institutions.length, total_pages = 1 } = {}) {
  return { institutions, pagination: { current_page, per_page, total_entries, total_pages } };
}

function response(payload, url = '') {
  const result = Response.json(payload);
  Object.defineProperty(result, 'url', { value: String(url) });
  return result;
}

test('opted-in operator check uses only the documented Integration catalog requests and projects a public summary', async () => {
  const requests = [];
  const result = await summarizeMxIntegration(env, async (href, init) => {
    const url = new URL(href);
    requests.push(url);
    assert.equal(url.origin, origin);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.signal.aborted, false);
    assert.deepEqual(init.headers, { Accept: 'application/json', 'Accept-Version': 'v20260929',
      Authorization: `Basic ${Buffer.from('fictional-client:fictional-key').toString('base64')}` });
    if (url.pathname === '/institutions') return response(page([record]), url);
    return response({ institution: { ...record, details, products: [...record.products, 'future_capability'] } }, url);
  });
  assert.equal(requests.length, 2);
  assert.deepEqual(Object.fromEntries(requests[0].searchParams), { name, iso_country_code: 'US', include_blocked_institutions: 'true',
    page: '1', records_per_page: '25' });
  assert.equal(requests[1].href, origin + record.self);
  assert.deepEqual(result, { result: 'observed', environment: 'integration', matchedEntries: 1, exactMatches: 1, unnamedEntries: 0,
    status: 'OPERATIONAL', products: ['account_verification', 'transactions'], unrecognizedProducts: 1,
    accountTypeCoverage: 'not_reported', hidden: false, disabledByClient: true, supportsOAuth: false });
});

test('keeps similar names distinct, completes bounded pages and requires a reviewed GUID for an ambiguous exact name', async () => {
  const second = { ...record, guid: 'INS-fictional-clear', code: 'fictional_clear', self: '/institutions/INS-fictional-clear' };
  const branches = Array.from({ length: 24 }, (_, index) => ({ ...record, name: `${name} Branch ${index}`,
    guid: `INS-branch-${index}`, self: `/institutions/INS-branch-${index}` }));
  const visited = [];
  const transport = async (url) => {
    visited.push(url.pathname + (url.searchParams.get('page') ?? ''));
    if (url.pathname === second.self) return response({ institution: { ...second, details, status: 'UNAVAILABLE' } }, url);
    return url.searchParams.get('page') === '1' ? response(page([record, ...branches], { total_entries: 26, total_pages: 2 }), url)
      : response(page([second], { current_page: 2, total_entries: 26, total_pages: 2 }), url);
  };
  const ambiguous = await readMxIntegrationCoverage({ name, transport });
  assert.deepEqual(ambiguous, { result: 'ambiguous', environment: 'integration', matchedEntries: 26, exactMatches: 2, unnamedEntries: 0,
    accountTypeCoverage: 'not_reported' });
  assert.deepEqual(visited, ['/institutions1', '/institutions2']);
  const reviewed = await readMxIntegrationCoverage({ name, expectedGuid: second.guid, transport });
  assert.equal(reviewed.result, 'observed');
  assert.equal(reviewed.status, 'UNAVAILABLE');
  assert.deepEqual(visited.slice(2), ['/institutions1', '/institutions2', second.self]);
});

test('reports no verified match for absent or similar names without inferring a coverage gap', async () => {
  for (const results of [page([], { total_pages: 0 }), page([]), page([{ ...record, name: `${name} Credit` }])]) {
    const counts = await readMxIntegrationCoverage({ name, transport: async () => response(results) });
    assert.equal(counts.result, 'no_verified_match');
    assert.equal(counts.exactMatches, 0);
    assert.equal(counts.accountTypeCoverage, 'not_reported');
  }
  const unmatchedGuid = await readMxIntegrationCoverage({ name, expectedGuid: 'INS-other', transport: async () => response(page([record])) });
  assert.equal(unmatchedGuid.result, 'no_verified_match');
  assert.equal(unmatchedGuid.exactMatches, 1);
});

test('counts nullable names as nonmatches and requires an exact name even for an independently reviewed GUID', async () => {
  const unnamed = { ...record, guid: 'INS-unnamed', self: '/institutions/INS-unnamed', code: null, name: null };
  const visited = [];
  const transport = async (url) => {
    visited.push(url.pathname);
    return url.pathname === '/institutions' ? response(page([unnamed, record]), url) : response({ institution: { ...record, details } }, url);
  };
  const observed = await readMxIntegrationCoverage({ name, transport });
  assert.equal(observed.result, 'observed');
  assert.equal(observed.matchedEntries, 1);
  assert.equal(observed.unnamedEntries, 1);
  assert.equal(observed.exactMatches, 1);
  const rejected = await readMxIntegrationCoverage({ name, expectedGuid: unnamed.guid, transport });
  assert.equal(rejected.result, 'no_verified_match');
  assert.deepEqual(visited, ['/institutions', record.self, '/institutions']);

  const nameUnavailable = await readMxIntegrationCoverage({ name, transport: async () => response(page([unnamed])) });
  assert.equal(nameUnavailable.result, 'no_verified_match');
  assert.equal(nameUnavailable.matchedEntries, 0);
  assert.equal(nameUnavailable.unnamedEntries, 1);
});

test('rejects mismatched pages, regions, institution records and self links before reporting coverage', async () => {
  const invalidResults = [
    page([record], { current_page: 2 }), page([record], { per_page: 50 }), page([record], { total_entries: 2 }),
    page([record], { total_pages: 2 }), page([record, record]), page([{ ...record, iso_country_code: 'CA' }]),
    page([{ ...record, self: `https://other.example${record.self}` }]), page([{ ...record, self: '/users' }]),
    page([{ ...record, name: 'A different institution' }]), page([{ ...record, name: undefined }]), page([{ ...record, products: ['arbitrary output'] }]),
  ];
  for (const value of [...invalidResults, page([{ ...record, name: null }, record])]) {
    let requests = 0;
    await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => { requests++; return response(value); } }),
      { code: 'invalid_response' });
    assert.equal(requests, 1);
  }
  for (const mismatch of [{ guid: 'INS-other', self: '/institutions/INS-other' }, { code: 'wrong_code' },
    { name: `${name} Other Division` }, { name: null }, { details: { ...details, supports_oauth: 'yes' } }]) {
    await assert.rejects(readMxIntegrationCoverage({ name, transport: async (url) => url.pathname === '/institutions'
      ? response(page([record]), url) : response({ institution: { ...record, details, ...mismatch } }, url) }), { code: 'invalid_response' });
  }
});

test('gives safe guidance for ambiguous MX 404 responses from the catalog or reviewed detail', async () => {
  for (const step of ['/institutions', record.self]) {
    const request = async (href) => {
      const url = new URL(href);
      if (url.pathname === step) return new Response('fictional private body', { status: 404 });
      return response(page([record]), url);
    };
    await assert.rejects(summarizeMxIntegration(env, request), (error) => error.code === 'not_found' &&
      /404/.test(error.message) && /credentials/.test(error.message) && /catalog access/.test(error.message) && !error.message.includes('fictional'));
  }
  const wrongOrigin = new Response('fictional private body', { status: 404 });
  Object.defineProperty(wrongOrigin, 'url', { value: 'https://other.example/institutions' });
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => wrongOrigin }), { code: 'invalid_response' });
});

test('enforces the page, byte, timeout and redirect bounds without leaking response details', async () => {
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => response(page([], { total_entries: 101, total_pages: 5 })) }),
    { code: 'too_large' });
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => new Response('x'.repeat(1_048_577)) }), { code: 'too_large' });
  await assert.rejects(readMxIntegrationCoverage({ name, timeoutMs: 10, transport: () => new Promise(() => {}) }), { code: 'timeout' });
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => response(page([record]), 'https://other.example/institutions') }),
    { code: 'invalid_response' });
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => new Response('fictional body', { status: 302 }) }),
    { code: 'invalid_response' });
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => new Response('fictional body', { status: 429 }) }),
    { code: 'rate_limited' });
  await assert.rejects(readMxIntegrationCoverage({ name, transport: async () => { throw new Error('fictional private debug payload'); } }),
    (error) => error.code === 'unavailable' && !error.message.includes('fictional'));
});

test('requires opt-in, private credential settings, and validated input before sending a request', async () => {
  const refuse = () => assert.fail('invalid settings reached the transport');
  for (const change of [{ MINTEA_MX_INTEGRATION_CHECK: 'yes' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { MINTEA_MX_INTEGRATION_CLIENT_ID: 'broken:id' }, { MINTEA_MX_INTEGRATION_API_KEY: '' },
    { MINTEA_MX_INSTITUTION_NAME: 'bad\nname' }, { MINTEA_MX_INSTITUTION_GUID: 'INS-../users' }]) {
    await assert.rejects(summarizeMxIntegration({ ...env, ...change }, refuse));
  }
  for (const route of ['https://api.mx.com/institutions', 'https://int-api.mx.com.other.example/institutions',
    'https://secret@int-api.mx.com/institutions', `${origin}/institutions#private`, `${origin}/users`,
    `${origin}/institutions/INS-test/credentials`, `${origin}/institutions/INS-test?includes=urls`]) {
    assert.equal(isMxIntegrationInstitutionUrl(new URL(route)), false, route);
  }
});
