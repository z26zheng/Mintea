import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import * as choiceKeyboard from '../apps/mintea/lib/choiceKeyboard.ts';

import * as csv from '../packages/core/src/domain/csv.ts';
import { parseCsv } from '../packages/core/src/domain/csvImport.ts';
import * as dates from '../packages/core/src/domain/dates.ts';
import * as disambiguation from '../apps/mintea/lib/accountDisambiguation.ts';

const core = new URL('../packages/core/src/', import.meta.url);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const extensionless = context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return nextResolve(extensionless ? `${specifier}.ts` : specifier, context);
} });
const { exportTransactionReferences, verifyExportTransactionReferences } = await import(new URL('db/export.ts', core));
hooks.deregister();

function referenceReader(tables) {
  const requests = [];
  return {
    requests,
    from(table) {
      let filter = () => true;
      let after = () => true;
      let columns;
      const order = [];
      const query = {
        select(value) { columns = value; return query; },
        in(column, ids) {
          assert.ok(ids.length <= 100);
          requests.push({ table, ids });
          filter = (row) => ids.includes(row[column]);
          return query;
        },
        gt(column, value) { after = (row) => row[column] > value; return query; },
        or(expression) {
          const [, before, lastTag] = /^transaction_id\.gt\.([^,]+),and\(transaction_id\.eq\.[^,]+,tag_id\.gt\.([^)]+)\)$/.exec(expression);
          after = ({ transaction_id, tag_id }) => transaction_id > before || (transaction_id === before && tag_id > lastTag);
          return query;
        },
        order(column) { order.push(column); return query; },
        limit() { return query; },
        abortSignal() { return query; },
        then(resolve) {
          assert.equal(columns, table === 'transaction_tags' ? 'transaction_id,tag_id' : 'id,name');
          const key = (row) => order.map((column) => row[column]).join('/');
          const data = (tables[table] ?? []).filter((row) => filter(row) && after(row)).sort((a, b) => key(a).localeCompare(key(b))).slice(0, 2);
          return Promise.resolve(tables.error === table
            ? { data: null, error: { message: 'Internal database diagnostic' } } : { data, error: null }).then(resolve);
        },
      };
      return query;
    },
  };
}

function exportScreen({ accounts = [], rows = [], verify = async () => {}, client = referenceReader({}) } = {}) {
  const file = new URL('../apps/mintea/app/export/index.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { Export };', {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const instant = '2027-01-01T03:00:00Z';
  const profile = { isSuccess: false, data: undefined, refetch() {} };
  const reads = [];
  const files = [];
  const mutations = [];
  const results = [];
  const state = [];
  let slot = 0;
  let mutationSlot = 0;
  const element = (type, props) => ({ type, props });
  const modules = {
    react: {
      useLayoutEffect(effect) { const index = slot++; if (!(index in state)) state[index] = effect(); },
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (next) => { state[index] = next; }];
      },
      useRef(current) { const index = slot++; return state[index] ??= { current }; },
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-router': { useRouter: () => ({}), useNavigation: () => ({ isFocused: () => true, addListener: () => () => {} }) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => queryKey[0] === 'profile' ? profile : { isSuccess: true, data: accounts },
      useMutation(options) {
        const index = mutationSlot++;
        return { data: results[index], isPending: false, reset() { results[index] = undefined; }, mutate(input) {
          mutations.push(options.mutationFn(input).then((result) => {
            results[index] = result;
            options.onSettled?.(result, null, input);
            return result;
          }, (error) => {
            options.onSettled?.(undefined, error, input);
            throw error;
          }));
        } };
      },
    },
    '@mintea/core': {
      ...dates, ...csv,
      profileQuery: () => ({ queryKey: ['profile'] }),
      fetchTransactionsForExport: async (_, { accountId, range }) => {
        reads.push({ accountId, range });
        return accountId ? rows.filter(({ account_id }) => account_id === accountId) : rows;
      },
      fetchActiveAccountsForExport: async (_, id) => id ? accounts.filter((row) => row.id === id) : accounts,
      exportTransactionRevisions: (rows) => rows.map(({ id, household_id, account_id, updated_at, is_hidden }) =>
        ({ id, household_id, account_id, updated_at, is_hidden })),
      verifyExportTransactionRevisions: verify,
      exportTransactionReferences,
      verifyExportTransactionReferences,
    },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/DateInput': { DateInput: 'DateInput' },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'IconBadge', 'ModalHeader', 'Screen'].map((name) => [name, name])),
    '../../lib/auth': { useAuth: () => ({ client, queryViewer: 'reader', sessionScope: state, isCurrentSession: () => true }) },
    '../../lib/accountDisambiguation': disambiguation,
    '../../lib/useAccountDisambiguation': { useAccountDisambiguation: (rows, viewerId, householdId) =>
      rows && viewerId && householdId ? disambiguation.distinguishAccounts(rows, new Map(), { viewerId, householdId }) : new Map() },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => null },
    '../../lib/choiceKeyboard': choiceKeyboard,
    '../../lib/fileHandoff': { watchBrowserFileHandoff: () => undefined },
    '../../lib/saveFile': { canSaveFiles: true, saveTextFile: async (name, content, mime, isCurrent, verifyBeforeHandoff, handoff) => {
      await verifyBeforeHandoff?.(handoff.signal);
      if (!isCurrent()) return false;
      handoff.onHandoff();
      files.push({ name, content, mime });
      return true;
    } },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ captureOrigin: () => null, request() {}, target() {}, cancel() {} }) },
    '../../lib/useReportingDate': { useReportingDate: (zone) => dates.toIsoDateInTimeZone(new Date(instant), zone) },
  };
  const exports = {};
  new Function('require', 'exports', 'Date', outputText)((id) => modules[id], exports, class extends Date {
    constructor(value = instant) { super(value); }
  });
  function elements(node) {
    if (Array.isArray(node)) return node.flatMap(elements);
    return node?.props ? [node, ...elements(node.props.children)] : [];
  }
  function render() {
    slot = 0;
    mutationSlot = 0;
    return elements(exports.Export());
  }
  return { profile, reads, files, mutations, render,
    button: (label) => render().find(({ type, props }) => type === 'Button' && props.label === label)?.props };
}

test('CSV only applies a relative date range once the household calendar is known', async () => {
  const { profile, reads, mutations, render, button } = exportScreen();
  button('Preview CSV').onPress();
  assert.equal((await mutations.at(-1)).filename, 'mintea-transactions.csv');
  assert.deepEqual(reads, [{ accountId: undefined, range: undefined }]);

  render().find(({ type, props }) => type === 'Pressable' && props.children?.props?.children === 'This year').props.onPress();
  assert.equal(button('Preview CSV').disabled, true);
  button('Preview CSV').onPress();
  assert.equal(mutations.length, 1);

  Object.assign(profile, { isSuccess: true, data: { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' } });
  button('Preview CSV').onPress();
  assert.equal((await mutations.at(-1)).filename, 'mintea-transactions-2026-12-31.csv');
  assert.deepEqual(reads.at(-1).range, { start: '2026-01-01', end: '2026-12-31' });
});

test('CSV never hands off a prepared copy until current account and ledger revisions pass', async () => {
  const account = { id: 'shared', household_id: 'home', owner_user_id: 'other', visibility: 'family', name: 'Checking' };
  const old = { id: 'row', household_id: 'home', account_id: account.id, account, description: 'Before', is_hidden: false,
    date: '2026-12-25', currency: 'USD', amount_cents: 200, tags: [], updated_at: '2026-12-25T09:34:00.000Z' };
  let actualVersion = old.updated_at;
  const screen = exportScreen({ accounts: [account], rows: [old], verify: async (_, reviewed) => {
    assert.equal(reviewed.length, 1);
    assert.equal(reviewed[0].id, old.id);
    assert.equal(reviewed[0].account_id, account.id);
    if (reviewed[0].updated_at !== actualVersion) throw new Error('Transactions changed. Prepare the export again.');
  } });
  screen.button('Preview CSV').onPress();
  await screen.mutations.at(-1);
  screen.button('Download CSV').onPress();
  assert.equal(await screen.mutations.at(-1), true);
  assert.equal(screen.files.length, 1);

  actualVersion = '2026-12-25T10:30:00.000Z';
  screen.button('Download CSV').onPress();
  await assert.rejects(screen.mutations.at(-1), /Prepare the export again/);
  assert.equal(screen.files.length, 1);
});

test('CSV refuses stale names and new or removed tag assignments on included split rows', async () => {
  const account = { id: 'shared', household_id: 'home', owner_user_id: 'other', visibility: 'family', name: 'Checking' };
  const category = { id: 'category', name: 'Groceries' };
  const merchant = { id: 'merchant', name: 'Market' };
  const tag = { id: 'tag', name: 'Vacation' };
  const tagLink = { transaction_id: 'split-child', tag_id: tag.id };
  const otherCategories = Array.from({ length: 101 }, (_, index) => ({
    id: `category-${String(index).padStart(3, '0')}`, name: `Category ${index + 1}`,
  }));
  const tables = { categories: [category, ...otherCategories], merchants: [merchant], tags: [tag], transaction_tags: [tagLink] };
  const client = referenceReader(tables);
  const row = { id: 'entry', household_id: 'home', account_id: account.id, account, is_hidden: false,
    description: 'Purchase', date: '2026-12-25', currency: 'USD', amount_cents: -1000, tags: [], updated_at: 'same' };
  const split = { ...row, id: 'split-child', parent_id: row.id, category_id: category.id, category, merchant_id: merchant.id,
    merchant, tags: [tag] };
  const untaggedSplit = { ...row, id: 'split-untagged', parent_id: row.id };
  const other = otherCategories.map((category) => ({ ...row, id: `row-${category.id}`, category, category_id: category.id }));
  const screen = exportScreen({ accounts: [account], rows: [row, split, untaggedSplit, ...other], client });
  const save = () => { screen.button('Download CSV').onPress(); return screen.mutations.at(-1); };
  screen.button('Preview CSV').onPress();
  await screen.mutations.at(-1);
  assert.equal(await save(), true);
  assert.match(screen.files[0].content, /Market,Groceries.*Vacation/);
  for (const change of [
    { categories: [{ ...category, name: 'Renamed category' }, ...otherCategories] },
    { merchants: [{ ...merchant, name: 'Renamed merchant' }] },
    { tags: [{ ...tag, name: 'Renamed tag' }] },
    { tags: [] },
    { categories: otherCategories },
    { transaction_tags: [] },
    { transaction_tags: [tagLink, { transaction_id: untaggedSplit.id, tag_id: tag.id }] },
    { error: 'tags' },
  ]) {
    const original = { ...tables };
    Object.assign(tables, change);
    await assert.rejects(save(), /Prepare the export again/);
    assert.equal(screen.files.length, 1);
    Object.assign(tables, original, { error: undefined });
  }
  assert.ok(client.requests.filter(({ table }) => table === 'transaction_tags').length > 2);
  assert.ok(client.requests.filter(({ table }) => table === 'categories').length > 2);
  tables.transaction_tags = [tagLink, { transaction_id: 'outside-scope', tag_id: tag.id }];
  assert.equal(await save(), true);
});

test('CSV export identifies a same-name account in the picker, selected scope and preview', async () => {
  const accounts = ['checking-a', 'checking-b'].map((id) => ({ id, name: 'Everyday', currency: 'USD', type: 'depository',
    owner_user_id: 'reader', household_id: 'home', visibility: 'private', is_manual: true, current_balance_cents: 1000 }));
  const rows = accounts.map((account, index) => ({ id: `entry-${index}`, description: `Test statement ${index + 1}`, date: '2026-12-29',
    account_id: account.id, account, currency: 'USD', amount_cents: -500, tags: [] }));
  const { profile, button, render, files, reads, mutations } = exportScreen({ accounts, rows });
  assert.equal(button('Choose one account').disabled, true);
  assert.equal(button('Preview CSV').disabled, false);
  Object.assign(profile, { isSuccess: true, data: { id: 'reader', household_id: 'home', timezone: 'America/Los_Angeles' } });
  button('Choose one account').onPress();
  const picker = render().find(({ type }) => type === 'AccountPicker').props;
  assert.equal(picker.visible, true);
  assert.deepEqual(picker.accounts.map((account) => disambiguation.accountChoiceLabel(account, picker.qualifiers)),
    ['Everyday · Account 1', 'Everyday · Account 2']);

  picker.onSelect(accounts[1]);
  picker.onClose();
  const scope = 'Everyday · Account 2 · USD';
  assert.ok(render().some(({ type, props }) => type === 'Text' && props.children === scope));
  button('Preview CSV').onPress();
  const prepared = await mutations.at(-1);
  assert.deepEqual(reads, [{ accountId: 'checking-b', range: undefined }]);
  assert.equal(prepared.scope, scope);
  assert.equal(render().filter(({ type, props }) => type === 'Text' && props.children === scope).length, 2);

  button('Download CSV').onPress();
  assert.equal(await mutations.at(-1), true);
  assert.equal(files.length, 1);
  const { name, content, mime } = files[0];
  assert.equal(name, 'mintea-transactions-single-account-2026-12-31.csv');
  assert.equal(mime, 'text/csv');
  const [header, ...exported] = parseCsv(content);
  assert.deepEqual(exported.map((row) => [row[header.indexOf('Account ID')], row[header.indexOf('Description')]]),
    [['checking-b', 'Test statement 2']]);
});
