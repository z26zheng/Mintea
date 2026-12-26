import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import ts from 'typescript';

import { fetchCsvPurchaseOverlaps, hideCsvPurchaseOverlap } from '../packages/core/src/db/import.ts';
import { parseAppleCardStatement } from '../packages/core/src/domain/appleCardStatement.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';
import { formatFullDate, isValidIsoDate } from '../packages/core/src/domain/dates.ts';
import { moveInlineRadio } from '../apps/mintea/lib/choiceKeyboard.ts';
import { formatExactMoney } from '../packages/core/src/domain/money.ts';

const id = (n) => `00000000-0000-4000-8000-${String(n).padStart(12, '0')}`;
const range = { start: '2026-12-01', end: '2026-12-25' };
const timestamp = '2026-12-22T13:00:00.123456+00:00';
const entry = (n, patch) => ({
  id: id(n), source: 'other', updated_at: timestamp, created_at: timestamp, date: '2026-12-20', authorized_date: null,
  description: 'Store refund', original_description: null, category: null, amount_cents: 4321, currency: 'USD',
  has_note: false, tag_count: 0, audience_stamp: 'a'.repeat(64), ...patch,
});
const bank = entry(1, { source: 'bank', date: '2026-12-21', authorized_date: '2026-12-20', description: 'Card Payment',
  category: 'Credit Card Payment' });
const { grid: [, [walletDate, walletMemo, walletCredit, walletCurrency]] } = parseAppleCardStatement([
  ['Transaction Date', 'Clearing Date', 'Description', 'Merchant', 'Category', 'Type', 'Amount (USD)', 'Purchased By'],
  ['12/19/2026', '12/20/2026', 'PAYMENT', 'Payment', 'Payment', 'Payment', '-43.21', 'Sample Person'],
], 10);
const imported = entry(2, { date: walletDate, description: walletMemo, original_description: walletMemo,
  amount_cents: Math.round(Number(walletCredit) * 100), currency: walletCurrency });
const payment = { evidence: 'card-payment', entries: [imported, bank], accountVisibility: 'private' };
const refund = { evidence: 'authorization-date', entries: [entry(3), { ...bank, description: 'Store refund', category: null }],
  accountVisibility: 'private' };
const debit = { evidence: 'same-date', entries: [entry(4, { amount_cents: -500, description: 'Cafe' }),
  entry(5, { amount_cents: -500, description: 'Cafe', source: 'manual' })], accountVisibility: 'private' };
const rpcRow = ({ accountVisibility, ...row }) => ({ ...row, account_visibility: accountVisibility });
const undoId = id(20);

function clientReply(rows) {
  const calls = [];
  let nextError;
  const client = { rpc(name, args) {
    calls.push([name, args]);
    const reply = Promise.resolve({ error: nextError, data: name === 'read_csv_transaction_overlaps' ? rows : undoId });
    nextError = undefined;
    reply.abortSignal = (signal) => { calls.push(['signal', signal]); return reply; };
    return reply;
  } };
  return { calls, client, failNext: (code) => { nextError = { code }; } };
}

test('transaction overlap RPCs carry the reviewed account visibility and preserve both entry revisions', async () => {
  const cases = [debit, payment, refund,
    { ...refund, evidence: 'same-date', entries: [entry(6), { ...bank, date: '2026-12-20' }] },
    { ...refund, evidence: 'nearby-bank-posting', entries: [entry(7), { ...bank, date: '2026-12-27', authorized_date: null }] },
    { ...payment, entries: [{ ...bank, date: '2026-12-24' }, imported] }];
  const { client, calls } = clientReply(cases.map(rpcRow));
  const signal = new AbortController().signal;
  assert.deepEqual(await fetchCsvPurchaseOverlaps(client, id(10), range, signal), { pairs: cases, limited: false });
  assert.deepEqual(calls, [['read_csv_transaction_overlaps', { p_account_id: id(10), p_start: range.start, p_end: range.end }], ['signal', signal]]);
  await assert.rejects(hideCsvPurchaseOverlap(client, id(10), range, imported, bank, 'private'), /verify the entry/);
  await assert.rejects(hideCsvPurchaseOverlap(client, id(10), range, entry(3), imported, 'private'), /verify the entry/);
  await assert.rejects(hideCsvPurchaseOverlap(client, id(10), range, bank, imported, undefined), /verify the entry/);
  await assert.rejects(hideCsvPurchaseOverlap(client, id(10), range, bank, { ...imported, audience_stamp: '' }, 'family'), /verify the entry/);
  assert.equal(calls.length, 2);
  for (const visibility of ['private', 'family']) {
    assert.equal(await hideCsvPurchaseOverlap(client, id(10), range, bank, imported, visibility), undoId);
    assert.deepEqual(calls.at(-1), ['hide_reviewed_csv_transaction_overlap', { p_account_id: id(10), p_start: range.start, p_end: range.end,
      p_keep_id: bank.id, p_keep_updated_at: timestamp, p_extra_id: imported.id, p_extra_updated_at: timestamp,
      p_expected_account_visibility: visibility, p_expected_audience_stamp: imported.audience_stamp }]);
  }
});

test('inconsistent credit or audience evidence fails before returning ledger details', async () => {
  const withBank = (patch) => ({ ...payment, entries: [imported, { ...bank, ...patch }] });
  for (const pair of [
    withBank({ audience_stamp: undefined }), withBank({ audience_stamp: 'a'.repeat(63) }),
    withBank({ source: 'manual' }), withBank({ id: imported.id }), withBank({ currency: 'CAD' }),
    withBank({ amount_cents: -4321 }), withBank({ amount_cents: 4322 }), withBank({ date: '2026-02-30' }),
    withBank({ authorized_date: '2026-02-30' }), withBank({ date: '2026-12-23', authorized_date: null }),
    { ...debit, evidence: 'card-payment' }, { ...refund, evidence: 'same-date' },
    { ...refund, evidence: 'nearby-bank-posting', entries: [entry(3), { ...bank, date: '2026-12-28' }] },
    { ...payment, accountVisibility: undefined }, { ...payment, accountVisibility: 'shared' },
    { ...payment, entries: [{ ...bank, date: '2026-11-20', authorized_date: null }, { ...imported, date: '2026-11-20' }] },
  ]) {
    await assert.rejects(fetchCsvPurchaseOverlaps(clientReply([rpcRow(pair)]).client, id(10), range),
      { message: 'Could not verify the overlap evidence.' });
  }
  await assert.rejects(fetchCsvPurchaseOverlaps(clientReply([payment, { ...refund, accountVisibility: 'family' }].map(rpcRow)).client,
    id(10), range), { message: 'Could not verify the overlap evidence.' });
});

const source = readFileSync(new URL('../apps/mintea/components/CsvPurchaseOverlaps.tsx', import.meta.url), 'utf8');
const { outputText } = ts.transpileModule(source, {
  compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
});
const linkedCard = { id: id(10), owner_user_id: id(11), household_id: id(12), name: 'Travel card',
  currency: 'USD', type: 'credit', is_manual: false, plaid_item_id: id(13), plaid_account_id: 'plaid-card' };

function overlapReview(visibility = 'private', pairs = [payment, refund, debit]) {
  const { client, calls, failNext } = clientReply([]);
  const ownedCard = { ...linkedCard, visibility };
  const node = (type, props) => ({ type, props });
  const slots = [];
  const effects = [];
  const pendingEffects = [];
  let slot = 0;
  let operation;
  let focused = true;
  let currentSession = true;
  let accountProps = [ownedCard];
  let accountOverride;
  let result = { status: 'success', fetchStatus: 'idle', isSuccess: true, dataUpdatedAt: 1,
    data: { pairs: pairs.map(pair => ({ ...pair, accountVisibility: visibility })), limited: false } };
  const accountsResult = () => ({ status: 'success', fetchStatus: 'idle', isSuccess: true, data: accountProps, ...accountOverride });
  const navigation = { isFocused: () => focused };
  const invalidations = [];
  const queryResult = (key) => key[0] === 'accounts' ? accountsResult() : result;
  const cache = { getQueryState: queryResult, invalidateQueries: async ({ queryKey }) => { invalidations.push(queryKey); } };
  const modules = {
    react: {
      useRef: (current) => slots[slot++] ??= { current },
      useState(initial) {
        const i = slot++;
        if (!(i in slots)) slots[i] = initial;
        return [slots[i], (next) => { slots[i] = typeof next === 'function' ? next(slots[i]) : next; }];
      },
      useLayoutEffect(effect, deps) {
        const i = slot++;
        const previous = effects[i];
        if (deps && previous && deps.every((value, index) => Object.is(value, previous.deps[index]))) return;
        pendingEffects.push(() => { previous?.cleanup?.(); effects[i] = { deps, cleanup: effect() }; });
      },
    },
    'react/jsx-runtime': { jsx: node, jsxs: node, Fragment: 'Fragment' },
    'react-native': { Platform: { OS: 'web' }, Pressable: 'Pressable', Text: 'Text', View: 'View' },
    'expo-router': { useIsFocused: () => focused, useNavigation: () => navigation },
    '@tanstack/react-query': {
      onlineManager: { isOnline: () => true }, useQuery: ({ queryKey }) => queryResult(queryKey), useQueryClient: () => cache,
      useMutation(options) { return { mutate(action) {
        operation = options.mutationFn(action).then(
          (value) => options.onSuccess(value, action), (error) => options.onError(error, action)).finally(options.onSettled);
      } }; },
    },
    '@mintea/core': { accountsQuery: () => ({ queryKey: ['accounts'] }),
      addBillDays, formatFullDate, isValidIsoDate, fetchCsvPurchaseOverlaps, hideCsvPurchaseOverlap,
      async undoLedgerBulkChange(client, undoId) {
        const { error } = await client.rpc('undo_ledger_bulk_change', { p_undo_id: undoId });
        if (error) throw error;
        return { changed: 1 };
      },
      ledgerBulkMessage: () => 'Entry restored.' },
    '../lib/choiceKeyboard': { moveInlineRadio },
    '../lib/auth': { useAuth: () => ({ isCurrentSession: () => currentSession }) },
    '../lib/accountDisambiguation': { accountChoiceLabel: ({ name }) => name },
    './AccountPicker': { AccountPicker: 'AccountPicker' }, './BillDateInput': { BillDateInput: 'BillDateInput' },
    './ui': { Button: 'Button', Card: 'Card', ErrorNotice: 'ErrorNotice' },
    './TransactionAmount': { TransactionAmount: 'TransactionAmount' },
  };
  const loaded = {};
  new Function('require', 'exports', outputText)((name) => modules[name], loaded);
  function render(overrides = {}) {
    slot = 0;
    accountProps = overrides.accounts ?? [ownedCard];
    const elements = [];
    const copy = [];
    const visit = (child) => {
      if (Array.isArray(child)) return child.forEach(visit);
      if (typeof child === 'string') copy.push(child);
      if (!child?.props) return;
      if (typeof child.type === 'function') return visit(child.type(child.props));
      elements.push(child);
      if (child.type === 'TransactionAmount') copy.push(formatExactMoney(child.props.cents, child.props.currency, true));
      visit(child.props.children);
    };
    visit(loaded.CsvPurchaseOverlaps({ client, readerId: id(11), householdId: id(12), accounts: accountProps,
      today: range.end, disabled: false, openTransaction() {}, ...overrides }));
    pendingEffects.splice(0).forEach((effect) => effect());
    return {
      copy: copy.join(' '),
      find: (type, label) => elements.filter((element) => element.type === type &&
        (!label || element.props.label === label || element.props.accessibilityLabel === label)).map(({ props }) => props),
    };
  }
  function selectPayment(overrides) {
    render(overrides).find('Button', 'Review overlaps')[0].onPress();
    render(overrides).find('Button', 'Check for overlaps')[0].onPress();
    render(overrides).find('Button', 'Compare entries')[0].onPress();
    const choices = render(overrides);
    const [group] = choices.find('View', 'Entry to hide');
    assert.equal(group.accessibilityRole, 'radiogroup');
    assert.equal(group.onKeyDown, moveInlineRadio);
    const [first] = choices.find('Pressable', 'Select entry 1 to hide');
    assert.equal(first.tabIndex, 0);
    assert.equal(first['aria-checked'], false);
    first.onPress();
    assert.equal(render(overrides).find('Pressable', 'Select entry 1 to hide')[0]['aria-checked'], true);
    return render(overrides).find('Button', 'Hide selected extra entry')[0];
  }
  return { render, selectPayment, calls, invalidations, failNext, operation: () => operation,
    refresh() { result = { ...result, fetchStatus: 'fetching', isFetching: true }; },
    updated() { result = { ...result, fetchStatus: 'idle', isFetching: false, dataUpdatedAt: result.dataUpdatedAt + 1 }; },
    changePairVisibility(visibility) {
      result = { ...result, data: { ...result.data, pairs: result.data.pairs.map(pair => ({ ...pair, accountVisibility: visibility })) } };
    },
    setCachedAccount(override) { accountOverride = override; },
    signOut() { currentSession = false; }, blur() { focused = false; } };
}

test('linked credit comparison displays both signed amounts and only offers to hide the nonbank entry', async () => {
  const review = overlapReview();
  const confirm = review.selectPayment();
  const compared = review.render();
  assert.match(compared.copy, /Possible duplicate card payment.*Matching credit amounts.*The bank posting stays visible/);
  assert.match(compared.copy, /Other ledger entry.*\+\$43\.21.*PAYMENT.*Bank posting.*\+\$43\.21.*Card Payment/);
  assert.match(compared.copy, /Possible duplicate refund or credit.*-\$5\.00/);
  assert.match(compared.copy, /Reports will use the bank entry’s category.*Categories and notes won’t move/);
  assert.match(compared.copy, /Private account\. Hiding this entry affects only your Activity and reports/);
  assert.doesNotMatch(compared.copy, /Sample Person/);
  assert.equal(compared.find('Pressable', 'Select entry 2 to hide').length, 0);
  assert.match(compared.find('Pressable', 'Select entry 1 to hide')[0].className, /min-h-11 min-w-11 android:min-h-12 android:min-w-12/);
  assert.equal(confirm.disabled, false);
  assert.deepEqual(review.calls, []);
  confirm.onPress();
  await review.operation();
  assert.equal(review.calls[0][0], 'hide_reviewed_csv_transaction_overlap');
  assert.equal(review.calls[0][1].p_keep_id, bank.id);
  assert.equal(review.calls[0][1].p_extra_id, imported.id);
  assert.equal(review.calls[0][1].p_expected_account_visibility, 'private');
  assert.match(review.render().copy, /Undo restores this entry for you/);
  const undo = review.render().find('Button', 'Undo hide')[0];
  undo.onPress();
  await review.operation();
  assert.match(review.render().copy, /Entry restored/);
});

test('noncard accounts retain debit comparison and a stale credit confirmation cannot act', () => {
  const manual = { ...linkedCard, visibility: 'private', is_manual: true, plaid_item_id: null, plaid_account_id: null };
  const debitReview = overlapReview();
  debitReview.render({ accounts: [manual] }).find('Button', 'Review overlaps')[0].onPress();
  debitReview.render({ accounts: [manual] }).find('Button', 'Check for overlaps')[0].onPress();
  const shown = debitReview.render({ accounts: [manual] });
  assert.match(shown.copy, /Cafe.*-\$5\.00/);
  assert.doesNotMatch(shown.copy, /Possible duplicate card payment|Possible duplicate refund or credit/);
  assert.equal(shown.find('Button', 'Compare entries').length, 1);

  for (const change of [
    review => review.refresh(), review => review.updated(), review => review.signOut(), review => review.blur(),
    review => review.render({ accounts: [manual] }),
    review => review.setCachedAccount({ fetchStatus: 'fetching', isFetching: true }),
    review => review.setCachedAccount({ data: [{ ...linkedCard, visibility: 'family' }] }),
    review => review.render().find('BillDateInput', 'Through date')[0].onChange('2026-12-24'),
  ]) {
    const review = overlapReview();
    const stale = review.selectPayment();
    change(review);
    stale.onPress();
    assert.deepEqual(review.calls, []);
  }
});

test('linked checking and savings review a positive deposit with explicit hide and Undo', async () => {
  const deposit = { evidence: 'same-date', entries: [entry(6, { description: 'Fixture payroll' }),
    entry(7, { source: 'bank', description: 'Fixture payroll', category: 'Paycheck' })] };
  const linkedDeposit = { ...linkedCard, visibility: 'private', type: 'depository', is_asset: true };
  for (const subtype of ['checking', 'savings']) {
    const review = overlapReview('private', [deposit, payment]);
    const accounts = { accounts: [{ ...linkedDeposit, subtype }] };
    const confirm = review.selectPayment(accounts);
    const compared = review.render(accounts);
    assert.match(compared.copy, /Possible duplicate deposit or refund.*Check your statement/);
    assert.match(compared.copy, /Reports will use the bank entry’s category/);
    assert.doesNotMatch(compared.copy, /Possible duplicate card payment/);
    assert.equal(compared.find('Pressable', 'Select entry 2 to hide').length, 0);
    confirm.onPress();
    await review.operation();
    assert.equal(review.calls[0][1].p_keep_id, deposit.entries[1].id);
    assert.equal(review.calls[0][1].p_extra_id, deposit.entries[0].id);
    review.render(accounts).find('Button', 'Undo hide')[0].onPress();
    await review.operation();
    assert.equal(review.calls[1][0], 'undo_ledger_bulk_change');
  }
  for (const account of [{ ...linkedDeposit, subtype: 'money market' }, { ...linkedDeposit, subtype: 'checking', is_manual: true }]) {
    const review = overlapReview('private', [deposit, debit]);
    const props = { accounts: [account] };
    review.render(props).find('Button', 'Review overlaps')[0].onPress();
    review.render(props).find('Button', 'Check for overlaps')[0].onPress();
    const shown = review.render(props);
    assert.doesNotMatch(shown.copy, /Possible duplicate deposit or refund/);
    assert.equal(shown.find('Button', 'Compare entries').length, 1);
  }
});

test('in-flight account reads and mismatched visibility withhold comparison details', () => {
  const review = overlapReview();
  review.render().find('Button', 'Review overlaps')[0].onPress();
  review.setCachedAccount({ fetchStatus: 'fetching', isFetching: true });
  const checkingAccounts = review.render();
  assert.match(checkingAccounts.copy, /Checking account sharing/);
  assert.equal(checkingAccounts.find('Button', 'Check for overlaps')[0].disabled, true);
  review.setCachedAccount(undefined);
  review.render().find('Button', 'Check for overlaps')[0].onPress();
  review.changePairVisibility('family');
  const mismatch = review.render();
  assert.equal(mismatch.find('Button', 'Compare entries').length, 0);
  assert.doesNotMatch(mismatch.copy, /PAYMENT|Card Payment|Cafe/);
  const error = mismatch.find('ErrorNotice')[0];
  assert.match(error.message, /Account sharing changed/);
  mismatch.find('Button', 'Check for overlaps')[0].onPress();
  assert.deepEqual(review.invalidations[0], ['accounts']);
});

test('a Family hide explains its audience and an account visibility change invalidates Undo', async () => {
  const review = overlapReview('family');
  const confirm = review.selectPayment();
  assert.match(review.render().copy, /Family account\. Hiding this entry affects Activity and reports for everyone who can see the account/);
  confirm.onPress();
  await review.operation();
  assert.equal(review.calls[0][1].p_expected_account_visibility, 'family');
  const hidden = review.render();
  assert.match(hidden.copy, /Undo restores this entry for everyone who can see this Family account/);
  const undo = hidden.find('Button', 'Undo hide')[0];
  const privateCard = { ...linkedCard, visibility: 'private' };
  review.setCachedAccount({ data: [privateCard] });
  // A stale handler may still run before the account observer rerenders.
  undo.onPress();
  assert.equal(review.calls.length, 1);
  assert.equal(review.render({ accounts: [privateCard] }).find('Button', 'Undo hide').length, 0);
  review.setCachedAccount(undefined);
  assert.equal(review.render().find('Button', 'Undo hide').length, 0);
});

test('a stale response from the server clears confirmation or Undo and refreshes the account', async () => {
  const rejectedHide = overlapReview();
  const confirm = rejectedHide.selectPayment();
  rejectedHide.failNext('40001');
  confirm.onPress();
  await rejectedHide.operation();
  assert.match(rejectedHide.render().find('ErrorNotice')[0].message, /pair or account sharing may have changed/);
  assert.equal(rejectedHide.render().find('Button', 'Undo hide').length, 0);
  assert.ok(rejectedHide.invalidations.some(([key]) => key === 'accounts'));

  const rejectedUndo = overlapReview();
  rejectedUndo.selectPayment().onPress();
  await rejectedUndo.operation();
  const undo = rejectedUndo.render().find('Button', 'Undo hide')[0];
  rejectedUndo.failNext('40001');
  undo.onPress();
  await rejectedUndo.operation();
  assert.deepEqual(rejectedUndo.calls.at(-1), ['undo_ledger_bulk_change', { p_undo_id: undoId }]);
  assert.match(rejectedUndo.render().find('ErrorNotice')[0].message, /Undo is no longer available/);
  assert.equal(rejectedUndo.render().find('Button', 'Undo hide').length, 0);
  assert.ok(rejectedUndo.invalidations.some(([key]) => key === 'accounts'));
});
