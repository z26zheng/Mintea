import { unwrap, type MinteaClient } from './client';
import type { TransactionRow } from '../types/database';
import type { TransactionEditorContext, TransactionEditPatch } from '../domain/transactionEditor';

export async function fetchTransactionEditorContext(client: MinteaClient, transactionId: string): Promise<TransactionEditorContext> {
  return unwrap(await client.rpc('transaction_editor_context', { p_transaction_id: transactionId }).single());
}

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export async function fetchTransactionEditorSnapshot(client: MinteaClient, transactionId: string, signal: RequestSignal) {
  return unwrap(await client.rpc('read_transaction_edit_snapshot', { p_transaction_id: transactionId }).abortSignal(signal).single());
}

export async function fetchTransactionCategorySuggestion(
  client: MinteaClient, transaction: Pick<TransactionRow, 'id' | 'updated_at'>, signal: RequestSignal,
) {
  const rows = unwrap(await client.rpc('transaction_category_suggestion', {
    p_transaction_id: transaction.id,
    p_expected_updated_at: transaction.updated_at,
  }).abortSignal(signal));
  return rows[0] ?? null;
}

export async function saveTransactionEdit(
  client: MinteaClient,
  previous: Pick<TransactionRow, 'id' | 'updated_at'>,
  context: TransactionEditorContext,
  patch: TransactionEditPatch,
  allowUnlink = false,
) {
  return unwrap(await client.rpc('save_transaction_edit', {
    p_transaction_id: previous.id,
    p_expected_updated_at: previous.updated_at,
    p_patch: patch,
    p_expected_tag_ids: patch.tag_ids === undefined ? undefined : context.tag_ids,
    p_expected_counterpart_updated_at: context.counterpart_updated_at ?? undefined,
    p_allow_unlink: allowUnlink,
  }).single());
}
