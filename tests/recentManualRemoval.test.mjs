import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import * as accountDisambiguation from '../apps/mintea/lib/accountDisambiguation.ts';
import { formatFullDate } from '../packages/core/src/domain/dates.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';

const require = createRequire(import.meta.url);
function load(path, modules, globals = {}) {
  const source = readFileSync(new URL('../apps/mintea/' + path, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(source, { fileName: path,
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });
  const exports = {};
  new Function('require', 'exports', ...Object.keys(globals), outputText)(
    (module) => modules[module] ?? require(module), exports, ...Object.values(globals));
  return exports;
}

function* nodes(tree) {
  if (Array.isArray(tree)) {
    for (const child of tree) yield* nodes(child);
  } else if (tree != null) {
    yield tree;
    if (tree.props) yield* nodes(tree.props.children);
  }
}

const first = { transaction_id: 'first', request_id: 'first-request', deadline: 1500, description: 'Grocery fixture',
  account_id: 'card', account_name: 'Card fixture', currency: 'CAD', amount_cents: -2500, date: '2026-12-20', was_hidden: true };
const card = { id: first.account_id, name: first.account_name, household_id: 'home', owner_user_id: 'owner',
  visibility: 'private', is_manual: true, type: 'credit', currency: 'CAD' };
const twin = { ...card, id: 'other-card', currency: 'USD' };

function screen() {
  const calls = [];
  const receiptChanges = [];
  const sessionScope = {};
  const timers = new Set();
  let slots = [];
  let slot;
  let mountKey;
  let unmount;
  let viewerId = 'owner';
  let now = 1000;
  let focused = true;
  let status = 'ready';
  let online = true;
  let accounts = [card];
  let preview;
  let error;
  let mutation;
  let query;
  let refetches = 0;
  let invalidations = 0;
  let accessChecks = 0;
  let revision = 0;
  let verify = async () => {};
  const queries = {
    cancelQueries: async () => {},
    setQueryData(_key, apply) { preview = apply(preview); },
    invalidateQueries: async () => { invalidations++; },
  };
  const monitor = {
    getSnapshot: () => ({ status, revision, cache: queries }),
    verifyAfterReturn: async () => { accessChecks++; await verify(); },
  };
  const { RecentManualRemoval } = load('components/RecentManualRemoval.tsx', {
    react: {
      useState(initial) {
        const index = slot++;
        const state = slots;
        if (!(index in state)) state[index] = initial;
        return [state[index], (value) => { state[index] = typeof value === 'function' ? value(state[index]) : value; }];
      },
      useRef(value) { return slots[slot++] ??= { current: value }; },
      useMemo: (factory) => factory(),
      useEffect(effect) { effect(); },
      useLayoutEffect(effect) { unmount ??= effect(); },
    },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => ({ isFocused: () => focused }) },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => online }, useQueryClient: () => queries,
      useQuery(options) {
        query = options;
        return { isSuccess: true, data: preview, refetch: async () => { refetches++; } };
      },
      useMutation(options) {
        return { mutate(request) {
          mutation = (async () => {
            try {
              await options.mutationFn(request);
              await options.onSuccess(null, request);
            } catch (caught) { await options.onError(caught, request); }
            finally { options.onSettled(); }
          })();
        } };
      },
    },
    '@mintea/core': { formatFullDate, formatMoney, undoManualTransactionRemoval: async (_client, id, requestId) => {
      calls.push([id, requestId]);
      if (error) throw error;
    } },
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ status, monitor }) },
    '../lib/accountDisambiguation': accountDisambiguation,
    '../lib/editedActivityOutcome': { updateEditedActivityRemoval: (_cache, scope, id, change) => receiptChanges.push({ scope, id, change }) },
    '../lib/useAccountDisambiguation': {
      useAccountDisambiguation: (rows, viewerId, householdId) =>
        accountDisambiguation.distinguishAccounts(rows ?? [], new Map(), { viewerId, householdId }),
    },
    '../lib/recentManualRemoval': { fetchRecentManualRemoval() {} },
    './DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    './LedgerActionDialog': { LedgerActionDialog: 'LedgerActionDialog' },
    './ui': { Button: 'Button' },
  }, {
    performance: { now: () => now }, setTimeout: (expire) => { timers.add(expire); return expire; },
    clearTimeout: (expire) => timers.delete(expire),
  });
  function render() {
    slot = 0;
    const result = RecentManualRemoval({ viewerId, householdId: 'home', online, accounts, heading: { current: null },
      activityScope: { viewerId, householdId: 'home', revision, sessionScope } });
    if (result?.key !== mountKey) {
      unmount?.();
      unmount = undefined;
      mountKey = result?.key;
      slots = [];
    }
    return result && [...nodes(result.type(result.props))];
  }
  return {
    button: (label) => render()?.find((node) => node.type === 'Button' && node.props.label === label)?.props,
    text: () => (render() ?? []).filter((node) => typeof node === 'string').join(' '),
    render, calls, receiptChanges, query: () => query, refetches: () => refetches, invalidations: () => invalidations,
    setAccounts: (value) => { accounts = value; },
    setPreview: (value) => { preview = value; }, setError: (value) => { error = value; }, saved: () => mutation,
    accessChecks: () => accessChecks, beforeRetry: (check) => { verify = check; },
    focus: (value) => { focused = value; }, access: (value) => { status = value; },
    changeRevision: () => { revision++; },
    switchViewer(value) { viewerId = value; preview = null; render(); },
    setOnline: (value) => { online = value; },
    expire() { now = 1501; for (const action of timers) action(); timers.clear(); },
  };
}

test('Activity offers a scoped removal review from a fresh mount and restores only the reviewed receipt', async () => {
  const ui = screen();
  ui.setPreview(first);
  assert.ok(ui.button('Recently removed'));
  assert.deepEqual(ui.query().queryKey, ['transactions', 'recent-manual-removal', 'owner', 'home']);
  assert.equal(ui.query().gcTime, 0);
  assert.doesNotMatch(ui.text(), /Grocery fixture|Card fixture/);
  ui.button('Recently removed').onPress();
  assert.equal(ui.refetches(), 1);
  assert.match(ui.text(), /Grocery fixture.*25\.00.*December 20, 2026.*Card fixture.*hidden transaction/);
  ui.button('Restore transaction').onPress();
  await ui.saved();
  assert.deepEqual(ui.calls, [['first', 'first-request']]);
  const [receipt] = ui.receiptChanges;
  assert.equal(ui.receiptChanges.length, 1);
  assert.deepEqual(receipt.change, { kind: 'restored', requestId: 'first-request' });
  assert.equal(receipt.id, 'first');
  assert.equal(receipt.scope.viewerId, 'owner');
  assert.equal(receipt.scope.householdId, 'home');
  assert.equal(ui.invalidations(), 1);
  assert.match(ui.text(), /Transaction restored/);
  assert.doesNotMatch(ui.text(), /Grocery fixture/);
  ui.button('Done').onPress();
  assert.equal(ui.button('Recently removed'), undefined);
});

test('Activity qualifies a matching account by ID using visible namesakes', () => {
  const ui = screen();
  ui.setPreview(first);
  ui.setAccounts([twin, card]);
  ui.button('Recently removed').onPress();
  assert.match(ui.text(), /Card fixture · CAD.*hidden transaction/);
  assert.doesNotMatch(ui.text(), /Card fixture · USD|details unavailable/);
  ui.setAccounts([card, { ...twin, is_hidden: true }, { ...twin, owner_user_id: 'another-owner' },
    { ...twin, household_id: 'another-home' }, { ...twin, deleted_at: 'yesterday' },
    { ...twin, merged_into_account_id: card.id }]);
  assert.match(ui.text(), /Card fixture.*hidden transaction/);
  assert.doesNotMatch(ui.text(), /Card fixture · CAD|details unavailable/);
});

test('Activity keeps the server name and does not infer the account from an incomplete or older receipt', () => {
  const ui = screen();
  ui.setPreview(first);
  ui.button('Recently removed').onPress();
  for (const catalog of [undefined, [twin], [twin, { ...card, name: 'Old name' }]]) {
    ui.setAccounts(catalog);
    assert.match(ui.text(), /Card fixture · Account details unavailable/);
    assert.doesNotMatch(ui.text(), /Card fixture · (CAD|USD)|Old name/);
    assert.ok(ui.button('Restore transaction'));
  }
  ui.setAccounts([card, twin]);
  ui.setPreview({ ...first, account_id: null });
  assert.match(ui.text(), /Card fixture · Account details unavailable/);
  assert.ok(ui.button('Restore transaction'));
});

test('a different removal must be reviewed explicitly, and stale or expired reviews hide the details', async () => {
  const ui = screen();
  ui.setPreview(first);
  ui.button('Recently removed').onPress();
  const replacement = { ...first, transaction_id: 'second', request_id: 'second-request', description: 'New fixture' };
  ui.setPreview(replacement);
  assert.equal(ui.button('Restore transaction'), undefined);
  assert.doesNotMatch(ui.text(), /Grocery fixture|New fixture/);
  ui.button('Review latest removal').onPress();
  assert.match(ui.text(), /New fixture/);
  ui.setError(Object.assign(new Error('Outdated'), { code: '40001' }));
  ui.button('Restore transaction').onPress();
  await ui.saved();
  assert.deepEqual(ui.calls, [['second', 'second-request']]);
  assert.doesNotMatch(ui.text(), /New fixture/);
  assert.match(ui.text(), /can no longer be undone/);
  assert.equal(ui.invalidations(), 1);
  ui.button('Done').onPress();
  ui.setPreview(first);
  ui.button('Recently removed').onPress();
  ui.expire();
  assert.equal(ui.button('Restore transaction'), undefined);
  assert.doesNotMatch(ui.text(), /Grocery fixture/);
  assert.match(ui.text(), /can no longer be undone/);
});

test('uncertain restores can be checked again and protected screens and offline reviews withhold details', async () => {
  const ui = screen();
  ui.setPreview(first);
  ui.button('Recently removed').onPress();
  ui.setOnline(false);
  assert.match(ui.text(), /Reconnect/);
  assert.doesNotMatch(ui.text(), /Grocery fixture/);
  assert.equal(ui.button('Restore transaction'), undefined);
  ui.setOnline(true);
  ui.setError(new Error('Connection lost'));
  ui.button('Restore transaction').onPress();
  await ui.saved();
  assert.match(ui.text(), /Couldn’t confirm the restore/);
  await ui.button('Check again').onPress();
  await ui.saved();
  assert.equal(ui.invalidations(), 2);
  ui.access('checking');
  assert.equal(ui.render(), null);
  ui.access('ready');
  ui.focus(false);
  assert.equal(ui.render(), null);
});

test('a lost restore response is confirmed through the original request after the preview disappears', async () => {
  const ui = screen();
  ui.setPreview(first);
  ui.button('Recently removed').onPress();
  ui.setError(new Error('Response lost'));
  ui.button('Restore transaction').onPress();
  await ui.saved();
  ui.setPreview(null);
  ui.setError(undefined);
  assert.equal(ui.button('Restore transaction'), undefined);
  await ui.button('Check again').onPress();
  await ui.saved();
  assert.deepEqual(ui.calls, [['first', 'first-request'], ['first', 'first-request']]);
  assert.equal(ui.accessChecks(), 1);
  assert.match(ui.text(), /Transaction restored/);
});

test('checking an uncertain restore never uses a newer receipt', async () => {
  const ui = screen();
  ui.setPreview(first);
  ui.button('Recently removed').onPress();
  ui.setError(new Error('Response lost'));
  ui.button('Restore transaction').onPress();
  await ui.saved();
  const later = { ...first, transaction_id: 'later', request_id: 'later-request', deadline: 5000 };
  ui.setPreview(later);
  ui.setError(Object.assign(new Error('Replaced'), { code: '40001' }));
  await ui.button('Check again').onPress();
  await ui.saved();
  assert.deepEqual(ui.calls, [['first', 'first-request'], ['first', 'first-request']]);
  assert.match(ui.text(), /can no longer be undone/);
  ui.button('Review latest removal').onPress();
  assert.ok(ui.button('Restore transaction'));
});

test('retry stops if the activity changes, the reader switches, access rotates, connectivity drops or the original window expires', async () => {
  for (const breakScope of ['focus', 'switch', 'revision', 'offline', 'expiry']) {
    const ui = screen();
    ui.setPreview(first);
    ui.button('Recently removed').onPress();
    ui.setError(new Error('Response lost'));
    ui.button('Restore transaction').onPress();
    await ui.saved();
    // Refreshing the preview must not extend the deadline of the actual request.
    ui.setPreview({ ...first, deadline: 5000 });
    const deferred = Promise.withResolvers();
    ui.beforeRetry(() => deferred.promise);
    const retry = ui.button('Check again').onPress();
    if (breakScope === 'focus') ui.focus(false);
    if (breakScope === 'switch') ui.switchViewer('another-reader');
    if (breakScope === 'revision') ui.changeRevision();
    if (breakScope === 'offline') ui.setOnline(false);
    if (breakScope === 'expiry') ui.expire();
    deferred.resolve();
    await retry;
    assert.deepEqual(ui.calls, [['first', 'first-request']], breakScope);
    if (breakScope === 'switch') assert.equal(ui.button('Check again'), undefined);
    if (breakScope === 'expiry') assert.match(ui.text(), /before Undo expired/);
    if (breakScope === 'offline') assert.equal(ui.button('Check again').disabled, true);
  }
});

test('the preview uses remaining server time discounted by the request duration', async () => {
  let time = 1000;
  const { deadline, ...data } = first;
  const { fetchRecentManualRemoval } = load('lib/recentManualRemoval.ts', {}, { performance: { now: () => time } });
  const signal = new AbortController().signal;
  const client = { rpc(name, params) {
    assert.equal(name, 'recent_manual_transaction_removal_v2');
    assert.deepEqual(params, { p_household_id: 'home' });
    return { async abortSignal(requestSignal) {
      assert.equal(requestSignal, signal);
      time += 200;
      return { data: [{ ...data, checked_at: '2026-12-22T00:00:00.000Z', expires_at: '2026-12-22T00:00:01.000Z' }] };
    } };
  } };
  assert.deepEqual(await fetchRecentManualRemoval(client, 'home', signal), { ...data, deadline: 2000 });
});

test('the preview falls back only when v2 is unavailable and older responses have no account key', async () => {
  const { deadline, account_id, ...data } = first;
  const { fetchRecentManualRemoval } = load('lib/recentManualRemoval.ts', {}, { performance: { now: () => 1000 } });
  const signal = new AbortController().signal;
  const calls = [];
  let code = 'PGRST202';
  const client = { rpc(name, params) {
    assert.deepEqual(params, { p_household_id: 'home' });
    return { async abortSignal(requestSignal) {
      assert.equal(requestSignal, signal);
      calls.push(name);
      return name.endsWith('_v2') ? { error: { code, message: 'Preview unavailable' } } :
        { data: [{ ...data, checked_at: '2026-12-22T00:00:00.000Z', expires_at: '2026-12-22T00:00:01.000Z' }] };
    } };
  } };
  assert.deepEqual(await fetchRecentManualRemoval(client, 'home', signal), { ...data, account_id: null, deadline: 2000 });
  assert.deepEqual(calls.splice(0), ['recent_manual_transaction_removal_v2', 'recent_manual_transaction_removal']);
  code = '42501';
  await assert.rejects(fetchRecentManualRemoval(client, 'home', signal), /Preview unavailable/);
  assert.deepEqual(calls, ['recent_manual_transaction_removal_v2']);
});
