import { exactFeedCents, observedPostingDescription, type ObservedBankActivity, type ObservedPosting } from './observed-activity.ts';
import { withFeedReader, type FeedTransport, type ReadJson } from './read.ts';

export const mxIntegrationOrigin = 'https://int-api.mx.com';
export const mxPlatformVersion = 'v20260929';

const pageSize = 25;
const maxPages = 4;
const maxTimeoutMs = 10_000;
const dayMs = 86_400_000;
const maxTransactionDays = 31;
const products = ['account_verification', 'identity_verification', 'transactions', 'transaction_history',
  'statements', 'investments', 'rewards'] as const;
const statuses = ['OPERATIONAL', 'MAINTENANCE', 'DEGRADED', 'UNAVAILABLE'] as const;
const fixtureInstitutionCodes = new Set(['mxbank', 'mx_bank_oauth', 'mxcu_credential', 'mxcu_oauth']);
const accountTypes = ['CASH', 'CHECKING', 'CHECKING_LINE_OF_CREDIT', 'CREDIT_CARD', 'DIGITAL_WALLET', 'LOAN',
  'LINE_OF_CREDIT', 'SAVINGS', 'INVESTMENT', 'MORTGAGE', 'INSURANCE', 'PREPAID', 'PROPERTY'] as const;
const messages = {
  invalid_request: 'Check the reviewed institution name and optional institution GUID.',
  invalid_fixture: 'Check the reviewed MX Integration test user, member and fictional institution settings.',
  fixture_mismatch: 'Could not verify the same fictional MX Integration member and institution.',
  fixture_not_ready: 'The fictional MX Integration member must already be connected and finished aggregating.',
  fixture_not_found: 'MX Integration returned 404. Check the Integration credentials, fixture identifiers and read access.',
  invalid_activity: 'Check the reviewed fictional account and date range for the MX Integration transaction read.',
  account_not_verified: 'Could not verify the reviewed nonmanual USD checking account in MX Integration.',
  account_changed: 'The verified MX Integration fixture changed during the transaction read.',
  access_denied: 'MX Integration did not grant the requested read access.',
  not_found: 'MX Integration returned 404. Check the Integration credentials and the project’s catalog access. MX may return 404 for an authentication failure.',
  rate_limited: 'MX Integration asked to slow down.',
  unavailable: 'Could not finish the MX Integration read.',
  invalid_response: 'The MX Integration response could not be verified.',
  too_large: 'The MX Integration read exceeded its bounds.',
  timeout: 'The MX Integration read timed out.',
  cancelled: 'The MX Integration read was cancelled.',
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

function isResourceGuid(value: unknown, prefix: 'USR' | 'MBR' | 'ACT' | 'TRN'): value is string {
  return typeof value === 'string' && value.startsWith(`${prefix}-`) &&
    /^[a-f\d]{8}(?:-[a-f\d]{4}){3}-[a-f\d]{12}$/i.test(value.slice(4));
}

function isIntegrationUrl(url: URL) {
  return url.origin === mxIntegrationOrigin && !url.username && !url.password && !url.hash;
}

export function isMxIntegrationInstitutionUrl(url: URL) {
  return isIntegrationUrl(url) &&
    (url.pathname === '/institutions' || (url.pathname.startsWith('/institutions/') && !url.search &&
      isInstitutionGuid(url.pathname.slice('/institutions/'.length))));
}

function fixturePaths(userGuid: string, memberGuid: string) {
  const user = `/users/${userGuid}`;
  const member = `${user}/members/${memberGuid}`;
  return { user, member, accounts: `${member}/accounts` };
}

function boundedPage(url: URL) {
  const page = url.searchParams.get('page') ?? '';
  return /^[1-9]\d*$/.test(page) && Number(page) <= maxPages && url.searchParams.get('records_per_page') === String(pageSize);
}

export function isMxIntegrationFixtureUrl(url: URL, userGuid: string, memberGuid: string) {
  if (!isIntegrationUrl(url) || !isResourceGuid(userGuid, 'USR') || !isResourceGuid(memberGuid, 'MBR')) return false;
  const paths = fixturePaths(userGuid, memberGuid);
  if (url.pathname === paths.member) return !url.search;
  return url.pathname === paths.accounts && url.searchParams.size === 2 && boundedPage(url);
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

function pageWindow(value: unknown, page: number, previousTotal?: number) {
  const { current_page, per_page, total_entries, total_pages } = record(value);
  if (typeof total_entries !== 'number' || !Number.isSafeInteger(total_entries) || total_entries < 0 ||
      current_page !== page || per_page !== pageSize || (previousTotal !== undefined && total_entries !== previousTotal)) {
    fail('invalid_response');
  }
  if (total_entries > maxPages * pageSize) fail('too_large');
  const pages = Math.max(1, Math.ceil(total_entries / pageSize));
  if (total_pages !== pages && !(total_entries === 0 && total_pages === 0)) fail('invalid_response');
  return { total: total_entries, pages, entries: Math.min(pageSize, total_entries - (page - 1) * pageSize) };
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
      const window = pageWindow(pagination, page, total);
      total = window.total;
      pages = window.pages;
      if (!Array.isArray(institutions) || institutions.length !== window.entries) fail('invalid_response');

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

function verifyReference(value: unknown, guid: string, self: string) {
  const reference = record(value);
  if (reference.guid !== guid || reference.self !== self) fail('fixture_mismatch');
  return reference;
}

function verifyInstitutionReference(value: unknown, guid: string, code: string) {
  if (verifyReference(value, guid, `/institutions/${guid}`).code !== code) fail('fixture_mismatch');
}

type FixtureScope = { userGuid: string; memberGuid: string; institutionCode: string; expectedGuid?: string };
type FixtureRead = FixtureScope & { transport: FeedTransport; signal?: AbortSignal; timeoutMs?: number };

function validFixture(scope: FixtureScope, timeoutMs: number) {
  const { userGuid, memberGuid, institutionCode, expectedGuid } = scope;
  return isResourceGuid(userGuid, 'USR') && isResourceGuid(memberGuid, 'MBR') && fixtureInstitutionCodes.has(institutionCode) &&
    (expectedGuid === undefined || isInstitutionGuid(expectedGuid)) &&
    Number.isSafeInteger(timeoutMs) && timeoutMs >= 1 && timeoutMs <= maxTimeoutMs;
}

async function verifyMember(read: ReadJson, scope: FixtureScope) {
  const { userGuid, memberGuid, institutionCode, expectedGuid } = scope;
  const paths = fixturePaths(userGuid, memberGuid);
  const memberReply = record(await read(new URL(paths.member, mxIntegrationOrigin)));
  const member = verifyReference(memberReply.member, memberGuid, paths.member);
  if (member.user !== undefined) verifyReference(member.user, userGuid, paths.user);
  const { guid } = record(member.institution);
  if (!isInstitutionGuid(guid) || (expectedGuid !== undefined && guid !== expectedGuid)) fail('fixture_mismatch');
  verifyInstitutionReference(member.institution, guid, institutionCode);
  const { status, is_being_aggregated, error, self } = record(member.member_status);
  if (self !== `${paths.member}/status`) fail('fixture_mismatch');
  if (record(member.details).is_manual !== false || status !== 'CONNECTED' || is_being_aggregated !== false || error !== null) {
    fail('fixture_not_ready');
  }
  return guid;
}

function verifyMemberReference(value: unknown, scope: FixtureScope, institutionGuid: string) {
  const paths = fixturePaths(scope.userGuid, scope.memberGuid);
  const member = verifyReference(value, scope.memberGuid, paths.member);
  if (member.institution !== undefined) verifyInstitutionReference(member.institution, institutionGuid, scope.institutionCode);
}

function verifyAccountReference(account: ReturnType<typeof record>, accountGuid: string, scope: FixtureScope, institutionGuid: string) {
  const paths = fixturePaths(scope.userGuid, scope.memberGuid);
  const accountSegment = `/accounts/${accountGuid}`;
  if (account.guid !== accountGuid || (account.self !== paths.user + accountSegment && account.self !== paths.member + accountSegment)) {
    fail('fixture_mismatch');
  }
  if (account.user !== undefined) verifyReference(account.user, scope.userGuid, paths.user);
  if (account.member !== undefined) verifyMemberReference(account.member, scope, institutionGuid);
  if (account.institution !== undefined) verifyInstitutionReference(account.institution, institutionGuid, scope.institutionCode);
}

/** Count account types observed on an existing, connected MX test fixture only. */
export async function readMxIntegrationFixture({ transport, signal, timeoutMs = maxTimeoutMs, ...scope }: FixtureRead) {
  if (!validFixture(scope, timeoutMs)) fail('invalid_fixture');
  const paths = fixturePaths(scope.userGuid, scope.memberGuid);

  return withFeedReader({ transport, signal, timeoutMs, fail, knownError: error => error instanceof MxIntegrationReadError,
    onNotFound: () => fail('fixture_not_found') }, async read => {
    const institutionGuid = await verifyMember(read, scope);

    const seen = new Set<string>();
    const counts = new Map<typeof accountTypes[number], number>();
    let unclassifiedAccounts = 0;
    let unrecognizedAccounts = 0;
    let total: number | undefined;
    let pages = 1;
    for (let page = 1; page <= pages; page++) {
      const url = new URL(paths.accounts, mxIntegrationOrigin);
      url.search = new URLSearchParams({ page: String(page), records_per_page: String(pageSize) }).toString();
      const { accounts, pagination } = record(await read(url));
      const window = pageWindow(pagination, page, total);
      total = window.total;
      pages = window.pages;
      if (!Array.isArray(accounts) || accounts.length !== window.entries) fail('invalid_response');

      for (const value of accounts) {
        const account = record(value);
        if (!isResourceGuid(account.guid, 'ACT')) fail('invalid_response');
        const dedupeGuid = account.guid.toLowerCase();
        if (seen.has(dedupeGuid)) fail('invalid_response');
        verifyAccountReference(account, account.guid, scope, institutionGuid);
        if (record(account.details).is_manual !== false) fail('fixture_mismatch');

        seen.add(dedupeGuid);
        if (account.type === null || account.type === 'ANY') { unclassifiedAccounts++; continue; }
        if (typeof account.type !== 'string' || !/^[A-Z][A-Z\d_]{0,63}$/.test(account.type)) fail('invalid_response');
        const type = accountTypes.find((known) => known === account.type);
        if (type) counts.set(type, (counts.get(type) ?? 0) + 1);
        else unrecognizedAccounts++;
      }
    }

    return { result: 'observed' as const, environment: 'integration' as const, scope: 'fictional_fixture' as const,
      accounts: seen.size, accountTypes: Object.fromEntries(counts), unclassifiedAccounts, unrecognizedAccounts };
  });
}

type TransactionWindow = { firstDate: string; throughDate: string };
type TransactionScope = FixtureScope & TransactionWindow & { accountGuid: string };

function calendarDay(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value)) return NaN;
  const time = Date.parse(value + 'T00:00:00Z');
  return Number.isFinite(time) && new Date(time).toISOString().slice(0, 10) === value ? time : NaN;
}

function datedWindow(firstDate: string, throughDate: string, now = Date.now()) {
  const from = calendarDay(firstDate);
  const lastDay = calendarDay(throughDate);
  const until = lastDay + dayMs;
  if (!Number.isFinite(from) || !Number.isFinite(lastDay) || firstDate < '2000-01-01' || lastDay > now || lastDay < from ||
      until - from > maxTransactionDays * dayMs) return;
  // MX's upper filter is at midnight; advance a day to include throughDate,
  // then exclude any rows on that next day regardless of inclusivity.
  return { from, until, beforeDate: new Date(until).toISOString().slice(0, 10) };
}

export function isMxIntegrationTransactionsUrl(url: URL, scope: TransactionScope) {
  const { userGuid, memberGuid, accountGuid, firstDate, throughDate } = scope;
  const window = datedWindow(firstDate, throughDate);
  if (!isIntegrationUrl(url) || !isResourceGuid(userGuid, 'USR') || !isResourceGuid(memberGuid, 'MBR') ||
      !isResourceGuid(accountGuid, 'ACT') || !window) return false;
  const paths = fixturePaths(userGuid, memberGuid);
  const account = `${paths.accounts}/${accountGuid}`;
  if (url.pathname === paths.member) return !url.search;
  if (url.pathname === account) return url.searchParams.size === 1 && url.searchParams.get('includes[]') === 'feed';
  return url.pathname === `${account}/transactions` && url.searchParams.size === 4 && boundedPage(url) &&
    url.searchParams.get('from_date') === firstDate && url.searchParams.get('to_date') === window.beforeDate;
}

function timestamp(value: unknown) {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-](?:[01]\d|2[0-3]):[0-5]\d)$/.test(value) ||
      !Number.isFinite(calendarDay(value.slice(0, 10)))) return NaN;
  return Date.parse(value);
}

function parseActivity(text: string): unknown {
  // Node 22 provides the original JSON token. Do not let rounding turn a
  // fractional cent into an eligible amount or underflow turn it into zero.
  return JSON.parse(text, (key, value: unknown, context?: { source?: string }) => {
    if (key !== 'amount' || typeof value !== 'number') return value;
    const source = context?.source;
    return source && source.length <= 32 ? exactFeedCents(source) : null;
  });
}

async function verifyCheckingAccount(read: ReadJson, scope: TransactionScope, institutionGuid: string, now: number) {
  const paths = fixturePaths(scope.userGuid, scope.memberGuid);
  const url = new URL(`${paths.accounts}/${scope.accountGuid}`, mxIntegrationOrigin);
  // The v20260929 base account removed currency_code. Only the documented
  // feed companion provides positive account-level currency evidence.
  url.search = new URLSearchParams({ 'includes[]': 'feed' }).toString();
  const account = record(record(await read(url)).account);
  verifyAccountReference(account, scope.accountGuid, scope, institutionGuid);
  const details = record(account.details);
  const feed = record(account.feed);
  const importedAt = timestamp(details.imported_at);
  if (account.type !== 'CHECKING' || details.is_manual !== false || feed.currency_code !== 'USD' ||
      (feed.account_type != null && feed.account_type !== 'CHECKING') ||
      (details.imported_at !== null && (!Number.isFinite(importedAt) || importedAt > now))) fail('account_not_verified');
  return details.imported_at;
}

type TransactionRead = TransactionScope & Pick<FixtureRead, 'transport' | 'signal' | 'timeoutMs'>;

/** Retain qualifying postings in memory for one fictional checking account. */
export async function observeMxIntegrationTransactions({ transport, signal, timeoutMs = maxTimeoutMs, ...scope }: TransactionRead) {
  const now = Date.now();
  const window = datedWindow(scope.firstDate, scope.throughDate, now);
  if (!validFixture(scope, timeoutMs) || !isResourceGuid(scope.accountGuid, 'ACT') || !window) fail('invalid_activity');
  const paths = fixturePaths(scope.userGuid, scope.memberGuid);
  const accountPath = `/accounts/${scope.accountGuid}`;

  return withFeedReader({ transport, signal, timeoutMs, fail, parse: parseActivity,
    knownError: error => error instanceof MxIntegrationReadError, onNotFound: () => fail('fixture_not_found') }, async read => {
    const institutionGuid = await verifyMember(read, scope);
    const importedAt = await verifyCheckingAccount(read, scope, institutionGuid, now);
    const seen = new Set<string>();
    const postings: ObservedPosting[] = [];
    let total: number | undefined;
    let pages = 1;
    let credits = 0;
    let debits = 0;
    let zeroAmounts = 0;
    let postedOutsideWindow = 0;
    let pending = 0;
    let unsupported = 0;
    let endBoundaryRows = 0;

    for (let page = 1; page <= pages; page++) {
      const url = new URL(`${paths.member}${accountPath}/transactions`, mxIntegrationOrigin);
      url.search = new URLSearchParams({ page: String(page), records_per_page: String(pageSize),
        from_date: scope.firstDate, to_date: window.beforeDate }).toString();
      const { transactions, pagination } = record(await read(url));
      const bounded = pageWindow(pagination, page, total);
      total = bounded.total;
      pages = bounded.pages;
      if (!Array.isArray(transactions) || transactions.length !== bounded.entries) fail('invalid_response');

      for (const value of transactions) {
        const transaction = record(value);
        if (!isResourceGuid(transaction.guid, 'TRN')) fail('invalid_response');
        const guid = transaction.guid.toLowerCase();
        if (seen.has(guid)) fail('invalid_response');
        seen.add(guid);
        const transactionPath = `/transactions/${transaction.guid}`;
        if (transaction.self !== paths.user + transactionPath && transaction.self !== paths.user + accountPath + transactionPath) {
          fail('fixture_mismatch');
        }
        if (transaction.user !== undefined) verifyReference(transaction.user, scope.userGuid, paths.user);
        if (transaction.member !== undefined) verifyMemberReference(transaction.member, scope, institutionGuid);
        if (transaction.account !== undefined) {
          const account = record(transaction.account);
          verifyAccountReference(account, scope.accountGuid, scope, institutionGuid);
          if (account.type != null && account.type !== 'CHECKING') fail('account_changed');
        }
        if (transaction.institution !== undefined) verifyInstitutionReference(transaction.institution, institutionGuid, scope.institutionCode);

        const day = calendarDay(transaction.date);
        if (day < window.from || day > window.until) fail('invalid_response');
        if (day === window.until) { endBoundaryRows++; continue; }
        const details = record(transaction.details);
        if (!Number.isFinite(day) || transaction.currency_code !== 'USD' || details.is_manual !== false || details.has_been_split !== false) {
          unsupported++;
          continue;
        }
        if (transaction.status === 'PENDING') { pending++; continue; }
        const postedAt = timestamp(details.posted_at);
        const amount = transaction.amount;
        if (transaction.status !== 'POSTED' || !Number.isFinite(postedAt) || postedAt > now ||
            typeof amount !== 'number' || !Number.isSafeInteger(amount) ||
            (transaction.type !== 'CREDIT' && transaction.type !== 'DEBIT' && !(transaction.type === null && amount === 0))) {
          unsupported++;
          continue;
        }
        if (amount === 0) {
          zeroAmounts++;
        } else {
          const description = observedPostingDescription(transaction.description);
          if (!description) { unsupported++; continue; }
          const credit = transaction.type === 'CREDIT';
          if (credit) credits++;
          else debits++;
          postings.push({ id: guid, transactionDate: new Date(day).toISOString().slice(0, 10),
            date: new Date(postedAt).toISOString().slice(0, 10), amountCents: credit ? Math.abs(amount) : -Math.abs(amount),
            currency: 'USD', description, posted: true });
        }
        if (postedAt < window.from || postedAt >= window.until) postedOutsideWindow++;
      }
    }

    await verifyMember(read, { ...scope, expectedGuid: institutionGuid });
    if (await verifyCheckingAccount(read, scope, institutionGuid, now) !== importedAt) fail('account_changed');
    const observation: ObservedBankActivity = { coverage: 'observed', source: { provider: 'mx', environment: 'integration',
      ownerId: scope.userGuid, connectionId: scope.memberGuid, accountId: scope.accountGuid, institutionId: institutionGuid, currency: 'USD' },
      transactionStart: scope.firstDate, transactionThrough: scope.throughDate, postings, pending, shadows: null, unsupported };
    return { observation, summary: { result: 'observed' as const, environment: 'integration' as const, scope: 'fictional_checking_history' as const,
      observedRows: seen.size, posted: credits + debits + zeroAmounts, credits, debits, zeroAmounts, pending,
      unsupported, endBoundaryRows, postedOutsideWindow } };
  });
}

/** Keep the operator check's output limited to counts. */
export async function readMxIntegrationTransactions(options: TransactionRead) {
  return (await observeMxIntegrationTransactions(options)).summary;
}
