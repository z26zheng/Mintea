import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as csv from '../packages/core/src/domain/csvImport.ts';
import * as manualAccounts from '../packages/core/src/domain/manualAccounts.ts';
import * as checklist from '../apps/mintea/lib/csvImportChecklist.ts';

const account = {
  id: 'manual-checking', name: 'Travel checking', currency: 'USD', type: 'depository', is_manual: true,
  household_id: 'home', owner_user_id: 'reader', visibility: 'private', deleted_at: null, merged_into_account_id: null,
};
const statement = [
  'Date;Description;Account;Amount;Currency',
  '03/04/2026;Purchase at home;Travel card;-54.05;USD',
  '04/05/2026;Possible second purchase;Travel card;-19.80;USD',
  '21/04/2026;Foreign debit;Travel card;-8,25;EUR',
].join('\r\n');

function workflow(accounts = [account]) {
  const file = new URL('../apps/mintea/app/import/index.tsx', import.meta.url);
  const source = readFileSync(file, 'utf8') + '\nexport { Import };';
  const { outputText } = ts.transpileModule(source, {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const slots = [];
  let cursor;
  const requests = [];
  const profile = { isSuccess: true, data: { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' }, refetch() {} };
  const render = (type, props) => ({ type, props });
  let handlers;
  const react = {
    useEffect() {},
    useMemo: (get) => get(),
    useState(initial) {
      const index = cursor++;
      if (!(index in slots)) slots[index] = typeof initial === 'function' ? initial() : initial;
      return [slots[index], (next) => { slots[index] = typeof next === 'function' ? next(slots[index]) : next; }];
    },
    useRef: (current) => react.useState({ current })[0],
  };
  const modules = {
    react,
    'react/jsx-runtime': { jsx: render, jsxs: render, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-router': { useRouter: () => ({}) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => queryKey[0] === 'profile' ? profile : { isSuccess: true, data: accounts },
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: (options) => {
        handlers = options;
        return { isPending: false, reset() {}, mutate: (request) => requests.push(request) };
      },
    },
    '@mintea/core': { ...csv, ...manualAccounts, accountsQuery: () => ({ queryKey: ['accounts'] }),
      profileQuery: () => ({ queryKey: ['profile'] }) },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/CsvColumnMapping': { CsvColumnMapping: 'CsvColumnMapping' },
    '../../components/CsvImportChecklist': { CsvImportChecklist: 'CsvImportChecklist' },
    '../../components/CsvPurchaseOverlaps': { CsvPurchaseOverlaps: 'CsvPurchaseOverlaps' },
    '../../components/CsvSourceAccountPicker': { CsvSourceAccountPicker: 'CsvSourceAccountPicker', csvSourceAccountLabel: (row) => row.label },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'IconBadge', 'ModalHeader', 'Screen', 'SegmentedControl']
      .map((name) => [name, name])),
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/csvImportChecklist': checklist,
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useReportingDate': { useReportingDate: (zone) => zone === 'UTC' ? '2027-01-01' : '2026-12-31' },
    '../../lib/pickCsvFile': { canPickCsvFiles: true, pickCsvFile: async () => ({ name: 'travel.csv', text: statement }) },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);
  function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return node?.props ? [node, ...elements(node.props.children)] : [];
  }
  return {
    requests,
    profile,
    async complete(result) {
      await handlers.onSuccess(result, requests.at(-1));
      handlers.onSettled();
    },
    show() {
      cursor = 0;
      const route = exports.Import();
      const nodes = elements(typeof route.type === 'function' ? route.type(route.props) : route);
      return {
        button: (label) => nodes.find(({ type, props }) => type === 'Button' && props.label === label)?.props,
        control: (value) => nodes.find(({ type, props }) => type === 'SegmentedControl' &&
          props.options.some((option) => option.value === value)).props,
        accountPicker: nodes.find(({ type }) => type === 'AccountPicker')?.props,
        overlaps: nodes.find(({ type }) => type === 'CsvPurchaseOverlaps')?.props,
        error: nodes.find(({ type }) => type === 'ErrorNotice')?.props,
      };
    },
  };
}

test('a failed profile refresh preserves CSV mapping and blocks actions until retry succeeds', async () => {
  const view = workflow();
  const initial = view.show();
  assert.equal(initial.overlaps.today, '2026-12-31');
  await initial.button('Choose CSV file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().control('mdy').onChange('mdy');

  Object.assign(view.profile, { isSuccess: false, isError: true });
  const unavailable = view.show();
  assert.equal(unavailable.control('mdy').value, 'mdy');
  assert.equal(unavailable.overlaps.disabled, true);
  assert.equal(unavailable.button('Preview import').disabled, true);
  assert.match(unavailable.error.message, /verify your household/);
  unavailable.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);

  Object.assign(view.profile, { isSuccess: true, isError: false });
  view.show().button('Preview import').onPress();
  assert.equal(view.requests[0].input.rows[0].date, '2026-03-04');
});

test('CSV offers only available two-decimal ledgers, including linked accounts', () => {
  const bank = { ...account, id: 'linked', is_manual: false, plaid_item_id: 'institution' };
  const unusable = [{ ...account, id: 'hidden', is_hidden: true }, { ...bank, id: 'yen', currency: 'JPY' },
    { ...account, id: 'home', type: 'real_estate' }, { ...account, id: 'merged', merged_into_account_id: 'linked' }];
  assert.deepEqual(workflow([...unusable, bank, account]).show().accountPicker.accounts, [account, bank]);
  assert.ok(workflow(unusable).show().button('Add manual account'));
  assert.equal(workflow([{ ...account, household_id: 'previous' }]).show().button('Add manual account'), undefined);
});

test('review asks for an ambiguous date and can revisit possible matches after importing the confirmed rows', async () => {
  const view = workflow();
  await view.show().button('Choose CSV file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  let screen = view.show();
  assert.equal(screen.control('mdy').value, '');
  assert.equal(screen.button('Preview import').disabled, true);
  screen.button('Preview import').onPress();
  assert.equal(view.requests.length, 0);

  screen.control('mdy').onChange('mdy');
  screen = view.show();
  screen.button('Preview import').onPress();
  const [preview] = view.requests;
  const [ready, possible] = preview.input.rows;
  assert.deepEqual(preview.input.rows.map(({ line, date, amountCents }) => [line, date, amountCents]),
    [[2, '2026-03-04', -5405], [3, '2026-04-05', -1980]]);
  const plan = { toImport: [ready], duplicates: [], possibleMatches: [possible], pendingMatches: [], rows: preview.input.rows };
  await view.complete({ plan, imported: 0, changed: false });
  const commit = view.show().button('Import 1 transaction');
  commit.onPress();
  commit.onPress();
  assert.equal(view.requests.length, 2);
  assert.deepEqual(view.requests[1].approval, { approved: [2], reviewedPossible: [3], reviewedPending: [], overrides: [] });
  await view.complete({ plan, imported: 1, changed: false });
  view.show().button('Preview again').onPress();
  assert.equal(view.requests.length, 3);
  assert.equal(view.requests[2].approval, undefined);
  assert.deepEqual(view.requests[2].input.rows, preview.input.rows);
});
