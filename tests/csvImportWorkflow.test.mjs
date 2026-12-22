import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as csv from '../packages/core/src/domain/csvImport.ts';
import * as manualAccounts from '../packages/core/src/domain/manualAccounts.ts';
import * as checklist from '../apps/mintea/lib/csvImportChecklist.ts';
import * as categoryReview from '../apps/mintea/lib/csvCategoryReview.ts';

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

function workflow(accounts = [account], csvText = statement, dimensions = { width: 390, fontScale: 1 }) {
  const file = new URL('../apps/mintea/app/import/index.tsx', import.meta.url);
  const source = readFileSync(file, 'utf8') + '\nexport { Import };';
  const { outputText } = ts.transpileModule(source, {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const slots = [];
  let cursor;
  const requests = [];
  const destinations = [];
  const focus = [];
  let nextFile = { name: 'travel.csv', text: csvText };
  const opener = {};
  const profile = { isSuccess: true, data: { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' }, refetch() {} };
  const tree = { isSuccess: true, data: [], refetch() {} };
  const render = (type, props, key) => {
    // React coerces keys to strings. A collision between the preview and
    // category editor can leave previous totals and rows mounted on screen.
    if (Array.isArray(props.children)) {
      const keys = props.children.flatMap((child) => child?.key == null ? [] : [String(child.key)]);
      assert.equal(new Set(keys).size, keys.length, 'review panels must have distinct sibling keys');
    }
    return { type, props, key };
  };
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
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View', useWindowDimensions: () => dimensions },
    'expo-router': { useRouter: () => ({ replace: (target) => destinations.push(target) }) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => queryKey[0] === 'profile' ? profile : queryKey[0] === 'categoryTree' ? tree : { isSuccess: true, data: accounts },
      useQueryClient: () => ({ invalidateQueries: async () => {} }),
      useMutation: (options) => {
        handlers = options;
        return { isPending: false, reset() {}, mutate: (request) => requests.push(request) };
      },
    },
    '@mintea/core': { ...csv, ...manualAccounts, accountsQuery: () => ({ queryKey: ['accounts'] }),
      profileQuery: () => ({ queryKey: ['profile'] }), categoryTreeQuery: () => ({ queryKey: ['categoryTree'] }) },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/CsvColumnMapping': { CsvColumnMapping: 'CsvColumnMapping' },
    '../../components/CsvImportCategories': { CsvImportCategories: 'CsvImportCategories' },
    '../../components/CsvImportChecklist': { CsvImportChecklist: 'CsvImportChecklist' },
    '../../components/CsvPurchaseOverlaps': { CsvPurchaseOverlaps: 'CsvPurchaseOverlaps' },
    '../../components/CsvSourceAccountPicker': { CsvSourceAccountPicker: 'CsvSourceAccountPicker', csvSourceAccountLabel: (row) => row.label },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'IconBadge', 'ModalHeader', 'Screen', 'SegmentedControl']
      .map((name) => [name, name])),
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/csvImportChecklist': checklist,
    '../../lib/csvCategoryReview': categoryReview,
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({
      captureOrigin: () => opener,
      request: (key, origin) => { if (origin !== undefined) assert.equal(origin, opener); focus.push(key); },
      target: (key) => key, cancel() {},
    }) },
    '../../lib/useReportingDate': { useReportingDate: (zone) => zone === 'UTC' ? '2027-01-01' : '2026-12-31' },
    '../../lib/pickCsvFile': { canPickCsvFiles: true, pickCsvFile: async () => nextFile },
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
    destinations,
    focus,
    choose: (result) => { nextFile = result; },
    profile,
    tree,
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
        section: (title) => nodes.find(({ type, props }) => type.name === 'SectionHeading' && props.title === title)?.props,
        accountPicker: nodes.find(({ type }) => type === 'AccountPicker')?.props,
        checklist: nodes.find(({ type }) => type === 'CsvImportChecklist')?.props,
        categories: nodes.find(({ type }) => type === 'CsvImportCategories')?.props,
        preview: nodes.find(({ type }) => type.name === 'ImportPreview')?.props,
        text: nodes.flatMap(({ type, props }) => type === 'Text' && typeof props.children === 'string' ? [props.children] : []).join(' '),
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

test('standard Monarch and Mint exports preview both signs and keep exact matches out of the write approval', async () => {
  for (const [header, purchase, refund, direction] of [
    ['Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
      '2026-12-16,Corner market,Groceries,Checking,POS MARKET,personal note,-28.50,Home',
      '2026-12-17,Market return,Groceries,Checking,POS REFUND,,4.70,', 'positive-inflow'],
    ['Date,Description,Original Description,Amount,Transaction Type,Category,Account Name,Labels,Notes',
      '12/16/2026,Corner market,POS MARKET,28.50,debit,Groceries,Checking,Home,personal note',
      '12/17/2026,Market return,POS REFUND,4.70,credit,Groceries,Checking,,', 'direction-column'],
  ]) {
    const view = workflow([account], [header, purchase, refund].join('\r\n'));
    await view.show().button('Choose CSV file').onPress();
    view.show().accountPicker.onSelect(account);
    const current = view.show();
    assert.equal(current.control(direction).value, direction);
    assert.equal(current.button('Preview import').disabled, false);
    assert.equal(current.button('Import 2 transactions'), undefined);
    assert.match(current.text, /Details in your CSV.*Categories · 2 rows.*Notes · 1 row.*Tags · 1 row/);
    assert.doesNotMatch(current.text, /personal note/);
    current.button('Preview import').onPress();
    const [preview] = view.requests;
    assert.deepEqual(preview.input.rows, [
      { line: 2, date: '2026-12-16', amountCents: -2850, description: 'Corner market', originalDescription: 'POS MARKET' },
      { line: 3, date: '2026-12-17', amountCents: 470, description: 'Market return', originalDescription: 'POS REFUND' },
    ]);
    const [duplicate, fresh] = preview.input.rows;
    await view.complete({ plan: { toImport: [fresh], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: preview.input.rows },
      imported: 0, changed: false });
    const reviewed = view.show();
    assert.match(reviewed.text, /Categories · 1 row/);
    assert.doesNotMatch(reviewed.text, /Notes ·|Tags ·/);
    assert.equal(view.requests.length, 1);
    reviewed.button('Import 1 transaction').onPress();
    assert.deepEqual(view.requests[1].approval.approved, [3]);
    await view.complete({ plan: { toImport: [fresh], duplicates: [duplicate], possibleMatches: [], pendingMatches: [], rows: preview.input.rows },
      imported: 1, changed: false });
    view.show().button('Review account in Activity').onPress();
    assert.deepEqual(view.destinations, [{ pathname: '/(tabs)/transactions', params: { accountId: account.id, review: '1' } }]);
  }
});

async function previewCategoryFile() {
  const view = workflow([account], [
    'Date,Merchant,Category,Account,Original Statement,Notes,Amount,Tags',
    '2026-12-13,Bakery,Restaurants,Checking,BAKE,source-only,-18.56,private',
    '2026-12-14,Bakery,Restaurants,Checking,BAKE RETURN,,5.78,',
    '2026-12-16,Store,Groceries,Checking,STORE,,-68.95,',
    '2026-12-16,Market,Groceries,Checking,MARKET,,-69.95,',
  ].join('\n'));
  view.tree.data = [{ id: 'food', household_id: 'home', name: 'Dining', type: 'expense', categories:
    ['Groceries', 'Restaurants'].map((name) => ({ id: name.toLowerCase(), name, group_id: 'food', household_id: 'home',
      system_key: null, updated_at: '2026-12-10T15:33:05.123456Z' })) }];
  await view.show().button('Choose CSV file').onPress();
  view.show().accountPicker.onSelect(account);
  assert.equal(view.show().categories, undefined);
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  const plan = { rows, toImport: rows.slice(0, 2), duplicates: [rows[2]], possibleMatches: [rows[3]], pendingMatches: [] };
  await view.complete({ plan, changed: false, imported: 0 });
  return { view, plan };
}

test('category choices apply only to the reviewed rows and reveal what still stays in the statement', async () => {
  const { view, plan } = await previewCategoryFile();
  const initial = view.show();
  assert.equal(initial.categories.choices.size, 0);
  assert.deepEqual(initial.categories.suggestions.map(({ source, lines }) => [source, lines]), [['Restaurants', [2, 3]]]);
  assert.match(initial.text, /What stays in the CSV.*Categories · 2 rows/);
  initial.categories.onToggle(initial.categories.suggestions[0]);
  const selected = view.show();
  assert.equal(selected.categories.selectedCount, 2);
  assert.deepEqual([...selected.preview.categories], [[2, 'Restaurants'], [3, 'Restaurants']]);
  assert.doesNotMatch(selected.text, /Categories ·/);
  assert.match(selected.text, /Notes · 1 row.*Tags · 1 row/);
  selected.button('Import 2 transactions').onPress();
  const { approval } = view.requests.at(-1);
  assert.deepEqual(approval.categoryReview, {
    destination: { name: account.name, household_id: 'home', owner_user_id: 'reader', visibility: 'private', type: 'depository' },
    assignments: [2, 3].map((line) => ({ line, categoryId: 'restaurants', name: 'Restaurants',
      updatedAt: '2026-12-10T15:33:05.123456Z', groupId: 'food', groupName: 'Dining', groupType: 'expense' })),
  });
  assert.doesNotMatch(JSON.stringify(approval), /source-only|Groceries/);
  await view.complete({ plan, changed: false, imported: 2 });
  assert.equal(view.show().categories, undefined);
  assert.ok(view.show().button('Review account in Activity'));
});

test('a category revision, failed refresh or changed ledger cannot replace a reviewed assignment', async () => {
  const { view, plan } = await previewCategoryFile();
  const { categories } = view.show();
  categories.onToggle(categories.suggestions[0]);
  view.tree.isFetching = true;
  assert.equal(view.show().button('Import 2 transactions').disabled, true);
  view.tree.isFetching = false;
  view.tree.isError = true;
  view.show().button('Import 2 transactions').onPress();
  assert.equal(view.requests.length, 1);
  view.tree.isError = false;
  view.tree.data[0].categories[1].updated_at = '2026-12-10T15:33:05.123457Z';
  const stale = view.show();
  assert.equal(stale.categories.stale, true);
  assert.equal(stale.button('Import 2 transactions').disabled, true);
  stale.button('Import 2 transactions').onPress();
  assert.equal(view.requests.length, 1);
  stale.categories.onClear();
  const fresh = view.show();
  fresh.categories.onToggle(fresh.categories.suggestions[0]);
  view.show().button('Import 2 transactions').onPress();
  assert.equal(view.requests.at(-1).approval.categoryReview.assignments[0].updatedAt, '2026-12-10T15:33:05.123457Z');
  await view.complete({ plan, imported: 0, changed: true });
  assert.equal(view.show().categories.choices.size, 0);
  assert.match(view.show().error.message, /ledger changed/);
});

test('an included possible match cannot silently acquire an earlier category selection', async () => {
  const { view } = await previewCategoryFile();
  const current = view.show();
  current.preview.onOverride(5);
  const expanded = view.show();
  const groceries = expanded.categories.suggestions.find(({ source }) => source === 'Groceries');
  assert.deepEqual(groceries.lines, [5]);
  expanded.categories.onToggle(groceries);
  view.show().preview.onOverride(5);
  const reduced = view.show();
  assert.equal(reduced.categories.stale, true);
  assert.equal(reduced.button('Import 2 transactions').disabled, true);
  reduced.categories.onClear();
  view.show().button('Import 2 transactions').onPress();
  assert.equal(view.requests.at(-1).approval.categoryReview, undefined);
  assert.deepEqual(view.requests.at(-1).approval.overrides, []);
});

test('a canceled picker keeps a reviewed file but a failed replacement revokes its approval', async () => {
  const view = workflow();
  await view.show().button('Choose CSV file').onPress();
  assert.equal(view.focus.at(-1), 'file');
  assert.equal(view.show().section('Statement CSV').headingRef, 'file');
  assert.match(view.show().text, /Choose a destination account to preview/);
  view.show().accountPicker.onSelect(account);
  assert.match(view.show().text, /Choose the date order/);
  view.show().control('mdy').onChange('mdy');
  assert.match(view.show().text, /under Amount signs/);
  view.show().control('positive-inflow').onChange('positive-inflow');
  view.show().button('Preview import').onPress();
  const rows = view.requests[0].input.rows;
  await view.complete({ plan: { toImport: rows, duplicates: [], possibleMatches: [], pendingMatches: [], rows },
    imported: 0, changed: false });
  const action = 'Import 2 transactions';
  assert.equal(view.show().button(action).disabled, false);
  view.choose(null);
  await view.show().button('Choose another file').onPress();
  assert.equal(view.focus.at(-1), 'picker');
  assert.equal(view.show().button(action).disabled, false);
  view.choose({ name: 'no-rows.csv', text: 'Date,Description,Amount' });
  await view.show().button('Choose another file').onPress();
  const failed = view.show();
  assert.equal(view.focus.at(-1), 'response');
  assert.match(failed.error.message, /previous file is still selected/);
  assert.equal(failed.section('Statement CSV').detail, 'travel.csv');
  assert.equal(failed.button(action), undefined);
  assert.equal(failed.button('Preview import').disabled, false);
  failed.button('Preview import').onPress();
  assert.equal(view.requests.length, 2);
  assert.equal(view.requests.at(-1).approval, undefined);
  assert.deepEqual(view.requests.at(-1).input.rows, rows);
});

test('detailed Rocket Money preview separates reused account numbers and explains source exclusions', async () => {
  const view = workflow([account], [
    'Date,Original Date,Account Type,Account Name,Account Number,Institution Name,Name,Custom Name,Amount,Description,Category,Note,Ignored From',
    '12/16/2026,12/14/2026,checking,Checking,9981,Harbor Bank,Market,Groceries,19.27,POS MARKET,Groceries,private note,Budgets',
    '12/17/2026,12/15/2026,checking,Checking,9981,Maple Bank,Market,,-4.70,POS REFUND,Groceries,,',
  ].join('\r\n'));
  await view.show().button('Choose CSV file').onPress();
  const { checklist } = view.show();
  assert.equal(view.focus.at(-1), 'file');
  assert.equal(checklist.headingRef, 'file');
  assert.equal(view.show().section('Statement CSV').headingRef, undefined);
  assert.deepEqual(checklist.groups.map(({ institution, count }) => [institution, count]), [['Harbor Bank', 1], ['Maple Bank', 1]]);
  checklist.onSelect(checklist.groups[0]);
  assert.equal(view.focus.at(-1), 'destination');
  assert.equal(view.show().section('Destination account').headingRef, 'destination');
  view.show().accountPicker.onSelect(account);
  const current = view.show();
  assert.equal(current.button('Preview import').disabled, true);
  current.control('positive-outflow').onChange('positive-outflow');
  const formatted = view.show();
  assert.match(formatted.text, /Report exclusions · 1 row/);
  assert.match(formatted.text, /hide it in Activity/);
  assert.doesNotMatch(formatted.text, /private note|Budgets/);
  assert.equal(view.requests.length, 0);
  formatted.button('Preview import').onPress();
  assert.equal(view.focus.at(-1), 'response');
  assert.deepEqual(view.requests[0].input.rows, [
    { line: 2, date: '2026-12-16', amountCents: -1927, description: 'Groceries', originalDescription: 'POS MARKET' },
  ]);
});

test('a narrow Mint preview stacks signs and focuses review after the account check', async () => {
  const dimensions = { width: 320, fontScale: 1 };
  const view = workflow([account], [
    'Date,Description,Original Description,Amount,Transaction Type,Category,Account Name,Labels,Notes',
    '12/17/2026,Market,POS,7.18,debit,Groceries,Checking,,',
  ].join('\n'), dimensions);
  await view.show().button('Choose CSV file').onPress();
  view.show().accountPicker.onSelect(account);
  const phone = view.show();
  assert.equal(phone.control('direction-column').columns, 1);
  assert.equal(phone.section('Amount signs').level, 3);
  assert.equal(phone.section('Review the import').headingRef, undefined);
  dimensions.width = 720;
  assert.equal(view.show().control('direction-column').columns, undefined);
  dimensions.fontScale = 2;
  assert.equal(view.show().control('direction-column').columns, 1);
  phone.button('Preview import').onPress();
  const [preview] = view.requests;
  await view.complete({ plan: { toImport: preview.input.rows, duplicates: [], possibleMatches: [], pendingMatches: [] },
    imported: 0, changed: false });
  assert.equal(view.show().section('Review the import').headingRef, 'response');
  assert.equal(view.requests.length, 1);
});

test('split review identifies allocations without showing their metadata or writing on cancel', async () => {
  const view = workflow([account], [
    'Date,Description,Account,Amount,Split of,Note',
    '2026-12-16,Market,Checking,-12.00,,',
    '2026-12-16,Market part,Checking,-5.00,parent,private split note',
  ].join('\r\n'));
  await view.show().button('Choose CSV file').onPress();
  view.show().accountPicker.onSelect(account);
  view.show().control('positive-inflow').onChange('positive-inflow');
  const formatted = view.show();
  assert.match(formatted.text, /1 split allocation stays in the CSV/);
  assert.match(formatted.text, /recreate splits/);
  assert.doesNotMatch(formatted.text, /Notes ·|private split note/);
  await formatted.button('Choose another file').onPress();
  assert.equal(view.requests.length, 0);
  assert.doesNotMatch(view.show().text, /1 split allocation stays in the CSV/);
});
