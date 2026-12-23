import type { TransactionRow } from '@mintea/core';
import type { QueryClient } from '@tanstack/react-query';
import { sameActivityScope, type ActivityScope } from './recordedActivityOutcome';

type EditTarget = Pick<TransactionRow, 'id' | 'account_id' | 'household_id' | 'plaid_transaction_id' |
  'parent_id' | 'has_splits' | 'transfer_pair_id' | 'plaid_split_adjustment'>;
type EditResult = 'updated' | 'undone';

export type EditedActivityOutcome = ActivityScope & { id: string; accountId: string; result?: EditResult };

// The detail route carries an opaque token. The return receipt stays in the initiating cache.
export const editedActivityKey = (token: string | null) => ['edited-activity-outcome', token] as const;

export function isManualActivityEditTarget(entry: EditTarget) {
  return !entry.plaid_transaction_id && !entry.parent_id && !entry.has_splits && !entry.transfer_pair_id && !entry.plaid_split_adjustment;
}

export function deliverEditedActivity(cache: QueryClient, token: string, scope: ActivityScope, entry: EditTarget, result: EditResult) {
  const key = editedActivityKey(token);
  const origin = cache.getQueryData<EditedActivityOutcome>(key);
  if (!origin || !sameActivityScope(origin, scope) || entry.household_id !== scope.householdId ||
      entry.id !== origin.id || entry.account_id !== origin.accountId || !isManualActivityEditTarget(entry)) return;
  cache.setQueryData<EditedActivityOutcome>(key, { ...origin, result });
}
