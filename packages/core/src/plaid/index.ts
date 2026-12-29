/**
 * Client-side wrappers around the Plaid Edge Functions.
 *
 * The app never talks to Plaid's API directly — it can't, because every Plaid
 * call needs the `client_secret` and per-Item `access_token`, neither of which
 * may ship in a bundle. These helpers call the Supabase functions that hold
 * them; `functions.invoke` forwards the user's JWT, and each function re-checks
 * that the caller belongs to the household it's acting on.
 */
import { invokeFunction, unwrap, type MinteaClient } from '../db/client';
import { readExportPages } from '../domain/exportPages';
import type { PlaidActivityReview } from '../types/database';
import type { PlaidSyncProgress } from '../domain/plaidSync';

export {
  plaidAccountRefreshFeedback, plaidConnectionRefreshFeedback, syncIssueNotice,
  type PlaidBalanceRefreshState, type PlaidSyncNotice,
} from '../domain/plaidSync';

export type PlaidWebRedirectMode = 'in-page' | 'sandbox-resume';
export type LinkTokenResponse = {
  linkToken: string;
  expiration: string;
  redirectUri?: string;
  webRedirectMode?: PlaidWebRedirectMode;
  iosRedirectUri?: string | null;
};

/**
 * Which Link SDK will open the token.
 *
 * Plaid needs to know: an Android session must carry the app's package name,
 * and an OAuth institution returns to a different place on each platform. The
 * value only selects between configurations the backend already trusts — the
 * package name and redirect URIs are server-side constants, so a client that
 * lies about its platform gets a token that does not work rather than one that
 * reaches somewhere it should not.
 */
export type PlaidLinkPlatform = 'ios' | 'android' | 'web';

export type LinkTokenOptions = {
  itemId?: string;
  redirectUri?: string;
  webRedirectMode?: PlaidWebRedirectMode;
  /** The signed iOS build's universal link, or null when it has no associated domain. */
  iosRedirectUri?: string | null;
  platform?: PlaidLinkPlatform;
  /**
   * Optional E.164 number used only for this Link session. Supplying it asks
   * Plaid to verify that returning-user profile instead of relying on the
   * profile remembered on the current device.
   */
  phoneNumber?: string;
};

export type ExchangeResponse = {
  itemId: string;
  institutionName: string | null;
  accountsLinked: number;
  setupPending?: boolean;
  initialSync?: 'scheduled' | 'needs-refresh';
};

export type SyncResponse = {
  added: number;
  modified: number;
  removed: number;
  accountsUpdated: number;
  /** Number of Items with an applied real-time balance observation. */
  balanceRefreshes: number;
  /** Number of Items protected from another Balance request by the cooldown. */
  balanceRefreshesSkipped: number;
  balanceRefreshCooldownSeconds: number;
} & PlaidSyncProgress;

/** Shared with the property functions; see `invokeFunction` in db/client. */
const invoke = invokeFunction;
const authorization = (accessToken?: string) => accessToken ? { Authorization: `Bearer ${accessToken}` } : undefined;

/**
 * Creates a Link token. Pass `itemId` to enter update mode, which re-opens
 * Link against an existing connection so the user can re-authenticate without
 * creating a duplicate Item. Pass `phoneNumber` for a new connection that
 * should verify a specific Plaid returning-user profile.
 */
export const createLinkToken = (
  client: MinteaClient,
  options: LinkTokenOptions = {},
  accessToken?: string,
  signal?: RequestSignal,
) => invoke<LinkTokenResponse>(client, 'plaid-link-token', { ...options }, authorization(accessToken), signal);

// Re-exported from its home in `domain/phone` so existing imports of
// `@mintea/core` keep working.
export {
  formatPlaidPhoneNumber,
  normalizePlaidPhoneNumber,
} from '../domain/phone';


/** Exchanges the public token Link hands back and initiates account setup. */
export const exchangePublicToken = (
  client: MinteaClient,
  input: {
    action?: 'continue-link';
    initialSync?: 'background';
    publicToken: string;
    phoneNumber?: string;
    institutionId?: string;
    institutionName?: string;
  },
  accessToken?: string,
  signal?: RequestSignal,
) => invoke<ExchangeResponse>(client, 'plaid-exchange', { ...input }, authorization(accessToken), signal);

export type PlaidExchangeStatus = 'pending' | 'uncertain' | 'none';

export async function fetchPlaidExchangeStatus(
  client: MinteaClient, accessToken: string, signal: RequestSignal,
): Promise<PlaidExchangeStatus | 'legacy'> {
  const { data, error } = await client.functions.invoke<unknown>('plaid-exchange', {
    body: { action: 'status' }, headers: authorization(accessToken), signal,
  });
  if (error) {
    const context = (error as { context?: { status?: number; json?: () => Promise<unknown> } }).context;
    if (context?.status === 400 && typeof context.json === 'function') {
      const body = await context.json().catch(() => null);
      // The previous worker interpreted this exact request as an exchange with
      // a missing public token. This response proves the read was unsupported.
      if (body && typeof body === 'object' && Object.keys(body).length === 1 &&
          'error' in body && body.error === 'Restart Plaid Link to connect this bank.') return 'legacy';
    }
  } else if (data && typeof data === 'object' && Object.keys(data).length === 1 && 'status' in data &&
      (data.status === 'pending' || data.status === 'uncertain' || data.status === 'none')) {
    return data.status;
  }
  throw new Error('Could not check the latest bank connection.');
}

export type SavedPlaidAuthorization = Readonly<{
  selector: string;
  stagedAt: string;
  expiresAt: string;
}>;

function utcTimestamp(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?Z$/.test(value)) return false;
  const parsed = new Date(value);
  return Number.isFinite(parsed.getTime()) && parsed.toISOString().slice(0, 19) === value.slice(0, 19);
}

export type PlaidLinkAvailability = Readonly<{
  availability: 'available' | 'unavailable' | 'unknown';
  periodEndsAt: string | null;
}>;

/** Never infer a new slot from the absence of an unfinished exchange. */
export async function fetchPlaidLinkAvailability(
  client: MinteaClient, accessToken: string, signal: RequestSignal,
): Promise<PlaidLinkAvailability> {
  const failed = () => new Error('Could not check bank availability.');
  const { data, error } = await client.functions.invoke<unknown>('plaid-exchange', {
    body: { action: 'availability-v1' }, headers: authorization(accessToken), signal,
  }).catch(() => { throw failed(); });
  if (error || !data || typeof data !== 'object' || Object.keys(data).length !== 2 ||
      !('availability' in data) || !('periodEndsAt' in data)) throw failed();
  const { availability, periodEndsAt } = data;
  if (availability !== 'available' && availability !== 'unavailable' && availability !== 'unknown') throw failed();
  if (periodEndsAt === null) return { availability, periodEndsAt };
  if (availability === 'unknown' || !utcTimestamp(periodEndsAt) || Date.parse(periodEndsAt) <= Date.now()) throw failed();
  return { availability, periodEndsAt };
}

const savedAuthorizationSelector = /^[0-9a-f]{64}$/;
const connectionUuid = /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

export async function reviewSavedPlaidAuthorization(client: MinteaClient, accessToken: string, signal: RequestSignal):
  Promise<SavedPlaidAuthorization | null> {
  const unavailable = () => new Error('Could not check the saved authorization.');
  const { data, error } = await client.functions.invoke<unknown>('plaid-exchange', {
    body: { action: 'review-saved' }, headers: authorization(accessToken), signal,
  }).catch(() => { throw unavailable(); });
  if (error || !data || typeof data !== 'object' || Object.keys(data).length !== 1 || !('review' in data)) throw unavailable();
  const { review } = data;
  if (review === null) return null;
  if (!review || typeof review !== 'object' || Object.keys(review).length !== 3 ||
      !('selector' in review) || typeof review.selector !== 'string' || !savedAuthorizationSelector.test(review.selector) ||
      !('stagedAt' in review) || !utcTimestamp(review.stagedAt) || !('expiresAt' in review) || !utcTimestamp(review.expiresAt) ||
      Date.parse(review.expiresAt) <= Date.parse(review.stagedAt)) throw unavailable();
  return { selector: review.selector, stagedAt: review.stagedAt, expiresAt: review.expiresAt };
}

export async function finishSavedPlaidAuthorization(client: MinteaClient, selector: string, accessToken: string, signal: RequestSignal) {
  const unconfirmed = () => new Error('Could not confirm the saved authorization.');
  if (!savedAuthorizationSelector.test(selector)) throw unconfirmed();
  const { data, error } = await client.functions.invoke<unknown>('plaid-exchange', {
    body: { action: 'finish-saved', selector }, headers: authorization(accessToken), signal,
  }).catch(() => { throw unconfirmed(); });
  if (error || !data || typeof data !== 'object' || Object.keys(data).length !== 1 ||
      !('itemId' in data) || typeof data.itemId !== 'string' || !connectionUuid.test(data.itemId)) throw unconfirmed();
  return data.itemId;
}

/**
 * Pulls new transactions and uses cached balances for Production Items.
 * Sandbox can refresh live balances when due. Omit `itemId` to sync every Item.
 */
export async function syncPlaidItem(
  client: MinteaClient,
  itemId?: string,
  options: { transactionsOnly?: boolean; afterReconnect?: boolean } = {},
  accessToken?: string,
  signal?: RequestSignal,
): Promise<SyncResponse> {
  const { data, error } = await client.functions.invoke<SyncResponse>('plaid-sync', {
    body: { ...(itemId ? { itemId } : {}), ...options },
    headers: authorization(accessToken),
    ...(signal ? { signal } : {}),
  });
  if (!error && data) return data;

  // The Edge Function keeps an all-item failure non-2xx for old clients.
  // This client can still display the structured progress in its response.
  const response = (error as { context?: { json?: () => Promise<unknown> } } | null)?.context;
  if (response?.json) {
    const outcome = await response.json().catch(() => null) as Partial<SyncResponse> | null;
    if (typeof outcome?.connectionsAttempted === 'number' &&
        typeof outcome.transactionsFailed === 'number' && outcome.transactionsFailed > 0) {
      return outcome as SyncResponse;
    }
  }
  throw new Error('Could not refresh bank connections. Try again from Accounts.');
}

export type PlaidDisconnectMode = 'keep' | 'remove';
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function fetchPlaidDisconnectProgress(client: MinteaClient, signal?: RequestSignal) {
  return (await readExportPages(async (cursor, limit) => {
    let query = client.rpc('get_plaid_disconnect_progress', {}).order('item_id').limit(limit);
    if (cursor) query = query.gt('item_id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query).map((item) => ({ ...item, id: item.item_id }));
  }, undefined, { signal })).map(({ item_id, mode }) => ({ item_id, mode }));
}

export type PlaidDisconnectResult = {
  removed: true;
  mode: PlaidDisconnectMode;
  accountsKept: number;
  accountsRemoved: number;
};

/** Disconnects the bank and keeps its accounts and balances by default. */
export const disconnectPlaidItem = (
  client: MinteaClient,
  itemId: string,
  mode: PlaidDisconnectMode = 'keep',
  options: { expectedLastAccountId?: string } = {},
  signal?: NonNullable<Parameters<MinteaClient['functions']['invoke']>[1]>['signal'],
) => invoke<PlaidDisconnectResult>(client, 'plaid-remove', { itemId, mode, ...options }, undefined, signal);

export async function removePlaidAccount(
  client: MinteaClient,
  accountId: string,
  expectedItemId: string,
): Promise<{ outcome: 'removed' | 'requires-disconnect' }> {
  const { data, error } = await client.rpc('remove_plaid_account', {
    p_account_id: accountId,
    p_expected_item_id: expectedItemId,
  });
  if (error) throw new Error(error.message);
  if (data !== 'removed' && data !== 'requires-disconnect') throw new Error('Could not remove the account.');
  return { outcome: data };
}

/** Retains the legacy disposition for callers that explicitly remove an Item. */
export const removePlaidItem = (client: MinteaClient, itemId: string) =>
  disconnectPlaidItem(client, itemId, 'remove');

export async function fetchPlaidActivityReviews(client: MinteaClient, signal?: RequestSignal) {
  const reviews = await readExportPages(async (cursor, limit) => {
    let query = client.rpc('read_plaid_activity_review_page', { p_after_id: cursor ?? null, p_limit: limit });
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  }, undefined, { pageSize: 100, signal });
  return reviews.sort((a, b) => b.created_at.localeCompare(a.created_at) || a.id.localeCompare(b.id));
}

export async function approvePlaidActivityReview(
  client: MinteaClient, review: Pick<PlaidActivityReview, 'id' | 'revision'>, approve: boolean,
  signal?: RequestSignal,
) {
  const request = client.rpc('set_plaid_activity_review_approval', {
    p_review_id: review.id, p_expected_revision: review.revision, p_approve: approve,
  });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error(error.message);
}

export async function restorePlaidActivityAllocations(
  client: MinteaClient, review: Pick<PlaidActivityReview, 'id' | 'revision'>,
  signal?: RequestSignal,
) {
  const request = client.rpc('restore_plaid_activity_allocations', {
    p_review_id: review.id, p_expected_revision: review.revision,
  });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) throw new Error(error.message);
}
