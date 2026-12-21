import type { MinteaClient } from './client';
import { unwrap } from './client';
import type {
  AccountMergePreviewRow,
  AccountRow,
  AccountVisibility,
  AccountType,
  PlaidItemRow,
} from '../types/database';
import type { AccountWithInstitution } from '../domain/accounts';
import { isAssetType } from '../domain/accounts';
import { toIsoDateInTimeZone, type IsoDate } from '../domain/dates';
import type { FinancialView } from '../domain/familyView';

export async function fetchAccounts(
  client: MinteaClient,
  view: FinancialView = 'my',
): Promise<AccountRow[]> {
  let query = client
      .from('accounts')
      .select('*')
      .is('deleted_at', null)
      .order('display_order', { ascending: true })
      .order('name', { ascending: true });
  if (view === 'family') query = query.eq('visibility', 'family');
  return unwrap(await query);
}

export async function fetchPlaidItems(
  client: MinteaClient,
  view: FinancialView = 'my',
): Promise<PlaidItemRow[]> {
  if (view === 'family') {
    const accounts = unwrap(
      await client
        .from('accounts')
        .select('plaid_item_id')
        .eq('visibility', 'family')
        .is('deleted_at', null)
        .not('plaid_item_id', 'is', null),
    );
    const itemIds = [
      ...new Set(
        accounts
          .map((row) => row.plaid_item_id)
          .filter((id): id is string => Boolean(id)),
      ),
    ];
    if (itemIds.length === 0) return [];
    return unwrap(await client.from('plaid_items').select('*').in('id', itemIds));
  }
  return unwrap(await client.from('plaid_items').select('*'));
}

/** Labels a Plaid connection with the returning-user phone supplied to Link. */
export async function updatePlaidItemPhone(
  client: MinteaClient,
  itemId: string,
  phoneNumber: string,
): Promise<PlaidItemRow> {
  return unwrap(
    await client
      .from('plaid_items')
      .update({ plaid_phone_number: phoneNumber })
      .eq('id', itemId)
      .select()
      .single(),
  );
}

/**
 * Joins accounts to their institution in JS rather than with a PostgREST
 * embedded select. There are only ever a handful of Items, and this keeps the
 * two result sets independently cacheable — a balance refresh doesn't
 * invalidate institution metadata.
 */
export function attachInstitutions(
  accounts: AccountRow[],
  items: PlaidItemRow[],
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
            name: item.institution_name,
            logo: item.institution_logo,
            phoneNumber: item.plaid_phone_number,
            status: item.status,
            errorMessage: item.error_message,
            lastSyncedAt: item.last_synced_at,
          }
        : null,
    };
  });
}

export type CreateManualAccountInput = {
  householdId: string;
  name: string;
  type: AccountType;
  subtype?: string | null;
  /**
   * What the account is worth as a positive number. The signed net-worth
   * contribution is derived from `isAsset`, so callers never deal with signs.
   */
  balanceCents: number;
  isAsset?: boolean;
  currency?: string;
  visibility?: AccountVisibility;
};

export async function createManualAccount(
  client: MinteaClient,
  input: CreateManualAccountInput,
): Promise<AccountRow> {
  const isAsset = input.isAsset ?? isAssetType(input.type);
  const signedBalance = isAsset
    ? Math.abs(input.balanceCents)
    : -Math.abs(input.balanceCents);

  const account = unwrap(
    await client
      .from('accounts')
      .insert({
        household_id: input.householdId,
        name: input.name,
        type: input.type,
        subtype: input.subtype ?? null,
        currency: input.currency ?? 'USD',
        current_balance_cents: signedBalance,
        is_asset: isAsset,
        is_manual: true,
        ...(input.visibility ? { visibility: input.visibility } : {}),
      })
      .select()
      .single(),
  );

  // Seed today's snapshot so the account appears on the net worth chart
  // immediately rather than after the first nightly sync.
  await recordBalanceSnapshot(client, {
    householdId: input.householdId,
    accountId: account.id,
    balanceCents: signedBalance,
  });

  return account;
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
      | 'limit_cents'
      | 'visibility'
    >
  >,
): Promise<AccountRow> {
  return unwrap(
    await client.from('accounts').update(patch).eq('id', id).select().single(),
  );
}

/**
 * Updates a manual account's balance and records the snapshot, so the net worth
 * history reflects the change from today forward.
 */
export async function setManualBalance(
  client: MinteaClient,
  account: AccountRow,
  balanceCents: number,
): Promise<AccountRow> {
  const signed = account.is_asset
    ? Math.abs(balanceCents)
    : -Math.abs(balanceCents);

  const updated = await updateAccount(client, account.id, {
    current_balance_cents: signed,
  });

  await recordBalanceSnapshot(client, {
    householdId: account.household_id,
    accountId: account.id,
    balanceCents: signed,
  });

  return updated;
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

export async function previewAccountMerge(
  client: MinteaClient,
  input: { sourceAccountId: string; destinationAccountId: string },
): Promise<AccountMergePreviewRow> {
  const rows = unwrap(
    await client.rpc('account_merge_preview', {
      p_source_account_id: input.sourceAccountId,
      p_destination_account_id: input.destinationAccountId,
    }),
  );

  const preview = rows[0];
  if (!preview) throw new Error('Could not preview this account merge');
  return preview;
}

export async function mergeDuplicateAccounts(
  client: MinteaClient,
  input: { sourceAccountId: string; destinationAccountId: string },
): Promise<AccountMergePreviewRow> {
  const rows = unwrap(
    await client.rpc('merge_duplicate_accounts', {
      p_source_account_id: input.sourceAccountId,
      p_destination_account_id: input.destinationAccountId,
    }),
  );

  const result = rows[0];
  if (!result) throw new Error('Could not merge these accounts');
  return result;
}
