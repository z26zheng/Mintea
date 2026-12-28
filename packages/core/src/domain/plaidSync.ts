export type PlaidSyncProgress = {
  accountsImported?: number;
  connectionsAttempted?: number;
  transactionsSynced?: number;
  transactionsFailed?: number;
  balanceRefreshesFailed?: number;
  balanceRefreshesWithoutData?: number;
  balanceRefreshesPartial?: number;
  cachedBalanceFallback?: boolean;
  balanceObservations?: { itemId: string; outcome: 'unchanged' | 'complete' | BalanceIssue }[];
  refreshDeferrals?: { itemId: string; reason: 'in_progress' | 'recent' | 'retry_later'; retryAfterSeconds: number }[];
  pendingSetup?: number;
  pendingHistory?: number;
  pausedConnections?: number;
  supersededSyncs?: number;
  reconnectRequired?: number;
  reconnectVerified?: boolean;
  reconnectCoverageUnavailable?: boolean;
  unsupportedConnections?: number;
  unsupportedBalanceConnections?: number;
  activityReviewsRequired?: number;
  errors?: string[];
};

export type PlaidSyncNotice = {
  kind: 'connections' | 'transactions' | 'balances' | 'setup' | 'history' | 'superseded' | 'unsupported' | 'deferred' | 'paused' | 'coverage';
  severity: 'info' | 'warning';
  message: string;
  action: 'refresh' | 'connections' | null;
};

type BalanceRefreshProgress = PlaidSyncProgress & {
  balanceRefreshes?: number;
  balanceRefreshesSkipped?: number;
  balanceRefreshCooldownSeconds?: number;
};

type BalanceIssue = 'incomplete' | 'unsupported';

export type PlaidBalanceRefreshState = {
  balancesUnresolved: boolean;
  unsupportedBalancesUnresolved?: boolean;
  connectionsAttempted?: number;
  balanceIssues?: Record<string, BalanceIssue>;
};

function incompleteBalances(result: PlaidSyncProgress): boolean {
  return Boolean(result.unsupportedBalanceConnections || result.balanceRefreshesFailed ||
    result.balanceRefreshesPartial || result.balanceRefreshesWithoutData ||
    (result.cachedBalanceFallback && !result.balanceObservations));
}

function hasUnsupportedBank(result: PlaidSyncProgress): boolean {
  return (result.unsupportedConnections ?? 0) > (result.unsupportedBalanceConnections ?? 0);
}

/** Render public progress counts rather than provider or database diagnostics. */
export function syncIssueNotice(result: PlaidSyncProgress): PlaidSyncNotice | null {
  const notice = otherSyncIssueNotice(result);
  if (!result.pausedConnections) return notice;

  const pause = result.pausedConnections === 1
    ? 'Refresh is paused for one bank connection.' : 'Refresh is paused for some bank connections.';
  const details = notice?.action === 'connections' || (notice?.kind === 'balances' && notice.action === null)
    ? notice.message
    : result.transactionsFailed ? 'Some bank transactions could not update. Your saved activity is still available.'
      : 'Your saved activity is still available. Check your bank for current balances.';
  return { kind: 'paused', severity: 'warning', message: `${pause} ${details}`, action: 'connections' };
}

function otherSyncIssueNotice(result: PlaidSyncProgress): PlaidSyncNotice | null {
  if (result.activityReviewsRequired) {
    return {
      kind: 'transactions',
      severity: 'warning',
      message: 'A bank correction needs review before activity can update. Open Settings to review the saved and bank amounts.',
      action: 'connections',
    };
  }

  if (hasUnsupportedBank(result)) {
    return {
      kind: 'unsupported',
      severity: 'warning',
      message: result.unsupportedBalanceConnections
        ? 'Some banks stopped syncing and others couldn’t refresh balances. Review Bank connections and check your bank for current balances.'
        : 'Plaid can’t sync one or more banks. Open Bank connections for statement import options.',
      action: 'connections',
    };
  }

  if (result.reconnectRequired) {
    return {
      kind: 'connections',
      severity: 'warning',
      message: result.unsupportedBalanceConnections
        ? 'Some balances couldn’t refresh through Plaid. Check your bank for current balances and review sign-in issues in Bank connections.'
        : 'A bank connection needs attention. Open Settings and reconnect the affected bank, then refresh again.',
      action: 'connections',
    };
  }

  if (result.unsupportedBalanceConnections) {
    return {
      kind: 'balances',
      severity: 'warning',
      message: result.transactionsFailed
        ? 'Some transactions couldn’t update, and Plaid can’t refresh some balances. Your saved activity is unchanged for those connections. Check your bank for current balances.'
        : 'Plaid can’t refresh some balances. Transactions may still update. Check your bank for current balances.',
      action: null,
    };
  }

  if (result.transactionsFailed) {
    const transactionMessage = result.transactionsSynced || result.supersededSyncs
      ? 'Some bank transactions refreshed. Try again for the connections that could not finish.'
      : 'Bank transactions could not refresh. Your existing activity is saved. Try again from Accounts.';
    return {
      kind: 'transactions',
      severity: 'warning',
      message: incompleteBalances(result)
        ? `${transactionMessage} Some balances also could not update.`
        : transactionMessage,
      action: 'refresh',
    };
  }

  if (result.balanceRefreshesFailed) {
    return {
      kind: 'balances',
      severity: 'warning',
      message: result.transactionsSynced
        ? 'Transactions refreshed, but some balances could not update. Try refreshing again later.'
        : 'Some balances could not update. Try refreshing again later.',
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

  if (result.errors?.length && !result.cachedBalanceFallback) {
    return {
      kind: 'transactions',
      severity: 'warning',
      message: 'Some bank connections could not finish refreshing. Try again from Accounts.',
      action: 'refresh',
    };
  }

  const cachedBalanceMessage = result.cachedBalanceFallback
    ? 'Some accounts show the last available balances. Check your bank for current amounts.'
    : '';
  const cachedBalanceSuffix = cachedBalanceMessage && ` ${cachedBalanceMessage}`;

  if (result.pendingSetup) {
    return {
      kind: 'setup',
      severity: 'info',
      message: `Some accounts are still being prepared. In Settings, open Banks and choose Refresh banks to finish importing accounts.${cachedBalanceSuffix}`,
      action: 'refresh',
    };
  }

  if (result.pendingHistory) {
    return {
      kind: 'history',
      severity: 'info',
      message: `Your bank is still preparing some transaction history. Check Accounts again shortly.${cachedBalanceSuffix}`,
      action: 'refresh',
    };
  }

  if (cachedBalanceMessage) {
    return { kind: 'balances', severity: 'info', message: cachedBalanceMessage, action: null };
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

function refreshFeedback(
  result: BalanceRefreshProgress, previous: PlaidBalanceRefreshState | undefined, reportSkipped: boolean,
): PlaidBalanceRefreshState & { notice: PlaidSyncNotice | null } {
  const { connectionsAttempted, balanceObservations } = result;
  const deferrals = Array.isArray(result.refreshDeferrals) ? result.refreshDeferrals.filter((item) =>
    item && typeof item.itemId === 'string' && item.itemId &&
    (item.reason === 'in_progress' || item.reason === 'recent' || item.reason === 'retry_later') &&
    Number.isSafeInteger(item.retryAfterSeconds) && item.retryAfterSeconds > 0) : [];
  const scopedConnections = connectionsAttempted === undefined ? undefined : connectionsAttempted + deferrals.length;
  const refreshed = result.balanceRefreshes ?? 0;
  const skipped = Boolean(result.balanceRefreshesSkipped);
  const incomplete = incompleteBalances(result);
  const refreshedAll = !deferrals.length && (balanceObservations
    ? balanceObservations.length > 0 && balanceObservations.every(({ outcome }) => outcome === 'complete')
    : refreshed > 0 && !skipped && !result.transactionsFailed && !result.cachedBalanceFallback &&
      (connectionsAttempted === undefined || refreshed === connectionsAttempted));
  const balanceIssues: Record<string, BalanceIssue> = {};
  for (const { itemId } of deferrals) {
    const priorIssue = previous?.balanceIssues?.[itemId];
    if (priorIssue) balanceIssues[itemId] = priorIssue;
  }
  for (const { itemId, outcome } of balanceObservations ?? []) {
    if (outcome === 'complete') continue;
    const priorIssue = previous?.balanceIssues?.[itemId];
    if (outcome === 'unsupported' || priorIssue === 'unsupported') balanceIssues[itemId] = 'unsupported';
    else if (outcome === 'incomplete' || priorIssue) balanceIssues[itemId] = 'incomplete';
  }
  const issues = Object.values(balanceIssues);
  const sameScope = previous?.connectionsAttempted === scopedConnections ||
    (deferrals.length > 0 && connectionsAttempted === 0);
  // Earlier workers reported aggregates without identifying affected Items.
  const carryUnscopedIssue = previous?.balancesUnresolved && sameScope &&
    (!previous.balanceIssues || (!balanceObservations && !deferrals.length)) && (!refreshedAll || incomplete);
  const unsupportedBalancesUnresolved = Boolean(result.unsupportedBalanceConnections || issues.includes('unsupported') ||
    (carryUnscopedIssue && previous?.unsupportedBalancesUnresolved));
  const balancesUnresolved = Boolean(incomplete || issues.length || carryUnscopedIssue);

  let notice = syncIssueNotice(deferrals.length && connectionsAttempted === 0 ? { ...result, errors: [] } : result);
  const refreshLater = skipped && result.balanceRefreshCooldownSeconds === 3600
    ? 'Mintea can refresh each bank’s balances once per hour.' : 'Try refreshing later.';
  if (unsupportedBalancesUnresolved && !result.unsupportedBalanceConnections &&
      (!notice || notice.kind === 'balances' || notice.kind === 'superseded')) {
    notice = { kind: 'balances', severity: 'warning', action: null,
      message: 'Some balances may still show their last recorded amounts. Check your bank for current balances.' };
  } else if (balancesUnresolved && (!notice || notice.kind === 'superseded' ||
      (balanceObservations && result.cachedBalanceFallback && notice.kind === 'balances' && notice.severity === 'info'))) {
    notice = { kind: 'balances', severity: 'warning', action: skipped ? null : 'refresh',
      message: `Some balances may still show their last recorded amounts. ${refreshLater}` };
  } else if (!notice && reportSkipped && skipped) {
    notice = { kind: 'balances', severity: 'info', action: null, message: `Some balance requests were skipped. ${refreshLater}` };
  }
  if (deferrals.length && notice?.kind === 'paused') {
    notice = { ...notice, message: `${notice.message} Other bank refreshes were deferred.` };
  } else if (deferrals.length) {
    const summary = connectionsAttempted === 0 ? 'This request started no bank updates.'
      : deferrals.length === 1 ? 'One bank was skipped.' : `${deferrals.length} banks were skipped.`;
    const inProgress = deferrals.some(({ reason }) => reason === 'in_progress');
    const retrySeconds = Math.max(...deferrals.map(({ retryAfterSeconds }) => retryAfterSeconds));
    const wait = retrySeconds < 60 ? `${retrySeconds} ${retrySeconds === 1 ? 'second' : 'seconds'}`
      : `${Math.ceil(retrySeconds / 60)} ${retrySeconds === 60 ? 'minute' : 'minutes'}`;
    const next = inProgress ? 'Another bank refresh is already running. You can keep using Mintea.'
      : deferrals.every(({ reason }) => reason === 'recent')
        ? `An earlier refresh finished recently. Wait about ${wait} before refreshing again.`
        : `Wait about ${wait} before refreshing again.`;
    notice = {
      kind: 'deferred', severity: notice?.severity ?? 'info',
      message: notice ? `${summary} ${next} ${notice.message}` : `${summary} ${next}`,
      action: notice?.action === 'connections' ? 'connections' : null,
    };
  }
  return { notice, balancesUnresolved, connectionsAttempted: scopedConnections,
    ...((balanceObservations || deferrals.length) && !carryUnscopedIssue ? { balanceIssues } : {}),
    ...(unsupportedBalancesUnresolved ? { unsupportedBalancesUnresolved } : {}) };
}

export function plaidAccountRefreshFeedback(result: BalanceRefreshProgress, previous?: PlaidBalanceRefreshState) {
  return refreshFeedback(result, previous, true);
}

/** Retry consent verification until Plaid verifies access or confirms lost coverage. */
export function plaidConnectionRefreshFeedback(
  result: BalanceRefreshProgress,
  options: { afterReconnect: boolean; previous?: PlaidBalanceRefreshState },
) {
  const { notice, ...balanceState } = refreshFeedback(result, options.previous, false);
  const afterReconnect = options.afterReconnect && result.reconnectVerified !== true && !hasUnsupportedBank(result);
  if (afterReconnect && result.reconnectVerified === false && result.reconnectCoverageUnavailable === true) {
    const coverageNotice: PlaidSyncNotice = {
      kind: 'coverage', severity: 'warning', action: null,
      message: 'Mintea couldn’t confirm bank update coverage for this connection. Your saved activity is available. You can add activity by importing a statement for the existing account.',
    };
    return { ...balanceState, afterReconnect, notice: coverageNotice };
  }
  return { ...balanceState, afterReconnect, notice: notice?.kind === 'superseded' ? null : notice };
}
