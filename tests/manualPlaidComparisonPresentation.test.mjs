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
const pairEntries = () => [...entries(manual.id), ...entries(linked.id)];
const nextTurn = () => new Promise((resolve) => setImmediate(resolve));

function fixture({ readTransactions = () => ({ data: pairEntries(), count: 6 }),
  readAccounts = () => [manual, linked],
  readConnection = () => [{ last_synced_at: linked.institution.lastSyncedAt, consent_expires_at: null }],
} = {}) {
  const slots = [];
  const requests = [];
  const opened = [];
  let index = 0;
  let pendingLayout;
  let sessionScope = {};
  let focused = true;
  const same = (previous, next) => previous?.length === next.length && next.every((value, i) => Object.is(value, previous[i]));
  const react = {
    useState(value) {
      const position = index++;
      if (!(position in slots)) slots[position] = value;
      return [slots[position], (next) => { slots[position] = typeof next === 'function' ? next(slots[position]) : next; }];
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
    const query = { table, filters: new Map(), select(columns, options) { this.columns = columns; this.options = options; return this; },
      eq(name, value) { this.filters.set(name, value); return this; },
      in(name, values) { this.filters.set(name, values); return this; },
      gte() { return this; }, lte() { return this; }, is(name, value) { this.filters.set(name, value); return this; }, order() { return this; },
      limit(value) { this.limitCount = value; return this; }, overrideTypes() { return this; },
      abortSignal(signal) { this.signal = signal; return this; },
      then(resolve, reject) {
        requests.push(this);
        const result = table === 'accounts' ? { data: readAccounts() } : table === 'plaid_items' ? { data: readConnection() } : readTransactions(this);
        return Promise.resolve(result).then(resolve, reject);
      },
    };
    return query;
  } };
  const node = (type, props) => ({ type, props });
  const modules = {
    react, 'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' }, 'react-native': { Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused }, '@tanstack/react-query': { onlineManager: { isOnline: () => true } },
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

  function show(ready = true) {
    index = 0;
    pendingLayout = undefined;
    const elements = [];
    function visit(node) {
      if (Array.isArray(node)) return node.forEach(visit);
      if (!node?.props) return;
      elements.push(node);
      visit(node.props.children);
    }
    visit(exports.ManualPlaidComparison({ accounts: [peer, manual, linked], scope, timeZone: 'UTC', ready,
      refresh() {}, openActivity: (id, opener) => opened.push({ id, opener }) }));
    pendingLayout?.();
    return (type, label) => elements.find((node) => type === node.type &&
      (label === undefined || node.props.label === label || node.props.children === label))?.props;
  }

  function pickPair() {
    show()('Button', 'Compare a manual and linked account').onPress();
    show()('Button', 'Choose manual account').onPress();
    let picker = show()('AccountPicker');
    assert.deepEqual(picker.accounts.map(({ id }) => id), [manual.id]);
    assert.equal(picker.visible, true);
    const manualTrigger = picker.returnFocusRef;
    picker.onSelect(manual);
    picker.onClose();
    assert.equal(show()('AccountPicker').visible, false);
    assert.equal(show()('AccountPicker').returnFocusRef, manualTrigger);
    show()('Button', 'Choose linked account').onPress();
    picker = show()('AccountPicker');
    assert.deepEqual(picker.accounts.map(({ id }) => id), [linked.id]);
    assert.equal(picker.visible, true);
    assert.notEqual(picker.returnFocusRef, manualTrigger);
    picker.onSelect(linked);
    picker.onClose();
    assert.equal(requests.length, 0);
    return show()('Button', 'Check for overlapping activity').onPress;
  }

  return { show, pickPair, requests, opened,
    retireSession: () => { sessionScope = {}; show(); },
    setFocused: (value) => { focused = value; return show(); } };
}

test('manual account comparison waits for opt-in and only reads the reviewed owner and account pair', async () => {
  const view = fixture();
  view.pickPair()();
  await nextTurn();
  const reads = view.requests.filter(({ table }) => table === 'transactions');
  assert.equal(reads.length, 1);
  const [{ filters, limitCount, options, columns }] = reads;
  assert.deepEqual(filters.get('account_id'), [manual.id, linked.id]);
  assert.equal(filters.get('owner_account.owner_user_id'), scope.readerId);
  assert.equal(filters.get('owner_account.household_id'), scope.householdId);
  assert.equal(filters.get('owner_account.visibility'), manual.visibility);
  assert.equal(options.count, 'exact');
  assert.equal(limitCount, 1_000);
  assert.match(columns, /accounts!transactions_account_id_fkey!inner/);
  const connectionChecks = view.requests.filter(({ table }) => table === 'plaid_items');
  assert.equal(connectionChecks.length, 2);
  for (const { filters: connectionFilters } of connectionChecks) {
    assert.equal(connectionFilters.get('id'), linked.plaid_item_id);
    assert.equal(connectionFilters.get('owner_user_id'), scope.readerId);
    assert.equal(connectionFilters.get('household_id'), scope.householdId);
    assert.equal(connectionFilters.get('status'), 'good');
    assert.equal(connectionFilters.get('setup_pending'), false);
    assert.equal(connectionFilters.get('disconnect_requested_at'), null);
  }
  const result = view.show();
  assert.ok(result('Text', 'Possible overlap'));
  const manualButton = {};
  const linkedButton = {};
  result('Button', 'View manual account activity').onPress({ currentTarget: manualButton });
  result('Button', 'View linked account activity').onPress({ currentTarget: linkedButton });
  assert.deepEqual(view.opened.map(({ id }) => id), [manual.id, linked.id]);
  assert.equal(view.opened[0].opener, manualButton);
  assert.equal(view.opened[1].opener, linkedButton);
});

test('partial reads and results arriving after a session change cannot present overlap', async () => {
  const oversized = [...pairEntries(), ...Array(498).fill(entries(linked.id)[0])];
  for (const reply of [{ data: pairEntries(), count: 1_001 }, { data: oversized, count: oversized.length },
    { data: [...pairEntries(), ...entries(peer.id)], count: 9 }]) {
    const incomplete = fixture({ readTransactions: () => reply });
    incomplete.pickPair()();
    await nextTurn();
    assert.equal(incomplete.show()('Text', 'Possible overlap'), undefined);
    assert.ok(incomplete.show()('Button', 'View linked account activity'));
  }

  const held = Promise.withResolvers();
  const delayed = fixture({ readTransactions: () => held.promise.then(() => ({ data: pairEntries(), count: 6 })) });
  const stale = delayed.pickPair();
  stale();
  await nextTurn();
  assert.equal(delayed.requests.filter(({ table }) => table === 'transactions').length, 1);
  delayed.retireSession();
  assert.ok(delayed.requests.every(({ signal }) => signal.aborted));
  const requestCount = delayed.requests.length;
  stale();
  held.resolve();
  await nextTurn();
  assert.equal(delayed.requests.length, requestCount);
  assert.equal(delayed.show()('Text', 'Possible overlap'), undefined);
  assert.ok(delayed.show()('Button', 'Compare a manual and linked account'));
});

test('comparison discards a pending, expired or changed bank connection and an edited account revision', async () => {
  const healthy = { last_synced_at: linked.institution.lastSyncedAt, consent_expires_at: null };
  for (const changed of [[], [{ ...healthy, consent_expires_at: '2001-01-01' }], [{ ...healthy, last_synced_at: '2026-12-25' }]]) {
    let checks = 0;
    const view = fixture({ readConnection: () => checks++ === 0 ? [healthy] : changed });
    view.pickPair()();
    await nextTurn();
    const rendered = view.show();
    assert.equal(rendered('Text', 'Possible overlap'), undefined);
    assert.match(rendered('ErrorNotice').message, /linked account’s bank connection changed or needs attention/);
    assert.equal(rendered('Button', 'View linked account activity'), undefined);
  }

  let reads = 0;
  const edited = fixture({ readAccounts: () => [manual, reads++ === 0 ? linked : { ...linked, updated_at: '2026-12-25' }] });
  edited.pickPair()();
  await nextTurn();
  assert.match(edited.show()('ErrorNotice').message, /Couldn’t verify both accounts/);
  assert.equal(edited.show()('Text', 'Possible overlap'), undefined);
});

test('a comparison result and its activity links are invalidated while account data is unverified', async () => {
  const view = fixture();
  view.pickPair()();
  await nextTurn();
  const openActivity = view.show()('Button', 'View linked account activity').onPress;
  const unverified = view.show(false);
  assert.equal(unverified('Text', 'Possible overlap'), undefined);
  assert.equal(unverified('Button', 'Check for overlapping activity').disabled, true);
  openActivity({ currentTarget: {} });
  assert.deepEqual(view.opened, []);
  assert.equal(view.show()('Text', 'Possible overlap'), undefined);
});

test('opening account activity clears comparison results when the route loses focus', async () => {
  const view = fixture();
  view.pickPair()();
  await nextTurn();
  const openActivity = view.show()('Button', 'View linked account activity').onPress;
  const event = { currentTarget: {} };
  openActivity(event);
  assert.equal(view.setFocused(false)('Button', 'View linked account activity'), undefined);
  const returned = view.setFocused(true);
  assert.equal(returned('Text', 'Possible overlap'), undefined);
  assert.equal(returned('Button', 'View linked account activity'), undefined);
  assert.equal(returned('Button', 'Check for overlapping activity').disabled, false);
  openActivity(event);
  assert.equal(view.opened.length, 1);
});
