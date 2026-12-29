import type { AccountRow, CategoryType, TransactionRow } from '../types/database';

export type ManualAccountRuleSource = {
  transactionId: string;
  revision: string;
  accountId: string;
  householdId: string;
  description: string;
  currency: string;
  direction: 'inflow' | 'outflow';
  merchantId: string | null;
  categoryId: string | null;
};

export function eligibleManualRuleAccount(account: AccountRow | undefined, viewerId: string | undefined): account is AccountRow {
  return Boolean(account && viewerId && account.owner_user_id === viewerId && account.visibility === 'private' &&
    account.is_manual && account.plaid_item_id == null && account.plaid_account_id == null &&
    !account.is_hidden && !account.deleted_at && !account.merged_into_account_id && !account.merged_at &&
    (account.type === 'depository' || account.type === 'credit'));
}

/** Match the saved text the server reviews, including PostgreSQL's space-only btrim. */
export function manualAccountRuleSource(transaction: TransactionRow, account: AccountRow | undefined,
  viewerId: string | undefined, categoryType?: CategoryType): ManualAccountRuleSource | null {
  if (!eligibleManualRuleAccount(account, viewerId) ||
      account.id !== transaction.account_id || account.household_id !== transaction.household_id ||
      account.currency !== transaction.currency || transaction.plaid_transaction_id != null || transaction.plaid_split_adjustment ||
      transaction.deleted_at || transaction.is_pending || transaction.is_hidden || transaction.has_splits ||
      transaction.parent_id || transaction.transfer_pair_id || transaction.source_transfer ||
      !Number.isSafeInteger(transaction.amount_cents) ||
      !transaction.amount_cents || (transaction.category_id && (!categoryType || categoryType === 'transfer'))) return null;
  const trimSpaces = (value: string) => value.replace(/^ +| +$/g, '');
  const description = trimSpaces(transaction.original_description ?? '') || trimSpaces(transaction.description);
  if (!description.trim()) return null;
  return {
    transactionId: transaction.id, revision: transaction.updated_at, accountId: account.id, householdId: account.household_id,
    description, currency: transaction.currency, direction: transaction.amount_cents < 0 ? 'outflow' : 'inflow',
    merchantId: transaction.merchant_id, categoryId: transaction.category_id,
  };
}
