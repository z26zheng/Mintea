import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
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
  account_name: 'Card fixture', currency: 'CAD', amount_cents: -2500, date: '2026-12-20', was_hidden: true };

function screen() {
  const calls = [];
  const slots = [];
  const timers = new Set();
  let slot;
  let now = 1000;
  let focused = true;
  let status = 'ready';
  let online = true;
  let preview;
  let error;
  let mutation;
  let query;
  let refetches = 0;
  let invalidations = 0;
  const queries = {
    cancelQueries: async () => {},
    setQueryData(_key, apply) { preview = apply(preview); },
    invalidateQueries: async () => { invalidations++; },
  };
  const { RecentManualRemoval } = load('components/RecentManualRemoval.tsx', {
    react: {
      useState(initial) {
        const index = slot++;
        if (!(index in slots)) slots[index] = initial;
        return [slots[index], (value) => { slots[index] = value; }];
      },
      useRef(value) { return slots[slot++] ??= { current: value }; },
      useMemo: (factory) => factory(),
      useEffect(effect) { effect(); },
    },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused },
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
    '../lib/accountAccessBoundary': { useAccountAccess: () => ({ status }) },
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
    const result = RecentManualRemoval({ viewerId: 'owner', householdId: 'home', online, heading: { current: null } });
    return result && [...nodes(result.type(result.props))];
  }
  return {
    button: (label) => render()?.find((node) => node.type === 'Button' && node.props.label === label)?.props,
    text: () => (render() ?? []).filter((node) => typeof node === 'string').join(' '),
    render, calls, query: () => query, refetches: () => refetches, invalidations: () => invalidations,
    setPreview: (value) => { preview = value; }, setError: (value) => { error = value; }, saved: () => mutation,
    focus: (value) => { focused = value; }, access: (value) => { status = value; },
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
  assert.equal(ui.invalidations(), 1);
  assert.match(ui.text(), /Transaction restored/);
  assert.doesNotMatch(ui.text(), /Grocery fixture/);
  ui.button('Done').onPress();
  assert.equal(ui.button('Recently removed'), undefined);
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
  ui.button('Check again').onPress();
  assert.equal(ui.invalidations(), 2);
  ui.access('checking');
  assert.equal(ui.render(), null);
  ui.access('ready');
  ui.focus(false);
  assert.equal(ui.render(), null);
});

test('the preview uses remaining server time discounted by the request duration', async () => {
  let time = 1000;
  const { deadline, ...data } = first;
  const { fetchRecentManualRemoval } = load('lib/recentManualRemoval.ts', {}, { performance: { now: () => time } });
  const signal = new AbortController().signal;
  const client = { rpc(name, params) {
    assert.equal(name, 'recent_manual_transaction_removal');
    assert.deepEqual(params, { p_household_id: 'home' });
    return { async abortSignal(requestSignal) {
      assert.equal(requestSignal, signal);
      time += 200;
      return { data: [{ ...data, checked_at: '2026-12-22T00:00:00.000Z', expires_at: '2026-12-22T00:00:01.000Z' }] };
    } };
  } };
  assert.deepEqual(await fetchRecentManualRemoval(client, 'home', signal), { ...data, deadline: 2000 });
});
