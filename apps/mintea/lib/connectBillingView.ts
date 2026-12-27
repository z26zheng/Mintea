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
  | { kind: 'free' }
  | { kind: 'unavailable' }
  | { kind: 'available'; offer: ConnectOffer }
  | { kind: 'pending'; term?: ConnectTerm }
  | { kind: 'active' | 'cancelled'; term?: ConnectTerm; periodEndsAt: string }
  | { kind: 'grace'; term?: ConnectTerm; accessEndsAt: string }
  | { kind: 'ended'; reason: 'lapsed' | 'refunded' | 'revoked' }
  | { kind: 'coveredElsewhere' };

/** Authenticated household state and the capabilities verified for this viewer. */
export type ConnectBillingView = {
  state: ConnectBillingState;
  stale?: boolean;
  source?: 'stripe' | 'apple' | 'google';
  isBillingOwner?: boolean;
  /** USD base price for the verified term. The provider confirms the next charge. */
  renewalAmountCents?: number;
  remainingBalanceChecks?: number;
  balanceStatus?: 'unavailable' | 'in_progress';
  balanceResetAt?: string;
  action?: 'checkout' | 'resume' | 'manage' | 'restore' | 'refresh';
  feedback?: { kind: 'info' | 'error'; message: string };
  checkout?: (skuId: string) => void;
  /** Open the verified, unexpired Stripe checkout for this purchaser. */
  resume?: () => void;
  manage?: () => void;
  restore?: () => void;
  refresh?: () => void;
};
