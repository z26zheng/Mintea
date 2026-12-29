import type { TransactionRow } from '../types/database';

export type TransactionEditorContext = {
  tag_ids: string[];
  rule_id: string | null;
  rule_updated_at: string | null;
  rule_enabled: boolean;
  counterpart_updated_at: string | null;
  manually_recorded_pair: boolean;
  audience_stamp?: string;
};

export type TransactionEditorSnapshot = { transaction: TransactionRow; context: TransactionEditorContext };

export type TransactionEditPatch = {
  description?: string;
  notes?: string | null;
  category_id?: string | null;
  category_suggestion_count?: number;
  category_suggestion_stamp?: string;
  merchant_id?: string | null;
  merchant_name?: string;
  date?: string;
  amount_cents?: number;
  is_hidden?: boolean;
  needs_review?: boolean;
  tag_ids?: string[];
  new_tag_names?: string[];
  date_overridden?: boolean;
  amount_overridden?: boolean;
  merchant_overridden?: boolean;
  category_overridden?: boolean;
  review_overridden?: boolean;
  rule?: { action: 'enable' | 'disable'; expected_id: string | null; expected_updated_at: string | null };
};

export function sameTransactionTags(first: readonly string[], second: readonly string[]): boolean {
  const seen = new Set(first);
  return seen.size === new Set(second).size && second.every((id) => seen.has(id));
}

/** Some dependent edits, including tags, do not update the original row. */
export function sameTransactionEditorSnapshot(
  first: { transaction: Pick<TransactionRow, 'id' | 'updated_at'>; context: TransactionEditorContext },
  second: TransactionEditorSnapshot | undefined,
): boolean {
  if (!second) return false;
  const a = first.context;
  const b = second.context;
  return first.transaction.id === second.transaction.id && first.transaction.updated_at === second.transaction.updated_at
    && sameTransactionTags(a.tag_ids, b.tag_ids) && a.rule_id === b.rule_id
    && a.rule_updated_at === b.rule_updated_at && a.rule_enabled === b.rule_enabled
    && a.counterpart_updated_at === b.counterpart_updated_at && a.manually_recorded_pair === b.manually_recorded_pair
    && a.audience_stamp === b.audience_stamp;
}

/** A coordinated date edit can only be reversed exactly if both prior dates matched. */
export function canUndoTransactionDateEdit(
  previous: Pick<TransactionRow, 'date' | 'transfer_pair_id'>,
  context: Pick<TransactionEditorContext, 'manually_recorded_pair' | 'counterpart_updated_at'>,
  patch: TransactionEditPatch,
  counterpart: Pick<TransactionRow, 'id' | 'date' | 'updated_at'> | undefined,
): boolean {
  if (!patch.date || patch.date === previous.date || !previous.transfer_pair_id || !context.manually_recorded_pair) return true;
  return counterpart?.id === previous.transfer_pair_id && counterpart.date === previous.date
    && counterpart.updated_at === context.counterpart_updated_at;
}

/** Capture the prior values only for fields touched by this save. */
export function inverseTransactionEdit(
  previous: TransactionRow,
  previousTags: string[],
  patch: TransactionEditPatch,
): TransactionEditPatch {
  return {
    ...(patch.description === undefined ? {} : { description: previous.description }),
    ...(patch.notes === undefined ? {} : { notes: previous.notes }),
    ...(patch.category_id === undefined ? {} : {
      category_id: previous.category_id, category_overridden: previous.category_overridden,
    }),
    ...(patch.merchant_id === undefined && patch.merchant_name === undefined ? {} : {
      merchant_id: previous.merchant_id, merchant_overridden: previous.merchant_overridden,
    }),
    ...(patch.date === undefined ? {} : { date: previous.date, date_overridden: previous.date_overridden }),
    ...(patch.amount_cents === undefined ? {} : {
      amount_cents: previous.amount_cents, amount_overridden: previous.amount_overridden,
    }),
    ...(patch.is_hidden === undefined ? {} : { is_hidden: previous.is_hidden }),
    ...(patch.needs_review === undefined ? {} : {
      needs_review: previous.needs_review, review_overridden: previous.review_overridden,
    }),
    ...(patch.tag_ids === undefined ? {} : { tag_ids: previousTags }),
  };
}

export function editedTransferDisposition(
  original: Pick<TransactionRow, 'transfer_pair_id' | 'amount_cents' | 'date' | 'is_hidden'>,
  context: TransactionEditorContext,
  patch: TransactionEditPatch,
): 'unchanged' | 'update-pair' | 'confirm-unlink' | 'unavailable' {
  if (!original.transfer_pair_id) return 'unchanged';
  const changesMovement = (patch.amount_cents !== undefined && patch.amount_cents !== original.amount_cents)
    || (patch.date !== undefined && patch.date !== original.date);
  const changesVisibility = patch.is_hidden !== undefined && patch.is_hidden !== original.is_hidden;
  if (!changesMovement && !changesVisibility) return 'unchanged';
  if (!context.counterpart_updated_at) return 'unavailable';
  if (context.manually_recorded_pair && changesMovement && !(patch.is_hidden ?? original.is_hidden)) return 'update-pair';
  return 'confirm-unlink';
}
