import type { AccountRow, MinteaClient } from '@mintea/core';

export type AccountCreationAttempt = { requestId: string; expiresAt: number };
export type AccountCreationScope = { viewerId: string; householdId: string };
export type AccountCreationOperation = 'property' | 'manual-account';

type Storage = {
  getItem(key: string): Promise<string | null>;
  updateIfCurrent(key: string, matches: (raw: string | null) => boolean, updates: readonly (readonly [string, string])[]): Promise<boolean>;
  removeIfCurrent(key: string, matches: (raw: string | null) => boolean, related: readonly string[]): Promise<boolean>;
};

const lifetimeMs = 24 * 60 * 60 * 1000;
const validId = /^[a-zA-Z0-9-]{16,96}$/;
const storageKey = (operation: AccountCreationOperation, { householdId, viewerId }: AccountCreationScope) =>
  `mintea.${operation}-create.${viewerId}.${householdId}`;

function storedAttempt(raw: string | null, now: number): AccountCreationAttempt | null {
  if (raw === null) return null;
  const { requestId, expiresAt } = JSON.parse(raw) ?? {};
  if (typeof requestId !== 'string' || !validId.test(requestId) || !Number.isSafeInteger(expiresAt)) {
    throw new Error('Could not read the account recovery key.');
  }
  return expiresAt > now && expiresAt <= now + lifetimeMs ? { requestId, expiresAt } : null;
}

export function newAccountCreationAttempt(requestId: string, now = Date.now()): AccountCreationAttempt {
  return { requestId, expiresAt: now + lifetimeMs };
}

export function createAccountRecoveryStore(storage: Storage, operation: AccountCreationOperation, now = Date.now) {
  return {
    async read(scope: AccountCreationScope) {
      return storedAttempt(await storage.getItem(storageKey(operation, scope)), now());
    },
    reserve(scope: AccountCreationScope, attempt: AccountCreationAttempt) {
      const { requestId, expiresAt } = attempt;
      const value = JSON.stringify({ requestId, expiresAt });
      const key = storageKey(operation, scope);
      return storage.updateIfCurrent(key, (raw) => {
        if (!storedAttempt(value, now())) return false;
        const previous = storedAttempt(raw, now());
        return !previous || previous.requestId === requestId;
      }, [[key, value]]);
    },
    forget(scope: AccountCreationScope, attempt: AccountCreationAttempt) {
      return storage.removeIfCurrent(storageKey(operation, scope), (raw) =>
        storedAttempt(raw, now())?.requestId === attempt.requestId, []);
    },
  };
}

export async function waitForAccountRecoveryStorage<T>(operation: Promise<T>) {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([operation, new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Could not access account recovery storage.')), 5_000);
    })]);
  } finally {
    clearTimeout(timer);
  }
}

// Keep the manual receipt fields visible to callers even when TypeScript
// simplifies the union of the two Supabase projections to the shared ID.
type ManualCreationReceipt = Pick<AccountRow, 'id' | 'name' | 'type' | 'subtype' | 'is_asset' | 'currency' | 'current_balance_cents' | 'visibility'>;

export async function findAccountCreation(client: MinteaClient, operation: AccountCreationOperation,
  scope: AccountCreationScope, attempt: AccountCreationAttempt, signal: AbortSignal): Promise<ManualCreationReceipt | Pick<AccountRow, 'id'> | null> {
  const unavailable = () => new Error('Could not check whether the account was added.');
  if (signal.aborted) throw unavailable();

  const controller = new AbortController();
  let cancel = () => {};
  const stopped = new Promise<never>((_, reject) => {
    cancel = () => { reject(unavailable()); controller.abort(); };
  });
  signal.addEventListener('abort', cancel, { once: true });
  const timer = setTimeout(cancel, 10_000);
  try {
    const accounts = client.from('accounts');
    const selected = operation === 'manual-account'
      ? accounts.select('id,name,type,subtype,is_asset,currency,current_balance_cents,visibility') : accounts.select('id');
    const query = selected
      .eq('household_id', scope.householdId).eq('owner_user_id', scope.viewerId)
      .eq('is_manual', true).is('deleted_at', null).is('merged_into_account_id', null);
    const exact = operation === 'property' ? query.eq('type', 'real_estate').filter('property_create_request_id', 'eq', attempt.requestId)
      : query.neq('type', 'real_estate').filter('manual_create_request_id', 'eq', attempt.requestId);
    const { data, error } = await Promise.race([exact.abortSignal(controller.signal).maybeSingle(), stopped]);
    if (error || signal.aborted) throw unavailable();
    return data;
  } finally {
    clearTimeout(timer);
    signal.removeEventListener('abort', cancel);
  }
}
