import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { createInstitutionCoverageCatalog, routeSavedReconnect } from '../packages/core/src/domain/institutionCoverage.ts';

const fixture = (name) => new URL(`./fixtures/institution-coverage/${name}.json`, import.meta.url);
const baseline = JSON.parse(readFileSync(fixture('baseline'), 'utf8'));
const candidate = JSON.parse(readFileSync(fixture('candidate'), 'utf8'));
const reader = { ownerId: 'fixture-reader', householdId: 'fixture-household' };
const scope = { market: 'US', environment: 'sandbox', asOf: '2026-12-26' };
const request = { ...reader, ...scope, institutionId: 'harbor-lantern', accountType: 'checking' };
const saved = {
  ...reader, connectionId: 'fictional-saved-item', provider: baseline.provider, delivery: 'automatic',
  providerInstitutionId: 'fixture-ins-100', environment: 'sandbox', market: 'US',
  consentExpiresAt: '2026-12-26T00:00:00Z',
};
const catalog = createInstitutionCoverageCatalog([baseline, candidate]);
const compare = (source = catalog, selected = scope) => source.compare(baseline.provider, candidate.provider, selected);

test('compares one verified institution across provider IDs and distinguishes support gaps from missing evidence', () => {
  const report = compare();
  assert.deepEqual(report.rows.map(({ institutionId, accountType, comparison }) => [institutionId, accountType, comparison]), [
    ['harbor-lantern', 'checking', 'overlap'],
    ['harbor-lantern', 'savings', 'candidate-covers-verified-gap'],
    ['harbor-lantern', 'credit-card', 'candidate-only-verified'],
  ]);
  const checking = report.rows[0];
  assert.equal(checking.baseline.providerInstitutionId, 'fixture-ins-100');
  assert.equal(checking.candidate.providerInstitutionId, 'fiction-mapping-9');
  assert.deepEqual(checking.candidate.consent.scopes, ['accounts', 'balances', 'transactions']);
  assert.equal(checking.candidate.verifiedOn, '2026-12-12');
  assert.equal(report.rows[2].baseline.status, 'unverified-coverage');
  assert.doesNotMatch(JSON.stringify(report), /example-.*(?:disclosure|approved)/);
});

test('rejects ambiguous identifiers, unrecognized fields and malformed evidence', () => {
  const first = baseline.institutions[0];
  for (const broken of [
    { ...baseline, apiKey: 'fictional-credential' },
    { ...baseline, authorization: { ...baseline.authorization, checkedOn: '2026-02-30' } },
    { ...baseline, institutions: [{ ...first, providerInstitutionId: 'https://fixture.example/ins' }] },
    { ...baseline, institutions: [first, { ...first, institutionId: 'another-canonical-id' }] },
    { ...baseline, institutions: [first, { ...first, providerInstitutionId: 'different-provider-id' }] },
    { ...baseline, institutions: [{ ...first, accounts: [first.accounts[0], first.accounts[0]] }] },
  ]) assert.throws(() => createInstitutionCoverageCatalog([broken]), /Invalid coverage field/);
  assert.throws(() => createInstitutionCoverageCatalog([baseline, baseline]), /duplicate provider and environment/);
  assert.throws(() => createInstitutionCoverageCatalog([baseline, {
    ...candidate, institutions: [{ ...candidate.institutions[0], name: 'Different institution name' }],
  }]), /conflicting canonical institution names/);
});

test('invalid authorization, stale mappings, stale coverage and stale consent cannot recommend a route', () => {
  assert.throws(() => compare(catalog, { ...scope, asOf: '2027-02-01' }), /authorizations/);
  assert.throws(() => compare(catalog, { ...scope, asOf: '2026-11-30' }), /authorizations/);
  assert.equal(compare(catalog, { ...scope, asOf: '2027-01-01' }).rows[0].baseline.status, 'stale-consent');
  assert.equal(compare(catalog, { ...scope, asOf: '2027-01-08' }).rows[0].baseline.status, 'unverified-coverage');
  const staleMapping = structuredClone(baseline);
  staleMapping.institutions[0].mapping.expiresOn = scope.asOf;
  const changed = createInstitutionCoverageCatalog([staleMapping, candidate]);
  assert.equal(compare(changed).rows[0].baseline.status, 'unverified-mapping');
  assert.deepEqual(changed.reviewNewConnection(request, []).choices.map(({ provider }) => provider), [candidate.provider]);

  const insufficient = structuredClone(candidate);
  insufficient.institutions[0].accounts[0].consent.scopes = ['accounts', 'balances'];
  const withoutTransactions = createInstitutionCoverageCatalog([baseline, insufficient]);
  assert.equal(compare(withoutTransactions).rows[0].candidate.status, 'activity-not-authorized');
  assert.deepEqual(withoutTransactions.reviewNewConnection(request, []).choices.map(({ provider }) => provider), [baseline.provider]);
});

test('markets and environments isolate the same provider ID, and names never establish identity', () => {
  const production = structuredClone(candidate);
  production.environment = 'production';
  production.institutions[0].name = 'Different environment mapping';
  const ca = structuredClone(candidate.institutions[0]);
  ca.market = 'CA';
  ca.institutionId = 'harbor-lantern-ca';
  const sameName = structuredClone(candidate.institutions[0]);
  sameName.institutionId = 'unrelated-harbor';
  sameName.providerInstitutionId = 'fictionally-unrelated';
  const many = createInstitutionCoverageCatalog([baseline, production, {
    ...candidate, institutions: [...candidate.institutions, ca, sameName],
  }]);
  assert.throws(() => compare(many, { ...scope, environment: 'production' }), /distinct provider lists for the requested environment/);
  assert.ok(compare(many, { ...scope, market: 'CA' }).rows.every(({ institutionId }) => institutionId === ca.institutionId));
  const similar = compare(many).rows.filter(({ name }) => name === sameName.name);
  assert.deepEqual([...new Set(similar.map(({ institutionId }) => institutionId))], ['harbor-lantern', 'unrelated-harbor']);
  const other = many.reviewNewConnection({ ...request, institutionId: sameName.institutionId }, [saved]);
  assert.equal(other.choices[0].overlap, 'none');
  assert.equal(many.reviewNewConnection({ ...request, environment: 'production' }, [saved]).choices[0].overlap, 'none');
});

test('the reader may choose an alternate, review overlaps, and never reuses a stale consent review', () => {
  const review = catalog.reviewNewConnection(request, [], baseline.provider);
  assert.equal(review.recommended.provider, baseline.provider);
  const alternative = review.choices.find(({ provider }) => provider === candidate.provider);
  const accept = { reviewKey: alternative.reviewKey, overlapReviewed: false };
  assert.equal(catalog.confirmNewConnection(request, [], accept).provider, candidate.provider);
  assert.equal(catalog.confirmNewConnection(request, [saved], { ...accept, overlapReviewed: true }), null);
  const newReview = catalog.reviewNewConnection(request, [saved], candidate.provider).recommended;
  assert.equal(newReview.overlap, 'possible');
  assert.equal(catalog.confirmNewConnection(request, [saved], { reviewKey: newReview.reviewKey, overlapReviewed: false }), null);
  assert.equal(catalog.confirmNewConnection(request, [saved], { reviewKey: newReview.reviewKey, overlapReviewed: 'false' }), null);
  assert.equal(catalog.confirmNewConnection(request, [saved], { reviewKey: newReview.reviewKey, overlapReviewed: true }).provider, candidate.provider);

  for (const field of ['consent', 'coverage']) {
    const renewed = structuredClone(candidate);
    renewed.institutions[0].accounts[0][field].expiresOn = '2027-01-16';
    const refreshed = createInstitutionCoverageCatalog([baseline, renewed]);
    assert.ok(refreshed.reviewNewConnection(request, [], candidate.provider).recommended);
    assert.equal(refreshed.confirmNewConnection(request, [], accept), null);
  }

  const changedConsent = structuredClone(candidate);
  changedConsent.institutions[0].accounts[0].consent.revision = 'replacement-disclosure';
  const changed = createInstitutionCoverageCatalog([baseline, changedConsent]);
  assert.equal(changed.confirmNewConnection(request, [], accept), null);
  assert.equal(catalog.confirmNewConnection({ ...request, asOf: '2027-01-10' }, [], accept), null);
  assert.equal(catalog.confirmNewConnection({ ...request, ownerId: 'other-reader' }, [], accept), null);
});

test('overlap review checks saved IDs in both directions, treats unknown IDs conservatively and scopes by reader', () => {
  const candidateSaved = { ...saved, provider: candidate.provider, providerInstitutionId: 'fiction-mapping-9' };
  assert.equal(catalog.reviewNewConnection(request, [candidateSaved], baseline.provider).recommended.overlap, 'possible');
  assert.equal(catalog.reviewNewConnection({ ...request, accountType: 'savings' }, [candidateSaved]).recommended.overlap, 'possible');
  assert.equal(catalog.reviewNewConnection(request, [{ ...saved, providerInstitutionId: null }]).recommended.overlap, 'unverified');
  assert.equal(catalog.reviewNewConnection(request, [{ ...saved, environment: null }]).recommended.overlap, 'unverified');
  assert.equal(catalog.reviewNewConnection(request, [{ ...saved, market: 'unknown' }]).recommended.overlap, 'unverified');
  assert.equal(catalog.reviewNewConnection(request, [{ ...saved, provider: 'unknown' }]).recommended.overlap, 'unverified');
  for (const separate of [
    { ownerId: 'other-reader' }, { householdId: 'other-household' }, { market: 'CA' },
  ]) assert.equal(catalog.reviewNewConnection(request, [{ ...saved, ...separate }]).recommended.overlap, 'none');
});

test('reconnect pins the saved provider and environment while reviewed import stays outside automatic routing', () => {
  const timestamp = Date.parse('2026-12-26T00:00:00Z');
  const plaid = { ...saved, provider: 'plaid', environment: 'production', providerInstitutionId: null };
  assert.deepEqual(routeSavedReconnect(plaid, reader, timestamp), {
    connectionId: saved.connectionId, provider: 'plaid', environment: 'production', consent: 'expired',
  });
  for (const consentExpiresAt of [null, '2028', '2027-02-30T12:00:00Z', '2027-04-25T00:00:00', 'not a date']) {
    assert.equal(routeSavedReconnect({ ...plaid, consentExpiresAt }, reader, timestamp).consent, 'unverified');
  }
  assert.equal(routeSavedReconnect({ ...plaid, consentExpiresAt: '2027-03-01T10:25:10.001Z' }, reader, timestamp).consent, 'current');
  assert.equal(routeSavedReconnect(plaid, { ...reader, ownerId: 'other-reader' }, timestamp), null);
  assert.equal(routeSavedReconnect({ ...plaid, environment: null }, reader, timestamp), null);
  assert.equal(routeSavedReconnect({ ...plaid, provider: 'simplefin', delivery: 'reviewed-import' }, reader, timestamp), null);
  const imports = createInstitutionCoverageCatalog([baseline, { ...candidate, delivery: 'reviewed-import' }]);
  assert.equal(compare(imports).rows[0].candidate.status, 'reviewed-import');
  assert.equal(imports.reviewNewConnection(request, [], candidate.provider).recommended.provider, baseline.provider);
});

test('the offline CLI prints scoped results and rejects an environment mismatch without a partial report', () => {
  const cli = fileURLToPath(new URL('../scripts/compare-institution-coverage.mjs', import.meta.url));
  const run = (environment) => spawnSync(process.execPath, [
    '--no-warnings', '--experimental-strip-types', cli, '--market', 'US', '--environment', environment,
    '--as-of', scope.asOf, fileURLToPath(fixture('baseline')), fileURLToPath(fixture('candidate')),
  ], { encoding: 'utf8' });
  const result = run('sandbox');
  assert.equal(result.status, 0, result.stderr);
  assert.deepEqual(JSON.parse(result.stdout).totals, {
    overlap: 1, 'candidate-covers-verified-gap': 1, 'candidate-only-verified': 1,
  });
  assert.doesNotMatch(result.stdout, /example-approved|Juniper Bridge/);
  const wrongEnvironment = run('production');
  assert.equal(wrongEnvironment.status, 1);
  assert.equal(wrongEnvironment.stdout, '');
  assert.match(wrongEnvironment.stderr, /requested environment/);
});
