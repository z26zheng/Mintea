// Mastercard Open Finance US (Finicity) uses a common API origin. Require
// a verified testing customer before requesting any account or transaction.
import { hasDuplicateFinicityFields } from './finicity-json.mjs';
import { exactFeedCents, observedPostingDescription, type ObservedBankActivity, type ObservedPosting } from './observed-activity.ts';
import { withFeedReader, type FeedTransport, type ReadJson } from './read.ts';

const origin = 'https://api.finicity.com';
const secondsPerDay = 86_400;
const maxAccounts = 100;
const maxRows = 500;
const maxPages = 20;
// Match the account types used by the offline institution comparison.
const accountTypes = {
  checking: 'checking', savings: 'savings', cd: 'other-depository', moneyMarket: 'other-depository',
  creditCard: 'credit-card', lineOfCredit: 'line-of-credit',
  loan: 'loan', mortgage: 'loan', studentLoan: 'loan', studentLoanAccount: 'loan', studentLoanGroup: 'loan',
  investment: 'investment', investmentTaxDeferred: 'investment', brokerageAccount: 'investment',
  employeeStockPurchasePlan: 'investment', ira: 'investment', roth: 'investment', rollover: 'investment',
  '401a': 'investment', '401k': 'investment', '403b': 'investment', '457': 'investment', '457plan': 'investment',
  '529': 'investment', '529plan': 'investment',
  roth401k: 'investment', ugma: 'investment', utma: 'investment', keogh: 'investment', educationSavings: 'investment',
  pension: 'investment', profitSharingPlan: 'investment', sepIRA: 'investment', simpleIRA: 'investment',
  thriftSavingsPlan: 'investment', variableAnnuity: 'investment',
} as const;
type AccountType = typeof accountTypes[keyof typeof accountTypes];
const messages = {
  invalid_request: 'Check the testing customer and reviewed FinBank settings.',
  wrong_environment: 'Could not verify a Mastercard testing customer.',
  account_changed: 'Could not verify the same refreshed FinBank account.',
  access_denied: 'The Open Finance project did not grant read access.',
  rate_limited: 'The Open Finance project asked to slow down.',
  unavailable: 'Could not finish the FinBank read.',
  invalid_response: 'The FinBank response could not be verified.',
  too_large: 'The FinBank response exceeded the read limit.',
  incomplete: 'The observed transaction pages did not agree.',
  timeout: 'The FinBank read timed out.',
  cancelled: 'The FinBank read was cancelled.',
};

type ErrorCode = keyof typeof messages;
export class FinicityReadError extends Error {
  readonly code: ErrorCode;
  constructor(code: ErrorCode) {
    super(messages[code]);
    this.name = 'FinicityReadError';
    this.code = code;
  }
}

export function finicityReadErrorCode(error: unknown): ErrorCode {
  const code = error instanceof FinicityReadError ? error.code : undefined;
  return typeof code === 'string' && Object.hasOwn(messages, code) ? code : 'unavailable';
}

function fail(code: ErrorCode): never { throw new FinicityReadError(code); }

type Login = { customerId: string; testUsername: string; institutionId: string; institutionLoginId: string };
type Review = Login & {
  accountId: string;
  firstDate: string; throughDate: string; pageSize?: number;
};
type ReadOptions = { transport: FeedTransport; signal?: AbortSignal; timeoutMs?: number };

function asRecord(value: unknown) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_response');
  return value as Record<string, unknown>;
}

function id(value: unknown): value is string {
  return typeof value === 'string' && /^[1-9]\d{0,15}$/.test(value) && Number.isSafeInteger(Number(value));
}

function integer(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value > 0;
}

function verifyLoginSettings({ customerId, testUsername, institutionId, institutionLoginId }: Login) {
  if (typeof testUsername !== 'string' || !/^[A-Za-z0-9_-]{6,255}$/.test(testUsername) ||
      ![customerId, institutionId, institutionLoginId].every(id)) fail('invalid_request');
}

async function verifyTestingCustomer(read: ReadJson, { customerId, testUsername }: Login) {
  const url = new URL('/aggregation/v1/customers', origin);
  url.search = new URLSearchParams({ type: 'testing', username: testUsername, limit: '1' }).toString();
  const result = asRecord(await read(url));
  if (result.displaying !== 1 || result.moreAvailable !== false || (result.found !== undefined && result.found !== 1) ||
      !Array.isArray(result.customers) || result.customers.length !== 1) fail('wrong_environment');
  const customer = asRecord(result.customers[0]);
  if (customer.id !== customerId || customer.username !== testUsername || customer.type !== 'testing') fail('wrong_environment');
}

function matchesLogin(account: Record<string, unknown>, { customerId, institutionId, institutionLoginId }: Login) {
  return account.customerId === customerId && account.institutionId === institutionId &&
    account.institutionLoginId === Number(institutionLoginId);
}

function dayStart(day: string) {
  if (typeof day !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(day) || day < '2000-01-01') fail('invalid_request');
  const ms = Date.parse(day + 'T00:00:00Z');
  if (!Number.isFinite(ms) || new Date(ms).toISOString().slice(0, 10) !== day) fail('invalid_request');
  return ms / 1000;
}

const integerFields = new Set(['id', 'customerId', 'accountId', 'institutionLoginId', 'aggregationStatusCode',
  'aggregationSuccessDate', 'postedDate', 'transactionDate', 'found', 'displaying']);

// Node 22 supplies the wire token as source. An amount, ID, timestamp or
// count can otherwise round to a plausible value before validation.
function parse(text: string): unknown {
  const body: unknown = JSON.parse(text, (key, value: unknown, context?: { source?: string }) => {
    if (typeof value !== 'number') return value;
    if (key === 'amount') return exactFeedCents(context?.source);
    if (integerFields.has(key) &&
      (!Number.isSafeInteger(value) || !/^(?:0|[1-9]\d*)$/.test(context?.source ?? ''))) return null;
    return value;
  });
  if (hasDuplicateFinicityFields(text)) fail('invalid_response');
  return body;
}

function authorizationTime(value: unknown): number {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value)) {
    fail('account_changed');
  }
  const ms = Date.parse(value);
  const day = value.slice(0, 10);
  if (!Number.isFinite(ms) || new Date(day).toISOString().slice(0, 10) !== day) fail('account_changed');
  return ms;
}

function accountReadiness(account: Record<string, unknown>, now: number) {
  const { aggregationSuccessDate: refreshed } = account;
  if (account.status !== 'active' || account.aggregationStatusCode !== 0 || !integer(refreshed) || refreshed > now / 1000) return null;
  const { authorizationStartDate, authorizationEndDate, authorizationExpires } = account;
  if (authorizationExpires !== undefined && typeof authorizationExpires !== 'boolean') fail('account_changed');
  const start = authorizationStartDate == null ? null : authorizationTime(authorizationStartDate);
  const end = authorizationEndDate == null ? null : authorizationTime(authorizationEndDate);
  if (authorizationExpires === true && end === null) fail('account_changed');
  if ((start !== null && start > now) || (end !== null && end <= now)) return null;
  return { refreshed, start, end, expires: authorizationExpires };
}

async function accountVersion(read: ReadJson, reviewed: Review) {
  const { customerId, accountId } = reviewed;
  const account = asRecord(await read(new URL(`/aggregation/v2/customers/${customerId}/accounts/${accountId}`, origin)));
  if (account.id !== accountId || !matchesLogin(account, reviewed) || account.type !== 'checking' || account.currency !== 'USD') {
    fail('account_changed');
  }
  return accountReadiness(account, Date.now()) ?? fail('account_changed');
}

/** Observe account types once for a reviewed fictional institution login. */
export async function readFinicitySandboxAccounts(options: Login & ReadOptions) {
  const login = { ...options };
  const { customerId, institutionLoginId, transport, signal, timeoutMs } = login;
  verifyLoginSettings(login);

  return withFeedReader({ transport, signal, timeoutMs, parse, fail, knownError: error => error instanceof FinicityReadError }, async read => {
    await verifyTestingCustomer(read, login);
    const url = new URL(`/aggregation/v1/customers/${customerId}/institutionLogins/${institutionLoginId}/accounts`, origin);
    const { accounts } = asRecord(await read(url));
    if (!Array.isArray(accounts)) fail('invalid_response');
    if (accounts.length > maxAccounts) fail('too_large');

    const now = Date.now();
    const seen = new Set<string>();
    const types: Partial<Record<AccountType, number>> = {};
    let unclassified = 0;
    let nonUsd = 0;
    let notReady = 0;
    for (const value of accounts) {
      const account = asRecord(value);
      const { id: accountId, type, currency } = account;
      if (!id(accountId) || !matchesLogin(account, login) || seen.has(accountId) ||
          typeof type !== 'string' || !type.trim() || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency)) {
        fail('invalid_response');
      }
      seen.add(accountId);
      if (currency !== 'USD') {
        nonUsd++;
        continue;
      }
      if (!accountReadiness(account, now)) {
        notReady++;
        continue;
      }
      if (Object.hasOwn(accountTypes, type)) {
        const group = accountTypes[type as keyof typeof accountTypes];
        types[group] = (types[group] ?? 0) + 1;
      } else {
        unclassified++;
      }
    }
    return { observedAccounts: seen.size, accountTypes: types, unclassified, nonUsd, notReady };
  });
}

function rowSnapshot({ id, customerId, accountId, currency, status, pending, isPending, transactionDate, postedDate,
  amount, description }: Record<string, unknown>) {
  return JSON.stringify({ id, customerId, accountId, currency, status, pending, isPending, transactionDate, postedDate,
    amount, description });
}

/** Observe an explicit transaction-date window. Posted dates can differ.
 * Never infer deletions, complete coverage or a ledger cursor from offset paging. */
export async function readFinicitySandboxTransactions(options: Review & ReadOptions) {
  const request = { ...options };
  const { customerId, accountId, institutionId, institutionLoginId, firstDate, throughDate, pageSize = 100,
    transport, signal, timeoutMs } = request;
  verifyLoginSettings(request);
  const from = dayStart(firstDate);
  const to = dayStart(throughDate) + secondsPerDay - 1;
  if (!id(accountId) || to < from ||
      to + 1 > Date.now() / 1000 || to - from >= 31 * secondsPerDay || !integer(pageSize) || pageSize > 100) fail('invalid_request');

  return withFeedReader({ transport, signal, timeoutMs, parse, fail, knownError: error => error instanceof FinicityReadError }, async read => {
    await verifyTestingCustomer(read, request);
    const version = await accountVersion(read, request);
    if (version.refreshed < to) fail('account_changed');

    async function readPage(offset: number, limit: number, expected: number | undefined) {
      const url = new URL(`/aggregation/v4/customers/${customerId}/accounts/${accountId}/transactions`, origin);
      url.search = new URLSearchParams({ fromDate: String(from), toDate: String(to), start: String(offset + 1),
        limit: String(limit), sort: 'desc', includePending: 'false' }).toString();
      const result = asRecord(await read(url));
      const { found, displaying, moreAvailable, transactions } = result;
      if (result.fromDate !== String(from) || result.toDate !== String(to) || result.sort !== 'desc' ||
          !(found === 0 || integer(found)) || !Array.isArray(transactions) || displaying !== transactions.length ||
          displaying > limit || (expected !== undefined && found !== expected) || offset + displaying > found ||
          moreAvailable !== String(offset + displaying < found)) fail('incomplete');
      if (found > maxRows) fail('too_large');
      return { found, rows: transactions.map(asRecord) };
    }

    const postings: ObservedPosting[] = [];
    const seen = new Set<number>();
    const pages: { offset: number; limit: number; snapshots: string[] }[] = [];
    let shadows = 0;
    let zeroAmounts = 0;
    let outsideWindow = 0;
    let previous = to;
    let expected: number | undefined;
    let boundary: string | undefined;
    for (let page = 0; page < maxPages; page++) {
      // Re-read the previous page's last row at each offset boundary. A stable
      // total alone can hide a row sliding into or out of the next page.
      const overlap = boundary === undefined ? 0 : 1;
      const offset = seen.size - overlap;
      const limit = Math.min(100, pageSize + overlap);
      const { found, rows } = await readPage(offset, limit, expected);
      expected = found;
      const snapshots = rows.map(rowSnapshot);
      if ((rows.length <= overlap && found !== 0) || (overlap && snapshots[0] !== boundary)) fail('incomplete');
      pages.push({ offset, limit, snapshots });
      boundary = snapshots.at(-1);
      for (const entry of rows.slice(overlap)) {
        if (entry.customerId !== Number(customerId) || entry.accountId !== Number(accountId) ||
            !integer(entry.id) || seen.has(entry.id) ||
            (entry.currency !== undefined && entry.currency !== 'USD')) fail('invalid_response');
        seen.add(entry.id);
        const sortTime = entry.transactionDate === undefined ? entry.postedDate : entry.transactionDate;
        if (!integer(sortTime) || sortTime < from || sortTime > previous) fail('incomplete');
        previous = sortTime;
        if (entry.status === 'shadow') { shadows++; continue; }
        if (entry.status !== 'active' || !integer(entry.postedDate) || entry.postedDate > Date.now() / 1000 ||
            (entry.pending !== undefined && entry.pending !== false) || (entry.isPending !== undefined && entry.isPending !== false) ||
            typeof entry.amount !== 'number' || !Number.isSafeInteger(entry.amount)) fail('invalid_response');
        if (entry.amount === 0) { zeroAmounts++; continue; }
        const description = observedPostingDescription(entry.description);
        if (!description) fail('invalid_response');
        // Filtering by the posting day a second time would lose a purchase
        // made in February but settled in March from both monthly reads.
        if (entry.postedDate < from || entry.postedDate > to) outsideWindow++;
        postings.push({ id: String(entry.id), transactionDate: entry.transactionDate === undefined ? null
          : new Date(sortTime * 1000).toISOString().slice(0, 10), date: new Date(entry.postedDate * 1000).toISOString().slice(0, 10),
          amountCents: entry.amount, currency: 'USD', description, posted: true });
      }
      if (seen.size === found) {
        // An interior row can change after its page was read while the
        // adjacent overlaps and the account's aggregation version stay equal.
        if (pages.length > 1) {
          for (const { offset, limit, snapshots } of pages.toReversed()) {
            const { rows } = await readPage(offset, limit, found);
            if (rows.length !== snapshots.length || rows.some((row, index) => rowSnapshot(row) !== snapshots[index])) {
              fail('incomplete');
            }
          }
        }
        const after = await accountVersion(read, request);
        if (after.refreshed !== version.refreshed || after.start !== version.start || after.end !== version.end ||
            after.expires !== version.expires) fail('account_changed');
        return { coverage: 'observed', source: { provider: 'finicity', environment: 'sandbox', ownerId: customerId,
          connectionId: institutionLoginId, accountId, institutionId, currency: 'USD' }, transactionStart: firstDate,
          transactionThrough: throughDate, postings, pending: null, shadows, unsupported: 0, zeroAmounts, outsideWindow
        } satisfies ObservedBankActivity & { zeroAmounts: number; outsideWindow: number };
      }
    }
    return fail('incomplete');
  });
}
