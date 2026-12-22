import assert from 'node:assert/strict';
import test from 'node:test';

import { savingsGoalForProjection } from '../packages/core/src/domain/savingsFunding.ts';
import { estimateSavingsGoal, savingsGoalTrajectory } from '../packages/core/src/domain/planning.ts';

const goal = {
  id: 'goal', name: 'Emergency fund', targetCents: 90000, savedCents: 50000, monthlyCents: 20000, targetDate: null,
};
const funding = {
  accountId: 'account', accountName: 'Savings', status: 'available',
  allocatedCents: 60000, observedOn: '2026-12-21', basis: 'cash-available',
};

test('a linked projection uses only the live allocation and reacts to withdrawals', () => {
  assert.equal(savingsGoalForProjection(goal).savedCents, 50000);
  const linked = savingsGoalForProjection(goal, funding);
  assert.equal(linked.savedCents, 60000);
  assert.equal(estimateSavingsGoal(linked, '2026-12-21').months, 2);
  const afterWithdrawal = savingsGoalForProjection(goal, { ...funding, allocatedCents: 30000 });
  assert.equal(afterWithdrawal.savedCents, 30000);
  assert.equal(estimateSavingsGoal(afterWithdrawal, '2026-12-21').months, 3);
  assert.equal(savingsGoalForProjection(goal, { ...funding, allocatedCents: 100000 }).savedCents, 90000);
  assert.equal(goal.savedCents, 50000);
});

test('a paused source never falls back to the historical manual amount', () => {
  assert.equal(savingsGoalForProjection(goal, { ...funding, status: 'account-unavailable', allocatedCents: null }), null);
  assert.equal(savingsGoalForProjection(goal, { ...funding, status: 'balance-unavailable', allocatedCents: null }), null);
  assert.equal(savingsGoalForProjection(goal, { ...funding, allocatedCents: 0 }).savedCents, 0);
  assert.equal(savingsGoalForProjection(goal, { ...funding, allocatedCents: 0.5 }), null);
});

test('goal trajectories preserve month-end assumptions and cap the final contribution', () => {
  const linked = savingsGoalForProjection(goal, { ...funding, allocatedCents: 30000 });
  assert.deepEqual(savingsGoalTrajectory(linked, '2027-12-21'), [
    { date: '2027-12-21', valueCents: 30000 },
    { date: '2028-01-31', valueCents: 50000 },
    { date: '2028-02-29', valueCents: 70000 },
    { date: '2028-03-31', valueCents: 90000 },
  ]);
  assert.deepEqual(savingsGoalTrajectory({ ...goal, monthlyCents: 0 }, '2027-12-21'), []);
});
