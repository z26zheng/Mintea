type PlaidItemConsent = {
  item_id?: string;
  error?: unknown;
  consent_expiration_time?: string | null;
};

/** A Link return is not evidence of renewed access until Plaid confirms the Item. */
export function readPlaidConsent(item: PlaidItemConsent | null | undefined, expectedItemId: string) {
  if (!item || item.item_id !== expectedItemId || item.error !== null) return null;
  const expiry = item.consent_expiration_time;
  return {
    ...(expiry === null || (typeof expiry === 'string' && Number.isFinite(Date.parse(expiry)))
      ? { consent_expires_at: expiry } : {}),
  };
}
