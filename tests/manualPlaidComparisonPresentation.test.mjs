import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';
import * as comparison from '../packages/core/src/domain/manualPlaidComparison.ts';
import { withRequestDeadline } from '../apps/mintea/lib/requestDeadline.ts';

const scope = { readerId: 'owner', householdId: 'home' };
const manual = { id: 'manual', name: 'Manual checking', owner_user_id: 'owner', household_id: 'home', currency: 'USD',
  type: 'depository', visibility: 'family', is_manual: true, is_asset: true, is_hidden: false, include_in_net_worth: true,
  plaid_item_id: null, plaid_account_id: null, deleted_at: null, merged_into_account_id: null, updated_at: '2026-12-18', institution: null };
const linked = { ...manual, id: 'linked', name: 'Linked checking', is_manual: false, plaid_item_id: 'item', plaid_account_id: 'external',
  institution: { status: 'good', lastSyncedAt: '2026-12-19' } };
const peer = { ...manual, id: 'peer', owner_user_id: 'another-member' };
const entries = (id) => ['Willow Coffee', 'Maple Bookshop', 'Cedar Grocer'].map((description, index) => ({
  account_id: id, household_id: scope.householdId, currency: 'USD', plaid_transaction_id: id === linked.id ? `posted-${index}` : null,
  date: ['2026-12-03', '2026-12-07', '2026-12-17'][index], amount_cents: -1400 - index * 217,
  original_description: description, is_pending: false, is_hidden: false, deleted_at: null, parent_id: null,
  has_splits: false, plaid_split_adjustment: false, transfer_pair_id: null, date_overridden: false, amount_overridden: false,
  category_id: null, category: null, plaid_category: null,
}));
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fixture(readTransactions = (query) => ({ data: entries(query.filters.get('account_id')), count: 3 })) {
  const slots = [];
  const requests = [];
  const opened = [];
  let index = 0;
  let pendingLayout;
  let sessionScope = {};
  const same = (previous, next) => previous?.length === next.length && next.every((value, i) => Object.is(value, previous[i]));
  const react = {
    useState(value) {
      const position = index++;
      if (!(position in slots)) slots[position] = value;
      return [slots[position], (next) => { slots[position] = next; }];
    },
    useRef(value) { return react.useState({ current: value })[0]; },
    useMemo(calculate, deps) {
      const position = index++;
      if (!same(slots[position]?.deps, deps)) slots[position] = { deps, value: calculate() };
      return slots[position].value;
    },
    useLayoutEffect(effect, deps) {
      const position = index++;
      const previous = slots[position];
      if (!same(previous?.deps, deps)) pendingLayout = () => {
        previous?.cleanup();
        slots[position] = { deps, cleanup: effect() };
      };
    },
  };
  const client = { from(table) {
    const query = { table, filters: new Map(), select(columns, options) { this.options = options; return this; },
      eq(name, value) { this.filters.set(name, value); return this; },
      in(name, values) { this.filters.set(name, values); return this; },
      gte() { return this; }, lte() { return this; }, is() { return this; }, order() { return this; },
      limit(value) { this.limitCount = value; return this; }, overrideTypes() { return this; },
      abortSignal(signal) { this.signal = signal; return this; },
      then(resolve, reject) {
        requests.push(this);
        return Promise.resolve(table === 'accounts' ? { data: [manual, linked] } : readTransactions(this)).then(resolve, reject);
      },
    };
    return query;
  } };
  const node = (type, props) => ({ type, props });
  const modules = {
    react, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' }, 'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => true }, '@tanstack/react-query': { onlineManager: { isOnline: () => true } },
    '@mintea/core': { ...comparison, fetchProfile: async () => ({ id: scope.readerId, household_id: scope.householdId, timezone: 'UTC' }),
      formatFullDate: String, formatMoney: String, unwrap: (result) => result.data },
    '../AccountPicker': { AccountPicker: 'AccountPicker' }, '../ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice' },
    '../../lib/accountDisambiguation': { accountChoiceLabel: (account) => account.name, distinguishAccounts: () => new Map() },
    '../../lib/auth': { useAuth: () => {
      const captured = sessionScope;
      return { client, sessionScope, isCurrentSession: () => captured === sessionScope };
    } },
    '../../lib/useReportingDate': { useReportingDate: () => '2026-12-25' }, '../../lib/requestDeadline': { withRequestDeadline },
  };
  const path = new URL('../apps/mintea/components/accounts/ManualPlaidComparison.tsx', import.meta.url);
  const source = ts.transpileModule(readFileSync(path, 'utf8'), { compilerOptions: {
    jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS,
  } }).outputText;
  const exports = {};
  new Function('require', 'exports', source)((name) => modules[name], exports);

  function show() {
    index = 0;
    pendingLayout = undefined;
    const elements = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      elements.push(node);
      visit(node.props.children);
    }
    visit(exports.ManualPlaidComparison({ accounts: [peer, manual, linked], scope, timeZone: 'UTC', ready: true,
      refresh() {}, openActivity: (id) => opened.push(id) }));
    pendingLayout?.();
    return (type, label) => elements.find((node) => type === node.type &&
      (label === undefined || node.props.label === label || node.props.children === label))?.props;
  }

  function pickPair() {
    show()('Button', 'Compare a manual and linked account').onPress();
    show()('Button', 'Choose manual account').onPress();
    let picker = show()('AccountPicker');
    assert.deepEqual(picker.accounts.map(({ id }) => id), [manual.id]);
    picker.onSelect(manual);
    picker.onClose();
    show()('Button', 'Choose linked account').onPress();
    picker = show()('AccountPicker');
    assert.deepEqual(picker.accounts.map(({ id }) => id), [linked.id]);
    picker.onSelect(linked);
    picker.onClose();
    assert.equal(requests.length, 0);
    return show()('Button', 'Check for overlapping activity').onPress;
  }

  return { show, pickPair, requests, opened, retireSession: () => { sessionScope = {}; show(); } };
}

test('manual account comparison waits for opt-in and only reads the reviewed owner and account pair', async () => {
  const view = fixture();
  view.pickPair()();
  await nextTurn();
  const reads = view.requests.filter(({ table }) => table === 'transactions');
  assert.deepEqual(reads.map(({ filters }) => filters.get('account_id')), [manual.id, linked.id]);
  for (const { filters, limitCount, options } of reads) {
    assert.equal(filters.get('owner_account.owner_user_id'), scope.readerId);
    assert.equal(filters.get('owner_account.household_id'), scope.householdId);
    assert.equal(filters.get('owner_account.visibility'), manual.visibility);
    assert.equal(options.count, 'exact');
    assert.equal(limitCount, 500);
  }
  const result = view.show();
  assert.ok(result('Text', 'Possible overlap'));
  result('Button', 'View manual account activity').onPress();
  result('Button', 'View linked account activity').onPress();
  assert.deepEqual(view.opened, [manual.id, linked.id]);
});

test('partial reads and results arriving after a session change cannot present overlap', async () => {
  const incomplete = fixture((query) => ({ data: entries(query.filters.get('account_id')), count: 501 }));
  incomplete.pickPair()();
  await nextTurn();
  assert.equal(incomplete.show()('Text', 'Possible overlap'), undefined);

  const held = Promise.withResolvers();
  const delayed = fixture((query) => held.promise.then(() => ({ data: entries(query.filters.get('account_id')), count: 3 })));
  const stale = delayed.pickPair();
  stale();
  await nextTurn();
  assert.equal(delayed.requests.filter(({ table }) => table === 'transactions').length, 2);
  delayed.retireSession();
  assert.ok(delayed.requests.every(({ signal }) => signal.aborted));
  const requestCount = delayed.requests.length;
  stale();
  held.resolve();
  await nextTurn();
  assert.equal(delayed.requests.length, requestCount);
  assert.equal(delayed.show()('Text', 'Possible overlap'), undefined);
});
