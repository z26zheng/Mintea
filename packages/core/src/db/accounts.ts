import type { MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import { unwrap } from './client';
import type {
  AccountMergeHistoryEntry,
  AccountMergePreviewRow,
  AccountMergeReview,
  AccountRow,
  AccountVisibility,
  AccountType,
  BankConnection,
  ManualAccountRecoveryReview,
  ManualAccountRemovalReview,
  RecentManualAccountRemoval,
} from '../types/database';
import type { AccountWithInstitution } from '../domain/accounts';
import { readAccountPages } from '../domain/accountPages';
import { ensurePageReadActive, readExportPages } from '../domain/exportPages';
import { isAssetType } from '../domain/accounts';
import { isBalanceRefreshUnsupported, isPlaidSetupPending, isUnsupportedBankConnection } from '../domain/connectionHealth';
import { manualAccountContribution } from '../domain/manualAccounts';
import { isValidIsoDate, toIsoDateInTimeZone, type IsoDate } from '../domain/dates';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function fetchAccounts(
  client: MinteaClient,
  signal?: RequestSignal,
): Promise<AccountRow[]> {
  return readAccountPages<AccountRow>(async (offset, limit) => {
    ensurePageReadActive(signal);
    let query = client.from('accounts').select('*', { count: 'exact' })
      .is('deleted_at', null).order('display_order').order('name').order('id')
      .range(offset, offset + limit - 1);
    if (signal) query = query.abortSignal(signal);
    const page = await query;
    ensurePageReadActive(signal);
    return { rows: unwrap(page), count: page.count };
  }, (row) => row.id);
}

export async function fetchPlaidItems(
  client: MinteaClient,
  signal?: RequestSignal,
  { includeEnvironment = false, includeInitialHistory = false }:
    { includeEnvironment?: boolean; includeInitialHistory?: boolean } = {},
): Promise<BankConnection[]> {
  const legacyReader = 'get_visible_bank_connections';
  const defaultReader = includeEnvironment ? 'get_visible_bank_connections_with_environment' : legacyReader;
  const historyReader = 'get_visible_bank_connections_with_history';
  let reader: typeof defaultReader | typeof historyReader = includeInitialHistory ? historyReader : defaultReader;
  return readExportPages(async (cursor, size) => {
    for (;;) {
      let request = client.rpc(reader, {}).order('id').limit(size);
      if (cursor) request = request.gt('id', cursor);
      const result = await (signal ? request.abortSignal(signal) : request);
      if (cursor || reader === legacyReader || !result.error || !['PGRST202', '42883'].includes(result.error.code)) {
        return unwrap(result);
      }
      reader = reader === historyReader ? defaultReader : legacyReader;
    }
  }, undefined, { signal });
}

/** Labels a Plaid connection with the returning-user phone supplied to Link. */
export async function updatePlaidItemPhone(
  client: MinteaClient,
  reviewed: Pick<BankConnection, 'id' | 'owner_user_id' | 'household_id' | 'plaid_phone_number'>,
  phoneNumber: string | null,
): Promise<boolean> {
  const { data, error } = await client.rpc('set_reviewed_plaid_phone', {
    p_item_id: reviewed.id,
    p_owner_id: reviewed.owner_user_id,
    p_household_id: reviewed.household_id,
    p_expected_phone: reviewed.plaid_phone_number,
    p_phone: phoneNumber,
  });
  if (error) throw new Error('The phone label couldn’t be saved. Try again.');
  return data === true;
}

/**
 * Joins accounts to their institution in JS rather than with a PostgREST
 * embedded select. There are only ever a handful of Items, and this keeps the
 * two result sets independently cacheable — a balance refresh doesn't
 * invalidate institution metadata.
 */
export function attachInstitutions(
  accounts: AccountRow[],
  items: BankConnection[],
): AccountWithInstitution[] {
  const byId = new Map(items.map((item) => [item.id, item]));

  return accounts.map((account) => {
    const item = account.plaid_item_id
      ? byId.get(account.plaid_item_id)
      : undefined;

    return {
      ...account,
      institution: item
        ? {
            id: item.plaid_institution_id,
            environment: item.plaid_environment ?? null,
            name: item.institution_name,
            logo: item.institution_logo,
            phoneNumber: item.plaid_phone_number,
            status: item.status,
            unsupported: isUnsupportedBankConnection(item),
            balanceRefreshUnsupported: isBalanceRefreshUnsupported(item),
            setupPending: isPlaidSetupPending(item),
            errorMessage: item.error_message,
            lastSyncedAt: item.last_synced_at,
          }
        : null,
    };
  });
}

export type CreateManualAccountInput = {
  householdId: string;
  requestId: string;
  name: string;
  type: AccountType;
  subtype?: string | null;
  /** A positive amount held or owed. A negative amount is an overdraft or credit. */
  balanceCents: number;
  isAsset?: boolean;
  currency: string;
  /** Set when the form offers an explicit choice alongside the household default. */
  expectedDefaultCurrency?: string;
  visibility?: AccountVisibility;
  expectedReaders?: string[];
};

export async function fetchManualAccountCurrency(client: MinteaClient, householdId: string): Promise<string> {
  const result = unwrap(await client.from('households').select('default_currency').eq('id', householdId).single());
  return result.default_currency;
}

export async function createManualAccount(client: MinteaClient, input: CreateManualAccountInput, signal?: RequestSignal): Promise<AccountRow> {
  rejectPaymentCardText(input.name, input.subtype);
  const isAsset = input.isAsset ?? isAssetType(input.type);
  const parameters = {
    p_household_id: input.householdId,
    p_request_id: input.requestId,
    p_name: input.name,
    p_type: input.type,
    p_is_asset: isAsset,
    p_balance_cents: manualAccountContribution(input.balanceCents, isAsset),
    p_currency: input.currency,
    p_visibility: input.visibility ?? 'private',
    ...(input.subtype == null ? {} : { p_subtype: input.subtype }),
  };
  const request = input.expectedDefaultCurrency || input.expectedReaders
    ? client.rpc('create_manual_account_in_currency', {
      ...parameters,
      p_expected_default_currency: input.expectedDefaultCurrency ?? input.currency,
      ...(input.expectedReaders ? { p_expected_readers: input.expectedReaders } : {}),
    }) : client.rpc('create_manual_account', parameters);
  return unwrap(await (signal ? request.abortSignal(signal) : request).single());
}

export async function updateAccount(
  client: MinteaClient,
  id: string,
  patch: Partial<
    Pick<
      AccountRow,
      | 'name'
      | 'type'
      | 'subtype'
      | 'is_asset'
      | 'is_hidden'
      | 'include_in_net_worth'
      | 'display_order'
      | 'current_balance_cents'
      | 'visibility'
    >
  >,
  expectedUpdatedAt?: string,
): Promise<AccountRow> {
  rejectPaymentCardText(patch.name, patch.subtype);
  const request = client.from('accounts').update(patch).eq('id', id);
  if (expectedUpdatedAt) request.eq('updated_at', expectedUpdatedAt);
  const result = await request.select().maybeSingle();
  if (result.error) throw new Error(result.error.message);
  if (!result.data) throw new Error('The account changed while you were editing. Reload to see the latest details.');
  return result.data;
}

/** Update manual details and record a changed balance as one transaction. */
export async function saveManualAccount(
  client: MinteaClient,
  account: Pick<AccountRow, 'id' | 'updated_at' | 'is_asset'>,
  patch: { name?: string; balanceCents?: number },
): Promise<AccountRow> {
  rejectPaymentCardText(patch.name);
  return unwrap(await client.rpc('save_manual_account', {
    p_account_id: account.id,
    p_expected_updated_at: account.updated_at,
    ...(patch.name === undefined ? {} : { p_name: patch.name }),
    ...(patch.balanceCents === undefined ? {} : {
      p_balance_cents: manualAccountContribution(patch.balanceCents, account.is_asset),
    }),
  }).single());
}

/** Save an optional credit limit with the owner's reviewed manual card edits. */
export async function saveManualCardAccount(
  client: MinteaClient,
  account: Pick<AccountRow, 'id' | 'updated_at' | 'currency'>,
  patch: { name?: string; balanceCents?: number; limitCents: number | null },
): Promise<AccountRow> {
  rejectPaymentCardText(patch.name);
  return unwrap(await client.rpc('save_manual_card_account', {
    p_account_id: account.id,
    p_expected_updated_at: account.updated_at,
    p_expected_currency: account.currency,
    p_limit_cents: patch.limitCents,
    ...(patch.name === undefined ? {} : { p_name: patch.name }),
    ...(patch.balanceCents === undefined ? {} : {
      p_balance_cents: manualAccountContribution(patch.balanceCents, false),
    }),
  }).single());
}

export function setManualBalance(client: MinteaClient, account: AccountRow, balanceCents: number): Promise<AccountRow> {
  return saveManualAccount(client, account, { balanceCents });
}

/**
 * The household's current calendar date.
 *
 * Snapshots are keyed on this, not on UTC and not on the device zone: for a
 * user in the Americas, UTC is already tomorrow by late afternoon, which would
 * file today's balance under tomorrow's date.
 */
export async function householdToday(
  client: MinteaClient,
  householdId: string,
): Promise<IsoDate> {
  const household = unwrap(
    await client
      .from('households')
      .select('timezone')
      .eq('id', householdId)
      .single(),
  );

  return toIsoDateInTimeZone(new Date(), household.timezone);
}

export async function recordBalanceSnapshot(
  client: MinteaClient,
  input: {
    householdId: string;
    accountId: string;
    balanceCents: number;
    date?: string;
  },
): Promise<void> {
  let date = input.date;

  if (!date) {
    const household = unwrap(
      await client
        .from('households')
        .select('timezone')
        .eq('id', input.householdId)
        .single(),
    );

    date = toIsoDateInTimeZone(new Date(), household.timezone);
  }

  const { error } = await client.from('account_balances').upsert(
    {
      household_id: input.householdId,
      account_id: input.accountId,
      date,
      balance_cents: input.balanceCents,
    },
    { onConflict: 'account_id,date' },
  );

  if (error) throw new Error(error.message);
}

/**
 * Removes one account from Mintea without disconnecting sibling accounts on
 * the same Plaid Item. The database keeps tombstones for the account and its
 * transactions so Plaid sync cannot make them silently reappear.
 */
export async function softDeleteAccount(
  client: MinteaClient,
  id: string,
): Promise<void> {
  const { error } = await client.rpc('soft_delete_account', {
    p_account_id: id,
  });

  if (error) throw new Error(error.message);
}

/** Read the current removal impact directly. Counts overlap for hidden entries. */
export async function previewManualAccountRemoval(client: MinteaClient, accountId: string): Promise<ManualAccountRemovalReview> {
  const { data, error } = await client.rpc('preview_manual_account_removal_v2', { p_account_id: accountId }).maybeSingle();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  if (!data) throw new Error('Only the owner of an available manual account can review its removal.');
  return data;
}

export async function removeReviewedManualAccount(
  client: MinteaClient, accountId: string, review: Pick<ManualAccountRemovalReview, 'revision'>,
): Promise<void> {
  const { error } = await client.rpc('remove_reviewed_manual_account_v2', { p_account_id: accountId, p_revision: review.revision });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
}

export async function listRecentManualAccountRemovals(
  client: MinteaClient, before: Pick<RecentManualAccountRemoval, 'id' | 'removed_at'> | null, signal?: RequestSignal,
) {
  let request = client.rpc('recent_manual_account_removals', before
    ? { p_before_id: before.id, p_before_at: before.removed_at } : {});
  if (signal) request = request.abortSignal(signal);
  const rows = unwrap(await request);
  const removals = rows.slice(0, 20);
  return { removals, next: rows.length > removals.length ? removals.at(-1) : undefined };
}

export async function previewManualAccountRecovery(client: MinteaClient, id: string, signal?: RequestSignal) {
  let request = client.rpc('preview_manual_account_recovery', { p_id: id });
  if (signal) request = request.abortSignal(signal);
  const { data, error } = await request.maybeSingle();
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}

export async function restoreReviewedManualAccount(
  client: MinteaClient, review: Pick<ManualAccountRecoveryReview, 'id' | 'account_revision'>,
) {
  const { data, error } = await client.rpc('restore_reviewed_manual_account', {
    p_id: review.id, p_account_revision: review.account_revision,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}

// A review without the new overlap details cannot describe what will be
// archived. Never silently fall back to an older preview for an irreversible merge.
function checkBalanceReview(review: AccountMergeReview) {
  const validDates = (count: number, dates: string[]) =>
    Number.isSafeInteger(count) && count >= 0 && Array.isArray(dates) && dates.length === Math.min(count, 3) &&
    dates.every((date, index) => typeof date === 'string' && isValidIsoDate(date) && (!index || date < dates[index - 1]!));
  const { verified_balance_matches: matches, verified_balance_conflicts: conflicts,
    verified_balance_match_dates: matchingDates, verified_balance_conflict_dates: conflictDates } = review;
  if (!Number.isSafeInteger(review.source_balance_count) || !Number.isSafeInteger(review.balance_dates_to_copy) ||
      review.balance_dates_to_copy < 0 || !validDates(matches, matchingDates) || !validDates(conflicts, conflictDates) ||
      matchingDates.some((date) => conflictDates.includes(date)) ||
      matches + conflicts > review.source_balance_count - review.balance_dates_to_copy) {
    throw new Error('Could not verify overlapping balances. Refresh both accounts and preview the merge again.');
  }
}

export async function previewAccountMerge(
  client: MinteaClient,
  input: { sourceAccountId: string; destinationAccountId: string },
): Promise<AccountMergeReview> {
  const preview = unwrap(
    await client.rpc('review_duplicate_account_merge', {
      p_source_account_id: input.sourceAccountId,
      p_destination_account_id: input.destinationAccountId,
    }),
  );

  if (!preview?.revision) throw new Error('Could not preview this account merge');
  checkBalanceReview(preview);
  return preview;
}

export async function pendingMergeDisconnects(client: MinteaClient) {
  return unwrap(await client.rpc('pending_merge_disconnects', {}));
}

export async function listAccountMergeHistory(
  client: MinteaClient, householdId: string, before: Pick<AccountMergeHistoryEntry, 'merged_at' | 'source_id'> | null,
  signal?: RequestSignal,
) {
  let request = client.rpc('read_owned_merge_history', {
    p_household_id: householdId,
    ...(before ? { p_before_at: before.merged_at, p_before_id: before.source_id } : {}),
  });
  if (signal) request = request.abortSignal(signal);
  const rows = unwrap(await request);
  const entries = rows.slice(0, 20);
  return { entries, next: rows.length > entries.length ? entries.at(-1) ?? null : null };
}

export async function mergeDuplicateAccounts(
  client: MinteaClient,
  input: {
    sourceAccountId: string; destinationAccountId: string;
    review: AccountMergeReview; disconnectItemId?: string;
    verifiedBalanceRevision?: string;
  },
): Promise<AccountMergePreviewRow> {
  checkBalanceReview(input.review);
  const retain = input.verifiedBalanceRevision !== undefined;
  if (retain && (!input.verifiedBalanceRevision || input.verifiedBalanceRevision !== input.review.revision ||
      input.review.verified_balance_matches === 0)) {
    throw new Error('Review the matching balance dates again before merging.');
  }
  const rows = unwrap(
    await client.rpc(retain ? 'merge_duplicate_accounts_with_balances' : 'merge_duplicate_accounts', {
      p_source_account_id: input.sourceAccountId,
      p_destination_account_id: input.destinationAccountId,
      p_review: input.review,
      ...(input.disconnectItemId ? { p_disconnect_item_id: input.disconnectItemId } : {}),
    }),
  );

  const result = rows[0];
  if (!result) throw new Error('Could not merge these accounts');
  return result;
}
