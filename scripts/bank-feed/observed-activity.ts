import { maskFeedDescription } from './read.ts';

export type ObservedBankSource = {
  ownerId: string;
  connectionId: string;
  accountId: string;
  institutionId: string;
  currency: 'USD';
} & ({ provider: 'mx'; environment: 'integration' } | { provider: 'finicity'; environment: 'sandbox' });

export type ObservedPosting = {
  id: string;
  transactionDate: string | null;
  date: string; // UTC posting day, which may fall outside the transaction-date window.
  amountCents: number;
  currency: 'USD';
  description: string;
  posted: true;
};

// Offset reads describe observed rows. They cannot authorize a checkpoint or a deletion.
export type ObservedBankActivity = {
  coverage: 'observed';
  source: ObservedBankSource;
  transactionStart: string;
  transactionThrough: string;
  postings: readonly ObservedPosting[];
  pending: number | null;
  shadows: number | null;
  unsupported: number;
};

export function exactFeedCents(token: string | undefined): number | null {
  const match = /^(-?)(0|[1-9]\d{0,10})(?:\.(\d{1,2})0*)?$/.exec(token ?? '');
  if (!match || match[0] !== token) return null;
  const cents = Number(match[2]) * 100 + Number((match[3] ?? '').padEnd(2, '0'));
  if (cents > 1_000_000_000_000) return null;
  return cents !== 0 && match[1] ? -cents : cents;
}

export function observedPostingDescription(value: unknown): string | null {
  if (typeof value !== 'string' || value.length > 512 || /[\p{Cc}\p{Cs}]/u.test(value)) return null;
  return maskFeedDescription(value) || null;
}
