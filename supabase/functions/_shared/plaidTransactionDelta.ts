import type { PlaidTransaction, TransactionsSyncResponse } from './plaid.ts';

type Change = { operation: 'added' | 'modified'; transaction: PlaidTransaction };

export async function collectPlaidTransactionDelta(
  fetchPage: (cursor: string | null) => Promise<TransactionsSyncResponse>,
  startCursor: string | null,
  isPaginationMutation: (error: unknown) => boolean,
): Promise<{
  changes: Change[];
  removed: string[];
  cursor: string | null;
  historyPending: boolean;
  initialHistoryComplete: boolean;
}> {
  // Plaid invalidates every page from an interrupted pagination. Restart from
  // the stored cursor so an abandoned attempt contributes no ledger changes.
  for (let attempt = 1; ; attempt += 1) {
    let cursor = startCursor;
    let updateStatus: TransactionsSyncResponse['transactions_update_status'];
    const changes = new Map<string, Change>();
    const remember = (operation: Change['operation'], transaction: PlaidTransaction) => {
      const prior = changes.get(transaction.transaction_id)?.transaction;
      // A later modification may omit the pending predecessor. It still
      // identifies this same posted row and its earlier link is useful.
      const pendingId = !transaction.pending && prior?.account_id === transaction.account_id
        ? prior?.pending_transaction_id : null;
      changes.set(transaction.transaction_id, {
        operation,
        transaction: pendingId && !transaction.pending_transaction_id
          ? { ...transaction, pending_transaction_id: pendingId } : transaction,
      });
      removed.delete(transaction.transaction_id);
    };
    const removed = new Set<string>();
    const visited = new Set(startCursor ? [startCursor] : []);
    try {
      for (;;) {
        const page = await fetchPage(cursor);
        for (const added of page.added) {
          remember('added', added);
        }
        for (const modified of page.modified) {
          remember('modified', modified);
        }
        for (const { transaction_id: id } of page.removed) {
          changes.delete(id);
          removed.add(id);
        }

        const next = page.next_cursor;
        const changed = changes.size > 0 || removed.size > 0;
        if ((page.has_more && (!next || visited.has(next))) ||
            (!page.has_more && ((next && next !== cursor && visited.has(next)) ||
              (changed && (!next || next === startCursor ||
                (next === cursor && (page.added.length || page.modified.length || page.removed.length))))))) {
          throw new Error('Plaid pagination did not advance');
        }
        if (page.next_cursor) visited.add(page.next_cursor);
        cursor = page.next_cursor || cursor;
        updateStatus = page.transactions_update_status ?? updateStatus;
        if (!page.has_more) break;
      }

      const initialHistoryComplete = updateStatus === 'HISTORICAL_UPDATE_COMPLETE';
      return {
        changes: [...changes.values()],
        removed: [...removed],
        cursor,
        historyPending: !initialHistoryComplete && (
          updateStatus === 'NOT_READY' || updateStatus === 'INITIAL_UPDATE_COMPLETE' ||
          (cursor === null && changes.size === 0 && removed.size === 0)),
        initialHistoryComplete,
      };
    } catch (error) {
      if (attempt >= 3 || !isPaginationMutation(error)) throw error;
    }
  }
}
