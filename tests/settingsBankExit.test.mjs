import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import { MutationObserver, onlineManager, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';
import { bankReviewStatus } from '../apps/mintea/components/settings/bankReviewState.ts';
import { sameSettingsConnection } from '../apps/mintea/components/settings/settingsDrafts.ts';
import * as mutations from '../apps/mintea/components/settings/settingsMutations.ts';

function bankAction(file, component) {
  const source = readFileSync(new URL(`../apps/mintea/components/settings/${file}.tsx`, import.meta.url), 'utf8');
  const { outputText } = ts.transpileModule(`${source}\nexport { ${component} };`, {
    compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const queryClient = new QueryClient({ defaultOptions: { mutations: { networkMode: 'online', retry: false } } });
  const requests = [];
  let operation;
  let reply;
  let action = null;
  const node = (type, props) => ({ type, props });
  const modules = {
    react: {
      useEffect: () => {},
      useRef: () => ({ current: null }),
      useState: () => [action, (next) => { action = next; }],
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Text: 'Text', View: 'View' },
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
      queryKeys: { plaidItems: ['plaid-items'] },
      assessConnection: () => ({ label: 'Connected' }),
      normalizePlaidPhoneNumber: (phone) => phone,
      disconnectPlaidItem: (_client, id, mode) => { requests.push([id, mode]); return reply?.(); },
      approvePlaidActivityReview: (_client, { id }, approved) => { requests.push([id, approved]); return reply?.(); },
      syncPlaidItem: (_client, id, options) => { requests.push([id, options]); return reply?.(); },
      syncIssueNotice: () => null,
      updatePlaidItemPhone: (_client, { id }, phone) => { requests.push([id, phone]); return reply?.(); },
    },
    '../../lib/auth': { useAuth: () => ({ client: {}, session: { user: { id: 'reader' } } }) },
    '../../lib/routeModal': { useRouteModal: () => {} },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../ui': { Button: 'Button' },
    './bankReviewState': { bankReviewStatus },
    './DisconnectBank': { DisconnectBank: 'DisconnectBank' },
    './settingsDrafts': { sameSettingsConnection },
    './settingsMutations': mutations,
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
  return { queryClient, requests, operation: () => operation, setReply: (next) => { reply = next; },
    find: (props, ...args) => find(loaded[component](props), ...args) };
}

test('a pending bank phone save allows local exit and can only clear its submitted draft', async () => {
  const bank = bankAction('BankSettings', 'Bank');
  const submitted = { item, value: '4155550110' };
  const next = { item, value: '4155550120' };
  const drafts = { current: submitted };
  const props = { item, phoneDraft: submitted, onPhoneDraft: (value, expected) => {
    assert.equal(expected, submitted);
    if (drafts.current === expected) drafts.current = value;
  } };
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  bank.setReply(() => { started.resolve(); return reply.promise; });
  bank.find(props, 'Button', 'Resume phone draft').onPress();
  bank.find(props, 'Button', 'Save phone').onPress();
  await started.promise;
  assert.deepEqual(bank.requests, [[item.id, submitted.value]]);
  assert.equal(bank.queryClient.isMutating({ mutationKey: ['settings'] }), 1);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  drafts.current = next;
  reply.resolve(true);
  assert.equal(await bank.operation() instanceof Error, false);
  assert.equal(drafts.current, next);
  bank.queryClient.clear();
});

const item = { id: 'bank-item', owner_user_id: 'reader' };
const review = { id: 'bank-review', state: 'pending', kind: 'transfer_removal' };

test('refreshing a reviewed bank leaves local exit available while preventing a competing review action', async () => {
  const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
  const props = { review: { ...review, state: 'approved', item_id: item.id }, changed: () => {} };
  const started = Promise.withResolvers();
  const reply = Promise.withResolvers();
  bank.setReply(() => { started.resolve(); return reply.promise; });
  bank.find(props, 'Button', 'Refresh this bank').onPress();
  await started.promise;
  assert.deepEqual(bank.requests, [[item.id, { transactionsOnly: true }]]);
  assert.equal(bank.queryClient.isMutating({ mutationKey: ['settings'] }), 1);
  assert.equal(bank.queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
  assert.equal(bank.find({ ...props, refreshing: true }, 'Button', 'Withdraw approval').disabled, true);
  reply.resolve({ activityReviewsRequired: false });
  assert.equal(await bank.operation() instanceof Error, false);
  bank.queryClient.clear();
});

test('refreshing a review without a bank connection leaves its approval in place', async () => {
  const bank = bankAction('PlaidActivityReviews', 'ReviewCard');
  const props = { review: { ...review, state: 'approved', item_id: null }, changed: () => {} };
  bank.find(props, 'Button', 'Refresh this bank').onPress();
  assert.match((await bank.operation()).message, /bank connection is unavailable/i);
  assert.deepEqual(bank.requests, []);
  bank.queryClient.clear();
});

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
    const { queryClient, requests, confirm, operation, setReply, expected } = start();
    const wasOnline = onlineManager.isOnline();
    try {
      onlineManager.setOnline(false);
      confirm();
      const result = await Promise.race([operation(), new Promise((resolve) => setImmediate(resolve))]);
      assert.equal(queryClient.isMutating(mutations.sessionExitBlockingMutations), 0, 'offline bank work must not block sign-out');
      assert.match(result?.message ?? '', /connect to the internet/i, 'the offline action must settle with connection guidance');

      onlineManager.setOnline(true);
      await queryClient.resumePausedMutations();
      assert.deepEqual(requests, [], 'reconnecting must not replay the offline confirmation');
      const started = Promise.withResolvers();
      const reply = Promise.withResolvers();
      setReply(() => { started.resolve(); return reply.promise; });
      confirm();
      await started.promise;
      assert.equal(queryClient.isMutating(mutations.sessionExitBlockingMutations), 1);
      const readback = Promise.withResolvers();
      let invalidated = false;
      queryClient.invalidateQueries = () => { invalidated = true; return readback.promise; };
      reply.resolve();
      const settled = await Promise.race([operation().then(() => true), new Promise((resolve) => setImmediate(() => resolve(false)))]);
      readback.resolve();
      assert.equal(settled, true, 'bank cache readback must not hold the session open');
      assert.equal(invalidated, true);
      assert.equal(await operation() instanceof Error, false);
      assert.equal(queryClient.isMutating(mutations.sessionExitBlockingMutations), 0);
      assert.deepEqual(requests, expected);
    } finally {
      onlineManager.setOnline(wasOnline);
      queryClient.clear();
    }
  });
}
