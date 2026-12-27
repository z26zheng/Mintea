import assert from 'node:assert/strict';
import test from 'node:test';
import { describeIrregularBudget, planIrregularBudgetRepeat } from '../packages/core/src/domain/budget.ts';
import { formatMoney } from '../packages/core/src/domain/money.ts';
import { budgetFundingLabel } from '../apps/mintea/components/budget/budgetFundingLabel.ts';

test('a quarterly property-tax repeat states the exact first-month contribution without a plural period', () => {
  const cycles = planIrregularBudgetRepeat({
    startMonth: '2026-12-01', dueMonth: '2027-02-01', targetCents: 10101, openingCents: 2000,
  }, 'quarterly', 3);
  assert.deepEqual(cycles.map((cycle) => budgetFundingLabel(describeIrregularBudget(cycle), formatMoney)), [
    'Set aside $27.01 in the first month, then $27.00 each month after that.',
    'Set aside $33.67 each month.',
    'Set aside $33.67 each month.',
  ]);
});

test('single-month, fully funded, and uneven multi-month contributions read naturally', () => {
  assert.equal(budgetFundingLabel({ months: 1, baseCents: 350, extraCentMonths: 0 }, formatMoney),
    'Set aside $3.50.');
  assert.equal(budgetFundingLabel({ months: 6, baseCents: 0, extraCentMonths: 0 }, formatMoney), 'Fully set aside.');
  assert.equal(budgetFundingLabel({ months: 3, baseCents: 999, extraCentMonths: 2 }, formatMoney),
    'Set aside $10.00 each month for the first 2 months, then $9.99 in the final month.');
  assert.equal(budgetFundingLabel({ months: 3, baseCents: 0, extraCentMonths: 1 }, formatMoney),
    'Set aside $0.01 in the first month.');
});
