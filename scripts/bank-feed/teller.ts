// Caller owns credential transport, enrollment verification, and ledger commit.
// This reader has no default network transport and cannot identify a sandbox by host.
const origin = 'https://api.teller.io';
const providerId = /^[A-Za-z0-9][A-Za-z0-9_-]{0,127}$/;
const isoDay = /^\d{4}-\d{2}-\d{2}$/;
const decimal = /^([+-]?)(0|[1-9]\d{0,10})(?:\.(\d{1,2}))?$/;
const maximumWindowDays = 31;
const millisecondsPerDay = 86_400_000;
const maximumBytes = 1_048_576;
const maximumPages = 20;
const maximumPostings = 500;

type TellerTransport = (url: URL, init: RequestInit) => Promise<Response>;
type AccountOptions = {
  accountId: string;
  institutionId: string;
  enrollmentId: string;
  timeoutMs?: number;
  signal?: AbortSignal;
  transport: TellerTransport;
};
type Options = AccountOptions & {
  positiveAmount: 'inflow' | 'outflow';
  firstDate: string;
  throughDate: string;
  reportingDay: string;
  pageSize?: number;
};
type ReadJson = (url: URL) => Promise<unknown>;
type Posting = { id: string; date: string; amountCents: number; currency: 'USD'; description: string; posted: true };

const messages = {
  invalid_request: 'Check the reviewed Teller account and date window.',
  account_changed: 'Could not verify the reviewed Teller checking account.',
  access_denied: 'Teller did not grant read access.',
  rate_limited: 'Teller asked to slow down the refresh.',
  unavailable: 'The Teller read could not be completed.',
  invalid_response: 'Teller returned an unverifiable response.',
  incomplete: 'Could not finish reading the Teller posting window.',
  too_large: 'The Teller response exceeded the read limit.',
  timeout: 'The Teller read timed out.',
  cancelled: 'The Teller read was cancelled.',
};

type ErrorCode = keyof typeof messages;

export class TellerReadError extends Error {
  readonly code: ErrorCode;

  constructor(code: ErrorCode) {
    super(messages[code]);
    this.code = code;
    this.name = 'TellerReadError';
  }
}

function fail(code: ErrorCode): never { throw new TellerReadError(code); }

function object(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

function validId(value: unknown): value is string {
  return typeof value === 'string' && providerId.test(value);
}

function validDay(value: unknown): value is string {
  if (typeof value !== 'string' || !isoDay.test(value) || value < '1900-01-01') return false;
  const day = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(day.getTime()) && day.toISOString().slice(0, 10) === value;
}

function validWindow(first: string, end: string, reportingDay: string) {
  if (!validDay(first) || !validDay(end) || !validDay(reportingDay) || first > end || end > reportingDay) return false;
  const elapsed = Date.parse(`${end}T00:00:00Z`) - Date.parse(`${first}T00:00:00Z`);
  return elapsed < maximumWindowDays * millisecondsPerDay;
}

function cents(value: unknown, positiveAmount: Options['positiveAmount']) {
  const match = typeof value === 'string' && decimal.exec(value);
  if (!match) fail('invalid_response');
  const magnitude = BigInt(match[2]) * 100n + BigInt((match[3] ?? '').padEnd(2, '0'));
  if (magnitude > 1_000_000_000_000n) fail('invalid_response');
  return (match[1] === '-' ? -1 : 1) * (positiveAmount === 'inflow' ? 1 : -1) * Number(magnitude);
}

async function readJson(transport: TellerTransport, url: URL, signal: AbortSignal, takeBytes: (count: number) => void): Promise<unknown> {
  signal.throwIfAborted();
  const requestedUrl = url.href;
  let response: Response;
  try {
    response = await transport(url, { method: 'GET', redirect: 'error', cache: 'no-store', credentials: 'omit',
      referrerPolicy: 'no-referrer', headers: { Accept: 'application/json' }, signal });
  } catch {
    signal.throwIfAborted();
    return fail('unavailable');
  }
  const unexpectedUrl = response.redirected || (response.url !== '' && response.url !== requestedUrl);
  if (signal.aborted || response.status !== 200 || unexpectedUrl) {
    void response.body?.cancel().catch(() => {});
    signal.throwIfAborted();
    if (unexpectedUrl || (response.status >= 300 && response.status < 400)) fail('invalid_response');
    if (response.status === 401 || response.status === 403) fail('access_denied');
    if (response.status === 429) fail('rate_limited');
    fail('unavailable');
  }
  if (!response.body) fail('invalid_response');
  const reader = response.body.getReader();
  const stop = () => { void reader.cancel().catch(() => {}); };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const pieces: string[] = [];
  signal.addEventListener('abort', stop, { once: true });
  try {
    for (;;) {
      const chunk = await reader.read().catch(() => fail('invalid_response'));
      signal.throwIfAborted();
      if (chunk.done) break;
      takeBytes(chunk.value.byteLength);
      pieces.push(decoder.decode(chunk.value, { stream: true }));
    }
    return JSON.parse(pieces.join('') + decoder.decode());
  } catch (error) {
    signal.throwIfAborted();
    if (error instanceof TellerReadError) throw error;
    return fail('invalid_response');
  } finally {
    signal.removeEventListener('abort', stop);
    stop();
    reader.releaseLock();
  }
}

async function collectPostings({ accountId, positiveAmount, firstDate, throughDate, pageSize = 100 }: Options,
  read: ReadJson, transactionsUrl: URL) {
  const postings: Posting[] = [];
  const seen = new Set<string>();
  let fromId: string | undefined;
  let previousDay = throughDate;
  for (let page = 0; page < maximumPages; page++) {
    const url = new URL(transactionsUrl);
    url.searchParams.set('start_date', firstDate);
    url.searchParams.set('end_date', throughDate);
    url.searchParams.set('count', String(pageSize));
    if (fromId) url.searchParams.set('from_id', fromId);
    const result = await read(url);
    if (!Array.isArray(result) || result.length > pageSize) fail('incomplete');
    if (result.length === 0) {
      return { coverage: 'observed' as const, externalAccountId: accountId, currency: 'USD' as const,
        startDate: firstDate, throughDate, postings };
    }
    for (const raw of result) {
      const entry = object(raw);
      if (!entry || entry.account_id !== accountId || !validId(entry.id) || !validDay(entry.date) ||
          entry.date < firstDate || entry.date > previousDay || seen.has(entry.id)) fail('incomplete');
      if ((Object.hasOwn(entry, 'currency') && entry.currency !== 'USD') ||
          (entry.status !== 'posted' && entry.status !== 'pending') || typeof entry.description !== 'string' ||
          !entry.description.trim() || entry.description.length > 512 || /[\p{Cc}\p{Cs}]/u.test(entry.description)) fail('invalid_response');
      const amountCents = cents(entry.amount, positiveAmount);
      if (entry.status === 'posted') {
        if (!amountCents) fail('invalid_response');
        if (postings.length === maximumPostings) fail('too_large');
        const description = entry.description.replace(/\p{Cf}/gu, '').trim()
          .replace(/(?:\p{Nd}[./\p{Zs}\p{Dash}]*){6,}\p{Nd}/gu, '••••');
        if (!description) fail('invalid_response');
        postings.push({ id: entry.id, date: entry.date, amountCents, currency: 'USD', description, posted: true });
      }
      seen.add(entry.id);
      fromId = entry.id;
      previousDay = entry.date;
    }
  }
  return fail('incomplete');
}

async function withTellerAccount<T>({ accountId, institutionId, enrollmentId, transport, signal, timeoutMs = 15_000 }: AccountOptions,
  useAccount: (read: ReadJson, account: Record<string, unknown>) => T | Promise<T>): Promise<T> {
  if (![accountId, institutionId, enrollmentId].every(validId) || typeof transport !== 'function' ||
      !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) fail('invalid_request');
  if (signal?.aborted) fail('cancelled');
  const deadline = new AbortController();
  const scope = signal ? AbortSignal.any([signal, deadline.signal]) : deadline.signal;
  const accountUrl = new URL(`/accounts/${accountId}`, origin);
  let bytes = 0;
  const read: ReadJson = (url) => readJson(transport, url, scope, (count) => {
    bytes += count;
    if (bytes > maximumBytes) fail('too_large');
  });
  async function verifyAndRead() {
    const account = object(await read(accountUrl));
    if (!account || account.id !== accountId || account.enrollment_id !== enrollmentId ||
        object(account.institution)?.id !== institutionId || account.currency !== 'USD' || account.status !== 'open' ||
        account.type !== 'depository' || account.subtype !== 'checking') {
      fail('account_changed');
    }
    return useAccount(read, account);
  }

  let stop!: () => void;
  const interrupted = new Promise<never>((_, reject) => { stop = () => reject(scope.reason); });
  scope.addEventListener('abort', stop, { once: true });
  const timer = setTimeout(() => deadline.abort(), timeoutMs);
  try {
    return await Promise.race([interrupted, verifyAndRead()]);
  } catch (error) {
    if (signal?.aborted) fail('cancelled');
    if (deadline.signal.aborted) fail('timeout');
    if (error instanceof TellerReadError) throw error;
    return fail('unavailable');
  } finally {
    clearTimeout(timer);
    scope.removeEventListener('abort', stop);
  }
}

/** Verify only the reviewed account metadata and discard the response. */
export function verifyTellerAccount(options: AccountOptions): Promise<void> {
  return withTellerAccount(options, () => undefined);
}

/** Traverse the bounded window as observed. The caller supplies the trusted reporting day. */
export async function readTellerPostedTransactions(options: Options) {
  const request = { ...options };
  const { accountId, firstDate, throughDate, reportingDay, positiveAmount, pageSize = 100 } = request;
  if (!validWindow(firstDate, throughDate, reportingDay) || (positiveAmount !== 'inflow' && positiveAmount !== 'outflow') ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 100) fail('invalid_request');
  return withTellerAccount(request, (read, account) => {
    const transactionsUrl = new URL(`/accounts/${accountId}/transactions`, origin);
    if (object(account.links)?.transactions !== transactionsUrl.href) fail('account_changed');
    return collectPostings(request, read, transactionsUrl);
  });
}
