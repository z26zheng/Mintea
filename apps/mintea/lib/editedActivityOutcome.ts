import type { TransactionRow } from '@mintea/core';
import type { QueryClient } from '@tanstack/react-query';
import { sameActivityScope, type ActivityScope } from './recordedActivityOutcome';

type EditTarget = Pick<TransactionRow, 'id' | 'account_id' | 'household_id' | 'plaid_transaction_id' |
  'parent_id' | 'has_splits' | 'transfer_pair_id' | 'plaid_split_adjustment'>;
export type EditResult = 'updated' | 'undone' | 'moved';

export type EditedActivityOutcome = ActivityScope & { id: string; accountId: string; result?: EditResult; completedAt?: number; removedBy?: string | null };
type RemovalChange = { kind: 'removed'; requestId: string | null } | { kind: 'restored'; requestId: string };
const receiptKey = ['edited-activity-outcome'] as const;

// The detail route carries an opaque token. The return receipt stays in the initiating cache.
export const editedActivityKey = (token: string | null) => [...receiptKey, token] as const;

export function isManualActivityEditTarget(entry: EditTarget) {
  return !entry.plaid_transaction_id && !entry.parent_id && !entry.has_splits && !entry.transfer_pair_id && !entry.plaid_split_adjustment;
}

export function deliverEditedActivity(
  cache: QueryClient, token: string, scope: ActivityScope, entry: EditTarget, result: EditResult, sourceAccountId?: string,
) {
  const key = editedActivityKey(token);
  const origin = cache.getQueryData<EditedActivityOutcome>(key);
  if (!origin || origin.removedBy !== undefined || !sameActivityScope(origin, scope) || entry.household_id !== scope.householdId ||
      entry.id !== origin.id || !isManualActivityEditTarget(entry)) return;
  if (result === 'moved' ? sourceAccountId !== origin.accountId || entry.account_id === origin.accountId
    : entry.account_id !== origin.accountId) return;
  cache.setQueryData<EditedActivityOutcome>(key, { ...origin, accountId: entry.account_id, result, completedAt: Date.now() });
}

export function updateEditedActivityRemoval(cache: QueryClient, scope: ActivityScope, id: string, change: RemovalChange) {
  cache.setQueriesData<EditedActivityOutcome>({ queryKey: receiptKey }, (receipt) => {
    if (!receipt || receipt.id !== id || !sameActivityScope(receipt, scope)) return receipt;
    if (change.kind === 'removed') return { ...receipt, removedBy: change.requestId };
    return receipt.removedBy === change.requestId ? { ...receipt, removedBy: undefined } : receipt;
  });
}
