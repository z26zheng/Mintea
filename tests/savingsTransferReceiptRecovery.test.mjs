import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { setImmediate } from 'node:timers/promises';
import test from 'node:test';
import ts from 'typescript';
import { withQueryDeadline, withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const candidate = {
  incoming_id: 'deposit', outgoing_id: 'withdrawal', incoming_updated_at: 'deposit-version',
  outgoing_updated_at: 'withdrawal-version', posted_on: '2026-12-23', amount_cents: 2500, source_name: 'Private checking',
};
const saved = { id: 'receipt', posted_on: candidate.posted_on, amount_cents: candidate.amount_cents, status: 'verified' };
const identity = (value) => value;
const empty = () => {};
const source = readFileSync(new URL('../apps/mintea/components/planning/SavingsTransferEvidence.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, { compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS } });

function workspace() {
  const props = { id: 'goal', name: 'Emergency savings', revision: 7, canFindTransfers: true,
    linkedAccountId: 'savings-account', active: true, visible: true };
  const auth = { client: {}, session: { user: { id: 'reader' } }, sessionScope: {}, mfaStatus: 'ready', isCurrentSession: () => true };
  const profile = { isSuccess: true, data: { id: 'reader', household_id: 'home' } };
  const server = { candidates: [candidate], receipts: [], revision: 7, readFails: false, commit: true };
  const access = { userId: 'reader', householdId: 'home', accounts: [
    { id: 'savings-account', owner_user_id: 'reader', is_hidden: false },
  ] };
  const requests = [];
  const routes = [];
  const cells = { parent: [], child: [] };
  let pointer = 0;
  let current = cells.parent;
  const node = (type, nodeProps) => ({ type, props: nodeProps });

  function write(kind, reviewedScope, value, signal) {
    requests.push([kind, reviewedScope, value, signal]);
    if (server.commit) {
      server.revision++;
      server.receipts = kind === 'record' ? [saved] : [];
      server.candidates = kind === 'record' ? [] : [candidate];
    }
    return new Promise(() => {});
  }

  const modules = {
    react: {
      useId: () => 'receipt-details',
      useState(initial) {
        const slot = pointer++;
        const state = current;
        if (!(slot in state)) state[slot] = initial;
        return [state[slot], (next) => { state[slot] = next; }];
      },
      useRef(initial) { return current[pointer++] ??= { current: initial }; },
      useLayoutEffect(effect, deps) {
        const slot = pointer++;
        const previous = current[slot];
        if (previous?.deps.every((value, i) => Object.is(value, deps[i]))) return;
        previous?.cleanup?.();
        current[slot] = { deps, cleanup: effect() };
      },
      useSyncExternalStore: (_subscribe, snapshot) => snapshot(),
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    './usePlanAccounts': { usePlanAccounts: (enabled) => enabled ? access : {} },
    'expo-router': { useNavigation: () => ({ isFocused: () => true }) },
    '@tanstack/react-query': {
      infiniteQueryOptions: identity,
      onlineManager: { subscribe: empty, isOnline: () => true },
      useQuery: () => profile,
      useInfiniteQuery(options) {
        const kind = options.queryKey.at(-2);
        return { isSuccess: true, isFetching: false, data: { pages: [server[kind]] } };
      },
      useQueryClient: () => ({
        async fetchQuery(options) {
          const goals = await options.queryFn({ signal: new AbortController().signal });
          props.revision = goals[0].revision;
          return goals;
        },
        fetchInfiniteQuery: (options) => options.queryFn({ pageParam: null, signal: new AbortController().signal }),
        invalidateQueries: async () => {},
      }),
    },
    '@mintea/core': {
      fetchSavingsTransferCandidates: async (_client, scope) => { requests.push(['candidates', scope]); return server.candidates; },
      fetchSavingsTransferReceipts: async (_client, scope) => { requests.push(['receipts', scope]); return server.receipts; },
      fetchSyncedSavingsGoals: async (_client, household) => {
        requests.push(['goals', household]);
        if (server.readFails) throw new Error('Unconfirmed read');
        return [{ id: props.id, revision: server.revision, funding: { accountId: props.linkedAccountId } }];
      },
      formatFullDate: identity, formatMoney: String, profileQuery: () => ({}),
      recordSavingsTransferReceipt: (_client, ...args) => write('record', ...args),
      removeSavingsTransferReceipt: (_client, ...args) => write('remove', ...args),
      savingsTransferEvidenceKey: (...scope) => ['evidence', ...scope], syncedSavingsGoalsKey: (...scope) => ['goals', ...scope],
      SAVINGS_TRANSFER_PAGE_SIZE: 12,
    },
    '../../lib/auth': { useAuth: () => auth },
    '../../lib/householdCalendar': { useHouseholdCalendar: () => null, useRequireHouseholdCalendar: () => empty },
    '../../lib/requestDeadline': {
      withQueryDeadline, withRequestDeadline: (run, message, _milliseconds, controller) => withRequestDeadline(run, message, 20, controller),
    },
    '../../lib/routeModal': { useRouteModal: () => (href) => routes.push(href) },
    '../../lib/theme': { useTheme: () => ({ colors: {} }) },
    '../../lib/useInlineFocus': { useInlineFocus: () => ({ target: empty, request: empty }) },
    '../budget/BudgetDialog': { BudgetDialog: 'BudgetDialog' }, '../DialogFocusReturn': { DialogFocusReturn: 'DialogFocusReturn' },
    '../ui': { Button: 'Button', DecorativeIcon: 'Icon', ErrorNotice: 'Error', Money: 'Money', Skeleton: 'Skeleton' },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((name) => {
    assert.ok(Object.hasOwn(modules, name), name);
    return modules[name];
  }, exports);

  function elements() {
    pointer = 0;
    current = cells.parent;
    const tree = exports.SavingsTransferEvidence(props);
    const result = [];
    const walk = (entry) => {
      if (Array.isArray(entry)) return entry.forEach(walk);
      if (!entry?.props) return;
      if (typeof entry.type === 'function') {
        pointer = 0;
        current = cells.child;
        walk(entry.type(entry.props));
      } else {
        result.push(entry.props);
        walk(entry.props.children);
      }
    };
    walk(tree);
    return result;
  }
  const get = (label) => elements().find((entry) => [entry.label, entry.accessibilityLabel, entry.children].includes(label));
  const press = (label) => {
    const control = get(label);
    assert.ok(control, label);
    assert.notEqual(control.disabled, true, label);
    control.onPress({ currentTarget: {} });
  };
  press('Transfer receipts for Emergency savings');
  return { auth, get, press, props, requests, routes, server, access };
}

test('a stalled save sends one write, then checks the latest revision without replaying it', async () => {
  const view = workspace();
  view.press('Find posted transfers');
  view.press('Review 2500 transfer from Private checking on 2026-12-23');
  const confirm = view.get('Save receipt');
  confirm.onPress();
  confirm.onPress();
  assert.equal(view.get('Cancel').disabled, true);
  await new Promise((resolve) => setTimeout(resolve, 30));
  assert.equal(view.requests[0][3].aborted, true);
  assert.ok(view.get('Couldn’t confirm the change. Check transfer receipts before trying again.'));
  assert.equal(view.get('Review removal of 2500 receipt from 2026-12-23. Verified transfer').disabled, true);
  view.press('Check transfer receipts');
  await setImmediate();
  assert.deepEqual(view.requests.map(([kind]) => kind), ['record', 'goals', 'receipts', 'candidates']);
  assert.ok(view.requests.slice(2).every(([, scope]) => scope.revision === 8));
  assert.ok(view.get('Transfer receipts refreshed. Review the current list before making another change.'));
  assert.equal(view.get('Transfer receipt saved.'), undefined);
  assert.equal(view.get('Review removal of 2500 receipt from 2026-12-23. Verified transfer').disabled, false);
});

test('an unreadable removal result stays blocked until the receipt list has been checked', async () => {
  const view = workspace();
  view.server.receipts = [saved];
  view.press('Review removal of 2500 receipt from 2026-12-23. Verified transfer');
  view.press('Remove receipt');
  await new Promise((resolve) => setTimeout(resolve, 30));
  view.server.readFails = true;
  view.press('Check transfer receipts');
  await setImmediate();
  assert.ok(view.get('Couldn’t check the latest transfer receipts. Try checking again.'));
  assert.equal(view.get('Find posted transfers').disabled, true);
  view.server.readFails = false;
  view.press('Check transfer receipts');
  await setImmediate();
  assert.ok(view.get('No transfer receipts saved yet.'));
  assert.deepEqual(view.requests.map(([kind]) => kind), ['remove', 'goals', 'goals', 'receipts']);
  assert.deepEqual(view.requests[0].slice(1, 3), [{ householdId: 'home', id: 'goal', revision: 7 }, 'receipt']);
});

test('the empty state opens only the verified account activity and ignores stale sessions', () => {
  const view = workspace();
  view.server.candidates = [];
  view.press('Find posted transfers');
  assert.ok(view.get('No eligible posted transfers. In Activity, match the posted deposit to its withdrawal from another account you own. Pending and already saved transfers do not appear here.'));
  view.press('Open savings account activity');
  assert.deepEqual(view.routes, [{ pathname: '/account/activity/[id]', params: { id: 'savings-account' } }]);
  view.auth.isCurrentSession = () => false;
  view.press('Open savings account activity');
  assert.equal(view.routes.length, 1);
  view.props.linkedAccountId = undefined;
  assert.equal(view.get('Open savings account activity'), undefined);
});

test('a healthy savings link opens only the current reader’s verified activity', () => {
  const view = workspace();
  view.press('Find posted transfers');
  const shortcut = 'Open savings account activity';
  assert.equal(view.get(shortcut), undefined);
  view.server.candidates = [];
  assert.ok(view.get(shortcut));
  const valid = { ...view.access };
  for (const change of [
    { accounts: undefined }, { userId: 'other' }, { householdId: 'other' },
    { accounts: [{ ...valid.accounts[0], is_hidden: true }] },
    { accounts: [{ ...valid.accounts[0], owner_user_id: 'partner' }] },
  ]) {
    Object.assign(view.access, valid, change);
    assert.equal(view.get(shortcut), undefined);
  }
  Object.assign(view.access, valid);
  assert.ok(view.get(shortcut));
});

test('leaving during a write aborts the wait and a replacement sign-in gets a fresh view', async () => {
  const view = workspace();
  view.server.commit = false;
  view.press('Find posted transfers');
  view.press('Review 2500 transfer from Private checking on 2026-12-23');
  view.press('Save receipt');
  view.props.visible = false;
  assert.equal(view.get('Save receipt'), undefined);
  assert.equal(view.requests[0][3].aborted, true);
  view.auth.sessionScope = {};
  view.props.visible = true;
  view.get('Check transfer receipts');
  await setImmediate();
  assert.equal(view.get('Check transfer receipts'), undefined);
  assert.equal(view.get('Review 2500 transfer from Private checking on 2026-12-23'), undefined);
  assert.equal(view.requests.length, 1);
});
