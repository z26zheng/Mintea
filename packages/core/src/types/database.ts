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

export type SubscriptionBillingPeriod = 'monthly' | 'annual';

export type SubscriptionStore =
  | 'app_store'
  | 'play_store'
  | 'test_store'
  | 'web';

export type SubscriptionProvider = 'revenuecat' | 'stripe';

export type SubscriptionOwnership = 'purchased' | 'family_shared' | 'unknown';

export type SubscriptionStatus =
  | 'free'
  | 'trialing'
  | 'active'
  | 'cancelling'
  | 'past_due'
  | 'lapsed'
  | 'refunded';

export type EntitlementSource =
  | 'system'
  | 'grandfathered'
  | 'revenuecat'
  | 'stripe'
  | 'manual';

export type SubscriptionTrialEligibility = 'eligible' | 'used';

export type SubscriptionPriceChangeConsentStatus =
  | 'unknown'
  | 'pending'
  | 'accepted'
  | 'declined'
  | 'not_required';

export type SubscriptionObservabilityAlertKind =
  | 'webhook_failure'
  | 'entitlement_drift';

// ---------------------------------------------------------------- row shapes

export type HouseholdRow = {
  id: string;
  name: string;
  timezone: string;
  subscription_environment: 'sandbox' | 'production';
  created_at: string;
};

export type SubscriptionSettingsRow = {
  id: boolean;
  billing_cutover_at: string;
  created_at: string;
};

export type SubscriptionPlanRow = {
  id: string;
  identifier: string;
  display_name: string;
  billing_period: SubscriptionBillingPeriod;
  price_cents: number;
  currency: string;
  seat_limit: number | null;
  trial_length_days: number;
  store_subscription_group: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type HouseholdEntitlementRow = {
  household_id: string;
  plan_id: string | null;
  status: SubscriptionStatus;
  source: EntitlementSource;
  period_start: string | null;
  period_end: string | null;
  seat_limit_override: number | null;
  billing_owner_user_id: string | null;
  provider: SubscriptionProvider | null;
  provider_customer_id: string | null;
  provider_subscription_id: string | null;
  provider_product_id: string | null;
  provider_event_at: string | null;
  provider_event_id: string | null;
  provider_store: SubscriptionStore | null;
  provider_ownership: SubscriptionOwnership;
  grace_period_started_at: string | null;
  billing_retry_count: number;
  last_billing_retry_at: string | null;
  billing_owner_departed_at: string | null;
  reconciliation_credit_seconds_applied: number;
  created_at: string;
  updated_at: string;
};

export type SubscriptionPlanProductRow = {
  id: string;
  plan_id: string;
  provider: SubscriptionProvider;
  store: SubscriptionStore;
  product_identifier: string;
  entitlement_identifier: string;
  is_active: boolean;
  created_at: string;
  updated_at: string;
};

export type SubscriptionEventRow = {
  provider: SubscriptionProvider;
  provider_event_id: string;
  household_id: string | null;
  app_user_id: string | null;
  event_type: string;
  environment: 'sandbox' | 'production';
  store: SubscriptionStore;
  occurred_at: string;
  processing_result: string | null;
  entitlement_status: SubscriptionStatus | null;
  payload: Json;
  received_at: string;
  processed_at: string | null;
};

export type SubscriptionProviderSubscriptionRow = {
  provider_subscription_id: string;
  provider: SubscriptionProvider;
  household_id: string;
  plan_id: string;
  status: SubscriptionStatus;
  environment: 'sandbox' | 'production';
  store: SubscriptionStore;
  period_start: string;
  period_end: string | null;
  billing_owner_user_id: string | null;
  provider_customer_id: string | null;
  provider_product_id: string;
  ownership_type: SubscriptionOwnership;
  last_event_at: string;
  last_event_id: string;
  created_at: string;
  updated_at: string;
};

export type RevenueCatEventResult = {
  result: 'applied' | 'duplicate' | 'ignored' | 'stale';
  household_id: string | null;
  entitlement_status: SubscriptionStatus | null;
};

export type SubscriptionLifecycleSettingsRow = {
  id: boolean;
  grace_period_days: number;
  billing_retry_schedule_hours: number[];
  created_at: string;
  updated_at: string;
};

export type SubscriptionTrialUseRow = {
  provider: SubscriptionProvider;
  store: SubscriptionStore;
  user_id: string;
  subscription_group: string;
  provider_event_id: string;
  used_at: string;
};

export type SubscriptionPlanChangeEventRow = {
  id: string;
  household_id: string | null;
  provider: SubscriptionProvider;
  provider_event_id: string;
  provider_subscription_id: string;
  from_product_identifier: string | null;
  to_product_identifier: string;
  from_plan_id: string | null;
  to_plan_id: string | null;
  provider_amount_micros: number | null;
  proration_currency: string | null;
  effective_at: string | null;
  provider_payload: Json;
  created_at: string;
};

export type SubscriptionBillingTransferRow = {
  id: string;
  household_id: string;
  from_user_id: string | null;
  to_user_id: string | null;
  initiated_by: string | null;
  created_at: string;
};

export type SubscriptionBillingRetryDueRow = {
  household_id: string;
  provider_subscription_id: string;
  retry_number: number;
  retry_at: string;
};

export type SubscriptionReconciliationCreditRow = {
  provider: SubscriptionProvider;
  provider_subscription_id: string;
  household_id: string;
  primary_subscription_id: string;
  credited_seconds: number;
  credited_at: string;
  updated_at: string;
};

export type SubscriptionBillingTransferResult = {
  household_id: string;
  billing_owner_user_id: string;
};

export type SubscriptionPriceChangeEventRow = {
  id: string;
  household_id: string | null;
  provider: SubscriptionProvider;
  provider_event_id: string;
  provider_subscription_id: string;
  product_identifier: string | null;
  provider_amount_micros: number | null;
  currency: string | null;
  consent_status: SubscriptionPriceChangeConsentStatus;
  effective_at: string | null;
  provider_payload: Json;
  created_at: string;
};

export type SubscriptionObservabilityAlertRow = {
  id: string;
  alert_key: string;
  provider: SubscriptionProvider;
  kind: SubscriptionObservabilityAlertKind;
  household_id: string | null;
  provider_event_id: string | null;
  message: string;
  metadata: Json;
  status: 'open' | 'resolved';
  first_seen_at: string;
  last_seen_at: string;
  resolved_at: string | null;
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
  /** ISO first day of the month, YYYY-MM-01. */
  month: string;
  planned_cents: number;
  created_at: string;
  updated_at: string;
};

export type NotificationStateRow = {
  id: string;
  household_id: string;
  user_id: string;
  notification_key: string;
  notification_id: string | null;
  read_at: string | null;
  dismissed_until: string | null;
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
  last_error: string | null;
  created_at: string;
  updated_at: string;
};

export type NotificationPreferenceRow = {
  user_id: string;
  notification_kind: string;
  email_enabled: boolean;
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
        'id' | 'name' | 'timezone' | 'subscription_environment' | 'created_at'
      >;
      subscription_settings: TableDef<
        SubscriptionSettingsRow,
        'id' | 'billing_cutover_at' | 'created_at'
      >;
      subscription_lifecycle_settings: TableDef<
        SubscriptionLifecycleSettingsRow,
        | 'id'
        | 'grace_period_days'
        | 'billing_retry_schedule_hours'
        | Timestamps
      >;
      subscription_plans: TableDef<
        SubscriptionPlanRow,
        | 'id'
        | 'currency'
        | 'seat_limit'
        | 'trial_length_days'
        | 'store_subscription_group'
        | 'is_active'
        | Timestamps
      >;
      household_entitlements: TableDef<
        HouseholdEntitlementRow,
        | 'plan_id'
        | 'status'
        | 'source'
        | 'period_start'
        | 'period_end'
        | 'seat_limit_override'
        | 'billing_owner_user_id'
        | 'provider'
        | 'provider_customer_id'
        | 'provider_subscription_id'
        | 'provider_product_id'
        | 'provider_event_at'
        | 'provider_event_id'
        | 'provider_store'
        | 'provider_ownership'
        | 'grace_period_started_at'
        | 'billing_retry_count'
        | 'last_billing_retry_at'
        | 'billing_owner_departed_at'
        | 'reconciliation_credit_seconds_applied'
        | Timestamps
      >;
      subscription_plan_products: TableDef<
        SubscriptionPlanProductRow,
        | 'id'
        | 'entitlement_identifier'
        | 'is_active'
        | Timestamps
      >;
      subscription_events: TableDef<
        SubscriptionEventRow,
        | 'household_id'
        | 'app_user_id'
        | 'processing_result'
        | 'entitlement_status'
        | 'received_at'
        | 'processed_at'
      >;
      subscription_provider_subscriptions: TableDef<
        SubscriptionProviderSubscriptionRow,
        'ownership_type' | 'created_at' | 'updated_at'
      >;
      subscription_trial_uses: TableDef<SubscriptionTrialUseRow>;
      subscription_plan_change_events: TableDef<
        SubscriptionPlanChangeEventRow,
        'id' | 'household_id' | 'from_product_identifier' | 'from_plan_id' |
          'to_plan_id' | 'provider_amount_micros' | 'proration_currency' |
          'effective_at' | 'created_at'
      >;
      subscription_billing_transfers: TableDef<
        SubscriptionBillingTransferRow,
        'id' | 'from_user_id' | 'to_user_id' | 'initiated_by' | 'created_at'
      >;
      subscription_reconciliation_credits: TableDef<
        SubscriptionReconciliationCreditRow,
        'credited_seconds' | 'credited_at' | 'updated_at'
      >;
      subscription_price_change_events: TableDef<
        SubscriptionPriceChangeEventRow,
        | 'id'
        | 'household_id'
        | 'product_identifier'
        | 'provider_amount_micros'
        | 'currency'
        | 'consent_status'
        | 'effective_at'
        | 'created_at'
      >;
      subscription_observability_alerts: TableDef<
        SubscriptionObservabilityAlertRow,
        | 'id'
        | 'household_id'
        | 'provider_event_id'
        | 'metadata'
        | 'status'
        | 'first_seen_at'
        | 'last_seen_at'
        | 'resolved_at'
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
        'id' | 'created_at' | 'updated_at'
      >;
      notification_states: TableDef<
        NotificationStateRow,
        'id' | 'notification_id' | 'created_at' | 'updated_at'
      >;
      notifications: TableDef<
        NotificationRow,
        'id' | 'version' | 'payload' | 'occurred_at' | 'resolved_at' | 'created_at' | 'updated_at'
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
        | 'last_error'
        | 'created_at'
        | 'updated_at'
      >;
      notification_preferences: TableDef<
        NotificationPreferenceRow,
        | 'created_at'
        | 'updated_at'
        | 'email_enabled'
        | 'quiet_hours_start'
        | 'quiet_hours_end'
        | 'timezone'
      >;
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
      current_entitled_household_ids: {
        Args: Record<string, never>;
        Returns: string[];
      };
      apply_revenuecat_event: {
        Args: {
          p_event_id: string;
          p_event_type: string;
          p_app_user_id: string;
          p_product_id: string;
          p_entitlement_ids: string[];
          p_store: SubscriptionStore;
          p_environment: 'sandbox' | 'production';
          p_provider_customer_id: string | null;
          p_provider_subscription_id: string;
          p_period_type: string | null;
          p_period_start: string | null;
          p_period_end: string | null;
          p_event_at: string | null;
          p_cancel_reason: string | null;
          p_expiration_reason: string | null;
          p_ownership_type: SubscriptionOwnership;
          p_payload: Json;
        };
        Returns: RevenueCatEventResult[];
      };
      subscription_trial_eligible: {
        Args: {
          p_store: SubscriptionStore;
          p_subscription_group: string;
        };
        Returns: boolean;
      };
      transfer_subscription_billing_owner: {
        Args: { p_new_owner_user_id: string };
        Returns: SubscriptionBillingTransferResult[];
      };
      advance_subscription_lifecycle: {
        Args: Record<string, never>;
        Returns: number;
      };
      subscription_billing_retries_due: {
        Args: Record<string, never>;
        Returns: SubscriptionBillingRetryDueRow[];
      };
      record_subscription_webhook_failure: {
        Args: {
          p_provider: SubscriptionProvider;
          p_provider_event_id: string | null;
          p_message: string;
          p_metadata?: Json;
        };
        Returns: null;
      };
      reconcile_subscription_entitlement_drift: {
        Args: Record<string, never>;
        Returns: number;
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
