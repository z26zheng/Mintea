import type { MinteaClient } from '@mintea/core';
import { CSV_IMPORT_ROW_LIMIT } from '@mintea/core/domain/csvImport';

export type SimplefinWarning = 'service' | 'service_configuration' | 'authorization' |
  'connection' | 'connection_authentication' | 'account' | 'account_failed' | 'account_incomplete' |
  'unsupported_currency' | 'rate_limited' | 'unknown';

export const simplefinWarningCopy: Readonly<Record<SimplefinWarning, string>> = {
  service: 'SimpleFIN reported a service issue.',
  service_configuration: 'SimpleFIN could not complete part of this request.',
  authorization: 'Review your SimpleFIN access.',
  connection: 'Some SimpleFIN bank connections need attention.',
  connection_authentication: 'A bank connection needs you to sign in through SimpleFIN.',
  account: 'Some account information may be missing.',
  account_failed: 'Some accounts could not be loaded.',
  account_incomplete: 'Some posted transactions may be missing.',
  unsupported_currency: 'Accounts in currencies that Mintea cannot import were skipped.',
  rate_limited: 'SimpleFIN is limiting requests. Allow time before refreshing.',
  unknown: 'SimpleFIN reported a warning. Review your connection for details.',
};

export type SimplefinPreviewAccount = {
  reviewId: string | null;
  name: string;
  currency: string;
  balanceCents: number;
  availableBalanceCents: number | null;
  balanceDate: string;
  transactions: { date: string; amountCents: number; description: string }[];
};

export type SimplefinSnapshot = { accounts: SimplefinPreviewAccount[]; skippedPendingCount: number; warnings: SimplefinWarning[] };
export type SimplefinStatus = {
  enabled: boolean; connectionId: string | null; refreshAfter: string | null;
  claimState?: 'pending' | 'unconfirmed';
};
export type SimplefinScope = { ownerId: string; householdId: string };
export type SimplefinAction = { action: 'status' } | { action: 'claim'; setupToken: string } |
  { action: 'read' | 'forget'; connectionId: string };
export type SimplefinResult = SimplefinStatus & { snapshot: SimplefinSnapshot | null };

export function allowsSimplefinActivity(platform: string, nativeFlag: unknown): boolean {
  return platform === 'web' || ((platform === 'ios' || platform === 'android') && nativeFlag === true);
}

export const startsSimplefinActivity = (action: SimplefinAction['action']) => action === 'claim' || action === 'read';

const failureCopy: Readonly<Record<string, string>> = {
  invalid_setup_token: 'Enter a valid setup token from your SimpleFIN account.',
  claim_denied: 'SimpleFIN could not claim that token. Revoke it in SimpleFIN before creating another.',
  invalid_access: 'The saved connection could not be verified. Review it in SimpleFIN.',
  access_denied: 'SimpleFIN denied access. Review or revoke the connection in SimpleFIN.',
  payment_required: 'Review your subscription in SimpleFIN.',
  rate_limited: 'SimpleFIN is limiting requests. Wait before refreshing.',
  invalid_response: 'The SimpleFIN response could not be verified.',
  response_too_large: 'The SimpleFIN preview has too many records. Try importing a file instead.',
};

export class SimplefinClientError extends Error {
  readonly checkStatus: boolean;

  constructor(message: string, checkStatus = false) {
    super(message);
    this.name = 'SimplefinClientError';
    this.checkStatus = checkStatus;
  }
}

const uuid = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i;
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);
const validUuid = (value: unknown): value is string => typeof value === 'string' && uuid.test(value);
const validCents = (value: unknown): value is number => typeof value === 'number' && Number.isSafeInteger(value);
const validDate = (value: unknown): value is string => {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(value) || value < '0001-01-01') return false;
  const date = new Date(`${value}T00:00:00Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
};
const validInstant = (value: unknown): value is string => typeof value === 'string' &&
  /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(?:\.\d+)?(?:Z|[+-]\d\d:\d\d)$/.test(value) &&
  validDate(value.slice(0, 10)) && Number.isFinite(Date.parse(value));

function displayText(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512) return null;
  return value.replace(/[\p{C}\p{Z}]/gu, ' ').trim().replace(/(?:\p{Nd}[ ./-]*){6,}\p{Nd}/gu, '••••') || null;
}

function checkedSnapshot(value: unknown): SimplefinSnapshot | null {
  if (!isRecord(value) || !Array.isArray(value.accounts) || !Array.isArray(value.warnings) ||
      !validCents(value.skippedPendingCount) || value.skippedPendingCount < 0) return null;

  const accounts: SimplefinPreviewAccount[] = [];
  const issuances = new Set<string>();
  for (const raw of value.accounts) {
    if (!isRecord(raw)) return null;
    const { currency, balanceCents, availableBalanceCents, balanceDate } = raw;
    const name = displayText(raw.name);
    if (!name || typeof currency !== 'string' || !/^[A-Z]{3}$/.test(currency) ||
        !validCents(balanceCents) || (availableBalanceCents !== null && !validCents(availableBalanceCents)) ||
        !validDate(balanceDate) || !Array.isArray(raw.transactions)) return null;
    const reviewId = raw.reviewId;
    if (raw.transactions.length && raw.transactions.length <= CSV_IMPORT_ROW_LIMIT) {
      if (!validUuid(reviewId) || issuances.has(reviewId.toLowerCase())) return null;
      issuances.add(reviewId.toLowerCase());
    } else if (reviewId !== null) return null;
    const transactions: SimplefinPreviewAccount['transactions'] = [];
    for (const row of raw.transactions) {
      if (!isRecord(row) || !validDate(row.date) || !validCents(row.amountCents)) return null;
      const description = displayText(row.description);
      if (!description) return null;
      transactions.push({ date: row.date, amountCents: row.amountCents, description });
    }
    accounts.push({ reviewId: reviewId?.toLowerCase() ?? null, name, currency, balanceCents, availableBalanceCents, balanceDate, transactions });
  }
  const warnings = new Set<SimplefinWarning>();
  for (const raw of value.warnings) {
    if (typeof raw !== 'string') return null;
    warnings.add(Object.hasOwn(simplefinWarningCopy, raw) ? raw as SimplefinWarning : 'unknown');
  }
  return { accounts, skippedPendingCount: value.skippedPendingCount, warnings: [...warnings] };
}

function checkedReply(value: unknown, action: SimplefinAction['action']): SimplefinResult | null {
  if (!isRecord(value)) return null;
  const { enabled, connectionId, refreshAfter, claimState } = value;
  if (typeof enabled !== 'boolean' || (connectionId !== null && !validUuid(connectionId)) ||
      (claimState !== undefined && (action !== 'status' || connectionId !== null ||
        (claimState !== 'pending' && claimState !== 'unconfirmed'))) ||
      (refreshAfter !== null && !validInstant(refreshAfter)) || (!connectionId && refreshAfter !== null)) return null;
  const snapshot = action === 'read' ? checkedSnapshot(value.snapshot) : null;
  if (action === 'read' && (!enabled || !connectionId || !snapshot)) return null;
  if (action === 'claim' && (!enabled || !connectionId)) return null;
  if (action === 'forget' && connectionId !== null) return null;
  return { enabled, connectionId, refreshAfter, snapshot, ...(claimState ? { claimState } : {}) };
}

function failedReply(action: SimplefinAction['action'], payload: unknown): SimplefinClientError {
  const code = isRecord(payload) && typeof payload.code === 'string' ? payload.code : '';
  if (Object.hasOwn(failureCopy, code)) {
    return new SimplefinClientError(failureCopy[code], action === 'read' || code === 'invalid_response' ||
      (action === 'claim' && code !== 'invalid_setup_token'));
  }
  return new SimplefinClientError(action === 'status' ? 'Could not check your SimpleFIN connection.' :
    'Could not confirm what SimpleFIN completed. Check the connection before continuing.', action !== 'status');
}

export async function requestSimplefin(
  client: Pick<MinteaClient, 'functions'>, scope: SimplefinScope, request: SimplefinAction, signal: AbortSignal,
  activityAllowed: boolean,
): Promise<SimplefinResult> {
  if (startsSimplefinActivity(request.action) && activityAllowed !== true) {
    throw new SimplefinClientError('Use a statement file to import transactions on this device.');
  }
  if (signal.aborted || !validUuid(scope.ownerId) || !validUuid(scope.householdId)) throw failedReply(request.action, null);
  const body: Record<string, string> = { action: request.action, ownerId: scope.ownerId, householdId: scope.householdId };
  if (request.action === 'claim') {
    const token = request.setupToken.trim();
    if (!token || token.length > 2048) throw new SimplefinClientError(failureCopy.invalid_setup_token);
    body.setupToken = token;
  } else if (request.action !== 'status') {
    if (!validUuid(request.connectionId)) throw failedReply(request.action, null);
    body.connectionId = request.connectionId;
  }

  try {
    const { data, error } = await client.functions.invoke<unknown>('simplefin-connect', { body, signal });
    if (signal.aborted) throw failedReply(request.action, null);
    if (error) {
      const context = (error as { context?: { json?: () => Promise<unknown> } }).context;
      const payload = typeof context?.json === 'function' ? await context.json().catch(() => null) : data;
      throw failedReply(request.action, payload);
    }
    if (isRecord(data) && Object.hasOwn(data, 'error')) throw failedReply(request.action, data);
    const verified = checkedReply(data, request.action);
    if (!verified || (request.action === 'read' && request.connectionId !== verified.connectionId)) {
      throw failedReply(request.action, null);
    }
    return verified;
  } catch (error) {
    if (error instanceof SimplefinClientError) throw error;
    throw failedReply(request.action, null);
  }
}
