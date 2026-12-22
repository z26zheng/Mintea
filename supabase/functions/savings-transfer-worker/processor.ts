export type SavingsProcessor = 'simulator' | 'dwolla-sandbox';

export type FundingBinding = {
  /** Opaque identifier for one funding source, provisioned by the backend. */
  reference: string;
  /** Immutable verification generation for this account and customer. */
  verificationId: string;
};

export type TransferIntent = {
  /** Stable occurrence ID. Use it as both correlation ID and idempotency key. */
  id: string;
  provider: SavingsProcessor;
  customerReference: string;
  source: FundingBinding;
  destination: FundingBinding;
  currency: 'USD';
  amountCents: number;
  reserveCents: number;
  scheduledOn: string;
};

export type SourceAvailability = {
  availableCents: number;
  observedAt: string;
};

export type ProcessorObservation = {
  state: 'pending' | 'settled' | 'failed' | 'returned' | 'unknown';
  transferId: string | null;
  /** Positive evidence of inconsistent financial state, rather than an unavailable lookup. */
  requiresReview?: boolean;
  /** The verified debit identifies a linked credit leg. */
  linkedCreditSeen?: boolean;
};

export interface TransferProcessor {
  /** A fresh, authoritative available balance for the exact verified funding source. */
  readAvailability(intent: TransferIntent): Promise<SourceAvailability | null>;

  /** A single idempotent submission between the two verified funding sources. */
  submit(intent: TransferIntent, authorizeBy?: string, minimumObservedAt?: string): Promise<ProcessorObservation>;

  /** Read-only reconciliation, including recovery by occurrence ID after a timeout. */
  lookup(intent: TransferIntent, providerTransferId: string | null, providerIdVerified?: boolean): Promise<ProcessorObservation>;
}
