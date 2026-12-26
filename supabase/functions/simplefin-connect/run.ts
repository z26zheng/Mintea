import { HttpError } from '../_shared/http.ts';
import {
  claimSimplefinSetupToken, readSimplefinAccounts, SimplefinBridgeError, type SimplefinSnapshot, validateSimplefinSetupToken,
} from '../_shared/simplefinBridge.ts';
import { connectionKey, open, type Scope, seal } from './vault.ts';

type Input = { action: 'status' } | { action: 'claim'; setupToken: string } |
  { action: 'read' | 'forget'; connectionId: string };
export type Operation = { action: 'status' | 'begin' } |
  { action: 'finish'; connectionId: string; envelope: string } |
  { action: 'forget' | 'read'; connectionId: string } |
  { action: 'stage'; connectionId: string; calendar: string; accounts: (PostingReview | null)[] };

type PostingReview = { currency: string; source_digest: string; postings: {
  posting_digest: string; posted: number; date: string; amount_cents: number; description: string;
}[] };
type RecordValue = Record<string, unknown>;
export type Store = (operation: Operation) => Promise<RecordValue>;
const isUuid = (value: unknown): value is string =>
  typeof value === 'string' && /^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(value);

export async function rolloutKey(ownerId: string, readEnv: (name: string) => string | undefined): Promise<CryptoKey | null> {
  if (readEnv('MINTEA_SIMPLEFIN_ENABLED') !== 'true') return null;
  const mode = readEnv('MINTEA_SIMPLEFIN_SCOPE');
  const testerId = readEnv('MINTEA_SIMPLEFIN_TESTER_ID')?.toLowerCase();
  // Existing pilots can leave the scope unset. Opening access to all eligible
  // readers requires its own scope and no conflicting tester setting.
  const allowed = mode === 'all' ? !testerId :
    (mode === undefined || mode === 'pilot') && isUuid(testerId) && testerId === ownerId;
  return allowed ? connectionKey(readEnv('MINTEA_SIMPLEFIN_ENCRYPTION_KEY')) : null;
}

function invalid(): never {
  throw new HttpError(400, 'Invalid SimpleFIN connection request.');
}

// Reject unexpected fields, including client-supplied access URLs, dates,
// destinations or keys. All calendars and permissions come from the server.
export function parseInput(body: unknown, scope: Scope): Input {
  if (!body || typeof body !== 'object' || Array.isArray(body)) invalid();
  const input = body as RecordValue;
  if (!isUuid(input.ownerId) || !isUuid(input.householdId) ||
      input.ownerId !== scope.ownerId || input.householdId !== scope.householdId) {
    throw new HttpError(403, 'Check the signed-in account before continuing.');
  }
  const keys = Object.keys(input).length;
  const { action, connectionId, setupToken } = input;
  if (action === 'status' && keys === 3) return { action };
  if (keys !== 4) invalid();
  if (action === 'claim') {
    if (typeof setupToken !== 'string' || !setupToken.trim() || setupToken.length > 2048) {
      throw new SimplefinBridgeError('invalid_setup_token');
    }
    return { action, setupToken: setupToken.trim() };
  }
  if ((action === 'forget' || action === 'read') && isUuid(connectionId)) return { action, connectionId };
  return invalid();
}

// Limit streaming requests too. A claim is a small JSON object, never a file.
export async function inputBody(request: Request) {
  if (request.headers.get('content-type')?.split(';')[0].trim().toLowerCase() !== 'application/json' ||
      Number(request.headers.get('content-length')) > 4096 || !request.body) invalid();
  const reader = request.body.getReader();
  const bytes = new Uint8Array(4096);
  let count = 0;
  try {
    while (true) {
      const { value, done } = await reader.read();
      if (done) break;
      if (count + value.byteLength > bytes.byteLength) {
        void reader.cancel().catch(() => {});
        invalid();
      }
      bytes.set(value, count);
      count += value.byteLength;
    }
    return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, count))) as unknown;
  } catch {
    return invalid();
  } finally {
    bytes.fill(0);
    reader.releaseLock();
  }
}

function changed(): never {
  throw new HttpError(409, 'Check the current connection before continuing.');
}

function status(record: RecordValue, available: boolean, expected?: string | null) {
  const { eligible, connectionId, refreshAfter, claimState } = record;
  if (typeof eligible !== 'boolean' || (connectionId !== null && !isUuid(connectionId)) ||
      (claimState !== undefined && (connectionId !== null || expected !== undefined ||
        (claimState !== 'pending' && claimState !== 'unconfirmed'))) ||
      (expected !== undefined && expected !== connectionId) ||
      (refreshAfter !== null && (!connectionId || typeof refreshAfter !== 'string' || !Number.isFinite(Date.parse(refreshAfter))))) {
    changed();
  }
  return { enabled: available && eligible, connectionId, refreshAfter, ...(claimState ? { claimState } : {}) };
}

const encoder = new TextEncoder();
async function reference(parts: string[]) {
  const digest = await crypto.subtle.digest('SHA-256', encoder.encode(JSON.stringify(['mintea:simplefin:posting:v1', ...parts])));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}

async function stage(data: SimplefinSnapshot, signal?: AbortSignal) {
  if (data.accounts.length > 1000) throw new SimplefinBridgeError('response_too_large');
  const accounts: (PostingReview | null)[] = [];
  for (const { connectionId, id, currency, transactions } of data.accounts) {
    if (!transactions.length || transactions.length > 20_000) {
      accounts.push(null);
      continue;
    }
    const source = await reference([connectionId, id]);
    const postings: PostingReview['postings'] = [];
    // Stage the provider timestamp separately from the date shown in the preview.
    for (let offset = 0; offset < transactions.length; offset += 128) {
      if (signal?.aborted) changed();
      const batch = await Promise.all(transactions.slice(offset, offset + 128).map(async ({ id, posted, date, amountCents, description }) =>
        ({ posting_digest: await reference([source, id]), posted, date, amount_cents: amountCents, description })));
      postings.push(...batch);
    }
    accounts.push({ currency, source_digest: source, postings });
  }
  return accounts;
}

function preview(data: SimplefinSnapshot, reviewIds: (string | null)[]) {
  // Use a positive list. A provider can add fields to its responses without
  // disclosing a connection, account or transaction identifier to the app.
  return {
    accounts: data.accounts.map(({ name, currency, balanceCents, availableBalanceCents, balanceDate, transactions }, index) => ({
      name, currency, balanceCents, availableBalanceCents, balanceDate, reviewId: reviewIds[index],
      transactions: transactions.map(({ date, amountCents, description }) => ({ date, amountCents, description })),
    })),
    skippedPendingCount: data.skippedPendingCount,
    warnings: data.warnings,
  };
}

export async function execute(
  scope: Scope, input: Input, store: Store, key: CryptoKey | null,
  options: { fetch?: typeof fetch; signal?: AbortSignal; now?: Date } = {},
) {
  if (input.action === 'status') return status(await store({ action: 'status' }), !!key);
  if (input.action === 'forget') {
    return status(await store({ action: 'forget', connectionId: input.connectionId }), !!key, null);
  }
  if (!key) throw new HttpError(503, 'SimpleFIN is unavailable. You can still import a statement.');
  if (input.action === 'claim') {
    validateSimplefinSetupToken(input.setupToken);
    const { connectionId } = await store({ action: 'begin' });
    if (!isUuid(connectionId)) changed();
    const grant = await claimSimplefinSetupToken(input.setupToken, options);
    const envelope = await seal(key, scope, connectionId, grant);
    return status(await store({ action: 'finish', connectionId, envelope }), true, connectionId);
  }
  const { connectionId } = input;
  const { envelope, calendar } = await store({ action: 'read', connectionId });
  if (typeof envelope !== 'string' || typeof calendar !== 'string' || !calendar) changed();
  const access = await open(key, scope, connectionId, envelope);
  const result = await readSimplefinAccounts(access, { ...options, timeZone: calendar });
  const accounts = await stage(result, options.signal);
  if (options.signal?.aborted) changed();
  const verified = await store({ action: 'stage', connectionId, calendar, accounts });
  const after = status(verified, true, connectionId);
  if (!after.enabled || !after.refreshAfter || options.signal?.aborted) changed();
  const reviewIds = verified.reviewIds;
  if (!Array.isArray(reviewIds) || reviewIds.length !== accounts.length ||
      !accounts.every((account, index) => account ? isUuid(reviewIds[index]) : reviewIds[index] === null)) changed();
  return { ...after, snapshot: preview(result, reviewIds) };
}
