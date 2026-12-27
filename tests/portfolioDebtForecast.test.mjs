import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const library = new URL('../packages/core/src/domain/portfolioDebtForecast.ts', import.meta.url).href;
const related = new Set([library, ...['debtForecast', 'cashForecast'].map((name) =>
  new URL(`../packages/core/src/domain/${name}.ts`, import.meta.url).href)]);
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  return nextResolve(related.has(context.parentURL) && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
} });
const { describePortfolioDebtForecast, forecastPortfolioDebtExtras, matchPortfolioRegularBill } = await import(library);
const { projectDailyCash } = await import(new URL('../packages/core/src/domain/cashForecast.ts', import.meta.url).href);
const { compareDebtPayoffs } = await import(new URL('../packages/core/src/domain/planning.ts', import.meta.url).href);
hooks.deregister();

const scope = { userId: 'reader', householdId: 'family' };
const common = {
  household_id: scope.householdId, owner_user_id: scope.userId, is_hidden: false,
  merged_into_account_id: null, deleted_at: null, currency: 'USD',
};
const card = { ...common, id: 'card', type: 'credit', is_asset: false, name: 'Example Card', current_balance_cents: -28_000 };
const loan = { ...card, id: 'loan', type: 'loan', name: 'Example Auto Loan' };
const cash = { ...common, id: 'checking', type: 'depository', is_asset: true, name: 'Checking', current_balance_cents: 100_000 };
const loanBill = { id: 'loan-bill', revision: 'v1' };
const terms = (id, balanceCents = 28_000) => ({ id, balanceCents, aprBasisPoints: 0, minimumCents: 10_000 });
const plan = {
  ...scope, id: 'reviewed', currency: 'USD', fundingAccountId: cash.id, firstDate: '2027-01-31',
  strategy: 'avalanche', monthlyPaymentCents: 26_000,
  debts: [terms(card.id), { ...terms(loan.id), regularBill: loanBill }],
};
const today = '2027-01-01';

function inputs(changes = {}) {
  return { plan, accounts: [card, loan, cash], verifiedFundingIds: new Set([cash.id]), verifiedDebtIds: new Set([card.id, loan.id]),
    bills: [], includedBillEvents: [], transactions: [], today, end: '2027-03-31', ...changes };
}

function bill(account, overrides = {}) {
  const {
    id = account.type === 'credit' ? 'statement' : loanBill.id, date = '2027-01-29', nominalDate = date,
    status = 'expected', amountCents = 10_000, accountId = cash.id, name = account.name,
    paymentId, payments = [], revision = loanBill.revision, hasPossibleMatch,
  } = overrides;
  return { date, nominalDate, status, amountCents, paymentId, hasPossibleMatch, bill: {
    id, name, accountId, payments, currency: account.currency,
    plan: { card_account_id: account.type === 'credit' ? account.id : null, updated_at: revision,
      user_id: scope.userId, household_id: scope.householdId },
  } };
}

function baselineEvent({ bill, nominalDate, date, amountCents }) {
  return { id: `bill:${bill.id}:${nominalDate}`, date, name: bill.name, amountCents: -amountCents, kind: 'tracked-bill' };
}

function entry(id, account, amount, pair, fields = {}) {
  return { id, account_id: account, currency: 'USD', household_id: scope.householdId, date: '2027-01-27',
    amount_cents: amount, is_hidden: false, is_pending: false, deleted_at: null, parent_id: null, has_splits: false,
    transfer_pair_id: pair, ...fields };
}

const byAmount = ({ events }) => events.map(({ date, name, amountCents }) => [date, name, amountCents]);

test('both strategies carry their existing payoff allocation into dated installments', () => {
  const debts = [{ ...terms(card.id, 48_000), aprBasisPoints: 1200 }, terms(loan.id, 28_000)];
  for (const strategy of ['avalanche', 'snowball']) {
    const model = describePortfolioDebtForecast({ ...plan, debts, strategy, firstDate: '2028-02-29' }, '2028-02-01');
    const original = compareDebtPayoffs(debts, plan.monthlyPaymentCents)[strategy];
    assert.deepEqual(model.installments.slice(0, 3).map(({ date }) => date), ['2028-02-29', '2028-03-31', '2028-04-30']);
    assert.deepEqual(model.installments.map(({ debts }) => debts.filter(({ paymentCents }) => paymentCents > 0)
      .map(({ id, paymentCents }) => [id, paymentCents])),
    original.payments.map(({ debts }) => debts.map(({ id, paymentCents }) => [id, paymentCents])));
    assert.equal(model.interestCents, original.interestCents);
    assert.equal(model.installments[0].debts.find(({ extraCents }) => extraCents > 0).id, strategy === 'avalanche' ? card.id : loan.id);
  }
});

test('add only net extra cash impact while keeping the statement and the reviewed regular loan bill', () => {
  for (const [statementCents, expectedExtra, expectedOffset] of [[10_000, 6_000, 0], [12_500, 3_500, 2_500]]) {
    const bills = [bill(card, { amountCents: statementCents }), bill(loan)];
    const includedBillEvents = bills.map(baselineEvent);
    const comparison = forecastPortfolioDebtExtras(inputs({ bills, includedBillEvents, end: plan.firstDate }));
    assert.deepEqual(byAmount(comparison), [[plan.firstDate, card.name, -expectedExtra]]);
    assert.deepEqual(comparison.withheld, []);
    assert.equal(comparison.statementOffsetCents, expectedOffset);
    const cashForecast = { today, horizon: 90, startingCents: cash.current_balance_cents, everydayCents: 0 };
    const baseline = projectDailyCash({ ...cashForecast, events: includedBillEvents });
    const withExtras = projectDailyCash({ ...cashForecast, events: [...includedBillEvents, ...comparison.events] });
    assert.equal(baseline.endingCents - withExtras.endingCents, expectedExtra);
    assert.equal(withExtras.endingCents, 74_000);
  }
});

test('missing, changed, moved, or uncertified regular dues suppress the full first month and subsequent allocations', () => {
  const nextMonth = [bill(card, { id: 'statement-2', date: '2027-02-26' }), bill(loan, { date: '2027-02-26' })];
  const scenarios = [
    [],
    [bill(loan, { revision: 'changed' })],
    [bill(loan, { date: '2027-02-10', nominalDate: '2027-01-29' })],
    [bill(loan, { amountCents: 9_000 })],
    [bill(loan, { accountId: 'other-cash' })],
  ];
  for (const regular of scenarios) {
    const bills = [bill(card), ...regular, ...nextMonth];
    const result = forecastPortfolioDebtExtras(inputs({ bills, includedBillEvents: bills.map(baselineEvent) }));
    assert.deepEqual(result.events, []);
    assert.deepEqual(result.withheld, [{ date: plan.firstDate, reason: 'regular-due', debtName: loan.name }]);
  }
  const bills = [bill(card), bill(loan)];
  assert.deepEqual(forecastPortfolioDebtExtras(inputs({ bills, includedBillEvents: [baselineEvent(bills[0])] })).withheld,
    [{ date: plan.firstDate, reason: 'regular-due', debtName: loan.name }]);
});

test('an unresolved later minimum retains the earlier extra and prevents double-counting redirected cash', () => {
  const shortCard = { ...card, current_balance_cents: -13_000 };
  const longerLoan = { ...loan, current_balance_cents: -50_000 };
  const sooner = { ...plan, debts: [terms(card.id, 13_000), { ...terms(loan.id, 50_000), regularBill: loanBill }] };
  const first = [bill(card), bill(loan)];
  const stillDue = bill(card, { id: 'statement-2', date: '2027-02-26' });
  const next = bill(loan, { date: '2027-02-26' });
  const check = (bills) => forecastPortfolioDebtExtras(inputs({ plan: sooner, accounts: [shortCard, longerLoan, cash],
    end: '2027-02-28', bills, includedBillEvents: bills.filter(({ status }) => status === 'expected').map(baselineEvent) }));
  const unresolved = check([...first, stillDue, next]);
  const earlier = [[plan.firstDate, card.name, -3_000], [plan.firstDate, loan.name, -3_000]];
  assert.deepEqual(byAmount(unresolved), earlier);
  assert.deepEqual(unresolved.withheld, [{ date: '2027-02-28', reason: 'due-over-model', debtName: card.name }]);
  assert.deepEqual(byAmount(check([...first, { ...stillDue, status: 'skipped' }, next])),
    [...earlier, ['2027-02-28', loan.name, -16_000]]);
});

test('a settled statement and its reciprocal transfer count once, and a partial or pending payment pauses', () => {
  const paid = bill(card, { status: 'posted', paymentId: 'out', amountCents: 12_500,
    payments: [{ id: 'out', amountCents: 12_500, date: '2027-01-27' }] });
  const due = bill(loan);
  const pair = [entry('out', cash.id, -12_500, 'in'), entry('in', card.id, 12_500, 'out')];
  const base = { today: '2027-01-28', end: plan.firstDate, bills: [paid, due], includedBillEvents: [baselineEvent(due)] };
  const result = forecastPortfolioDebtExtras(inputs({ ...base, transactions: [...pair, ...pair] }));
  assert.deepEqual(byAmount(result), [[plan.firstDate, card.name, -3_500]]);
  assert.equal(result.paymentOffsetCents, 2_500);
  assert.equal(result.statementOffsetCents, 0);
  const inconsistent = forecastPortfolioDebtExtras(inputs({ ...base,
    bills: [bill(card, { status: 'posted', paymentId: 'out', payments: [{ id: 'out', amountCents: 10_000, date: '2027-01-27' }] }), due],
    transactions: pair,
  }));
  assert.deepEqual(inconsistent.withheld, [{ date: plan.firstDate, reason: 'payment-evidence', debtName: card.name }]);
  const partial = [entry('out', cash.id, -2_000, 'in'), entry('in', card.id, 2_000, 'out')];
  const underpaid = forecastPortfolioDebtExtras(inputs({ ...base, bills: [due], transactions: partial }));
  assert.deepEqual(underpaid.withheld, [{ date: plan.firstDate, reason: 'regular-due', debtName: card.name }]);
  for (const transactions of [[pair[1]], [{ ...pair[0], is_pending: true }, pair[1]]]) {
    const awaiting = forecastPortfolioDebtExtras(inputs({ ...base, bills: [due], transactions }));
    assert.deepEqual(awaiting.events, []);
    assert.deepEqual(awaiting.withheld, [{ date: plan.firstDate, reason: 'payment-evidence', debtName: card.name }]);
  }
});

test('uncertain overlaps and the same payment claimed for two debts never produce a partial month', () => {
  const due = bill(loan);
  const ambiguous = bill(card, { hasPossibleMatch: true });
  const matching = [ambiguous, due];
  const ambiguousResult = forecastPortfolioDebtExtras(inputs({ bills: matching, includedBillEvents: matching.map(baselineEvent) }));
  assert.deepEqual(ambiguousResult.withheld, [{ date: plan.firstDate, reason: 'payment-evidence', debtName: card.name }]);
  const extra = bill(loan, { id: 'unreviewed', name: 'Extra card payment', amountCents: 6_000 });
  const overlap = [bill(card), due, extra];
  const overlapResult = forecastPortfolioDebtExtras(inputs({ bills: overlap, includedBillEvents: overlap.map(baselineEvent) }));
  assert.deepEqual(overlapResult.withheld, [{ date: plan.firstDate, reason: 'payment-evidence', debtName: card.name }]);
  const receipt = { paymentId: 'out', status: 'posted', payments: [{ id: 'out', amountCents: 10_000, date: '2027-01-27' }] };
  const duplicated = forecastPortfolioDebtExtras(inputs({ today: '2027-01-28', bills: [bill(card, receipt), bill(loan, receipt)] }));
  assert.deepEqual(duplicated.events, []);
  assert.deepEqual(duplicated.withheld, [{ date: plan.firstDate, reason: 'payment-evidence', debtName: loan.name }]);
});

test('owning fresh current accounts in the same currency and reviewing distinct loan Bill bindings is required', () => {
  for (const [changes, issue] of [
    [{ accounts: [card, { ...loan, owner_user_id: 'someone else' }, cash] }, 'accounts'],
    [{ accounts: [card, { ...loan, currency: 'CAD' }, cash] }, 'accounts'],
    [{ accounts: [card, { ...loan, current_balance_cents: -27_999 }, cash] }, 'balance'],
    [{ accounts: [card, loan, { ...cash, is_hidden: true }] }, 'funding'],
    [{ verifiedFundingIds: new Set() }, 'funding'],
    [{ verifiedDebtIds: new Set([loan.id]) }, 'debt-freshness'],
    [{ today: plan.firstDate }, 'first-date'],
    [{ plan: { ...plan, firstDate: '2027-04-01' } }, 'terms'],
    [{ plan: { ...plan, debts: plan.debts.map((debt) => ({ ...debt, regularBill: loanBill })) } }, 'terms'],
  ]) {
    assert.deepEqual(forecastPortfolioDebtExtras(inputs(changes)), { issue });
  }
  const row = { id: loanBill.id, updated_at: loanBill.revision, name: '  Example   Auto Loan ', state: 'tracked',
    household_id: scope.householdId, user_id: scope.userId, account_id: cash.id, card_account_id: null, currency: 'USD' };
  assert.deepEqual(matchPortfolioRegularBill(loan, [row], cash.id), { kind: 'bill', name: row.name, regularBill: loanBill });
  assert.deepEqual(matchPortfolioRegularBill(loan, [row, { ...row, id: 'another' }], cash.id), { kind: 'ambiguous' });
  assert.deepEqual(matchPortfolioRegularBill(loan, [{ ...row, state: 'dismissed' }], cash.id), { kind: 'none' });
});
