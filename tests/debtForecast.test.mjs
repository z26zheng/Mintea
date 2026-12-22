import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const library = new URL('../packages/core/src/domain/debtForecast.ts', import.meta.url).href;
const cashLibrary = new URL('../packages/core/src/domain/cashForecast.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const local = context.parentURL === library || context.parentURL === cashLibrary;
  return nextResolve(local && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
} });
const { describeDebtForecastPlan, forecastDebtExtras } = await import(library);
const { projectDailyCash } = await import(cashLibrary);
hooks.deregister();

const scope = { userId: 'reader', householdId: 'family' };
const common = {
  household_id: scope.householdId, owner_user_id: scope.userId, is_hidden: false,
  merged_into_account_id: null, deleted_at: null, currency: 'USD',
};
const debt = { ...common, id: 'card', type: 'credit', is_asset: false, name: 'Example Card', current_balance_cents: -28_000 };
const cash = { ...common, id: 'checking', type: 'depository', is_asset: true, name: 'Checking', current_balance_cents: 90_000 };
const plan = { ...scope, id: 'reviewed', currency: 'USD', debtAccountId: debt.id, fundingAccountId: cash.id,
  balanceCents: 28_000, aprBasisPoints: 0, minimumCents: 10_000, extraCents: 3_000, firstDate: '2027-01-31' };
const today = '2027-01-01';
const end = '2027-03-31';

function inputs(changes = {}) {
  return { plan, accounts: [debt, cash], verifiedFundingIds: new Set([cash.id]), verifiedDebtIds: new Set([debt.id]),
    bills: [], includedBillEvents: [], transactions: [], today, end, ...changes };
}

function bill(fields = {}) {
  const { id = 'statement', date = '2027-01-25', nominalDate = date, status = 'expected',
    cardAccountId = debt.id, amountCents = 10_000, accountId = cash.id, name = debt.name, payments = [], paymentId,
    hasPossibleMatch } = fields;
  return { date, nominalDate, status, amountCents, paymentId, hasPossibleMatch, bill: {
    id, name, payments, accountId, currency: 'USD', plan: { state: 'tracked', card_account_id: cardAccountId },
  } };
}

function entry(id, account, amount, pair, fields = {}) {
  return { id, account_id: account, currency: 'USD', household_id: scope.householdId, date: '2027-01-27',
    amount_cents: amount, is_hidden: false, is_pending: false, deleted_at: null, parent_id: null, has_splits: false,
    transfer_pair_id: pair, ...fields };
}

test('payoff extras use exact amortization and omit the regular minimum and smaller final payment', () => {
  const preview = describeDebtForecastPlan(plan, today);
  assert.deepEqual(preview.payments.map(({ date, paymentCents, extraCents }) => [date, paymentCents, extraCents]), [
    ['2027-01-31', 13_000, 3_000], ['2027-02-28', 13_000, 3_000], ['2027-03-31', 2_000, 0],
  ]);
  assert.equal(preview.payoffDate, '2027-03-31');
  assert.equal(preview.interestCents, 0);
  const projection = forecastDebtExtras(inputs());
  assert.deepEqual(projection.events.map(({ date, amountCents, kind }) => [date, amountCents, kind]), [
    ['2027-01-31', -3_000, 'debt-extra'], ['2027-02-28', -3_000, 'debt-extra'],
  ]);
  const forecast = { today, horizon: 90, startingCents: 90_000, everydayCents: 0 };
  const unchanged = projectDailyCash({ ...forecast, events: [] });
  const changed = projectDailyCash({ ...forecast, events: projection.events });
  assert.equal(unchanged.endingCents - changed.endingCents, 6_000);
});

test('an extra-only preview identifies unverified regular payments, including the smaller final installment', () => {
  const projection = forecastDebtExtras(inputs());
  assert.deepEqual(projection.missingRegularPayments, [
    { date: '2027-01-31', missingCents: 10_000 },
    { date: '2027-02-28', missingCents: 10_000 },
    { date: '2027-03-31', missingCents: 2_000 },
  ]);
  assert.deepEqual(projection.events.map(({ amountCents }) => amountCents), [-3_000, -3_000]);
});

test('regular coverage requires exact in-scope cash evidence and does not reuse a neighboring installment', () => {
  const january = bill({ amountCents: 9_999 });
  const february = bill({ id: 'regular', date: '2027-02-22', cardAccountId: null, amountCents: 10_000 });
  const march = bill({ id: 'march', date: '2027-03-30', amountCents: 2_000 });
  const toCash = (event) => ({
    id: `bill:${event.bill.id}:${event.nominalDate}`, date: event.date, name: event.bill.name,
    amountCents: -event.amountCents, kind: 'tracked-bill',
  });
  const expected = [january, february, march].map(toCash);
  const compare = (bills, includedBillEvents = expected) =>
    forecastDebtExtras(inputs({ bills, includedBillEvents })).missingRegularPayments;
  assert.deepEqual(compare([january, february, march]), [{ date: '2027-01-31', missingCents: 1 }]);
  const fullJanuary = { ...january, amountCents: 10_000 };
  assert.deepEqual(compare([fullJanuary, february, march], [toCash(fullJanuary), expected[1], expected[2]]), []);
  assert.deepEqual(compare([january, february, march], [expected[0], { ...expected[1], amountCents: -1 }, expected[2]]), [
    { date: '2027-01-31', missingCents: 1 }, { date: '2027-02-28', missingCents: 10_000 },
  ]);
  const nextMonth = bill({ id: 'early-february', date: '2027-02-01', amountCents: 10_000 });
  assert.deepEqual(compare([nextMonth, march], [toCash(nextMonth), expected[2]]), [
    { date: '2027-01-31', missingCents: 10_000 }, { date: '2027-02-28', missingCents: 10_000 },
  ]);
});

test('a scheduled statement and partial posted transfer cannot together prove the minimum was covered', () => {
  const transactions = [entry('out', cash.id, -9_999, 'in'), entry('in', debt.id, 9_999, 'out')];
  const statement = bill({ date: '2027-01-30', amountCents: 9_999 });
  const scheduled = { id: 'bill:statement:2027-01-30', date: statement.date, amountCents: -9_999, kind: 'tracked-bill' };
  const result = forecastDebtExtras(inputs({
    today: '2027-01-28', transactions, bills: [statement], includedBillEvents: [scheduled], end: plan.firstDate,
  }));
  assert.deepEqual(result.missingRegularPayments, [{ date: plan.firstDate, missingCents: 1 }]);
  assert.deepEqual(result.events, []);
});

test('a known statement offsets only the same month and leaves the base cash event intact', () => {
  const first = bill({ amountCents: 12_500 });
  const moved = bill({ id: 'moved', date: '2027-02-12', nominalDate: '2027-01-31', amountCents: 13_000 });
  const existing = [
    { id: 'bill:statement:2027-01-25', date: first.date, name: debt.name, amountCents: -12_500, kind: 'tracked-bill' },
    { id: 'bill:moved:2027-01-31', date: moved.date, name: debt.name, amountCents: -13_000, kind: 'tracked-bill' },
  ];
  const { events, withheld, statementOffsetCents } = forecastDebtExtras(inputs({ bills: [first, moved], includedBillEvents: existing }));
  assert.deepEqual(events.map(({ date, amountCents }) => [date, amountCents]), [['2027-01-31', -500]]);
  assert.deepEqual(withheld, [{ date: '2027-02-28', reason: 'statement' }]);
  assert.equal(statementOffsetCents, 5_500);
  const projection = projectDailyCash({ today, horizon: 90, startingCents: 90_000, everydayCents: 0, events: [...existing, ...events] });
  assert.equal(projection.endingCents, 64_000);
});

test('a statement just across the month boundary flags the nearest installment and leaves later extras independent', () => {
  const statement = bill({ date: '2027-02-01', amountCents: 13_000 });
  const { events, withheld, statementOffsetCents } = forecastDebtExtras(inputs({ bills: [statement] }));
  assert.deepEqual(events.map(({ date }) => date), ['2027-02-28']);
  assert.deepEqual(withheld, [{ date: '2027-01-31', reason: 'statement-needs-review' }]);
  assert.equal(statementOffsetCents, 0);
});

test('a debt plan starting at February month-end stays at month-end through a leap year', () => {
  const preview = describeDebtForecastPlan({ ...plan, firstDate: '2028-02-29', balanceCents: 40_000 }, '2028-02-01');
  assert.deepEqual(preview.payments.map(({ date }) => date), ['2028-02-29', '2028-03-31', '2028-04-30', '2028-05-31']);
  const fixedDay = describeDebtForecastPlan({ ...plan, firstDate: '2028-02-28', balanceCents: 40_000 }, '2028-02-01');
  assert.deepEqual(fixedDay.payments.map(({ date }) => date), ['2028-02-28', '2028-03-28', '2028-04-28', '2028-05-28']);
  assert.equal(describeDebtForecastPlan({ ...plan, firstDate: '9999-12-31' }, '9999-01-01'), null);
});

test('posted and pending paired payments and overlapping bills do not yield a second forecast payment', () => {
  const transfer = [
    entry('out', cash.id, -13_000, 'in', { is_pending: true }),
    entry('in', debt.id, 13_000, 'out', { is_pending: true }),
  ];
  const manual = bill({ id: 'manual', date: '2027-02-27', cardAccountId: null, name: 'Extra card payment', amountCents: 3_000 });
  const overlap = [{ id: 'bill:manual:2027-02-27', date: manual.date, amountCents: -3_000, kind: 'tracked-bill' }];
  const result = forecastDebtExtras(inputs({ today: '2027-01-29', transactions: transfer, bills: [manual], includedBillEvents: overlap }));
  assert.deepEqual(result.events, []);
  assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'posted-payment' }, { date: '2027-02-28', reason: 'overlapping-bill' }]);
  assert.equal(forecastDebtExtras(inputs({ today: '2027-01-29', transactions: transfer.slice(0, 1) })).events.length, 2,
    'a missing counterpart does not prove a payment to this debt');
});

test('paired payments offset only the amount above the regular payment and are counted once', () => {
  const payments = (cents) => [entry('out', cash.id, -cents, 'in'), entry('in', debt.id, cents, 'out')];
  for (const [paid, expected, offset] of [[100, 3_000, 0], [10_000, 3_000, 0], [12_500, 500, 2_500]]) {
    const pair = payments(paid);
    const result = forecastDebtExtras(inputs({ today: '2027-01-28', transactions: [...pair, ...pair] }));
    assert.deepEqual(result.events.map(({ amountCents }) => amountCents), [-expected, -3_000]);
    assert.equal(result.paymentOffsetCents, offset);
  }
});

test('a partial pending payment or ambiguous posting month pauses only the affected extra', () => {
  const pending = [entry('out', cash.id, -12_500, 'in', { is_pending: true }), entry('in', debt.id, 12_500, 'out')];
  const straddled = [entry('out', cash.id, -12_500, 'in', { date: '2026-12-31' }),
    entry('in', debt.id, 12_500, 'out', { date: '2027-01-27' })];
  for (const transactions of [pending, straddled]) {
    const result = forecastDebtExtras(inputs({ today: '2027-01-29', transactions }));
    assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'posted-payment' }]);
    assert.equal(result.paymentOffsetCents, 0);
    assert.deepEqual(result.events.map(({ date, amountCents }) => [date, amountCents]), [['2027-02-28', -3000]]);
  }
});

test('a linked posted statement and its exact paired payment never offset the same cash twice', () => {
  const posted = [entry('out', cash.id, -11_000, 'in'), entry('in', debt.id, 11_000, 'out')];
  const statement = bill({ status: 'posted', paymentId: 'in', payments: [{ id: 'in', amountCents: 11_000, date: '2027-01-27' }] });
  const result = forecastDebtExtras(inputs({ today: '2027-01-28', transactions: posted, bills: [statement] }));
  assert.deepEqual(result.events.map(({ amountCents }) => amountCents), [-2_000, -3_000]);
  assert.equal(result.paymentOffsetCents, 1_000);
  assert.equal(result.statementOffsetCents, 0);
});

test('conflicting amounts for the same payment receipt pause the affected extra', () => {
  const transactions = [entry('out', cash.id, -11_000, 'in'), entry('in', debt.id, 11_000, 'out')];
  const statement = bill({ status: 'posted', paymentId: 'in', payments: [{ id: 'in', amountCents: 12_000, date: '2027-01-27' }] });
  const result = forecastDebtExtras(inputs({ today: '2027-01-28', transactions, bills: [statement] }));
  assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'payment-evidence' }]);
  assert.deepEqual(result.events.map(({ date }) => date), ['2027-02-28']);
  assert.equal(result.paymentOffsetCents, 0);
});

test('an expected statement and a possibly overlapping paired payment do not invent an additional outflow', () => {
  const posted = [entry('out', cash.id, -11_000, 'in'), entry('in', debt.id, 11_000, 'out')];
  const statement = bill({ date: '2027-01-29', amountCents: 11_000 });
  const baseline = [{ id: 'bill:statement:2027-01-29', date: statement.date, amountCents: -11_000, kind: 'tracked-bill' }];
  const result = forecastDebtExtras(inputs({ today: '2027-01-28', transactions: posted, bills: [statement], includedBillEvents: baseline }));
  assert.deepEqual(result.events.map(({ date }) => date), ['2027-02-28']);
  assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'statement-needs-review' }]);
});

test('a skipped statement or unrelated bill of the same amount leaves the reviewed extra intact', () => {
  const skipped = bill({ status: 'skipped', amountCents: 13_000 });
  const unrelated = bill({ id: 'internet', date: '2027-01-30', cardAccountId: null, name: 'Internet', amountCents: 3_000 });
  const baseline = [{ id: 'bill:internet:2027-01-30', date: unrelated.date, amountCents: -3_000, kind: 'tracked-bill' }];
  const result = forecastDebtExtras(inputs({ bills: [skipped, unrelated], includedBillEvents: baseline }));
  assert.equal(result.events[0].amountCents, -3_000);
  assert.deepEqual(result.withheld, []);
});

test('an expected statement outside the cash account scope withholds and labels an unresolved overlap', () => {
  const statement = bill({ amountCents: 12_500, accountId: 'second-cash' });
  const result = forecastDebtExtras(inputs({ bills: [statement] }));
  assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'statement-needs-review' }]);
  assert.equal(result.statementOffsetCents, 0);
});

test('verified posted and overdue statements withhold extras even if the transfer is outside the selected cash scope', () => {
  const settled = bill({ status: 'posted', amountCents: 12_500, accountId: 'second-cash' });
  const overdue = bill({ id: 'late', date: '2027-01-20', amountCents: 12_500 });
  for (const reviewed of [settled, overdue]) {
    const result = forecastDebtExtras(inputs({ today: '2027-01-28', bills: [reviewed] }));
    assert.deepEqual(result.events.map(({ date }) => date), ['2027-02-28']);
    assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'statement' }]);
  }
});

test('forecast refuses stale balances, ownership changes, passed dates, and unverifiable funding', () => {
  assert.deepEqual(forecastDebtExtras(inputs({ accounts: [{ ...debt, current_balance_cents: -27_000 }, cash] })), { issue: 'balance' });
  assert.deepEqual(forecastDebtExtras(inputs({ accounts: [{ ...debt, owner_user_id: 'partner' }, cash] })), { issue: 'accounts' });
  assert.deepEqual(forecastDebtExtras(inputs({ accounts: [debt, { ...cash, currency: 'CAD' }] })), { issue: 'accounts' });
  assert.deepEqual(forecastDebtExtras(inputs({ accounts: [debt, { ...cash, is_hidden: true }] })), { issue: 'accounts' });
  assert.deepEqual(forecastDebtExtras(inputs({ verifiedFundingIds: new Set() })), { issue: 'funding' });
  assert.deepEqual(forecastDebtExtras(inputs({ today: plan.firstDate })), { issue: 'first-date' });
  assert.equal(describeDebtForecastPlan({ ...plan, minimumCents: 0, extraCents: 1, aprBasisPoints: 99_999 }, today), null);
});

test('an unchanged reviewed debt still needs a recent balance before it affects cash flow', () => {
  const statement = bill();
  const expected = { id: `bill:statement:${statement.nominalDate}`, date: statement.date,
    amountCents: -10_000, kind: 'tracked-bill' };
  const reviewed = { bills: [statement], includedBillEvents: [expected], end: plan.firstDate };

  assert.deepEqual(forecastDebtExtras(inputs({ ...reviewed, verifiedDebtIds: new Set() })), { issue: 'debt-freshness' });

  const refreshed = forecastDebtExtras(inputs(reviewed));
  assert.deepEqual(refreshed.missingRegularPayments, []);
  assert.deepEqual(refreshed.events.map(({ date, amountCents }) => [date, amountCents]), [[plan.firstDate, -3_000]]);
});

test('a regular minimum stays in Bills while an identified larger same-month amount prevents duplicate extras', () => {
  const event = (amountCents) => bill({ id: 'manual-loan', date: '2027-01-15', cardAccountId: null, amountCents });
  const compare = (amountCents) => forecastDebtExtras(inputs({
    bills: [event(amountCents)], includedBillEvents: [{ id: 'bill:manual-loan:2027-01-15' }],
  }));
  assert.equal(compare(10_000).events.length, 2);
  const covered = compare(13_000);
  assert.deepEqual(covered.withheld, [{ date: '2027-01-31', reason: 'overlapping-bill' }]);
  assert.deepEqual(covered.events.map(({ date }) => date), ['2027-02-28']);
});

test('a linked statement with possible posted matches pauses the extra even when the scheduled amount is the minimum', () => {
  const statement = bill({ date: '2027-01-30', hasPossibleMatch: true });
  const expected = { id: 'bill:statement:2027-01-30', date: statement.date, amountCents: -10_000, kind: 'tracked-bill' };
  const result = forecastDebtExtras(inputs({ today: '2027-01-28', bills: [statement], includedBillEvents: [expected] }));
  assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'statement-needs-review' }]);
  assert.deepEqual(result.events.map(({ date }) => date), ['2027-02-28']);
});

test('unpaired debt credits with the same currency pause the nearby extra while other currencies and debts stay out', () => {
  const credit = entry('credit', debt.id, 12_500, null);
  const compare = (transactions) => forecastDebtExtras(inputs({ today: '2027-01-28', transactions }));
  for (const possible of [credit, { ...credit, is_pending: true }, { ...credit, transfer_pair_id: 'not-found' }]) {
    const result = compare([possible]);
    assert.deepEqual(result.withheld, [{ date: '2027-01-31', reason: 'payment-evidence' }]);
    assert.deepEqual(result.events.map(({ date }) => date), ['2027-02-28']);
  }
  const irrelevant = [{ ...credit, currency: 'CAD' }, { ...credit, account_id: 'another-debt' }];
  assert.deepEqual(compare(irrelevant).withheld, []);
  assert.deepEqual(compare(irrelevant).events.map(({ amountCents }) => amountCents), [-3_000, -3_000]);
});

test('posted payments from another eligible cash account still count once against the debt', () => {
  const otherCash = { ...cash, id: 'other-cash' };
  const transactions = [entry('out', otherCash.id, -12_500, 'in'), entry('in', debt.id, 12_500, 'out')];
  const result = forecastDebtExtras(inputs({ today: '2027-01-28', accounts: [cash, debt, otherCash],
    transactions: [...transactions, ...transactions] }));
  assert.deepEqual(result.events.map(({ amountCents }) => amountCents), [-500, -3_000]);
  assert.equal(result.paymentOffsetCents, 2_500);
});

test('a verified payment above the modeled installment pauses later extras', () => {
  const transactions = [entry('out', cash.id, -14_000, 'in'), entry('in', debt.id, 14_000, 'out')];
  const posted = forecastDebtExtras(inputs({ today: '2027-01-28', transactions }));
  assert.deepEqual(posted.events, []);
  assert.deepEqual(posted.withheld, [{ date: '2027-01-31', reason: 'due-over-model' }]);

  const statement = bill({ amountCents: 14_000 });
  const expected = { id: 'bill:statement:2027-01-25', date: statement.date, amountCents: -14_000, kind: 'tracked-bill' };
  const planned = forecastDebtExtras(inputs({ bills: [statement], includedBillEvents: [expected] }));
  assert.deepEqual(planned.events, []);
  assert.deepEqual(planned.withheld, [{ date: '2027-01-31', reason: 'due-over-model' }]);
});
