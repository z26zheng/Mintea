import assert from 'node:assert/strict';
import test from 'node:test';
import { registerHooks } from 'node:module';
import { createClient } from '@supabase/supabase-js';
import { collectPlaidTransactionDelta } from '../supabase/functions/_shared/plaidTransactionDelta.ts';
import { plaidTransactionCurrency } from '../supabase/functions/_shared/plaidTransactionCurrency.ts';
import { readPlaidConsent } from '../supabase/functions/_shared/plaidConsent.ts';
import { plaidAccountRefreshFeedback, plaidConnectionRefreshFeedback, syncIssueNotice } from '../packages/core/src/domain/plaidSync.ts';

const corePrefix = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(
    context.parentURL?.startsWith(corePrefix) && specifier.startsWith('.') && !specifier.endsWith('.ts')
      ? `${specifier}.ts` : specifier,
    context,
  );
} });
const { createLinkToken, exchangePublicToken, fetchPlaidExchangeStatus, syncPlaidItem } = await import('../packages/core/src/plaid/index.ts');
hooks.deregister();

const fakeTransaction = (transaction_id, amount = 1) => ({ transaction_id, amount });
const response = (fields = {}) => ({
  added: [], modified: [], removed: [], next_cursor: 'end', has_more: false, ...fields,
});
const remove = (transaction_id) => ({ transaction_id });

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
  const ready = await collectPlaidTransactionDelta(
    async () => response({ transactions_update_status: 'HISTORICAL_UPDATE_COMPLETE' }),
    'prior',
    () => false,
  );
  assert.equal(ready.historyPending, false);
  assert.equal(ready.cursor, 'end');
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
