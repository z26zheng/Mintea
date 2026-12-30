import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import {
  changeSampleCategory, createSampleEdits, sampleAccounts, sampleBills, sampleBillSummary, sampleCashFlow, sampleContribution, sampleDate, sampleGoal, sampleHistory,
  sampleRows, sampleSpending, sampleStart, sampleSummary, sampleBudgetGroups, samplePurchase, sampleContributions, samplePace,
  sampleStoryEdits, sampleStoryLink, toggleSampleBill,
} from '../apps/mintea/lib/sample.ts';
import { budgetTotal } from '../packages/core/src/domain/budget.ts';
import { estimateSavingsGoal } from '../packages/core/src/domain/planning.ts';
import { addBillDays } from '../packages/core/src/domain/recurring.ts';

test('sample charts end at the same balances as accounts and month activity', () => {
  const history = sampleHistory();
  const last = history.at(-1);
  assert.equal(history[0].date, sampleStart);
  assert.equal(last.date, sampleDate);
  assert.equal(last.netCents, sampleSummary.netCents);
  assert.equal(last.liabilitiesCents, sampleSummary.liabilitiesCents);
  assert.equal(last.assetsCents, sampleSummary.assetsCents);
  assert.equal(last.netCents, sampleAccounts.reduce((sum, item) => sum + item.cents, 0));
  assert.equal(history.filter((point) => point.date >= '2026-06-01')
    .reduce((sum, point) => sum + point.cashFlowCents, 0), sampleCashFlow(sampleRows()).netCents);
  history.forEach((entry, index) => {
    assert.equal(entry.netCents, entry.assetsCents + entry.liabilitiesCents);
    assert.ok(entry.cashCents >= 0 && entry.liabilitiesCents <= 0 && entry.assetsCents >= entry.cashCents);
    if (index) assert.equal(Date.parse(entry.date) - Date.parse(history[index - 1].date), 86_400_000);
  });
});

test('categorizing the demo purchase affects planned amounts but never creates cash', () => {
  const initial = sampleRows();
  const edited = sampleRows({ 1: 'Groceries' });
  assert.equal(initial[0].category, 'Uncategorized');
  assert.equal(edited[0].category, 'Groceries');
  assert.equal(sampleCashFlow(edited).spendingCents, 276310);
  assert.deepEqual(sampleCashFlow(edited), sampleCashFlow(initial));
  const before = budgetTotal(sampleSpending(initial));
  const after = budgetTotal(sampleSpending(edited));
  assert.equal(before.remainingCents - after.remainingCents, 8642);
  assert.equal(after.spentCents, sampleCashFlow(edited).spendingCents);
  assert.equal(budgetTotal(sampleSpending(edited, { Groceries: 0 })).plannedCents, after.plannedCents - 55_000);
  assert.deepEqual(sampleRows(), initial);
  assert.equal(sampleRows({ 4: 'Shopping' })[3].category, 'Paycheck');
});

test('restoring a sample category removes only its assignment', () => {
  const assignments = { 1: 'Groceries', 2: 'Subscriptions', 4: 'Shopping' };
  const rows = sampleRows(assignments);
  const [cove, coffee, , paycheck] = rows;
  const limits = { Groceries: 60_000 };
  const restored = changeSampleCategory(assignments, cove, cove.originalCategory);
  const restoredRows = sampleRows(restored);
  assert.deepEqual(restored, { 2: 'Subscriptions', 4: 'Shopping' });
  assert.equal(assignments[1], 'Groceries');
  assert.equal(restoredRows[0].category, 'Uncategorized');
  assert.equal(restoredRows[1].category, 'Subscriptions');
  assert.deepEqual(sampleCashFlow(restoredRows), sampleCashFlow(rows));
  const allocated = budgetTotal(sampleSpending(rows, limits));
  const after = budgetTotal(sampleSpending(restoredRows, limits));
  assert.equal(after.plannedCents, allocated.plannedCents);
  assert.equal(after.remainingCents - allocated.remainingCents, 8_642);
  assert.deepEqual(changeSampleCategory(restored, coffee, coffee.originalCategory), { 4: 'Shopping' });
  assert.equal(paycheck.category, 'Paycheck');
  assert.equal(changeSampleCategory(restored, paycheck, 'Dining'), restored);
});

test('demo goals and calendar use the visible sample date', () => {
  assert.equal(sampleContribution('80000'), 80_000);
  for (const input of [undefined, '-100', '80000x', '90000', ['80000']]) {
    assert.equal(sampleContribution(input), 40_000);
  }
  assert.deepEqual(sampleContributions, [20_000, 40_000, 80_000]);
  assert.equal(samplePace(null, 4, '$400'), '');
  assert.equal(samplePace(1, 2, '$400'), '1 month at this pace. 1 month sooner than at $400 a month.');
  assert.equal(samplePace(3, 2, '$400'), '3 months at this pace. 1 month later than at $400 a month.');
  assert.deepEqual(sampleContributions.map((monthlyCents) =>
    estimateSavingsGoal({ ...sampleGoal, monthlyCents }, sampleDate).completionDate),
    ['2027-02-28','2026-10-31','2026-08-31']);
  const lastDay = addBillDays(sampleDate, 29);
  assert.equal(lastDay, '2026-07-19');
  assert.ok(sampleBills.every((item) => item.date >= sampleDate && item.date <= lastDay && item.bill.plan));
});

test('both calendar months reconcile to the same outstanding and marked-paid totals', () => {
  const paid = ['music', 'home', 'music', 'unknown'];
  const summary = sampleBillSummary(paid);
  assert.deepEqual(summary.upcoming.map((item) => item.bill.id), ['wifi', 'video']);
  assert.equal(summary.paidCount, 2);
  assert.equal(summary.paidCents, 186499);
  assert.equal(summary.dueCents, 7099);
  assert.equal(summary.paidCents + summary.dueCents, sampleBillSummary([]).dueCents);
  assert.deepEqual(sampleBillSummary(sampleBills.map(({ bill }) => bill.id)), {
    upcoming: [], dueCents: 0, paidCents: 193598, paidCount: 4,
  });
});

test('resetting the demo restores each editable area and clears a deep-linked goal contribution', () => {
  const session = createSampleEdits('80000');
  session.assignments['1'] = 'Groceries';
  session.limits.Groceries = 30_000;
  session.paid.push(sampleBills[0].bill.id);
  assert.equal(session.monthlyCents, 80_000);
  assert.equal(sampleRows(session.assignments)[0].category, 'Groceries');
  const reset = createSampleEdits();
  assert.deepEqual(reset, { assignments: {}, limits: {}, paid: [], monthlyCents: sampleGoal.monthlyCents });
  assert.equal(sampleRows(reset.assignments)[0].category, 'Uncategorized');
  assert.equal(sampleSpending(sampleRows(reset.assignments), reset.limits).find((item) => item.category === 'Groceries').plannedCents, 55_000);
});

test('landing decisions carry into the fictional household and the visible category rows reconcile exactly', () => {
  const edits = createSampleEdits();
  const total = () => {
    const all = sampleSpending(sampleRows(edits.assignments));
    const rows = sampleBudgetGroups(all);
    assert.equal(rows.length, 3);
    assert.deepEqual(budgetTotal(rows), budgetTotal(all));
    return budgetTotal(rows).remainingCents;
  };
  assert.equal(total(), 86_832);
  edits.assignments[samplePurchase.id] = 'Groceries';
  assert.equal(total(), 78_190);
  edits.paid = toggleSampleBill(edits.paid, 'music');
  assert.deepEqual(toggleSampleBill(edits.paid, 'music'), []);
  edits.paid = toggleSampleBill(edits.paid, 'wifi');
  edits.monthlyCents = 80_000;
  for (const section of ['goal', 'budget', 'bills', 'accounts', 'activity', 'report']) {
    const params = new URL(sampleStoryLink(section, edits), 'https://example.org').searchParams;
    assert.equal(params.get('section'), section);
    assert.deepEqual(sampleStoryEdits(Object.fromEntries(params)), edits);
  }
  assert.deepEqual(sampleStoryEdits({ section: 'review', basket: '1', paid: 'music', monthly: '80000' }), createSampleEdits());
  for (const paid of [['music'], 'music,unknown', 'music,music', 'a'.repeat(1000)]) {
    assert.deepEqual(sampleStoryEdits({ section: 'bills', paid, basket: ['1'], monthly: '30000' }), createSampleEdits());
  }
  assert.equal(sampleStoryLink('budget', { ...createSampleEdits(), paid: ['unrelated'], assignments: { 1: 'untrusted' } }), '/preview?section=budget');
});

test('demo holds edits in memory and contains no database, storage or bank action', async () => {
  for (const file of ['lib/sample.ts', 'lib/sampleBudget.ts', 'lib/samplePreviewNavigation.ts', 'app/preview.tsx', 'app/preview.native.tsx',
    'components/sample/LisbonSkyline.web.tsx', 'components/sample/NativeSampleHousehold.tsx', 'components/sample/SampleBillCalendar.tsx', 'components/BillCalendar.tsx',
    'components/landing/LandingPage.tsx', 'components/sample/SampleBalanceCard.tsx',
    'components/landing/FeatureExamples.web.tsx', 'components/landing/FeatureIndex.web.tsx',
    'components/landing/FeatureMotion.web.tsx', 'components/landing/FeatureJournal.web.tsx', 'components/landing/featureGuide.ts',
    'components/landing/LandingPage.web.tsx', 'components/landing/PurchasePlanner.web.tsx', 'components/landing/MoneyStories.web.tsx', 'components/landing/HowItWorks.web.tsx']) {
    const text = await readFile(new URL('../apps/mintea/' + file, import.meta.url), 'utf-8');
    assert.doesNotMatch(text, /useClient\(|useQuery\(|useMutation\(|AsyncStorage|localStorage|\.rpc\(|fetch\(|PlaidLink/);
  }
});
