/** A literal substring search, safe inside PostgreSQL and PostgREST's OR grammar. */
export function transactionSearchExpression(value: string) {
  const literal = value.trim();
  if (!literal) return null;

  // PostgREST treats * as a LIKE wildcard even when supplied by the user. A
  // regular expression with every metacharacter escaped gives literal search
  // for that character, as well as percent and underscore.
  const pattern = literal.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const operand = `"${pattern.replace(/\\/g, '\\\\').replace(/"/g, '\\"')}"`;
  return {
    pattern,
    or: [
      `description.imatch.${operand}`,
      `original_description.imatch.${operand}`,
      `notes.imatch.${operand}`,
      'merchant_search.not.is.null',
    ].join(','),
  };
}

type BulkStatePatch = {
  category_id?: string | null;
  needs_review?: boolean;
  is_hidden?: boolean;
};

/** Restrict bulk UI updates to rows that would actually change. */
export function transactionChangeExpression(patch: BulkStatePatch): string | null {
  const conditions: string[] = [];
  for (const [field, value] of Object.entries(patch)) {
    if (field === 'category_id') {
      if (value === null) conditions.push('category_id.not.is.null');
      else if (typeof value === 'string' && /^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(value)) {
        conditions.push('category_id.is.null', `category_id.neq.${value}`);
      } else return null;
    } else if (
      (field === 'needs_review' || field === 'is_hidden') && typeof value === 'boolean'
    ) {
      conditions.push(`${field}.eq.${!value}`);
    } else return null;
  }
  return conditions.length ? conditions.join(',') : null;
}

/** Appending pages preserves selection. Replacing or removing a selected dataset does not. */
export function transactionSelectionIsCurrent<Page>(
  selection: { key: string; pages: Page[] },
  key: string,
  pages: Page[] | undefined,
): boolean {
  return selection.key === key && Boolean(pages) &&
    selection.pages.every((page, index) => page === pages?.[index]);
}

export type LedgerBulkAction = 'review' | 'unreview' | 'hide' | 'restore' | 'categorize' | 'tag' | 'untag';
export type LedgerRevision = { id: string; updated_at: string };
export type LedgerBulkOperation = {
  action: LedgerBulkAction;
  rows: (LedgerRevision & { restore_review_overridden?: boolean })[];
  expectedHidden: boolean;
  referenceId?: string;
  categoryReview?: {
    requestId: string;
    skipped: number;
    choice: {
      id: string; name: string; system_key: string | null; exclude_from_budget: boolean;
      group_id: string; group_name: string; group_type: 'income' | 'expense' | 'transfer';
    };
  };
};

export type LedgerBulkResult = {
  changed: (LedgerRevision & { previous_review_overridden?: boolean })[];
  stale: number;
  unsupported: number;
  unchanged: number;
  undo_id?: string;
  unavailable_reviewers?: number;
};

export function ledgerBulkUndo(operation: LedgerBulkOperation, result: LedgerBulkResult): LedgerBulkOperation | null {
  if (result.changed.length === 0) return null;
  switch (operation.action) {
    case 'review':
    case 'unreview':
      return {
        action: operation.action === 'review' ? 'unreview' : 'review',
        rows: result.changed.map(({ id, updated_at, previous_review_overridden }) => ({
          id, updated_at,
          ...(previous_review_overridden === undefined ? {} : { restore_review_overridden: previous_review_overridden }),
        })),
        expectedHidden: operation.expectedHidden,
      };
    case 'hide': return { action: 'restore', rows: result.changed, expectedHidden: true };
    case 'restore': return { action: 'hide', rows: result.changed, expectedHidden: false };
    case 'tag':
    case 'untag':
      return operation.referenceId ? {
        action: operation.action === 'tag' ? 'untag' : 'tag',
        rows: result.changed,
        expectedHidden: operation.expectedHidden,
        referenceId: operation.referenceId,
      } : null;
    default: return null;
  }
}

export function canBulkChangeVisibility(transaction: {
  parent_id: string | null;
  has_splits: boolean;
  transfer_pair_id: string | null;
  is_pending: boolean;
}): boolean {
  return !transaction.parent_id && !transaction.has_splits && !transaction.transfer_pair_id && !transaction.is_pending;
}

export type BulkMerchantChoice = { kind: 'clear' } | { kind: 'existing'; id: string; name: string } | { kind: 'name'; name: string };

export function normalizeBulkMerchantName(name: string): string | null {
  const cleaned = name.replace(/\s+/gu, ' ').trim();
  return cleaned && [...cleaned].length <= 80 && !/[\u0000-\u001f\u007f-\u009f]/u.test(cleaned) ? cleaned : null;
}

export function reviewBulkMerchantSelection<Row extends {
  account_id: string; parent_id: string | null; has_splits: boolean; transfer_pair_id: string | null;
  is_hidden: boolean; deleted_at: string | null;
}>(rows: readonly Row[]) {
  const eligible = rows.filter((row) => !row.is_hidden && !row.deleted_at && !row.parent_id && !row.has_splits && !row.transfer_pair_id);
  const countsByAccount = new Map<string, number>();
  for (const { account_id } of eligible) countsByAccount.set(account_id, (countsByAccount.get(account_id) ?? 0) + 1);
  return {
    eligible,
    accountId: countsByAccount.size === 1 ? eligible[0]!.account_id : null,
    countsByAccount,
    skipped: rows.length - eligible.length,
  };
}

export function ledgerBulkMessage(action: LedgerBulkAction, result: LedgerBulkResult, undo = false): string {
  const verb = {
    review: 'Marked reviewed', unreview: 'Marked unreviewed', hide: 'Hidden',
    restore: 'Restored', categorize: 'Categorized', tag: 'Tagged', untag: 'Removed the tag from',
  }[action];
  const count = result.changed.length;
  return [
    count ? `${undo ? 'Undid the change on' : verb} ${count} transaction${count === 1 ? '' : 's'}.` : 'No transactions changed.',
    result.stale ? `${result.stale} changed since selection or are unavailable.` : '',
    result.unsupported ? `${result.unsupported} aren’t eligible for this action.` : '',
    result.unchanged ? `${result.unchanged} already matched.` : '',
    result.unavailable_reviewers ? `${result.unavailable_reviewers} previous review ${result.unavailable_reviewers === 1 ? 'assignment is' : 'assignments are'} no longer available.` : '',
  ].filter(Boolean).join(' ');
}
