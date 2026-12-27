import { importJWK, type JWK } from 'npm:jose@5.10.0';
import { PlaidApiError } from '../_shared/plaid.ts';
import type { PlaidEnvironment } from '../_shared/plaidEnvironment.ts';

const KEY_CACHE_CAPACITY = 16;
const KEY_CACHE_MS = 60 * 60 * 1000;
const REJECTION_CACHE_CAPACITY = 32;
const REJECTION_CACHE_MS = 15_000;
const LOOKUP_CONCURRENCY = 2;
const LOOKUP_BURST = 4;
const LOOKUP_REFILL_MS = 5_000;

type VerificationKey = Awaited<ReturnType<typeof importJWK>>;
export type PlaidKeyLookup = (keyId: string, environment: PlaidEnvironment) => Promise<VerificationKey | null>;

function createEnvironmentBudget(now: number) {
  return {
    keys: new Map<string, { key: VerificationKey; expiresAt: number }>(),
    rejected: new Map<string, number>(),
    inFlight: new Map<string, Promise<VerificationKey | null>>(),
    remaining: LOOKUP_BURST,
    checkedAt: now,
  };
}

function remember<T>(cache: Map<string, T>, keyId: string, value: T, capacity: number) {
  cache.set(keyId, value);
  if (cache.size > capacity) {
    const oldest = cache.keys().next();
    if (!oldest.done) cache.delete(oldest.value);
  }
}

function providerRejectedKey(error: unknown): boolean {
  // The key ID is the only caller-supplied field. Cache only an explicit
  // provider input rejection. Rate limits, transport and credential failures
  // stay retryable and never populate the rejection cache.
  return error instanceof PlaidApiError && error.status === 400 && error.hasRequestId &&
    error.type === 'INVALID_INPUT' && error.code === 'INVALID_FIELD';
}

export function createPlaidKeyLookup(
  fetchKey: (keyId: string, environment: PlaidEnvironment) => Promise<JWK & { expired_at?: unknown }>,
  now = () => performance.now(),
): PlaidKeyLookup {
  // This budget belongs to one Edge isolate and is independent per environment.
  const budgets = { sandbox: createEnvironmentBudget(now()), production: createEnvironmentBudget(now()) };

  return (keyId, environment) => {
    const budget = budgets[environment];
    const checkedAt = now();
    const cached = budget.keys.get(keyId);
    if (cached) {
      budget.keys.delete(keyId);
      if (cached.expiresAt > checkedAt) {
        budget.keys.set(keyId, cached);
        return Promise.resolve(cached.key);
      }
    }
    const rejectedUntil = budget.rejected.get(keyId);
    if (rejectedUntil !== undefined) {
      if (rejectedUntil > checkedAt) return Promise.resolve(null);
      budget.rejected.delete(keyId);
    }
    const pending = budget.inFlight.get(keyId);
    if (pending) return pending;

    budget.remaining = Math.min(LOOKUP_BURST, budget.remaining + (checkedAt - budget.checkedAt) / LOOKUP_REFILL_MS);
    budget.checkedAt = checkedAt;
    if (budget.remaining < 1 || budget.inFlight.size >= LOOKUP_CONCURRENCY) {
      return Promise.reject(new Error('Plaid verification key lookup limit reached.'));
    }
    budget.remaining -= 1;

    const load = async () => {
      try {
        const jwk = await fetchKey(keyId, environment);
        if (jwk?.kid !== keyId || jwk.kty !== 'EC' || jwk.crv !== 'P-256') {
          throw new Error('Plaid returned an unusable verification key.');
        }
        // Plaid returns null for a current key. A timestamp records a
        // revocation, not a future time at which the key may be refreshed.
        if (jwk.expired_at != null) {
          if (typeof jwk.expired_at !== 'number' || !Number.isSafeInteger(jwk.expired_at) || jwk.expired_at < 0) {
            throw new Error('Plaid returned an unusable verification key.');
          }
          remember(budget.rejected, keyId, now() + REJECTION_CACHE_MS, REJECTION_CACHE_CAPACITY);
          return null;
        }
        const key = await importJWK(jwk, 'ES256');
        remember(budget.keys, keyId, { key, expiresAt: now() + KEY_CACHE_MS }, KEY_CACHE_CAPACITY);
        return key;
      } catch (error) {
        if (!providerRejectedKey(error)) throw error;
        remember(budget.rejected, keyId, now() + REJECTION_CACHE_MS, REJECTION_CACHE_CAPACITY);
        return null;
      }
    };
    const lookup = load().finally(() => budget.inFlight.delete(keyId));
    budget.inFlight.set(keyId, lookup);
    return lookup;
  };
}
