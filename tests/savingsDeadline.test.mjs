import assert from 'node:assert/strict';
import test from 'node:test';

import { applySavingsEstimateChange, estimateSavingsGoal, planningMonthEnd, reviewSavingsDeadline, savingsGoalTrajectory } from '../packages/core/src/domain/planning.ts';

const goal = { id: 'goal', name: 'Goal', targetCents: 100_001, savedCents: 10_000, monthlyCents: 30_000, targetDate: null };
const today = '2027-12-29';

test('saving a reviewed device estimate changes only its date and monthly amount', () => {
  const change = { targetDate: '2028-02-29', monthlyCents: 45_001 };
  const renamed = { ...goal, name: 'Renamed goal' };
  const updated = applySavingsEstimateChange(renamed, goal, change);
  assert.deepEqual(updated, { ...renamed, ...change });
  assert.equal(applySavingsEstimateChange(updated, goal, change), updated);
  assert.throws(() => applySavingsEstimateChange(undefined, goal, change), /unavailable/);
  for (const edit of [{ savedCents: 20_000 }, { targetCents: 200_000 }, { monthlyCents: 40_000 }, { targetDate: today }]) {
    assert.throws(() => applySavingsEstimateChange({ ...goal, ...edit }, goal, change), /goal changed/);
  }
});

test('the deadline compares the current plan with the monthly amount needed, including leap month-ends', () => {
  const result = reviewSavingsDeadline(goal, today, '2028-02-29');
  assert.deepEqual(result, {
    status: 'behind', remainingCents: 90_001,
    firstContributionDate: '2028-01-31', lastContributionDate: '2028-02-29', contributionCount: 2,
    savedByDeadlineCents: 70_000, shortfallCents: 30_001, monthlyRequiredCents: 45_001,
  });
  const earlier = reviewSavingsDeadline(goal, today, '2028-02-28');
  assert.equal(earlier.contributionCount, 1);
  assert.equal(earlier.lastContributionDate, '2028-01-31');
  assert.equal(earlier.savedByDeadlineCents, 40_000);
  assert.equal(earlier.shortfallCents, 60_001);
  assert.equal(earlier.monthlyRequiredCents, 90_001);
});

test('a deadline today or before the first contribution requires the full remaining amount once', () => {
  const dueToday = reviewSavingsDeadline(goal, '2028-01-31', '2028-01-31');
  assert.equal(dueToday.status, 'due-today');
  assert.equal(dueToday.firstContributionDate, '2028-02-29');
  assert.equal(dueToday.contributionCount, 0);
  assert.equal(dueToday.savedByDeadlineCents, goal.savedCents);
  assert.equal(dueToday.monthlyRequiredCents, null);
  assert.equal(dueToday.shortfallCents, 90_001);
  const short = reviewSavingsDeadline(goal, today, '2028-01-26');
  assert.equal(short.status, 'before-first');
  assert.equal(short.lastContributionDate, null);
  assert.equal(short.monthlyRequiredCents, null);
  assert.equal(short.shortfallCents, 90_001);
});

test('a past date shows the current gap without making claims about historical savings', () => {
  const passed = reviewSavingsDeadline(goal, today, '2027-12-15');
  assert.equal(passed.status, 'past');
  assert.equal(passed.remainingCents, 90_001);
  assert.equal(passed.savedByDeadlineCents, null);
  assert.equal(passed.shortfallCents, null);
  assert.equal(passed.monthlyRequiredCents, null);
  const complete = reviewSavingsDeadline({ ...goal, savedCents: 110_000 }, today, '2027-12-15');
  assert.equal(complete.status, 'complete');
  assert.equal(complete.remainingCents, 0);
  assert.equal(complete.savedByDeadlineCents, null);
  assert.equal(complete.monthlyRequiredCents, null);
});

test('the on-track plan caps projected balances at the goal and unused monthly amounts do not inflate it', () => {
  const funded = reviewSavingsDeadline({ ...goal, monthlyCents: 50_000 }, today, '2028-02-29');
  assert.equal(funded.status, 'on-track');
  assert.equal(funded.monthlyRequiredCents, 45_001);
  assert.equal(funded.savedByDeadlineCents, goal.targetCents);
  assert.equal(funded.shortfallCents, 0);
  const zeroPlan = reviewSavingsDeadline({ ...goal, monthlyCents: 0 }, today, '2028-02-29');
  assert.equal(zeroPlan.status, 'behind');
  assert.equal(zeroPlan.savedByDeadlineCents, goal.savedCents);
  assert.equal(zeroPlan.shortfallCents, zeroPlan.remainingCents);
});

test('the legacy estimate and savings trajectory still use the reviewed month-end terms', () => {
  const planned = { ...goal, targetDate: '2028-02-29' };
  assert.deepEqual(estimateSavingsGoal(planned, today), {
    remainingCents: 90_001, progress: 10_000 / 100_001, months: 4, completionDate: '2028-04-30', targetMonthlyCents: 45_001,
  });
  assert.deepEqual(savingsGoalTrajectory(planned, today), [
    { date: today, valueCents: 10_000 },
    { date: '2028-02-29', valueCents: 70_000 },
    { date: '2028-03-31', valueCents: 100_000 },
    { date: '2028-04-30', valueCents: 100_001 },
  ]);
});

test('valid calendar limits and exact-cent arithmetic remain supported for long deadlines', () => {
  const distant = reviewSavingsDeadline(goal, today, '9999-12-31');
  assert.equal(distant.status, 'on-track');
  assert.equal(distant.lastContributionDate, '9999-12-31');
  assert.equal(distant.savedByDeadlineCents, goal.targetCents);
  assert.equal(distant.monthlyRequiredCents, 1);
  assert.equal(planningMonthEnd('9999-12-01'), '9999-12-31');
  const end = reviewSavingsDeadline(goal, '9999-12-30', '9999-12-31');
  assert.equal(end.status, 'before-first');
  assert.equal(end.firstContributionDate, null);
  assert.equal(estimateSavingsGoal(goal, '9999-12-30').completionDate, null);
});

test('invalid dates and invalid amounts do not produce a deadline review', () => {
  for (const date of ['2029-02-29', '2028-02-30', '0000-01-01', 'soon', '2028-2-28']) {
    assert.equal(reviewSavingsDeadline(goal, today, date), null);
  }
  assert.equal(reviewSavingsDeadline(goal, '2028-02-30', '2028-02-29'), null);
  for (const override of [{ targetCents: 0 }, { monthlyCents: -1 }, { savedCents: 0.5 }, { savedCents: Infinity }]) {
    assert.equal(reviewSavingsDeadline({ ...goal, ...override }, today, '2028-02-29'), null);
  }
});
