export const coverageAccountTypes = ['checking', 'savings', 'other-depository', 'credit-card', 'line-of-credit', 'loan', 'investment', 'other'] as const;
export type CoverageAccountType = typeof coverageAccountTypes[number];
export type CoverageEnvironment = 'sandbox' | 'production';
type Delivery = 'automatic' | 'reviewed-import';
const permissions = ['accounts', 'balances', 'transactions', 'investments', 'liabilities', 'identity'] as const;
type Permission = typeof permissions[number];
type Verification = { reference: string; checkedOn: string; expiresOn: string };
type ConsentTerms = Verification & { revision: string; scopes: readonly Permission[] };
type AccountCoverage = {
  type: CoverageAccountType;
  supported: boolean;
  coverage: Verification;
  consent: ConsentTerms | null;
};
type InstitutionMapping = {
  institutionId: string;
  name: string;
  market: string;
  providerInstitutionId: string;
  mapping: Verification;
  accounts: readonly AccountCoverage[];
};
type ProviderList = {
  provider: string;
  environment: CoverageEnvironment;
  delivery: Delivery;
  authorization: Verification;
  institutions: readonly InstitutionMapping[];
};
type Reader = { ownerId: string; householdId: string };
type CoverageScope = { market: string; environment: CoverageEnvironment; asOf: string };
export type NewConnectionRequest = Reader & CoverageScope & { institutionId: string; accountType: CoverageAccountType };
export type SavedCoverageConnection = Reader & {
  connectionId: string;
  provider: string;
  providerInstitutionId: string | null;
  environment: CoverageEnvironment | null;
  market: string | null;
  delivery: Delivery;
  consentExpiresAt: string | null;
};

const identifier = /^[a-zA-Z0-9][a-zA-Z0-9._-]{0,127}$/;
const providerId = /^[a-z][a-z0-9-]{0,39}$/;
const countryCode = /^[A-Z]{2}$/;
const maximumInstitutions = 5_000;

function invalid(field: string): never {
  throw new Error(`Invalid coverage field ${field}.`);
}

function shape(value: unknown, field: string, fields: readonly string[]): Record<string, unknown> {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) invalid(field);
  const record = value as Record<string, unknown>;
  if (Object.keys(record).length !== fields.length || fields.some((key) => !Object.hasOwn(record, key))) invalid(field);
  return record;
}

function text(value: unknown, field: string, format: RegExp) {
  return typeof value === 'string' && format.test(value) ? value : invalid(field);
}

function choice<T extends string>(value: unknown, field: string, values: readonly T[]): T {
  const match = values.find((entry) => entry === value);
  return match ?? invalid(field);
}

function entries(value: unknown, field: string, limit: number): unknown[] {
  return Array.isArray(value) && value.length <= limit ? value : invalid(field);
}

function date(value: unknown, field: string) {
  const day = text(value, field, /^\d{4}-\d{2}-\d{2}$/);
  const instant = new Date(`${day}T00:00:00Z`);
  if (day.startsWith('0000') || !Number.isFinite(instant.getTime()) || instant.toISOString().slice(0, 10) !== day) invalid(field);
  return day;
}

function verification(values: Record<string, unknown>, field: string): Verification {
  const reference = text(values.reference, `${field}.reference`, identifier);
  const checkedOn = date(values.checkedOn, `${field}.checkedOn`);
  const expiresOn = date(values.expiresOn, `${field}.expiresOn`);
  if (expiresOn <= checkedOn) invalid(`${field}.expiresOn`);
  return { reference, checkedOn, expiresOn };
}

function evidence(value: unknown, field: string) {
  return verification(shape(value, field, ['reference', 'checkedOn', 'expiresOn']), field);
}

const current = (source: Verification, asOf: string) => source.checkedOn <= asOf && asOf < source.expiresOn;
const scoped = (keys: readonly string[]) => keys.join(':');

function readAccount(value: unknown): AccountCoverage {
  const field = 'accounts[]';
  const record = shape(value, field, ['type', 'supported', 'coverage', 'consent']);
  const type = choice(record.type, `${field}.type`, coverageAccountTypes);
  if (typeof record.supported !== 'boolean') invalid(`${field}.supported`);
  const coverage = evidence(record.coverage, `${field}.coverage`);
  let consent: ConsentTerms | null = null;
  if (record.consent !== null) {
    if (!record.supported) invalid(`${field}.consent`);
    const terms = shape(record.consent, `${field}.consent`, ['reference', 'checkedOn', 'expiresOn', 'revision', 'scopes']);
    const scopes = entries(terms.scopes, `${field}.consent.scopes`, permissions.length)
      .map((scope) => choice(scope, `${field}.consent.scopes[]`, permissions));
    if (!scopes.length || new Set(scopes).size !== scopes.length) invalid(`${field}.consent.scopes`);
    consent = { ...verification(terms, `${field}.consent`), revision: text(terms.revision, `${field}.consent.revision`, identifier), scopes: scopes.sort() };
  }
  return { type, supported: record.supported, coverage, consent };
}

function readInstitution(value: unknown): InstitutionMapping {
  const field = 'institutions[]';
  const record = shape(value, field, ['institutionId', 'name', 'market', 'providerInstitutionId', 'mapping', 'accounts']);
  const institutionId = text(record.institutionId, `${field}.institutionId`, identifier);
  const providerInstitutionId = text(record.providerInstitutionId, `${field}.providerInstitutionId`, identifier);
  const market = text(record.market, `${field}.market`, countryCode);
  const name = text(record.name, `${field}.name`, /^[^\p{C}]{1,120}$/u).trim();
  if (!name) invalid(`${field}.name`);
  const mapping = evidence(record.mapping, `${field}.mapping`);
  const accounts = entries(record.accounts, `${field}.accounts`, coverageAccountTypes.length).map(readAccount);
  if (new Set(accounts.map(({ type }) => type)).size !== accounts.length) invalid(`${field}.accounts duplicate type`);
  return { institutionId, name, market, providerInstitutionId, mapping, accounts };
}

function readList(value: unknown): ProviderList {
  const record = shape(value, 'list', ['version', 'provider', 'environment', 'delivery', 'authorization', 'institutions']);
  if (record.version !== 1) invalid('version');
  return {
    provider: text(record.provider, 'provider', providerId),
    environment: choice(record.environment, 'environment', ['sandbox', 'production'] as const),
    delivery: choice(record.delivery, 'delivery', ['automatic', 'reviewed-import'] as const),
    authorization: evidence(record.authorization, 'authorization'),
    institutions: entries(record.institutions, 'institutions', maximumInstitutions).map(readInstitution),
  };
}

type VerifiedCoverage = {
  status: 'unsupported' | 'automatic' | 'reviewed-import' | 'stale-consent' | 'activity-not-authorized';
  providerInstitutionId: string;
  verifiedOn: string;
  expiresOn: string;
  consent: { revision: string; scopes: readonly Permission[]; verifiedOn: string; expiresOn: string } | null;
};
type Coverage = VerifiedCoverage | { status: 'unlisted' | 'unverified-mapping' | 'unverified-coverage' };

function describeCoverage(list: ProviderList, mapping: InstitutionMapping | undefined, type: CoverageAccountType, asOf: string): Coverage {
  if (!mapping) return { status: 'unlisted' };
  if (!current(mapping.mapping, asOf)) return { status: 'unverified-mapping' };
  const account = mapping.accounts.find((entry) => entry.type === type);
  if (!account || !current(account.coverage, asOf)) return { status: 'unverified-coverage' };
  const terms = account.consent;
  const consent = terms && current(terms, asOf) ? {
    revision: terms.revision, scopes: [...terms.scopes], verifiedOn: terms.checkedOn, expiresOn: terms.expiresOn,
  } : null;
  let status: VerifiedCoverage['status'] = 'unsupported';
  if (account.supported) {
    if (!consent) status = 'stale-consent';
    else status = consent.scopes.includes('transactions') ? list.delivery : 'activity-not-authorized';
  }
  return {
    status,
    providerInstitutionId: mapping.providerInstitutionId,
    verifiedOn: account.coverage.checkedOn,
    expiresOn: account.coverage.expiresOn,
    consent,
  };
}

function coverageDifference(baseline: Coverage, candidate: Coverage) {
  if (candidate.status === 'automatic') {
    if (baseline.status === 'automatic') return 'overlap';
    return baseline.status === 'unsupported' ? 'candidate-covers-verified-gap' : 'candidate-only-verified';
  }
  return baseline.status === 'automatic' ? 'baseline-only-verified' : 'no-verified-automatic-route';
}

type NewConnectionChoice = {
  institutionId: string;
  provider: string;
  providerInstitutionId: string;
  market: string;
  environment: CoverageEnvironment;
  accountType: CoverageAccountType;
  consent: NonNullable<VerifiedCoverage['consent']>;
  overlap: 'possible' | 'unverified' | 'none';
  reviewKey: string;
};

function sameReader(first: Reader, second: Reader) {
  return Boolean(first.ownerId && first.householdId) && first.ownerId === second.ownerId && first.householdId === second.householdId;
}

export function createInstitutionCoverageCatalog(inputs: readonly unknown[]) {
  const lists = new Map<string, ProviderList>();
  const canonical = new Map<string, InstitutionMapping>();
  const byInstitution = new Map<string, InstitutionMapping>();
  const byProviderId = new Map<string, InstitutionMapping>();
  for (const input of inputs) {
    const list = readList(input);
    const listKey = scoped([list.provider, list.environment]);
    if (lists.has(listKey)) invalid('duplicate provider and environment');
    lists.set(listKey, list);
    for (const mapping of list.institutions) {
      const marketKey = scoped([listKey, mapping.market]);
      const route = scoped([marketKey, mapping.institutionId]);
      const providerRoute = scoped([marketKey, mapping.providerInstitutionId]);
      const canonicalKey = scoped([list.environment, mapping.market, mapping.institutionId]);
      const previous = canonical.get(canonicalKey);
      if (previous && previous.name !== mapping.name) invalid('conflicting canonical institution names');
      if (byInstitution.has(route) || byProviderId.has(providerRoute)) invalid('duplicate provider institution mapping');
      canonical.set(canonicalKey, mapping);
      byInstitution.set(route, mapping);
      byProviderId.set(providerRoute, mapping);
    }
  }

  function coverage(list: ProviderList, scope: CoverageScope, institutionId: string, type: CoverageAccountType) {
    const mapping = byInstitution.get(scoped([list.provider, scope.environment, scope.market, institutionId]));
    return describeCoverage(list, mapping, type, scope.asOf);
  }

  function overlapReview(request: NewConnectionRequest, existing: readonly SavedCoverageConnection[]) {
    const uncertain: string[] = [];
    const possible: string[] = [];
    for (const connection of existing) {
      const knownEnvironment = connection.environment === 'sandbox' || connection.environment === 'production';
      const knownMarket = Boolean(connection.market && countryCode.test(connection.market));
      if (!sameReader(request, connection) ||
          (knownEnvironment && connection.environment !== request.environment) ||
          (knownMarket && connection.market !== request.market)) continue;
      const originalList = lists.get(scoped([connection.provider, request.environment]));
      const mapping = connection.providerInstitutionId && byProviderId.get(scoped([
        connection.provider, request.environment, request.market, connection.providerInstitutionId,
      ]));
      if (!knownEnvironment || !knownMarket || !originalList || !current(originalList.authorization, request.asOf) ||
          !mapping || !current(mapping.mapping, request.asOf)) uncertain.push(connection.connectionId);
      else if (mapping.institutionId === request.institutionId) possible.push(connection.connectionId);
    }
    return { possible: possible.sort(), uncertain: uncertain.sort() };
  }

  function reviewNewConnection(request: NewConnectionRequest, existing: readonly SavedCoverageConnection[], preferredProvider?: string) {
    date(request.asOf, 'asOf');
    text(request.market, 'market', countryCode);
    if (!request.ownerId || !request.householdId) return { choices: [], recommended: null };
    const review = overlapReview(request, existing);
    const overlap = review.possible.length ? 'possible' : review.uncertain.length ? 'unverified' : 'none';
    const choices: NewConnectionChoice[] = [];
    for (const list of lists.values()) {
      if (list.environment !== request.environment || !current(list.authorization, request.asOf)) continue;
      const route = coverage(list, request, request.institutionId, request.accountType);
      if (route.status !== 'automatic' || !route.consent) continue;
      const reviewKey = JSON.stringify([
        request.ownerId, request.householdId, request.market, request.environment, request.institutionId, request.accountType,
        list.provider, route.providerInstitutionId, route.verifiedOn, route.expiresOn, route.consent, review,
      ]);
      choices.push({
        institutionId: request.institutionId, provider: list.provider, providerInstitutionId: route.providerInstitutionId,
        market: request.market, environment: request.environment, accountType: request.accountType,
        consent: route.consent, reviewKey, overlap,
      });
    }
    choices.sort((a, b) => a.provider.localeCompare(b.provider));
    return { choices, recommended: choices.find(({ provider }) => provider === preferredProvider) ?? choices[0] ?? null };
  }

  return {
    compare(baseline: string, candidate: string, scope: CoverageScope) {
      date(scope.asOf, 'asOf');
      text(scope.market, 'market', countryCode);
      const first = lists.get(scoped([baseline, scope.environment]));
      const second = lists.get(scoped([candidate, scope.environment]));
      if (!first || !second || first === second) throw new Error('Supply two distinct provider lists for the requested environment.');
      if (!current(first.authorization, scope.asOf) || !current(second.authorization, scope.asOf)) {
        throw new Error('Both catalog authorizations must cover the comparison date.');
      }
      const institutions = new Map<string, InstitutionMapping>();
      for (const entry of [...first.institutions, ...second.institutions]) {
        if (entry.market === scope.market && current(entry.mapping, scope.asOf)) institutions.set(entry.institutionId, entry);
      }
      const rows = Array.from(institutions.values()).sort((a, b) => a.institutionId.localeCompare(b.institutionId)).flatMap((entry) => {
        const types = new Set<CoverageAccountType>();
        for (const list of [first, second]) {
          const mapping = byInstitution.get(scoped([list.provider, scope.environment, scope.market, entry.institutionId]));
          for (const account of mapping?.accounts ?? []) types.add(account.type);
        }
        return coverageAccountTypes.filter((type) => types.has(type)).map((accountType) => {
          const left = coverage(first, scope, entry.institutionId, accountType);
          const right = coverage(second, scope, entry.institutionId, accountType);
          return { institutionId: entry.institutionId, name: entry.name, accountType, baseline: left, candidate: right,
            comparison: coverageDifference(left, right) };
        });
      });
      return { ...scope, baseline, candidate, rows };
    },
    reviewNewConnection,
    confirmNewConnection(request: NewConnectionRequest, existing: readonly SavedCoverageConnection[],
      accepted: { reviewKey: string; overlapReviewed: boolean }) {
      const route = reviewNewConnection(request, existing).choices.find(({ reviewKey }) => reviewKey === accepted.reviewKey);
      return route && (route.overlap === 'none' || accepted.overlapReviewed === true) ? route : null;
    },
  };
}

/** A reconnect repairs one saved automatic connection, using its original provider and environment. */
export function routeSavedReconnect(connection: SavedCoverageConnection, reader: Reader, now: number) {
  if (!sameReader(connection, reader) || !identifier.test(connection.connectionId) ||
      connection.delivery !== 'automatic' || !providerId.test(connection.provider) ||
      (connection.environment !== 'sandbox' && connection.environment !== 'production')) return null;
  // Date.parse also accepts bare years, ambiguous local dates and nonexistent
  // calendar days. Only an explicit UTC instant can establish current consent.
  const time = connection.consentExpiresAt ?? '';
  const parsed = /^\d{4}-\d{2}-\d{2}T\d\d:\d\d:\d\d(?:\.\d{1,6})?Z$/.test(time) ? Date.parse(time) : NaN;
  const expiry = Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 19) === time.slice(0, 19) ? parsed : NaN;
  const consent = Number.isFinite(expiry) && Number.isFinite(now) ? (expiry <= now ? 'expired' : 'current') : 'unverified';
  return { connectionId: connection.connectionId, provider: connection.provider, environment: connection.environment, consent };
}
