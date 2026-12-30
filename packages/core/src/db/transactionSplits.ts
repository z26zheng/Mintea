import type { MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import type { Cents } from '../domain/money';
import type { TransactionRow } from '../types/database';

export type SplitPart = {
  id?: string;
  amountCents: Cents;
  categoryId: string | null;
  description?: string;
};
type TransactionRevision = Pick<TransactionRow, 'id' | 'updated_at'> & { description?: string };

export async function saveTransactionSplitEdit(
  client: MinteaClient,
  parent: TransactionRevision,
  children: readonly TransactionRevision[],
  parts: SplitPart[],
): Promise<TransactionRow[]> {
  // An omitted description preserves the server's current text for a
  // retained child. Do not retransmit an unchanged legacy value.
  const descriptions = new Map(children.map(child => [child.id, child.description]));
  const reviewedParts = parts.map(({ id, amountCents, categoryId, description }) => {
    const unchanged = id != null && descriptions.get(id) === description;
    if (!unchanged) rejectPaymentCardText(description);
    return { id, amount_cents: amountCents, category_id: categoryId, description: unchanged ? undefined : description };
  });
  const { data, error } = await client.rpc('save_transaction_split_edit', {
    p_transaction_id: parent.id,
    p_expected_updated_at: parent.updated_at,
    p_expected_children: children.map(({ id, updated_at }) => ({ id, updated_at })),
    p_parts: reviewedParts,
  });
  if (error) throw Object.assign(new Error(error.message), { code: error.code });
  return data;
}

/** Performs one atomic replacement; the server checks the current parent. */
export async function splitTransaction(
  client: MinteaClient,
  parent: TransactionRow,
  parts: SplitPart[],
  reviewedChildren: readonly TransactionRevision[] = [],
): Promise<TransactionRow[]> {
  if (parts.length < 2 || parts.some((part) => !Number.isSafeInteger(part.amountCents) || part.amountCents === 0)) {
    throw new Error('Add at least two parts with nonzero whole-cent amounts.');
  }
  if (!Number.isSafeInteger(parent.amount_cents) ||
      parts.reduce((total, part) => total + BigInt(part.amountCents), 0n) !== BigInt(parent.amount_cents)) {
    throw new Error('Splits must add up to the original transaction amount.');
  }
  return saveTransactionSplitEdit(client, parent, reviewedChildren, parts);
}

export async function removeSplits(client: MinteaClient, parent: TransactionRevision, reviewedChildren: readonly TransactionRevision[]): Promise<void> {
  await saveTransactionSplitEdit(client, parent, reviewedChildren, []);
}
