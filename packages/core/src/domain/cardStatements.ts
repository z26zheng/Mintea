import type { AccountRow, BillPlanRow } from '../types/database';

export type CardStatementPlan = BillPlanRow & {
  card_account_id: string;
  account_id: string;
  statement_date: string;
  statement_amount_cents: number;
  statement_minimum_cents: number;
};

export function isCardStatementPlan(plan: BillPlanRow | null | undefined): plan is CardStatementPlan {
  return Boolean(plan?.card_account_id);
}

type StatementAccount = Pick<AccountRow,
  'id' | 'household_id' | 'type' | 'currency' | 'is_asset' | 'is_hidden' | 'deleted_at' | 'merged_into_account_id'>;

export function cardStatementFundingAccounts<Card extends StatementAccount, Account extends StatementAccount>(
  card: Card, accounts: Account[],
): Account[] {
  return accounts.filter((account) => account.household_id === card.household_id && account.id !== card.id &&
    account.type === 'depository' && account.is_asset && !account.is_hidden && !account.deleted_at && !account.merged_into_account_id &&
    account.currency.trim().toUpperCase() === card.currency.trim().toUpperCase());
}
