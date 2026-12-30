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

export type FamilyTransactionAttributionRow = {
  transaction_id: string;
  account_id: string;
  household_id: string;
  member_user_id: string | null;
  revision: string;
};

export type FamilyTransactionAttribution = Omit<FamilyTransactionAttributionRow, 'household_id' | 'revision'> & {
  revision: string | null;
  transaction_updated_at: string;
  account_updated_at: string;
  roster: string;
  members: { user_id: string; label: string; email: string | null }[];
  can_edit: boolean;
};

export type FamilyTransactionReviewRow = {
  transaction_id: string;
  account_id: string;
  household_id: string;
  reviewer_user_id: string | null;
  revision: string;
};

export type FamilyTransactionReviewAssignment = Omit<FamilyTransactionReviewRow, 'household_id' | 'revision'> & {
  revision: string | null;
  transaction_updated_at: string;
  account_updated_at: string;
  roster: string;
  members: { user_id: string; label: string }[];
  can_edit: boolean;
};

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

export type FamilySharingEvent = {
  id: string;
  account_id: string;
  recorded_at: string;
  visibility: AccountVisibility;
  other_members: number;
  current_visibility: AccountVisibility;
};

export type FamilySharingHistoryRow = {
  recording_started_at: string;
  events: FamilySharingEvent[];
  next_before_at: string | null;
  next_before_id: string | null;
};

export type FamilyExitBlocker = 'owner' | 'continuity' | 'accounts' | 'banks' | 'unverified' |
  'personal_records' | 'activity_records' | 'shared_work' | 'account_alerts' | 'delivery' | 'membership_change';

export type FamilyExitReview = {
  status: 'ready' | 'blocked';
  revision: string | null;
  blockers: FamilyExitBlocker[];
  currency: string;
  timezone: string;
  pending_alerts: number;
  device_registrations: number;
};

export type FamilySeparationReview = {
  active_accounts: number;
  hidden_accounts: number;
  removed_accounts: number;
  merged_accounts: number;
  family_accounts: number;
  bank_connections: number;
  unfinished_bank_work: number;
  private_goals: number;
  saved_reports: number;
  saved_searches: number | null;
  bill_schedules: number;
  tag_plans: number;
  receipt_records: number;
  unfinished_receipts: number;
  transfer_evidence: number;
  manual_activity_records: number;
  owned_transfer_entries: number;
  family_goals: number;
  published_reports: number;
  reports_shared_with_me: number;
  attributed_entries: number;
  assigned_reviews: number;
  pending_ledger_work: number;
  alerts_in_delivery: number;
  contribution_plans: number;
  reviewed_contribution_dates: number;
  investment_sales: number;
  irregular_funding_checks: number | null;
};

export type FamilyAccountImpactRow = {
  account_id: string;
  name: string;
  institution_name: string | null;
  mask: string | null;
  account_type: AccountType;
  subtype: string | null;
  currency: string;
  balance_cents: number;
  is_asset: boolean;
  is_hidden: boolean;
  visibility: AccountVisibility;
  updated_at: string;
  other_members: number;
  audience_key: string;
  posted_count: number;
  pending_count: number;
  hidden_count: number;
  split_count: number;
  balance_count: number;
  rule_count: number;
  holding_count: number;
  has_property: boolean;
};

// ---------------------------------------------------------------- row shapes

export type HouseholdRow = {
  id: string;
  initial_timezone_pending: boolean;
  default_currency: string;
  name: string;
  timezone: string;
  created_at: string;
};

export type HouseholdMemberRow = {
  household_id: string;
  user_id: string;
  role: HouseholdRole;
  created_at: string;
  membership_token: string;
};

export type FamilyMemberRow = {
  user_id: string;
  email: string;
  display_name: string | null;
  role: HouseholdRole;
  joined_at: string;
};

export type ReviewableFamilyMemberRow = FamilyMemberRow & { membership_token: string };

export type FamilyJoinBlocker =
  | 'financial_activity' | 'bank_connections' | 'transaction_settings' | 'budget_plans'
  | 'tag_plans' | 'orphan_tag_plans' | 'family_goals' | 'bill_plans' | 'retained_records'
  | 'open_invitations' | 'renamed_household' | 'custom_categories' | 'already_member'
  | 'different_environment' | 'current_membership' | 'membership_change';

export type FamilyInvitationReview = {
  source_household_id: string;
  target_name: string;
  invitation_role: 'member' | 'owner';
  status: 'ready' | 'blocked' | 'joined';
  blockers: FamilyJoinBlocker[];
  private_goal_count: number;
  private_report_count: number;
  private_savings_plan_count: number;
  private_search_count: number;
  searches_with_family_filters: number;
  orphan_tag_months: string[];
  revision: string | null;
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

export type ProfileRow = {
  id: string;
  household_id: string;
  display_name: string | null;
  currency: string;
  timezone: string;
  created_at: string;
  updated_at: string;
};

export type PlaidActivityReview = {
  id: string;
  item_id: string | null;
  account_name: string;
  description: string;
  kind: 'split_currency' | 'transfer_change' | 'transfer_removal';
  revision: string;
  state: 'pending' | 'approved' | 'applied' | 'restored';
  old_amount: number;
  old_currency: string;
  old_date: string;
  bank_amount: number;
  bank_currency: string;
  bank_date: string;
  allocations: { description: string; amount_cents: number; currency: string }[];
  applied_transaction_id: string | null;
  can_restore: boolean;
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

export type BankConnection = Omit<PlaidItemRow,
  'plaid_item_id' | 'transactions_cursor' | 'created_at' | 'updated_at'
> & { plaid_environment?: 'sandbox' | 'production' | null; initial_history_complete?: boolean | null };

export type ManualAccountRemovalReview = {
  revision: string;
  account_updated_at: string;
  posted_count: number;
  pending_count: number;
  hidden_count: number;
  linked_transfer_count: number;
  balance_point_count: number;
  holding_count: number;
  own_goal_count: number;
  own_bill_count: number;
  available_receipts: number;
  unfinished_receipts: number;
  receipt_transactions: { transaction_id: string; posted_on: string; description: string; receipt_count: number }[];
  retained_sales: number;
  affected_transfer_receipts: number;
  recovery_window_days?: number | null;
};

export type RecentManualAccountRemoval = {
  id: string;
  name: string;
  currency: string;
  removed_at: string;
  expires_at: string;
};

export type AccountMergeHistoryEntry = {
  source_id: string;
  source_name: string;
  currency: string;
  merged_at: string;
  retained_archived_entries: number;
  retained_balance_dates: number;
  kept_account_id: string | null;
  kept_account_name: string | null;
  kept_account_status: 'active' | 'hidden' | 'archived' | 'unavailable';
};

export type ManualAccountRecoveryReview = RecentManualAccountRemoval & {
  account_revision: string;
  posted_count: number;
  pending_count: number;
  hidden_count: number;
  split_count: number;
  balance_point_count: number;
  account_was_hidden: boolean;
  included_in_net_worth: boolean;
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

export type HoldingAssetClass = 'stock' | 'fund' | 'bond' | 'cash' | 'crypto' | 'other';

export type InvestmentHoldingRow = {
  id: string;
  account_id: string;
  create_request_id: string;
  name: string;
  ticker: string | null;
  asset_class: HoldingAssetClass;
  currency: string;
  quantity_micros: number;
  unit_price_micros: number;
  price_as_of: string;
  cost_basis_cents: number | null;
  created_at: string;
  updated_at: string;
};

export type InvestmentHoldingPriceRow = {
  id: string;
  holding_id: string;
  price_as_of: string;
  currency: string;
  unit_price_micros: number;
  quantity_micros: number | null;
  created_at: string;
  updated_at: string;
};

export type InvestmentOpenLot = {
  id: string;
  purchased_on: string;
  quantity_micros: number;
  purchase_cost_cents: number;
  fees_cents: number;
};

export type InvestmentOpenLotPosition = Pick<InvestmentHoldingRow,
  'name' | 'ticker' | 'asset_class' | 'currency' | 'quantity_micros' | 'cost_basis_cents'>;

export type InvestmentOpenLotJournalRow = {
  holding_id: string;
  owner_user_id: string;
  revision: number;
  reviewed_position: InvestmentOpenLotPosition | null;
  lots: InvestmentOpenLot[];
};

export type InvestmentCashFlowRow = {
  id: string;
  account_id: string;
  create_request_id: string;
  flow_date: string;
  direction: 'deposit' | 'withdrawal';
  currency: string;
  amount_cents: number;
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
  investment_currency: string | null;
  balance_currency: string | null;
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
  account_id: string | null;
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
  /** True when the user changed Plaid's posted date in Mintea. */
  date_overridden: boolean;
  /** True when the user changed Plaid's amount in Mintea. */
  amount_overridden: boolean;
  /** True when the user chose or cleared a category. */
  category_overridden: boolean;
  /** True when the user explicitly marked the transaction reviewed or needing review. */
  review_overridden: boolean;
  /** True when a user or rule chose the canonical merchant. */
  merchant_overridden: boolean;
  /** Soft-removal tombstone; prevents Plaid sync from resurrecting the row. */
  deleted_at: string | null;
  parent_id: string | null;
  has_splits: boolean;
  split_position?: number | null;
  /** Bank-generated reconciliation entry for a changed split total. */
  plaid_split_adjustment: boolean;
  transfer_pair_id: string | null;
  /** The import source identified this entry as a transfer. */
  source_transfer: boolean;
  plaid_category: Json | null;
  created_at: string;
  updated_at: string;
};

export type TransactionTagRow = {
  household_id: string;
  transaction_id: string;
  tag_id: string;
};

export type ReceiptContentType = 'image/jpeg' | 'image/png' | 'application/pdf';

export type TransactionReceiptRow = {
  id: string;
  transaction_id: string;
  household_id: string;
  owner_user_id: string;
  content_type: ReceiptContentType;
  size_bytes: number;
  state: 'uploading' | 'available' | 'deleting';
  created_at: string;
  description: string | null;
};

export type TransactionRuleRow = {
  id: string;
  household_id: string;
  account_id: string | null;
  name: string;
  match_description: string;
  match_description_normalized: string;
  match_direction: 'any' | 'outflow' | 'inflow';
  match_min_cents: number | null;
  match_max_cents: number | null;
  match_currency: string | null;
  merchant_id: string | null;
  category_id: string | null;
  tag_id: string | null;
  flag_for_review: boolean;
  enabled: boolean;
  historical_application_count: number;
  last_applied_at: string | null;
  manual_account_only: boolean;
  created_at: string;
  updated_at: string;
};

export type TransactionRuleTagSource = {
  source_revision: string;
  household_id: string;
  account_name: string;
  bank_description: string;
  rule_id: string | null;
};

export type TransactionRulePreviewRow = {
  match_description: string;
  matched_transaction_count: number;
  existing_rule_id: string | null;
  existing_rule_enabled: boolean | null;
};

export type TransactionRuleHistoryPreviewRow = {
  account_name: string;
  updated_at: string;
  matched_transaction_count: number;
};

export type TransactionRuleHistoryReviewRow = {
  review_id: string | null;
  account_name: string;
  matched_transaction_count: number;
  over_limit: boolean;
  expires_at: string | null;
  samples: {
    id: string; date: string; description: string; amount_cents: number; currency: string;
    merchant_name: string | null; category_name: string | null; tag_to_add: string | null;
    merchant_to_set: string | null; category_to_set: string | null; flag_for_review: boolean;
  }[];
};

export type TransactionRuleSuggestion = {
  account_name: string;
  transaction_id: string;
  bank_description: string;
  observed_count: number;
  merchant_name: string;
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
  rentcast_consent_at: string | null;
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
  assets_cents: number | null;
  liabilities_cents: number | null;
  net_cents: number | null;
};

export type FinancialChartPointRow = {
  day: string;
  assets_cents: number | null;
  liabilities_cents: number | null;
  cash_cents: number | null;
  net_cents: number | null;
  cash_flow_cents: number;
};

export type BalanceChartCoverage = {
  eligibleAccounts: number;
  coveredAccounts: number;
  recordedAccounts: number;
  lastRecordedDate: string | null;
  unverifiedAccounts?: number;
};

export type AccountMergePreviewRow = {
  source_transaction_count: number;
  overlapping_transaction_count: number;
  transaction_count_to_move: number;
  source_balance_count: number;
  balance_dates_to_copy: number;
  source_item_will_be_empty: boolean;
};

export type AccountMergeReview = AccountMergePreviewRow & {
  revision: string;
  verified_balance_matches: number;
  verified_balance_match_dates: string[];
  verified_balance_conflicts: number;
  verified_balance_conflict_dates: string[];
  receipts_to_move: number;
  transfers_to_unlink: number;
  source_rules: number;
  source_bills: number;
  source_savings_links: number;
  source_alerts: number;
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

export type ReviewedTransferCandidateRow = TransferCandidateRow & {
  updated_at: string;
  source_updated_at: string;
};

export type SavedReportRow = {
  id: string;
  owner_user_id: string;
  household_id: string;
  name: string;
  settings: Json;
  created_at: string;
  updated_at: string;
};

export type SavingsContributionRow = {
  id: string;
  goal_id: string;
  amount_cents: number;
  created_at: string;
};

export type SavingsContributionActivityRow = SavingsContributionRow & {
  reversed_at: string | null;
  can_reverse: boolean;
};

export type InvestmentSaleLotAllocation = {
  lot_id: string;
  quantity_micros: number;
  purchase_cost_cents: number;
  fees_cents: number;
};

export type InvestmentSaleLotReceipt = {
  holding_id: string;
  holding_name: string;
  holding_ticker: string | null;
  trade_date: string;
  security_name: string;
  ticker: string | null;
  currency: string;
  quantity_micros: string;
  statement_basis_cents: string | null;
  selected_basis_cents: string;
  open_quantity_before_micros: string;
  open_quantity_after_micros: string;
  open_basis_before_cents: string;
  open_basis_after_cents: string;
  status: 'applied' | 'undone' | 'released';
  applied_at: string;
  closed_at: string | null;
  allocations: {
    lot_id: string;
    purchased_on: string;
    original_quantity_micros: string;
    original_purchase_cost_cents: string;
    original_fees_cents: string;
    sold_quantity_micros: string;
    sold_purchase_cost_cents: string;
    sold_fees_cents: string;
  }[];
  request: {
    holding_updated_at: string;
    journal_revision: number;
    account_updated_at: string;
    selection: InvestmentSaleLotAllocation[];
  };
  applied_journal_revision: number;
};

export type InvestmentDisposalRow = {
  id: string;
  account_id: string;
  owner_user_id: string;
  account_name: string;
  currency: string;
  trade_date: string;
  security_name: string;
  ticker: string | null;
  quantity_micros: number;
  gross_proceeds_cents: number;
  selling_fees_cents: number;
  cost_basis_cents: number | null;
  revision: number;
  voided_at: string | null;
  created_at: string;
  updated_at: string;
  lot_reconciliation: InvestmentSaleLotReceipt | null;
};

export type SavingsContributionCadence = 'weekly' | 'biweekly' | 'monthly';

export type AutomatedSavingsProvider = 'simulator' | 'dwolla-sandbox';
export type AutomatedSavingsAction = 'pause' | 'resume' | 'revoke';
export type AutomatedSavingsRuleStatus = 'active' | 'paused' | 'revoked' | 'completed';
export type AutomatedSavingsRuleReason = 'owner' | 'prerequisites' | 'ended' | 'cap';
export type AutomatedSavingsSchedule = {
  provider: AutomatedSavingsProvider;
  amountCents: number;
  reserveCents: number;
  capCents: number;
  cadence: SavingsContributionCadence;
  startOn: string;
  endOn: string;
  timezone: string;
};
export type AutomatedSavingsSetup = {
  provider: AutomatedSavingsProvider;
  today: string;
  timezone: string;
  destination: string;
  sources: { id: string; name: string }[];
};
export type AutomatedSavingsReview = AutomatedSavingsSchedule & {
  id: string;
  expiresAt: string;
  sourceName: string;
  destinationName: string;
  scheduledDates: string[];
  termsVersion: number;
  maxTransfers: number;
  maxScheduledCents: number;
};
export type AutomatedSavingsRule = AutomatedSavingsSchedule & {
  id: string;
  revision: number;
  status: AutomatedSavingsRuleStatus;
  ready: boolean;
  reason: AutomatedSavingsRuleReason | null;
  acceptedAt: string;
  nextOn: string | null;
  committedCents: number;
  sourceName: string | null;
  destinationName: string | null;
};
export type AutomatedSavingsOccurrence = {
  id: string;
  ruleId: string;
  date: string;
  amountCents: number;
  provider: AutomatedSavingsProvider;
  status: 'scheduled' | 'submitting' | 'pending' | 'unknown' | 'settled' | 'failed' | 'returned' | 'skipped';
  requiresReview: boolean;
  reason: 'missed-date' | 'inactive' | 'prerequisites' | 'unverified-balance' | 'reserve' |
    'another-transfer' | 'cap' | 'provider' | null;
};
export type UnresolvedAutomatedSavingsTransfer = Pick<AutomatedSavingsOccurrence, 'date' | 'amountCents' | 'requiresReview'> & {
  status: 'submitting' | 'pending' | 'unknown';
  sourceName: string | null;
};
export type AutomatedSavingsSnapshot = {
  setup: AutomatedSavingsSetup | null;
  rule: AutomatedSavingsRule | null;
  eligibleSavingsNames: string[];
  unresolvedTransfer?: UnresolvedAutomatedSavingsTransfer | null;
  history: AutomatedSavingsOccurrence[];
  events: {
    action: 'activated' | 'paused' | 'resumed' | 'revoked' | 'completed';
    reason: AutomatedSavingsRuleReason | null;
    at: string;
  }[];
};

export type SavingsContributionPlanRow = {
  goal_id: string;
  id: string;
  cadence: SavingsContributionCadence;
  amount_cents: number;
  first_due_on: string;
  next_due_on: string | null;
};

export type SavingsContributionPlanEntryRow = {
  goal_id: string;
  plan_id: string;
  due_on: string;
  amount_cents: number;
  contribution_id: string | null;
  resolved_at: string;
};

type SavingsContributionPlanStatusRow = {
  id: string | null;
  cadence: SavingsContributionCadence | null;
  amount_cents: number | null;
  first_due_on: string | null;
  next_due_on: string | null;
  reporting_date: string;
  last_resolved_on: string | null;
  due_count: number;
  recorded_count: number;
  linked: boolean;
};

export type SavingsTransferCandidateRow = {
  incoming_id: string;
  outgoing_id: string;
  source_name: string;
  incoming_updated_at: string;
  outgoing_updated_at: string;
  posted_on: string;
  amount_cents: number;
};

export type SavingsTransferReceiptRow = {
  id: string;
  posted_on: string;
  amount_cents: number;
  status: 'verified' | 'unlinked' | 'account-unavailable' | 'transfer-changed';
};

export type FamilySavingsGoalSummary = {
  id: string;
  name: string;
  target_cents: number;
  saved_cents: number;
  mine: boolean;
  participants: string[];
  revision: string;
};

export type FamilySavingsActivityRow = {
  id: string;
  amount_cents: number;
  recorded_on: string;
  contributor: string;
  mine: boolean;
};

export type SavingsGoalRow = {
  id: string;
  owner_user_id: string;
  household_id: string;
  create_request_id: string;
  name: string;
  target_cents: number;
  saved_cents: number;
  monthly_cents: number;
  target_date: string | null;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type SavingsGoalFundingRow = {
  goal_id: string;
  account_id: string | null;
  account_name: string | null;
  funding_status: 'available' | 'account-unavailable' | 'balance-unavailable';
  allocated_cents: number | null;
  observed_on: string | null;
  balance_basis: 'recorded' | 'cash-available' | null;
};

export type SavingsFundingAccountRow = {
  account_id: string;
  account_name: string;
  is_shared: boolean;
  assigned_goal_id: string | null;
};

export type BudgetMonthCapRow = {
  household_id: string;
  month: string;
  cap_cents: number;
  created_at: string;
  updated_at: string;
};

export type BudgetTagPlanRow = {
  id: string;
  household_id: string;
  owner_user_id: string;
  tag_id: string | null;
  month: string;
  cap_cents: number;
  revision: number;
  created_at: string;
  updated_at: string;
};

export type BillPlanRow = {
  id: string;
  household_id: string;
  user_id: string;
  account_id: string | null;
  name: string;
  amount_cents: number;
  currency: string;
  cadence: 'once' | 'weekly' | 'biweekly' | 'monthly' | 'quarterly' | 'annual';
  anchor_date: string;
  month_anchor_day: number | null;
  state: 'tracked' | 'hidden' | 'dismissed';
  classification: 'bill' | 'subscription';
  review_renewal: boolean;
  reviewed_renewal_date: string | null;
  cancellation_effective_date: string | null;
  cancellation_payee_key: string | null;
  final_charge_on_or_after: string | null;
  subscription_price_history: { before: string; amount_cents: number }[];
  source_payment_id: string | null;
  evidence_ids: string[];
  card_account_id: string | null;
  statement_date: string | null;
  statement_amount_cents: number | null;
  statement_minimum_cents: number | null;
  statement_planned_cents: number | null;
  created_at: string;
  updated_at: string;
};

export type CardStatementPayment = {
  bill_id: string;
  plan_revision: string;
  occurrence_revision: string | null;
  payment_id: string;
  payment_date: string;
};

export type ReviewedBillPaymentMatch = {
  bill_id: string;
  nominal_date: string;
  payment_id: string;
  payment_date: string;
  amount_cents: number;
  plan_revision: string;
  occurrence_revision: string | null;
  payment_revision: string;
  review_token: string;
  payment_description: string;
};

export type SubscriptionRateReview = {
  id: string;
  bill_id: string;
  plan_revision: string;
  baseline_cents: number;
  confirmed_cents: number;
  first_charge_on: string;
  currency: string;
  cadence: Exclude<BillPlanRow['cadence'], 'once'>;
  comparable: boolean;
  revision: number;
  current: boolean;
  evidence_needs_review: boolean;
  payment_id: string | null;
  payment_date: string | null;
  payment_cents: number | null;
  payment_revision?: string | null;
};

export type SubscriptionRatePayment = {
  payment_id: string;
  payment_revision: string;
  payment_date: string;
  payment_cents: number;
  description: string;
};

export type BillOccurrenceRow = {
  bill_id: string;
  nominal_date: string;
  moved_date: string | null;
  status: 'expected' | 'paid' | 'skipped';
  ignored_payment_ids: string[];
  updated_at: string;
};

export type FamilyBillSchedule = {
  name: string;
  amount_cents: number;
  currency: string;
  cadence: BillPlanRow['cadence'];
};

export type FamilyBillShareOption = FamilyBillSchedule & { id: string; next_due_on: string };
export type FamilyBillShare = FamilyBillSchedule & {
  id: string;
  mine: boolean;
  plan_id: string | null;
  next_due_on: string | null;
  owner_name: string | null;
  recipient_count: number | null;
  status: 'shared' | 'needs-review' | 'no-recipients';
};
export type FamilyBillSharePreviewRow = Omit<FamilyBillShareOption, 'id'> & { revision: string; recipients: Json };

export type BudgetCategoryPlanRow = {
  id: string;
  household_id: string;
  category_id: string;
  /** ISO first day of the month, YYYY-MM-01. */
  month: string;
  planned_cents: number;
  carry_forward_cents: number;
  bucket_type: 'fixed' | 'flexible';
  created_at: string;
  updated_at: string;
};

export type BudgetIrregularCadence = 'quarterly' | 'half-yearly' | 'annual';

export type BudgetIrregularTargetRow = {
  id: string;
  household_id: string;
  category_id: string;
  start_month: string;
  due_month: string;
  due_date: string | null;
  target_cents: number;
  opening_cents: number;
  series_id: string | null;
  repeat_cadence: BudgetIrregularCadence | null;
  cycle_number: number | null;
  created_at: string;
  updated_at: string;
};

export type BudgetIrregularFundingKind = 'check' | 'correction';

export type BudgetIrregularFundingRow = {
  id: string;
  owner_user_id: string;
  household_id: string;
  target_id: string;
  target_label: string;
  target_cents: number;
  target_due_on: string;
  target_revision: string;
  position: number;
  previous_entry_id: string | null;
  request_id: string;
  recorded_on: string;
  balance_cents: number;
  kind: BudgetIrregularFundingKind;
  created_at: string;
};

export type NotificationStateRow = {
  id: string;
  household_id: string;
  user_id: string;
  notification_key: string;
  notification_id: string | null;
  read_at: string | null;
  connection_read_severity: 'warning' | 'critical' | null;
  dismissed_until: string | null;
  dismissed_at: string | null;
  created_at: string;
  updated_at: string;
};

export type NotificationRow = {
  id: string;
  household_id: string;
  recipient_user_id: string;
  notification_key: string;
  notification_class: 'condition' | 'event';
  notification_kind: string;
  severity: 'critical' | 'warning' | 'info' | 'success';
  icon: string;
  title: string;
  message: string;
  action_label: string;
  href: string;
  payload: Json;
  weekly_review_week: string | null;
  version: number;
  occurred_at: string;
  resolved_at: string | null;
  created_at: string;
  updated_at: string;
};

export type NotificationDeliveryRow = {
  id: string;
  notification_id: string;
  recipient_user_id: string;
  channel: 'email';
  status: 'pending' | 'sending' | 'sent' | 'failed' | 'suppressed';
  notification_version: number;
  idempotency_key: string;
  provider_id: string | null;
  attempts: number;
  available_at: string;
  sent_at: string | null;
  weekly_first_handoff_at: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type AccountAlertRuleRow = {
  account_id: string;
  user_id: string;
  currency: string;
  low_balance_cents: number | null;
  large_transaction_cents: number | null;
};

export type CurrentAccountAlert = {
  kind: 'low-balance' | 'large-transaction';
  source_id: string;
};

export type CurrentAccountAlertDetail = CurrentAccountAlert & {
  account_name: string;
  amount_cents: number;
  threshold_cents: number;
  currency: string;
  observed_on: string | null;
};

export type NotificationPreferenceRow = {
  user_id: string;
  notification_kind: string;
  email_enabled: boolean;
  email_choice_version: string | null;
  in_app_enabled: boolean;
  quiet_hours_start: string | null;
  quiet_hours_end: string | null;
  timezone: string;
  created_at: string;
  updated_at: string;
};

// ------------------------------------------------------------------ database

export type Database = {
  public: {
    Tables: {
      households: TableDef<
        HouseholdRow,
        'id' | 'name' | 'timezone' | 'default_currency' | 'created_at' | 'initial_timezone_pending'
      >;
      household_members: TableDef<HouseholdMemberRow, 'role' | 'created_at' | 'membership_token'>;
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
      investment_holdings: TableDef<InvestmentHoldingRow, 'id' | 'currency' | Timestamps>;
      investment_holding_prices: TableDef<InvestmentHoldingPriceRow, 'id' | 'quantity_micros' | Timestamps>;
      investment_open_lot_journals: TableDef<InvestmentOpenLotJournalRow, never>;
      investment_cash_flows: TableDef<InvestmentCashFlowRow, 'id' | Timestamps>;
      account_balances: TableDef<AccountBalanceRow, 'id' | 'created_at' | 'investment_currency' | 'balance_currency'>;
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
        'id' | 'account_id' | 'logo_url' | 'default_category_id' | 'created_at'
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
        | 'date_overridden'
        | 'amount_overridden'
        | 'category_overridden'
        | 'review_overridden'
        | 'merchant_overridden'
        | 'source_transfer'
        | 'deleted_at'
        | 'parent_id'
        | 'has_splits'
        | 'plaid_split_adjustment'
        | 'transfer_pair_id'
        | 'plaid_category'
        | Timestamps
      >;
      transaction_tags: TableDef<TransactionTagRow>;
      family_transaction_attributions: TableDef<FamilyTransactionAttributionRow, 'member_user_id' | 'revision'>;
      family_transaction_review_assignments: TableDef<FamilyTransactionReviewRow, 'reviewer_user_id' | 'revision'>;
      transaction_receipts: TableDef<TransactionReceiptRow & {
        legacy_primary: boolean; upload_request_id: string | null;
      }, 'id' | 'state' | 'created_at' | 'description' | 'legacy_primary' | 'upload_request_id'>;
      transaction_rules: TableDef<
        TransactionRuleRow,
        | 'id'
        | 'enabled'
        | 'match_direction'
        | 'match_min_cents'
        | 'match_max_cents'
        | 'match_currency'
        | 'tag_id'
        | 'flag_for_review'
        | 'historical_application_count'
        | 'last_applied_at'
        | 'manual_account_only'
        | Timestamps
      >;
      saved_reports: TableDef<SavedReportRow, 'id' | Timestamps>;
      savings_goals: TableDef<SavingsGoalRow, 'id' | 'revision' | Timestamps>;
      investment_disposals: TableDef<InvestmentDisposalRow, 'revision' | 'voided_at' | 'lot_reconciliation' | Timestamps>;
      savings_contribution_plans: TableDef<SavingsContributionPlanRow, 'id' | 'next_due_on'>;
      savings_contribution_plan_entries: TableDef<SavingsContributionPlanEntryRow, 'contribution_id' | 'resolved_at'>;
      recurring_bill_plans: TableDef<
        BillPlanRow,
        'id' | 'state' | 'account_id' | 'source_payment_id' | 'evidence_ids' | 'month_anchor_day'
        | 'classification' | 'review_renewal' | 'reviewed_renewal_date' | 'cancellation_effective_date' | 'cancellation_payee_key'
        | 'subscription_price_history' | 'final_charge_on_or_after'
        | 'card_account_id' | 'statement_date' | 'statement_amount_cents' | 'statement_minimum_cents' | 'statement_planned_cents' | Timestamps
      >;
      recurring_bill_occurrences: TableDef<BillOccurrenceRow, 'moved_date' | 'updated_at' | 'status' | 'ignored_payment_ids'>;
      budget_category_plans: TableDef<
        BudgetCategoryPlanRow,
        'id' | 'carry_forward_cents' | 'bucket_type' | 'created_at' | 'updated_at'
      >;
      budget_irregular_targets: TableDef<BudgetIrregularTargetRow, 'id' | 'opening_cents' | 'due_date' | 'series_id' | 'repeat_cadence' | 'cycle_number' | Timestamps>;
      budget_irregular_funding_checks: TableDef<BudgetIrregularFundingRow, 'id' | 'created_at'>;
      budget_month_caps: TableDef<BudgetMonthCapRow, Timestamps>;
      budget_tag_plans: TableDef<BudgetTagPlanRow, 'id' | 'tag_id' | 'revision' | Timestamps>;
      notification_states: TableDef<
        NotificationStateRow,
        'id' | 'notification_id' | 'connection_read_severity' | 'dismissed_at' | 'created_at' | 'updated_at'
      >;
      notifications: TableDef<
        NotificationRow,
        'id' | 'version' | 'payload' | 'weekly_review_week' | 'occurred_at' | 'resolved_at' | 'created_at' | 'updated_at'
      >;
      notification_deliveries: TableDef<
        NotificationDeliveryRow,
        | 'id'
        | 'status'
        | 'notification_version'
        | 'provider_id'
        | 'attempts'
        | 'available_at'
        | 'sent_at'
        | 'weekly_first_handoff_at'
        | 'last_error'
        | 'created_at'
        | 'updated_at'
      >;
      notification_preferences: TableDef<
        NotificationPreferenceRow,
        | 'created_at'
        | 'updated_at'
        | 'email_enabled'
        | 'email_choice_version'
        | 'in_app_enabled'
        | 'quiet_hours_start'
        | 'quiet_hours_end'
        | 'timezone'
      >;
      account_alert_rules: TableDef<AccountAlertRuleRow, 'low_balance_cents' | 'large_transaction_cents'>;
      notification_email_suppressions: TableDef<
        { email: string; reason: string; source: string; created_at: string },
        'source' | 'created_at'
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
        | 'rentcast_consent_at'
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
      read_mintea_declaration: {
        Args: Record<string, never>;
        Returns: 'US' | 'CA-excluding-QC' | 'withdrawn' | 'none';
      };
      withdraw_mintea_declaration: {
        Args: Record<string, never>;
        Returns: undefined;
      };
      assisted_bill_staff_access: {
        Args: Record<string, never>;
        Returns: boolean;
      };
      assisted_bill_staff_prepare_contact: {
        Args: { p_case_id: string; p_revision: number; p_reference: string };
        Returns: Json;
      };
      assisted_bill_staff_shift: {
        Args: { p_on_duty: boolean };
        Returns: string | null;
      };
      assisted_bill_staff_queue: {
        Args: Record<string, never>;
        Returns: Json;
      };
      assisted_bill_staff_published: {
        Args: { p_case_id: string; p_revision: number; p_request_id: string; p_action: string; p_result: Json };
        Returns: boolean;
      };
      assisted_bill_staff_case: {
        Args: { p_case_id: string; p_revision: number; p_request_id: string; p_action: string; p_result?: Json };
        Returns: string;
      };
      assisted_bill_intake_state: {
        Args: { p_bill_id: string; p_plan_revision: string; p_kind: string };
        Returns: Json;
      };
      assisted_bill_request: {
        Args: { p_case_id: string };
        Returns: Json;
      };
      assisted_bill_options: {
        Args: { p_bill_id: string; p_plan_revision: string; p_kind: string };
        Returns: Json;
      };
      assisted_bill_submit: {
        Args: { p_case_id: string; p_bill_id: string; p_plan_revision: string; p_kind: string; p_provider: Json; p_consent_version: number };
        Returns: string;
      };
      assisted_bill_history: {
        Args: { p_before_id?: string | null };
        Returns: Json;
      };
      assisted_bill_resolve: {
        Args: { p_case_id: string; p_revision: number; p_request_id: string; p_action: string; p_confirmation_date?: string | null };
        Returns: string;
      };
      assisted_bill_resolve_local: {
        Args: { p_case_id: string; p_revision: number; p_request_id: string; p_action: string; p_confirmation_date: string | null; p_time_zone: string };
        Returns: string;
      };
      read_credit_journal: { Args: { p_viewer: string }; Returns: Json };
      save_credit_entry: {
        Args: { p_viewer: string; p_bureau: string; p_model: string; p_score: number; p_as_of: string;
          p_id: string | null; p_revision: number | null };
        Returns: string;
      };
      remove_credit_entry: { Args: { p_viewer: string; p_id: string; p_revision: number }; Returns: undefined };
      set_credit_review: {
        Args: { p_viewer: string; p_bureau: string; p_expected: string | null; p_reviewed: boolean };
        Returns: undefined;
      };
      set_credit_review_date: {
        Args: { p_viewer: string; p_bureau: string; p_reviewed_on: string | null; p_expected_revision: number };
        Returns: undefined;
      };
      read_reference_rates: {
        Args: { p_as_of: string };
        Returns: { published_on: string; source: string; base_currency: string; rates: Json }[];
      };
      read_historical_currency_balances: {
        Args: { p_viewer_id: string; p_household_id: string; p_start: string; p_end: string };
        Returns: Json;
      };
      save_budget_tag_plan: {
        Args: { p_household_id: string; p_tag_id: string; p_month: string; p_cap_cents: number;
          p_expected_id: string | null; p_expected_revision: number | null };
        Returns: BudgetTagPlanRow;
      };
      remove_budget_tag_plan: {
        Args: { p_household_id: string; p_id: string; p_expected_revision: number };
        Returns: undefined;
      };
      save_investment_holding_price: {
        Args: {
          p_holding_id: string;
          p_price_as_of: string;
          p_unit_price_micros: number;
          p_quantity_micros?: number;
          p_expected_updated_at?: string;
        };
        Returns: InvestmentHoldingPriceRow[];
      };
      import_investment_holdings: {
        Args: { p_account_id: string; p_currency: string; p_rows: Json; p_revision?: string; p_request_id?: string };
        Returns: Json;
      };
      save_investment_open_lots: {
        Args: { p_household_id: string; p_holding_id: string; p_expected_holding_updated_at: string; p_expected_revision: number; p_lots: Json };
        Returns: InvestmentOpenLotJournalRow[];
      };
      read_plaid_activity_reviews: {
        Args: Record<string, never>;
        Returns: PlaidActivityReview[];
      };
      read_plaid_activity_review_page: {
        Args: { p_after_id: string | null; p_limit: number };
        Returns: (PlaidActivityReview & { created_at: string })[];
      };
      read_archive_receipt_metadata: {
        Args: { p_household_id: string; p_after_id: string | null; p_limit: number };
        Returns: Pick<TransactionReceiptRow, 'id' | 'transaction_id' | 'content_type' | 'size_bytes' | 'description' | 'created_at'>[];
      };
      set_plaid_activity_review_approval: {
        Args: { p_review_id: string; p_expected_revision: string; p_approve: boolean };
        Returns: undefined;
      };
      restore_plaid_activity_allocations: {
        Args: { p_review_id: string; p_expected_revision: string };
        Returns: undefined;
      };
      get_plaid_disconnect_progress: {
        Args: Record<string, never>;
        Returns: { item_id: string; mode: 'keep' | 'remove' }[];
      };
      get_visible_bank_connections: {
        Args: Record<string, never>;
        Returns: BankConnection[];
      };
      get_visible_bank_connections_with_environment: {
        Args: Record<string, never>;
        Returns: BankConnection[];
      };
      get_visible_bank_connections_with_history: {
        Args: Record<string, never>;
        Returns: BankConnection[];
      };
      read_my_family_sharing_history: {
        Args: { p_household_id: string; p_before_at?: string; p_before_id?: string };
        Returns: FamilySharingHistoryRow[];
      };
      preview_family_exit: {
        Args: { p_household_id: string };
        Returns: FamilyExitReview[];
      };
      commit_family_exit: {
        Args: { p_household_id: string; p_revision: string };
        Returns: { household_id: string }[];
      };
      read_family_separation_review: {
        Args: { p_household_id: string };
        Returns: FamilySeparationReview[];
      };
      preview_family_account_visibility: {
        Args: { p_household_id: string; p_account_ids: string[] };
        Returns: FamilyAccountImpactRow[];
      };
      apply_family_account_visibility: {
        Args: { p_household_id: string; p_audience_key: string; p_changes: Json };
        Returns: { account_id: string; visibility: AccountVisibility; updated_at: string }[];
      };
      current_account_alerts: { Args: Record<string, never>; Returns: CurrentAccountAlert[] };
      current_account_alert_details: { Args: Record<string, never>; Returns: CurrentAccountAlertDetail[] };
      reserve_native_push_device: {
        Args: { p_id: string; p_installation_id: string; p_project_id: string; p_proof: string };
        Returns: boolean;
      };
      activate_native_push_device: { Args: { p_id: string; p_token: string }; Returns: boolean };
      renew_native_push_device: { Args: { p_id: string }; Returns: boolean };
      open_native_push_delivery: {
        Args: { p_id: string; p_device_id: string };
        Returns: 'alerts' | 'review' | null;
      };
      acknowledge_weekly_review: {
        Args: { p_user_id: string; p_household_id: string; p_report_day: string; p_timezone: string };
        Returns: boolean;
      };
      mark_connection_notification_read: {
        Args: { p_user_id: string; p_household_id: string; p_key: string; p_severity: 'warning' | 'critical' };
        Returns: NotificationStateRow;
      };
      set_weekly_review_preference: {
        Args: { p_in_app_enabled: boolean | null; p_email_enabled: boolean | null };
        Returns: undefined;
      };
      set_alert_email_preference: {
        Args: { p_user_id: string; p_household_id: string; p_kind: string | null; p_enabled: boolean; p_expected: string | null };
        Returns: undefined;
      };
      read_optional_email_consent_offer: {
        Args: Record<string, never>;
        Returns: Json;
      };
      consent_optional_notification_email: {
        Args: { p_user_id: string; p_household_id: string; p_kind: string; p_expected: string | null;
          p_disclosure: string; p_review_id: string; p_expected_email: string };
        Returns: undefined;
      };
      set_alert_quiet_hours: {
        Args: {
          p_user_id: string;
          p_household_id: string;
          p_timezone: string;
          p_start: string | null;
          p_end: string | null;
          p_expected: Json;
        };
        Returns: undefined;
      };
      refresh_my_weekly_review_notification: {
        Args: Record<string, never>;
        Returns: undefined;
      };
      confirm_bill_reminder_candidates: {
        Args: { p_candidates: Json };
        Returns: { plan_id: string; nominal_date: string; due_date: string }[];
      };
      delete_category_group: {
        Args: { p_group_id: string; p_move_to_group_id?: string | null };
        Returns: number;
      };
      delete_category_with_reassignment: {
        Args: { p_category_id: string; p_expected_updated_at: string; p_reassign_to: string | null };
        Returns: undefined;
      };
      update_reviewed_category_group: {
        Args: { p_group_id: string; p_expected_name: string; p_expected_type: CategoryType; p_name: string; p_type: CategoryType };
        Returns: CategoryGroupRow[];
      };
      delete_reviewed_category_group: {
        Args: { p_group_id: string; p_move_to_group_id: string | null; p_expected_name: string; p_expected_type: CategoryType; p_expected_count: number };
        Returns: number;
      };
      reorder_category_groups: {
        Args: { p_group_ids: string[] };
        Returns: number;
      };
      save_reviewed_bill_occurrence: {
        Args: {
          p_bill_id: string;
          p_plan_revision: string;
          p_nominal_date: string;
          p_occurrence_revision: string | null;
          p_status: BillOccurrenceRow['status'];
          p_moved_date: string | null;
          p_ignored_payment_ids: string[];
        };
        Returns: boolean;
      };
      adopt_manual_subscription_price: {
        Args: {
          p_household_id: string;
          p_bill_id: string;
          p_plan_revision: string;
          p_nominal_date: string;
          p_due_date: string;
          p_reporting_date: string;
          p_payment_id: string;
          p_payment_date: string;
          p_amount_cents: number;
        };
        Returns: boolean;
      };
      list_family_bill_share_options: {
        Args: { p_household_id: string };
        Returns: FamilyBillShareOption[];
      };
      preview_family_bill_share: {
        Args: { p_household_id: string; p_plan_id: string };
        Returns: FamilyBillSharePreviewRow[];
      };
      publish_family_bill_share: {
        Args: { p_household_id: string; p_plan_id: string; p_revision: string; p_recipients: Json };
        Returns: string;
      };
      list_family_bill_shares: {
        Args: { p_household_id: string };
        Returns: FamilyBillShare[];
      };
      withdraw_family_bill_share: {
        Args: { p_household_id: string; p_share_id: string };
        Returns: boolean;
      };
      dismiss_family_bill_share: {
        Args: { p_household_id: string; p_share_id: string };
        Returns: boolean;
      };
      save_reviewed_card_statement: {
        Args: { p_household_id: string; p_card_id: string; p_payment_id: string; p_currency: string;
          p_statement_date: string; p_due_date: string; p_statement_cents: number; p_minimum_cents: number;
          p_planned_cents: number | null; p_plan_id: string | null; p_plan_revision: string | null };
        Returns: string;
      };
      save_reviewed_final_bill_charge: {
        Args: { p_household_id: string; p_request_id: string; p_subscription_id: string; p_plan_revision: string;
          p_cancellation_date: string; p_name: string; p_amount_cents: number; p_currency: string;
          p_due_date: string; p_account_id: string | null };
        Returns: string;
      };
      check_reviewed_final_bill_charge_request: {
        Args: { p_household_id: string; p_request_id: string };
        Returns: 'saved' | 'missing' | 'deleted';
      };
      read_reviewed_final_bill_charge: {
        Args: { p_household_id: string; p_subscription_id: string; p_plan_revision: string; p_cancellation_date: string };
        Returns: string | null;
      };
      list_reviewed_bill_payment_candidates: {
        Args: { p_household_id: string; p_bill_id: string; p_nominal_date: string; p_limit: number };
        Returns: ReviewedBillPaymentMatch[];
      };
      read_reviewed_bill_payment_matches: {
        Args: { p_household_id: string };
        Returns: ReviewedBillPaymentMatch[];
      };
      read_subscription_rate_reviews: {
        Args: { p_household_id: string };
        Returns: SubscriptionRateReview[];
      };
      list_subscription_rate_review_payments: {
        Args: { p_household_id: string; p_review_id: string; p_revision: number };
        Returns: SubscriptionRatePayment[];
      };
      create_subscription_rate_review: {
        Args: { p_household_id: string; p_bill_id: string; p_plan_revision: string; p_currency: string; p_review_id: string;
          p_confirmed_cents: number; p_first_charge_on: string; p_comparable: boolean };
        Returns: void;
      };
      confirm_subscription_rate_review_payment: {
        Args: { p_household_id: string; p_review_id: string; p_revision: number; p_payment_id: string; p_payment_revision: string };
        Returns: void;
      };
      remove_subscription_rate_review: {
        Args: { p_household_id: string; p_review_id: string; p_revision: number };
        Returns: void;
      };
      finish_subscription_rate_review_create: {
        Args: { p_household_id: string; p_review_id: string };
        Returns: void;
      };
      save_reviewed_bill_payment_match: {
        Args: { p_household_id: string; p_bill_id: string; p_nominal_date: string;
          p_plan_revision: string; p_occurrence_revision: string | null; p_payment_id: string;
          p_payment_revision: string; p_review_token: string; p_remove: boolean; p_request_id: string };
        Returns: ReviewedBillPaymentMatch[];
      };
      read_card_statement_payment_matches: {
        Args: { p_household_id: string };
        Returns: CardStatementPayment[];
      };
      update_reviewed_tag: {
        Args: { p_tag_id: string; p_expected_name: string; p_expected_color: string; p_name: string; p_color: string };
        Returns: TagRow[];
      };
      delete_reviewed_tag: {
        Args: { p_tag_id: string; p_expected_name: string; p_expected_color: string };
        Returns: boolean;
      };
      tag_usage_counts: {
        Args: Record<string, never>;
        Returns: Array<{ tag_id: string; transaction_count: number }>;
      };
      set_transaction_tags: {
        Args: { p_transaction_id: string; p_tag_ids: string[] };
        Returns: void;
      };
      apply_ledger_bulk_action: {
        Args: {
          p_action: string;
          p_rows: Json;
          p_expected_hidden: boolean;
          p_reference_id?: string;
        };
        Returns: import('../domain/transactionList').LedgerBulkResult;
      };
      list_activity_saved_searches: {
        Args: { p_household_id: string; p_include_query?: boolean };
        Returns: Json;
      };
      open_activity_saved_search: {
        Args: { p_household_id: string; p_id: string; p_revision: string };
        Returns: Json;
      };
      list_activity_saved_searches_v2: Database['public']['Functions']['list_activity_saved_searches'];
      open_activity_saved_search_v2: Database['public']['Functions']['open_activity_saved_search'];
      save_activity_saved_search: {
        Args: { p_household_id: string; p_name: string; p_settings: Json; p_id?: string; p_revision?: string };
        Returns: string;
      };
      remove_activity_saved_search: {
        Args: { p_household_id: string; p_id: string; p_revision: string };
        Returns: void;
      };
      read_saved_activity_transaction_page: {
        Args: { p_household_id: string; p_id: string; p_revision: string; p_limit: number; p_before_date?: string; p_before_id?: string };
        Returns: TransactionRow[];
      };
      read_saved_activity_transaction_page_v2: {
        Args: Database['public']['Functions']['read_saved_activity_transaction_page']['Args'] & { p_before_created_at?: string; p_before_purchase_id?: string };
        Returns: TransactionRow[];
      };
      apply_reversible_ledger_bulk_action: Database['public']['Functions']['apply_ledger_bulk_action'];
      apply_reviewed_ledger_categories: {
        Args: { p_rows: Json; p_expected_hidden: boolean; p_choice: Json; p_request_id: string };
        Returns: import('../domain/transactionList').LedgerBulkResult;
      };
      check_ledger_category_update: {
        Args: { p_request_id: string };
        Returns: import('../domain/transactionList').LedgerBulkResult;
      };
      undo_ledger_bulk_change: {
        Args: { p_undo_id: string };
        Returns: import('../domain/transactionList').LedgerBulkResult;
      };
      apply_ledger_merchant_change: {
        Args: { p_account_id: string; p_rows: Json; p_clear: boolean; p_merchant_id?: string; p_merchant_name?: string };
        Returns: { changed: number; unchanged: number; undo_id?: string | null };
      };
      create_budget_irregular_repeat: {
        Args: {
          p_household_id: string; p_category_id: string; p_request_id: string; p_cadence: BudgetIrregularCadence;
          p_cycle_count: number; p_start: string; p_due: string; p_target_cents: number; p_opening_cents: number;
        };
        Returns: string;
      };
      apply_budget_irregular_repeat_change: {
        Args: { p_household_id: string; p_series_id: string; p_expected_cycles: Json; p_target_cents: number | null };
        Returns: number;
      };
      set_budget_irregular_due_date: {
        Args: { p_household_id: string; p_target_id: string; p_expected_target_updated_at: string; p_due_date: string | null };
        Returns: string;
      };
      current_irregular_budget_reminders: {
        Args: { p_household_id: string; p_viewer_id: string };
        Returns: { target_id: string; category_id: string; category_name: string; due_on: string; exact_day: boolean; kind: string }[];
      };
      record_budget_irregular_funding: {
        Args: { p_household_id: string; p_target_id: string; p_expected_target_updated_at: string; p_previous_entry_id: string | null;
          p_request_id: string; p_recorded_on: string; p_balance_cents: number; p_kind: BudgetIrregularFundingKind };
        Returns: string;
      };
      apply_budget_history_reset: {
        Args: { p_household_id: string; p_month: string; p_family_accounts: string[]; p_rows: Json; p_source_revision: string };
        Returns: number;
      };
      read_budget_source_revision: {
        Args: { p_household_id: string; p_start: string; p_end: string };
        Returns: string;
      };
      read_weekly_budget_review_revision: {
        Args: { p_household_id: string; p_month: string };
        Returns: { revision: string | null; reporting_day: string; viewer_id: string }[];
      };
      apply_reviewed_weekly_budget_cap: {
        Args: { p_household_id: string; p_month: string; p_cap_cents: number; p_review_revision: string;
          p_expected_cap_cents: number | null; p_expected_cap_updated_at: string | null };
        Returns: undefined;
      };
      apply_reviewed_budget_copy: {
        Args: { p_household_id: string; p_month: string; p_rows: Json; p_source_revision: string | null };
        Returns: number;
      };
      apply_reviewed_budget_carry: {
        Args: { p_household_id: string; p_month: string; p_rows: Json; p_source_revision: string };
        Returns: number;
      };
      publish_family_report_view: {
        Args: { p_household_id: string; p_name: string; p_period: Json; p_grouping: string; p_currency: string;
          p_accounts: string[]; p_categories: string[]; p_tags: string[]; p_recipients: Json };
        Returns: string;
      };
      list_family_savings_goals: {
        Args: { p_household_id: string };
        Returns: FamilySavingsGoalSummary[];
      };
      create_family_savings_goal: {
        Args: { p_household_id: string; p_request_id: string; p_name: string; p_target_cents: number; p_recipients: Json };
        Returns: string;
      };
      update_family_savings_goal: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: string;
          p_name: string | null; p_target_cents: number | null; p_stop_sharing: boolean };
        Returns: boolean;
      };
      leave_family_savings_goal: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: string };
        Returns: boolean;
      };
      record_family_savings_contribution: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: string; p_request_id: string; p_amount_cents: number };
        Returns: string;
      };
      remove_family_savings_contribution: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: string; p_entry_id: string };
        Returns: boolean;
      };
      list_family_savings_activity: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: string; p_before_id: string | null };
        Returns: FamilySavingsActivityRow[];
      };
      list_family_report_recipients: {
        Args: { p_household_id: string };
        Returns: { user_id: string; membership_token: string; display_name: string | null; email: string | null }[];
      };
      list_family_report_views: {
        Args: { p_household_id: string; p_report_id?: string };
        Returns: { id: string; name: string; mine: boolean; settings: Json }[];
      };
      withdraw_family_report_view: {
        Args: { p_household_id: string; p_report_id: string };
        Returns: boolean;
      };
      undo_ledger_merchant_change: {
        Args: { p_undo_id: string };
        Returns: number;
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
      save_savings_goal: {
        Args: {
          p_goal_id: string | null;
          p_revision: number | null;
          p_request_id: string;
          p_name: string;
          p_target_cents: number;
          p_saved_cents: number;
          p_monthly_cents: number;
          p_target_date: string | null;
        };
        Returns: SavingsGoalRow[];
      };
      save_scoped_savings_goal: {
        Args: {
          p_reader_id: string;
          p_household_id: string;
          p_goal_id: string | null;
          p_revision: number | null;
          p_request_id: string;
          p_name: string;
          p_target_cents: number;
          p_saved_cents: number;
          p_monthly_cents: number;
          p_target_date: string | null;
        };
        Returns: SavingsGoalRow[];
      };
      list_savings_contributions: {
        Args: { p_household_id: string; p_after_id: string | null; p_limit: number; p_goal_id: string | null };
        Returns: SavingsContributionRow[];
      };
      find_recent_savings_contribution: {
        Args: { p_reader_id: string; p_household_id: string; p_goal_id: string; p_revision: number; p_amount_cents: number; p_cutoff: string };
        Returns: Pick<SavingsContributionRow, 'id' | 'created_at'>[];
      };
      list_savings_contribution_activity: {
        Args: { p_household_id: string; p_after_id: string | null; p_limit: number; p_goal_id: string | null };
        Returns: SavingsContributionActivityRow[];
      };
      list_savings_contribution_activity_v2: {
        Args: { p_household_id: string; p_after_id: string | null; p_limit: number; p_goal_id: string | null };
        Returns: (SavingsContributionActivityRow & { due_on: string | null })[];
      };
      reverse_reviewed_savings_contribution: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: number; p_contribution_id: string; p_amount_cents: number };
        Returns: boolean;
      };
      reverse_reviewed_savings_contribution_v2: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: number; p_contribution_id: string; p_amount_cents: number; p_due_on: string | null };
        Returns: boolean;
      };
      list_unread_savings_contributions: {
        Args: { p_household_id: string };
        Returns: SavingsContributionRow[];
      };
      check_savings_contribution: {
        Args: { p_household_id: string; p_goal_id: string; p_request_id: string; p_amount_cents: number };
        Returns: string | null;
      };
      acknowledge_savings_contribution: {
        Args: { p_household_id: string; p_goal_id: string; p_contribution_id: string };
        Returns: boolean;
      };
      list_investment_disposals: {
        Args: { p_household_id: string; p_account_id: string | null; p_after_id: string | null; p_limit: number };
        Returns: InvestmentDisposalRow[];
      };
      save_investment_disposal: {
        Args: {
          p_household_id: string; p_account_id: string; p_account_updated_at: string; p_id: string; p_revision: number;
          p_currency: string; p_trade_date: string; p_security_name: string; p_ticker: string | null;
          p_quantity_micros: number; p_gross_proceeds_cents: number; p_selling_fees_cents: number;
          p_cost_basis_cents: number | null; p_void: boolean;
        };
        Returns: InvestmentDisposalRow[];
      };
      reconcile_investment_sale_lots: {
        Args: {
          p_household_id: string; p_account_id: string; p_account_updated_at: string;
          p_sale_id: string; p_sale_revision: number; p_action: 'apply' | 'undo' | 'release';
          p_holding_id: string | null; p_holding_updated_at: string | null;
          p_journal_revision: number | null; p_allocations: Json | null;
        };
        Returns: InvestmentDisposalRow[];
      };
      read_automated_savings: {
        Args: { p_household_id: string; p_goal_id: string; p_before_on?: string; p_before_id?: string };
        Returns: AutomatedSavingsSnapshot;
      };
      preview_automated_savings: {
        Args: {
          p_household_id: string; p_goal_id: string; p_goal_revision: number; p_source_id: string;
          p_amount_cents: number; p_reserve_cents: number; p_cap_cents: number; p_cadence: SavingsContributionCadence;
          p_start_on: string; p_end_on: string;
        };
        Returns: AutomatedSavingsReview;
      };
      activate_automated_savings: {
        Args: { p_household_id: string; p_goal_id: string; p_preview_id: string; p_terms_version: number; p_consent: boolean };
        Returns: AutomatedSavingsRule;
      };
      change_automated_savings: {
        Args: {
          p_household_id: string; p_goal_id: string; p_rule_id: string; p_revision: number; p_action: AutomatedSavingsAction;
        };
        Returns: AutomatedSavingsRule;
      };
      read_savings_contribution_plan: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: number };
        Returns: SavingsContributionPlanStatusRow[];
      };
      save_savings_contribution_plan: {
        Args: {
          p_household_id: string; p_goal_id: string; p_revision: number;
          p_cadence: SavingsContributionCadence | null; p_amount_cents: number | null; p_first_due_on: string | null;
        };
        Returns: undefined;
      };
      check_savings_contribution_plan_occurrence: {
        Args: {
          p_reader_id: string; p_household_id: string; p_goal_id: string; p_revision: number;
          p_plan_id: string; p_due_on: string; p_amount_cents: number;
        };
        Returns: string;
      };
      resolve_savings_contribution_plan_occurrence: {
        Args: {
          p_household_id: string; p_goal_id: string; p_revision: number;
          p_plan_id: string; p_due_on: string; p_amount_cents: number; p_record: boolean;
        };
        Returns: boolean;
      };
      list_savings_transfer_candidates: {
        Args: {
          p_household_id: string; p_goal_id: string; p_revision: number; p_before_date: string | null; p_before_id: string | null; p_limit: number;
        };
        Returns: SavingsTransferCandidateRow[];
      };
      list_savings_transfer_receipts: {
        Args: {
          p_household_id: string; p_goal_id: string; p_revision: number; p_before_date: string | null; p_before_id: string | null; p_limit: number;
          p_start?: string; p_end?: string;
        };
        Returns: SavingsTransferReceiptRow[];
      };
      record_savings_transfer_receipt: {
        Args: {
          p_household_id: string; p_goal_id: string; p_revision: number; p_incoming_id: string; p_outgoing_id: string;
          p_incoming_updated_at: string; p_outgoing_updated_at: string; p_posted_on: string; p_amount_cents: number;
        };
        Returns: string;
      };
      remove_savings_transfer_receipt: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: number; p_receipt_id: string };
        Returns: void;
      };
      record_savings_goal_contribution: {
        Args: { p_goal_id: string; p_amount_cents: number; p_request_id: string };
        Returns: SavingsGoalRow[];
      };
      record_reviewed_savings_contribution: {
        Args: { p_household_id: string; p_goal_id: string; p_revision: number; p_amount_cents: number; p_request_id: string };
        Returns: SavingsGoalRow[];
      };
      delete_savings_goal: {
        Args: { p_goal_id: string; p_revision: number };
        Returns: void;
      };
      delete_scoped_savings_goal: {
        Args: { p_reader_id: string; p_household_id: string; p_goal_id: string; p_revision: number };
        Returns: void;
      };
      list_savings_funding_accounts: { Args: Record<string, never>; Returns: SavingsFundingAccountRow[] };
      get_savings_goal_funding: { Args: Record<string, never>; Returns: SavingsGoalFundingRow[] };
      set_savings_goal_funding: {
        Args: { p_goal_id: string; p_revision: number; p_account_id: string | null };
        Returns: void;
      };
      financial_chart_series: {
        Args: { p_start: string; p_end: string; p_currency?: string };
        Returns: FinancialChartPointRow[];
      };
      read_balance_change_evidence: {
        Args: { p_viewer_id: string; p_household_id: string; p_currency: string; p_metric: string; p_start: string; p_end: string };
        Returns: Json;
      };
      financial_chart_series_with_coverage: {
        Args: { p_start: string; p_end: string; p_currency: string };
        Returns: (FinancialChartPointRow & {
          balance_coverage: Record<'netWorth' | 'assets' | 'cash' | 'liabilities', BalanceChartCoverage> | null;
        })[];
      };
      net_worth_series: {
        Args: { p_start: string; p_end: string; p_currency?: string };
        Returns: NetWorthPointRow[];
      };
      list_transaction_receipts: {
        Args: { p_transaction_id: string };
        Returns: TransactionReceiptRow[];
      };
      set_transaction_receipt_description: {
        Args: { p_receipt_id: string; p_description: string | null; p_expected_description: string | null };
        Returns: undefined;
      };
      account_merge_preview: {
        Args: {
          p_source_account_id: string;
          p_destination_account_id: string;
        };
        Returns: AccountMergePreviewRow[];
      };
      review_duplicate_account_merge: {
        Args: { p_source_account_id: string; p_destination_account_id: string };
        Returns: AccountMergeReview;
      };
      read_owned_merge_history: {
        Args: { p_household_id: string; p_before_at?: string; p_before_id?: string };
        Returns: AccountMergeHistoryEntry[];
      };
      pending_merge_disconnects: {
        Args: Record<string, never>;
        Returns: { item_id: string; institution_name: string | null }[];
      };
      merge_duplicate_accounts: {
        Args: {
          p_source_account_id: string;
          p_destination_account_id: string;
          p_review?: AccountMergeReview;
          p_disconnect_item_id?: string;
        };
        Returns: AccountMergePreviewRow[];
      };
      merge_duplicate_accounts_with_balances: {
        Args: {
          p_source_account_id: string;
          p_destination_account_id: string;
          p_review: AccountMergeReview;
          p_disconnect_item_id?: string;
        };
        Returns: AccountMergePreviewRow[];
      };
      transfer_candidates: {
        Args: { p_transaction_id: string };
        Returns: TransferCandidateRow[];
      };
      reviewed_transfer_candidates: {
        Args: { p_transaction_id: string };
        Returns: ReviewedTransferCandidateRow[];
      };
      apply_reviewed_transaction_action: {
        Args: { p_action: 'remove' | 'match' | 'unlink'; p_transaction_id: string; p_expected_rows: Json; p_counterpart_id?: string };
        Returns: undefined;
      };
      preview_manual_transaction_removal_undo: {
        Args: { p_id: string; p_revision: string };
        Returns: string | null;
      };
      preview_manual_transfer_removal: {
        Args: { p_id: string };
        Returns: {
          source_id: string; source_revision: string; source_account_id: string; source_account_revision: string;
          destination_id: string; destination_revision: string; destination_account_id: string; destination_account_revision: string;
          review_revision: string; blocked_reason: 'receipt' | 'linked-activity' | null;
        }[];
      };
      remove_reviewed_manual_transfer: {
        Args: { p_id: string; p_review_revision: string; p_request_id: string };
        Returns: undefined;
      };
      preview_manual_transaction_move: {
        Args: { p_id: string; p_revision: string };
        Returns: { source_id: string; source_revision: string; destination_id: string; destination_revision: string; review_generation: number }[];
      };
      prepare_manual_transaction_move: {
        Args: Omit<Database['public']['Functions']['move_manual_transaction']['Args'], 'p_request_id'> & { p_review_generation: number };
        Returns: string | null;
      };
      check_manual_transaction_move: {
        Args: Database['public']['Functions']['move_manual_transaction']['Args'];
        Returns: 'moved' | 'retired' | 'unconfirmed';
      };
      move_manual_transaction: {
        Args: { p_id: string; p_revision: string; p_source_id: string; p_source_revision: string;
          p_destination_id: string; p_destination_revision: string; p_request_id: string };
        Returns: string;
      };
      move_manual_transaction_v2: {
        Args: Database['public']['Functions']['move_manual_transaction']['Args'];
        Returns: string | null;
      };
      remove_manual_transaction_with_undo: {
        Args: { p_id: string; p_revision: string; p_account_revision: string; p_request_id: string };
        Returns: { status: 'removed' | 'restored'; expires_at: string }[];
      };
      undo_manual_transaction_removal: {
        Args: { p_id: string; p_request_id: string };
        Returns: undefined;
      };
      recent_manual_transaction_removal: {
        Args: { p_household_id: string };
        Returns: {
          transaction_id: string; request_id: string; description: string; account_name: string; date: string;
          amount_cents: number; currency: string; was_hidden: boolean; expires_at: string; checked_at: string;
        }[];
      };
      recent_manual_transaction_removal_v2: {
        Args: { p_household_id: string };
        Returns: {
          transaction_id: string; request_id: string; description: string; account_name: string; date: string;
          amount_cents: number; currency: string; was_hidden: boolean; expires_at: string; checked_at: string;
          account_id: string;
        }[];
      };
      link_transfer_pair: {
        Args: { p_transaction_id: string; p_counterpart_id: string };
        Returns: undefined;
      };
      unlink_transfer_pair: {
        Args: { p_transaction_id: string };
        Returns: undefined;
      };
      transaction_merchant_options: {
        Args: { p_transaction_id: string };
        Returns: MerchantRow[];
      };
      merchant_for_transaction: {
        Args: { p_transaction_id: string; p_name: string; p_shared_merchant_id?: string };
        Returns: MerchantRow[];
      };
      transaction_rule_history_preview: {
        Args: { p_rule_id: string };
        Returns: TransactionRuleHistoryPreviewRow[];
      };
      transaction_rule_tag_source: {
        Args: { p_transaction_id: string };
        Returns: TransactionRuleTagSource[];
      };
      create_transaction_rule_tag: {
        Args: { p_transaction_id: string; p_source_revision: string; p_tag_id: string };
        Returns: string;
      };
      create_transaction_rule_from_source: {
        Args: { p_transaction_id: string; p_source_revision: string; p_tag_id: string | null; p_flag_for_review: boolean };
        Returns: string;
      };
      update_transaction_rule_tag: {
        Args: { p_rule_id: string; p_expected_updated_at: string; p_tag_id: string | null };
        Returns: TransactionRuleRow[];
      };
      update_transaction_rule_conditions: {
        Args: {
          p_rule_id: string; p_expected_updated_at: string; p_direction: TransactionRuleRow['match_direction'];
          p_min_cents: number | null; p_max_cents: number | null; p_currency: string | null;
        };
        Returns: TransactionRuleRow[];
      };
      update_transaction_rule_settings: {
        Args: {
          p_rule_id: string; p_expected_updated_at: string; p_direction: TransactionRuleRow['match_direction'];
          p_min_cents: number | null; p_max_cents: number | null; p_currency: string | null; p_flag_for_review: boolean;
        };
        Returns: TransactionRuleRow[];
      };
      apply_reviewed_transaction_rule_action: {
        Args: { p_rule_id: string; p_expected_updated_at: string; p_action: 'enable' | 'disable' | 'delete' };
        Returns: TransactionRuleRow[];
      };
      review_transaction_rule_history: {
        Args: { p_rule_id: string; p_from?: string; p_through?: string };
        Returns: TransactionRuleHistoryReviewRow[];
      };
      review_transaction_rule_history_v2: {
        Args: { p_rule_id: string; p_expected_updated_at: string; p_from?: string; p_through?: string };
        Returns: TransactionRuleHistoryReviewRow[];
      };
      apply_reviewed_transaction_rule_history: {
        Args: { p_rule_id: string; p_review_id: string };
        Returns: number;
      };
      transaction_rule_suggestions: {
        Args: Record<PropertyKey, never>;
        Returns: TransactionRuleSuggestion[];
      };
      apply_transaction_rule_history: {
        Args: { p_rule_id: string; p_expected_updated_at: string; p_expected_count: number };
        Returns: number;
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
      read_manual_account_rule: {
        Args: { p_transaction_id: string; p_source_revision: string };
        Returns: Pick<TransactionRuleRow, 'id' | 'manual_account_only'>[];
      };
      create_manual_account_rule: {
        Args: {
          p_transaction_id: string; p_source_revision: string; p_account_id: string; p_match_description: string;
          p_merchant_id: string | null; p_category_id: string | null; p_tag_id: string | null; p_flag_for_review: boolean;
        };
        Returns: string;
      };
      create_manual_account: {
        Args: {
          p_household_id: string;
          p_request_id: string;
          p_name: string;
          p_type: AccountType;
          p_is_asset: boolean;
          p_balance_cents: number;
          p_currency: string;
          p_visibility: AccountVisibility;
          p_subtype?: string;
        };
        Returns: AccountRow[];
      };
      create_manual_account_in_currency: {
        Args: Database['public']['Functions']['create_manual_account']['Args'] & {
          p_expected_default_currency: string; p_expected_readers?: string[];
        };
        Returns: AccountRow[];
      };
      save_manual_account: {
        Args: { p_account_id: string; p_expected_updated_at: string; p_name?: string; p_balance_cents?: number };
        Returns: AccountRow[];
      };
      save_manual_card_account: {
        Args: {
          p_account_id: string; p_expected_updated_at: string; p_expected_currency: string;
          p_limit_cents: number | null; p_name?: string; p_balance_cents?: number;
        };
        Returns: AccountRow[];
      };
      create_property_account: {
        Args: { p_household_id: string; p_request_id: string; p_details: Json; p_expected_readers?: string[] };
        Returns: { account: AccountRow; property: PropertyDetailsRow }[];
      };
      save_manual_property_value: {
        Args: { p_household_id: string; p_account_id: string; p_value_cents: number; p_expected_updated_at?: string };
        Returns: undefined;
      };
      disable_property_auto_valuation: {
        Args: { p_household_id: string; p_account_id: string };
        Returns: undefined;
      };
      capture_manual_transaction: {
        Args: {
          p_household_id: string;
          p_request_id: string;
          p_kind: 'expense' | 'income' | 'transfer';
          p_account_id: string;
          p_currency: string;
          p_date: string;
          p_amount_cents: number;
          p_description: string;
          p_notes?: string;
          p_category_id?: string;
          p_tag_ids?: string[];
          p_transfer_account_id?: string;
          p_expected_account_visibility: AccountVisibility;
          p_expected_transfer_visibility?: AccountVisibility;
          p_skip_saved_rules?: boolean;
        };
        Returns: { transaction_id: string; counterpart_id: string | null }[];
      };
      check_manual_recording: {
        Args: { p_household_id: string; p_request_id: string };
        Returns: { transaction_id: string }[];
      };
      save_manual_balance_history: {
        Args: { p_account_id: string; p_currency: string; p_entries: Json };
        Returns: { added: number; corrected: number }[];
      };
      verify_balance_history_export: {
        Args: {
          p_reader_id: string; p_household_id: string; p_account_id: string;
          p_expected_updated_at: string; p_is_asset: boolean;
        };
        Returns: Json;
      };
      confirm_manual_account_balance: {
        Args: {
          p_account_id: string; p_expected_updated_at: string; p_balance_cents: number; p_currency: string;
          p_reporting_date: string; p_expected_snapshot_cents: number | null; p_expected_snapshot_currency: string | null;
        };
        Returns: { confirmed_on: string }[];
      };
      soft_delete_account: {
        Args: { p_account_id: string };
        Returns: undefined;
      };
      preview_manual_account_removal: {
        Args: { p_account_id: string };
        Returns: ManualAccountRemovalReview[];
      };
      remove_reviewed_manual_account: {
        Args: { p_account_id: string; p_revision: string };
        Returns: undefined;
      };
      preview_manual_account_removal_v2: {
        Args: { p_account_id: string };
        Returns: ManualAccountRemovalReview[];
      };
      remove_reviewed_manual_account_v2: {
        Args: { p_account_id: string; p_revision: string };
        Returns: undefined;
      };
      recent_manual_account_removals: {
        Args: { p_before_at?: string; p_before_id?: string };
        Returns: RecentManualAccountRemoval[];
      };
      preview_manual_account_recovery: {
        Args: { p_id: string };
        Returns: ManualAccountRecoveryReview[];
      };
      restore_reviewed_manual_account: {
        Args: { p_id: string; p_account_revision: string };
        Returns: string;
      };
      remove_plaid_account: {
        Args: { p_account_id: string; p_expected_item_id: string };
        Returns: 'removed' | 'requires-disconnect';
      };
      replace_transaction_splits: {
        Args: { p_transaction_id: string; p_parts: Json };
        Returns: TransactionRow[];
      };
      import_csv_transactions: {
        Args: { p_account_id: string; p_currency: string; p_rows: Json; p_approved_lines?: number[] };
        Returns: { new_lines: number[]; inserted_count: number; preview_changed: boolean }[];
      };
      import_reviewed_csv_transactions: {
        Args: {
          p_account_id: string;
          p_currency: string;
          p_rows: Json;
          p_approved_lines?: number[];
          p_reviewed_possible_lines?: number[];
          p_override_lines?: number[];
        };
        Returns: {
          new_lines: number[];
          exact_match_lines: number[];
          possible_match_lines: number[];
          inserted_count: number;
          preview_changed: boolean;
        }[];
      };
      import_reviewed_csv_transactions_v2: {
        Args: {
          p_account_id: string;
          p_currency: string;
          p_rows: Json;
          p_approved_lines?: number[];
          p_reviewed_possible_lines?: number[];
          p_reviewed_pending_lines?: number[];
          p_override_lines?: number[];
        };
        Returns: {
          new_lines: number[];
          exact_match_lines: number[];
          possible_match_lines: number[];
          pending_match_lines: number[];
          inserted_count: number;
          preview_changed: boolean;
        }[];
      };
      import_reviewed_csv_transactions_v3: {
        Args: {
          p_account_id: string;
          p_currency: string;
          p_rows: Json;
          p_approved_lines?: number[];
          p_reviewed_possible_lines?: number[];
          p_reviewed_pending_lines?: number[];
          p_override_lines?: number[];
        };
        Returns: {
          new_lines: number[];
          exact_match_lines: number[];
          possible_match_lines: number[];
          pending_match_lines: number[];
          pending_match_deadlines: Json;
          inserted_count: number;
          preview_changed: boolean;
        }[];
      };
      import_reviewed_bank_statement: {
        Args: Database['public']['Functions']['import_reviewed_csv_transactions_v3']['Args'] & {
          p_format: 'ofx' | 'qfx' | 'camt' | 'apple-card'; p_reader_id: string; p_request_id: string; p_destination: Json;
          p_previous_request_id?: string;
        };
        Returns: (Database['public']['Functions']['import_reviewed_csv_transactions_v3']['Returns'][number] & {
          statement_saved: boolean;
        })[];
      };
      import_reviewed_apple_card: Database['public']['Functions']['import_reviewed_bank_statement'];
      check_simplefin_import_receipt: {
        Args: { p_household_id: string; p_request_id: string };
        Returns: number | null;
      };
      import_reviewed_simplefin_statement: {
        Args: Omit<Database['public']['Functions']['import_reviewed_bank_statement']['Args'], 'p_format'> & {
          p_simplefin_review_id: string;
        };
        Returns: (Database['public']['Functions']['import_reviewed_bank_statement']['Returns'][number] & {
          changed_posting_lines: number[];
        })[];
      };
      import_reviewed_csv_transactions_v4: {
        Args: {
          p_account_id: string;
          p_currency: string;
          p_rows: Json;
          p_approved_lines: number[];
          p_reviewed_possible_lines: number[];
          p_reviewed_pending_lines: number[];
          p_override_lines: number[];
          p_category_review: Json;
        };
        Returns: Database['public']['Functions']['import_reviewed_csv_transactions_v3']['Returns'];
      };
      import_reviewed_csv_transactions_v5: {
        Args: Database['public']['Functions']['import_reviewed_csv_transactions_v3']['Args'] & {
          p_category_review?: Json;
          p_override_evidence?: Json;
        };
        Returns: (Database['public']['Functions']['import_reviewed_csv_transactions_v3']['Returns'][number] & {
          possible_match_evidence: Json;
        })[];
      };
      read_csv_purchase_overlaps: {
        Args: { p_account_id: string; p_start: string; p_end: string };
        Returns: { evidence: string; entries: Json }[];
      };
      hide_reviewed_csv_purchase_overlap: {
        Args: {
          p_account_id: string; p_start: string; p_end: string;
          p_keep_id: string; p_keep_updated_at: string; p_extra_id: string; p_extra_updated_at: string;
        };
        Returns: string;
      };
      read_csv_transaction_overlaps: {
        Args: Database['public']['Functions']['read_csv_purchase_overlaps']['Args'];
        Returns: { evidence: string; entries: Json; account_visibility: AccountVisibility }[];
      };
      hide_reviewed_csv_transaction_overlap: {
        Args: Database['public']['Functions']['hide_reviewed_csv_purchase_overlap']['Args'] & {
          p_expected_account_visibility: AccountVisibility;
          p_expected_audience_stamp: string;
        };
        Returns: string;
      };
      soft_delete_transaction: {
        Args: { p_transaction_id: string };
        Returns: undefined;
      };
      get_family_transaction_attribution: {
        Args: { p_transaction_id: string };
        Returns: FamilyTransactionAttribution[];
      };
      set_family_transaction_attribution: {
        Args: {
          p_transaction_id: string;
          p_account_id: string;
          p_transaction_updated_at: string;
          p_account_updated_at: string;
          p_expected_revision: string | null;
          p_roster: string;
          p_member_user_id: string | null;
        };
        Returns: void;
      };
      get_family_transaction_review_assignment: {
        Args: { p_transaction_id: string };
        Returns: FamilyTransactionReviewAssignment[];
      };
      set_family_transaction_review_assignment: {
        Args: {
          p_transaction_id: string;
          p_account_id: string;
          p_transaction_updated_at: string;
          p_account_updated_at: string;
          p_expected_revision: string | null;
          p_roster: string;
          p_reviewer_user_id: string | null;
        };
        Returns: void;
      };
      transaction_editor_context: {
        Args: { p_transaction_id: string };
        Returns: {
          tag_ids: string[];
          rule_id: string | null;
          rule_updated_at: string | null;
          rule_enabled: boolean;
          counterpart_updated_at: string | null;
          manually_recorded_pair: boolean;
        }[];
      };
      read_transaction_edit_snapshot: {
        Args: { p_transaction_id: string };
        Returns: { transaction: TransactionRow; context: Database['public']['Functions']['transaction_editor_context']['Returns'][number] }[];
      };
      read_reviewed_transaction_edit_snapshot: {
        Args: { p_transaction_id: string };
        Returns: {
          transaction: TransactionRow;
          context: Database['public']['Functions']['transaction_editor_context']['Returns'][number] & { audience_stamp: string };
        }[];
      };
      transaction_edit_audience_stamp: {
        Args: { p_transaction_id: string };
        Returns: string | null;
      };
      preview_manual_description_replacement: {
        Args: { p_id: string; p_revision: string };
        Returns: {
          review_revision: string;
          scope: 'transaction' | 'transfer';
          current_visibility: 'private' | 'shared';
          counterpart_visibility: 'private' | 'shared' | null;
        }[];
      };
      replace_reviewed_manual_description: {
        Args: { p_id: string; p_review_revision: string; p_description: string; p_request_id: string };
        Returns: void;
      };
      preview_plaid_posted_date_restore: {
        Args: { p_transaction_id: string; p_expected_updated_at: string };
        Returns: {
          transaction_id: string; transaction_revision: string; observation_revision: string;
          saved_date: string; bank_date: string; observed_at: string;
        }[];
      };
      preview_plaid_amount_restore: {
        Args: { p_transaction_id: string; p_expected_updated_at: string };
        Returns: {
          transaction_id: string; transaction_revision: string; observation_revision: string;
          saved_amount_cents: number; bank_amount_cents: number; currency: string; observed_at: string;
        }[];
      };
      restore_plaid_posted_date: {
        Args: { p_transaction_id: string; p_expected_updated_at: string; p_expected_observation_revision: string };
        Returns: { transaction: Json; context: Json }[];
      };
      restore_plaid_amount: {
        Args: { p_transaction_id: string; p_expected_updated_at: string; p_expected_observation_revision: string };
        Returns: { transaction: Json; context: Json }[];
      };
      read_report_currencies: {
        Args: { p_household_id: string; p_account_ids: string[]; p_start: string; p_end: string };
        Returns: string[];
      };
      read_ledger_transaction_page: {
        Args: {
          p_limit: number;
          p_offset?: number;
          p_before_date?: string;
          p_before_id?: string;
          p_search?: string;
          p_account_ids?: string[];
          p_category_ids?: string[];
          p_merchant_ids?: string[];
          p_tag_ids?: string[];
          p_family_member_id?: string;
          p_assigned_review?: boolean;
          p_start_date?: string;
          p_end_date?: string;
          p_min_cents?: number;
          p_max_cents?: number;
          p_needs_review?: boolean;
          p_visibility?: 'visible' | 'hidden' | 'all';
          p_direction?: 'income' | 'expense';
        };
        Returns: TransactionRow[];
      };
      read_ledger_transaction_page_v2: {
        Args: Database['public']['Functions']['read_ledger_transaction_page']['Args'] & { p_currency: string | null };
        Returns: TransactionRow[];
      };
      read_ledger_transaction_page_v3: {
        Args: Database['public']['Functions']['read_ledger_transaction_page_v2']['Args'] & { p_before_created_at?: string; p_before_purchase_id?: string };
        Returns: TransactionRow[];
      };
      activity_recorded_at: {
        Args: { p_entry: TransactionRow };
        Returns: string;
      };
      activity_purchase_id: {
        Args: { p_entry: TransactionRow };
        Returns: string;
      };
      transaction_category_suggestion: {
        Args: { p_transaction_id: string; p_expected_updated_at: string };
        Returns: { category_id: string; correction_count: number }[];
      };
      read_reviewed_category_suggestion: {
        Args: { p_transaction_id: string; p_expected_updated_at: string };
        Returns: { category_id: string; correction_count: number; review_stamp: string; source: 'plaid' | 'apple-card';
          category_name: string; category_updated_at: string }[];
      };
      save_transaction_edit: {
        Args: {
          p_transaction_id: string;
          p_expected_updated_at: string;
          p_patch: Json;
          p_expected_tag_ids?: string[];
          p_expected_counterpart_updated_at?: string;
          p_allow_unlink?: boolean;
        };
        Returns: { transaction: TransactionRow; context: Database['public']['Functions']['transaction_editor_context']['Returns'][number] }[];
      };
      save_reviewed_transaction_edit: {
        Args: {
          p_transaction_id: string;
          p_expected_updated_at: string;
          p_expected_audience_stamp: string;
          p_expected_tag_ids: string[];
          p_patch: Json;
          p_expected_counterpart_updated_at?: string;
          p_allow_unlink?: boolean;
          p_is_undo?: boolean;
        };
        Returns: Database['public']['Functions']['read_reviewed_transaction_edit_snapshot']['Returns'];
      };
      save_transaction_split_edit: {
        Args: { p_transaction_id: string; p_expected_updated_at: string; p_expected_children: Json; p_parts: Json };
        Returns: TransactionRow[];
      };
      initialize_reporting_timezone: {
        Args: { p_timezone: string };
        Returns: boolean;
      };
      set_reporting_timezone: {
        Args: { p_timezone: string };
        Returns: undefined;
      };
      set_reviewed_reporting_timezone: {
        Args: { p_user_id: string; p_household_id: string; p_expected_timezone: string; p_timezone: string };
        Returns: boolean;
      };
      set_reviewed_plaid_phone: {
        Args: { p_item_id: string; p_household_id: string; p_owner_id: string; p_expected_phone: string | null; p_phone: string | null };
        Returns: boolean;
      };
      get_family_members: {
        Args: Record<string, never>;
        Returns: FamilyMemberRow[];
      };
      get_reviewable_family_members: {
        Args: { p_household_id: string };
        Returns: ReviewableFamilyMemberRow[];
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
      update_reviewed_family_member_role: {
        Args: {
          p_household_id: string;
          p_actor_membership_token: string;
          p_user_id: string;
          p_target_membership_token: string;
          p_expected_role: HouseholdRole;
          p_role: 'owner' | 'member';
        };
        Returns: Array<{ user_id: string; role: 'owner' | 'member' }>;
      };
      accept_family_invitation: {
        Args: { p_token: string };
        Returns: Array<{ household_id: string; role: HouseholdRole }>;
      };
      preview_family_invitation: {
        Args: { p_token: string };
        Returns: FamilyInvitationReview[];
      };
      accept_reviewed_family_invitation: {
        Args: { p_token: string; p_revision: string };
        Returns: { household_id: string; role: 'owner' | 'member' }[];
      };
    };
    Enums: {
      account_type: AccountType;
      valuation_source: ValuationSource;
      category_type: CategoryType;
      plaid_item_status: PlaidItemStatus;
    };
    CompositeTypes: { family_savings_goal_summary: FamilySavingsGoalSummary };
  };
};
