import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import test from 'node:test';
import { MutationObserver, QueryClient } from '@tanstack/react-query';
import ts from 'typescript';

import { plaidAccountRefreshFeedback } from '../packages/core/src/domain/plaidSync.ts';

const file = new URL('../apps/mintea/components/AccountRefresh.tsx', import.meta.url);
const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
  fileName: file.pathname,
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const require = createRequire(import.meta.url);

function accountRefresh(t, hasConnections = true) {
  const queries = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } });
  t.after(() => queries.clear());
  let sessionScope = {};
  let householdId = 'first-household';
  const observers = [];
  let observerIndex;
  let running;
  let reply;
  let bankCalls = 0;
  let focused = true;
  const spoken = [];
  const platform = { OS: 'web' };
  const jsx = (type, props) => ({ type, props });
  const modules = {
    react: { useEffect: (callback) => callback() },
    'react/jsx-runtime': { jsx, jsxs: jsx },
    'expo-router': { useRouter: () => ({}), useIsFocused: () => focused },
    'react-native': { Text: 'Text', View: 'View', Pressable: 'Pressable', Platform: platform,
      AccessibilityInfo: { announceForAccessibility: (message) => spoken.push(message) } },
    '@mintea/core': { plaidAccountRefreshFeedback, syncPlaidItem: () => { bankCalls++; return reply(); } },
    '../lib/auth': { useAuth: () => ({ client: {}, sessionScope }) },
    '@tanstack/react-query': {
      useQueryClient: () => queries,
      useIsMutating: (options) => queries.isMutating(options),
      useMutation: (options) => {
        const observer = observers[observerIndex++] ??= new MutationObserver(queries, options);
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), mutate: (attempt) => { running = observer.mutate(attempt); } };
      },
    },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), exports);
  const render = (surface = 0) => {
    observerIndex = surface * 2;
    return exports.useAccountRefresh(hasConnections, householdId);
  };
  return {
    render, queries, spoken,
    feedback(state, os = 'web', active = true) {
      platform.OS = os;
      focused = active;
      return exports.RefreshFeedback({ state });
    },
    get bankCalls() { return bankCalls; },
    reload() {
      render().reload();
      return running;
    },
    refresh(response) {
      reply = response;
      render().refresh();
      return running;
    },
    switchSession() { sessionScope = {}; },
    switchHousehold() { householdId = 'second-household'; },
  };
}

const coverageLost = { connectionsAttempted: 2, unsupportedConnections: 2, unsupportedBalanceConnections: 1,
  balanceRefreshesFailed: 1, transactionsFailed: 1 };
const incomplete = { connectionsAttempted: 2, balanceRefreshes: 1, balanceRefreshesPartial: 1 };

test('reloading saved data never requests Plaid or dismisses a bank warning', async (t) => {
  const refresh = accountRefresh(t);
  await refresh.refresh(() => coverageLost);
  const warning = refresh.render().notice;
  refresh.queries.setQueryData(['accounts'], []);
  await refresh.reload();
  assert.equal(refresh.bankCalls, 1);
  assert.equal(refresh.queries.getQueryState(['accounts']).isInvalidated, true);
  assert.deepEqual(refresh.render().notice, warning);
  assert.equal(refresh.queries.getMutationCache().getAll().at(-1).meta.shareChanges, false);
});

test('refreshing a manual household only reloads saved data', async (t) => {
  const refresh = accountRefresh(t, false);
  refresh.queries.setQueryData(['accounts'], []);
  await refresh.refresh(() => { throw new Error('A manual refresh cannot call Plaid.'); });
  assert.equal(refresh.bankCalls, 0);
  assert.equal(refresh.queries.getQueryState(['accounts']).isInvalidated, true);
});

test('another surface can reload saved data while a bank refresh is running', async (t) => {
  const refresh = accountRefresh(t);
  const bankResult = Promise.withResolvers();
  const syncing = refresh.refresh(() => bankResult.promise);
  const secondSurface = refresh.render(1);
  assert.equal(secondSurface.syncingBanks, true);
  assert.equal(secondSurface.reloading, false);
  secondSurface.refresh();
  const progress = refresh.feedback(secondSurface);
  assert.equal(progress.props.children[0].props.role, 'status');
  assert.match(progress.props.children[0].props.children, /You can keep using Mintea/);

  refresh.queries.setQueryData(['accounts'], []);
  await refresh.reload();
  assert.equal(refresh.queries.getQueryState(['accounts']).isInvalidated, true);
  assert.equal(refresh.bankCalls, 1);
  assert.equal(refresh.render(1).syncingBanks, true);
  bankResult.resolve({ connectionsAttempted: 1, refreshDeferrals: [] });
  await syncing;
  assert.equal(refresh.render(1).syncingBanks, false);
});

test('iOS announces a server deferral on the active screen and offers no immediate retry', async (t) => {
  const refresh = accountRefresh(t);
  await refresh.refresh(() => ({
    connectionsAttempted: 0, errors: ['Bank refresh deferred'],
    refreshDeferrals: [{ itemId: 'private', reason: 'recent', retryAfterSeconds: 60 }],
  }));
  const state = refresh.render();
  const background = refresh.feedback(state, 'ios', false);
  assert.equal(background, null);
  assert.deepEqual(refresh.spoken, []);
  const shown = refresh.feedback(state, 'ios');
  assert.equal(state.notice.action, null);
  assert.match(refresh.spoken[0], /started no bank updates.*about 1 minute/);
  assert.equal(shown.props.children[1].props.children[0], null);
});

test('an interrupted bank refresh retains the unsupported balance warning through an incomplete retry', async (t) => {
  const refresh = accountRefresh(t);
  await refresh.refresh(() => coverageLost);
  assert.equal(refresh.render().notice.action, 'connections');
  await refresh.refresh(() => { throw new Error('Transport failed'); });
  assert.match(refresh.render().notice.message, /Couldn’t refresh bank activity/);

  await refresh.refresh(() => incomplete);
  const { notice } = refresh.render();
  assert.equal(notice.severity, 'warning');
  assert.equal(notice.action, null);
  assert.match(notice.message, /last recorded amounts.*Check your bank/);

  await refresh.refresh(() => ({ connectionsAttempted: 2, balanceRefreshes: 2 }));
  assert.equal(refresh.render().notice, null);
  await refresh.refresh(() => incomplete);
  assert.equal(refresh.render().notice.action, 'refresh');
});

for (const scope of ['Session', 'Household']) {
  test(`a late refresh failure cannot bring bank advice into a different ${scope.toLowerCase()}`, async (t) => {
    const refresh = accountRefresh(t);
    await refresh.refresh(() => coverageLost);
    const delayed = Promise.withResolvers();
    const pending = refresh.refresh(() => delayed.promise);
    assert.equal(refresh.render().syncingBanks, true);
    refresh[`switch${scope}`]();
    assert.equal(refresh.render().notice, null);
    assert.equal(refresh.render().syncingBanks, false);
    delayed.reject(new Error('Transport failed'));
    await pending;
    assert.equal(refresh.render().notice, null);

    await refresh.refresh(() => incomplete);
    assert.equal(refresh.render().notice.action, 'refresh');
    assert.doesNotMatch(refresh.render().notice.message, /Check your bank/);
  });
}
