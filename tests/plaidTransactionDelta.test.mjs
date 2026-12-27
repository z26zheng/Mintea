import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import { collectPlaidTransactionDelta } from '../supabase/functions/_shared/plaidTransactionDelta.ts';
import { plaidTransactionCurrency } from '../supabase/functions/_shared/plaidTransactionCurrency.ts';
import { isPermanentPlaidCoverageError, readPlaidConsent, readPlaidItemErrorCode } from '../supabase/functions/_shared/plaidConsent.ts';
import { plaidAccountRefreshFeedback, plaidConnectionRefreshFeedback, syncIssueNotice } from '../packages/core/src/domain/plaidSync.ts';

test('deferred requests report no new bank update and keep warnings for skipped banks', () => {
  const previous = plaidAccountRefreshFeedback({
    connectionsAttempted: 2, unsupportedBalanceConnections: 1,
    balanceObservations: [{ itemId: 'one', outcome: 'unsupported' }, { itemId: 'two', outcome: 'complete' }],
  });
  const deferred = plaidAccountRefreshFeedback({
    connectionsAttempted: 0, errors: ['older client fallback'],
    refreshDeferrals: [{ itemId: 'one', reason: 'in_progress', retryAfterSeconds: 300 },
      { itemId: 'two', reason: 'recent', retryAfterSeconds: 35 }],
    balanceObservations: [{ itemId: 'one', outcome: 'unchanged' }, { itemId: 'two', outcome: 'unchanged' }],
  }, previous);
  assert.deepEqual(deferred.balanceIssues, { one: 'unsupported' });
  assert.equal(deferred.notice.severity, 'warning');
  assert.equal(deferred.notice.action, null);
  assert.match(deferred.notice.message, /started no bank updates.*already running.*last recorded amounts/);
  assert.doesNotMatch(deferred.notice.message, /older client fallback|5 minutes/);

  const partial = plaidAccountRefreshFeedback({
    connectionsAttempted: 1, reconnectRequired: 1,
    refreshDeferrals: [{ itemId: 'one', reason: 'retry_later', retryAfterSeconds: 10 }],
    balanceObservations: [{ itemId: 'one', outcome: 'unchanged' }, { itemId: 'two', outcome: 'incomplete' }],
  }, deferred);
  assert.equal(partial.notice.action, 'connections');
  assert.match(partial.notice.message, /One bank was skipped.*about 10 seconds.*reconnect the affected bank/);
  assert.deepEqual(partial.balanceIssues, { one: 'unsupported', two: 'incomplete' });
  assert.equal(partial.connectionsAttempted, 2);
});

const corePrefix = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(
    context.parentURL?.startsWith(corePrefix) && specifier.startsWith('.') && !specifier.endsWith('.ts')
      ? `${specifier}.ts` : specifier,
    context,
  );
} });
const { createLinkToken, exchangePublicToken, fetchPlaidExchangeStatus, fetchPlaidLinkAvailability, syncPlaidItem } = await import('../packages/core/src/plaid/index.ts');
hooks.deregister();

const fakeTransaction = (transaction_id, amount = 1) => ({ transaction_id, amount });
const response = (fields = {}) => ({
  added: [], modified: [], removed: [], next_cursor: 'end', has_more: false, ...fields,
});
const remove = (transaction_id) => ({ transaction_id });

test('cached-only balance feedback distinguishes saved amounts from a real-time refresh', () => {
  const result = { connectionsAttempted: 3, transactionsSynced: 3, balanceRefreshes: 1, cachedBalanceFallback: true,
    balanceRefreshesSkipped: 1, balanceRefreshCooldownSeconds: 3600 };
  const notice = {
    kind: 'balances', severity: 'info', action: null,
    message: 'Some accounts show the last available balances. Check your bank for current amounts.',
  };
  const feedback = plaidAccountRefreshFeedback(result);
  assert.deepEqual(feedback.notice, notice);
  assert.equal(feedback.balancesUnresolved, true);
  assert.deepEqual(syncIssueNotice({ ...result, errors: ['Cached balance information from an older worker'] }), notice);
  assert.deepEqual(plaidConnectionRefreshFeedback(result, { afterReconnect: false }).notice, notice);
  assert.deepEqual(plaidAccountRefreshFeedback({ connectionsAttempted: 3, transactionsSynced: 3, balanceRefreshes: 3 }, feedback), {
    connectionsAttempted: 3, balancesUnresolved: false, notice: null,
  });
});

test('verified cached coverage clears only the recovered Item and keeps current-balance guidance', () => {
  const base = { connectionsAttempted: 2, transactionsSynced: 2, cachedBalanceFallback: true };
  const failed = plaidAccountRefreshFeedback({ ...base, unsupportedBalanceConnections: 1, balanceObservations: [
    { itemId: 'blocked', outcome: 'unsupported' }, { itemId: 'other', outcome: 'unchanged' },
  ] });
  const unrelated = plaidAccountRefreshFeedback({ ...base, balanceObservations: [
    { itemId: 'blocked', outcome: 'unchanged' }, { itemId: 'other', outcome: 'complete' },
  ] }, failed);
  assert.equal(unrelated.unsupportedBalancesUnresolved, true);
  const mixed = plaidAccountRefreshFeedback({ ...base, balanceRefreshesPartial: 1, balanceObservations: [
    { itemId: 'blocked', outcome: 'complete' }, { itemId: 'other', outcome: 'incomplete' },
  ] }, unrelated);
  assert.deepEqual(mixed.balanceIssues, { other: 'incomplete' });
  assert.equal(mixed.unsupportedBalancesUnresolved, undefined);
  assert.equal(mixed.notice.severity, 'warning');

  const recovered = plaidAccountRefreshFeedback({ ...base, balanceRefreshesSkipped: 1, balanceObservations: [
    { itemId: 'blocked', outcome: 'unchanged' }, { itemId: 'other', outcome: 'complete' },
  ] }, mixed);
  assert.equal(recovered.balancesUnresolved, false);
  assert.equal(recovered.notice.severity, 'info');
  assert.match(recovered.notice.message, /last available balances/);

  const differentScope = plaidAccountRefreshFeedback({ ...base, balanceObservations: [
    { itemId: 'new', outcome: 'unchanged' }, { itemId: 'other', outcome: 'unchanged' },
  ] }, failed);
  assert.equal(differentScope.balancesUnresolved, false);
  assert.deepEqual(differentScope.balanceIssues, {});
});

test('mixed cached-only refreshes keep setup, history, and actionable connection health visible', () => {
  const cached = { cachedBalanceFallback: true, transactionsSynced: 1, connectionsAttempted: 2 };
  for (const [flag, kind] of [['pendingSetup', 'setup'], ['pendingHistory', 'history']]) {
    const feedback = plaidAccountRefreshFeedback({ ...cached, [flag]: 1 });
    assert.equal(feedback.notice.kind, kind);
    assert.match(feedback.notice.message, /last available balances/);
    assert.equal(feedback.balancesUnresolved, true);
  }
  const reconnect = syncIssueNotice({ ...cached, balanceRefreshesFailed: 1, reconnectRequired: 1 });
  assert.equal(reconnect.action, 'connections');
  const unsupported = syncIssueNotice({ ...cached, balanceRefreshesFailed: 1, unsupportedConnections: 1, unsupportedBalanceConnections: 1 });
  assert.match(unsupported.message, /can’t refresh some balances/);
  assert.equal(unsupported.severity, 'warning');
  const superseded = syncIssueNotice({ balanceRefreshesFailed: 1, supersededSyncs: 1 });
  assert.equal(superseded.message, 'Some balances could not update. Try refreshing again later.');
});

test('paused bank updates stay visible without offering a retry, even after using cached balances', () => {
  const paused = { connectionsAttempted: 1, pausedConnections: 1, transactionsFailed: 0,
    errors: ['Refresh is paused for some bank connections.'] };
  for (const result of [paused, { ...paused, transactionsSynced: 1, cachedBalanceFallback: true,
    balanceObservations: [{ itemId: 'paused-bank', outcome: 'unchanged' }] }]) {
    const notice = plaidAccountRefreshFeedback(result).notice;
    assert.equal(notice.kind, 'paused');
    assert.equal(notice.severity, 'warning');
    assert.equal(notice.action, 'connections');
    assert.match(notice.message, /Refresh is paused.*Check your bank for current (?:amounts|balances)/);
    if (result.cachedBalanceFallback) assert.match(notice.message, /last available balances/);
    assert.doesNotMatch(notice.message, /try again|refreshing again/i);
  }

  const repair = plaidConnectionRefreshFeedback({ ...paused, reconnectVerified: true }, { afterReconnect: true });
  assert.equal(repair.afterReconnect, false);
  assert.equal(repair.notice.kind, 'paused');
  assert.equal(repair.notice.action, 'connections');
});

test('a paused bank warning keeps independent bank correction and refresh deferral information', () => {
  const result = { connectionsAttempted: 2, pausedConnections: 1, activityReviewsRequired: 1, cachedBalanceFallback: true,
    refreshDeferrals: [{ itemId: 'third-bank', reason: 'retry_later', retryAfterSeconds: 30 }] };
  const { notice } = plaidAccountRefreshFeedback(result);
  assert.equal(notice.kind, 'paused');
  assert.equal(notice.action, 'connections');
  assert.match(notice.message, /Refresh is paused.*bank correction needs review.*Other bank refreshes were deferred/);
  assert.doesNotMatch(notice.message, /before refreshing again/i);
});

test('a pagination mutation restarts from the stored cursor and discards abandoned rows', async () => {
  const seen = [];
  const mutation = new Error('pagination changed');
  const responses = [
    response({ added: [fakeTransaction('abandoned')], next_cursor: 'stale-page', has_more: true }),
    mutation,
    response({ added: [fakeTransaction('fresh')], next_cursor: 'new-page', has_more: true }),
    response({ modified: [fakeTransaction('fresh', 2)], removed: [remove('existing')] }),
  ];
  const delta = await collectPlaidTransactionDelta(async (cursor) => {
    seen.push(cursor);
    const next = responses.shift();
    if (next instanceof Error) throw next;
    return next;
  }, 'stored', (error) => error === mutation);
  assert.deepEqual(seen, ['stored', 'stale-page', 'stored', 'new-page']);
  assert.deepEqual(delta, {
    changes: [{ operation: 'modified', transaction: fakeTransaction('fresh', 2) }],
    removed: ['existing'],
    cursor: 'end',
    historyPending: false,
    initialHistoryComplete: false,
  });
});

test('only the final provider state survives when changes overlap pages', async () => {
  const responses = [
    response({
      added: [fakeTransaction('transient')], removed: [remove('returned')],
      next_cursor: 'more', has_more: true,
    }),
    response({ removed: [remove('transient')], added: [fakeTransaction('returned')] }),
  ];
  const delta = await collectPlaidTransactionDelta(async () => responses.shift(), null, () => false);
  assert.deepEqual(delta.changes, [{ operation: 'added', transaction: fakeTransaction('returned') }]);
  assert.deepEqual(delta.removed, ['transient']);
});

test('pagination failures are bounded and partial data is never returned', async () => {
  const retryable = new Error('retryable');
  let attempts = 0;
  await assert.rejects(collectPlaidTransactionDelta(async () => {
    attempts += 1;
    throw retryable;
  }, null, (error) => error === retryable), { message: 'retryable' });
  assert.equal(attempts, 3);
  await assert.rejects(
    collectPlaidTransactionDelta(async () => response({ next_cursor: 'same', has_more: true }), 'same', () => false),
    /pagination did not advance/,
  );
});

test('initial transaction history can be pending without an error or a cursor', async () => {
  const initial = await collectPlaidTransactionDelta(
    async () => response({ next_cursor: '', transactions_update_status: 'NOT_READY' }),
    null,
    () => false,
  );
  assert.equal(initial.cursor, null);
  assert.equal(initial.historyPending, true);
  assert.equal(initial.initialHistoryComplete, false);
  const firstPage = await collectPlaidTransactionDelta(
    async () => response({ added: [fakeTransaction('recent')], transactions_update_status: 'INITIAL_UPDATE_COMPLETE' }),
    null,
    () => false,
  );
  assert.equal(firstPage.historyPending, true);
  assert.equal(firstPage.initialHistoryComplete, false);
  const ready = await collectPlaidTransactionDelta(
    async () => response({ transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' }),
    'prior',
    () => false,
  );
  assert.equal(ready.historyPending, false);
  assert.equal(ready.initialHistoryComplete, true);
  assert.equal(ready.cursor, 'end');
});

test('a one-bank cooldown retains the server retry time for a manual sync or reconnect', () => {
  const result = {
    connectionsAttempted: 0,
    refreshDeferrals: [{ itemId: 'bank', reason: 'recent', retryAfterSeconds: 43 }],
    errors: ['A bank refresh already finished recently.'],
  };
  for (const afterReconnect of [true, false]) {
    const feedback = plaidConnectionRefreshFeedback(result, { afterReconnect });
    assert.equal(feedback.afterReconnect, afterReconnect);
    assert.equal(feedback.notice.kind, 'deferred');
    assert.equal(feedback.notice.action, null);
    assert.match(feedback.notice.message, /Wait about 43 seconds/);
  }
});

test('foreground feedback distinguishes partial progress without displaying provider diagnostics', () => {
  assert.equal(syncIssueNotice({ transactionsSynced: 2 }), null);
  assert.match(syncIssueNotice({ transactionsSynced: 1, transactionsFailed: 1 }).message, /Some bank transactions refreshed/);
  assert.match(syncIssueNotice({ balanceRefreshesFailed: 1 }).message, /balances could not update/);
  assert.match(syncIssueNotice({ balanceRefreshesWithoutData: 1 }).message, /last recorded balances were kept/);
  assert.deepEqual(syncIssueNotice({ transactionsSynced: 1, balanceRefreshesPartial: 1 }), {
    kind: 'balances', severity: 'warning', action: 'refresh',
    message: 'Some bank balances refreshed. The last recorded balances were kept for the others.',
  });
  assert.match(syncIssueNotice({ transactionsFailed: 1, balanceRefreshesPartial: 1 }).message,
    /Some balances also could not update/);
  assert.equal(syncIssueNotice({ reconnectRequired: 1, transactionsFailed: 1 }).action, 'connections');
  assert.equal(syncIssueNotice({ pendingHistory: 1 }).severity, 'info');
  assert.equal(syncIssueNotice({ supersededSyncs: 1 }).action, null);
  assert.doesNotMatch(syncIssueNotice({ errors: ['internal sample'] }).message, /internal sample/);
});

test('refresh feedback distinguishes pending account setup from transaction history and clears on success', () => {
  const feedback = plaidAccountRefreshFeedback({ connectionsAttempted: 1, pendingSetup: 1 });
  assert.equal(feedback.notice.kind, 'setup');
  assert.match(feedback.notice.message, /Refresh banks.*finish importing accounts/);
  assert.doesNotMatch(feedback.notice.message, /reconnect|transaction history/i);
  assert.equal(feedback.notice.action, 'refresh');
  assert.equal(syncIssueNotice({ pendingHistory: 1 }).kind, 'history');
  assert.equal(plaidAccountRefreshFeedback({ connectionsAttempted: 1, transactionsSynced: 1 }, feedback).notice, null);
});

test('transaction failures keep incomplete balances outstanding through repeated skipped refreshes', () => {
  const partial = { connectionsAttempted: 2, transactionsSynced: 1, transactionsFailed: 1,
    balanceRefreshes: 1, balanceRefreshesPartial: 1 };
  const previous = plaidAccountRefreshFeedback(partial);
  assert.equal(previous.notice.kind, 'transactions');
  assert.match(previous.notice.message, /Some balances also could not update/);
  assert.equal(previous.balancesUnresolved, true);

  const skipped = { connectionsAttempted: 2, transactionsSynced: 2, balanceRefreshes: 0,
    balanceRefreshesSkipped: 2, balanceRefreshCooldownSeconds: 3600 };
  const warning = plaidAccountRefreshFeedback(skipped, previous);
  assert.equal(warning.balancesUnresolved, true);
  assert.deepEqual(warning.notice, { kind: 'balances', severity: 'warning', action: null,
    message: 'Some balances may still show their last recorded amounts. Mintea can refresh each bank’s balances once per hour.' });
  assert.deepEqual(plaidAccountRefreshFeedback(skipped, warning), warning);
  const mixed = plaidAccountRefreshFeedback({ ...skipped, balanceRefreshes: 1, balanceRefreshesSkipped: 1 }, warning);
  assert.deepEqual(mixed, warning);

  const needsReconnect = plaidAccountRefreshFeedback({ ...skipped, reconnectRequired: 1 }, warning);
  assert.equal(needsReconnect.notice.kind, 'connections');
  assert.equal(needsReconnect.balancesUnresolved, true);
  assert.deepEqual(plaidAccountRefreshFeedback(skipped, needsReconnect), warning);

  // A disconnect can invalidate one of the two receipts after a provider read.
  const rejected = plaidAccountRefreshFeedback({ connectionsAttempted: 2, transactionsSynced: 2,
    balanceRefreshes: 1, balanceRefreshesSkipped: 0 }, warning);
  assert.equal(rejected.balancesUnresolved, true);
  assert.equal(rejected.notice.severity, 'warning');
  assert.deepEqual(plaidAccountRefreshFeedback(skipped, rejected), warning);
  const complete = plaidAccountRefreshFeedback({ connectionsAttempted: 2, balanceRefreshes: 2 }, rejected);
  assert.equal(complete.notice, null);
  assert.equal(complete.balancesUnresolved, false);
  assert.equal(plaidAccountRefreshFeedback(skipped, complete).notice.severity, 'info');
  const changedScope = plaidAccountRefreshFeedback({ ...skipped, connectionsAttempted: 1, balanceRefreshesSkipped: 1 }, warning);
  assert.equal(changedScope.notice.severity, 'info');
  assert.equal(changedScope.balancesUnresolved, false);
  assert.match(plaidAccountRefreshFeedback({ ...skipped, balanceRefreshCooldownSeconds: undefined }).notice.message, /Try refreshing later/);
});

test('a single-bank retry retains saved balance guidance until a new outcome arrives', () => {
  const options = { afterReconnect: true };
  const previous = plaidConnectionRefreshFeedback({ connectionsAttempted: 1, reconnectVerified: true,
    transactionsFailed: 1, balanceRefreshesWithoutData: 1 }, options);
  assert.equal(previous.notice.kind, 'transactions');
  assert.equal(previous.afterReconnect, false);
  const skipped = { connectionsAttempted: 1, balanceRefreshes: 0, balanceRefreshesSkipped: 1 };
  const warning = plaidConnectionRefreshFeedback(skipped, { previous, afterReconnect: previous.afterReconnect });
  assert.equal(warning.notice.severity, 'warning');
  assert.match(warning.notice.message, /last recorded amounts.*Try refreshing later/);
  assert.deepEqual(plaidConnectionRefreshFeedback(skipped, { previous: warning, afterReconnect: false }), warning);
  assert.equal(plaidConnectionRefreshFeedback({ connectionsAttempted: 1, balanceRefreshes: 1 }, {
    previous: warning, afterReconnect: false,
  }).notice, null);
});

test('a verified Link return does not repeat consent verification when transaction history needs another retry', () => {
  const options = { afterReconnect: true };
  const pending = plaidConnectionRefreshFeedback({ reconnectVerified: true, pendingHistory: 1 }, options);
  assert.equal(pending.notice.kind, 'history');
  assert.equal(pending.notice.action, 'refresh');
  assert.equal(pending.afterReconnect, false);
  const retryLater = plaidConnectionRefreshFeedback({ reconnectVerified: true, transactionsFailed: 1 }, options);
  assert.equal(retryLater.afterReconnect, false);
  assert.equal(retryLater.notice.action, 'refresh');
  assert.equal(plaidConnectionRefreshFeedback({ reconnectVerified: false, transactionsFailed: 1 }, options).afterReconnect, true);
  assert.equal(plaidConnectionRefreshFeedback({ pendingHistory: 1 }, options).afterReconnect, true);
});

test('a confirmed coverage loss survives a failed refresh response and ends reconnect verification', async () => {
  const coverageLoss = {
    connectionsAttempted: 1, transactionsFailed: 1, reconnectVerified: false, unsupportedConnections: 1,
  };
  const client = createClient('https://local.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async () => Response.json(coverageLoss, { status: 502 }) },
  });
  const outcome = await syncPlaidItem(client, 'sample-item', { afterReconnect: true });
  const feedback = plaidConnectionRefreshFeedback(outcome, { afterReconnect: true });
  assert.equal(feedback.afterReconnect, false);
  assert.equal(feedback.notice.kind, 'unsupported');
  assert.equal(feedback.notice.action, 'connections');
  assert.match(feedback.notice.message, /statement import/);

  const balanceFailure = plaidAccountRefreshFeedback({ balanceRefreshesFailed: 1, unsupportedConnections: 1 });
  assert.equal(balanceFailure.balancesUnresolved, true);
  assert.equal(balanceFailure.notice.kind, 'unsupported');
});

test('balance-only coverage loss advises checking the bank and keeps the last recorded balance warning until refreshed', () => {
  const balanceOnly = { connectionsAttempted: 2, transactionsSynced: 2,
    balanceRefreshesFailed: 1, unsupportedConnections: 1, unsupportedBalanceConnections: 1 };
  const previous = plaidAccountRefreshFeedback(balanceOnly);
  assert.equal(previous.notice.kind, 'balances');
  assert.equal(previous.notice.action, null);
  assert.equal(previous.balancesUnresolved, true);
  assert.match(previous.notice.message, /Transactions may still update\. Check your bank for current balances/);
  assert.doesNotMatch(previous.notice.message, /reconnect|statement/i);

  const skipped = plaidAccountRefreshFeedback({ connectionsAttempted: 2, balanceRefreshes: 1, balanceRefreshesSkipped: 1 }, previous);
  const partial = plaidAccountRefreshFeedback({ connectionsAttempted: 2, balanceRefreshes: 2, balanceRefreshesPartial: 1 }, skipped);
  assert.deepEqual(partial, skipped);
  assert.equal(partial.notice.action, null);
  assert.match(partial.notice.message, /last recorded amounts.*Check your bank/);
  const complete = plaidAccountRefreshFeedback({ connectionsAttempted: 2, balanceRefreshes: 2 }, partial);
  assert.equal(complete.notice, null);
  assert.equal(complete.balancesUnresolved, false);

  const discovery = syncIssueNotice({ ...balanceOnly, transactionsSynced: 0, transactionsFailed: 1 });
  assert.equal(discovery.action, null);
  assert.match(discovery.message, /transactions couldn’t update.*Check your bank/);
  assert.doesNotMatch(discovery.message, /reconnect|statement|may still update/i);

  const mixed = syncIssueNotice({ ...balanceOnly, unsupportedConnections: 2 });
  assert.equal(mixed.kind, 'unsupported');
  assert.equal(mixed.action, 'connections');
  assert.match(mixed.message, /stopped syncing and others couldn’t refresh balances/);
  assert.equal(plaidConnectionRefreshFeedback({ ...balanceOnly, reconnectVerified: true }, { afterReconnect: true }).afterReconnect, false);
  assert.equal(plaidConnectionRefreshFeedback(balanceOnly, { afterReconnect: true }).afterReconnect, true);
});

test('the client retains successful Link verification from a non-2xx transaction refresh', async () => {
  const requests = [];
  const verifiedFailure = {
    connectionsAttempted: 1, transactionsFailed: 1, transactionsSynced: 0, reconnectVerified: true,
  };
  const replies = [
    [502, verifiedFailure],
    [200, { connectionsAttempted: 1, transactionsFailed: 0, transactionsSynced: 1 }],
  ];
  const client = createClient('https://local.example.test', 'synthetic-key', {
    auth: { persistSession: false, autoRefreshToken: false },
    global: { fetch: async (url, init) => {
      assert.equal(url, 'https://local.example.test/functions/v1/plaid-sync');
      requests.push(JSON.parse(init.body));
      const [status, reply] = replies.shift();
      return Response.json(reply, { status });
    } },
  });
  const outcome = await syncPlaidItem(client, 'sample-item', { afterReconnect: true });
  assert.deepEqual(outcome, verifiedFailure);
  const retry = plaidConnectionRefreshFeedback(outcome, { afterReconnect: true });
  assert.equal(retry.afterReconnect, false);
  assert.equal(retry.notice.action, 'refresh');
  const recovered = await syncPlaidItem(client, 'sample-item', retry.afterReconnect ? { afterReconnect: true } : {});
  assert.equal(recovered.transactionsSynced, 1);
  assert.deepEqual(requests, [{ itemId: 'sample-item', afterReconnect: true }, { itemId: 'sample-item' }]);
});

test('Link requests can pin the original reader and pass cancellation to token creation, exchange, and sync', async () => {
  const requests = [];
  const signals = [];
  const client = createClient('https://local.example.test', 'synthetic-key', {
    accessToken: async () => 'other-reader',
    global: { fetch: async (url, init) => {
      requests.push([new URL(url).pathname, new Headers(init.headers).get('Authorization'), JSON.parse(init.body)]);
      signals.push(init.signal);
      return Response.json({});
    } },
  });
  const reader = 'launch-reader';
  const createLink = new AbortController();
  const exchange = new AbortController();
  const sync = new AbortController();
  await createLinkToken(client, { platform: 'android', itemId: 'original-bank' }, reader, createLink.signal);
  await exchangePublicToken(client, { publicToken: 'synthetic', phoneNumber: '+15550100000' }, reader, exchange.signal);
  await syncPlaidItem(client, 'original-bank', { afterReconnect: true }, reader, sync.signal);
  assert.deepEqual(requests, [
    ['/functions/v1/plaid-link-token', 'Bearer launch-reader', { platform: 'android', itemId: 'original-bank' }],
    ['/functions/v1/plaid-exchange', 'Bearer launch-reader', { publicToken: 'synthetic', phoneNumber: '+15550100000' }],
    ['/functions/v1/plaid-sync', 'Bearer launch-reader', { itemId: 'original-bank', afterReconnect: true }],
  ]);
  assert.deepEqual(signals, [createLink.signal, exchange.signal, sync.signal]);
});

test('Link transport preserves a dedicated iOS callback and explicit null', async () => {
  const requests = [];
  const client = createClient('https://local.example.test', 'synthetic-key', {
    accessToken: async () => 'current-reader',
    global: { fetch: async (url, init) => {
      assert.equal(new URL(url).pathname, '/functions/v1/plaid-link-token');
      const request = JSON.parse(init.body);
      requests.push(request);
      return Response.json({ linkToken: 'synthetic-ios-link', iosRedirectUri: request.iosRedirectUri });
    } },
  });
  const iosRedirectUri = 'https://mintea.example.com/link/ios';
  for (const expected of [iosRedirectUri, null]) {
    const reply = await createLinkToken(client, { platform: 'ios', iosRedirectUri: expected });
    assert.equal(reply.iosRedirectUri, expected);
  }
  assert.deepEqual(requests, [{ platform: 'ios', iosRedirectUri }, { platform: 'ios', iosRedirectUri: null }]);
});

test('the read-only Plaid status uses the current reader and recognizes only the known legacy reply', async () => {
  const requests = [];
  let reply;
  const client = createClient('https://local.example.test', 'synthetic-key', {
    accessToken: async () => 'replacement-reader',
    global: { fetch: async (url, init) => {
      requests.push([new URL(url).pathname, new Headers(init.headers).get('Authorization'), JSON.parse(init.body), init.signal]);
      return reply;
    } },
  });
  const { signal } = new AbortController();
  const check = () => fetchPlaidExchangeStatus(client, 'reviewing-reader', signal);
  for (const status of ['pending', 'uncertain', 'none']) {
    reply = Response.json({ status });
    assert.equal(await check(), status);
  }
  const oldReply = { error: 'Restart Plaid Link to connect this bank.' };
  reply = Response.json(oldReply, { status: 400 });
  assert.equal(await check(), 'legacy');
  for (const [body, status] of [[oldReply, 500], [{ error: 'Unexpected response' }, 400],
    [{ status: 'other' }, 200], [{ status: 'none', itemId: 'unexpected' }, 200]]) {
    reply = Response.json(body, { status });
    await assert.rejects(check(), /Could not check the latest bank connection/);
  }
  assert.ok(requests.every(([path, bearer, body, requestSignal]) => path === '/functions/v1/plaid-exchange' &&
    bearer === 'Bearer reviewing-reader' && Object.keys(body).length === 1 && body.action === 'status' && requestSignal === signal));
});

test('final page validation declines changed batches with a missing or regressed cursor', async () => {
  await assert.rejects(collectPlaidTransactionDelta(async () => response({
    modified: [fakeTransaction('changed')], next_cursor: '',
  }), 'stored', () => false), /pagination did not advance/);

  const pages = [
    response({ added: [fakeTransaction('first')], next_cursor: 'second', has_more: true }),
    response({ removed: [remove('old')], next_cursor: 'stored' }),
  ];
  await assert.rejects(collectPlaidTransactionDelta(async () => pages.shift(), 'stored', () => false),
    /pagination did not advance/);

  const noChanges = await collectPlaidTransactionDelta(async () => response({ next_cursor: 'stored' }), 'stored', () => false);
  assert.equal(noChanges.cursor, 'stored');
  const emptyTerminal = [
    response({ added: [fakeTransaction('first')], next_cursor: 'second', has_more: true }),
    response({ next_cursor: 'second' }),
  ];
  assert.equal((await collectPlaidTransactionDelta(async () => emptyTerminal.shift(), 'stored', () => false)).changes.length, 1);
});

test('a later page cannot erase a known pending predecessor from the completed batch', async () => {
  const posted = { ...fakeTransaction('posted'), account_id: 'bank', pending: false, pending_transaction_id: 'pending' };
  const updated = { ...posted, amount: 2, pending_transaction_id: null };
  const pages = [
    response({ added: [posted], next_cursor: 'more', has_more: true }),
    response({ modified: [updated], removed: [remove('pending')] }),
  ];
  const delta = await collectPlaidTransactionDelta(async () => pages.shift(), null, () => false);
  assert.deepEqual(delta.changes, [{ operation: 'modified', transaction: { ...updated, pending_transaction_id: 'pending' } }]);
});

test('provider transaction currency wins and a missing currency uses the linked account denomination', () => {
  assert.equal(plaidTransactionCurrency('USD', null, 'CAD'), 'USD');
  assert.equal(plaidTransactionCurrency(null, 'CAD', 'USD'), 'CAD');
  assert.equal(plaidTransactionCurrency(null, null, ' eur '), 'EUR');
  assert.equal(plaidTransactionCurrency(null, null, undefined), null);
  assert.equal(plaidTransactionCurrency(null, 'UNKNOWN', 'CAD'), null);
});

test('consent recovery needs the same provider Item and a confirmed healthy response', () => {
  const healthy = { item_id: 'bank', error: null, consent_expiration_time: '2027-02-07T18:45:00Z' };
  assert.deepEqual(readPlaidConsent(healthy, 'bank'), { consent_expires_at: healthy.consent_expiration_time });
  assert.deepEqual(readPlaidConsent({ ...healthy, consent_expiration_time: null }, 'bank'), { consent_expires_at: null });
  assert.deepEqual(readPlaidConsent({ ...healthy, consent_expiration_time: undefined }, 'bank'), {});
  assert.equal(readPlaidConsent(healthy, 'other-bank'), null);
  assert.equal(readPlaidConsent({ ...healthy, error: { error_code: 'ITEM_LOGIN_REQUIRED' } }, 'bank'), null);
  assert.equal(readPlaidConsent({ item_id: 'bank' }, 'bank'), null);
});

test('reconnect uses permanent error codes only from the expected Item', () => {
  for (const error_code of ['ITEM_NOT_SUPPORTED', 'INSTITUTION_NO_LONGER_SUPPORTED']) {
    const item = { item_id: 'bank', error: { error_code } };
    assert.equal(isPermanentPlaidCoverageError(readPlaidItemErrorCode(item, 'bank')), true);
    assert.equal(readPlaidItemErrorCode(item, 'another-bank'), null);
  }
  for (const error_code of ['INSTITUTION_NOT_RESPONDING', 'PRODUCTS_NOT_SUPPORTED', 'ITEM_LOGIN_REQUIRED']) {
    const item = { item_id: 'bank', error: { error_code } };
    assert.equal(readPlaidItemErrorCode(item, 'bank'), error_code);
    assert.equal(isPermanentPlaidCoverageError(error_code), false);
  }
  assert.equal(readPlaidItemErrorCode({ item_id: 'bank', error: 'ITEM_NOT_SUPPORTED' }, 'bank'), null);
});

test('availability is an isolated no-token action on the read-capable worker and rejects legacy or malformed replies', async () => {
  const requests = [];
  let reply;
  const client = createClient('https://local.example.test', 'synthetic-key', {
    accessToken: async () => 'replacement-reader',
    global: { fetch: async (url, init) => {
      requests.push([new URL(url).pathname, new Headers(init.headers).get('Authorization'), JSON.parse(init.body), init.signal]);
      return reply;
    } },
  });
  const { signal } = new AbortController();
  const check = () => fetchPlaidLinkAvailability(client, 'original-reader', signal);
  const periodEndsAt = new Date(Date.now() + 86400000).toISOString();
  for (const row of [{ availability: 'available', periodEndsAt }, { availability: 'unavailable', periodEndsAt: null },
    { availability: 'unknown', periodEndsAt: null }]) {
    reply = Response.json(row);
    assert.deepEqual(await check(), row);
  }
  for (const row of [{ availability: 'available', periodEndsAt: '2027-02-30T00:00:00.000Z' },
    { availability: 'available', periodEndsAt: '2020-02-15T00:00:00.000Z' },
    { availability: 'unknown', periodEndsAt }, { availability: 'available', periodEndsAt, extra: 'secret' },
    { availability: 'available' }, { status: 'none' }, null]) {
    reply = Response.json(row);
    await assert.rejects(check(), /Could not check bank availability/);
  }
  reply = Response.json({ error: 'Invalid bank connection status request.' }, { status: 400 });
  await assert.rejects(check(), /Could not check bank availability/);
  assert.ok(requests.every(([path, bearer, body, requestSignal]) => path === '/functions/v1/plaid-exchange' &&
    bearer === 'Bearer original-reader' && Object.keys(body).length === 1 &&
    body.action === 'availability-v1' && requestSignal === signal));
});
