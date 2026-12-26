import assert from 'node:assert/strict';
import test from 'node:test';

import {
  isMxIntegrationFixtureUrl, isMxIntegrationInstitutionUrl, readMxIntegrationCoverage, readMxIntegrationFixture,
} from '../scripts/bank-feed/mx-integration.ts';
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

const userGuid = 'USR-10000000-0000-0000-0000-000000000001';
const memberGuid = 'MBR-10000000-0000-0000-0000-000000000002';
const user = { guid: userGuid, self: `/users/${userGuid}`, metadata: 'fictional private user metadata' };
const memberPath = `${user.self}/members/${memberGuid}`;
const accountsPath = `${memberPath}/accounts`;
const institution = { ...record, code: 'mxbank', name: 'MX Bank' };
const member = { guid: memberGuid, self: memberPath, user, institution, details: { is_manual: false },
  member_status: { status: 'CONNECTED', is_being_aggregated: false, error: null, self: `${memberPath}/status` } };
const fixtureInput = { userGuid, memberGuid, institutionCode: institution.code, expectedGuid: institution.guid };
const fixtureSettings = { MINTEA_MX_FIXTURE_USER_GUID: userGuid, MINTEA_MX_FIXTURE_MEMBER_GUID: memberGuid,
  MINTEA_MX_FIXTURE_INSTITUTION_CODE: institution.code };
const fixtureEnv = { ...env, ...fixtureSettings, MINTEA_MX_INTEGRATION_FIXTURE_CHECK: '1' };

function account(number, type = 'CHECKING') {
  const guid = `ACT-2b000000-0000-0000-0000-${String(number).padStart(12, '0')}`;
  return { guid, type, self: `${user.self}/accounts/${guid}`, details: { is_manual: false }, user,
    member: { guid: memberGuid, self: memberPath }, name: 'fictional private account', subtype: 'fictional type detail',
    account_number_display: '9999', current_balance: 99999.99 };
}

function accountPage(accounts, pagination) {
  const { pagination: envelope } = page(accounts, pagination);
  return { accounts, pagination: envelope };
}

test('the opted-in fixture reads one verified member and its complete account pages, returning counts only', async () => {
  const types = ['SAVINGS', 'CREDIT_CARD', 'ANY', null, 'FUTURE_TEST_TYPE'];
  const accounts = Array.from({ length: 26 }, (_, index) => account(index, types[index] === undefined ? 'CHECKING' : types[index]));
  accounts[5] = { ...accounts[5], user: undefined, member: undefined };
  accounts[6] = { ...accounts[6], self: `${accountsPath}/${accounts[6].guid}`, institution };
  accounts[25].member = { ...accounts[25].member, institution };
  const visited = [];
  const result = await summarizeMxIntegration({ ...fixtureEnv, MINTEA_MX_INSTITUTION_NAME: undefined,
    MINTEA_MX_INSTITUTION_GUID: guid }, async (href, init) => {
    const url = new URL(href);
    visited.push(url.pathname + url.search);
    assert.equal(url.origin, origin);
    assert.equal(init.method, 'GET');
    assert.equal(init.redirect, 'error');
    assert.equal(init.cache, 'no-store');
    assert.equal(init.credentials, 'omit');
    assert.equal(init.referrerPolicy, 'no-referrer');
    assert.equal(init.headers['Accept-Version'], 'v20260929');
    assert.equal(init.headers.Authorization, `Basic ${Buffer.from('fictional-client:fictional-key').toString('base64')}`);
    if (url.pathname === memberPath) return response({ member }, url);
    assert.equal(url.pathname, accountsPath);
    return url.searchParams.get('page') === '1' ? response(accountPage(accounts.slice(0, 25), { total_entries: 26, total_pages: 2 }), url)
      : response(accountPage(accounts.slice(25), { current_page: 2, total_entries: 26, total_pages: 2 }), url);
  });
  assert.deepEqual(visited, [memberPath, `${accountsPath}?page=1&records_per_page=25`, `${accountsPath}?page=2&records_per_page=25`]);
  assert.deepEqual(result, { result: 'observed', environment: 'integration', scope: 'fictional_fixture', accounts: 26,
    accountTypes: { CHECKING: 21, CREDIT_CARD: 1, SAVINGS: 1 }, unclassifiedAccounts: 2, unrecognizedAccounts: 1 });
  assert.doesNotMatch(JSON.stringify(result), /private|FUTURE_TEST_TYPE|9999|\b(?:USR|MBR|ACT|INS)-/);
});

test('fixture settings alone leave the catalog operation independent, and bad fixture settings send nothing', async () => {
  for (const change of [{ MINTEA_MX_INTEGRATION_CHECK: '0' }, { NODE_TLS_REJECT_UNAUTHORIZED: '0' },
    { MINTEA_MX_FIXTURE_USER_GUID: 'USR-../directory' }, { MINTEA_MX_FIXTURE_MEMBER_GUID: userGuid },
    { MINTEA_MX_FIXTURE_INSTITUTION_CODE: 'a-real-institution' }, { MINTEA_MX_FIXTURE_INSTITUTION_CODE: undefined }]) {
    let requests = 0;
    await assert.rejects(summarizeMxIntegration({ ...fixtureEnv, ...change }, async () => { requests++; return response({}); }));
    assert.equal(requests, 0);
  }
  const visited = [];
  await summarizeMxIntegration({ ...env, ...fixtureSettings }, async href => {
    const url = new URL(href);
    visited.push(url.pathname);
    return url.pathname === '/institutions' ? response(page([record]), url)
      : response({ institution: { ...record, details } }, url);
  });
  assert.deepEqual(visited, ['/institutions', record.self]);

  for (const url of [`https://api.mx.com${memberPath}`, `${origin}${memberPath}?page=1`, `${origin}${memberPath}/status`,
    `${origin}${accountsPath}?page=5&records_per_page=25`, `${origin}${accountsPath}?page=1&records_per_page=25&includes=feed`,
    `${origin}${accountsPath}?page=1&page=2&records_per_page=25`, `${origin}${memberPath}/account_numbers`,
    `${origin}/users/${memberGuid}/members/${memberGuid}`]) {
    assert.equal(isMxIntegrationFixtureUrl(new URL(url), userGuid, memberGuid), false, url);
  }
});

test('a mismatched, non-test, or unfinished member is rejected before listing accounts', async () => {
  for (const [patch, code] of [
    [{ institution: { ...institution, code: 'a-real-institution' } }, 'fixture_mismatch'],
    [{ institution: { ...institution, guid: 'INS-other', self: '/institutions/INS-other' } }, 'fixture_mismatch'],
    [{ user: { ...user, guid: 'USR-other' } }, 'fixture_mismatch'],
    [{ self: '/users/another/members/another' }, 'fixture_mismatch'],
    [{ details: { is_manual: true } }, 'fixture_not_ready'],
    [{ member_status: { ...member.member_status, status: 'PENDING' } }, 'fixture_not_ready'],
    [{ member_status: { ...member.member_status, is_being_aggregated: true } }, 'fixture_not_ready'],
  ]) {
    const visited = [];
    await assert.rejects(readMxIntegrationFixture({ ...fixtureInput, transport: async url => {
      visited.push(url.pathname);
      return response({ member: { ...member, ...patch } }, url);
    } }), { code });
    assert.deepEqual(visited, [memberPath]);
  }
});

test('fixture pages reject partial or duplicate results, bad references and a changed institution', async () => {
  const accounts = Array.from({ length: 25 }, (_, index) => account(index));
  const fetchPages = (...pages) => readMxIntegrationFixture({ ...fixtureInput, transport: async url =>
    response(url.pathname === memberPath ? { member } : pages.shift(), url) });
  await assert.rejects(fetchPages(accountPage(accounts.slice(0, 24), { total_entries: 26, total_pages: 2 })), { code: 'invalid_response' });
  const upperGuid = accounts[0].guid.toUpperCase();
  const duplicate = { ...accounts[0], guid: upperGuid, self: `${user.self}/accounts/${upperGuid}` };
  for (const second of [accountPage([accounts[0]], { current_page: 2, total_entries: 26, total_pages: 2 }),
    accountPage([duplicate], { current_page: 2, total_entries: 26, total_pages: 2 }),
    accountPage([], { current_page: 2, total_entries: 26, total_pages: 2 }),
    accountPage([account(25)], { current_page: 2, total_entries: 27, total_pages: 2 })]) {
    await assert.rejects(fetchPages(accountPage(accounts, { total_entries: 26, total_pages: 2 }), second), { code: 'invalid_response' });
  }
  for (const patch of [{ self: `${user.self}/transactions/${accounts[0].guid}` },
    { user: { ...user, guid: 'USR-other' } }, { member: { ...accounts[0].member, guid: 'MBR-other' } },
    { institution: { ...institution, code: 'mxcu_oauth' } },
    { member: { ...accounts[0].member, institution: { ...institution, guid: 'INS-other', self: '/institutions/INS-other' } } },
    { details: { is_manual: true } }]) {
    await assert.rejects(fetchPages(accountPage([{ ...accounts[0], ...patch }])), { code: 'fixture_mismatch' });
  }
  await assert.rejects(fetchPages(accountPage([], { total_entries: 101, total_pages: 5 })), { code: 'too_large' });
  assert.deepEqual(await fetchPages(accountPage([], { total_pages: 0 })), { result: 'observed', environment: 'integration',
    scope: 'fictional_fixture', accounts: 0, accountTypes: {}, unclassifiedAccounts: 0, unrecognizedAccounts: 0 });
});

test('fixture reads share one deadline and byte bound across the member and account pages', async () => {
  const visited = [];
  await assert.rejects(readMxIntegrationFixture({ ...fixtureInput, timeoutMs: 20, transport: async url => {
    visited.push(url.pathname);
    if (url.pathname === memberPath) return response({ member }, url);
    return new Promise(() => {});
  } }), { code: 'timeout' });
  assert.deepEqual(visited, [memberPath, accountsPath]);

  const large = 'x'.repeat(600_000);
  await assert.rejects(readMxIntegrationFixture({ ...fixtureInput, transport: async url => url.pathname === memberPath
    ? response({ member: { ...member, metadata: large } }, url)
    : response(accountPage([{ ...account(1), metadata: large }]), url) }), { code: 'too_large' });
});
