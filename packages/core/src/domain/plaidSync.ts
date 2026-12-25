export type PlaidSyncProgress = {
  accountsImported?: number;
  connectionsAttempted?: number;
  transactionsSynced?: number;
  transactionsFailed?: number;
  balanceRefreshesFailed?: number;
  balanceRefreshesWithoutData?: number;
  balanceRefreshesPartial?: number;
  pendingHistory?: number;
  supersededSyncs?: number;
  reconnectRequired?: number;
  reconnectVerified?: boolean;
  activityReviewsRequired?: number;
  errors?: string[];
};

export type PlaidSyncNotice = {
  kind: 'connections' | 'transactions' | 'balances' | 'history' | 'superseded';
  severity: 'info' | 'warning';
  message: string;
  action: 'refresh' | 'connections' | null;
};

/** Render public progress counts rather than provider or database diagnostics. */
export function syncIssueNotice(result: PlaidSyncProgress): PlaidSyncNotice | null {
  if (result.activityReviewsRequired) {
    return {
      kind: 'transactions',
      severity: 'warning',
      message: 'A bank correction needs review before activity can update. Open Settings to review the saved and bank amounts.',
      action: 'connections',
    };
  }

  if (result.reconnectRequired) {
    return {
      kind: 'connections',
      severity: 'warning',
      message: 'A bank connection needs attention. Open Settings and reconnect the affected bank, then refresh again.',
      action: 'connections',
    };
  }

  if (result.transactionsFailed) {
    const transactionMessage = result.transactionsSynced || result.supersededSyncs
      ? 'Some bank transactions refreshed. Try again for the connections that could not finish.'
      : 'Bank transactions could not refresh. Your existing activity is saved. Try again from Accounts.';
    return {
      kind: 'transactions',
      severity: 'warning',
      message: result.balanceRefreshesFailed || result.balanceRefreshesPartial || result.balanceRefreshesWithoutData
        ? `${transactionMessage} Some balances also could not update.`
        : transactionMessage,
      action: 'refresh',
    };
  }

  if (result.balanceRefreshesFailed) {
    return {
      kind: 'balances',
      severity: 'warning',
      message: 'Transactions refreshed, but some balances could not update. Try refreshing again later.',
      action: 'refresh',
    };
  }

  if (result.balanceRefreshesPartial) {
    return {
      kind: 'balances',
      severity: 'warning',
      message: 'Some bank balances refreshed. The last recorded balances were kept for the others.',
      action: 'refresh',
    };
  }

  if (result.balanceRefreshesWithoutData) {
    return {
      kind: 'balances',
      severity: 'warning',
      message: 'Some banks returned no usable balance. The last recorded balances were kept.',
      action: 'refresh',
    };
  }

  if (result.errors?.length) {
    return {
      kind: 'transactions',
      severity: 'warning',
      message: 'Some bank connections could not finish refreshing. Try again from Accounts.',
      action: 'refresh',
    };
  }

  if (result.pendingHistory) {
    return {
      kind: 'history',
      severity: 'info',
      message: 'Your bank is still preparing some transaction history. Check Accounts again shortly.',
      action: 'refresh',
    };
  }

  if (result.supersededSyncs && !result.transactionsSynced) {
    return {
      kind: 'superseded',
      severity: 'info',
      message: 'Another refresh saved newer transaction activity.',
      action: null,
    };
  }

  return null;
}

/** A retry only verifies consent while the Link return is still unconfirmed. */
export function plaidConnectionRefreshFeedback(
  result: PlaidSyncProgress & { balanceRefreshes?: number; balanceRefreshesSkipped?: number },
  options: { afterReconnect: boolean; previous?: PlaidSyncNotice },
) {
  const issue = syncIssueNotice(result);
  const afterReconnect = options.afterReconnect && result.reconnectVerified !== true;
  if ((!issue || issue.kind === 'superseded') && options.previous?.kind === 'balances' &&
      result.balanceRefreshesSkipped && !result.balanceRefreshes) {
    return { afterReconnect, notice: {
      ...options.previous, message: 'The bank balance is still in its refresh cooldown. Try again later from Accounts.',
    } };
  }
  return { afterReconnect, notice: issue?.action ? issue : null };
}
