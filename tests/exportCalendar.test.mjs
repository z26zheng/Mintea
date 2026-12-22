import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import * as dates from '../packages/core/src/domain/dates.ts';

test('CSV only applies a relative date range once the household calendar is known', async () => {
  const file = new URL('../apps/mintea/app/export/index.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8') + '\nexport { Export };', {
    fileName: file.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const instant = '2027-01-01T03:00:00Z';
  const profile = { isSuccess: false, data: undefined, refetch() {} };
  const reads = [];
  const mutations = [];
  const state = [];
  let slot = 0;
  const element = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect() {},
      useState(initial) {
        const index = slot++;
        if (!(index in state)) state[index] = initial;
        return [state[index], (next) => { state[index] = next; }];
      },
      useRef: (current) => ({ current }),
    },
    'react/jsx-runtime': { jsx: element, jsxs: element, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-router': { useRouter: () => ({}), useNavigation: () => ({ isFocused: () => true }) },
    '@tanstack/react-query': {
      useQuery: ({ queryKey }) => queryKey[0] === 'profile' ? profile : { data: [] },
      useMutation(options) {
        return { reset() {}, mutate: (input) => mutations.push(options.mutationFn(input)) };
      },
    },
    '@mintea/core': {
      ...dates,
      profileQuery: () => ({ queryKey: ['profile'] }),
      safeFileName: (name, extension) => `${name}.${extension}`,
      summarizeExportedTransactions: () => ({ currencies: [], hidden: 0 }),
      transactionExportColumns: () => [],
      toCsv: () => '',
      fetchTransactionsForExport: async (_, { range }) => { reads.push(range); return []; },
    },
    '../../components/AccountPicker': { AccountPicker: 'AccountPicker' },
    '../../components/DateInput': { DateInput: 'DateInput' },
    '../../components/RequireAuth': { RequireAuth: 'RequireAuth' },
    '../../components/ui': Object.fromEntries(['Button', 'Card', 'ErrorNotice', 'IconBadge', 'ModalHeader', 'Screen'].map((name) => [name, name])),
    '../../lib/auth': { useClient: () => ({}) },
    '../../lib/accountAccessBoundary': { useAccountAccess: () => null },
    '../../lib/saveFile': { canSaveFiles: true },
    '../../lib/useDismiss': { useDismiss: () => () => {} },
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
    const nodes = elements(exports.Export());
    return {
      preview: nodes.find(({ props }) => props.label === 'Preview CSV').props,
      chooseYear: nodes.find(({ type, props }) => type === 'Pressable' && props.children?.props?.children === 'This year').props.onPress,
    };
  }

  render().preview.onPress();
  assert.equal((await mutations.at(-1)).filename, 'mintea-transactions.csv');
  assert.deepEqual(reads, [undefined]);

  render().chooseYear();
  assert.equal(render().preview.disabled, true);
  render().preview.onPress();
  assert.equal(mutations.length, 1);

  Object.assign(profile, { isSuccess: true, data: { timezone: 'America/Los_Angeles' } });
  render().preview.onPress();
  assert.equal((await mutations.at(-1)).filename, 'mintea-transactions-2026-12-31.csv');
  assert.deepEqual(reads.at(-1), { start: '2026-01-01', end: '2026-12-31' });
});
