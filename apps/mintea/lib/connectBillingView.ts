export type ConnectTerm = 'monthly' | 'annual';

export type ConnectSku = {
  id: string;
  amountCents: number;
  currency: 'USD';
};

export type ConnectOffer = Record<ConnectTerm, ConnectSku>;

export type ConnectBillingState =
  | { kind: 'loading' }
  | { kind: 'off' }
  | { kind: 'unavailable' }
  | { kind: 'available'; offer: ConnectOffer }
  | { kind: 'pending'; term?: ConnectTerm }
  | { kind: 'active' | 'cancelled'; term: ConnectTerm; periodEndsAt: string }
  | { kind: 'grace'; term: ConnectTerm; accessEndsAt: string }
  | { kind: 'ended'; reason: 'lapsed' | 'refunded' | 'revoked' }
  | { kind: 'coveredElsewhere' };

/** Authenticated household state and the capabilities verified for this viewer. */
export type ConnectBillingView = {
  state: ConnectBillingState;
  stale?: boolean;
  source?: 'stripe' | 'apple' | 'google';
  isBillingOwner?: boolean;
  remainingBalanceChecks?: number;
  balanceResetAt?: string;
  action?: 'checkout' | 'manage' | 'restore' | 'refresh';
  feedback?: { kind: 'info' | 'error'; message: string };
  checkout?: (skuId: string) => void;
  manage?: () => void;
  restore?: () => void;
  refresh?: () => void;
};
