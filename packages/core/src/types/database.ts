/**
 * Database types for the Mintea Postgres schema.
 *
 * These are hand-maintained to match `supabase/migrations/*.sql`. Once you have
 * a local or hosted project running you can regenerate them verbatim with:
 *
 *     npm run db:types
 *
 * Note on numbers: `bigint` columns arrive over PostgREST as JSON numbers. All
 * money is stored in integer cents, which stays exact in a float64 up to
 * ~9e15 cents (~$90 trillion), so `number` is safe here.
 */

export type Json =
  | string
  | number
  | boolean
  | null
  | { [key: string]: Json | undefined }
  | Json[];

/**
 * Builds the Row/Insert/Update triple Supabase's client expects.
 *
 * `Defaulted` are columns the database fills in when omitted (defaults, generated
 * ids, timestamps) — optional on insert. `Nullable` columns are optional too.
 */
type TableDef<Row, Defaulted extends keyof Row = never> = {
  Row: Row;
  Insert: Omit<Row, Defaulted> & Partial<Pick<Row, Defaulted>>;
  Update: Partial<Row>;
  Relationships: [];
};

type Timestamps = 'created_at' | 'updated_at';

export type AccountType =
  | 'depository'
  | 'credit'
  | 'loan'
  | 'investment'
  | 'real_estate'
  | 'other';

/** How a property's current value was arrived at. */
export type ValuationSource = 'manual' | 'rentcast';

export type CategoryType = 'income' | 'expense' | 'transfer';

export type PlaidItemStatus =
  | 'good'
  | 'login_required'
  | 'pending_expiration'
  | 'error'
  | 'revoked';

export type HouseholdRole = 'owner' | 'member' | 'viewer';

export type AccountVisibility = 'family' | 'private';

// ---------------------------------------------------------------- row shapes

export type HouseholdRow = {
  id: string;
  name: string;
  timezone: string;
  plaid_environment: 'sandbox' | 'production';
  created_at: string;
};

export type HouseholdMemberRow = {
  household_id: string;
  user_id: string;
  role: HouseholdRole;
  created_at: string;
};

export type FamilyMemberRow = {
  user_id: string;
  email: string;
  display_name: string | null;
  role: HouseholdRole;
  joined_at: string;
};

export type FamilyInvitationRow = {
  id: string;
  household_id: string;
  email: string;
  role: 'member';
  token_hash: string;
  expires_at: string;
  invited_by: string;
  accepted_at: string | null;
  accepted_by: string | null;
  revoked_at: string | null;
  created_at: string;
};

export type FamilyInvitationResult = {
  id: string;
  email: string;
  role: 'member';
  expires_at: string;
  token: string;
};

export type FamilyAccountAttributionRow = {
  id: string;
  name: string;
  mask: string | null;
  type: AccountType;
  current_balance_cents: number;
  visibility: AccountVisibility;
  owner_user_id: string;
  owner_email: string | null;
  owner_display_name: string | null;
  plaid_item_id: string | null;
  institution_name: string | null;
  is_manual: boolean;
};

export type FamilyActivityRow = {
  id: string;
  event_type: string;
  actor_user_id: string | null;
  actor_email: string | null;
  actor_display_name: string | null;
  subject_user_id: string | null;
  account_id: string | null;
  transaction_id: string | null;
  visibility: AccountVisibility;
  metadata: Json;
  created_at: string;
};

export type FamilyActivityEventRow = {
  id: string;
  household_id: string;
  actor_user_id: string | null;
  event_type: string;
  subject_user_id: string | null;
  account_id: string | null;
  transaction_id: string | null;
  visibility: AccountVisibility;
  metadata: Json;
  created_at: string;
};

export type BudgetContributionRow = {
  plan_id: string;
  category_id: string;
  user_id: string;
  email: string | null;
  display_name: string | null;
  amount_cents: number;
  note: string | null;
};

export type BudgetContributionTableRow = {
  id: string;
  household_id: string;
  plan_id: string;
  user_id: string;
  amount_cents: number;
  note: string | null;
  created_at: string;
  updated_at: string;
};

export type FamilyMigrationPreview = {
  kind: 'empty' | 'migration';
  sourceHouseholdId: string;
  targetHouseholdId: string;
  sourceMemberCount: number;
  source: {
    accountCount: number;
    accounts: Array<{
      id: string;
      name: string;
      institution: string | null;
      type: AccountType;
      mask: string | null;
      currency: string;
      balanceCents: number;
      visibility: AccountVisibility;
      ownerUserId: string;
      isManual: boolean;
      [key: string]: Json;
    }>;
    transactionCount: number;
    categoryCount: number;
    ruleCount: number;
    planCount: number;
    propertyCount: number;
  };
  target: { accounts: Array<Record<string, Json>> };
  conflicts: {
    categoryCount: number;
    ruleCount: number;
    budgetPlanCount: number;
  };
  duplicateCandidates: Array<{
    sourceAccountId: string;
    sourceName: string;
    targetAccountId: string;
    targetName: string;
    targetOwnerUserId: string;
    confidence: 'high';
    reason: string;
  }>;
  environmentMatch: boolean;
};

export type FamilyDeparturePreview = {
  userId: string;
  householdId: string;
  role: HouseholdRole;
  canLeave: boolean;
  accounts: Array<{
    id: string;
    name: string;
    institution: string | null;
    mask: string | null;
    type: AccountType;
    balanceCents: number | null;
    visibility: AccountVisibility;
    ownerUserId: string;
    canTransfer: boolean;
    defaultAction: 'take';
  }>;
};

export type ProfileRow = {
  id: string;
  household_id: string;
  display_name: string | null;
  currency: string;
  timezone: string;
  created_at: string;
  updated_at: string;
};

export type PlaidItemRow = {
  id: string;
  household_id: string;
  owner_user_id: string;
  plaid_item_id: string;
  plaid_institution_id: string | null;
  institution_name: string | null;
  institution_logo: string | null;
  plaid_phone_number: string | null;
  status: PlaidItemStatus;
  error_code: string | null;
  error_message: string | null;
  transactions_cursor: string | null;
  last_synced_at: string | null;
  last_balance_refreshed_at: string | null;
  consent_expires_at: string | null;
  created_at: string;
  updated_at: string;
};

export type AccountRow = {
  id: string;
  household_id: string;
  owner_user_id: string;
  visibility: AccountVisibility;
  plaid_item_id: string | null;
  plaid_account_id: string | null;
  name: string;
  official_name: string | null;
  mask: string | null;
  type: AccountType;
  subtype: string | null;
  currency: string;
  /** Signed contribution to net worth: liabilities are stored negative. */
  current_balance_cents: number;
  available_balance_cents: number | null;
  limit_cents: number | null;
  is_asset: boolean;
  is_manual: boolean;
  is_hidden: boolean;
  include_in_net_worth: boolean;
  display_order: number;
  deleted_at: string | null;
  /** Archived duplicate accounts point at the surviving account. */
  merged_into_account_id: string | null;
  merged_at: string | null;
  merged_by_user_id: string | null;
  created_at: string;
  updated_at: string;
};

export type AccountBalanceRow = {
  id: string;
  household_id: string;
  account_id: string;
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  balance_cents: number;
  created_at: string;
};

export type CategoryGroupRow = {
  id: string;
  household_id: string;
  name: string;
  type: CategoryType;
  display_order: number;
  is_system: boolean;
  created_at: string;
};

export type CategoryRow = {
  id: string;
  household_id: string;
  group_id: string;
  name: string;
  icon: string;
  color: string | null;
  display_order: number;
  is_system: boolean;
  system_key: string | null;
  exclude_from_budget: boolean;
  rollover_enabled: boolean;
  created_at: string;
  updated_at: string;
};

export type MerchantRow = {
  id: string;
  household_id: string;
  name: string;
  logo_url: string | null;
  default_category_id: string | null;
  created_at: string;
};

export type TagRow = {
  id: string;
  household_id: string;
  name: string;
  color: string;
  created_at: string;
};

export type TransactionRow = {
  id: string;
  household_id: string;
  account_id: string;
  plaid_transaction_id: string | null;
  /** ISO date, `YYYY-MM-DD`. */
  date: string;
  authorized_date: string | null;
  /** Negative = money left the account. */
  amount_cents: number;
  currency: string;
  merchant_id: string | null;
  description: string;
  original_description: string | null;
  category_id: string | null;
  notes: string | null;
  is_pending: boolean;
  is_hidden: boolean;
  needs_review: boolean;
  review_assignee_user_id: string | null;
  /** True when the user changed Plaid's posted date in Mintea. */
  date_overridden: boolean;
  /** True when the user changed Plaid's amount in Mintea. */
  amount_overridden: boolean;
  /** True when a user or rule chose the canonical merchant. */
  merchant_overridden: boolean;
  /** Soft-removal tombstone; prevents Plaid sync from resurrecting the row. */
  deleted_at: string | null;
  parent_id: string | null;
  has_splits: boolean;
  transfer_pair_id: string | null;
  plaid_category: Json | null;
  created_at: string;
  updated_at: string;
};

export type TransactionTagRow = {
  household_id: string;
  transaction_id: string;
  tag_id: string;
};

export type TransactionRuleRow = {
  id: string;
  household_id: string;
  name: string;
  match_description: string;
  match_description_normalized: string;
  merchant_id: string | null;
  category_id: string | null;
  enabled: boolean;
  historical_application_count: number;
  last_applied_at: string | null;
  created_at: string;
  updated_at: string;
};

export type TransactionRulePreviewRow = {
  match_description: string;
  matched_transaction_count: number;
  existing_rule_id: string | null;
  existing_rule_enabled: boolean | null;
};

export type TransactionRuleApplyResultRow = {
  rule_id: string;
  matched_transaction_count: number;
  updated_transaction_count: number;
};

export type PropertyDetailsRow = {
  account_id: string;
  household_id: string;
  address_line: string;
  city: string | null;
  state: string | null;
  postal_code: string | null;
  formatted_address: string | null;
  latitude: number | null;
  longitude: number | null;
  property_type: string | null;
  bedrooms: number | null;
  bathrooms: number | null;
  square_footage: number | null;
  purchase_price_cents: number | null;
  purchase_date: string | null;
  valuation_source: ValuationSource;
  last_valuation_cents: number | null;
  last_valuation_low_cents: number | null;
  last_valuation_high_cents: number | null;
  last_valued_at: string | null;
  valuation_error: string | null;
  created_at: string;
  updated_at: string;
};

export type NetWorthPointRow = {
  day: string;
  assets_cents: number;
  liabilities_cents: number;
  net_cents: number;
};

export type FinancialChartPointRow = {
  day: string;
  assets_cents: number | null;
  liabilities_cents: number | null;
  cash_cents: number | null;
  net_cents: number | null;
  cash_flow_cents: number;
};

export type AccountMergePreviewRow = {
  source_transaction_count: number;
  overlapping_transaction_count: number;
  transaction_count_to_move: number;
  source_balance_count: number;
  balance_dates_to_copy: number;
  source_item_will_be_empty: boolean;
};

export type TransferCandidateRow = {
  id: string;
  account_id: string;
  account_name: string;
  date: string;
  amount_cents: number;
  currency: string;
  description: string;
  days_apart: number;
};

export type BudgetCategoryPlanRow = {
  id: string;
  household_id: string;
  category_id: string;
  created_by_user_id: string | null;
  /** ISO first day of the month, YYYY-MM-01. */
  month: string;
  planned_cents: number;
  created_at: string;
  updated_at: string;
};

// ------------------------------------------------------------------ database

export type Database = {
  public: {
    Tables: {
      households: TableDef<
        HouseholdRow,
        'id' | 'name' | 'timezone' | 'plaid_environment' | 'created_at'
      >;
      household_members: TableDef<HouseholdMemberRow, 'role' | 'created_at'>;
      family_invitations: TableDef<
        FamilyInvitationRow,
        | 'id'
        | 'role'
        | 'accepted_at'
        | 'accepted_by'
        | 'revoked_at'
        | 'created_at'
      >;
      profiles: TableDef<
        ProfileRow,
        'display_name' | 'currency' | 'timezone' | Timestamps
      >;
      plaid_items: TableDef<
        PlaidItemRow,
        | 'id'
        | 'owner_user_id'
        | 'plaid_institution_id'
        | 'institution_name'
        | 'institution_logo'
        | 'plaid_phone_number'
        | 'status'
        | 'error_code'
        | 'error_message'
        | 'transactions_cursor'
        | 'last_synced_at'
        | 'last_balance_refreshed_at'
        | 'consent_expires_at'
        | Timestamps
      >;
      accounts: TableDef<
        AccountRow,
        | 'id'
        | 'owner_user_id'
        | 'visibility'
        | 'plaid_item_id'
        | 'plaid_account_id'
        | 'official_name'
        | 'mask'
        | 'type'
        | 'subtype'
        | 'currency'
        | 'current_balance_cents'
        | 'available_balance_cents'
        | 'limit_cents'
        | 'is_asset'
        | 'is_manual'
        | 'is_hidden'
        | 'include_in_net_worth'
        | 'display_order'
        | 'deleted_at'
        | 'merged_into_account_id'
        | 'merged_at'
        | 'merged_by_user_id'
        | Timestamps
      >;
      account_balances: TableDef<AccountBalanceRow, 'id' | 'created_at'>;
      category_groups: TableDef<
        CategoryGroupRow,
        'id' | 'type' | 'display_order' | 'is_system' | 'created_at'
      >;
      categories: TableDef<
        CategoryRow,
        | 'id'
        | 'icon'
        | 'color'
        | 'display_order'
        | 'is_system'
        | 'system_key'
        | 'exclude_from_budget'
        | 'rollover_enabled'
        | Timestamps
      >;
      merchants: TableDef<
        MerchantRow,
        'id' | 'logo_url' | 'default_category_id' | 'created_at'
      >;
      tags: TableDef<TagRow, 'id' | 'color' | 'created_at'>;
      transactions: TableDef<
        TransactionRow,
        | 'id'
        | 'plaid_transaction_id'
        | 'authorized_date'
        | 'currency'
        | 'merchant_id'
        | 'original_description'
        | 'category_id'
        | 'notes'
        | 'is_pending'
        | 'is_hidden'
        | 'needs_review'
        | 'review_assignee_user_id'
        | 'date_overridden'
        | 'amount_overridden'
        | 'merchant_overridden'
        | 'deleted_at'
        | 'parent_id'
        | 'has_splits'
        | 'transfer_pair_id'
        | 'plaid_category'
        | Timestamps
      >;
      transaction_tags: TableDef<TransactionTagRow>;
      transaction_rules: TableDef<
        TransactionRuleRow,
        | 'id'
        | 'enabled'
        | 'historical_application_count'
        | 'last_applied_at'
        | Timestamps
      >;
      budget_category_plans: TableDef<
        BudgetCategoryPlanRow,
        'id' | 'created_by_user_id' | 'created_at' | 'updated_at'
      >;
      family_activity_events: TableDef<
        FamilyActivityEventRow,
        | 'id'
        | 'actor_user_id'
        | 'subject_user_id'
        | 'account_id'
        | 'transaction_id'
        | 'created_at'
      >;
      budget_plan_contributions: TableDef<
        BudgetContributionTableRow,
        'id' | 'created_at' | 'updated_at'
      >;
      property_details: TableDef<
        PropertyDetailsRow,
        | 'city'
        | 'state'
        | 'postal_code'
        | 'formatted_address'
        | 'latitude'
        | 'longitude'
        | 'property_type'
        | 'bedrooms'
        | 'bathrooms'
        | 'square_footage'
        | 'purchase_price_cents'
        | 'purchase_date'
        | 'valuation_source'
        | 'last_valuation_cents'
        | 'last_valuation_low_cents'
        | 'last_valuation_high_cents'
        | 'last_valued_at'
        | 'valuation_error'
        | Timestamps
      >;
    };
    Views: Record<string, never>;
    Functions: {
      delete_category_group: {
        Args: { p_group_id: string; p_move_to_group_id?: string | null };
        Returns: number;
      };
      reorder_category_groups: {
        Args: { p_group_ids: string[] };
        Returns: number;
      };
      tag_usage_counts: {
        Args: Record<string, never>;
        Returns: Array<{ tag_id: string; transaction_count: number }>;
      };
      set_transaction_tags: {
        Args: { p_transaction_id: string; p_tag_ids: string[] };
        Returns: void;
      };
      bulk_tag_transactions: {
        Args: {
          p_tag_id: string;
          p_transaction_ids: string[];
          p_attach: boolean;
        };
        /** Number of transactions actually changed. */
        Returns: number;
      };
      financial_chart_series: {
        Args: { p_start: string; p_end: string };
        Returns: FinancialChartPointRow[];
      };
      current_view_account_ids: {
        Args: { p_view?: 'family' | 'my' };
        Returns: string[];
      };
      net_worth_series: {
        Args: { p_start: string; p_end: string };
        Returns: NetWorthPointRow[];
      };
      account_merge_preview: {
        Args: {
          p_source_account_id: string;
          p_destination_account_id: string;
        };
        Returns: AccountMergePreviewRow[];
      };
      merge_duplicate_accounts: {
        Args: {
          p_source_account_id: string;
          p_destination_account_id: string;
        };
        Returns: AccountMergePreviewRow[];
      };
      transfer_candidates: {
        Args: { p_transaction_id: string };
        Returns: TransferCandidateRow[];
      };
      link_transfer_pair: {
        Args: { p_transaction_id: string; p_counterpart_id: string };
        Returns: undefined;
      };
      unlink_transfer_pair: {
        Args: { p_transaction_id: string };
        Returns: undefined;
      };
      transaction_rule_preview: {
        Args: { p_transaction_id: string };
        Returns: TransactionRulePreviewRow[];
      };
      save_transaction_rule: {
        Args: {
          p_transaction_id: string;
          p_merchant_id: string | null;
          p_category_id: string | null;
          p_apply_to_existing?: boolean;
        };
        Returns: TransactionRuleApplyResultRow[];
      };
      soft_delete_account: {
        Args: { p_account_id: string };
        Returns: undefined;
      };
      soft_delete_transaction: {
        Args: { p_transaction_id: string };
        Returns: undefined;
      };
      set_reporting_timezone: {
        Args: { p_timezone: string };
        Returns: undefined;
      };
      get_family_members: {
        Args: Record<string, never>;
        Returns: FamilyMemberRow[];
      };
      create_family_invitation: {
        Args: { p_email: string; p_role?: 'member' };
        Returns: FamilyInvitationResult[];
      };
      revoke_family_invitation: {
        Args: { p_invitation_id: string };
        Returns: boolean;
      };
      rename_family: {
        Args: { p_name: string };
        Returns: HouseholdRow;
      };
      update_family_member_role: {
        Args: { p_user_id: string; p_role: HouseholdRole };
        Returns: Array<{ user_id: string; role: HouseholdRole }>;
      };
      accept_family_invitation: {
        Args: { p_token: string };
        Returns: Array<{ household_id: string; role: HouseholdRole }>;
      };
      get_family_accounts: {
        Args: Record<string, never>;
        Returns: FamilyAccountAttributionRow[];
      };
      family_enable_sharing: {
        Args: { p_mode: 'share_all' | 'choose_one_by_one' };
        Returns: number;
      };
      family_migration_preview: {
        Args: { p_token: string };
        Returns: FamilyMigrationPreview;
      };
      migrate_family_invitation: {
        Args: {
          p_token: string;
          p_account_visibility?: Json;
          p_duplicate_decisions?: Json;
        };
        Returns: Json;
      };
      family_departure_preview: {
        Args: { p_user_id?: string | null };
        Returns: FamilyDeparturePreview;
      };
      leave_family: {
        Args: { p_account_decisions?: Json };
        Returns: Json;
      };
      remove_family_member: {
        Args: { p_user_id: string; p_account_decisions?: Json };
        Returns: Json;
      };
      get_family_activity: {
        Args: { p_limit?: number };
        Returns: FamilyActivityRow[];
      };
      assign_transaction_review: {
        Args: { p_transaction_id: string; p_assignee_user_id: string | null };
        Returns: TransactionRow;
      };
      record_budget_contribution: {
        Args: {
          p_plan_id: string;
          p_amount_cents: number;
          p_note?: string | null;
        };
        Returns: BudgetContributionRow;
      };
      get_budget_contributions: {
        Args: { p_month: string };
        Returns: BudgetContributionRow[];
      };
    };
    Enums: {
      account_type: AccountType;
      valuation_source: ValuationSource;
      category_type: CategoryType;
      plaid_item_status: PlaidItemStatus;
    };
    CompositeTypes: Record<string, never>;
  };
};
