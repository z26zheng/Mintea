import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import test from 'node:test';
import ts from 'typescript';
import { collectBillPayments } from '../packages/core/src/domain/recurring.ts';

const modelUrl = new URL('../apps/mintea/components/review/reviewData.ts', import.meta.url).href;
const purchaseUrl = new URL('../apps/mintea/components/review/purchaseReview.ts', import.meta.url).href;
const coreStub = ['dates', 'reports', 'recurring'].map((name) =>
  `export * from ${JSON.stringify(new URL(`../packages/core/src/domain/${name}.ts`, import.meta.url).href)};`,
).join('\n');
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@mintea/core' && [modelUrl, purchaseUrl].includes(context.parentURL)) {
    return { url: `data:text/javascript,${encodeURIComponent(coreStub)}`, shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });
const { reviewDates, reviewAccounts, reviewCurrency, weeklyActivity, weeklyBills } = await import(modelUrl);
const { purchasesAboveEarlierHigh, PURCHASE_HISTORY_DAYS } = await import(purchaseUrl);
hooks.deregister();

const userId = 'reader';
const householdId = 'family';
const date = '2026-12-21';
const dates = reviewDates(date);
const currency = 'USD';
const account = { id: 'checking', name: 'Checking', household_id: householdId, owner_user_id: userId, visibility: 'private', currency, deleted_at: null, merged_into_account_id: null };
const partner = { ...account, id: 'savings', owner_user_id: 'partner', visibility: 'family', currency: 'CAD' };
const categoryGroups = [{ id: 'expenses', type: 'expense' }, { id: 'income', type: 'income' }, { id: 'transfers', type: 'transfer' }];
const categories = [
  { id: 'food', name: 'Groceries', group_id: 'expenses' }, { id: 'rent', name: 'Rent', group_id: 'expenses' },
  { id: 'salary', name: 'Salary', group_id: 'income' }, { id: 'transfer', name: 'Transfer', group_id: 'transfers' },
];
const [food, rent, salary, transfer] = categories;

function movement(id, amount_cents, category = food, overrides = {}) {
  return {
    id, description: id, date, amount_cents, category, category_id: category?.id ?? null, currency,
    household_id: householdId, account_id: account.id, account, parent_id: null, has_splits: false,
    is_hidden: false, is_pending: false, deleted_at: null, transfer_pair_id: null,
    ...overrides,
  };
}
function activity(transactions, truncated = false) {
  const report = { transactions: transactions.filter(({ date }) => dates.current.start <= date && date <= dates.current.end),
    categories, groups: categoryGroups, truncated };
  const previousReport = { ...report, truncated: false,
    transactions: transactions.filter(({ date }) => dates.previous.start <= date && date <= dates.previous.end) };
  return weeklyActivity({ report, previousReport, dates, householdId, accounts: [account, partner], currency });
}

test('review windows use seven date-only days each across year changes and DST', () => {
  assert.deepEqual(reviewDates('2027-01-02'), {
    current: { start: '2026-12-27', end: '2027-01-02' },
    previous: { start: '2026-12-20', end: '2026-12-26' },
    upcoming: { start: '2027-01-02', end: '2027-01-08' },
  });
  assert.equal(reviewDates('2026-03-09').current.start, '2026-03-03');
  assert.equal(reviewDates('2026-03-09').upcoming.end, '2026-03-15');
  assert.equal(reviewDates('2028-03-01').current.start, '2028-02-24');
});

test('currency choices reflect only readable active accounts in the current household', () => {
  const scoped = reviewAccounts([account, partner,
    { ...partner, id: 'inaccessible', visibility: 'private', currency: 'EUR' },
    { ...partner, id: 'other-family', household_id: 'other', currency: 'JPY' },
    { ...account, id: 'closed', deleted_at: date, currency: 'GBP' },
    { ...account, id: 'merged', merged_into_account_id: 'checking', currency: 'CHF' },
  ], userId, householdId);
  assert.deepEqual(scoped.map(({ id }) => id), ['checking', 'savings']);
  assert.deepEqual(reviewCurrency(scoped, ' cad ', 'USD'), { options: ['CAD', 'USD'], chosen: 'CAD', fallback: false });
  assert.deepEqual(reviewCurrency(scoped, 'EUR', 'USD'), { options: ['CAD', 'USD'], chosen: 'USD', fallback: true });
  assert.equal(reviewCurrency([], null, 'USD').chosen, null);
});

test('the review compares net category spending and identifies exact posted ledger movements', () => {
  const model = activity([
    movement('pay', 100000, salary),
    movement('refund', 700),
    movement('shopping', -2000),
    movement('split-parent', -2000, null, { has_splits: true }),
    movement('split-food', -1500, food, { parent_id: 'split-parent' }),
    movement('split-rent', -500, rent, { parent_id: 'split-parent' }),
    movement('prior-food', -1000, food, { date: '2026-12-14' }),
    movement('older', -1000, food, { date: '2026-12-07' }),
    movement('pending', -800, food, { is_pending: true }),
    movement('hidden', -800, food, { is_hidden: true }),
    movement('deleted', -800, food, { deleted_at: date }),
    movement('paired', 90000, salary, { transfer_pair_id: 'pair' }),
    movement('transfer', -100000, transfer),
    movement('private', -800, food, { account_id: 'inaccessible' }),
    movement('other-currency', -200, food, { currency: 'CAD', account_id: partner.id, account: partner }),
    movement('orphan', -1000, food, { parent_id: 'not-readable' }),
  ]);
  assert.equal(model.kind, 'ready');
  assert.deepEqual([model.current.inflowCents, model.current.outflowCents, model.current.netCents], [100700, 4000, 96700]);
  assert.deepEqual([model.previous.inflowCents, model.previous.outflowCents, model.previous.netCents], [0, 1000, -1000]);
  assert.deepEqual(model.categories.map(({ label, changeCents }) => [label, changeCents]), [['Groceries', 1800], ['Rent', 500]]);
  assert.deepEqual(model.categories[0].currentRows.map(({ id }) => id), ['refund', 'shopping', 'split-food']);
  assert.deepEqual(model.categories[0].previousRows.map(({ id }) => id), ['prior-food']);
  assert.deepEqual(model.incoming.map(({ id }) => id), ['pay', 'refund']);
  assert.deepEqual(model.outgoing.map(({ id }) => id), ['shopping', 'split-food', 'split-rent']);
});

test('credit-only weeks retain evidence without inventing a baseline or partial comparison', () => {
  const refund = movement('refund', 450);
  const model = activity([refund]);
  assert.equal(model.kind, 'ready');
  assert.equal(model.compare, false);
  assert.equal(model.categories[0].currentCents, -450);
  assert.deepEqual(activity([refund], true), { kind: 'partial' });
  assert.deepEqual(activity([movement('gone', -450, food, { account: null })]), { kind: 'access-changed' });
  assert.deepEqual(activity([movement('invalid', Number.MAX_SAFE_INTEGER + 1), refund]), { kind: 'limit' });
});

test('weekly cash flow retains an exact net when gross movement exceeds the display range', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  const model = activity([
    movement('large-payment', maximum, salary),
    movement('small-payment', 11, salary),
    movement('large-expense', -maximum, food),
    movement('small-expense', -10, food),
  ]);
  assert.equal(model.kind, 'ready');
  assert.deepEqual([model.current.inflowCents, model.current.outflowCents, model.current.netCents], [null, null, 1]);
  assert.equal(model.categories[0].currentCents, null);
  assert.deepEqual(model.categories[0].currentRows.map(({ id }) => id), ['large-expense', 'small-expense']);
  assert.deepEqual(model.incoming.map(({ id }) => id), ['large-payment', 'small-payment']);
});

test('weekly category evidence retains its exact values when only the change exceeds the display range', () => {
  const maximum = Number.MAX_SAFE_INTEGER;
  const model = activity([
    movement('rent', -100, rent),
    movement('large-expense', -maximum, food),
    movement('prior-credit', 10, food, { date: '2026-12-14' }),
  ]);
  assert.equal(model.kind, 'ready');
  assert.equal(model.compare, true);
  assert.deepEqual(model.categories.map(({ id, currentCents, previousCents, changeCents, decreasing }) =>
    [id, currentCents, previousCents, changeCents, decreasing]), [['food', maximum, -10, null, false], ['rent', 100, 0, 100, false]]);
});

test('an unsupported prior amount withholds the comparison while preserving latest activity', () => {
  const model = activity([
    movement('expense', -25),
    movement('prior-expense', -(Number.MAX_SAFE_INTEGER + 1), food, { date: '2026-12-14' }),
  ]);
  assert.equal(model.kind, 'ready');
  assert.equal(model.compare, false);
  assert.equal(model.previous, null);
  assert.equal(model.current.netCents, -25);
  assert.equal(model.categories[0].currentCents, 25);
  assert.deepEqual(model.duplicates, []);
});

test('an oversized prior week never withholds a complete current week or shows a partial comparison', () => {
  const report = { transactions: [movement('current-purchase', -500)], categories, groups: categoryGroups, truncated: false };
  const previousReport = { ...report, truncated: true, transactions: [movement('prior-credit', 100, food, { date: '2026-12-14' })] };
  const common = { dates, householdId, accounts: [account, partner], currency };
  const partial = weeklyActivity({ ...common, report, previousReport });
  assert.equal(partial.kind, 'ready');
  assert.equal(partial.current.netCents, -500);
  assert.equal(partial.previous, null);
  assert.equal(partial.compare, false);
  assert.deepEqual(partial.categories.map(({ id, currentCents }) => [id, currentCents]), [['food', 500]]);
  assert.deepEqual(weeklyActivity({ ...common, report: { ...report, truncated: true }, previousReport }), { kind: 'partial' });
});

test('splitting a posted charge does not turn it back into an upcoming bill in Weekly review', () => {
  const plan = { id: 'utility', name: 'Fiber & Energy', account_id: account.id, currency, amount_cents: 14000,
    user_id: userId, household_id: householdId, cadence: 'monthly', anchor_date: '2026-12-23', state: 'tracked', evidence_ids: [] };
  const transactions = [
    movement('paid', -14000, null, { description: plan.name, has_splits: true }),
    movement('share-a', -8500, rent, { parent_id: 'paid' }),
    movement('share-b', -5500, food, { parent_id: 'paid' }),
  ];
  assert.equal(activity(transactions).current.outflowCents, 14000);
  const ledger = collectBillPayments(transactions, { accounts: [account], categories, groups: categoryGroups, merchants: [] }, date);
  const bills = weeklyBills({ accounts: [account], detected: [], ledger, plans: [plan], overrides: [],
    dates, userId, householdId, currency });
  assert.equal(bills.trackedCents, 0);
  assert.deepEqual(bills.events, []);
});

test('loss of account access in the earlier week withholds the whole review', () => {
  const model = activity([
    movement('current', -500),
    movement('previously-visible', -400, food, { date: '2026-12-14', account: null }),
  ]);
  assert.deepEqual(model, { kind: 'access-changed' });
});

const merchant = { id: 'orchard-deli', name: 'Orchard Deli', household_id: householdId, account_id: null };

function charge(id, overrides = {}) {
  return movement(id, -1895, food, { description: 'Orchard Deli', ...overrides });
}

function merchantCharge(id, overrides = {}) {
  return charge(id, { merchant, merchant_id: merchant.id, ...overrides });
}

const purchase = merchantCharge('current-purchase', { amount_cents: -4000 });
const priorPurchases = ['2026-09-16', '2026-10-05', '2026-11-05', '2026-12-01'].map((date, i) => ({
  id: `earlier-${i}`, accountId: account.id, amountCents: [2000, 1100, 1500, 1800][i],
  date, currency, payee: merchant.id, normalizedName: 'orchard deli',
}));
function comparePurchases({ currentRows = [purchase], previousRows = [], history = priorPurchases,
  accounts = [account], historyAccounts = [account], truncated = false, previousTruncated = false } = {}) {
  const current = { transactions: currentRows, categories, groups: categoryGroups, truncated };
  const previous = { ...current, transactions: previousRows, truncated: previousTruncated };
  return purchasesAboveEarlierHigh({ current, previous, range: dates.current,
    accounts, historyAccounts, history, userId, householdId, currency });
}

test('purchase comparisons use the preceding 90 dates, an exact merchant and currency, and twice the actual earlier high', () => {
  const incomparable = [
    { ...priorPurchases[0], id: 'older', date: '2026-09-15', amountCents: 9000 },
    { ...priorPurchases[0], id: 'first-of-week', date: dates.current.start, amountCents: 9000 },
    { ...priorPurchases[0], id: 'later', date: '2026-12-22', amountCents: 9000 },
    { ...priorPurchases[0], id: 'same-day', date, amountCents: 9000 },
    { ...priorPurchases[0], id: 'other-merchant', payee: 'different', amountCents: 9000 },
    { ...priorPurchases[0], id: 'other-currency', currency: 'CAD', amountCents: 9000 },
    { ...priorPurchases[0], id: 'other-account', accountId: 'different', amountCents: 9000 },
    { ...priorPurchases[0], id: 'credit', amountCents: -9000 },
    { ...priorPurchases[0], id: 'split-original', date: '2026-11-12', amountCents: 14000, splitParent: true },
  ];
  assert.deepEqual(comparePurchases({ history: [...priorPurchases, ...incomparable] }),
    [{ entry: purchase, high: priorPurchases[0], earlierDates: 4 }]);
  assert.deepEqual(comparePurchases({ currentRows: [{ ...purchase, amount_cents: -3999 }] }), []);
  assert.deepEqual(comparePurchases({ history: [...priorPurchases.slice(1), ...incomparable] }), []);
  const repeatedHistory = priorPurchases.map((payment, index) => ({
    ...payment, amountCents: 1500, date: `2026-12-0${index + 1}`,
  }));
  assert.deepEqual(comparePurchases({ history: repeatedHistory }), []);
  assert.deepEqual(comparePurchases({ history: priorPurchases.map((payment) => ({ ...payment, date: '2026-12-01' })) }), []);
});

test('purchase comparisons withhold evidence after ownership, sharing, or report access changes', () => {
  const altered = [
    { ...account, owner_user_id: 'partner' }, { ...account, visibility: 'family' },
    { ...account, is_hidden: true }, { ...account, deleted_at: date }, { ...account, household_id: 'new' },
    { ...account, merged_into_account_id: 'destination' },
  ];
  for (const lost of altered) {
    assert.deepEqual(comparePurchases({ accounts: [lost] }), []);
    assert.deepEqual(comparePurchases({ historyAccounts: [lost] }), []);
    assert.deepEqual(comparePurchases({ currentRows: [purchase, merchantCharge('access-changed', { account: lost })] }), []);
  }
  assert.deepEqual(comparePurchases({ currentRows: [{ ...purchase, account: null }] }), []);
  assert.deepEqual(comparePurchases({ accounts: [] }), []);
  assert.deepEqual(comparePurchases({ truncated: true }), []);
  assert.deepEqual(comparePurchases({ previousTruncated: true }), []);
});

test('purchase comparisons exclude pending, repeated, split, edited, credit, transfer, and unsupported rows', () => {
  for (const flags of [
    { is_pending: true }, { is_hidden: true }, { deleted_at: date }, { amount_cents: 9000 },
    { transfer_pair_id: 'transfer' }, { category: transfer, category_id: transfer.id }, { category_id: salary.id },
    { plaid_category: { primary: 'TRANSFER_OUT' } }, { plaid_category: { detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT' } },
    { has_splits: true }, { parent_id: 'legacy-parent' }, { amount_overridden: true }, { date_overridden: true },
    { amount_cents: Number.MIN_SAFE_INTEGER - 1 }, { merchant: null }, { merchant: { ...merchant, account_id: 'other' } },
  ]) assert.deepEqual(comparePurchases({ currentRows: [{ ...purchase, ...flags }] }), [], JSON.stringify(flags));
  const sameAmount = { amount_cents: purchase.amount_cents };
  assert.deepEqual(comparePurchases({ currentRows: [purchase, merchantCharge('pending-duplicate', {
    ...sameAmount, date: '2026-12-20', is_pending: true,
  })] }), []);
  assert.deepEqual(comparePurchases({ currentRows: [purchase, merchantCharge('posted-duplicate', sameAmount)] }), []);
  assert.deepEqual(comparePurchases({ currentRows: [purchase, merchantCharge('child', { parent_id: purchase.id })] }), []);
  assert.deepEqual(comparePurchases({ currentRows: [{ ...purchase, date: '2026-12-15' }],
    previousRows: [merchantCharge('prior-pending', { ...sameAmount, date: '2026-12-14', is_pending: true })] }), []);
  assert.deepEqual(comparePurchases({ currentRows: [purchase, purchase] }), []);
  const withSource = { ...purchase, plaid_transaction_id: 'same-source' };
  assert.deepEqual(comparePurchases({ currentRows: [withSource, merchantCharge('source-twin', { plaid_transaction_id: 'same-source' })] }), []);
});

test('purchase comparison controls identify the two exact transaction records and expose their evidence', () => {
  const source = new URL('../apps/mintea/components/review/PurchaseComparisons.tsx', import.meta.url);
  const { outputText } = ts.transpileModule(readFileSync(source, 'utf8'), {
    fileName: source.pathname, compilerOptions: { jsx: ts.JsxEmit.ReactJSX, module: ts.ModuleKind.CommonJS },
  });
  const render = (type, props) => ({ type, props });
  const modules = {
    'react/jsx-runtime': { jsx: render, jsxs: render },
    'react-native': { Pressable: 'Pressable', Text: 'Text', View: 'View' },
    '@mintea/core': { formatFullDate: (value) => value, formatMoney: (cents) => String(cents / 100) },
    '../ui': { Card: 'Card', Money: 'Money' },
    './purchaseReview': { PURCHASE_HISTORY_DAYS },
  };
  const exports = {};
  new Function('require', 'exports', outputText)((specifier) => {
    assert.ok(Object.hasOwn(modules, specifier), specifier);
    return modules[specifier];
  }, exports);
  const opened = [];
  const props = { currency, idFor: (key) => key, registerEvidence() {}, openTransaction: (...args) => opened.push(args) };
  assert.equal(exports.PurchaseComparisons({ ...props, purchases: [] }), null);
  const tree = exports.PurchaseComparisons({ ...props, purchases: comparePurchases() });
  function buttons(node) {
    if (Array.isArray(node)) return node.flatMap(buttons);
    if (!node?.props) return [];
    return node.type === 'Pressable' ? [node.props] : buttons(node.props.children);
  }
  const controls = buttons(tree);
  assert.deepEqual(controls.map(({ accessibilityLabel }) => accessibilityLabel), [
    'Open Orchard Deli, 2026-12-21, 40 USD', 'Open earlier high for Orchard Deli, 2026-09-16, 20 USD',
  ]);
  controls.forEach(({ onPress }) => onPress());
  assert.deepEqual(opened, [
    [purchase.id, 'purchase:current-purchase', 'purchase-comparisons'],
    [priorPurchases[0].id, 'purchase:current-purchase:earlier', 'purchase-comparisons'],
  ]);
});

test('possible duplicates preserve both exact source debits across the review boundary', () => {
  const earlier = merchantCharge('earlier', { date: '2026-12-14', description: 'POS ORCHARD DELI' });
  const later = merchantCharge('later', { date: '2026-12-15', description: 'ORCHARD DELI 0345' });
  const report = activity([later, earlier]);
  assert.equal(report.kind, 'ready');
  assert.deepEqual(report.duplicates, [{ match: 'merchant', entries: [earlier, later] }]);
  assert.deepEqual(report.duplicates[0].entries.map(({ id, date, amount_cents, currency }) => [id, date, amount_cents, currency]), [
    ['earlier', '2026-12-14', -1895, 'USD'], ['later', '2026-12-15', -1895, 'USD'],
  ]);
  assert.equal(activity([earlier, { ...later, date: earlier.date }]).duplicates.length, 0);
  assert.equal(activity([earlier, { ...later, date: '2026-12-16' }]).duplicates.length, 0);
  assert.deepEqual(activity([later, earlier], true), { kind: 'partial' });
});

test('unassigned merchants require exact normalized descriptions and recognizable text', () => {
  const earlier = charge('earlier', { description: '  Orchard\tDeli ' });
  const later = charge('later', { description: 'ORCHARD DELI' });
  assert.deepEqual(activity([later, earlier]).duplicates, [{ match: 'description', entries: [earlier, later] }]);
  assert.deepEqual(activity([earlier, charge('near', { description: 'Orchard Deli 2' })]).duplicates, []);
  assert.deepEqual(activity([earlier, merchantCharge('assigned')]).duplicates, []);
  assert.deepEqual(activity([charge('generic-1', { description: 'ATM Fee #999' }), charge('generic-2', { description: 'ATM FEE #999' })]).duplicates, []);
  const generic = { ...merchant, name: 'ATM Fee #999' };
  assert.deepEqual(activity([merchantCharge('generic-1', { merchant: generic }), merchantCharge('generic-2', { merchant: generic })]).duplicates, []);
});

test('possible duplicates stay within the verified household, account, currency, merchant and exact amount', () => {
  const first = merchantCharge('first');
  const otherMerchant = { ...merchant, id: 'other-deli' };
  const otherScope = [
    merchantCharge('other-account', { account_id: partner.id, account: partner }),
    merchantCharge('private-account', { account_id: 'private' }),
    merchantCharge('other-household', { household_id: 'other' }),
    merchantCharge('other-currency', { currency: 'CAD' }),
    merchantCharge('other-merchant', { merchant: otherMerchant, merchant_id: otherMerchant.id }),
    merchantCharge('wrong-merchant-scope', { merchant: { ...merchant, household_id: 'other' } }),
    merchantCharge('unverified-merchant', { merchant: null }),
    merchantCharge('other-amount', { amount_cents: -1896 }),
  ];
  for (const second of otherScope) assert.deepEqual(activity([first, second]).duplicates, [], second.id);
  assert.deepEqual(activity([first, merchantCharge('revoked', { account: null })]), { kind: 'access-changed' });
});

test('possible duplicates ignore non-charge rows, edits, split families and repeats without a reliable pair', () => {
  const first = charge('first');
  const exclusions = [
    { is_pending: true }, { is_hidden: true }, { deleted_at: date }, { amount_cents: 1895 },
    { transfer_pair_id: 'paired' }, { category: transfer, category_id: transfer.id },
    { category: salary, category_id: salary.id }, { date_overridden: true }, { amount_overridden: true },
    { has_splits: true }, { parent_id: 'missing' },
  ];
  for (const flags of exclusions) assert.deepEqual(activity([first, charge('other', flags)]).duplicates, [], JSON.stringify(flags));
  const parent = charge('legacy-parent');
  const split = charge('split', { parent_id: parent.id });
  assert.deepEqual(activity([first, parent, split]).duplicates, []);
  assert.deepEqual(activity([first, charge('second'), charge('third', { date: '2026-12-20' })]).duplicates, []);
  assert.deepEqual(activity([first, { ...first }]).duplicates, []);
  assert.deepEqual(activity([charge('duplicate-a', { plaid_transaction_id: 'shared' }), charge('duplicate-b', { plaid_transaction_id: 'shared' })]).duplicates, []);
  assert.deepEqual(activity([charge('authorized-a', { authorized_date: '2026-12-18' }), charge('authorized-b', { authorized_date: '2026-12-19' })]).duplicates, []);
});

function plan(id, anchor_date, options = {}) {
  return { id, household_id: householdId, user_id: userId, account_id: null, name: id, anchor_date, amount_cents: 100,
    currency, cadence: 'once', state: 'tracked', review_renewal: false, source_payment_id: null, evidence_ids: [], ...options };
}

test('the owner can select an unlinked bill currency with a different account currency or no accounts', () => {
  const upcoming = '2026-12-22';
  const local = plan('local charge', upcoming, { currency: 'USD', amount_cents: 1500 });
  const foreign = plan('foreign charge', upcoming, { currency: 'CAD', amount_cents: 2700 });
  const billScope = {
    userId, householdId,
    plans: [local, foreign,
      plan('hidden', upcoming, { currency: 'EUR', state: 'hidden' }),
      plan('other household', upcoming, { currency: 'GBP', household_id: 'other' }),
      plan('other user', upcoming, { currency: 'JPY', user_id: 'partner' }),
      plan('unavailable account', upcoming, { currency: 'CHF', account_id: 'missing' })],
  };
  for (const accounts of [[account], []]) {
    const chosen = reviewCurrency(accounts, 'CAD', 'USD', billScope);
    assert.deepEqual(chosen, { options: ['CAD', 'USD'], chosen: 'CAD', fallback: false });
    const model = weeklyBills({ ...billScope, accounts, dates, currency: chosen.chosen, overrides: [], detected: [], ledger: [] });
    assert.equal(model.trackedCents, 2700);
    assert.deepEqual(model.events.map(({ bill, date }) => [bill.id, date]), [[foreign.id, upcoming]]);
  }
  assert.equal(reviewCurrency([], null, 'USD', { ...billScope, plans: [foreign] }).chosen, 'CAD');
  assert.equal(reviewCurrency([account], null, 'CAD', billScope).chosen, 'USD');
});

test('bill review shares paid, skipped, cancellation and date-move semantics with Bills and excludes unreadable plans', () => {
  const model = weeklyBills({ dates, userId, householdId, accounts: [account, partner], currency,
    plans: [plan('today', date), plan('last-date', '2026-12-27'), plan('outside', '2026-12-28'),
      plan('paid', '2026-12-22'), plan('skipped', '2026-12-23'), plan('canceled', '2026-12-24', { cancellation_effective_date: '2026-12-24' }),
      plan('moved', '2026-12-24'), plan('matched', '2026-12-22', { name: 'Utility', account_id: 'checking', amount_cents: 500 }),
      plan('partner-private', '2026-12-25', { user_id: 'partner' }), plan('removed-account', '2026-12-25', { account_id: 'removed' }),
      plan('other-currency', '2026-12-25', { currency: 'CAD' }), plan('hidden', '2026-12-25', { state: 'hidden' })],
    overrides: [
      { bill_id: 'paid', nominal_date: '2026-12-22', status: 'paid', moved_date: null },
      { bill_id: 'skipped', nominal_date: '2026-12-23', status: 'skipped', moved_date: null },
      { bill_id: 'moved', nominal_date: '2026-12-24', status: 'expected', moved_date: '2026-12-26' },
    ],
    detected: [{ id: 'estimated', name: 'Subscription', accountId: 'checking', currency, cadence: 'once', nextDate: '2026-12-25', payments: [], estimatedAmountCents: 325 }],
    ledger: [{ id: 'payment', date, accountId: 'checking', currency: 'uSd', normalizedName: 'utility', payee: 'utility', amountCents: 500 }],
  });
  assert.ok(model);
  assert.deepEqual(model.events.map(({ bill, date }) => [bill.id, date]), [
    ['today', date], ['estimated', '2026-12-25'], ['moved', '2026-12-26'], ['last-date', '2026-12-27'],
  ]);
  assert.deepEqual([model.trackedCents, model.estimatedCents], [300, 325]);
});

test('a plausible subscription payment stays separate from tracked due in the selected currency', () => {
  const upcoming = '2026-12-23';
  const subscription = plan('video', upcoming, { account_id: 'checking', classification: 'subscription',
    cadence: 'monthly', amount_cents: 1500 });
  const model = weeklyBills({ dates, userId, householdId, accounts: [account, partner], currency,
    plans: [subscription, plan('internet', upcoming, { amount_cents: 4999 }),
      plan('other-currency', upcoming, { currency: 'CAD', amount_cents: 7000 })],
    overrides: [], detected: [], ledger: [{ id: 'possible', date, accountId: 'checking', currency,
      normalizedName: 'video', payee: 'video', amountCents: 2000 }],
  });
  assert.deepEqual([model.trackedCents, model.possibleCents, model.estimatedCents], [4999, 1500, 0]);
  const possible = model.events.find(({ bill }) => bill.id === subscription.id);
  assert.equal(possible.hasPossibleMatch, true);
  assert.equal(possible.date, upcoming);
  assert.equal(possible.possiblePayments[0].id, 'possible');
});

test('weekly bills does not add a second estimate for a tracked unlinked occurrence', () => {
  const upcoming = '2026-12-23';
  const scheduled = plan('Internet', upcoming, { classification: 'subscription', cadence: 'monthly', amount_cents: 5000 });
  const detected = [{ id: 'estimate', name: 'Internet', accountId: 'checking', currency,
    cadence: 'monthly', nextDate: upcoming, payments: [], estimatedAmountCents: 5000 }];
  const model = weeklyBills({
    dates, userId, householdId, accounts: [account], currency, plans: [scheduled], detected, overrides: [], ledger: [],
  });
  assert.deepEqual([model.trackedCents, model.estimatedCents], [5000, 0]);
  const skipped = weeklyBills({
    dates, userId, householdId, accounts: [account], currency, plans: [scheduled], detected, ledger: [],
    overrides: [{ bill_id: scheduled.id, nominal_date: upcoming, status: 'skipped' }],
  });
  assert.deepEqual(skipped.events, []);
});

test('an unsupported upcoming bill amount does not turn into an understated total', () => {
  const model = weeklyBills({ dates, userId, householdId, accounts: [account], currency,
    plans: [plan('regular', date), plan('out-of-range', date, { amount_cents: Number.MAX_SAFE_INTEGER + 1 })],
    overrides: [], detected: [], ledger: [],
  });
  assert.equal(model, null);
});
