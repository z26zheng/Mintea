import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import { bankReviewStatus } from '../apps/mintea/components/settings/bankReviewState.ts';
import { sessionExitBlockingMutations } from '../apps/mintea/components/settings/settingsMutations.ts';

function bankAction(file, component) {
  const source = readFileSync(new URL(`../apps/mintea/components/settings/${file}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(`${source}\nexport { ${component} };`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const queryClient = new QueryClient({ defaultOptions: { mutations: { networkMode: 'online', retry: false } } });
  const requests = [];
  let operation;
  let action = null;
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect: () => {},
      useRef: () => ({ current: null }),
      useState: () => [action, (next) => { action = next; }],
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Text: 'Text', View: 'View' },
    'expo-router': {},
    '@expo/vector-icons/Ionicons': {},
    '@tanstack/react-query': {
      onlineManager,
      useQueryClient: () => queryClient,
      useMutation: (options) => ({
        mutate: (variables) => {
          const observer = new MutationObserver(queryClient, options);
          operation = observer.mutate(variables).catch((error) => error);
        },
      }),
    },
    '@mintea/core': {
      assessConnection: () => ({ label: 'Connected' }),
      normalizePlaidPhoneNumber: () => '',
      disconnectPlaidItem: (_client, id, mode) => { requests.push([id, mode]); },
      approvePlaidActivityReview: (_client, { id }, approved) => { requests.push([id, approved]); },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/routeModal': { useRouteModal: () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: 'Button' },
    './bankReviewState': { bankReviewStatus },
    './DisconnectBank': { DisconnectBank: 'DisconnectBank' },
  };
  const loaded = {};
  new Function('exports', 'require', outputText)(loaded, (name) => modules[name] ?? {});
  function find(tree, type, label) {
    if (tree?.type === type && (!label || tree.props.label === label)) return tree.props;
    for (const child of [tree?.props?.children ?? []].flat(Infinity)) {
      const found = find(child, type, label);
      if (found) return found;
    }
  }
  return { queryClient, requests, operation: () => operation, find: (props, ...args) => find(loaded[component](props), ...args) };
}

const item = { id: 'bank-item', owner_user_id: 'reader' };
const review = { id: 'bank-review', state: 'pending', kind: 'transfer_removal' };

for (const [title, start] of [
  ['disconnecting a bank', () => {
    const bank = bankAction('BankSettings', 'Bank');
    const props = { item, onPhoneDraft: () => {} };
    bank.find(props, 'Button', 'Disconnect').onPress();
    return { ...bank, confirm: () => bank.find(props, 'DisconnectBank').onConfirm('keep'), expected: [[item.id, 'keep']] };
  }],
  ['approving a bank correction', () => {
    const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
    return { ...bank, confirm: () => bank.find({ review, changed: () => {} }, 'Button', 'Approve bank removal').onPress(),
      expected: [[review.id, true]] };
  }],
]) {
  test(`going offline before ${title} leaves sign-out available and needs a new confirmation`, async () => {
    const { queryClient, requests, confirm, operation, expected } = start();
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      confirm();
      const result = await Promise.race([operation(), new Promise((resolve) => setImmediate(resolve))]);
      assert.equal(queryClient.isMutating(sessionExitBlockingMutations), 0, 'offline bank work must not block sign-out');
      assert.match(result?.message ?? '', /connect to the internet/i, 'the offline action must settle with connection guidance');

      onlineManager.setOnline(true);
      await queryClient.resumePausedMutations();
      assert.deepEqual(requests, [], 'reconnecting must not replay the offline confirmation');
      confirm();
      assert.equal(await operation() instanceof Error, false);
      assert.deepEqual(requests, expected);
    } finally {
      onlineManager.setOnline(wasOnline);
      queryClient.clear();
    }
  });
}
