import type { FamilySharingEvent } from '@mintea/core';
import { checkExportActive } from './exportCancellation';
/** Allowed fields for format version 2. Money stays exact as decimal strings. */
export const ARCHIVE_FIELDS = {
  accounts: ['id', 'name', 'type', 'subtype', 'currency', 'current_balance_cents', 'available_balance_cents', 'limit_cents', 'visibility', 'is_manual', 'is_hidden', 'is_asset', 'include_in_net_worth'],
  balance_history: ['id', 'account_id', 'date', 'balance_cents', 'investment_currency', 'balance_currency'],
  transactions: ['id', 'account_id', 'date', 'authorized_date', 'amount_cents', 'currency', 'description', 'original_description', 'category_id', 'merchant_id', 'notes', 'is_pending', 'is_hidden', 'needs_review', 'has_splits', 'parent_id', 'split_position', 'transfer_pair_id', 'amount_overridden', 'date_overridden', 'category_overridden', 'merchant_overridden', 'review_overridden'],
  family_attributions: ['transaction_id', 'account_id', 'member_user_id'],
  transaction_tags: ['transaction_id', 'tag_id'],
  receipts: ['transaction_id', 'content_type', 'size_bytes', 'description', 'created_at'],
  bank_activity_reviews: ['kind', 'state', 'old_amount_cents', 'old_currency', 'old_date', 'bank_amount_cents', 'bank_currency', 'bank_date', 'applied_transaction_id', 'created_at'],
  category_groups: ['id', 'name', 'type', 'display_order'],
  categories: ['id', 'group_id', 'name', 'icon', 'color', 'system_key', 'display_order', 'exclude_from_budget', 'rollover_enabled'],
  tags: ['id', 'name', 'color'],
  merchants: ['id', 'account_id', 'name', 'default_category_id'],
  investment_holdings: ['id', 'account_id', 'asset_class', 'ticker', 'name', 'currency', 'quantity_micros', 'unit_price_micros', 'price_as_of', 'cost_basis_cents'],
  investment_holding_prices: ['id', 'holding_id', 'price_as_of', 'currency', 'unit_price_micros', 'quantity_micros'],
  investment_open_lots: ['id', 'holding_id', 'purchased_on', 'quantity_micros', 'purchase_cost_cents', 'fees_cents', 'currency'],
  investment_disposals: ['id', 'account_id', 'account_name', 'currency', 'trade_date', 'security_name', 'ticker', 'quantity_micros',
    'gross_proceeds_cents', 'selling_fees_cents', 'cost_basis_cents', 'voided_at', 'created_at', 'updated_at', 'lot_reconciliation'],
  investment_cash_flows: ['id', 'account_id', 'flow_date', 'direction', 'currency', 'amount_cents'],
  savings_goals: ['id', 'name', 'target_cents', 'saved_cents', 'monthly_cents', 'target_date', 'created_at', 'updated_at'],
  savings_contributions: ['id', 'goal_id', 'amount_cents', 'created_at', 'reversed_at'],
  savings_contribution_plans: ['goal_id', 'cadence', 'amount_cents', 'first_due_on', 'next_due_on'],
  savings_contribution_plan_entries: ['goal_id', 'due_on', 'amount_cents', 'contribution_id', 'resolved_at'],
  savings_transfer_receipts: ['id', 'goal_id', 'posted_on', 'amount_cents', 'currency', 'status'],
  family_savings_goals: ['id', 'name', 'target_cents', 'saved_cents', 'currency'],
  family_savings_contributions: ['id', 'goal_id', 'amount_cents', 'recorded_on', 'mine'],
  savings_funding: ['goal_id', 'account_id', 'funding_status', 'allocated_cents', 'observed_on', 'balance_basis'],
  saved_reports: ['id', 'name', 'settings', 'created_at', 'updated_at'],
  activity_saved_searches: ['id', 'name', 'query_text', 'settings'],
  bill_plans: ['id', 'account_id', 'name', 'amount_cents', 'currency', 'cadence', 'anchor_date', 'month_anchor_day', 'state', 'classification', 'review_renewal', 'reviewed_renewal_date', 'cancellation_effective_date', 'subscription_price_history', 'source_payment_id', 'evidence_ids', 'card_account_id', 'statement_date', 'statement_amount_cents', 'statement_minimum_cents', 'statement_planned_cents'],
  bill_occurrences: ['bill_id', 'nominal_date', 'moved_date', 'status', 'ignored_payment_ids'],
  bill_payment_matches: ['bill_id', 'nominal_date', 'transaction_id'],
  subscription_rate_reviews: ['bill_id', 'baseline_cents', 'confirmed_cents', 'first_charge_on', 'currency', 'cadence', 'comparable', 'transaction_id'],
  budget_category_plans: ['id', 'category_id', 'month', 'planned_cents', 'carry_forward_cents', 'bucket_type'],
  budget_month_caps: ['month', 'cap_cents'],
  budget_tag_plans: ['id', 'tag_id', 'month', 'cap_cents', 'created_at', 'updated_at'],
  budget_irregular_targets: ['id', 'category_id', 'start_month', 'due_month', 'due_date', 'target_cents', 'opening_cents', 'series_id', 'repeat_cadence', 'cycle_number'],
  budget_irregular_funding_checks: ['id', 'target_id', 'target_label', 'target_cents', 'target_due_on', 'position', 'previous_entry_id', 'recorded_on', 'balance_cents', 'kind', 'created_at'],
  account_rules: ['id', 'account_id', 'name', 'match_description', 'match_direction', 'match_min_cents', 'match_max_cents', 'match_currency', 'merchant_id', 'category_id', 'tag_id', 'flag_for_review', 'enabled'],
  notification_preferences: ['notification_kind', 'in_app_enabled', 'email_enabled', 'quiet_hours_start', 'quiet_hours_end', 'timezone'],
} as const;

export type ArchiveSection = keyof typeof ARCHIVE_FIELDS;
export type ArchiveValue = string | number | boolean | null | ArchiveValue[] | { [key: string]: ArchiveValue | undefined };
export type ArchiveRow = { [field: string]: ArchiveValue | undefined };
export type ArchiveRows = Record<ArchiveSection, ArchiveRow[]>;

export function canArchiveBill(plan: ArchiveRow, accountIds: ReadonlySet<string>, activeIds: ReadonlySet<string>) {
  const paymentVisible = typeof plan.account_id === 'string' && accountIds.has(plan.account_id);
  if (plan.card_account_id == null) return plan.account_id === null || paymentVisible;
  return typeof plan.card_account_id === 'string' && activeIds.has(plan.card_account_id) &&
    typeof plan.account_id === 'string' && activeIds.has(plan.account_id);
}

/** A payment link is portable only when both records are part of the owner's private archive scope. */
export function archiveBillPaymentScope(access: ArchiveAccess, bills: ArchiveRow[], ledger: ArchiveRow[], includeDetectedSubscriptions = false) {
  const privateAccounts = archiveIds(access.accounts.filter((row) => row.owner_user_id === access.readerId &&
    row.visibility === 'private' && row.is_hidden === false));
  const billAccounts = new Map(bills.filter((row) => row.state === 'tracked' && row.card_account_id == null &&
    (includeDetectedSubscriptions || !(row.classification === 'subscription' && row.source_payment_id)) && archiveReference(row.account_id, privateAccounts))
    .map((row) => [row.id, row.account_id]));
  const paymentAccounts = new Map(ledger.filter((row) => row.is_hidden === false && row.is_pending === false &&
    row.deleted_at == null && row.parent_id == null && row.transfer_pair_id == null && archiveReference(row.account_id, privateAccounts))
    .map((row) => [row.id, row.account_id]));
  return (billId: ArchiveValue | undefined, transactionId: ArchiveValue | undefined) =>
    typeof billId === 'string' && typeof transactionId === 'string' &&
    billAccounts.has(billId) && billAccounts.get(billId) === paymentAccounts.get(transactionId);
}
export type ArchiveLocalPlan = {
  storage: 'current_web_session' | 'secure_device_storage' | 'current_app_session';
  currency: 'USD';
  goals: ArchiveRow[];
  scenario: ArchiveRow | null;
  scenarios: ArchiveRow[];
};
export type ArchiveAccess = {
  readerId: string;
  householdId: string;
  timezone: string;
  currency: string;
  accounts: ArchiveRow[];
  familyGoals: ArchiveRow[];
};

export function projectArchiveAttributions(ledger: ArchiveRow[], rows: ArchiveRow[], access: ArchiveAccess) {
  const sharedIds = archiveIds(access.accounts.filter((row) => row.visibility === 'family'));
  const attributable = new Map(ledger.filter((row) => row.is_hidden === false && !row.parent_id
    && !row.transfer_pair_id && archiveReference(row.account_id, sharedIds)).map((row) => [row.id, row.account_id]));
  // Group within one export without exposing member IDs or stable labels.
  const labels = new Map<string, string>();
  return rows.flatMap(({ transaction_id, account_id, member_user_id }) => {
    if (typeof transaction_id !== 'string' || typeof account_id !== 'string'
      || attributable.get(transaction_id) !== account_id || typeof member_user_id !== 'string' || !member_user_id) return [];
    if (member_user_id === access.readerId) return [{ transaction_id, attributed_to: 'reader' }];
    const label = labels.get(member_user_id) ?? `family_member_${labels.size + 1}`;
    labels.set(member_user_id, label);
    return [{ transaction_id, attributed_to: label }];
  });
}

export type ArchiveSharingHistory = {
  startedAt: string | null;
  events: readonly FamilySharingEvent[];
};

export type PortableSharingHistory = ReturnType<typeof projectArchiveSharingHistory>;

export const ARCHIVE_VERSION = 2;
export const ARCHIVE_LIMIT = 100_000;
export const ARCHIVE_EXCLUSIONS = [
  'Bank connection details, sign-in data, receipt files, and removed or merged-away accounts.',
  'Other members’ private records, device identifiers, notification delivery history, and internal request and category-learning records.',
  'Family report publications, sharing grants, and review assignments tied to the current membership.',
  'Plan edits you haven’t kept and plans stored on another device.',
];

export function isArchiveInteger(field: string) {
  return field.endsWith('_cents') || field.endsWith('_micros');
}

export function archiveInteger(value: ArchiveValue | undefined): string | null {
  if (value === null || value === undefined) return null;
  if (typeof value === 'string' && /^-?(0|[1-9]\d*)$/.test(value)) return value;
  if (typeof value === 'number' && Number.isSafeInteger(value)) return String(value);
  throw new Error('An amount could not be exported exactly. No archive was created.');
}

export function archiveAccessKey(access: ArchiveAccess) {
  return JSON.stringify([access.readerId, access.householdId, access.timezone, access.currency, access.accounts.map((row) =>
    [row.id, row.visibility, row.owner_user_id, row.is_hidden, row.currency, row.type, row.is_asset],
  ).sort((a, b) => String(a[0]).localeCompare(String(b[0]))),
    access.familyGoals.map((row) => [row.id, row.revision]).sort(([a], [b]) => String(a).localeCompare(String(b))),
  ]);
}

export function canArchiveInvestmentCashFlows(account: ArchiveRow) {
  return account.type === 'investment' && account.is_asset === true && account.is_hidden === false;
}

export function canArchiveOpenLots(account: ArchiveRow, readerId: string) {
  return account.type === 'investment' && account.owner_user_id === readerId && account.is_hidden === false;
}

export function assertArchiveAccess(previous: ArchiveAccess, current: ArchiveAccess) {
  if (archiveAccessKey(previous) !== archiveAccessKey(current)) {
    throw new Error('Account access, preferences, a Family goal or your household changed. Prepare the archive again.');
  }
}

export function projectArchiveRows(section: ArchiveSection, rows: ArchiveRow[]): ArchiveRow[] {
  return rows.map((row) => Object.fromEntries(ARCHIVE_FIELDS[section].map((field) => [
    field, isArchiveInteger(field) ? archiveInteger(row[field]) : row[field] ?? null,
  ])));
}

export function archiveIds(rows: ArchiveRow[], key = 'id') {
  return new Set(rows.flatMap((row) => typeof row[key] === 'string' ? [row[key]] : []));
}

export function archiveReference(value: ArchiveValue | undefined, allowed: ReadonlySet<string>) {
  return typeof value === 'string' && allowed.has(value) ? value : null;
}

export function archiveReferences(value: ArchiveValue | undefined, allowed: ReadonlySet<string>) {
  return Array.isArray(value) ? value.flatMap((item) => typeof item === 'string' && allowed.has(item) ? [item] : []) : [];
}

function record(value: ArchiveValue | undefined): ArchiveRow {
  return value && typeof value === 'object' && !Array.isArray(value) ? value : {};
}

function archivedSaleLots(value: ArchiveValue | undefined, ownedHoldings: ReadonlySet<string>) {
  const receipt = record(value);
  if (!['applied', 'undone', 'released'].includes(String(receipt.status)) || !Array.isArray(receipt.allocations)) return null;
  const receiptFields = ['holding_name', 'holding_ticker', 'trade_date', 'security_name', 'ticker', 'currency',
    'quantity_micros', 'statement_basis_cents', 'selected_basis_cents', 'open_quantity_before_micros', 'open_quantity_after_micros',
    'open_basis_before_cents', 'open_basis_after_cents', 'status', 'applied_at', 'closed_at'] as const;
  const allocationFields = ['lot_id', 'purchased_on', 'original_quantity_micros', 'sold_quantity_micros',
    'original_purchase_cost_cents', 'sold_purchase_cost_cents', 'original_fees_cents', 'sold_fees_cents'] as const;
  const selectFields = (part: ArchiveRow, fields: readonly string[]) => Object.fromEntries(fields.map((field) => (
    [field, isArchiveInteger(field) ? archiveInteger(part[field]) : part[field] ?? null]
  )));
  return {
    ...selectFields(receipt, receiptFields),
    holding_id: archiveReference(receipt.holding_id, ownedHoldings),
    allocations: receipt.allocations.map((item) => selectFields(record(item), allocationFields)),
  };
}

function archivedReport(row: ArchiveRow, references: Record<string, ReadonlySet<string>>): ArchiveRow {
  if (!row.settings) return { ...row, settings: null, filters_redacted: false };
  const settings = record(row.settings);
  const filters = record(settings.filters);
  const period = record(settings.period);
  const business = settings.analysis === 'business';
  if (typeof settings.currency !== 'string' || !/^[A-Z]{3}$/.test(settings.currency) ||
      typeof settings.grouping !== 'string' || !['category', 'group', 'merchant', 'account'].includes(settings.grouping) ||
      (settings.analysis !== undefined && !business) ||
      typeof period.preset !== 'string' || !['thisMonth', 'lastMonth', 'last3', 'last12', 'ytd', 'custom'].includes(period.preset)) {
    return { ...row, settings: null, filters_redacted: false };
  }
  if (period.preset === 'custom' && (typeof period.start !== 'string' || typeof period.end !== 'string')) {
    return { ...row, settings: null, filters_redacted: false };
  }
  const safeFilters = Object.fromEntries(Object.entries(references).map(([field, ids]) => [field, archiveReferences(filters[field], ids)]));
  const redacted = Object.keys(references).some((field) => Array.isArray(filters[field]) && filters[field].length !== safeFilters[field]?.length);
  if (business && (redacted || !safeFilters.tagIds?.length || settings.grouping !== 'category')) {
    // Restoring a business view with redacted filters could change which activity it includes.
    return { ...row, settings: null, filters_redacted: redacted };
  }
  return {
    ...row,
    filters_redacted: redacted,
    settings: {
      currency: settings.currency, grouping: settings.grouping,
      ...(business ? { analysis: 'business' } : {}),
      period: period.preset === 'custom' ? { preset: 'custom', start: period.start, end: period.end } : { preset: period.preset },
      filters: safeFilters,
    },
  };
}

function archivedActivitySearch(row: ArchiveRow, references: Record<string, ReadonlySet<string>>): ArchiveRow {
  const settings = record(row.settings);
  const currency = typeof settings.currency === 'string' && /^[A-Z]{3}$/.test(settings.currency) ? settings.currency : null;
  const missing = !row.settings || (Object.hasOwn(settings, 'currency') && !currency) ||
    Object.entries(references).some(([field, allowed]) =>
      !Array.isArray(settings[field]) || settings[field].length !== archiveReferences(settings[field], allowed).length);
  // Keep the authored text, but omit the definition when any reference is
  // missing so it cannot be mistaken for a less restrictive saved search.
  if (missing) return { ...row, settings: null, filters_redacted: true };
  return {
    ...row,
    filters_redacted: false,
    settings: {
      scope: settings.scope, direction: settings.direction, period: settings.period, attributed_to_me: settings.attributedToMe,
      start_date: settings.startDate, end_date: settings.endDate,
      min_cents: archiveInteger(settings.minCents), max_cents: archiveInteger(settings.maxCents),
      ...(currency ? { currency } : {}),
      ...Object.fromEntries(Object.entries(references).map(([field, allowed]) => [field, archiveReferences(settings[field], allowed)])),
    },
  };
}

export function projectArchiveSharingHistory(history: ArchiveSharingHistory, access: ArchiveAccess) {
  const aliases = new Map<string, string>();
  access.accounts.forEach((row, index) => {
    if (typeof row.id === 'string' && row.owner_user_id === access.readerId) aliases.set(row.id, `account_${index + 1}`);
  });
  return {
    recording_started_at: history.startedAt,
    changes: history.events.flatMap((event) => {
      const account_ref = aliases.get(event.account_id);
      return account_ref ? [{
        account_ref, recorded_at: event.recorded_at, visibility: event.visibility, other_members: event.other_members,
      }] : [];
    }),
  };
}

/** Sanitize a prepared snapshot again, including dependencies that could point beyond the account scope. */
export function assembleArchive(
  source: ArchiveRows, access: ArchiveAccess, localPlans: ArchiveLocalPlan, createdAt: string,
  sharingHistory: ArchiveSharingHistory = { startedAt: null, events: [] },
) {
  if (source.investment_disposals.some((row) => row.owner_user_id !== access.readerId)) {
    throw new Error('Could not verify your recorded sales. Prepare the archive again.');
  }
  if (source.budget_irregular_funding_checks.some((row) => row.owner_user_id !== access.readerId)) {
    throw new Error('Could not verify ownership of your funding history. Prepare the archive again.');
  }
  const rows = Object.fromEntries((Object.keys(ARCHIVE_FIELDS) as ArchiveSection[]).map((section) =>
    [section, projectArchiveRows(section, source[section])],
  )) as ArchiveRows;
  const accountIds = archiveIds(access.accounts);
  const scoped = (row: ArchiveRow) => Boolean(archiveReference(row.account_id, accountIds));
  for (const section of ['balance_history', 'transactions', 'investment_holdings', 'account_rules'] as const) {
    if (rows[section].some((row) => !scoped(row))) throw new Error('Account access changed. Prepare the archive again.');
  }
  const investmentAccountIds = archiveIds(access.accounts.filter(canArchiveInvestmentCashFlows));
  if (rows.investment_cash_flows.some((row) => !archiveReference(row.account_id, investmentAccountIds))) {
    throw new Error('Investment account access changed. Prepare the archive again.');
  }
  const holdingIds = archiveIds(rows.investment_holdings);
  const ownedInvestmentAccounts = archiveIds(access.accounts.filter((account) => canArchiveOpenLots(account, access.readerId)));
  const ownedHoldingIds = archiveIds(rows.investment_holdings.filter((row) => archiveReference(row.account_id, ownedInvestmentAccounts)));
  const ownedSaleAccountIds = archiveIds(access.accounts.filter((account) => account.owner_user_id === access.readerId));
  const goalIds = archiveIds(rows.savings_goals);
  const savingsContributions = rows.savings_contributions.filter((row) => archiveReference(row.goal_id, goalIds));
  const contributionGoals = new Map(savingsContributions.map((row) => [row.id, row.goal_id]));
  const planEntries = rows.savings_contribution_plan_entries.filter((row) => archiveReference(row.goal_id, goalIds));
  if (planEntries.some((row) => row.contribution_id !== null && contributionGoals.get(row.contribution_id) !== row.goal_id)) {
    throw new Error('Could not verify your contribution plan history. Prepare the archive again.');
  }
  const sharedGoalIds = archiveIds(access.familyGoals);
  if (rows.family_savings_contributions.some((entry) => !archiveReference(entry.goal_id, sharedGoalIds))) {
    throw new Error('Family goal access changed. Prepare the archive again.');
  }
  const ledger = rows.transactions.filter(scoped);
  const transactionIds = archiveIds(ledger);
  const family_attributions = projectArchiveAttributions(ledger, rows.family_attributions, access);
  const transactionAccounts = new Map(ledger.map((row) => [row.id, row.account_id]));
  const ownedAccounts = archiveIds(access.accounts.filter((account) => account.owner_user_id === access.readerId));
  const ownedTransactionIds = archiveIds(ledger.filter((transaction) => archiveReference(transaction.account_id, ownedAccounts)));
  // transfer_pair_id points at the other transaction. A one-sided or
  // inaccessible partner must not leave another account's ID in the file.
  const partners = new Map(ledger.map((row) => [row.id, row.transfer_pair_id]));
  function pairedTransaction(row: ArchiveRow) {
    const partner = archiveReference(row.transfer_pair_id, transactionIds);
    return partner && typeof row.id === 'string' && partner !== row.id &&
      partners.get(partner) === row.id && transactionAccounts.get(partner) !== row.account_id ? partner : null;
  }
  const categoryIds = archiveIds(rows.categories);
  const tagIds = archiveIds(rows.tags);
  const merchants = rows.merchants.filter((row) => row.account_id === null || scoped(row));
  const merchantIds = archiveIds(merchants);
  const activeAccountIds = archiveIds(access.accounts.filter((row) => row.is_hidden !== true));
  const bills = rows.bill_plans.filter((row) => canArchiveBill(row, accountIds, activeAccountIds));
  const billIds = archiveIds(bills);
  const hasBillPayment = archiveBillPaymentScope(access, bills, ledger);
  const hasRatePayment = archiveBillPaymentScope(access, bills, ledger, true);
  const privateAccountIds = archiveIds(access.accounts.filter(({ visibility, owner_user_id, is_hidden }) =>
    visibility === 'private' && owner_user_id === access.readerId && is_hidden === false));
  const privateBillIds = archiveIds(bills.filter(({ account_id }) => archiveReference(account_id, privateAccountIds)));
  const repeatGroups = new Map<string, string>();
  function repeatGroup(seriesId: ArchiveValue | undefined) {
    if (typeof seriesId !== 'string' || !seriesId) return null;
    const group = repeatGroups.get(seriesId) ?? `repeat_${repeatGroups.size + 1}`;
    repeatGroups.set(seriesId, group);
    return group;
  }
  const account_sharing_history = projectArchiveSharingHistory(sharingHistory, access);
  const sharingReferences = new Set(account_sharing_history.changes.map((event) => event.account_ref));
  const sections = {
    ...rows,
    family_attributions,
    accounts: projectArchiveRows('accounts', access.accounts).map((row, index): ArchiveRow => {
      const account_ref = `account_${index + 1}`;
      return {
        ...row, ownership: access.accounts[index]?.owner_user_id === access.readerId ? 'reader' : 'family_member',
        ...(sharingReferences.has(account_ref) ? { archive_ref: account_ref } : {}),
      };
    }),
    balance_history: rows.balance_history.filter(scoped),
    transactions: ledger.map((row) => ({
      ...row,
      category_id: archiveReference(row.category_id, categoryIds),
      merchant_id: archiveReference(row.merchant_id, merchantIds),
      parent_id: transactionAccounts.get(row.parent_id) === row.account_id ? row.parent_id : null,
      split_position: transactionAccounts.get(row.parent_id) === row.account_id ? row.split_position : null,
      transfer_pair_id: pairedTransaction(row),
    })),
    transaction_tags: rows.transaction_tags.filter((row) => archiveReference(row.transaction_id, transactionIds) && archiveReference(row.tag_id, tagIds)),
    receipts: rows.receipts.filter((row) => archiveReference(row.transaction_id, ownedTransactionIds)),
    bank_activity_reviews: rows.bank_activity_reviews.map((row) => ({
      ...row, applied_transaction_id: archiveReference(row.applied_transaction_id, ownedTransactionIds),
    })),
    budget_tag_plans: rows.budget_tag_plans.map((row) => ({ ...row, tag_id: archiveReference(row.tag_id, tagIds), currency: 'USD' })),
    budget_irregular_targets: rows.budget_irregular_targets.map((row) => ({ ...row, series_id: repeatGroup(row.series_id) })),
    merchants: merchants.map((row) => ({ ...row, default_category_id: archiveReference(row.default_category_id, categoryIds) })),
    investment_holdings: rows.investment_holdings.filter(scoped),
    investment_holding_prices: rows.investment_holding_prices.filter((row) => archiveReference(row.holding_id, holdingIds)),
    investment_open_lots: rows.investment_open_lots.filter((row) => archiveReference(row.holding_id, ownedHoldingIds)),
    investment_disposals: rows.investment_disposals.map((row) => ({
      ...row, account_id: archiveReference(row.account_id, ownedSaleAccountIds),
      lot_reconciliation: archivedSaleLots(row.lot_reconciliation, ownedHoldingIds),
    })),
    family_savings_goals: projectArchiveRows('family_savings_goals', access.familyGoals.map((goal) => ({ ...goal, currency: 'USD' }))),
    savings_contributions: savingsContributions,
    savings_contribution_plans: rows.savings_contribution_plans.filter((row) => archiveReference(row.goal_id, goalIds)),
    savings_contribution_plan_entries: planEntries.map((row) => ({
      ...row, decision: row.contribution_id === null ? 'skipped' : 'recorded',
    })),
    savings_transfer_receipts: rows.savings_transfer_receipts.filter((row) => archiveReference(row.goal_id, goalIds)),
    savings_funding: rows.savings_funding.filter((row) => archiveReference(row.goal_id, goalIds)).map((row) => scoped(row) ? row : {
      goal_id: row.goal_id, account_id: null, funding_status: 'account-unavailable', allocated_cents: null, observed_on: null, balance_basis: null,
    }),
    saved_reports: rows.saved_reports.map((row) => archivedReport(row, {
      accountIds, categoryIds: new Set([...categoryIds, 'uncategorized']), merchantIds, tagIds,
    })),
    activity_saved_searches: rows.activity_saved_searches.map((row) => archivedActivitySearch(row, {
      accountIds, categoryIds, merchantIds, tagIds,
    })),
    bill_plans: bills.map((row) => ({
      ...row,
      source_payment_id: archiveReference(row.source_payment_id, transactionIds),
      evidence_ids: archiveReferences(row.evidence_ids, transactionIds),
      subscription_price_history: Array.isArray(row.subscription_price_history)
        ? row.subscription_price_history.map((entry) => {
          const period = record(entry);
          return { before: typeof period.before === 'string' ? period.before : null, amount_cents: archiveInteger(period.amount_cents) };
        })
        : [],
    })),
    bill_occurrences: rows.bill_occurrences.filter((row) => archiveReference(row.bill_id, billIds)).map((row) => ({ ...row, ignored_payment_ids: archiveReferences(row.ignored_payment_ids, transactionIds) })),
    bill_payment_matches: rows.bill_payment_matches.filter(({ bill_id, nominal_date, transaction_id }) =>
      typeof nominal_date === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(nominal_date) && hasBillPayment(bill_id, transaction_id)),
    subscription_rate_reviews: rows.subscription_rate_reviews.filter(({ bill_id }) => archiveReference(bill_id, privateBillIds))
      .map((row) => ({ ...row, transaction_id: hasRatePayment(row.bill_id, row.transaction_id) ? row.transaction_id : null })),
    account_rules: rows.account_rules.filter(scoped).map((row) => ({
      ...row, category_id: archiveReference(row.category_id, categoryIds), merchant_id: archiveReference(row.merchant_id, merchantIds),
      tag_id: archiveReference(row.tag_id, tagIds),
    })),
  };
  const { notification_preferences, ...records } = sections;
  return {
    format: 'mintea-portable-archive', version: ARCHIVE_VERSION, created_at: createdAt,
    scope: { accounts: 'readable_active_accounts', dates: 'all', reporting_time_zone: access.timezone },
    encoding: { money: 'base_10_integer_minor_units', micros: 'base_10_integer_millionths' },
    excluded: ARCHIVE_EXCLUSIONS,
    data: { ...records, account_sharing_history, preferences: { preferred_currency: access.currency ?? null, notifications: notification_preferences }, local_plan: localPlans },
  };
}

export async function readArchivePages<Row extends ArchiveRow>(options: {
  keys: string[];
  load: (cursor?: string[]) => Promise<Row[]>;
  onPage: (count: number) => void;
  signal: AbortSignal;
}): Promise<Row[]> {
  const rows: Row[] = [];
  let cursor: string[] | undefined;
  for (;;) {
    checkExportActive(options.signal);
    const page = await options.load(cursor);
    checkExportActive(options.signal);
    if (page.length === 0) return rows;
    for (const row of page) {
      const values = options.keys.map((key) => row[key]);
      if (!values.every((value): value is string => typeof value === 'string' && /^[a-zA-Z0-9_-]+$/.test(value)) ||
          (cursor && cursor.join('\0') >= values.join('\0'))) {
        throw new Error('These records changed while loading. Prepare the archive again.');
      }
      cursor = values;
    }
    options.onPage(page.length);
    rows.push(...page);
  }
}
