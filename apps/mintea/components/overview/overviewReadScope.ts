import type { AccountRow } from '@mintea/core';

type BillSource = Pick<AccountRow, 'id' | 'currency' | 'household_id' | 'is_hidden' | 'deleted_at' | 'merged_into_account_id'>;

// The ledger can include an account hidden from Bills. A cached 30-day total
// can be too high after a hide or too low after a newly shared account appears.
export function overviewBillScopeMatches(
  accounts: readonly BillSource[],
  history: readonly BillSource[],
  entries: readonly { bill: { accountId?: string | null; plan?: { card_account_id?: string | null } | null } }[],
) {
  const active = (row: BillSource) => !row.is_hidden && !row.deleted_at && !row.merged_into_account_id;
  const expected = new Map(accounts.filter(active).map((row) => [row.id, row]));
  if (expected.size !== history.length) return false;
  const verified = new Set<string>();
  for (const row of history) {
    const current = expected.get(row.id);
    if (!active(row) || !current || verified.has(row.id) || current.currency !== row.currency ||
      current.household_id !== row.household_id) return false;
    verified.add(row.id);
  }
  return entries.every(({ bill }) => [bill.accountId, bill.plan?.card_account_id].every((id) => !id || verified.has(id)));
}

// Financial chart query options are shared with other financial views. Overview
// also keys history by the reader and the accounts the current screen verified.
export function overviewHistoryScope(viewer: string, household: string, accounts: readonly Pick<AccountRow,
  'id' | 'currency' | 'include_in_net_worth' | 'is_asset' | 'type'>[]) {
  const coverage = accounts.map(({ id, currency, include_in_net_worth, is_asset, type }) =>
    [id, currency, include_in_net_worth, is_asset, type] as const).sort(([a], [b]) => a.localeCompare(b));
  return [viewer, household, coverage] as const;
}

export function overviewReviewAction(read: { verified: boolean; count?: number; hasMore: boolean }) {
  return read.verified && read.count && read.count > 0 ? { count: read.count, more: read.hasMore } : null;
}

export function overviewEmptyActivity({ verified, page, accounts, viewer }: {
  verified: boolean;
  page: { transactions: readonly unknown[]; nextPage: number | null } | undefined;
  accounts: readonly Pick<AccountRow, 'currency' | 'is_hidden' | 'is_manual' | 'owner_user_id' | 'plaid_item_id' | 'type'>[];
  viewer: string;
}) {
  if (!verified || !page || page.transactions.length || page.nextPage !== null) return null;
  const manualLedger = accounts.filter((account) => account.is_manual && !account.plaid_item_id && !account.is_hidden &&
    account.type !== 'real_estate' && account.owner_user_id === viewer);
  const linkedLedger = accounts.filter((account) => account.plaid_item_id && !account.is_hidden);
  return {
    canImportManual: manualLedger.length > 0,
    canImportLinked: linkedLedger.some((account) => !account.is_manual && account.owner_user_id === viewer &&
      (account.type === 'depository' || account.type === 'credit')),
    hasLinkedLedger: linkedLedger.length > 0,
    firstManualCurrency: accounts.length === 1 ? manualLedger[0]?.currency : undefined,
  };
}
