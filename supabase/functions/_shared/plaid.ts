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

export type PlaidErrorBody = {
  error_type?: string;
  error_code?: string;
  error_message?: string;
  display_message?: string | null;
  request_id?: string;
};

export class PlaidApiError extends Error {
  constructor(
    readonly status: number,
    readonly body: PlaidErrorBody,
  ) {
    super(body.error_message ?? `Plaid request failed (${status})`);
    this.name = 'PlaidApiError';
  }

  get code(): string | null {
    return this.body.error_code ?? null;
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
): Promise<T> {
  return preparePlaidRequest<T>(path, body, environment)(signal);
}

/** Prepare credentials, destination, and request body before claiming work. */
export function preparePlaidRequest<T>(
  path: string,
  body: Record<string, unknown>,
  environment: PlaidEnvironment,
): (signal?: AbortSignal) => Promise<T> {
  const env = parsePlaidEnvironment(environment);
  const url = `${plaidHost(env)}${path}`;
  const payload = JSON.stringify({
    ...body,
    // Shared across environments; only the secret differs.
    client_id: requireEnv('PLAID_CLIENT_ID'),
    secret: plaidSecret(env),
  });
  return async (signal) => {
    const response = await fetch(url, {
      method: 'POST', signal,
      headers: { 'Content-Type': 'application/json' }, body: payload,
    });
    const result = await response.json();
    if (!response.ok) throw new PlaidApiError(response.status, result as PlaidErrorBody);
    return result as T;
  };
}

export async function removePlaidAuthorization(
  accessToken: string, environment: PlaidEnvironment, signal?: AbortSignal,
  request = plaid<{ removed?: boolean; request_id?: string; error_code?: string; error_type?: string }>,
): Promise<void> {
  const outcome = await request('/item/remove', { access_token: accessToken }, environment, signal);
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
