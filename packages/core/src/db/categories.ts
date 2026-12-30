import type { MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import { unwrap } from './client';
import { readExportPages } from '../domain/exportPages';
import type {
  CategoryGroupRow,
  CategoryRow,
  CategoryType,
  MerchantRow,
  TagRow,
} from '../types/database';

/** A category group with its categories attached, ordered for display. */
export type CategoryTreeNode = CategoryGroupRow & {
  categories: CategoryRow[];
};

export async function fetchCategories(
  client: MinteaClient,
): Promise<CategoryRow[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let query = client.from('categories').select('*').order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
  return rows.sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function fetchCategoryGroups(
  client: MinteaClient,
): Promise<CategoryGroupRow[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let query = client.from('category_groups').select('*').order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
  return rows.sort((a, b) => a.display_order - b.display_order || a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function buildCategoryTree(
  groups: CategoryGroupRow[],
  categories: CategoryRow[],
): CategoryTreeNode[] {
  const byGroup = new Map<string, CategoryRow[]>();

  for (const category of categories) {
    const bucket = byGroup.get(category.group_id);
    if (bucket) bucket.push(category);
    else byGroup.set(category.group_id, [category]);
  }

  return groups.map((group) => ({
    ...group,
    categories: byGroup.get(group.id) ?? [],
  }));
}

export const findSystemCategory = (
  categories: CategoryRow[],
  key: string,
): CategoryRow | undefined => categories.find((c) => c.system_key === key);

export async function createCategory(
  client: MinteaClient,
  input: {
    householdId: string;
    groupId: string;
    name: string;
    icon?: string;
    color?: string | null;
  },
): Promise<CategoryRow> {
  rejectPaymentCardText(input.name);
  return unwrap(
    await client
      .from('categories')
      .insert({
        household_id: input.householdId,
        group_id: input.groupId,
        name: input.name,
        icon: input.icon ?? '💸',
        color: input.color ?? null,
      })
      .select()
      .single(),
  );
}

export async function updateCategory(
  client: MinteaClient,
  id: string,
  patch: Partial<
    Pick<
      CategoryRow,
      | 'name'
      | 'icon'
      | 'color'
      | 'group_id'
      | 'display_order'
      | 'exclude_from_budget'
      | 'rollover_enabled'
    >
  >,
  revision?: string,
  signal?: Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0],
): Promise<CategoryRow> {
  rejectPaymentCardText(patch.name);
  let query = client.from('categories').update(patch).eq('id', id);
  if (revision) query = query.eq('updated_at', revision);
  const selection = query.select();
  const { data, error } = await (signal ? selection.abortSignal(signal) : selection).maybeSingle();
  if (error) throw new Error(error.message);
  if (!data) throw new Error('This category changed. Refresh and reopen it before saving.');
  return data;
}

export async function deleteCategory(
  client: MinteaClient,
  category: Pick<CategoryRow, 'id' | 'updated_at'>,
  reassignTo: string | null,
): Promise<void> {
  const { error } = await client.rpc('delete_category_with_reassignment', {
    p_category_id: category.id,
    p_expected_updated_at: category.updated_at,
    p_reassign_to: reassignTo,
  });
  if (error) throw new Error(error.message);
}

export async function createCategoryGroup(
  client: MinteaClient,
  input: {
    householdId: string;
    name: string;
    type: CategoryType;
    displayOrder?: number;
  },
): Promise<CategoryGroupRow> {
  rejectPaymentCardText(input.name);
  return unwrap(
    await client
      .from('category_groups')
      .insert({
        household_id: input.householdId,
        name: input.name,
        type: input.type,
        display_order: input.displayOrder ?? 0,
      })
      .select()
      .single(),
  );
}

export async function updateCategoryGroup(
  client: MinteaClient,
  id: string,
  changes: { name?: string; type?: CategoryType },
  expected: Pick<CategoryGroupRow, 'name' | 'type'>,
): Promise<CategoryGroupRow> {
  rejectPaymentCardText(changes.name);
  if (!id || typeof expected?.name !== 'string' || typeof expected.type !== 'string') {
    throw new Error('This group changed. Refresh and reopen it before saving.');
  }
  const { data, error } = await client.rpc('update_reviewed_category_group', {
    p_group_id: id, p_expected_name: expected.name, p_expected_type: expected.type,
    p_name: changes.name ?? expected.name, p_type: changes.type ?? expected.type,
  }).maybeSingle();
  if (error) throw new Error(error.message);
  if (data?.id !== id) throw new Error('This group changed. Refresh and reopen it before saving.');
  return data;
}

/**
 * Removes a group, moving its categories to `moveToGroupId`.
 *
 * Goes through a SQL function rather than a plain delete: `categories.group_id`
 * cascades, so deleting a group directly destroys every category in it and
 * silently uncategorises every transaction that used them. The function
 * refuses unless the group is empty or its categories have somewhere to go.
 *
 * Returns how many categories moved.
 */
export async function deleteCategoryGroup(
  client: MinteaClient,
  group: Pick<CategoryGroupRow, 'id' | 'name' | 'type'>,
  moveToGroupId: string | null,
  categoryCount: number,
): Promise<number> {
  const { data, error } = await client.rpc('delete_reviewed_category_group', {
    p_group_id: group.id,
    p_move_to_group_id: moveToGroupId,
    p_expected_name: group.name,
    p_expected_type: group.type,
    p_expected_count: categoryCount,
  });

  if (error) throw new Error(error.message);
  return data ?? 0;
}

/** Applies a whole ordering at once, so the list never shows duplicate positions. */
export async function reorderCategoryGroups(
  client: MinteaClient,
  orderedIds: string[],
): Promise<number> {
  const { data, error } = await client.rpc('reorder_category_groups', {
    p_group_ids: orderedIds,
  });

  if (error) throw new Error(error.message);
  return data ?? 0;
}

// ----------------------------------------------------------------- merchants

async function fetchMerchantCatalog(client: MinteaClient, accountId?: string): Promise<MerchantRow[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let query = client.from('merchants').select('*').order('id').limit(size);
    if (accountId) query = query.eq('account_id', accountId);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export function fetchMerchants(client: MinteaClient): Promise<MerchantRow[]> {
  return fetchMerchantCatalog(client);
}

/** Only the visible merchant catalog belonging to the reviewed account. */
export function fetchAccountMerchants(client: MinteaClient, accountId: string): Promise<MerchantRow[]> {
  return fetchMerchantCatalog(client, accountId);
}

export async function fetchTransactionMerchantOptions(
  client: MinteaClient,
  transactionId: string,
): Promise<MerchantRow[]> {
  const rows = await readExportPages(async (cursor, size) => {
    let query = client.rpc('transaction_merchant_options', { p_transaction_id: transactionId }).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    return unwrap(await query);
  });
  return rows.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function resolveTransactionMerchant(
  client: MinteaClient,
  transactionId: string,
  name: string,
  merchantId?: string,
): Promise<MerchantRow> {
  rejectPaymentCardText(name);
  const [merchant] = unwrap(
    await client.rpc('merchant_for_transaction', {
      p_transaction_id: transactionId,
      p_name: name,
      p_shared_merchant_id: merchantId,
    }),
  );
  if (!merchant) throw new Error('Could not choose a merchant');
  return merchant;
}
