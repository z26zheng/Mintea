export type Source = 'stripe' | 'apple' | 'google';
export type Store = Exclude<Source, 'stripe'>;
export type Cadence = 'monthly' | 'annual';
export type StripePaymentTerm = {
  charge: string;
  start: number;
  end: number;
  disputeWon: boolean;
};
export type StoreTermEvidence = {
  app: string;
  transaction: string;
  nextCadence?: Cadence;
  predecessor?: string;
  signal?: 'refund' | 'reversal';
  signalAt?: number;
};
export type VerifiedEvent = {
  source: Source;
  eventId: string;
  subject: string;
  checkoutId: string | null;
  lineage: string;
  cadence: Cadence;
  status: 'pending' | 'active' | 'cancelling' | 'past_due' | 'lapsed' | 'refunded' | 'revoked';
  purchasedAt: string;
  verifiedAt: string;
  paidThrough: string | null;
  graceThrough: string | null;
  /** Explicit evidence the provider cannot renew this subscription. */
  providerClosed?: boolean;
  /** Transient candidates only. They must already be retired on this exact checkout. */
  checkRetiredLineages?: string[];
  stripeTerm?: StripePaymentTerm;
  /** Present only after the exact native store transaction and base price were verified. */
  storePeriodStart?: string;
  storeTerm?: StoreTermEvidence;
};

export type Env = (name: string) => string | undefined;
export const isUuid = (value: unknown): value is string => typeof value === 'string' &&
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(value);

export function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : null;
}

export const prices = Object.freeze({ monthly: 499, annual: 4999 });
export const productIds = Object.freeze({
  apple: { monthly: 'com.mintea.app.connect.monthly', annual: 'com.mintea.app.connect.annual' },
  google: { monthly: 'mintea_connect:monthly', annual: 'mintea_connect:annual' },
});

export function evidenceArguments(event: VerifiedEvent, restoreId: string | null = null) {
  return {
    p_source: event.source, p_environment: 'production', p_event_id: event.eventId,
    p_lineage: event.lineage, p_billing_subject: event.subject, p_checkout_id: event.checkoutId, p_restore_id: restoreId,
    p_cadence: event.cadence, p_status: event.status, p_purchased_at: event.purchasedAt, p_verified_at: event.verifiedAt,
    p_paid_through: event.paidThrough, p_grace_through: event.graceThrough, p_provider_closed: event.providerClosed === true,
    ...(event.stripeTerm ? { p_stripe_term: event.stripeTerm } : {}),
    ...(event.storePeriodStart ? { p_store_period_start: event.storePeriodStart } : {}),
    ...(event.storeTerm ? { p_store_evidence: event.storeTerm } : {}),
  };
}
