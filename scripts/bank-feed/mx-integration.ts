import { withFeedReader, type FeedTransport } from './read.ts';

export const mxIntegrationOrigin = 'https://int-api.mx.com';
export const mxPlatformVersion = 'v20260929';

const pageSize = 25;
const maxPages = 4;
const maxTimeoutMs = 10_000;
const products = ['account_verification', 'identity_verification', 'transactions', 'transaction_history',
  'statements', 'investments', 'rewards'] as const;
const statuses = ['OPERATIONAL', 'MAINTENANCE', 'DEGRADED', 'UNAVAILABLE'] as const;
const messages = {
  invalid_request: 'Check the reviewed institution name and optional institution GUID.',
  access_denied: 'MX Integration did not grant access to the institution catalog.',
  not_found: 'MX Integration returned 404. Check the Integration credentials and the project’s catalog access. MX may return 404 for an authentication failure.',
  rate_limited: 'MX Integration asked to slow down.',
  unavailable: 'Could not finish the MX Integration catalog read.',
  invalid_response: 'The MX Integration catalog response could not be verified.',
  too_large: 'The MX Integration catalog read exceeded its bounds.',
  timeout: 'The MX Integration catalog read timed out.',
  cancelled: 'The MX Integration catalog read was cancelled.',
};

type ErrorCode = keyof typeof messages;
export class MxIntegrationReadError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(messages[code]);
    this.name = 'MxIntegrationReadError';
    this.code = code;
  }
}

function fail(code: ErrorCode): never { throw new MxIntegrationReadError(code); }

function record(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_response');
  return value as Record<string, unknown>;
}

function isInstitutionGuid(value: unknown): value is string {
  return typeof value === 'string' && /^INS-[A-Za-z0-9_-]{1,124}$/.test(value);
}

export function isMxIntegrationInstitutionUrl(url: URL) {
  return url.origin === mxIntegrationOrigin && !url.username && !url.password && !url.hash &&
    (url.pathname === '/institutions' || (url.pathname.startsWith('/institutions/') && !url.search &&
      isInstitutionGuid(url.pathname.slice('/institutions/'.length))));
}

function catalogName(name: string) {
  return name.normalize('NFKC').trim().replace(/\s+/g, ' ').toLowerCase();
}

function institution(value: unknown) {
  const { guid, code, name, iso_country_code, self, status, products: reportedProducts } = record(value);
  if (!isInstitutionGuid(guid) || self !== `/institutions/${guid}` || iso_country_code !== 'US' ||
      (name !== null && (typeof name !== 'string' || !name.trim() || name.length > 256 || /[\p{Cc}\p{Cf}\p{Cs}]/u.test(name))) ||
      (code !== null && (typeof code !== 'string' || !code.length || code.length > 128)) ||
      !statuses.some((candidate) => candidate === status) || !Array.isArray(reportedProducts) || reportedProducts.length > 25 ||
      reportedProducts.some((product) => typeof product !== 'string' || !/^[a-z][a-z0-9_]{0,47}$/.test(product)) ||
      new Set(reportedProducts).size !== reportedProducts.length) fail('invalid_response');
  return { guid, code, name, self, status: status as typeof statuses[number], reportedProducts };
}

/** Observe catalog metadata for a reviewed US institution in MX Integration. */
export async function readMxIntegrationCoverage({ name, expectedGuid, transport, signal, timeoutMs = maxTimeoutMs }: {
  name: string; expectedGuid?: string; transport: FeedTransport; signal?: AbortSignal; timeoutMs?: number;
}) {
  if (typeof name !== 'string' || name.length < 2 || name.length > 100 || name.trim() !== name ||
      !/^[\p{L}\p{M}\p{N} .'’&,()+/-]+$/u.test(name) || !/\p{L}/u.test(name) ||
      (expectedGuid !== undefined && !isInstitutionGuid(expectedGuid)) ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > maxTimeoutMs) fail('invalid_request');
  const needle = catalogName(name);

  return withFeedReader({ transport, signal, timeoutMs, fail, knownError: error => error instanceof MxIntegrationReadError,
    onNotFound: () => fail('not_found') }, async read => {
    const seen = new Set<string>();
    const exact: ReturnType<typeof institution>[] = [];
    let total: number | undefined;
    let pages = 1;
    let unnamedEntries = 0;

    for (let page = 1; page <= pages; page++) {
      const url = new URL('/institutions', mxIntegrationOrigin);
      url.search = new URLSearchParams({ name, iso_country_code: 'US', include_blocked_institutions: 'true',
        page: String(page), records_per_page: String(pageSize) }).toString();
      const { institutions, pagination } = record(await read(url));
      const { current_page, per_page, total_entries, total_pages } = record(pagination);
      if (typeof total_entries !== 'number' || !Number.isSafeInteger(total_entries) || total_entries < 0 ||
          current_page !== page || per_page !== pageSize || (total !== undefined && total_entries !== total)) fail('invalid_response');
      if (total_entries > maxPages * pageSize) fail('too_large');
      total = total_entries;
      pages = Math.max(1, Math.ceil(total / pageSize));
      if ((total_pages !== pages && !(total === 0 && total_pages === 0)) ||
          !Array.isArray(institutions) || institutions.length !== Math.min(pageSize, total - (page - 1) * pageSize)) fail('invalid_response');

      for (const value of institutions) {
        const item = institution(value);
        if (seen.has(item.guid)) fail('invalid_response');
        seen.add(item.guid);
        if (item.name === null) { unnamedEntries++; continue; }
        const foundName = catalogName(item.name);
        if (!foundName.includes(needle)) fail('invalid_response');
        if (foundName === needle) exact.push(item);
      }
    }

    const summary = { environment: 'integration' as const, matchedEntries: seen.size - unnamedEntries, exactMatches: exact.length, unnamedEntries,
      accountTypeCoverage: 'not_reported' as const };
    const selected = expectedGuid === undefined ? exact.length === 1 ? exact[0] : undefined
      : exact.find((item) => item.guid === expectedGuid);
    if (!selected) return { ...summary, result: expectedGuid === undefined && exact.length > 1 ? 'ambiguous' : 'no_verified_match' } as const;

    const { institution: value } = record(await read(new URL(selected.self, mxIntegrationOrigin)));
    const detail = institution(value);
    if (detail.guid !== selected.guid || detail.code !== selected.code || detail.name === null || detail.name !== selected.name) {
      fail('invalid_response');
    }
    const { is_hidden, is_disabled_by_client, supports_oauth } = record(record(value).details);
    if (typeof is_hidden !== 'boolean' || typeof is_disabled_by_client !== 'boolean' || typeof supports_oauth !== 'boolean') {
      fail('invalid_response');
    }
    const knownProducts = products.filter((product) => detail.reportedProducts.includes(product));
    return { ...summary, result: 'observed' as const, status: detail.status, hidden: is_hidden, disabledByClient: is_disabled_by_client,
      supportsOAuth: supports_oauth, products: knownProducts, unrecognizedProducts: detail.reportedProducts.length - knownProducts.length };
  });
}
