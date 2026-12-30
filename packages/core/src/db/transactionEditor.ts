import { unwrap, type MinteaClient } from './client';
import { rejectPaymentCardText } from '@mintea/core/domain/paymentCardText';
import type { Database, TransactionRow } from '../types/database';
import type { TransactionEditorContext, TransactionEditPatch } from '../domain/transactionEditor';

type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
export type ManualDescriptionReview = Database['public']['Functions']['preview_manual_description_replacement']['Returns'][number];
export type ReviewedCategorySuggestion = Database['public']['Functions']['read_reviewed_category_suggestion']['Returns'][number];

export async function fetchManualDescriptionReview(
  client: MinteaClient, entry: Pick<TransactionRow, 'id' | 'updated_at'>, signal: RequestSignal,
): Promise<ManualDescriptionReview | null> {
  const rows = unwrap(await client.rpc('preview_manual_description_replacement', {
    p_id: entry.id, p_revision: entry.updated_at,
  }).abortSignal(signal));
  return rows[0] ?? null;
}

export async function replaceManualDescription(
  client: MinteaClient, change: { id: string; review: ManualDescriptionReview; description: string; requestId: string },
): Promise<void> {
  rejectPaymentCardText(change.description);
  const { error } = await client.rpc('replace_reviewed_manual_description', {
    p_id: change.id, p_review_revision: change.review.review_revision,
    p_description: change.description, p_request_id: change.requestId,
  });
  unwrap({ data: true, error });
}

export type ManualTransactionMoveTarget = Database['public']['Functions']['preview_manual_transaction_move']['Returns'][number];
export type ReviewedManualTransactionMove = {
  id: string;
  revision: string;
  target: ManualTransactionMoveTarget;
  requestId: string;
};

export async function fetchManualTransactionMoveTargets(
  client: MinteaClient, entry: Pick<TransactionRow, 'id' | 'updated_at'>, signal: RequestSignal,
) {
  return unwrap(await client.rpc('preview_manual_transaction_move', {
    p_id: entry.id, p_revision: entry.updated_at,
  }).abortSignal(signal));
}

type MoveSelection = Omit<ReviewedManualTransactionMove, 'requestId'>;

function moveSelectionArgs(move: MoveSelection) {
  return {
    p_id: move.id, p_revision: move.revision,
    p_source_id: move.target.source_id, p_source_revision: move.target.source_revision,
    p_destination_id: move.target.destination_id, p_destination_revision: move.target.destination_revision,
  };
}

function manualTransactionMoveArgs(move: ReviewedManualTransactionMove) {
  return { ...moveSelectionArgs(move), p_request_id: move.requestId };
}

function reviewedMoveResult(result: { data: string | null; error: { message: string; code?: string } | null }) {
  // A retired authorization must commit even when the write is denied.
  // The RPC returns SQL NULL for this case instead of rolling back with an exception.
  if (!result.error && result.data === null) {
    throw Object.assign(new Error('Review the move again.'), { code: '40001' });
  }
  return unwrap(result);
}

export async function prepareManualTransactionMove(
  client: MinteaClient, selection: MoveSelection, signal: RequestSignal,
): Promise<ReviewedManualTransactionMove> {
  const generation = selection.target.review_generation;
  if (!Number.isSafeInteger(generation) || generation < 0 || generation >= 2_147_483_647) {
    throw Object.assign(new Error('Review the move again.'), { code: '40001' });
  }
  const requestId = reviewedMoveResult(await client.rpc('prepare_manual_transaction_move',
    { ...moveSelectionArgs(selection), p_review_generation: generation }).abortSignal(signal));
  return { ...selection, requestId };
}

export async function moveManualTransaction(
  client: MinteaClient, move: ReviewedManualTransactionMove, signal: RequestSignal,
) {
  const moved = reviewedMoveResult(await client.rpc('move_manual_transaction_v2', manualTransactionMoveArgs(move)).abortSignal(signal));
  if (moved !== move.id) throw new Error('Could not confirm the move.');
  return moved;
}

export async function checkManualTransactionMove(
  client: MinteaClient, move: ReviewedManualTransactionMove, signal: RequestSignal,
) {
  return unwrap(await client.rpc('check_manual_transaction_move', manualTransactionMoveArgs(move)).abortSignal(signal));
}

export async function fetchTransactionEditorSnapshot(client: MinteaClient, transactionId: string, signal?: RequestSignal) {
  const request = client.rpc('read_reviewed_transaction_edit_snapshot', { p_transaction_id: transactionId });
  return unwrap(await (signal ? request.abortSignal(signal) : request).single());
}

/** Prefer the complete snapshot when presenting a transaction for review. */
export async function fetchTransactionEditorContext(client: MinteaClient, transactionId: string): Promise<TransactionEditorContext> {
  // The legacy context RPC omits the audience. Obtain it at review time,
  // never by reading a newer audience while submitting an earlier draft.
  return (await fetchTransactionEditorSnapshot(client, transactionId)).context;
}

export async function fetchTransactionCategorySuggestion(
  client: MinteaClient, transaction: Pick<TransactionRow, 'id' | 'updated_at'>, signal: RequestSignal,
): Promise<ReviewedCategorySuggestion | null> {
  const result = await client.rpc('read_reviewed_category_suggestion', {
    p_transaction_id: transaction.id,
    p_expected_updated_at: transaction.updated_at,
  }).abortSignal(signal);
  if (result.error?.code === 'PGRST202' || result.error?.code === '42883') return null;
  const rows = unwrap(result);
  const row = Array.isArray(rows) && rows.length === 1 ? rows[0] : undefined;
  if (!row || row.source !== 'plaid' || typeof row.review_stamp !== 'string' || !/^[0-9a-f]{64}$/.test(row.review_stamp) ||
      !Number.isSafeInteger(row.correction_count) || row.correction_count < 3 || typeof row.category_id !== 'string' || !row.category_id ||
      typeof row.category_name !== 'string' || !row.category_name.trim() || typeof row.category_updated_at !== 'string' ||
      !Number.isFinite(Date.parse(row.category_updated_at))) return null;
  return row;
}

export async function saveTransactionEdit(
  client: MinteaClient,
  previous: Pick<TransactionRow, 'id' | 'updated_at'>,
  context: TransactionEditorContext,
  patch: TransactionEditPatch,
  allowUnlink = false,
  undo = false,
  signal?: RequestSignal,
) {
  if (!context.audience_stamp || !/^[0-9a-f]{64}$/.test(context.audience_stamp)) {
    throw Object.assign(new Error('Review the transaction before saving.'), { code: '22023' });
  }
  rejectPaymentCardText(patch.description, patch.notes, patch.merchant_name, ...(patch.new_tag_names ?? []));
  const request = client.rpc('save_reviewed_transaction_edit', {
    p_transaction_id: previous.id,
    p_expected_updated_at: previous.updated_at,
    p_expected_audience_stamp: context.audience_stamp,
    p_expected_tag_ids: context.tag_ids,
    p_patch: patch,
    p_expected_counterpart_updated_at: context.counterpart_updated_at ?? undefined,
    p_allow_unlink: allowUnlink,
    p_is_undo: undo,
  });
  if (signal) request.abortSignal(signal);
  return unwrap(await request.single());
}
