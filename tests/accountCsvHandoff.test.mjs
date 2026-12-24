import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import * as csv from '../packages/core/src/domain/csv.ts';

const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(specifier === './requestDeadline' ? specifier + '.ts' : specifier, context);
} });
const fileHandoff = await import('../apps/mintea/lib/fileHandoff.ts');
hooks.deregister();

const source = new URL('../apps/mintea/app/export/index.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
  fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const jsx = (type, props, key) => ({ type, props, key });
const first = { id: 'card', name: 'Household card', type: 'credit', visibility: 'family', household_id: 'home',
  owner_user_id: 'reader', currency: 'USD', current_balance_cents: -1234, available_balance_cents: null, limit_cents: 30000,
  is_manual: true, is_asset: false, include_in_net_worth: true, is_hidden: false, merged_into_account_id: null,
  institution: { name: 'Fixture bank' } };
const second = { ...first, id: 'checking', name: 'Checking', type: 'depository', current_balance_cents: 62000 };

function exportScreen(platform) {
  const slots = [];
  const previewReads = [];
  const accountAccessReads = [];
  const copies = [];
  let rows = [first, second];
  let session = { queryViewer: 'reader', sessionScope: {}, client: {} };
  let cursor = 0;
  let pending;
  let beforeRead;
  let shareSheet;
  let transactionRead;
  function useState(initial) {
    const id = cursor++;
    if (!(id in slots)) slots[id] = initial;
    return [slots[id], (next) => { slots[id] = next; }];
  }
  const accountRows = (id) => (id ? rows.filter((entry) => entry.id === id) : rows).map((entry) => ({ ...entry }));
  const modules = {
    react: { useState, useRef: (current) => useState({ current })[0], useEffect: (run) => {
      const slot = cursor++;
      if (!(slot in slots)) slots[slot] = run();
    } },
    'react/jsx-runtime': { jsx, jsxs: jsx, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: platform }, Keyboard: { dismiss() {} }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => ({ isSuccess: true, data: queryKey[0] === 'export-accounts' ? rows
        : { id: session.queryViewer, household_id: 'home', timezone: 'UTC' } }),
      useMutation: (options) => {
        const slot = cursor++;
        const state = slots[slot] ??= {};
        const reset = () => { delete state.current; };
        const current = state.current;
        return { isPending: false, ...current, reset, isError: !!current?.error, mutate: (input) => {
          const call = { variables: input, isPending: true };
          state.current = call;
          pending = (async () => {
            try { call.data = await options.mutationFn(input); }
            catch (error) { call.error = error; }
            finally { options.onSettled(call.data, call.error, input); call.isPending = false; }
          })();
        } };
      },
    },
    'expo-router': { useRouter: () => ({}), useNavigation: () => ({ isFocused: () => true }) },
    '@mintea/core': {
      ...csv, safeFileName: (name) => `${name}.csv`, profileQuery: () => ({ queryKey: ['profile'] }),
      toIsoDateInTimeZone: () => '2026-12-23',
      fetchAccountsForExport: async (_, id) => { previewReads.push(id); await beforeRead; return accountRows(id); },
      fetchActiveAccountsForExport: async (_, id) => { accountAccessReads.push(id); return accountRows(id); },
      fetchTransactionsForExport: async (_, options) => {
        transactionRead = options;
        return [{ id: 'payment', account_id: 'card', account: { ...rows[0] }, description: 'Purchase',
          date: '2026-12-20', currency: 'USD', amount_cents: -1234, tags: [] }];
      },
      exportTransactionRevisions: (entries) => entries.map(({ id }) => ({ id })),
      verifyExportTransactionRevisions: async () => {},
      exportTransactionReferences: () => ({}),
      verifyExportTransactionReferences: async () => {},
    },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/DateInput': { DateInput: 'DateInput' },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice', IconBadge: 'IconBadge', ModalHeader: 'ModalHeader', Screen: 'Screen' },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => ({}) },
    '../../lib/accountDisambiguation': { accountChoiceLabel: (row) => row.name },
    '../../lib/auth': { useAuth: () => ({ isCurrentSession: () => true, ...session }) },
    '../../lib/saveFile': { canSaveFiles: true, saveTextFile: async (_, contents, mime, isCurrent, verify, handoff) => {
      assert.equal(mime, 'text/csv');
      if (!isCurrent()) return false;
      await fileHandoff.prepareFileHandoff(verify, handoff);
      if (!isCurrent()) return false;
      handoff.onHandoff();
      copies.push(contents);
      await shareSheet;
      return true;
    } },
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: () => new Map() },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-23' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name], exports);
  const Export = exports.default().props.children.type;
  function render() {
    cursor = 0;
    const nodes = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      nodes.push(node);
      visit(node.props.children);
    }
    visit(Export());
    return (type, match = () => true) => nodes.find((node) => node.type === type && match(node))?.props;
  }
  const button = (label) => render()('Button', (node) => node.props.label === label);
  async function press(label) { button(label).onPress(); await pending; }
  return { copies, previewReads, accountAccessReads, press, button, render, transactionRead: () => transactionRead,
    error: () => render()('ErrorNotice')?.message,
    exportAccounts: () => render()('Pressable', (node) => node.key === 'accounts').onPress(),
    choose: (account) => render()('AccountPicker').onSelect(account),
    change: (next) => { rows = next; },
    switchReader: () => { session = { ...session, queryViewer: 'other', sessionScope: {} }; },
    waitForRead: (promise) => { beforeRead = promise; },
    waitForShare: (promise) => { shareSheet = promise; },
  };
}

test('stacked export controls keep their own height until each group actually becomes a row', () => {
  for (const platform of ['web', 'ios', 'android']) {
    const find = exportScreen(platform).render();
    const records = find('View', ({ props }) => props.accessibilityLabel === 'Records to export');
    const panels = find('View', ({ props }) => props.className?.split(' ').includes('lg:flex-row'));
    for (const [group, breakpoint] of [[records, 'sm'], [panels, 'lg']]) {
      assert.ok(group.className.split(' ').includes(breakpoint + ':flex-row'));
      assert.equal(group.children.length, 2);
      for (const child of group.children) {
        const layout = child.props.className.split(' ');
        assert.equal(layout.includes('flex-1'), false, 'stacked controls must not overlap on phones');
        assert.ok(layout.includes(breakpoint + ':flex-1'), 'wide columns still share available width');
      }
    }
  }
});

test('app-wide and per-account CSV reject corrected balances, names, limits and institution labels until refreshed', async () => {
  for (const [platform, selected, save] of [['web', undefined, 'Download CSV'], ['ios', first.id, 'Save or share CSV']]) {
    const view = exportScreen(platform);
    view.exportAccounts();
    if (selected) view.choose(first);
    await view.press('Preview CSV');
    for (const change of [{ current_balance_cents: -2745 }, { name: 'Updated card' }, { limit_cents: 75000 }, { institution: { name: 'Updated bank' } }]) {
      view.change([{ ...first, ...change }, second]);
      await view.press(save);
      assert.match(view.error(), /Account details or access changed/);
      assert.deepEqual(view.copies, []);
    }
    view.change([{ ...first, current_balance_cents: -2745 }, second]);
    await view.press('Refresh preview');
    if (selected) view.change([{ ...first, current_balance_cents: -2745 }, { ...second, current_balance_cents: 43000 }]);
    await view.press(save);
    assert.equal(view.copies.length, 1);
    assert.match(view.copies[0], /-27\.45/);
    assert.ok(view.previewReads.every((id) => id === selected));
    assert.deepEqual(view.accountAccessReads, []);
    assert.equal(view.copies[0].includes('Checking'), !selected);
  }
});

test('transaction CSV respects the selected account and rechecks the account name before export', async () => {
  const view = exportScreen('web');
  view.choose(first);
  await view.press('Preview CSV');
  assert.equal(view.transactionRead().accountId, first.id);
  view.change([{ ...first, name: 'Corrected card name' }, second]);
  await view.press('Download CSV');
  assert.match(view.error(), /Account details or access changed/);
  assert.deepEqual(view.copies, []);
  assert.deepEqual(view.accountAccessReads, [first.id]);
});

test('a user switch during the final account CSV read retires the preview and prevents handoff', async () => {
  const view = exportScreen('web');
  view.exportAccounts();
  await view.press('Preview CSV');
  const finalRead = Promise.withResolvers();
  view.waitForRead(finalRead.promise);
  const save = view.press('Download CSV');
  view.switchReader();
  assert.equal(view.button('Download CSV'), undefined);
  finalRead.resolve();
  await save;
  assert.deepEqual(view.copies, []);
});

test('canceling a CSV export keeps the preview and a retry must pass a fresh check', async () => {
  for (const [platform, label] of [['web', 'Download CSV'], ['android', 'Save or share CSV']]) {
    const view = exportScreen(platform);
    view.exportAccounts();
    await view.press('Preview CSV');
    const read = Promise.withResolvers();
    view.waitForRead(read.promise);
    const pending = view.press(label);
    const cancel = view.button('Cancel CSV export').onPress;
    cancel();
    await pending;
    assert.equal(view.button(label).disabled, false);
    assert.deepEqual(view.copies, []);

    view.waitForRead(undefined);
    view.change([{ ...first, name: 'Updated card' }, second]);
    await view.press(label);
    assert.match(view.error(), /Account details or access changed/);
    assert.deepEqual(view.copies, []);
    await view.press('Refresh preview');
    const chooser = Promise.withResolvers();
    const heldRead = Promise.withResolvers();
    view.waitForRead(heldRead.promise);
    view.waitForShare(chooser.promise);
    const retry = view.press(label);
    const cancelRetry = view.button('Cancel CSV export').onPress;
    cancel();
    heldRead.resolve();
    await new Promise((resolve) => setImmediate(resolve));
    assert.equal(view.copies.length, 1);
    assert.equal(view.button('Cancel CSV export'), undefined);
    cancelRetry();
    assert.equal(view.button(label).disabled, true);
    chooser.resolve();
    await retry;
    read.resolve();
    assert.equal(view.copies.length, 1);
  }
});
