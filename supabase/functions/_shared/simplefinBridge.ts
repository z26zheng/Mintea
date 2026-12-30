// Server-side SimpleFIN Bridge transport. Keep access credentials and source
// identifiers on the server. The only outbound hosts are the official Bridge.
import { hasPaymentCardNumber } from './paymentCardNumber.mjs';

export type SimplefinHost = 'bridge.simplefin.org' | 'beta-bridge.simplefin.org';

export type SimplefinAccess = {
  host: SimplefinHost;
  username: string;
  password: string;
};

export type SimplefinWarning =
  | 'service' | 'service_configuration' | 'authorization'
  | 'connection' | 'connection_authentication'
  | 'account' | 'account_failed' | 'account_incomplete'
  | 'unsupported_currency' | 'rate_limited' | 'unknown';

export type SimplefinTransaction = { id: string; posted: number; date: string; amountCents: number; description: string };

export type SimplefinAccount = {
  id: string;
  connectionId: string;
  name: string;
  currency: string;
  balanceCents: number;
  availableBalanceCents: number | null;
  balanceDate: string;
  transactions: SimplefinTransaction[];
};

export type SimplefinSnapshot = {
  accounts: SimplefinAccount[];
  warnings: SimplefinWarning[];
  skippedPendingCount: number;
};

const messages = {
  invalid_setup_token: 'Enter a valid SimpleFIN Bridge setup token.',
  claim_denied: 'SimpleFIN could not claim this token. Revoke it in SimpleFIN and generate another.',
  invalid_access: 'The saved SimpleFIN connection is invalid.',
  access_denied: 'SimpleFIN access was denied. Review the connection in SimpleFIN.',
  payment_required: 'Review your SimpleFIN subscription.',
  rate_limited: 'SimpleFIN is limiting requests. Try again later.',
  timeout: 'SimpleFIN took too long to respond.',
  cancelled: 'The SimpleFIN request was cancelled.',
  unavailable: 'Could not reach SimpleFIN. Try again later.',
  invalid_response: 'SimpleFIN returned data that could not be verified.',
  response_too_large: 'SimpleFIN returned too much data to verify.',
  invalid_calendar: 'The SimpleFIN reporting calendar could not be verified.',
} as const;

export type SimplefinErrorCode = keyof typeof messages;

export class SimplefinBridgeError extends Error {
  constructor(readonly code: SimplefinErrorCode) {
    super(messages[code]);
    this.name = 'SimplefinBridgeError';
  }
}

type RequestOptions = { fetch?: typeof fetch; signal?: AbortSignal; timeoutMs?: number };
type ReadOptions = RequestOptions & { timeZone: string; now?: Date };
type JsonObject = Record<string, unknown>;

const bridgeRoot = '/simplefin';
const claimPath = /^https:\/\/(?:bridge\.simplefin\.org|beta-bridge\.simplefin\.org)\/simplefin\/claim\/[A-Za-z0-9_~-][A-Za-z0-9._~-]{0,255}$/;
const accessPath = /^https:\/\/[^/?#@\\]+@(?:bridge\.simplefin\.org|beta-bridge\.simplefin\.org)\/simplefin\/?$/;
const credential = /^[!-~]{1,256}$/;
const daySeconds = 86_400;
const lastIsoSecond = 253_402_300_799; // 9999-12-31T23:59:59Z
const knownCurrencies = new Set(Intl.supportedValuesOf('currency'));
// Keep the standalone Edge bundle in sync with MANUAL_ACCOUNT_CURRENCIES.
const importCurrencies = new Set(
  'AED AMD ANG AOA ARS AUD AWG AZN BAM BBD BDT BGN BMD BND BOB BRL BSD BTN BWP BYN BZD CAD CDF CHF CNY CRC CUC CUP CVE CZK DKK DOP DZD EGP ERN ETB EUR FJD FKP GBP GEL GHS GIP GMD GTQ GYD HKD HNL HRK HTG ILS INR JMD KES KGS KHR KYD KZT LKR LRD LSL MAD MDL MKD MNT MOP MRU MUR MVR MWK MXN MYR MZN NAD NGN NIO NOK NPR NZD PAB PEN PGK PHP PLN QAR RON RSD RUB SAR SBD SCR SDG SEK SGD SHP SLE SRD SSP STN SVC SZL THB TJS TMT TOP TRY TTD TWD TZS UAH USD UYU UZS VES WST XCD XCG ZAR ZMW ZWG ZWL'.split(' '),
);

export function isSimplefinPreviewCurrency(currency: string): boolean {
  return importCurrencies.has(currency);
}

function fail(code: SimplefinErrorCode): never {
  throw new SimplefinBridgeError(code);
}

function isHost(value: unknown): value is SimplefinHost {
  return value === 'bridge.simplefin.org' || value === 'beta-bridge.simplefin.org';
}

function isObject(value: unknown): value is JsonObject {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

export function parseSimplefinAccess(value: unknown): SimplefinAccess {
  if (!isObject(value)) fail('invalid_access');
  const { host, username, password } = value;
  if (!isHost(host) || typeof username !== 'string' || !credential.test(username) || username.includes(':') ||
      typeof password !== 'string' || !credential.test(password)) fail('invalid_access');
  return { host, username, password };
}

function parseClaimUrl(token: string): URL {
  if (typeof token !== 'string') fail('invalid_setup_token');
  const encoded = token.trim();
  if (encoded.length > 2048 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) fail('invalid_setup_token');
  try {
    const decoded = atob(encoded);
    const canonical = btoa(decoded);
    if ((encoded !== canonical && encoded !== canonical.replace(/=+$/, '')) || !claimPath.test(decoded)) {
      fail('invalid_setup_token');
    }
    return new URL(decoded);
  } catch {
    return fail('invalid_setup_token');
  }
}

function parseAccessUrl(text: string): SimplefinAccess {
  const raw = text.trim();
  if (!accessPath.test(raw) || !/^[!-~]+$/.test(raw)) fail('invalid_response');
  try {
    const url = new URL(raw);
    return parseSimplefinAccess({
      host: url.hostname, username: decodeURIComponent(url.username), password: decodeURIComponent(url.password),
    });
  } catch {
    return fail('invalid_response');
  }
}

function bounded<T>(work: () => Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise((resolve, reject) => {
    if (signal.aborted) return reject(new Error());
    const abort = () => reject(new Error());
    signal.addEventListener('abort', abort, { once: true });
    void work().then(resolve, reject).finally(() => signal.removeEventListener('abort', abort));
  });
}

async function readBody(response: Response, limit: number, signal: AbortSignal): Promise<string> {
  const contentLength = response.headers.get('content-length');
  if (contentLength !== null && Number(contentLength) > limit) {
    void response.body?.cancel().catch(() => {});
    fail('response_too_large');
  }
  if (!response.body) fail('invalid_response');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const chunks: string[] = [];
  let bytes = 0;
  let ended = false;
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  try {
    while (true) {
      const { value, done } = await reader.read();
      signal.throwIfAborted();
      if (done) {
        ended = true;
        return chunks.join('') + decoder.decode();
      }
      bytes += value.byteLength;
      if (bytes > limit) fail('response_too_large');
      chunks.push(decoder.decode(value, { stream: true }));
    }
  } catch (error) {
    if (error instanceof SimplefinBridgeError) throw error;
    if (signal.aborted) signal.throwIfAborted();
    return fail('invalid_response');
  } finally {
    signal.removeEventListener('abort', cancel);
    if (!ended) cancel();
    reader.releaseLock();
  }
}

async function request(
  url: URL, init: RequestInit, options: RequestOptions, limit: number, claim: boolean,
): Promise<string> {
  const timeoutMs = options.timeoutMs ?? 12_000;
  if (!Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > 60_000) fail('unavailable');
  const deadline = AbortSignal.timeout(timeoutMs);
  const signal = options.signal ? AbortSignal.any([options.signal, deadline]) : deadline;
  try {
    return await bounded(async () => {
      const response = await (options.fetch ?? fetch)(url, {
        ...init, signal, redirect: 'error', cache: 'no-store', credentials: 'omit', referrerPolicy: 'no-referrer',
      });
      signal.throwIfAborted();
      if (response.status !== 200 || response.redirected) {
        void response.body?.cancel().catch(() => {});
        if (response.redirected || (response.status >= 300 && response.status < 400)) fail('unavailable');
        if (response.status === 401 || response.status === 403) fail(claim ? 'claim_denied' : 'access_denied');
        if (response.status === 402) fail('payment_required');
        if (response.status === 429) fail('rate_limited');
        fail('unavailable');
      }
      return await readBody(response, limit, signal);
    }, signal);
  } catch (error) {
    if (options.signal?.aborted) fail('cancelled');
    if (deadline.aborted) fail('timeout');
    if (error instanceof SimplefinBridgeError) throw error;
    return fail('unavailable');
  }
}

/** Validate locally before reserving the claim. Never expose the decoded URL. */
export function validateSimplefinSetupToken(token: string): void {
  parseClaimUrl(token);
}

/** Claim once. Never retry automatically, as the Bridge may have used the token. */
export async function claimSimplefinSetupToken(token: string, options: RequestOptions = {}): Promise<SimplefinAccess> {
  const url = parseClaimUrl(token);
  return parseAccessUrl(await request(url, {
    method: 'POST', headers: { Accept: 'text/plain' }, body: '',
  }, options, 4096, true));
}

function calendar(timeZone: string) {
  if (typeof timeZone !== 'string' || !timeZone) fail('invalid_calendar');
  try {
    return new Intl.DateTimeFormat('en-CA', {
      timeZone, calendar: 'iso8601', numberingSystem: 'latn', year: 'numeric', month: '2-digit', day: '2-digit',
    });
  } catch {
    return fail('invalid_calendar');
  }
}

function isoDate(formatter: Intl.DateTimeFormat, seconds: number): string {
  const parts = formatter.formatToParts(seconds * 1000);
  const year = parts.find(({ type }) => type === 'year')?.value.padStart(4, '0');
  const month = parts.find(({ type }) => type === 'month')?.value;
  const day = parts.find(({ type }) => type === 'day')?.value;
  const date = `${year}-${month}-${day}`;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) fail('invalid_response');
  return date;
}

/** Include today and the previous 29 reporting days, through the current second. */
function dateWindow(formatter: Intl.DateTimeFormat, now: Date) {
  const current = Math.floor(now.getTime() / 1000);
  if (!Number.isSafeInteger(current) || current < 32 * daySeconds || current > lastIsoSecond - daySeconds) fail('invalid_calendar');
  const today = isoDate(formatter, current);
  const nominal = Date.parse(`${today}T00:00:00Z`) / 1000 - 29 * daySeconds;
  const earliest = new Date(nominal * 1000).toISOString().slice(0, 10);
  // Find the first second on the requested calendar date in this zone. This
  // handles offset changes, including zones which skip local midnight.
  let low = nominal - 2 * daySeconds;
  let high = nominal + 2 * daySeconds;
  while (low < high) {
    const midpoint = Math.floor((low + high) / 2);
    if (isoDate(formatter, midpoint) < earliest) low = midpoint + 1;
    else high = midpoint;
  }
  return { start: low, end: current + 1 };
}

function timestamp(value: unknown, minimum: number): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < minimum || value > lastIsoSecond) {
    fail('invalid_response');
  }
  return value;
}

function cents(value: unknown): number {
  const match = typeof value === 'string' && value.length <= 48
    ? /^(-?)(\d+)(?:\.(\d{1,2})0*)?$/.exec(value)
    : null;
  if (!match) fail('invalid_response');
  const [, sign, units, decimals] = match;
  const absolute = BigInt(units) * 100n + BigInt((decimals ?? '').padEnd(2, '0'));
  if (absolute > BigInt(Number.MAX_SAFE_INTEGER)) fail('invalid_response');
  return sign && absolute > 0n ? -Number(absolute) : Number(absolute);
}

function id(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 256 || /\p{C}/u.test(value)) fail('invalid_response');
  return value;
}

function display(value: unknown): string {
  if (typeof value !== 'string' || !value.trim() || value.length > 512) fail('invalid_response');
  const safe = value.replace(/[\p{C}\p{Z}]/gu, ' ').trim().replace(/(?:\p{Nd}[ ./-]*){6,}\p{Nd}/gu, '••••');
  if (!safe) fail('invalid_response');
  // Cover non-ASCII group separators before the provider review is staged.
  return hasPaymentCardNumber(safe) ? '••••' : safe;
}

function warning(code: string): SimplefinWarning {
  switch (code) {
    case 'gen.api': return 'service_configuration';
    case 'gen.auth': return 'authorization';
    case 'con.auth': return 'connection_authentication';
    case 'act.failed': return 'account_failed';
    case 'act.missingdata': return 'account_incomplete';
  }
  switch (code.split('.')[0]) {
    case 'gen': return 'service';
    case 'con': return 'connection';
    case 'act': return 'account';
    default: return 'unknown';
  }
}

function warnings(response: JsonObject): Set<SimplefinWarning> {
  if (!Array.isArray(response.errlist) || (response.errors !== undefined && !Array.isArray(response.errors))) {
    fail('invalid_response');
  }
  const result = new Set<SimplefinWarning>();
  for (const item of response.errlist) {
    if (!isObject(item) || typeof item.code !== 'string' || item.code.length > 64) fail('invalid_response');
    result.add(warning(item.code));
  }
  if (Array.isArray(response.errors)) {
    for (const error of response.errors) {
      if (typeof error !== 'string') fail('invalid_response');
      if (/rate limit|too many requests|quota/i.test(error)) result.add('rate_limited');
      else if (!response.errlist.length) result.add('unknown');
    }
  }
  return result;
}

function parseSnapshot(text: string, formatter: Intl.DateTimeFormat, window: { start: number; end: number }): SimplefinSnapshot {
  let response: unknown;
  try {
    response = JSON.parse(text);
  } catch {
    return fail('invalid_response');
  }
  if (!isObject(response) || !Array.isArray(response.accounts)) fail('invalid_response');
  const parsedWarnings = warnings(response);
  const accounts = new Map<string, { account: SimplefinAccount; signature: string; transactions: Map<string, string> }>();
  let skippedPendingCount = 0;
  for (const raw of response.accounts) {
    if (!isObject(raw) || typeof raw.currency !== 'string') fail('invalid_response');
    if (!isSimplefinPreviewCurrency(raw.currency)) {
      if (!knownCurrencies.has(raw.currency)) fail('invalid_response');
      parsedWarnings.add('unsupported_currency');
      continue;
    }
    if (raw.transactions !== undefined && !Array.isArray(raw.transactions)) fail('invalid_response');

    const account: SimplefinAccount = {
      id: id(raw.id), connectionId: id(raw.conn_id), name: display(raw.name), currency: raw.currency,
      balanceCents: cents(raw.balance),
      availableBalanceCents: raw['available-balance'] === undefined ? null : cents(raw['available-balance']),
      balanceDate: isoDate(formatter, timestamp(raw['balance-date'], 1)),
      transactions: [],
    };
    const key = JSON.stringify([account.connectionId, account.id]);
    const signature = JSON.stringify([account, raw['balance-date'], raw.name]);
    const existing = accounts.get(key) ?? { account, signature, transactions: new Map<string, string>() };
    if (existing.signature !== signature) fail('invalid_response');
    accounts.set(key, existing);

    for (const transaction of raw.transactions ?? []) {
      if (!isObject(transaction) || (transaction.pending !== undefined && typeof transaction.pending !== 'boolean')) {
        fail('invalid_response');
      }
      const transactionId = id(transaction.id);
      const pending = transaction.pending === true || (transaction.pending === undefined && transaction.posted === 0);
      const posted = timestamp(transaction.posted, pending ? 0 : 1);
      const amountCents = cents(transaction.amount);
      const description = display(transaction.description);
      const signature = JSON.stringify([pending, posted, amountCents, transaction.description]);
      const previous = existing.transactions.get(transactionId);
      if (previous === signature) continue;
      if (previous !== undefined) fail('invalid_response');
      existing.transactions.set(transactionId, signature);
      if (pending) skippedPendingCount++;
      else if (posted >= window.start && posted < window.end) {
        existing.account.transactions.push({ id: transactionId, posted, date: isoDate(formatter, posted), amountCents, description });
      }
    }
  }
  return { accounts: [...accounts.values()].map(({ account }) => account), warnings: [...parsedWarnings], skippedPendingCount };
}

export async function readSimplefinAccounts(access: SimplefinAccess, options: ReadOptions): Promise<SimplefinSnapshot> {
  const { host, username, password } = parseSimplefinAccess(access);
  const formatter = calendar(options.timeZone);
  const window = dateWindow(formatter, options.now ?? new Date());
  const url = new URL(`https://${host}${bridgeRoot}/accounts`);
  url.search = new URLSearchParams({
    version: '2', 'start-date': String(window.start), 'end-date': String(window.end),
  }).toString();
  const body = await request(url, {
    method: 'GET', headers: { Accept: 'application/json', Authorization: `Basic ${btoa(`${username}:${password}`)}` },
  }, options, 8 * 1024 * 1024, false);
  return parseSnapshot(body, formatter, window);
}
