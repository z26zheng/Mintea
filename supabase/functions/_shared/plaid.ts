/**
 * Minimal Plaid REST client.
 *
 * Deliberately `fetch` rather than the `plaid` npm SDK: the SDK is built around
 * Node's http stack and pulls in a large dependency tree, while the parts we
 * need are half a dozen JSON endpoints.
 *
 * `PLAID_CLIENT_ID` and the per-environment secrets are read from the function
 * environment and never leave it.
 *
 * Every call names its environment explicitly. The environment-resolution
 * helpers live in `plaidEnvironment.ts` because they have to be unit-testable
 * from Node, which cannot import this file.
 */
import { HttpError } from './http.ts';
import { isAlreadyDisconnected } from './accountDeletion.ts';
import { checkPlaidAutomationDeadline, PlaidAutomationPaused } from './plaidAutomation.ts';
import {
  parsePlaidEnvironment,
  plaidHost,
  plaidSecretNames,
  type PlaidEnvironment,
} from './plaidEnvironment.ts';

export {
  isPlaidEnvironment,
  parsePlaidEnvironment,
  plaidHost,
  plaidSecretNames,
  PLAID_ENVIRONMENTS,
  type PlaidEnvironment,
} from './plaidEnvironment.ts';

export function requireEnv(name: string): string {
  const value = Deno.env.get(name);

  if (!value) {
    throw new HttpError(
      500,
      `Missing ${name}. Set it with: supabase secrets set ${name}=…`,
    );
  }

  return value;
}

/**
 * The secret for one environment.
 *
 * Tries `PLAID_SECRET_SANDBOX` / `PLAID_SECRET_PRODUCTION` first and falls back
 * to the original `PLAID_SECRET`, so a project mid-migration — or one that only
 * ever uses a single environment — keeps working.
 */
export function plaidSecret(environment: PlaidEnvironment): string {
  const names = plaidSecretNames(environment);

  for (const name of names) {
    const value = Deno.env.get(name);
    if (value) return value;
  }

  throw new HttpError(
    500,
    `Missing the Plaid secret for the ${environment} environment. Set it with: ` +
      `supabase secrets set ${names[0]}=…`,
  );
}

const plaidPaths = new Set([
  '/accounts/balance/get', '/accounts/get', '/institutions/get_by_id',
  '/item/get', '/item/public_token/exchange', '/item/remove', '/link/token/create',
  '/transactions/sync', '/webhook_verification_key/get',
]);
const maximumRequestBytes = 256 * 1024;
const maximumResponseBytes = 8 * 1024 * 1024;
const maximumErrorBytes = 64 * 1024;
const requestTimeoutMs = 25_000;
const encoder = new TextEncoder();
const errorIdentifier = /^[A-Z0-9_]{1,60}$/;

function identifier(value: unknown): string | null {
  return typeof value === 'string' && errorIdentifier.test(value) ? value : null;
}

function isObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export class PlaidApiError extends Error {
  readonly status: number;
  readonly code: string | null;
  readonly type: string | null;
  readonly hasRequestId: boolean;
  readonly hasGrantFields: boolean;

  constructor(status: number, body: unknown) {
    super('Plaid rejected the request.');
    this.name = 'PlaidApiError';
    this.status = status;
    const fields = isObject(body) ? body : {};
    this.code = identifier(fields.error_code);
    this.type = identifier(fields.error_type);
    this.hasRequestId = typeof fields.request_id === 'string' && /^[A-Za-z0-9_-]{1,96}$/.test(fields.request_id);
    // Exchange recovery still needs to detect contradictory replies without
    // retaining any grant, Item ID or raw provider message on the exception.
    this.hasGrantFields = Object.hasOwn(fields, 'access_token') || Object.hasOwn(fields, 'item_id');
  }
}

type TransportFailure = 'cancelled' | 'timeout' | 'unavailable' | 'invalid_response' | 'response_too_large';

class PlaidTransportError extends Error {
  readonly code: TransportFailure;

  constructor(code: TransportFailure) {
    super('Could not verify the Plaid response.');
    this.name = 'PlaidTransportError';
    this.code = code;
  }
}

export class PlaidDispatchWindowClosed extends Error {
  constructor() {
    super('The Plaid request window closed before dispatch.');
  }
}

async function readPlaidResponse(response: Response, signal: AbortSignal) {
  const limit = response.status === 200 ? maximumResponseBytes : maximumErrorBytes;
  if (Number(response.headers.get('content-length')) > limit) {
    void response.body?.cancel().catch(() => {});
    throw new PlaidTransportError('response_too_large');
  }
  if (!response.body) throw new PlaidTransportError('invalid_response');

  const reader = response.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  const decoder = new TextDecoder('utf-8', { fatal: true });
  const parts: string[] = [];
  let size = 0;
  signal.addEventListener('abort', cancel, { once: true });
  try {
    for (;;) {
      signal.throwIfAborted();
      const { done, value } = await reader.read();
      signal.throwIfAborted();
      if (done) break;
      size += value.byteLength;
      if (size > limit) throw new PlaidTransportError('response_too_large');
      parts.push(decoder.decode(value, { stream: true }));
    }
    const body: unknown = JSON.parse(parts.join('') + decoder.decode());
    if (!isObject(body)) throw new PlaidTransportError('invalid_response');
    return body;
  } catch (error) {
    if (error instanceof PlaidTransportError) throw error;
    throw new PlaidTransportError('invalid_response');
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/**
 * `environment` is required and has no default. Every caller must therefore
 * have resolved it from the household or from the stored Item, which is what
 * makes a cross-environment call impossible rather than merely unlikely.
 */
export async function plaid<T>(
  path: string,
  body: Record<string, unknown>,
  environment: PlaidEnvironment,
  signal?: AbortSignal,
  dispatchBefore?: number,
): Promise<T> {
  return preparePlaidRequest<T>(path, body, environment)(signal, dispatchBefore);
}

/** Prepare credentials, destination, and request body before claiming work. */
export function preparePlaidRequest<T>(
  path: string,
  body: Record<string, unknown>,
  environment: PlaidEnvironment,
  { request = fetch, timeoutMs = requestTimeoutMs }: { request?: typeof fetch; timeoutMs?: number } = {},
): (signal?: AbortSignal, dispatchBefore?: number) => Promise<T> {
  if (!plaidPaths.has(path) || !Number.isSafeInteger(timeoutMs) || timeoutMs < 1 || timeoutMs > requestTimeoutMs) {
    throw new HttpError(500, 'Invalid Plaid request configuration.');
  }
  const env = parsePlaidEnvironment(environment);
  const url = `${plaidHost(env)}${path}`;
  const payload = JSON.stringify({
    ...body,
    // Shared across environments; only the secret differs.
    client_id: requireEnv('PLAID_CLIENT_ID'),
    secret: plaidSecret(env),
  });
  if (encoder.encode(payload).byteLength > maximumRequestBytes) {
    throw new HttpError(500, 'Plaid request exceeded the size limit.');
  }

  return async (callerSignal, dispatchBefore) => {
    const deadline = new AbortController();
    const signal = callerSignal ? AbortSignal.any([deadline.signal, callerSignal]) : deadline.signal;
    const timer = setTimeout(() => deadline.abort(), timeoutMs);
    try {
      checkPlaidAutomationDeadline(callerSignal);
      if (callerSignal?.aborted) throw new PlaidTransportError('cancelled');
      if (dispatchBefore !== undefined && performance.now() >= dispatchBefore) throw new PlaidDispatchWindowClosed();
      const response = await request(url, {
        method: 'POST', signal, redirect: 'error', cache: 'no-store', credentials: 'omit',
        referrerPolicy: 'no-referrer', headers: { 'Content-Type': 'application/json', Accept: 'application/json' }, body: payload,
      });
      if (signal.aborted || response.redirected || (response.url && response.url !== url) ||
        (response.status !== 200 && response.status < 400)) {
        void response.body?.cancel().catch(() => {});
        throw new PlaidTransportError('invalid_response');
      }
      const result = await readPlaidResponse(response, signal);
      if (!signal.aborted) checkPlaidAutomationDeadline(callerSignal);
      signal.throwIfAborted();
      if (response.status !== 200) {
        const rejection = new PlaidApiError(response.status, result);
        if (!rejection.code || rejection.hasGrantFields) throw new PlaidTransportError('invalid_response');
        throw rejection;
      }
      return result as T;
    } catch (error) {
      if (error instanceof PlaidDispatchWindowClosed || error instanceof PlaidAutomationPaused) throw error;
      if (signal.reason instanceof PlaidAutomationPaused) throw signal.reason;
      if (deadline.signal.aborted && signal.reason === deadline.signal.reason) throw new PlaidTransportError('timeout');
      if (callerSignal?.aborted) throw new PlaidTransportError('cancelled');
      if (error instanceof PlaidApiError || error instanceof PlaidTransportError) throw error;
      throw new PlaidTransportError('unavailable');
    } finally {
      clearTimeout(timer);
    }
  };
}

export async function removePlaidAuthorization(
  accessToken: string, environment: PlaidEnvironment, signal?: AbortSignal,
  request = plaid<{ removed?: boolean; request_id?: string; error_code?: string; error_type?: string }>,
): Promise<void> {
  let outcome;
  try {
    outcome = await request('/item/remove', { access_token: accessToken }, environment, signal);
  } catch (error) {
    if (error instanceof PlaidApiError && (error.status === 400 || error.status === 404) &&
      isAlreadyDisconnected(error.code) && !error.hasGrantFields) return;
    throw error;
  }
  // Plaid API 2020-09-14 removed the boolean on successful responses.
  // The transport throws on non-2xx. Require the current receipt or an
  // affirmative legacy response, and reject contradictory payloads.
  const confirmed = outcome?.removed === true ||
    (outcome?.removed === undefined && typeof outcome?.request_id === 'string' && outcome.request_id.trim() !== '');
  if (!confirmed || outcome.error_code || outcome.error_type) throw new Error('Plaid did not confirm item removal.');
}

// ------------------------------------------------------------ response types

export type PlaidAccount = {
  account_id: string;
  name: string;
  official_name: string | null;
  mask: string | null;
  type: string;
  subtype: string | null;
  balances: {
    current: number | null;
    available: number | null;
    limit: number | null;
    iso_currency_code: string | null;
    unofficial_currency_code: string | null;
  };
};

export type PlaidTransaction = {
  transaction_id: string;
  account_id: string;
  amount: number;
  iso_currency_code: string | null;
  unofficial_currency_code: string | null;
  date: string;
  authorized_date: string | null;
  name: string;
  merchant_name: string | null;
  logo_url: string | null;
  pending: boolean;
  pending_transaction_id: string | null;
  personal_finance_category: {
    primary: string;
    detailed: string;
    confidence_level?: string;
  } | null;
};

export type TransactionsSyncResponse = {
  added: PlaidTransaction[];
  modified: PlaidTransaction[];
  removed: Array<{ transaction_id: string }>;
  next_cursor: string;
  has_more: boolean;
  transactions_update_status?:
    | 'NOT_READY'
    | 'INITIAL_UPDATE_COMPLETE'
    | 'HISTORICAL_UPDATE_COMPLETE'
    | 'TRANSACTIONS_UPDATE_STATUS_UNKNOWN';
};

export type InstitutionResponse = {
  institution: {
    institution_id: string;
    name: string;
    logo: string | null;
    primary_color: string | null;
  };
};

/**
 * Plaid returns amounts as floats. Rounding through cents here is the single
 * point where that float becomes an exact integer.
 */
export const toCents = (amount: number | null | undefined): number =>
  amount == null ? 0 : Math.round(amount * 100);

/** Plaid's account taxonomy mapped onto ours. */
export function mapAccountType(
  type: string,
): 'depository' | 'credit' | 'loan' | 'investment' | 'other' {
  switch (type) {
    case 'depository':
      return 'depository';
    case 'credit':
      return 'credit';
    case 'loan':
      return 'loan';
    case 'investment':
    case 'brokerage':
      return 'investment';
    default:
      return 'other';
  }
}

export const isAssetAccount = (type: string): boolean => {
  const mapped = mapAccountType(type);
  return mapped !== 'credit' && mapped !== 'loan';
};
