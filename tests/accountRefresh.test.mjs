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

function accountRefresh(t) {
  const queries = new QueryClient({ defaultOptions: { mutations: { gcTime: Infinity } } });
  t.after(() => queries.clear());
  let sessionScope = {};
  let householdId = 'first-household';
  let observer;
  let running;
  let reply;
  const modules = {
    'expo-router': {},
    'react-native': {},
    '@mintea/core': { plaidAccountRefreshFeedback, syncPlaidItem: () => reply() },
    '../lib/auth': { useAuth: () => ({ client: {}, sessionScope }) },
    '@tanstack/react-query': {
      useQueryClient: () => queries,
      useIsMutating: (options) => queries.isMutating(options),
      useMutation: (options) => {
        observer ??= new MutationObserver(queries, options);
        observer.setOptions(options);
        return { ...observer.getCurrentResult(), mutate: (attempt) => { running = observer.mutate(attempt); } };
      },
    },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => modules[name] ?? require(name), exports);
  const render = () => exports.useAccountRefresh(true, householdId);
  return {
    render,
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
    refresh[`switch${scope}`]();
    assert.equal(refresh.render().notice, null);
    delayed.reject(new Error('Transport failed'));
    await pending;
    assert.equal(refresh.render().notice, null);

    await refresh.refresh(() => incomplete);
    assert.equal(refresh.render().notice.action, 'refresh');
    assert.doesNotMatch(refresh.render().notice.message, /Check your bank/);
  });
}
