type PlaidItemConsent = {
  item_id?: string;
  error?: unknown;
  consent_expiration_time?: string | null;
};

export function isPermanentPlaidCoverageError(code: unknown): code is 'ITEM_NOT_SUPPORTED' | 'INSTITUTION_NO_LONGER_SUPPORTED' {
  return code === 'ITEM_NOT_SUPPORTED' || code === 'INSTITUTION_NO_LONGER_SUPPORTED';
}

export function readPlaidItemErrorCode(item: PlaidItemConsent | null | undefined, expectedItemId: string): string | null {
  if (!item || item.item_id !== expectedItemId) return null;
  const error = item.error;
  return error && typeof error === 'object' && 'error_code' in error && typeof error.error_code === 'string'
    ? error.error_code : null;
}

/** Require an explicit offset and a real calendar date. Date.parse alone
 * accepts numeric strings, local timestamps, and normalized dates. */
export function validPlaidExpiry(value: unknown): value is string {
  if (typeof value !== 'string' || !/^\d{4}-\d\d-\d\dT(?:[01]\d|2[0-3]):[0-5]\d:[0-5]\d(?:\.\d{1,9})?(?:Z|[+-]\d\d:\d\d)$/.test(value)
    || !Number.isFinite(Date.parse(value))) return false;
  const day = value.slice(0, 10);
  return new Date(day + 'T00:00:00Z').toISOString().slice(0, 10) === day;
}

/** A Link return is not evidence of renewed access until Plaid confirms the Item. */
export function readPlaidConsent(item: PlaidItemConsent | null | undefined, expectedItemId: string) {
  if (!item || item.item_id !== expectedItemId || item.error !== null) return null;
  const expiry = item.consent_expiration_time;
  return {
    ...(expiry === null || validPlaidExpiry(expiry)
      ? { consent_expires_at: expiry } : {}),
  };
}
