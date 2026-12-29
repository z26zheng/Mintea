import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';
import { buildRecurringWorkspace, collectBillPayments } from '../packages/core/src/domain/recurring.ts';
import { forecastCashAccountKey, forecastCashDrafts, forecastLimitations, forecastOverdueBills, forecastScope, pooledForecastCurrencies,
  readPooledCashDraft, retainForecastCashDrafts, reviewCashBalance } from '../apps/mintea/components/planning/forecastScope.ts';
import { accountAccessFingerprint } from '../apps/mintea/lib/accountAccess.ts';

const forecastUrl = new URL('../packages/core/src/domain/cashForecast.ts', import.meta.url).href;
const forecastAdapterUrl = new URL('../packages/core/src/db/cashForecast.ts', import.meta.url).href;
const forecastStubs = {
  './accounts': 'export const fetchAccounts = () => []; export const fetchPlaidItems = () => [];',
  './client': 'export const unwrap = (result) => result.data;',
};
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (context.parentURL === forecastAdapterUrl) {
    const stub = forecastStubs[specifier];
    if (stub) return { url: `data:text/javascript,${encodeURIComponent(stub)}`, shortCircuit: true };
    if (specifier.startsWith('../domain/')) return nextResolve(specifier + '.ts', context);
  }
  return nextResolve(context.parentURL === forecastUrl && specifier === './planning' ? './planning.ts' : specifier, context);
} });
const {
  collectForecastBills,
  compareForecastPurchase,
  enteredPaycheckIssue,
  forecastPaycheckChangeIssue,
  estimateEverydayOutflow,
  forecastPaychecks,
  forecastPaychecksWithEntry,
  forecastAvailableCash,
  isRecentCashObservation,
  partialStatementCandidates,
  projectDailyCash,
  reviewPartialStatementPayments,
  reviewForecastPaychecks,
  reviewMissedPaychecks,
  shiftForecastDate,
  summarizeBeforePayday,
  summarizeForecastShortfall,
} = await import(forecastUrl);
const { observedCashActivity } = await import(forecastAdapterUrl);
hooks.deregister();

test('pooled cash defaults to an account currency while keeping profile and explicit choices available', () => {
  const cad = { id: 'cad-cash', currency: 'CAD' };
  const usd = { id: 'usd-cash', currency: 'USD' };
  const eur = { id: 'eur-cash', currency: 'EUR' };
  const initial = pooledForecastCurrencies('USD', [cad], ['EUR']);
  assert.deepEqual(initial, { selection: 'CAD', options: ['CAD', 'EUR', 'USD'] });
  assert.deepEqual(forecastScope([cad], null, initial.selection).scopedAccounts, [cad]);
  assert.deepEqual(pooledForecastCurrencies('USD', [], ['EUR']), { selection: 'USD', options: ['EUR', 'USD'] });
  assert.deepEqual(pooledForecastCurrencies('USD', [cad, usd], []), { selection: 'USD', options: ['CAD', 'USD'] });
  assert.deepEqual(pooledForecastCurrencies('USD', [eur, cad], [], 'EUR'), { selection: 'EUR', options: ['CAD', 'EUR', 'USD'] });
  assert.deepEqual(pooledForecastCurrencies('USD', [cad], [], 'USD'), { selection: 'USD', options: ['CAD', 'USD'] });
  assert.deepEqual(pooledForecastCurrencies('USD', [cad], [], 'EUR'), { selection: 'EUR', options: ['CAD', 'EUR', 'USD'] });
  assert.equal(forecastScope([cad, usd], cad.id, 'USD').currency, 'CAD');
});

test('everyday spending excludes an income correction on a bank split', () => {
  const scope = { householdId: 'home', accountIds: new Set(['cash']), currency: 'USD' };
  const incomeGroup = { id: 'income', type: 'income' };
  const category = { id: 'salary', name: 'Salary', group_id: incomeGroup.id };
  const entry = (id, date, amount_cents, fields = {}) => ({
    id, date, amount_cents, description: id, household_id: 'home', account_id: 'cash', currency: 'USD',
    category_id: null, category: null, parent_id: null, has_splits: false, is_pending: false,
    is_hidden: false, deleted_at: null, transfer_pair_id: null, ...fields,
  });
  const ledger = [
    entry('groceries', '2026-10-23', -6000),
    entry('fuel', '2026-11-16', -6000),
    entry('books', '2026-12-16', -6000),
    entry('payroll', '2026-12-16', 48000, { category, category_id: category.id, has_splits: true }),
    entry('first-payroll-part', '2026-12-16', 30000, { category, category_id: category.id, parent_id: 'payroll' }),
    entry('second-payroll-part', '2026-12-16', 30000, { category, category_id: category.id, parent_id: 'payroll' }),
    entry('bank-adjustment', '2026-12-16', -12000, { parent_id: 'payroll', plaid_split_adjustment: true }),
  ];
  const activity = observedCashActivity({ transactions: ledger, categories: [category], groups: [incomeGroup], truncated: false }, scope);
  assert.equal(estimateEverydayOutflow(activity, new Set(), '2026-12-22'), 300);
  const correction = activity.find(({ id }) => id === 'bank-adjustment');
  assert.equal(correction.income, true);
  assert.equal(correction.paycheck, false);
});

test('a paid bill allocated across categories stays out of the payday forecast and the everyday average', () => {
  const today = '2026-12-22';
  const end = '2027-01-20';
  const currency = 'USD';
  const accounts = [{ id: 'cash', name: 'Checking' }];
  const cashIds = new Set(['cash']);
  const reference = { accounts, categories: [], groups: [], merchants: [] };
  const plan = { id: 'utility', name: 'Fiber & Energy', account_id: 'cash', currency, amount_cents: 14000,
    cadence: 'monthly', anchor_date: '2026-12-23', state: 'tracked', evidence_ids: [] };
  const debit = { id: 'paid', description: plan.name, date: '2026-12-21', account_id: 'cash', household_id: 'home',
    currency, amount_cents: -14000, category_id: null, parent_id: null, has_splits: true, transfer_pair_id: null,
    is_hidden: false, is_pending: false, deleted_at: null };
  const transactions = [
    debit, { ...debit, id: 'utilities', parent_id: debit.id, has_splits: false, amount_cents: -8500 },
    { ...debit, id: 'internet', parent_id: debit.id, has_splits: false, amount_cents: -5500 },
    ...['2026-10-23', '2026-11-16', '2026-12-16'].map((date) => ({
      ...debit, id: date, date, has_splits: false, description: 'Books', amount_cents: -6000,
    })),
  ];
  const ledger = collectBillPayments(transactions, reference, today);
  const activity = observedCashActivity({ ...reference, transactions, truncated: false },
    { householdId: 'home', accountIds: cashIds, currency });
  const paycheck = forecastPaychecksWithEntry([], { date: '2026-12-28', amountCents: 120000 },
    { today, end, currency, accountIds: cashIds, activity });
  for (const reject of [false, true]) {
    const overrides = reject ? [{ bill_id: plan.id, nominal_date: plan.anchor_date,
      status: 'expected', ignored_payment_ids: [debit.id] }] : [];
    const workspace = buildRecurringWorkspace({ accounts, detected: [], ledger, plans: [plan], overrides, today });
    const scheduled = collectForecastBills({ ...workspace, detected: [], currency, today, end, cashIds,
      detectedCashIds: cashIds, includeDetected: true });
    const projection = projectDailyCash({ today, horizon: 30, startingCents: 10000, everydayCents: 0,
      events: [...scheduled.events, ...paycheck] });
    const before = summarizeBeforePayday(projection.days);
    assert.equal(before.lowest.balanceCents, reject ? -4000 : 10000);
    assert.equal(before.firstShortfall?.date ?? null, reject ? plan.anchor_date : null);
    assert.equal(estimateEverydayOutflow(activity, scheduled.coveredPayments, today), reject ? 533 : 300);
  }
});

test('a categorized CAD refund cannot replace a paycheck in Cash Flow', () => {
  const scope = { today: '2026-12-30', end: '2027-01-30', householdId: 'home', accountIds: new Set(['cash']), currency: 'CAD' };
  const group = { id: 'expenses', type: 'expense' };
  const category = { id: 'business-expenses', name: 'Business expenses', group_id: group.id };
  const entry = { date: '2026-12-31', amountCents: 100_001 };
  const refund = {
    id: 'expense-credit', date: scope.today, amount_cents: entry.amountCents, description: 'Acme Payroll',
    household_id: scope.householdId, account_id: 'cash', currency: 'CAD', category_id: category.id, category,
    is_pending: false, is_hidden: false, deleted_at: null, parent_id: null, has_splits: false, transfer_pair_id: null,
  };
  const report = (transactions) => observedCashActivity({ transactions, categories: [category], groups: [group], truncated: false }, scope);
  const activity = report([refund, { ...refund, id: 'different-currency', currency: 'USD', category: null, category_id: null },
    { ...refund, id: 'pending-deposit', is_pending: true, category: null, category_id: null }]);
  assert.deepEqual(activity.map(({ id }) => id), ['expense-credit']);
  assert.equal(enteredPaycheckIssue(entry, { ...scope, activity }), null);
  assert.equal(forecastPaychecksWithEntry([], entry, { ...scope, activity })[0]?.amountCents, entry.amountCents);

  const history = ['2026-09-30', '2026-10-31', '2026-11-30'].map((date) => payroll(date, { currency: 'CAD' }));
  const dates = (rows) => forecastPaychecks([...history, ...rows], scope.today, scope.end).map(({ date }) => date);
  assert.deepEqual(dates(activity), [entry.date]);
  assert.deepEqual(reviewMissedPaychecks([...history, ...activity], '2027-01-05', scope.accountIds).map(({ date }) => date), [entry.date]);

  const unknown = report([{ ...refund, category_id: null, category: null }]);
  assert.equal(enteredPaycheckIssue(entry, { ...scope, activity: unknown }), 'posted');
  assert.deepEqual(dates(unknown), []);
  assert.deepEqual(reviewMissedPaychecks([...history, ...unknown], '2027-01-05', scope.accountIds), []);
});

test('hiding a cash account invalidates its previous pooled opening balance before comparing a purchase', () => {
  const date = '2026-12-21';
  const reader = { household_id: 'home', owner_user_id: 'reader', visibility: 'private' };
  const checking = { ...reader, id: 'checking', currency: 'USD', cents: 50000, is_hidden: false };
  const savings = { ...checking, id: 'savings' };
  const hidden = { ...savings, is_hidden: true };
  const members = [{ household_id: 'home', user_id: 'reader', role: 'owner' }];
  assert.equal(accountAccessFingerprint('reader', members, [checking, savings]),
    accountAccessFingerprint('reader', members, [checking, hidden]));

  const pooled = (accounts) => forecastScope(accounts.filter(({ is_hidden }) => !is_hidden), null, 'USD').scopedAccounts;
  const before = pooled([checking, savings]);
  const after = pooled([checking, hidden]);
  const drafts = { ...forecastCashDrafts(date), pooled: {
    USD: { accountKey: forecastCashAccountKey(before), value: '1000.00' },
  }, accounts: { checking: { currency: 'USD', value: '500.00' } } };
  assert.equal(readPooledCashDraft(drafts.pooled, 'USD', forecastCashAccountKey([savings, checking])), '1000.00');
  const entered = readPooledCashDraft(drafts.pooled, 'USD', forecastCashAccountKey(after));
  assert.equal(entered, '', 'a render with changed accounts must reject the old amount before effects run');
  const startingCents = entered ? Number(entered) * 100 : after.reduce((sum, { cents }) => sum + cents, 0);
  const forecast = projectDailyCash({ today: date, horizon: 30, startingCents, everydayCents: 0, events: [] });
  const purchase = compareForecastPurchase(forecast.days, { date, amountCents: 75000, minimumCents: 10000 });
  assert.deepEqual(purchase.after.lowest, { date, balanceCents: -25000, marginCents: -35000 });

  const retained = retainForecastCashDrafts(drafts, after);
  assert.equal(readPooledCashDraft(retained.pooled, 'USD', forecastCashAccountKey(before)), '', 'unhiding does not restore stale cash');
  assert.deepEqual(retained.accounts, drafts.accounts);
  assert.equal(retained.expired, true);
});

test('one or more newly posted partial card transfers prompt review without reducing the planned payment', () => {
  const today = '2026-12-21';
  const due = '2026-12-26';
  const statement = { id: 'statement', household_id: 'home', currency: 'USD', state: 'tracked',
    account_id: 'cash', card_account_id: 'card', statement_date: '2026-12-01', updated_at: '2026-12-10T00:00:00Z' };
  const bill = { id: statement.id, name: 'Card statement', accountId: 'cash', currency: 'USD', plan: statement, payments: [] };
  const event = { bill, status: 'expected', date: due, nominalDate: due, amountCents: 50000 };
  const debit = { id: 'debit', household_id: 'home', account_id: 'cash', date: '2026-12-18',
    amount_cents: -22000, currency: 'USD', created_at: '2026-12-18T09:00:00Z', transfer_pair_id: 'credit',
    is_pending: false, is_hidden: false, has_splits: false, parent_id: null, deleted_at: null };
  const credit = { ...debit, id: 'credit', account_id: 'card', amount_cents: 22000, transfer_pair_id: debit.id };
  const otherDebit = { ...debit, id: 'debit-2', transfer_pair_id: 'credit-2', amount_cents: -28000 };
  const otherCredit = { ...credit, id: 'credit-2', transfer_pair_id: otherDebit.id, amount_cents: 28000 };
  const candidates = partialStatementCandidates([event], [debit, otherDebit], today, due);
  assert.deepEqual(reviewPartialStatementPayments(candidates, [credit, otherCredit], today), [event]);
  const cashIds = new Set(['cash']);
  assert.equal(collectForecastBills({ events: [event], tracked: [bill], detected: [], cashIds, detectedCashIds: cashIds,
    currency: 'USD', today, end: due, includeDetected: false }).events[0].amountCents, -50000);

  for (const row of [
    { ...debit, is_pending: true }, { ...debit, is_hidden: true }, { ...debit, has_splits: true },
    { ...debit, transfer_pair_id: null }, { ...debit, amount_cents: -50000 }, { ...debit, date: '2026-11-30' },
    { ...debit, date: '2026-12-22' }, { ...debit, created_at: '2026-12-09T00:00:00Z' },
  ]) assert.deepEqual(partialStatementCandidates([event], [row], today, due), []);

  const one = partialStatementCandidates([event], [debit], today, due);
  for (const row of [
    { ...credit, account_id: 'other-card' }, { ...credit, currency: 'CAD' }, { ...credit, is_pending: true },
    { ...credit, transfer_pair_id: 'different-debit' }, { ...credit, amount_cents: 21999 }, { ...credit, date: '2026-12-22' },
  ]) assert.deepEqual(reviewPartialStatementPayments(one, [row], today), []);
  const reviewedEvent = { ...event, status: 'paid', paymentId: debit.id };
  assert.deepEqual(partialStatementCandidates([reviewedEvent], [debit], today, due), []);
  assert.deepEqual(partialStatementCandidates([event, reviewedEvent], [debit], today, due), []);
  assert.deepEqual(partialStatementCandidates([event], [debit], today, '2026-12-25'), []);

  const competing = { ...event, bill: { ...bill, id: 'other-statement', plan: { ...statement, id: 'other-statement' } } };
  const overlap = partialStatementCandidates([event, competing], [debit], today, due);
  assert.deepEqual(reviewPartialStatementPayments(overlap, [credit], today), []);
});

function payroll(date, fields = {}) {
  return {
    id: date, accountId: 'cash', currency: 'USD', date, amountCents: 100_001,
    payee: 'Acme Payroll', income: true, expenseCredit: false, paycheck: true, ...fields,
  };
}

test('biweekly pay preserves 14-day periods through a three-paycheck month', () => {
  const deposits = ['2025-11-07', '2025-11-21', '2025-12-05', '2025-12-19'].map((date, index) =>
    payroll(date, { payee: `Acme Payroll ${12031 + index}`, amountCents: index === 1 ? 101_001 : 100_001 }));
  const projected = forecastPaychecks(deposits, '2025-12-20', '2026-02-01');
  assert.deepEqual(projected.map(({ date, amountCents }) => [date, amountCents]), [
    ['2026-01-02', 100_001], ['2026-01-16', 100_001], ['2026-01-30', 100_001],
  ]);
  assert.deepEqual(projected[0].paycheckEvidence.map(({ id }) => id), deposits.map(({ id }) => id).reverse());
});

test('monthly payroll preserves end-of-month timing and excludes the posted payday', () => {
  const deposits = ['2026-05-31', '2026-06-30', '2026-07-31'].map((date) => payroll(date));
  assert.deepEqual(forecastPaychecks(deposits, '2026-07-31', '2026-09-30').map(({ date }) => date), [
    '2026-08-31', '2026-09-30',
  ]);
});

test('monthly payroll keeps a fixed 30th when two observed dates are month ends', () => {
  const deposits = ['2026-04-30', '2026-05-30', '2026-06-30'].map((date) => payroll(date));
  assert.deepEqual(forecastPaychecks(deposits, '2026-07-01', '2026-08-31').map(({ date }) => date),
    ['2026-07-30', '2026-08-30']);
});

test('twice-monthly deposits across February cannot create an early payday without biweekly evidence', () => {
  for (const year of ['2024', '2025']) {
    const dates = ['02-01', '02-15', '03-01', '03-15'].map((date) => `${year}-${date}`);
    const deposits = dates.map((date) => payroll(date));
    const today = `${year}-03-16`;
    const end = `${year}-04-14`;
    assert.deepEqual(forecastPaychecks(deposits, today, end), []);
    const februaryEnd = year === '2024' ? '02-29' : '02-28';
    const monthEndDeposits = ['01-31', '02-15', februaryEnd, '03-15'].map((date) => payroll(`${year}-${date}`));
    assert.deepEqual(forecastPaychecks(monthEndDeposits, today, end), []);

    // In a 28-day February, the same four days can also be genuine biweekly
    // deposits. Prior evidence that falls off the two dates distinguishes them.
    if (year === '2025') {
      const verified = forecastPaychecks([payroll('2025-01-18'), ...deposits], today, end);
      assert.deepEqual(verified.map(({ date }) => date), ['2025-03-29', '2025-04-12']);
      assert.equal(verified[0].paycheckEvidence.at(-1).date, '2025-01-18');
    }
  }
});

test('an actual same-account payroll deposit with a changed category replaces its projected date only', () => {
  const deposits = ['2026-05-31', '2026-06-30', '2026-07-31'].map((date) => payroll(date));
  const early = payroll('2026-08-29', { paycheck: false, income: false });
  const forecast = (activity) => forecastPaychecks([...deposits, activity], '2026-08-30', '2026-09-30').map(({ date }) => date);
  assert.deepEqual(forecast(early), ['2026-09-30']);
  assert.deepEqual(forecast({ ...early, accountId: 'other' }), ['2026-08-31', '2026-09-30']);
  assert.deepEqual(forecast({ ...early, currency: 'CAD' }), ['2026-08-31', '2026-09-30']);
  assert.deepEqual(forecast({ ...early, pending: true }), ['2026-08-31', '2026-09-30']);
  assert.deepEqual(forecast({ ...early, payee: 'Gift' }), ['2026-08-31', '2026-09-30']);
});

test('one early biweekly deposit does not move all future paydays to the earlier weekday', () => {
  const deposits = ['2026-09-04', '2026-09-18', '2026-10-02', '2026-10-15'].map((date) => payroll(date));
  assert.deepEqual(forecastPaychecks(deposits, '2026-10-16', '2026-11-16').map(({ date }) => date),
    ['2026-10-30', '2026-11-13']);
});

test('an uncategorized payday only extends a payroll pattern across corroborated cycles', () => {
  const categorized = ['2026-10-02', '2026-10-16', '2026-10-30', '2026-11-13'].map((date) => payroll(date));
  const first = payroll('2026-11-25', { paycheck: false, income: false });
  const second = payroll('2026-12-10', { paycheck: false, income: false });
  const forecast = (history) => forecastPaychecks(history, '2026-12-12', '2027-01-10').map(({ date }) => date);
  assert.deepEqual(forecast([...categorized, first]), []);
  assert.deepEqual(forecast([...categorized, first, { ...second, pending: true }]), []);
  assert.deepEqual(forecast([...categorized, first, second]), ['2026-12-25', '2027-01-08']);
});

test('insufficient, missed, irregular, mixed-currency and ambiguous deposits produce no paycheck', () => {
  const dates = ['2026-05-01', '2026-05-15', '2026-05-29', '2026-06-12'];
  const forecast = (deposits, today = '2026-06-12') => forecastPaychecks(deposits, today, '2026-08-12');
  const correct = dates.map((date) => payroll(date));
  assert.deepEqual(forecast(correct.slice(1)), []);
  assert.deepEqual(forecast(correct, '2026-06-27'), []);
  assert.deepEqual(forecast(correct.map((row, index) => ({ ...row, currency: index % 2 ? 'CAD' : 'USD' }))), []);
  assert.deepEqual(forecast(correct.map((row, index) => ({ ...row, paycheck: index < 3 }))), []);
  assert.deepEqual(forecast(correct.map((row, index) => ({ ...row, amountCents: index < 2 ? 80_000 : 120_000 }))), []);
  assert.deepEqual(forecast([...correct, payroll('2026-06-12', { id: 'other-deposit' })]), []);
});

test('payments without an identifiable payer cannot corroborate each other across weeks', () => {
  const dates = ['2026-09-25', '2026-10-02', '2026-10-09', '2026-10-16'];
  const unidentified = dates.map((date, index) => payroll(date, { payee: ['110021', '664012', ' ', '561019'][index] }));
  assert.deepEqual(forecastPaychecks(unidentified, '2026-10-17', '2026-11-07'), []);
  assert.deepEqual(reviewMissedPaychecks(unidentified, '2026-10-27', new Set(['cash'])), []);
  const identified = dates.map((date, index) => payroll(date, { payee: `Acme Payroll ${110021 + index}` }));
  assert.equal(forecastPaychecks(identified, '2026-10-17', '2026-11-07')[0]?.date, '2026-10-23');
  assert.equal(reviewMissedPaychecks(identified, '2026-10-27', new Set(['cash']))[0]?.date, '2026-10-23');
});

test('missed-paycheck review uses recent visible payroll evidence and preserves month end', () => {
  const deposits = ['2026-10-31', '2026-11-30', '2026-12-31'].map((date) => payroll(date, { currency: 'CAD' }));
  const visible = new Set(['cash']);
  assert.deepEqual(reviewMissedPaychecks(deposits, '2027-02-03', visible), []);
  assert.deepEqual(reviewMissedPaychecks(deposits, '2027-02-05', new Set()), []);
  assert.deepEqual(reviewMissedPaychecks(deposits, '2027-02-11', visible), []);
  assert.deepEqual(reviewMissedPaychecks(deposits, '2027-02-05', visible).map(({ date, currency, evidence }) =>
    [date, currency, evidence.map(({ date }) => date)]), [
    ['2027-01-31', 'CAD', ['2026-12-31', '2026-11-30', '2026-10-31']],
  ]);
  const delayed = payroll('2027-02-04', { currency: 'CAD', pending: true });
  assert.deepEqual(reviewMissedPaychecks([...deposits, delayed], '2027-02-05', visible), []);
  assert.deepEqual(reviewMissedPaychecks([...deposits, { ...delayed, pending: false, paycheck: false }],
    '2027-02-05', visible), []);
  assert.equal(reviewMissedPaychecks([...deposits, { ...delayed, currency: 'USD' }], '2027-02-05', visible).length, 1);
  assert.equal(reviewMissedPaychecks([...deposits, { ...delayed, accountId: 'private' }], '2027-02-05', visible).length, 1);
});

test('missed-paycheck review separates two established employers with overlapping paydays', () => {
  const dates = ['2026-10-31', '2026-11-30', '2026-12-31'];
  const due = '2027-01-31';
  const acme = (date) => payroll(date, { id: `acme:${date}` });
  const beacon = (date, fields = {}) => payroll(date, { id: `beacon:${date}`, payee: 'Beacon Payroll', ...fields });
  const review = (history) => reviewMissedPaychecks(history, '2027-02-05', new Set(['cash']));
  const names = (history) => review(history).map(({ name }) => name);

  for (const amountCents of [100_001, 220_000]) {
    const history = [...dates.map(acme), ...dates.map((date) => beacon(date, { amountCents }))];
    const missing = review(history);
    assert.deepEqual(missing.map(({ name, date }) => [name, date]), [['Acme Payroll', due], ['Beacon Payroll', due]]);
    assert.equal(new Set(missing.flatMap(({ evidence }) => evidence.map(({ id }) => id))).size, 6);
    const posted = beacon(due, { amountCents });
    assert.deepEqual(names([...history, posted]), ['Acme Payroll']);
    assert.deepEqual(names([...history, posted, { ...posted }]), ['Acme Payroll']);
    assert.deepEqual(names([...history, { ...posted, pending: true }]), []);
  }
  const separateDates = ['2026-11-05', '2026-12-05', '2027-01-05', '2027-02-05'];
  assert.deepEqual(names([...dates.map(acme), ...separateDates.map((date) => beacon(date))]), ['Acme Payroll']);
});

test('missed-paycheck review does not attribute generic or unverified deposits to another employer', () => {
  const dates = ['2026-10-31', '2026-11-30', '2026-12-31'];
  const history = dates.map((date) => payroll(date, { id: `acme:${date}` }));
  const due = '2027-01-31';
  const review = (rows) => reviewMissedPaychecks(rows, '2027-02-05', new Set(['cash']));
  const unknown = payroll(due, { amountCents: 100_001, payee: '', paycheck: false, income: false });
  for (const credit of [
    unknown, { ...unknown, pending: true }, { ...unknown, payee: '99912345', paycheck: true, income: true },
    { ...unknown, payee: 'New Employer', paycheck: true, income: true },
  ]) assert.deepEqual(review([...history, credit]), []);
  for (const credit of [
    { ...unknown, amountCents: 150_000 }, { ...unknown, date: '2027-01-28' }, { ...unknown, date: '2027-02-06' },
    { ...unknown, currency: 'CAD' }, { ...unknown, accountId: 'private' },
  ]) assert.deepEqual(review([...history, credit]).map(({ date }) => date), [due]);

  const generic = [...dates, due].map((date) => payroll(date, { id: `generic:${date}`, payee: 'ACH Direct Deposit 1234' }));
  assert.deepEqual(review([...history, ...generic]), []);
  const beacon = dates.map((date) => payroll(date, { id: `beacon:${date}`, payee: 'Beacon Payroll' }));
  assert.deepEqual(review([...history, ...beacon, { ...unknown, payee: 'Beacon Payroll' }]), []);
});

const today = '2026-12-21';
const end = '2027-03-20';
const plan = {
  id: 'manual',
  account_id: null,
  name: 'Internet',
  amount_cents: 5000,
  currency: 'USD',
  cadence: 'monthly',
  anchor_date: '2026-12-25',
  state: 'tracked',
  source_payment_id: null,
  evidence_ids: [],
};
const suggestion = {
  id: 'detected',
  accountId: 'cash',
  name: 'Internet',
  payments: [{ id: 'internet-november', date: '2026-11-25', amountCents: 5000 }],
  estimatedAmountCents: 5000,
  currency: 'USD',
  cadence: 'monthly',
  nextDate: '2026-12-25',
};
const overridden = (nominal, status, moved_date = null) => ({
  bill_id: plan.id, nominal_date: nominal, status, moved_date,
});
function setupBills({
  plans = [plan], detected = [suggestion], overrides = [],
  cashIds = new Set(['cash']), detectedCashIds = cashIds, includeDetected = true, account, through = end,
} = {}) {
  const visibleIds = new Set([...cashIds, ...plans.flatMap(({ account_id }) => account_id ? [account_id] : [])]);
  const accounts = [...visibleIds].map((id) => ({ id, name: id }));
  const workspace = buildRecurringWorkspace({ detected, plans, overrides, ledger: [], accounts, today });
  return collectForecastBills({
    events: workspace.events, tracked: [...workspace.tracked, ...workspace.hidden], detected, currency: 'USD',
    overdueEstimates: workspace.overdueEstimates,
    cashIds, detectedCashIds, today, end: through, includeDetected, replacedEstimates: workspace.replacedEstimates, account,
  });
}

test('manual bill takes precedence over a detected stream and follows moved, paid and skipped occurrences', () => {
  const result = setupBills({ overrides: [
    overridden('2026-12-25', 'expected', '2026-12-30'),
    overridden('2027-01-25', 'paid'),
    overridden('2027-02-25', 'skipped'),
  ] });
  assert.deepEqual(result.events, [{
    id: 'bill:manual:2026-12-25', date: '2026-12-30', name: 'Internet',
    amountCents: -5000, kind: 'tracked-bill',
    billOccurrence: { billId: 'manual', date: '2026-12-30', nominalDate: '2026-12-25' },
  }]);
  assert.deepEqual([...result.coveredPayments], ['internet-november']);
});

test('a moved subscription keeps the cents due on its original date after a price decrease', () => {
  const subscription = {
    ...plan, account_id: 'cash', classification: 'subscription', anchor_date: '2026-11-30',
    amount_cents: 1001, subscription_price_history: [{ before: '2026-12-01', amount_cents: 1501 }],
  };
  const scheduled = setupBills({
    plans: [subscription], detected: [], through: '2027-01-19',
    overrides: [overridden('2026-11-30', 'expected', '2026-12-31')],
  });
  assert.deepEqual(scheduled.events.map(({ date, amountCents }) => [date, amountCents]), [
    ['2026-12-30', -1001], ['2026-12-31', -1501],
  ]);
  const forecast = projectDailyCash({ today, horizon: 30, startingCents: 3000, everydayCents: 0, events: scheduled.events });
  const purchase = compareForecastPurchase(forecast.days, { date: today, amountCents: 600, minimumCents: 0 });
  assert.equal(purchase.roomOnDateCents, 498);
  assert.equal(purchase.after.firstBelow.date, '2026-12-31');
  assert.equal(purchase.after.firstBelow.balanceCents, -102);
});

test('a refund never settles a rescheduled leap-day bill, and a posted debit settles it once', () => {
  const subscription = {
    ...plan, account_id: 'cash', classification: 'subscription', anchor_date: '2028-02-29', month_anchor_day: 31,
    amount_cents: 1001, subscription_price_history: [{ before: '2028-03-01', amount_cents: 1501 }],
  };
  const today = '2028-03-02';
  const overrides = [overridden('2028-02-29', 'expected', '2028-03-01')];
  const accounts = [{ id: 'cash', name: 'Checking' }];
  const payment = { id: 'posted', account_id: 'cash', date: '2028-03-01', amount_cents: -1501,
    currency: 'USD', description: 'Internet', original_description: 'Internet', is_pending: false, is_hidden: false };
  const refund = { ...payment, id: 'refund', amount_cents: 1501 };
  function build(rows) {
    const ledger = collectBillPayments(rows, { accounts, categories: [], groups: [], merchants: [] }, today);
    return buildRecurringWorkspace({ plans: [subscription], detected: [], ledger, overrides, accounts, today });
  }
  const refundOnly = build([refund, { ...payment, is_pending: true }]);
  assert.deepEqual(refundOnly.overdue.map(({ nominalDate, date, amountCents }) => [nominalDate, date, amountCents]),
    [['2028-02-29', '2028-03-01', 1501]]);
  const settled = build([refund, payment]);
  assert.deepEqual(settled.overdue, []);
  assert.deepEqual(settled.events.filter(({ paymentId }) => paymentId)
    .map(({ nominalDate, date, amountCents }) => [nominalDate, date, amountCents]), [
    ['2028-02-29', '2028-03-01', 1501],
  ]);
  assert.deepEqual(settled.upcoming.map(({ date, amountCents }) => [date, amountCents]), [['2028-03-31', 1001]]);
});

test('a one-time manual bill replaces only the matching suggested occurrence', () => {
  const result = setupBills({ plans: [{ ...plan, cadence: 'once' }] });
  assert.deepEqual(result.events.map(({ kind, date }) => [kind, date]), [
    ['tracked-bill', '2026-12-25'], ['estimated-bill', '2027-01-25'], ['estimated-bill', '2027-02-25'],
  ]);
});

test('hidden manual schedules stay out of forecasts without erasing past spending history', () => {
  const result = setupBills({ plans: [{ ...plan, state: 'hidden' }] });
  assert.deepEqual(result.events, []);
  assert.deepEqual([...result.coveredPayments], []);
});

test('distinct linked bill streams with the same name keep both expense dates', () => {
  const first = { ...plan, account_id: 'cash', amount_cents: 5000 };
  const distinct = { ...suggestion, id: 'second-stream', nextDate: '2026-12-29', estimatedAmountCents: 10000 };
  const result = setupBills({ plans: [first], detected: [distinct] });
  assert.deepEqual(result.events.slice(0, 2).map(({ date, amountCents }) => [date, amountCents]), [
    ['2026-12-25', -5000], ['2026-12-29', -10000],
  ]);
  assert.deepEqual([...result.coveredPayments], ['internet-november']);
  assert.deepEqual([...setupBills({ plans: [first], detected: [distinct], includeDetected: false }).coveredPayments], []);
});

test('a future manual plan only replaces matching dates after that plan starts', () => {
  const result = setupBills({ plans: [{ ...plan, anchor_date: '2027-02-25' }] });
  assert.deepEqual(result.events.map(({ date, kind }) => [date, kind]), [
    ['2026-12-25', 'estimated-bill'], ['2027-01-25', 'estimated-bill'], ['2027-02-25', 'tracked-bill'],
  ]);
});

test('cash forecast follows a saved month-end anchor and stops projecting at cancellation', () => {
  const annualCutoff = '2027-04-30';
  const result = setupBills({ plans: [{ ...plan, anchor_date: '2027-02-28', month_anchor_day: 31,
    classification: 'subscription', cancellation_effective_date: annualCutoff }],
  detected: [], through: '2027-05-01' });
  assert.deepEqual(result.events.map(({ date, kind }) => [date, kind]), [
    ['2027-02-28', 'tracked-bill'], ['2027-03-31', 'tracked-bill'],
  ]);
});

test('an unlinked subscription cancellation keeps the matched estimate out of pooled cash', () => {
  const [before, after] = [null, plan.anchor_date].map((cancellation_effective_date) => setupBills({
    plans: [{ ...plan, classification: 'subscription', cancellation_effective_date }],
  }));
  assert.deepEqual(before.events.map(({ kind }) => kind), ['tracked-bill', 'tracked-bill', 'tracked-bill']);
  assert.deepEqual(after.events, []);
  assert.deepEqual([...after.coveredPayments], ['internet-november']);
});

test('an unlinked manual plan leaves distinct or ambiguous charges visible', () => {
  const distinct = { ...suggestion, id: 'later', nextDate: '2026-12-30' };
  const twoAccounts = { ...suggestion, id: 'another', accountId: 'second-cash' };
  const result = setupBills({
    detected: [suggestion, distinct, twoAccounts], cashIds: new Set(['cash', 'second-cash']),
  });
  const december = result.events.filter(({ date }) => date.startsWith('2026-12'));
  assert.equal(december.length, 4);
});

test('two unlinked manual bills cannot both claim one estimated occurrence', () => {
  const review = setupBills({ plans: [plan, { ...plan, id: 'second-manual' }] });
  assert.deepEqual(review.events.filter(({ date }) => date === '2026-12-25').map(({ kind }) => kind).sort(),
    ['estimated-bill', 'tracked-bill', 'tracked-bill']);
  assert.deepEqual(review.ambiguousBillDates, ['2026-12-25', '2027-01-25', '2027-02-25']);
});

test('cash and currency scope excludes card bills and stale account inference', () => {
  const cardPlan = { ...plan, account_id: 'credit', id: 'card-payment', name: 'Card payment' };
  const foreignPlan = { ...plan, id: 'foreign-bill', currency: 'CAD' };
  const stalePlan = { ...plan, account_id: 'unverified', id: 'known-manual', name: 'Known scheduled bill' };
  const staleSuggestion = { ...suggestion, accountId: 'unverified', id: 'stale-detected', name: 'Unknown' };
  const result = setupBills({
    plans: [cardPlan, foreignPlan, stalePlan], detected: [suggestion, staleSuggestion],
    cashIds: new Set(['cash', 'unverified']), detectedCashIds: new Set(['cash']),
  });
  assert.equal(result.excludedTrackedCount, 1);
  assert.deepEqual(result.unmappedBills, [{
    id: 'card-payment', name: 'Card payment', accountName: 'credit', date: '2026-12-25', amountCents: 5000, reason: 'outside-cash',
    billOccurrence: { billId: 'card-payment', date: '2026-12-25', nominalDate: '2026-12-25' },
  }]);
  for (const billId of ['known-manual', 'detected']) {
    assert.deepEqual(result.events.find(({ id }) => id.startsWith(`bill:${billId}:`))?.billOccurrence,
      { billId, date: '2026-12-25', nominalDate: '2026-12-25' });
  }
  assert.ok(result.events.every((event) => !/card-payment|foreign-bill|stale-detected/.test(event.id)));
  assert.deepEqual(setupBills({ plans: [], includeDetected: false }).events, []);
});

test('a single account models only attributed bills and lists eligible unmapped obligations once', () => {
  const tracked = (id, account_id, props = {}) => ({ ...plan, id, name: id, account_id, ...props });
  const cashIds = new Set(['cash', 'other-cash']);
  const result = setupBills({
    cashIds, account: { id: 'cash', availableCashIds: cashIds },
    plans: [
      tracked('Checking bill', 'cash'),
      tracked('Savings bill', 'other-cash'),
      tracked('Unassigned bill', null),
      tracked('Card bill', 'card', { anchor_date: '2026-12-22' }),
      tracked('Foreign bill', 'cash', { currency: 'CAD' }),
      tracked('Future bill', null, { anchor_date: '2027-03-01' }),
    ],
    detected: [suggestion, { ...suggestion, id: 'other-estimate', accountId: 'other-cash' }],
    through: '2027-02-01',
  });
  assert.deepEqual([...new Set(result.events.map(({ name }) => name))], ['Checking bill', 'Internet']);
  assert.deepEqual(result.unmappedBills.map(({ name, reason, date }) => [name, reason, date]), [
    ['Card bill', 'outside-cash', '2026-12-22'],
    ['Unassigned bill', 'unassigned', '2026-12-25'],
  ]);
  assert.deepEqual([...result.coveredPayments], ['internet-november']);
});

test('an older overdue unassigned bill makes a single-account purchase and payday forecast provisional', () => {
  const date = shiftForecastDate(today, -45);
  const tracked = (id, account_id, extra = {}) =>
    ({ ...plan, id, account_id, cadence: 'quarterly', anchor_date: date, ...extra });
  const plans = [
    tracked('unassigned', null), tracked('other-account', 'savings'),
    tracked('foreign', null, { currency: 'CAD' }), tracked('settled', null),
    tracked('moved', null),
  ];
  const { overdue } = buildRecurringWorkspace({
    today, plans, detected: [], ledger: [], accounts: [{ id: 'checking', name: 'Checking' }, { id: 'savings', name: 'Savings' }],
    overrides: [
      { ...overridden(date, 'paid'), bill_id: 'settled' },
      { ...overridden(date, 'expected', shiftForecastDate(today, 5)), bill_id: 'moved' },
    ],
  });
  assert.deepEqual(overdue.map(({ bill }) => bill.id).sort(), ['foreign', 'other-account', 'unassigned']);
  const forAccount = (accountId) => forecastOverdueBills(overdue,
    { accountId, availableCashIds: new Set(['checking', 'savings']), currency: 'USD' });
  assert.deepEqual(forAccount('checking').map(({ bill, nominalDate, date }) => [bill.id, nominalDate, date]), [['unassigned', date, date]]);
  assert.equal(forAccount('savings').length, 2);
  assert.equal(forAccount(null).length, 2);
  assert.deepEqual(forecastLimitations({
    unavailable: false, balanceReview: null, unverifiedAccounts: 0, unassignedBills: 0, excludedBills: 0,
    overdue: forAccount('checking').length, possiblePayments: false, possibleOverlaps: false, lateEstimates: false,
    missingSpending: false, incompleteDebt: false,
  }), ['One overdue payment is excluded. Review it in Bills.']);
});

test('unmapped plans do not become attributed when their matching estimated bill is reconciled', () => {
  const account = { id: 'cash', availableCashIds: new Set(['cash', 'other-cash']) };
  const exact = setupBills({ account });
  assert.deepEqual(exact.events, []);
  assert.deepEqual(exact.coveredPayments, new Set());
  assert.deepEqual(exact.unmappedBills.map(({ name }) => name), ['Internet']);

  const second = { ...suggestion, id: 'other-estimate', accountId: 'other-cash' };
  const ambiguous = setupBills({ account, detected: [suggestion, second], cashIds: account.availableCashIds });
  assert.equal(ambiguous.events.length, 3);
  assert.ok(ambiguous.events.every(({ id }) => id.startsWith('bill:detected:')));
  assert.deepEqual(ambiguous.unmappedBills.map(({ name }) => name), ['Internet']);

  const pooled = setupBills();
  assert.equal(pooled.events.length, 3);
  assert.ok(pooled.events.every(({ kind }) => kind === 'tracked-bill'));
  assert.deepEqual(pooled.unmappedBills, []);
});

test('recent posted evidence closes a due bill even when detection is unavailable', () => {
  const date = today;
  const trackedPlan = { ...plan, account_id: 'cash', anchor_date: date };
  const accounts = [{ id: 'cash', name: 'Cash', deleted_at: null, is_hidden: false }];
  const ledger = collectBillPayments([{
    id: 'posted-bill', account_id: 'cash', date, amount_cents: -5000, currency: 'USD',
    description: 'Internet', original_description: 'Internet', is_pending: false, is_hidden: false,
  }], { accounts, categories: [], groups: [], merchants: [] }, date);
  const workspace = buildRecurringWorkspace({
    detected: [], plans: [trackedPlan], overrides: [], ledger, accounts, today,
  });
  assert.equal(workspace.events.find((event) => event.date === today).status, 'posted');
  const result = collectForecastBills({
    events: workspace.events, tracked: workspace.tracked, detected: [], currency: 'USD',
    cashIds: new Set(['cash']), detectedCashIds: new Set(['cash']), today, end: today, includeDetected: false,
  });
  assert.deepEqual(result.events, []);
  assert.deepEqual([...result.coveredPayments], ['posted-bill']);
});

test('a recently paid bill can make older starting cash too high even after it leaves the schedule', () => {
  const accounts = [{ id: 'cash', name: 'Checking', deleted_at: null, is_hidden: false }];
  const posted = {
    id: 'posted-bill', account_id: 'cash', date: '2026-12-20', amount_cents: -7000, currency: 'USD',
    description: 'Internet', original_description: 'Internet', is_pending: false, is_hidden: false, parent_id: null, deleted_at: null,
  };
  const ledger = collectBillPayments([posted], { accounts, categories: [], groups: [], merchants: [] }, today);
  const workspace = buildRecurringWorkspace({
    detected: [], plans: [{ ...plan, cadence: 'once', account_id: 'cash', anchor_date: posted.date, amount_cents: 7000 }],
    overrides: [], ledger, accounts, today,
  });
  assert.equal(workspace.events.find(({ date }) => date === posted.date).status, 'posted');
  const cashIds = new Set(['cash']);
  const { events } = collectForecastBills({
    events: workspace.events, tracked: workspace.tracked, detected: [], currency: 'USD',
    cashIds, detectedCashIds: cashIds, today, end, includeDetected: true,
  });
  assert.deepEqual(events, []);

  const snapshots = [{ id: 'cash', date: '2026-12-18' }];
  const testPurchase = (startingCents) => compareForecastPurchase(
    projectDailyCash({ today, horizon: 30, startingCents, everydayCents: 0, events }).days,
    { date: today, amountCents: 5000, minimumCents: 0 },
  );
  assert.equal(testPurchase(10_000).after.firstBelow, undefined);
  assert.equal(reviewCashBalance(snapshots, [posted], today), 'later-date');
  assert.deepEqual(testPurchase(3000).after.firstBelow, { date: today, balanceCents: -2000, marginCents: -2000 });
  assert.equal(reviewCashBalance([{ id: 'cash', date: today }], [posted], today), null);
  assert.equal(reviewCashBalance(snapshots, [
    { ...posted, is_pending: true }, { ...posted, parent_id: 'split-parent' }, { ...posted, deleted_at: today },
    { ...posted, account_id: 'unavailable' }, { ...posted, date: '2026-12-18' }, { ...posted, date: '2026-12-22' },
  ], today), null);
  assert.equal(reviewCashBalance(snapshots, [{ ...posted, transfer_pair_id: 'transfer' }], today), 'later-date');
});

test('a later same-day ledger entry needs confirmation without changing a recorded or bank balance', () => {
  const recordedAt = Date.parse('2026-12-21T16:00:00Z');
  const reading = { id: 'cash', date: today, snapshotRecording: { date: today, timestamp: recordedAt } };
  const debit = { account_id: 'cash', date: today, amount_cents: -8000, is_pending: false, parent_id: null, deleted_at: null };
  for (const plaid_transaction_id of [null, 'provider-entry']) {
    const entry = { ...debit, plaid_transaction_id };
    const earlier = { ...entry, created_at: '2026-12-21T15:00:00Z', updated_at: '2026-12-21T19:00:00Z' };
    const later = { ...entry, created_at: '2026-12-21T17:00:00Z' };
    assert.equal(reviewCashBalance([reading], [earlier], today), null);
    assert.equal(reviewCashBalance([reading], [later], today), 'same-day-uncertain');
    assert.equal(reviewCashBalance([reading], [entry], today), 'same-day-uncertain');
    assert.equal(reviewCashBalance([{ ...reading, snapshotRecording: null }], [later], today), 'same-day-uncertain');
    assert.equal(reviewCashBalance([reading], [{ ...later, is_pending: true }, { ...later, parent_id: 'split' }], today), null);
  }
  const purchase = (startingCents) => compareForecastPurchase(
    projectDailyCash({ today, horizon: 30, startingCents, everydayCents: 0, events: [] }).days,
    { date: today, amountCents: 5000, minimumCents: 0 },
  );
  assert.equal(purchase(10000).closingAfterPurchaseCents, 5000);
  assert.equal(purchase(2000).closingAfterPurchaseCents, -3000);
});

test('a retrospective dated balance keeps same-date imports separate from later posted dates', () => {
  const reading = { id: 'cash', date: '2026-12-20',
    snapshotRecording: { date: today, timestamp: Date.parse('2026-12-21T16:00:00Z') } };
  const entry = { account_id: 'cash', date: reading.date, amount_cents: -8000,
    is_pending: false, parent_id: null, deleted_at: null, created_at: '2026-12-21T17:00:00Z' };
  assert.equal(reviewCashBalance([reading], [entry], today), null);
  assert.equal(reviewCashBalance([{ ...reading, snapshotRecording: null }], [entry], today), null);
  assert.equal(reviewCashBalance([reading], [entry, { ...entry, date: today }], today), 'later-date');
});

test('an excluded obligation only makes the selected forecast range incomplete once its date falls inside', () => {
  const options = {
    plans: [{ ...plan, id: 'outside-cash', account_id: 'card', cadence: 'once', anchor_date: '2027-02-05' }],
    detected: [],
  };
  const short = setupBills({ ...options, through: shiftForecastDate(today, 29) });
  const long = setupBills({ ...options, through: shiftForecastDate(today, 59) });
  assert.equal(short.excludedTrackedCount, 0);
  assert.equal(long.excludedTrackedCount, 1);
  assert.deepEqual(short.events, []);
});

test('tracked bills with possible posted matches mark projected and recently overdue dates for review', () => {
  const recurring = { ...suggestion, id: 'tracked', plan: { ...plan, state: 'tracked', account_id: 'cash' } };
  const late = '2026-12-19';
  const upcoming = '2026-12-24';
  const occurrence = (date, properties = {}) => ({
    bill: recurring, date, nominalDate: date, amountCents: 5000, status: 'expected', hasPossibleMatch: true, ...properties,
  });
  const result = collectForecastBills({
    events: [occurrence('2026-11-01'), occurrence(late), occurrence(upcoming),
      occurrence('2026-12-27', { status: 'posted' }), occurrence('2026-12-29', { bill: { ...recurring, currency: 'CAD' } }),
      occurrence('2027-02-10')],
    tracked: [recurring], detected: [], currency: 'USD', cashIds: new Set(['cash']), detectedCashIds: new Set(['cash']),
    today, end: '2027-01-19', includeDetected: false,
  });
  assert.deepEqual(result.events.map(({ date }) => date), [upcoming], 'unconfirmed matches still leave the scheduled expense in the forecast');
  assert.deepEqual(result.ambiguousPaymentDates, [late, upcoming]);
});

test('a missed estimated bill makes the forecast provisional without projecting later charges for that stream', () => {
  const date = '2026-12-19';
  const late = { ...suggestion, nextDate: date };
  const compare = (options = {}) => setupBills({ plans: [], detected: [late], ...options });
  const result = compare();
  assert.deepEqual(result.lateEstimatedDates, [date]);
  assert.deepEqual(result.events, []);
  assert.deepEqual(compare({ includeDetected: false }).lateEstimatedDates, []);
  assert.deepEqual(compare({ detectedCashIds: new Set() }).lateEstimatedDates, []);

  const override = { ...plan, anchor_date: date, cadence: 'once' };
  assert.deepEqual(compare({ plans: [override], overrides: [overridden(date, 'expected', '2026-12-31')] }).lateEstimatedDates, []);
});

test('everyday pace uses a covered 60-day window and excludes covered bills and current-day outflows', () => {
  const rows = [
    payroll(shiftForecastDate(today, -61), { id: 'before-window', amountCents: -99000, income: false }),
    payroll(shiftForecastDate(today, -56), { id: 'grocery-old', amountCents: -2000, income: false }),
    payroll(shiftForecastDate(today, -32), { id: 'grocery-middle', amountCents: -2000, income: false }),
    payroll(shiftForecastDate(today, -15), { id: 'transport', amountCents: -1000, income: false }),
    payroll(shiftForecastDate(today, -6), { id: 'internet-november', amountCents: -5000, income: false }),
    payroll(today, { id: 'already-reflected', amountCents: -3000, income: false }),
  ];
  const covered = new Set(['internet-november']);
  assert.equal(estimateEverydayOutflow(rows, covered, today), 83);
  assert.equal(estimateEverydayOutflow(rows.slice(2), covered, today), null);
});

test('three neighboring history buckets do not establish the full everyday-spending window', () => {
  const sparse = [-31, -30, -15].map((offset) => payroll(shiftForecastDate(today, offset), { amountCents: -10000, income: false }));
  const expected = new Map([['cash', null]]);
  assert.equal(estimateEverydayOutflow(sparse, new Set(), today, expected), null);
  const pendingAnchor = payroll(shiftForecastDate(today, -60), { pending: true });
  assert.equal(estimateEverydayOutflow([...sparse, pendingAnchor], new Set(), today, expected), null);
  const postedAnchor = { ...pendingAnchor, pending: false };
  assert.equal(estimateEverydayOutflow([...sparse, postedAnchor], new Set(), today, expected), 500);
});

test('pooled everyday spending needs coverage for each account and keeps a quiet established manual account usable', () => {
  const anchor = shiftForecastDate(today, -60);
  const scope = new Map([['cash', null], ['savings', null]]);
  const cash = [-61, -43, -28, -9].map((offset) => payroll(shiftForecastDate(today, offset), { amountCents: -10000, income: false }));
  assert.equal(estimateEverydayOutflow(cash, new Set(), today, scope), null);
  assert.equal(estimateEverydayOutflow([...cash, payroll(anchor, { accountId: 'savings' })], new Set(), today, scope), 500);
  assert.equal(estimateEverydayOutflow(cash, new Set(), today, new Map([['cash', null], ['savings', anchor]])), 500);
  const afterStart = shiftForecastDate(today, -59);
  assert.equal(estimateEverydayOutflow(cash, new Set(), today, new Map([['cash', null], ['savings', afterStart]])), null);
});

test('projection applies dated events once, identifies the first shortfall and retains daily balances', () => {
  const events = [
    { id: 'bill', date: '2026-12-22', name: 'Power', amountCents: -10_000, kind: 'tracked-bill' },
    { id: 'income', date: '2026-12-24', name: 'Paycheck', amountCents: 20_000, kind: 'paycheck' },
  ];
  const estimate = projectDailyCash({
    today, horizon: 30, startingCents: 8_100, everydayCents: 100, events: [...events, events[0]],
  });
  assert.equal(estimate.days.length, 30);
  assert.equal(estimate.days[0].balanceCents, 8_100);
  assert.equal(estimate.days[1].balanceCents, -2_000);
  assert.equal(estimate.days[1].events.length, 1);
  assert.equal(estimate.firstShortfall.date, '2026-12-22');
  assert.equal(estimate.lowest.date, '2026-12-23');
  assert.equal(estimate.days[3].balanceCents, 17_800);
  assert.equal(estimate.endingCents, 15_200);
});

test('an opening overdraft stays visible when today’s expected paycheck covers it before a later shortfall', () => {
  const estimate = projectDailyCash({ today, horizon: 30, startingCents: -4_000, everydayCents: 0, events: [
    { id: 'pay', date: today, name: 'Paycheck', amountCents: 10_000, kind: 'paycheck' },
    { id: 'rent', date: '2026-12-24', name: 'Rent', amountCents: -7_000, kind: 'tracked-bill' },
  ] });
  assert.equal(estimate.openingOverdraftCents, 4_000);
  assert.equal(estimate.days[0].balanceCents, 6_000);
  assert.equal(estimate.firstShortfall.date, '2026-12-24');
});

test('shortfall evidence reconciles opening cash and a dated cushion covers the lowest point', () => {
  const events = [
    { id: 'power', date: '2026-12-22', name: 'Power', amountCents: -10_000, kind: 'tracked-bill' },
    { id: 'pay', date: '2026-12-24', name: 'Paycheck', amountCents: 10_000, kind: 'paycheck' },
    { id: 'rent', date: '2026-12-27', name: 'Rent', amountCents: -17_000, kind: 'tracked-bill' },
  ];
  const input = { today, horizon: 30, startingCents: 8_000, everydayCents: 0, events };
  const forecast = projectDailyCash(input);
  assert.equal(forecast.firstShortfall.openingCents, 8000);
  assert.equal(forecast.firstShortfall.balanceCents, -2000);
  const summary = summarizeForecastShortfall(forecast);
  assert.deepEqual(summary, { date: '2026-12-22', firstGapCents: 2000, recoveryDate: '2026-12-24', cushionCents: 9000 });
  const withCushion = projectDailyCash({ ...input, cushion: { date: summary.date, amountCents: summary.cushionCents } });
  assert.equal(withCushion.days[0].balanceCents, forecast.days[0].balanceCents);
  assert.equal(withCushion.lowest.balanceCents, 0);
  assert.equal(summarizeForecastShortfall(withCushion), null);
  const smaller = projectDailyCash({ ...input, cushion: { date: summary.date, amountCents: 1234 } });
  assert.deepEqual(summarizeForecastShortfall(smaller), {
    date: '2026-12-22', firstGapCents: 766, recoveryDate: '2026-12-24', cushionCents: 7766,
  });
  const delayed = projectDailyCash({ ...input, cushion: { date: summary.date, amountCents: 3500 } });
  assert.deepEqual(summarizeForecastShortfall(delayed), {
    date: '2026-12-27', firstGapCents: 5500, recoveryDate: null, cushionCents: 5500,
  });
  const larger = projectDailyCash({ ...input, cushion: { date: summary.date, amountCents: 10_001 } });
  assert.equal(larger.endingCents - forecast.endingCents, 10_001);
  assert.deepEqual(larger.days[0], forecast.days[0]);
  assert.equal(larger.days[1].events.filter(({ kind }) => kind === 'cash-cushion').length, 1);
  assert.equal(projectDailyCash(input).endingCents, forecast.endingCents);
});

test('a cushion on an ineligible date or above the supported balance produces no projection', () => {
  const input = { today, horizon: 30, startingCents: Number.MAX_SAFE_INTEGER - 50, everydayCents: 0, events: [] };
  for (const cushion of [
    { date: today, amountCents: 51 },
    { date: today, amountCents: 0 },
    { date: today, amountCents: -1 },
    { date: '2026-12-20', amountCents: 1 },
    { date: '2027-02-01', amountCents: 1 },
  ]) assert.equal(projectDailyCash({ ...input, cushion }), null);
  assert.equal(projectDailyCash({ ...input, cushion: { date: today, amountCents: 50 } }).endingCents, Number.MAX_SAFE_INTEGER);
});

test('before payday uses only earlier closing balances and combines same-day inferred deposits once', () => {
  const dates = ['2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11'];
  const deposits = dates.flatMap((date) => [
    payroll(date, { accountId: 'checking', id: `checking:${date}` }),
    payroll(date, { accountId: 'savings', id: `savings:${date}`, amountCents: 50_002 }),
  ]);
  const paychecks = forecastPaychecks(deposits, today, end);
  const forecast = projectDailyCash({ today, horizon: 30, startingCents: 8100, everydayCents: 100, events: [
    ...paychecks, paychecks[0],
    { id: 'power', name: 'Power', date: '2026-12-22', kind: 'tracked-bill', amountCents: -10_000 },
    { id: 'rent', name: 'Rent', date: '2026-12-25', kind: 'tracked-bill', amountCents: -160_000 },
  ] });
  const summary = summarizeBeforePayday(forecast.days);
  assert.equal(summary.payday.date, '2026-12-25');
  assert.equal(summary.deposits.length, 2);
  assert.equal(summary.depositCents, 150_003);
  assert.deepEqual(summary.deposits.map((deposit) => deposit.paycheckEvidence[0].id),
    ['checking:2026-12-11', 'savings:2026-12-11']);
  assert.deepEqual([summary.firstShortfall.date, summary.firstShortfall.balanceCents], ['2026-12-22', -2000]);
  assert.deepEqual([summary.lowest.date, summary.lowest.balanceCents], ['2026-12-24', -2200]);
  assert.ok(summary.payday.balanceCents < summary.lowest.balanceCents);
  assert.equal(summary.hasPaydayOutflow, true);
  assert.equal(summarizeBeforePayday(forecast.days.filter(({ date }) => date !== '2026-12-23')), null);
});

test('a single entered paycheck fills the forecast until payday or an estimate takes over', () => {
  const scope = { today: '2026-12-21', end: '2027-01-19', currency: 'USD', accountIds: new Set(['cash']), activity: [] };
  const entry = { date: '2026-12-23', amountCents: 21_345 };
  const events = forecastPaychecksWithEntry([], entry, scope);
  assert.equal(events.length, 1);
  assert.equal(events[0].paycheckSource, 'entered');

  const inputs = { today: scope.today, horizon: 30, startingCents: 3100, everydayCents: 100, events };
  const forecast = projectDailyCash(inputs);
  const summary = summarizeBeforePayday(forecast.days);
  assert.equal(summary.payday.date, entry.date);
  assert.equal(summary.depositCents, 21_345);
  assert.deepEqual([summary.lowest.date, summary.lowest.balanceCents], ['2026-12-22', 3000]);
  assert.equal(forecast.endingCents, projectDailyCash({ ...inputs, events: [] }).endingCents + entry.amountCents);
  assert.deepEqual(forecastPaychecksWithEntry([], null, scope), []);
  assert.deepEqual(forecastPaychecksWithEntry([], entry, { ...scope, today: entry.date }), []);
  assert.deepEqual(projectDailyCash({ ...inputs, today: entry.date }).days[0].events, []);
  assert.deepEqual(forecastPaychecksWithEntry([], entry, { ...scope, end: '2026-12-22' }), []);

  const observed = ['2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11'].map((date) => payroll(date));
  const estimated = forecastPaychecks(observed, scope.today, scope.end);
  assert.deepEqual(forecastPaychecksWithEntry(estimated, entry, scope), estimated);
  assert.deepEqual(forecastPaychecksWithEntry(estimated, entry, { ...scope, end: entry.date }), []);
});

test('several entered paychecks and inferred pay use one set of cash events across forecast ranges', () => {
  const scope = { today: '2026-12-21', end: '2027-03-20', currency: 'USD', accountIds: new Set(['cash']), activity: [] };
  const estimate = (id, date, amountCents = 100000) => ({ id, date, amountCents, kind: 'paycheck', name: 'Payroll' });
  const inferred = [estimate('dec', '2026-12-28'), estimate('jan', '2027-01-11'), estimate('feb', '2027-02-08')];
  const changes = [
    { id: 'first', deposit: { date: '2026-12-23', amountCents: 21345 } },
    { id: 'second', deposit: { date: '2027-02-28', amountCents: 24000 } },
    { id: 'replace', estimate: inferred[0], deposit: { date: '2026-12-26', amountCents: 104000 } },
    { id: 'omit', estimate: inferred[1], deposit: null },
  ];
  const short = reviewForecastPaychecks(inferred, changes, scope, '2027-01-19');
  assert.deepEqual([...short.omitted], ['dec', 'jan']);
  assert.equal(short.issues.size, 0);
  assert.deepEqual(short.events.map(({ id }) => id), ['entered-paycheck:first', 'entered-paycheck:replace']);
  const long = reviewForecastPaychecks(inferred, changes, scope, scope.end);
  assert.deepEqual(long.events.map(({ id }) => id), ['feb', 'entered-paycheck:first', 'entered-paycheck:second', 'entered-paycheck:replace']);
  const inputs = { today: scope.today, horizon: 90, startingCents: 100, everydayCents: 0, events: long.events };
  const projection = projectDailyCash(inputs);
  assert.equal(projection.endingCents, 249445);
  assert.equal(summarizeBeforePayday(projection.days).depositCents, 21345);
  assert.equal(projection.days.find(({ date }) => date === inferred[0].date).events.length, 0);
  assert.equal(reviewForecastPaychecks(inferred, changes.slice(0, 2), scope, scope.end).events.length, 5);
});

test('forecast-only paycheck edits pause on duplicate evidence and never substitute a changed estimate', () => {
  const scope = { today: '2026-12-21', end: '2027-03-20', currency: 'USD', accountIds: new Set(['cash']), activity: [] };
  const estimate = { id: 'original', date: '2026-12-25', amountCents: 100000, kind: 'paycheck', name: 'Payroll' };
  const inferred = [estimate];
  const deposit = { id: 'duplicate', deposit: { date: '2026-12-23', amountCents: 99900 } };
  assert.equal(forecastPaycheckChangeIssue(deposit, [], inferred, scope), 'estimate');
  const entered = { id: 'entered', deposit: { ...deposit.deposit, amountCents: 20000 } };
  assert.equal(forecastPaycheckChangeIssue({ ...entered, id: 'another' }, [entered], inferred, scope), 'entered');
  assert.equal(forecastPaycheckChangeIssue(entered, [entered], inferred, scope), null);
  const replacement = { ...deposit, estimate };
  const changed = reviewForecastPaychecks([{ ...estimate, amountCents: 110000 }], [replacement], scope, scope.end);
  assert.equal(changed.issues.get(replacement.id), 'stale');
  assert.deepEqual(changed.events.map(({ amountCents }) => amountCents), [110000]);
  const activity = [payroll('2026-12-21', { accountId: 'cash', amountCents: 99800 })];
  assert.equal(forecastPaycheckChangeIssue(deposit, [], [], { ...scope, activity }), 'posted');
  const settled = reviewForecastPaychecks(inferred, [replacement], { ...scope, activity }, scope.end);
  assert.deepEqual(settled.events, []);
  assert.equal(settled.omitted.has(estimate.id), true);
  assert.deepEqual(reviewForecastPaychecks(inferred, [replacement], { ...scope, today: '2026-12-23' }, scope.end).events, []);
});

test('entered pay withholds a matching early deposit only within its currency and account scope', () => {
  const scope = { today: '2026-12-21', end: '2027-01-19', currency: 'USD', accountIds: new Set(['cash']), activity: [] };
  const entry = { date: '2026-12-22', amountCents: 100_005 };
  const early = payroll(scope.today, { paycheck: false, income: false, amountCents: entry.amountCents });
  assert.equal(enteredPaycheckIssue({ ...entry, amountCents: 0 }, scope), 'amount');
  assert.equal(enteredPaycheckIssue({ ...entry, date: '2026-02-29' }, scope), 'date');
  assert.equal(enteredPaycheckIssue({ ...entry, date: scope.today }, scope), 'date');
  assert.equal(enteredPaycheckIssue(entry, { ...scope, activity: [early] }), 'posted');
  assert.deepEqual(forecastPaychecksWithEntry([], entry, { ...scope, activity: [early] }), []);
  assert.equal(enteredPaycheckIssue(entry, { ...scope, activity: [payroll(scope.today, { amountCents: 99_900 })] }), 'posted');
  for (const row of [{ ...early, pending: true }, { ...early, currency: 'CAD' }, { ...early, accountId: 'savings' },
    { ...early, date: '2026-12-19' }, { ...early, amountCents: 15_000 }]) {
    assert.equal(enteredPaycheckIssue(entry, { ...scope, activity: [row] }), null);
  }
});

test('pay expected today has evidence but no earlier daily closing balance', () => {
  const payday = '2026-12-25';
  const history = ['2026-10-30', '2026-11-13', '2026-11-27', '2026-12-11'].map((date) => payroll(date));
  const paychecks = forecastPaychecks(history, payday, end);
  const events = [
    { id: 'cushion', name: 'Cash cushion', date: payday, kind: 'cash-cushion', amountCents: 1000 },
    { id: 'bill', name: 'Power', date: payday, kind: 'tracked-bill', amountCents: -3000 },
  ];
  const forecast = (events) => projectDailyCash({ today: payday, horizon: 30, startingCents: -1000, everydayCents: 0, events });
  const summary = summarizeBeforePayday(forecast([...events, ...paychecks]).days);
  assert.equal(summary.payday.date, payday);
  assert.equal(summary.lowest, null);
  assert.equal(summary.firstShortfall, null);
  assert.equal(summary.hasPaydayOutflow, true);
  assert.equal(summarizeBeforePayday(forecast(events).days), null);
  assert.equal(summarizeBeforePayday(forecast([...events, { ...paychecks[0], paycheckEvidence: [] }]).days), null);
});

test('before payday reads the selected scenario and cushion without reapplying adjustments', () => {
  const start = '2026-12-28';
  const history = ['2026-11-07', '2026-11-21', '2026-12-05', '2026-12-19'].map((date) => payroll(date));
  const events = [...forecastPaychecks(history, start, end),
    { id: 'bill', name: 'Power', date: '2026-12-30', kind: 'tracked-bill', amountCents: -2500 },
  ];
  const inputs = { today: start, horizon: 30, startingCents: 2000, everydayCents: 0, events };
  const scenario = { incomeCents: 400_000, spendingCents: 350_000, incomeChangeCents: 0, spendingChangeCents: 200,
    oneTimeCostCents: 0, oneTimeMonth: 1, months: 3 };
  const preview = { ...inputs, scenario, events: [...events,
    { id: 'cushion', name: 'Cash cushion', date: '2026-12-29', kind: 'cash-cushion', amountCents: 1000 },
  ] };

  assert.equal(summarizeBeforePayday(projectDailyCash(inputs).days).lowest.balanceCents, -500);
  const withoutEverydaySpending = summarizeBeforePayday(projectDailyCash(preview).days);
  assert.deepEqual([withoutEverydaySpending.lowest.date, withoutEverydaySpending.lowest.balanceCents], ['2027-01-01', 300]);
  assert.equal(withoutEverydaySpending.firstShortfall, null);
  const withEverydaySpending = summarizeBeforePayday(projectDailyCash({ ...preview, everydayCents: 100 }).days);
  assert.deepEqual([withEverydaySpending.firstShortfall.date, withEverydaySpending.lowest.balanceCents], ['2027-01-01', -100]);
});

test('purchase comparison debits exact cents once against the current forecast and finds the first crossing', () => {
  const purchaseDate = '2026-12-23';
  const days = projectDailyCash({ today, horizon: 60, startingCents: 10_001, everydayCents: 0, events: [
    { id: 'first-bill', name: 'Power', date: today, kind: 'tracked-bill', amountCents: -2500 },
    { id: 'pay', name: 'Paycheck', date: '2026-12-22', kind: 'paycheck', amountCents: 1000 },
    { id: 'next-bill', name: 'Phone', date: '2026-12-24', kind: 'tracked-bill', amountCents: -2500 },
    { id: 'preview', name: 'Cash cushion', date: '2026-12-24', kind: 'cash-cushion', amountCents: 500 },
    { id: 'extra', name: 'Reviewed debt extra', date: '2026-12-25', kind: 'debt-extra', amountCents: -250 },
  ] }).days;
  const unmodified = structuredClone(days);
  const result = compareForecastPurchase(days, { date: purchaseDate, amountCents: 1001, minimumCents: 6000 });
  assert.deepEqual(result.before.lowest, { date: '2026-12-25', balanceCents: 6251, marginCents: 251 });
  assert.equal(result.before.firstBelow, undefined);
  assert.deepEqual(result.after.firstBelow, { date: '2026-12-24', balanceCents: 5500, marginCents: -500 });
  assert.deepEqual(result.after.lowest, { date: '2026-12-25', balanceCents: 5250, marginCents: -750 });
  assert.equal(result.lowestDifferenceCents, -1001);
  assert.equal(result.purchaseDay.balanceCents, 8501);
  assert.equal(result.closingAfterPurchaseCents, 7500);
  assert.equal(result.roomOnDateCents, 251);
  assert.equal(result.firstLaterDate, null);
  const earlier = compareForecastPurchase(days, { date: purchaseDate, amountCents: 1001, minimumCents: 6400 });
  assert.equal(earlier.before.firstBelow.date, '2026-12-25');
  assert.equal(earlier.after.firstBelow.date, '2026-12-24');
  assert.equal(earlier.roomOnDateCents, null);
  assert.equal(earlier.firstLaterDate, null);
  assert.deepEqual(days, unmodified);
});

test('purchase review keeps separated runs of low days and excludes days exactly at the minimum', () => {
  const days = projectDailyCash({ today: '2028-02-27', horizon: 30, startingCents: 10000, everydayCents: 0, events: [
    { id: 'heat', name: 'Heat', date: '2028-02-28', kind: 'tracked-bill', amountCents: -100 },
    { id: 'income', name: 'Pay', date: '2028-02-29', kind: 'paycheck', amountCents: 200 },
    { id: 'wifi', name: 'WiFi', date: '2028-03-01', kind: 'tracked-bill', amountCents: -1 },
    { id: 'income2', name: 'Pay', date: '2028-03-03', kind: 'paycheck', amountCents: 1 },
  ] }).days;
  const result = compareForecastPurchase(days, { date: '2028-02-29', amountCents: 100, minimumCents: 10000 });
  assert.deepEqual(result.before.below.map(({ date }) => date), ['2028-02-28']);
  assert.deepEqual(result.after.below.map(({ date, marginCents }) => [date, marginCents]), [
    ['2028-02-28', -100], ['2028-03-01', -1], ['2028-03-02', -1],
  ]);
  assert.equal(result.after.firstBelow, result.after.below[0]);
  assert.equal(result.roomOnDateCents, null);
  assert.deepEqual(compareForecastPurchase(days, {
    date: '2028-02-29', amountCents: 100, minimumCents: 9900,
  }).after.below, []);
});

test('one entered payday and a cash cushion leave the later bills in purchase alternatives', () => {
  const scope = { today, end: shiftForecastDate(today, 29), currency: 'USD', accountIds: new Set(['cash']), activity: [] };
  const pay = { date: '2026-12-24', amountCents: 10_000 };
  const power = '2026-12-22';
  const input = { today, horizon: 30, startingCents: 8000, everydayCents: 0, events: [
    ...forecastPaychecksWithEntry([], pay, scope),
    { id: 'power', name: 'Power', date: power, amountCents: -9000, kind: 'tracked-bill' },
    { id: 'rent', name: 'Rent', date: '2026-12-26', amountCents: -8000, kind: 'tracked-bill' },
  ] };
  const original = projectDailyCash(input);
  const cushioned = projectDailyCash({ ...input, cushion: { date: power, amountCents: 3500 } });
  const payday = summarizeBeforePayday(cushioned.days);
  assert.equal(payday.payday.date, pay.date);
  assert.equal(payday.lowest.balanceCents, 2500);
  assert.equal(payday.firstShortfall, null);
  const purchase = { date: power, amountCents: 3500, minimumCents: 1000 };
  assert.equal(compareForecastPurchase(original.days, purchase).firstLaterDate, null);
  const comparison = compareForecastPurchase(cushioned.days, purchase);
  assert.equal(comparison.roomOnDateCents, 1500);
  assert.equal(comparison.firstLaterDate, pay.date);
  const later = compareForecastPurchase(cushioned.days, { ...purchase, date: pay.date });
  assert.equal(later.after.lowest.date, '2026-12-26');
  assert.equal(later.after.lowest.balanceCents, 1000);
  assert.equal(compareForecastPurchase(cushioned.days, { ...purchase, amountCents: 3501 }).firstLaterDate, null);
});

test('purchase timing looks beyond payday and honors the minimum through the final date', () => {
  const days = projectDailyCash({ today, horizon: 30, startingCents: 10000, everydayCents: 0, events: [
    { id: 'pay-1', name: 'Pay', date: '2026-12-22', kind: 'paycheck', amountCents: 5000 },
    { id: 'bill', name: 'Rent', date: '2026-12-31', kind: 'tracked-bill', amountCents: -4501 },
    { id: 'pay-2', name: 'Pay', date: '2027-01-01', kind: 'paycheck', amountCents: 501 },
  ] }).days;
  const check = (date, amountCents = 6000) => compareForecastPurchase(days, { date, amountCents, minimumCents: 5000 });
  const original = check(today);
  assert.equal(original.roomOnDateCents, 5000);
  assert.equal(original.firstLaterDate, '2027-01-01');
  assert.equal(check('2026-12-22').roomOnDateCents, 5499);
  assert.equal(check('2026-12-22').firstLaterDate, '2027-01-01');
  assert.equal(check('2026-12-22', 5499).after.lowest.marginCents, 0);
  assert.equal(check('2026-12-22', 5500).after.lowest.marginCents, -1);
  const later = check(original.firstLaterDate);
  assert.equal(later.roomOnDateCents, 6000);
  assert.equal(later.firstLaterDate, null);
  assert.equal(later.after.firstBelow, undefined);
  assert.equal(check(today, 6001).firstLaterDate, null);
  // Validate the shortcut against direct simulation at every date, down to one cent.
  for (const amount of [1, 4999, 5000, 5001, 5499, 5500, 5999, 6000, 6001]) {
    const expected = days.find((day, i) => days.slice(i).every((laterDay) => laterDay.balanceCents - amount >= 5000));
    assert.equal(check(today, amount).firstLaterDate, expected?.date === today ? null : expected?.date ?? null);
  }
  for (const incomplete of [days.slice(0, 2).concat(days.slice(3)), [days[0], ...days], [...days].reverse()]) {
    assert.equal(compareForecastPurchase(incomplete, { date: today, amountCents: 1000, minimumCents: 0 }), null);
  }
});

test('purchase comparison distinguishes a preexisting dip, a closing balance at the floor, and range boundaries', () => {
  const days = projectDailyCash({ today, horizon: 90, startingCents: -300, everydayCents: 0, events: [
    { id: 'pay', name: 'Paycheck', date: '2026-12-22', kind: 'paycheck', amountCents: 2400 },
  ] }).days;
  const lastDay = days.at(-1).date;
  const laterPurchase = compareForecastPurchase(days, { date: lastDay, amountCents: 2200, minimumCents: -100 });
  const existing = { date: today, balanceCents: -300, marginCents: -200 };
  assert.deepEqual(laterPurchase.before.firstBelow, existing);
  assert.deepEqual(laterPurchase.after.firstBelow, existing);
  assert.equal(laterPurchase.lowestDifferenceCents, 0);
  assert.equal(laterPurchase.closingAfterPurchaseCents, -100);
  assert.equal(laterPurchase.roomOnDateCents, null);
  assert.equal(laterPurchase.firstLaterDate, null);
  const exactlyFloor = compareForecastPurchase(days, { date: lastDay, amountCents: 2400, minimumCents: -300 });
  assert.equal(exactlyFloor.after.lowest.date, today);
  assert.equal(exactlyFloor.after.lowest.marginCents, 0);
  assert.equal(exactlyFloor.after.firstBelow, undefined);
  assert.equal(exactlyFloor.roomOnDateCents, 2400);

  const valid = { date: today, amountCents: 1, minimumCents: 0 };
  for (const invalid of [
    { date: shiftForecastDate(today, -1) }, { date: shiftForecastDate(lastDay, 1) }, { date: '2026-02-30' },
    { amountCents: 0 }, { amountCents: 1.5 }, { minimumCents: Infinity }, { amountCents: Number.MAX_SAFE_INTEGER },
  ]) {
    assert.equal(compareForecastPurchase(days, { ...valid, ...invalid }), null);
  }
});

test('conflicting or unsafe in-window charges withhold the result rather than silently disappearing', () => {
  const bill = { id: 'bill', date: '2026-12-22', name: 'Rent', amountCents: -3_000, kind: 'tracked-bill' };
  const calculate = (events) => projectDailyCash({ today, horizon: 30, startingCents: 0, everydayCents: 0, events });
  assert.equal(calculate([bill, { ...bill }]).endingCents, -3_000);
  assert.equal(calculate([bill, { ...bill, amountCents: -3_001 }]), null);
  assert.equal(calculate([bill, { ...bill, date: '2026-12-23' }]), null);
  assert.equal(calculate([{ ...bill, amountCents: Number.MAX_SAFE_INTEGER + 1 }]), null);
  assert.equal(calculate([{ ...bill, amountCents: 0 }]).firstShortfall, null);
  assert.equal(calculate([{ ...bill, amountCents: Number.MAX_SAFE_INTEGER }, { ...bill, id: 'refund', amountCents: -Number.MAX_SAFE_INTEGER }]).endingCents, 0);
});

test('saved scenario applies deltas once per future calendar month without adding its baseline', () => {
  const scenario = {
    incomeCents: 400_000, spendingCents: 350_000, incomeChangeCents: 7_000, spendingChangeCents: 2_000,
    oneTimeCostCents: 3_000, oneTimeMonth: 2, months: 3,
  };
  const estimate = projectDailyCash({ today, horizon: 90, startingCents: 10_000, everydayCents: 0, events: [], scenario });
  assert.equal(estimate.days.length, 90);
  assert.deepEqual(estimate.days.filter((day) => day.scenarioCents).map((day) => [day.date, day.scenarioCents, day.balanceCents]), [
    ['2027-01-01', 5000, 15000], ['2027-02-01', 2000, 17000], ['2027-03-01', 5000, 22000],
  ]);
  const purchase = compareForecastPurchase(estimate.days, { date: '2027-02-01', amountCents: 7001, minimumCents: 10_000 });
  assert.equal(purchase.purchaseDay.scenarioCents, 2000);
  assert.equal(purchase.purchaseDay.balanceCents, 17000);
  assert.equal(purchase.closingAfterPurchaseCents, 9999);
  assert.equal(projectDailyCash({ today, horizon: 60, startingCents: 0, everydayCents: 0, events: [] }).days.length, 60);
});

test('a spending cut needs enough daily modeled spending before it can improve cash', () => {
  const scenario = {
    incomeCents: 400_000, spendingCents: 300_000, incomeChangeCents: 0, spendingChangeCents: -30_000,
    oneTimeCostCents: 0, oneTimeMonth: 1, months: 3,
  };
  const input = { today, horizon: 60, startingCents: 120_000, events: [], scenario };
  assert.equal(projectDailyCash({ ...input, everydayCents: 0 }), null);
  assert.equal(projectDailyCash({ ...input, everydayCents: 500 }), null);
  const comparison = projectDailyCash({ ...input, everydayCents: 1500 });
  assert.equal(comparison.days.find(({ date }) => date === '2027-01-01').scenarioCents, 30_000);
  const currentMonthOnly = projectDailyCash({ ...input, today: '2027-01-01', horizon: 30, everydayCents: 0 });
  assert.equal(currentMonthOnly.endingCents, input.startingCents);
});

test('daily scenario uses the same fixed month as the planning model', () => {
  const scenario = {
    incomeCents: 400_000, spendingCents: 350_000, incomeChangeCents: 0, spendingChangeCents: 0,
    oneTimeCostCents: 3_000, oneTimeMonth: 2, oneTimeDate: '2027-02-01', months: 3,
  };
  const model = (date, assumptions = scenario) => projectDailyCash({
    today: date, horizon: 90, startingCents: 10_000, everydayCents: 0, events: [], scenario: assumptions,
  });
  assert.deepEqual(model('2027-01-12').days.filter((day) => day.scenarioCents).map((day) => day.date), ['2027-02-01']);
  assert.equal(model('2027-02-01').endingCents, 10_000);
  assert.equal(model('2027-01-12', { ...scenario, spendingChangeCents: -351_000 }), null);
  assert.equal(model('2027-02-29'), null);
});

test('an out-of-window occurrence does not suppress the same event inside the forecast', () => {
  const event = { id: 'charge', date: '2026-12-28', name: 'Power', amountCents: -500, kind: 'tracked-bill' };
  const result = projectDailyCash({
    today, horizon: 30, startingCents: 2_000, everydayCents: 0,
    events: [{ ...event, date: '2026-12-01' }, { ...event, date: '2026-12-27-T' }, event],
  });
  assert.equal(result.endingCents, 1_500);
});

test('cash snapshots reject future and stale dates across month and year boundaries', () => {
  assert.equal(isRecentCashObservation('2026-12-31', '2027-01-04'), true);
  assert.equal(isRecentCashObservation('2026-12-30', '2027-01-04'), false);
  assert.equal(isRecentCashObservation('2027-01-05', '2027-01-04'), false);
  assert.equal(isRecentCashObservation('bad date', '2027-01-04'), false);
});


test('forecast cash respects recorded overdrafts and lower bank availability', () => {
  assert.equal(forecastAvailableCash(-5000, 25000), -5000);
  assert.equal(forecastAvailableCash(25000, 10000), 10000);
  assert.equal(forecastAvailableCash(25000, null), 25000);
  assert.equal(forecastAvailableCash(25000, 0), 0);
  assert.equal(forecastAvailableCash(25000, 1.5), null);
});

test('deposit-only history is insufficient for an everyday spending estimate', () => {
  assert.equal(estimateEverydayOutflow([
    payroll(shiftForecastDate(today, -50)), payroll(shiftForecastDate(today, -30)), payroll(shiftForecastDate(today, -10)),
  ], new Set(), today), null);
});

test('only modeled bill debits do not establish an everyday-spending amount', () => {
  const bills = [-50, -30, -10].map((offset) => payroll(shiftForecastDate(today, offset), { income: false, amountCents: -3_000 }));
  assert.equal(estimateEverydayOutflow(bills, new Set(bills.map(({ id }) => id)), today), null);
});
