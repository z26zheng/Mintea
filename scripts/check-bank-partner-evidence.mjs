import { pathToFileURL } from 'node:url';
import { isDeepStrictEqual } from 'node:util';
import { createInstitutionCoverageCatalog } from '../packages/core/src/domain/institutionCoverage.ts';
import { readPartnerCatalog, readPartnerJson } from './bank-feed/partner-catalog.mjs';

const fields = (v, keys) => v && typeof v === 'object' && !Array.isArray(v) &&
  Object.keys(v).length === keys.length && keys.every(k => Object.hasOwn(v, k));
const reference = v => typeof v === 'string' && /^ref-[a-z0-9-]{3,60}$/.test(v);
const day = v => typeof v === 'string' && /^\d{4}-\d\d-\d\d$/.test(v) && !v.startsWith('0000') &&
  Number.isFinite(Date.parse(v)) && new Date(v).toISOString().slice(0, 10) === v;

// Match the institution identifiers used in the Finicity and MX readers. Neither identifies a live grant.
function institutionId({ provider, providerInstitutionId: id }) {
  return typeof id === 'string' && (provider === 'finicity'
    ? /^[1-9]\d{0,15}$/.test(id) && Number.isSafeInteger(Number(id))
    : /^INS-[A-Za-z0-9_-]{1,124}$/.test(id));
}

// Normalized review outcomes, not vendor SKU names. A catalog listing is never a product grant.
function requirements(provider, balances) {
  const finicity = provider === 'finicity';
  return {
    approval: {
      company: 'approved', purpose: 'personal-finance-approved', tenant: finicity ? 'production-project' : 'production-tenant',
      link: finicity ? 'connect-approved' : 'aggregation-approved',
      accounts: 'approved', transactions: 'approved', ...(balances && { balances: 'approved' }),
      terms: 'contracted',
    },
    activity: {
      institution: 'production-institution', subject: finicity ? 'active-customer' : 'production-member',
      consent: 'owner-household-bound',
      accounts: 'read', ...(balances && { balances: 'matched' }), debit: 'matched', credit: 'matched',
      dates: 'matched', pagination: 'complete', pendingToPosted: 'matched', correction: 'matched',
      interruptedRefresh: 'recovered',
    },
    withdrawal: { consent: 'withdrawn', futureReads: 'blocked', remoteAccess: 'revoked', localAccess: 'removed' },
    deletion: { localData: 'deleted', providerData: 'deletion-confirmed', retention: 'reviewed' },
    costs: { usage: 'metered', invoice: 'final', reconciliation: 'matched' },
  };
}

function template(provider, balances) {
  const scopes = balances ? ['accounts', 'balances', 'transactions'] : ['accounts', 'transactions'];
  const scope = { provider, environment: null, market: null, tenant: null, pilot: null, catalog: null,
    institutionId: null, providerInstitutionId: null, accountType: null, consentRevision: null, billingUnit: null, scopes };
  const review = { version: 1, kind: 'unverified' };
  for (const [group, outcomes] of Object.entries(requirements(provider, balances))) {
    const receipts = Object.fromEntries(Object.keys(outcomes).map(name => [name, { outcome: null, reference: null }]));
    review[group] = { scope, checkedOn: null, expiresOn: null, receipts };
  }
  const bill = { from: null, through: null, unit: null, units: null, currency: null, totalMinor: null };
  return { ...review, costs: { ...review.costs, expected: bill, invoiced: bill } };
}

function matchedBill({ expected, invoiced, checkedOn, scope }, activityDay) {
  // One privately reconciled product bundle for one closed billing window. No price assumptions.
  return fields(expected, ['from', 'through', 'unit', 'units', 'currency', 'totalMinor']) &&
    isDeepStrictEqual(expected, invoiced) && expected.unit === scope.billingUnit &&
    day(expected.from) && day(expected.through) && expected.from <= activityDay &&
    activityDay <= expected.through && expected.through < checkedOn &&
    ['USD', 'CAD'].includes(expected.currency) &&
    typeof expected.units === 'string' && /^[1-9]\d{0,14}$/.test(expected.units) &&
    typeof expected.totalMinor === 'string' && /^(0|[1-9]\d{0,14})$/.test(expected.totalMinor);
}

const report = reason => ({
  status: reason ? 'blocked' : 'evidence-consistent', reason, productionAccessVerified: false, activationAllowed: false,
});

export function checkBankPartnerEvidence(baseline, candidate, review, today = new Date().toISOString().slice(0, 10)) {
  if (!day(today) || review?.version !== 1 || review.kind !== 'private-review') return report('private_review_required');
  if (candidate?.provider === 'simplefin' || candidate?.delivery === 'reviewed-import') return report('reviewed_import_only');
  const scope = review.approval?.scope;
  if (!fields(scope, ['provider', 'environment', 'market', 'tenant', 'pilot', 'catalog', 'institutionId',
    'providerInstitutionId', 'accountType', 'consentRevision', 'billingUnit', 'scopes']) ||
    !['finicity', 'mx'].includes(scope.provider) || candidate?.provider !== scope.provider ||
    baseline?.provider !== 'plaid' || ![baseline, candidate].every(list =>
      list.environment === 'production' && list.delivery === 'automatic') ||
    scope.environment !== 'production' || scope.catalog !== candidate.authorization?.reference ||
    !institutionId(scope) || ![scope.tenant, scope.pilot, scope.billingUnit].every(reference) ||
    !(scope.market === 'US' || (scope.provider === 'mx' && scope.market === 'CA'))) {
    return report('production_scope_required');
  }
  const balances = Array.isArray(scope.scopes) && scope.scopes.includes('balances');
  const scopes = balances ? ['accounts', 'balances', 'transactions'] : ['accounts', 'transactions'];
  if (!isDeepStrictEqual(scope.scopes, scopes)) return report('product_scope_mismatch');
  const rules = requirements(scope.provider, balances);
  if (!fields(review, ['version', 'kind', ...Object.keys(rules)])) return report('invalid_review');
  const seen = new Set([scope.tenant, scope.pilot, scope.billingUnit, baseline.authorization?.reference, scope.catalog]);
  if (seen.size !== 5) return report('ambiguous_scope');
  for (const [group, outcomes] of Object.entries(rules)) {
    const record = review[group];
    if (!fields(record, ['scope', 'checkedOn', 'expiresOn', 'receipts', ...(group === 'costs' ? ['expected', 'invoiced'] : [])]) ||
      !isDeepStrictEqual(scope, record.scope) || !day(record.checkedOn) || !day(record.expiresOn) ||
      record.checkedOn > today || today >= record.expiresOn || !fields(record.receipts, Object.keys(outcomes))) {
      return report(`invalid_${group}`);
    }
    for (const [name, outcome] of Object.entries(outcomes)) {
      const receipt = record.receipts[name];
      if (!fields(receipt, ['outcome', 'reference']) || receipt.outcome !== outcome ||
        !reference(receipt.reference) || seen.has(receipt.reference)) return report(`unverified_${group}_${name}`);
      seen.add(receipt.reference);
    }
  }
  const observed = review.activity.checkedOn;
  if (review.approval.checkedOn > observed || observed > review.withdrawal.checkedOn ||
    review.withdrawal.checkedOn > review.deletion.checkedOn) return report('invalid_lifecycle_order');
  if (!matchedBill(review.costs, observed)) return report('unreconciled_bill');

  try {
    const catalog = createInstitutionCoverageCatalog([baseline, candidate]);
    for (const list of [baseline, candidate]) {
      const bank = list.institutions.find(i => i.market === scope.market && i.institutionId === scope.institutionId);
      const account = bank?.accounts.find(a => a.type === scope.accountType);
      for (const evidence of [bank?.mapping, account?.coverage, account?.consent]) {
        if (!evidence) continue;
        if (seen.has(evidence.reference)) return report('reused_catalog_reference');
        seen.add(evidence.reference);
      }
    }
    // Both the pilot and today's review must cover this exact, explicitly unsupported Plaid route.
    for (const asOf of new Set([observed, today])) {
      const { rows } = catalog.compare('plaid', scope.provider, { market: scope.market, environment: 'production', asOf });
      const row = rows.find(r => r.institutionId === scope.institutionId && r.accountType === scope.accountType);
      if (row?.comparison !== 'candidate-covers-verified-gap' ||
        row.candidate.providerInstitutionId !== scope.providerInstitutionId ||
        row.candidate.consent.revision !== scope.consentRevision ||
        !isDeepStrictEqual(row.candidate.consent.scopes, scopes)) return report('unproven_coverage_or_consent');
    }
  } catch {
    return report('invalid_or_unauthorized_catalog');
  }
  return report(null);
}

async function main([mode, ...args]) {
  if (mode === '--template') {
    const [provider, option] = args;
    if (!['finicity', 'mx'].includes(provider) || args.length > 2 ||
      (option !== undefined && option !== '--balances')) throw new Error();
    return template(provider, option === '--balances');
  }
  if (mode !== '--check' || args.length !== 3) throw new Error();
  const [plaid, partner, evidence] = args;
  const result = checkBankPartnerEvidence(await readPartnerCatalog(plaid, 'baseline'),
    await readPartnerCatalog(partner, 'candidate'), await readPartnerJson(evidence, 'evidence'));
  if (result.status !== 'evidence-consistent') process.exitCode = 1;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    console.log(JSON.stringify(await main(process.argv.slice(2)), null, 2));
  } catch {
    console.log(JSON.stringify(report('invalid_input')));
    process.exitCode = 2;
  }
}
