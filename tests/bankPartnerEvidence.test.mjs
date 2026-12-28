import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, symlinkSync, truncateSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { checkBankPartnerEvidence } from '../scripts/check-bank-partner-evidence.mjs';

const epoch = Date.now();
const day = offset => new Date(epoch + offset * 86_400_000).toISOString().slice(0, 10);
const groups = ['approval', 'activity', 'withdrawal', 'deletion', 'costs'];
const result = reason => ({
  status: reason ? 'blocked' : 'evidence-consistent', reason, productionAccessVerified: false, activationAllowed: false,
});
const check = ({ baseline, candidate, review }) => checkBankPartnerEvidence(baseline, candidate, review, day(0));

function fixture(provider = 'finicity', balances = true) {
  function list(name, slug) {
    const url = new URL(`./fixtures/institution-coverage/${name}.json`, import.meta.url);
    const data = JSON.parse(readFileSync(url, 'utf8'), (key, value) =>
      key === 'checkedOn' ? day(-30) : key === 'expiresOn' ? day(10) : value);
    return { ...data, provider: slug, environment: 'production' };
  }
  const baseline = list('baseline', 'plaid');
  const candidate = list('candidate', provider);
  const bank = candidate.institutions[0];
  bank.providerInstitutionId = provider === 'mx' ? 'INS-fictional-harbor' : '900000000000008';
  const account = bank.accounts[1]; // Savings is the only explicit gap in the fictional Plaid list.
  if (!balances) account.consent.scopes = ['accounts', 'transactions'];
  const scope = { provider, environment: 'production', market: 'US', tenant: 'ref-fiction-tenant',
    pilot: 'ref-fiction-pilot', catalog: candidate.authorization.reference, institutionId: bank.institutionId,
    providerInstitutionId: bank.providerInstitutionId, accountType: account.type,
    consentRevision: account.consent.revision, billingUnit: 'ref-example-unit', scopes: account.consent.scopes };
  let sequence = 0;
  function group(offset, outcomes) {
    return { scope: structuredClone(scope), checkedOn: day(offset), expiresOn: day(7),
      receipts: Object.fromEntries(Object.entries(outcomes).map(([name, outcome]) => [
        name, { outcome, reference: `ref-fiction-${++sequence}` },
      ])) };
  }
  const bill = { from: day(-22), through: day(-6), unit: 'ref-example-unit', currency: 'USD', units: '7', totalMinor: '125' };
  const review = {
    version: 1, kind: 'private-review',
    approval: group(-23, {
      company: 'approved', purpose: 'personal-finance-approved', tenant: provider === 'mx' ? 'production-tenant' : 'production-project',
      link: provider === 'mx' ? 'aggregation-approved' : 'connect-approved',
      accounts: 'approved', transactions: 'approved', ...(balances && { balances: 'approved' }), terms: 'contracted',
    }),
    activity: group(-20, {
      institution: 'production-institution', subject: provider === 'mx' ? 'production-member' : 'active-customer',
      consent: 'owner-household-bound',
      accounts: 'read', debit: 'matched', credit: 'matched', dates: 'matched', pagination: 'complete',
      pendingToPosted: 'matched', correction: 'matched', interruptedRefresh: 'recovered', ...(balances && { balances: 'matched' }),
    }),
    withdrawal: group(-17, { consent: 'withdrawn', futureReads: 'blocked', remoteAccess: 'revoked', localAccess: 'removed' }),
    deletion: group(-15, { localData: 'deleted', providerData: 'deletion-confirmed', retention: 'reviewed' }),
    costs: { ...group(-5, { usage: 'metered', invoice: 'final', reconciliation: 'matched' }),
      expected: bill, invoiced: { ...bill } },
  };
  return { baseline, candidate, review };
}

function blocked(change, provider = 'finicity') {
  const input = fixture(provider);
  change(input);
  const actual = check(input);
  assert.equal(actual.status, 'blocked', String(change));
  assert.ok(actual.reason);
  assert.deepEqual(actual, result(actual.reason));
}

test('a complete fictional review covers one scope and still cannot authorize production', () => {
  for (const provider of ['finicity', 'mx']) {
    for (const balances of [false, true]) assert.deepEqual(check(fixture(provider, balances)), result(null));
  }
  blocked(({ review }) => { review.kind = 'fixture'; });
  blocked(input => { input.review = { status: 'testing_customer_verified' }; });
  blocked(input => { input.review = { result: 'observed', products: ['transactions'] }; }, 'mx');
});

test('no sandbox, MX Integration, reviewed import or unsupported provider can stand in for native approval', () => {
  for (const provider of ['plaid', 'simplefin', 'simplefin-bridge', 'teller', 'mastercard', 'fixture-candidate']) {
    blocked(() => {}, provider);
  }
  for (const provider of ['finicity', 'mx']) {
    const testEnv = provider === 'finicity' ? 'sandbox' : 'integration';
    for (const list of ['baseline', 'candidate']) {
      blocked(input => { input[list].environment = testEnv; }, provider);
      blocked(input => { input[list].delivery = 'reviewed-import'; }, provider);
    }
    blocked(({ review }) => { for (const key of groups) review[key].scope.environment = testEnv; }, provider);
    blocked(({ review }) => { review.approval.receipts.tenant.outcome = testEnv; }, provider);
    blocked(({ review }) => { review.activity.receipts.institution.outcome = provider === 'mx' ? 'mxbank' : 'finbank'; }, provider);
    blocked(({ candidate, review }) => {
      const otherId = provider === 'mx' ? '4321' : 'INS-foreign';
      candidate.institutions[0].providerInstitutionId = otherId;
      for (const key of groups) review[key].scope.providerInstitutionId = otherId;
    }, provider);
    blocked(({ review }) => { review.activity.receipts.subject.outcome = provider === 'mx' ? 'test-member' : 'testing'; }, provider);
  }
  for (const provider of ['finicity', 'mx']) {
    const input = fixture(provider);
    for (const list of [input.baseline, input.candidate]) list.institutions[0].market = 'CA';
    for (const group of groups) input.review[group].scope.market = 'CA';
    assert.equal(check(input).status, provider === 'mx' ? 'evidence-consistent' : 'blocked');
  }
});

test('only a documented Plaid gap with current mapping, account evidence and matching consent qualifies', () => {
  for (const catalog of ['baseline', 'candidate']) {
    blocked(input => { input[catalog].authorization.expiresOn = day(0); });
    blocked(input => { input[catalog].institutions[0].mapping.checkedOn = day(-1); });
    blocked(input => { input[catalog].institutions[0].accounts[1].coverage.expiresOn = day(-8); });
    blocked(input => { input[catalog].institutions.pop(); input[catalog].institutions.push(input[catalog].institutions[0]); });
  }
  blocked(({ baseline }) => { baseline.institutions[0].accounts = []; });
  blocked(({ baseline }) => { baseline.institutions[0].accounts[1].supported = true; });
  blocked(({ candidate }) => { candidate.authorization.reference = 'another-catalog'; });
  blocked(({ baseline, candidate }) => { baseline.authorization.reference = candidate.authorization.reference; });
  blocked(({ candidate }) => { candidate.institutions[0].providerInstitutionId = 'another-institution'; });
  blocked(({ candidate }) => { candidate.institutions[0].accounts[1].consent = null; });
  for (const values of [{ revision: 'changed' }, { expiresOn: day(0) }, { scopes: ['transactions'] },
    { scopes: ['accounts', 'transactions'] }, { scopes: ['accounts', 'balances', 'transactions', 'identity'] }]) {
    blocked(({ candidate }) => Object.assign(candidate.institutions[0].accounts[1].consent, values));
  }
  blocked(({ candidate, review }) => {
    candidate.institutions[0].accounts[1].consent.scopes = ['transactions'];
    for (const group of groups) review[group].scope.scopes = ['transactions'];
  });
});

test('receipts must be independent, successful and bound to the same pilot, tenant, product and bank', () => {
  for (const key of groups) {
    const { receipts, scope } = fixture().review[key];
    for (const field of Object.keys(scope)) blocked(({ review }) => { review[key].scope[field] = 'ref-different'; });
    for (const name of Object.keys(receipts)) {
      blocked(({ review }) => { delete review[key].receipts[name]; });
      blocked(({ review }) => { review[key].receipts[name].outcome = 'pending'; });
      blocked(({ review }) => { review[key].receipts[name].reference = null; });
    }
    blocked(({ review }) => { review[key].expiresOn = day(0); });
    blocked(({ review }) => { review[key].checkedOn = day(1); });
    blocked(({ review }) => { review[key].checkedOn = '2026-02-29'; });
  }
  blocked(({ review }) => { review.deletion.checkedOn = day(-18); });
  blocked(({ review }) => { review.approval.checkedOn = day(-19); });
  blocked(({ review }) => { review.withdrawal.checkedOn = day(-21); });
  blocked(({ review }) => { review.costs.receipts.invoice.reference = review.approval.receipts.terms.reference; });
  blocked(({ review, candidate }) => { candidate.institutions[0].accounts[1].coverage.reference = review.activity.receipts.debit.reference; });
});

test('a quote, missing usage or an inconsistent, open or unrelated bill is insufficient', () => {
  for (const [field, value] of Object.entries({ currency: 'CAD', unit: 'ref-another', units: '8',
    totalMinor: '124', from: day(-23), through: day(-7) })) {
    blocked(({ review }) => { review.costs.invoiced[field] = value; });
  }
  for (const values of [{ through: day(-5) }, { from: day(-19) }, { through: day(-21) }, { units: '0' },
    { units: 7 }, { totalMinor: '-1' }, { totalMinor: '3.2' }, { currency: 'XXX' }, { unit: '' }, { unit: 'ref-noncontracted' }]) {
    blocked(({ review }) => {
      for (const key of ['expected', 'invoiced']) Object.assign(review.costs[key], values);
    });
  }
  blocked(({ review }) => { review.costs.receipts.invoice.outcome = 'quote'; });
  blocked(({ review }) => { review.costs.invoiced = null; });
});

const script = name => fileURLToPath(new URL(`../scripts/${name}.mjs`, import.meta.url));
const run = (name, ...args) => spawnSync(process.execPath,
  ['--no-warnings', '--experimental-strip-types', script(name), ...args], { encoding: 'utf8', env: {}, timeout: 10_000 });
const proof = (...args) => run('check-bank-partner-evidence', ...args);
function localFiles(t, input) {
  const directory = mkdtempSync(join(tmpdir(), 'mintea-partner-test-'));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  return ['baseline', 'candidate', 'review'].map(name => {
    const file = join(directory, `private-${name}.json`);
    writeFileSync(file, JSON.stringify(input[name]));
    return file;
  });
}

test('the CLI has a blank, blocked template and emits only fixed decision fields', t => {
  const input = fixture();
  const files = localFiles(t, input);
  const checked = proof('--check', ...files);
  assert.equal(checked.status, 0, checked.stderr);
  assert.deepEqual(JSON.parse(checked.stdout), result(null));
  assert.equal(checked.stderr, '');
  const template = JSON.parse(proof('--template', 'finicity', '--balances').stdout);
  assert.equal(template.kind, 'unverified');
  for (const key of groups) {
    assert.deepEqual(Object.keys(template[key].receipts).sort(), Object.keys(input.review[key].receipts).sort());
    for (const receipt of Object.values(template[key].receipts)) assert.deepEqual(receipt, { outcome: null, reference: null });
  }
  writeFileSync(files[2], JSON.stringify(template));
  assert.equal(proof('--check', ...files).status, 1);
  input.review.activity.receipts.subject.outcome = 'testing';
  writeFileSync(files[2], JSON.stringify(input.review));
  const failed = proof('--check', ...files);
  assert.equal(failed.status, 1);
  assert.deepEqual(JSON.parse(failed.stdout), result('unverified_activity_subject'));
  assert.equal(failed.stderr, '');
});

test('the CLI rejects duplicate or malformed data, private fields, links and oversized files without echoing input', t => {
  const input = fixture('mx');
  const [baseline, candidate, review] = localFiles(t, input);
  const good = JSON.stringify(input.review);
  for (const invalid of [
    good.replace('"environment":', '"environ\\u006dent":"integration","environment":'),
    good.replace('"reference":', '"reference":"private-value","reference":'),
    '{"secret":"private-value"',
    Buffer.concat([Buffer.from(good), Buffer.of(0xff)]),
  ]) {
    writeFileSync(review, invalid);
    const response = proof('--check', baseline, candidate, review);
    assert.equal(response.status, 2);
    assert.deepEqual(JSON.parse(response.stdout), result('invalid_input'));
    assert.equal(response.stderr, '');
  }
  input.review.withdrawal.receipts.consent.secret = 'private-value';
  writeFileSync(review, JSON.stringify(input.review));
  const rejected = proof('--check', baseline, candidate, review);
  assert.equal(rejected.status, 1);
  assert.deepEqual(JSON.parse(rejected.stdout), result('unverified_withdrawal_consent'));
  writeFileSync(review, good);
  symlinkSync(review, review + '-link');
  for (const path of [review + '-link', review + '-missing', tmpdir()]) {
    const response = proof('--check', baseline, candidate, path);
    assert.equal(response.status, 2);
    assert.deepEqual(JSON.parse(response.stdout), result('invalid_input'));
    assert.equal(response.stderr, '');
  }
  assert.equal(proof('--check', baseline, candidate, review, '--as-of', day(-1)).status, 2);
  truncateSync(review, 2 * 1024 * 1024 + 1);
  assert.equal(proof('--check', baseline, candidate, review).status, 2);
});

test('catalog comparisons qualify production labels and never present SimpleFIN Bridge as automatic', t => {
  const input = fixture('mx');
  const [baseline, candidate] = localFiles(t, input);
  const compare = () => run('compare-institution-coverage', '--market', 'US', '--environment', 'production', baseline, candidate);
  const report = JSON.parse(compare().stdout);
  assert.equal(report.purpose, 'catalog-comparison-only');
  assert.equal(report.productionAccessVerified, false);
  assert.equal(report.rows[1].comparison, 'candidate-covers-verified-gap');
  writeFileSync(candidate, JSON.stringify(input.candidate).replace('"environment":', '"environment":"sandbox","environment":'));
  assert.equal(compare().status, 1);
  for (const provider of ['simplefin', 'simplefin-bridge']) {
    writeFileSync(candidate, JSON.stringify({ ...input.candidate, provider }));
    const rejected = compare();
    assert.equal(rejected.status, 1);
    assert.equal(rejected.stdout, '');
    assert.match(rejected.stderr, /reviewed-import/);
  }
  writeFileSync(candidate, JSON.stringify({ ...input.candidate, provider: 'simplefin', delivery: 'reviewed-import' }));
  const reviewed = JSON.parse(compare().stdout);
  assert.equal(reviewed.rows[1].candidate.status, 'reviewed-import');
  assert.equal(reviewed.rows[1].comparison, 'no-verified-automatic-route');
});
