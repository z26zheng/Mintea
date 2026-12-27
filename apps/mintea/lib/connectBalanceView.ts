/** An owned Production bank login in the viewer's active household. */
export type ConnectBalanceTarget = {
  itemId: string;
  householdId: string;
  ownerId: string;
};

export type ConnectBalanceState =
  | { kind: 'off' | 'loading' | 'unavailable' }
  | { kind: 'ready' | 'used' | 'failed'; resetAt: string }
  | { kind: 'submitting' | 'uncertain' }
  | { kind: 'updated'; resetAt: string; observedAt?: string };

export type ConnectBalanceView = {
  state: ConnectBalanceState;
  stale?: boolean;
  checking?: boolean;
  /** Dispatch the one reviewed request, subject to the live UI and access guard. */
  request?: (expectedResetAt: string, maySend: () => boolean) => void;
  /** Read the verified allowance or exact saved outcome without repeating a request. */
  checkStatus?: () => void;
};
