import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const source = new URL('../packages/core/src/domain/savingsBudget.ts', import.meta.url).href;
const savingsDb = new URL('../packages/core/src/db/savingsGoals.ts', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const local = context.parentURL === source || context.parentURL === savingsDb;
  return nextResolve(local && specifier.startsWith('.') ? specifier + '.ts' : specifier, context);
} });
const { recordedSavingsForBudget, savingsBudgetAllocation, savingsBudgetMonthOffset, savingsBudgetTotals } = await import(source);
const {
  acknowledgeSavingsContribution, checkSavingsContribution, checkSyncedSavingsGoal, deleteSyncedSavingsGoal,
  fetchReviewedSavingsContributionActivity, fetchReviewedSavingsContributions, fetchSyncedSavingsGoals, findRecentSavingsContribution,
  checkSavingsContributionOccurrence, resolveSavingsContributionOccurrence, SavingsContributionReviewChanged,
  listUnreadSavingsContributions, recordReviewedSavingsContribution, reverseReviewedSavingsContribution, saveSyncedSavingsGoal,
  verifySavingsGoalWorkspace,
} = await import(savingsDb);
hooks.deregister();

const goal = { targetCents: 100_000, savedCents: 40_000, monthlyCents: 10_000 };
const month = '2028-02-01';
const today = '2028-02-10';
const timezone = 'America/Los_Angeles';

function receipt(id, created_at, amount_cents = 2_000, goal_id = 'goal') {
  return { id, created_at, amount_cents, goal_id };
}

test('reviewed Savings uses the exact household, goal, revision, request and receipt IDs', async () => {
  const signal = new AbortController().signal;
  const entry = receipt('entry', '2028-02-01T12:00:00.000Z', 1250);
  const request = 'contribution-original-request';
  const calls = [];
  const client = { rpc(name, input) {
    calls.push([name, input]);
    if (name === 'record_reviewed_savings_contribution') return {
      abortSignal(actual) { assert.equal(actual, signal); return this; },
      single: async () => ({
      data: { id: 'goal', household_id: 'home', name: 'Private savings', target_cents: 10_000, saved_cents: 1250,
        monthly_cents: 0, target_date: null, revision: 3 }, error: null,
    }) };
    if (name === 'list_unread_savings_contributions') return {
      order(key) { assert.equal(key, 'goal_id'); return this; },
      range(start) { assert.equal(start, 0); return this; },
      abortSignal(requestSignal) { assert.equal(requestSignal, signal); return { data: [entry], error: null }; },
    };
    assert.equal(name, 'acknowledge_savings_contribution');
    return { abortSignal(actual) { assert.equal(actual, signal); return { data: false, error: null }; } };
  } };
  const result = await recordReviewedSavingsContribution(client, { householdId: 'home', id: 'goal', revision: 2 }, 1250, request, signal);
  assert.equal(result.savedCents, 1250);
  assert.equal(result.revision, 3);
  assert.deepEqual(await listUnreadSavingsContributions(client, 'home', signal), [entry]);
  assert.equal(await acknowledgeSavingsContribution(client, 'home', 'goal', 'entry', signal), false);
  assert.deepEqual(calls, [
    ['record_reviewed_savings_contribution', {
      p_household_id: 'home', p_goal_id: 'goal', p_revision: 2, p_amount_cents: 1250, p_request_id: request,
    }],
    ['list_unread_savings_contributions', { p_household_id: 'home' }],
    ['acknowledge_savings_contribution', { p_household_id: 'home', p_goal_id: 'goal', p_contribution_id: 'entry' }],
  ]);
});

test('Savings refuses inconsistent receipts and malformed write responses', async () => {
  const first = receipt('one', '2028-02-01T12:00:00Z');
  for (const entries of [
    [first, { ...first, goal_id: 'two' }], [first, { ...first, id: 'two' }], [null],
    ...[{ id: '' }, { goal_id: null }, { amount_cents: -1 }, { amount_cents: 4.5 }, { created_at: 'missing' }]
      .map((change) => [{ ...first, ...change }]),
  ]) {
    const client = { rpc: () => ({
      order() { return this; }, range() { return this; },
      abortSignal: () => ({ data: entries, error: null }),
    }) };
    await assert.rejects(listUnreadSavingsContributions(client, 'home', new AbortController().signal), /receipt/i);
  }
  const mismatched = { id: 'goal', household_id: 'other', saved_cents: 1250, revision: 2 };
  const client = { rpc: () => ({ data: 'false', error: null, single: () => ({ data: mismatched, error: null }) }) };
  await assert.rejects(recordReviewedSavingsContribution(client, { householdId: 'home', id: 'goal', revision: 1 },
    1250, 'original-request'), /verify the updated goal/);
  assert.equal(await acknowledgeSavingsContribution(client, 'home', 'goal', 'one'), false);
});

test('Savings looks up a specific contribution request and validates the scalar response', async () => {
  const signal = new AbortController().signal;
  const id = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
  const scope = { householdId: 'home', id: 'goal' };
  const request = 'contribution-original-request';
  const client = (result) => ({ rpc(name, args) {
    assert.equal(name, 'check_savings_contribution');
    assert.deepEqual(args, { p_household_id: 'home', p_goal_id: 'goal', p_request_id: request, p_amount_cents: 1250 });
    return { abortSignal(actual) { assert.equal(actual, signal); return result; } };
  } });
  const check = (data, error = null) => checkSavingsContribution(client({ data, error }), scope, 1250, request, signal);
  assert.equal(await check(id), id);
  assert.equal(await check(null), null);
  await assert.rejects(check('unverified'), /verify the contribution status/);
  await assert.rejects(check(null, { code: '42501', message: 'No access' }), { code: '42501' });
  await assert.rejects(check(null, { code: 'MT410', message: 'Contribution reversed' }), { code: 'MT410' });
});

test('the reviewed Savings writer preserves missing RPC and reversed replay errors', async () => {
  for (const error of [{ code: 'PGRST202', message: 'Function unavailable' }, { code: 'MT410', message: 'Contribution reversed' }]) {
    const client = { rpc(name) {
      assert.equal(name, 'record_reviewed_savings_contribution');
      return { single: async () => ({ data: null, error }) };
    } };
    await assert.rejects(recordReviewedSavingsContribution(client, { householdId: 'home', id: 'goal', revision: 2 }, 1250, 'original-request'),
      { code: error.code });
  }
});

test('only eligible dated goal entries on the household calendar through today count', () => {
  const entries = [
    receipt('last-month', '2028-02-01T07:59:59.000Z', 500),
    receipt('first', '2028-02-01T08:00:00.000Z', 1_111),
    receipt('tonight', '2028-02-11T07:59:59.000Z', 2_223),
    receipt('tomorrow', '2028-02-11T08:00:00.000Z', 999),
  ];
  assert.equal(recordedSavingsForBudget(entries, 'goal', month, today, timezone), 3_334);
  assert.equal(recordedSavingsForBudget(entries, 'goal', month, today, 'UTC'), 1_611);
  assert.equal(recordedSavingsForBudget(entries, 'goal', '2028-03-01', today, timezone), null);
  assert.equal(recordedSavingsForBudget(entries, 'goal', '2028-01-01', today, timezone), null);
  assert.equal(recordedSavingsForBudget(entries, 'goal', month, today, 'invalid-zone'), null);
});

test('duplicate, mismatched or invalid journal evidence is not treated as zero progress', () => {
  for (const entries of [
    [receipt('one', '2028-02-01T12:00:00.000Z'), receipt('one', '2028-02-01T12:00:00.000Z')],
    [receipt('one', '2028-02-01T12:00:00.000Z', 500, 'someone-else')],
    [receipt('one', '2028-02-01T12:00:00.000Z', -500)],
    [receipt('one', '2028-02-01T12:00:00.000Z', 500.5)],
    [receipt('one', 'invalid')],
  ]) {
    assert.equal(recordedSavingsForBudget(entries, 'goal', month, today, timezone), null);
  }
  assert.equal(recordedSavingsForBudget([], 'goal', month, today, timezone), 0);
});

test('subtract remaining savings once from the budget and from cash that already excludes prior contributions', () => {
  const existing = savingsBudgetAllocation(goal, 0, 4_000);
  const another = savingsBudgetAllocation({ ...goal, monthlyCents: 6_000 }, 0, 0);
  assert.deepEqual(existing, { plannedCents: 10_000, creditedCents: 4_000, remainingCents: 6_000 });
  assert.deepEqual(savingsBudgetTotals([existing, another], 30_000, 20_000), {
    plannedCents: 16_000, creditedCents: 4_000, remainingCents: 12_000, roomAfterCents: 18_000, cashAfterCents: 8_000,
  });
  assert.equal(savingsBudgetTotals([existing], null, null).roomAfterCents, null);
  assert.equal(savingsBudgetTotals([existing], null, null).cashAfterCents, null);
  assert.equal(savingsBudgetTotals([existing], -4_000, 5_000).cashAfterCents, -1_000);
  assert.equal(savingsBudgetTotals([existing], -4_000, 5_000).roomAfterCents, -10_000);
});

test('an opening balance, an account balance, or a correction cannot automatically supply current-month credit', () => {
  assert.equal(savingsBudgetAllocation(goal, 0, null), null);
  assert.deepEqual(savingsBudgetAllocation(goal, 0, 0), { plannedCents: 10_000, creditedCents: 0, remainingCents: 10_000 });
  const corrected = { ...goal, savedCents: 2_000 };
  assert.equal(savingsBudgetAllocation(corrected, 0, 4_000), null);
  assert.deepEqual(savingsBudgetAllocation(corrected, 0, 1_250), {
    plannedCents: 10_000, creditedCents: 1_250, remainingCents: 8_750,
  });
});

test('withdrawal adjustments can only reduce verified additions, while device and linked goals use the confirmed balance', () => {
  const synced = { ...goal, savedCents: 24_000 };
  assert.equal(savingsBudgetAllocation(synced, 0, 8_500, 4_000), null);
  assert.equal(savingsBudgetAllocation(synced, 0, 4_001, 4_000), null);
  assert.equal(savingsBudgetAllocation(synced, 0, 1, 0), null);
  assert.equal(savingsBudgetAllocation(synced, 0, 0, NaN), null);
  assert.equal(savingsBudgetAllocation(synced, 0, 0, -1), null);
  assert.equal(savingsBudgetAllocation(synced, 1, null, 0), null);
  assert.equal(savingsBudgetAllocation(synced, 0, 4_000, 4_000).remainingCents, 6_000);
  assert.equal(savingsBudgetAllocation(synced, 0, 1_525, 4_000).remainingCents, 8_475);
  assert.equal(savingsBudgetAllocation(synced, 0, 0, 4_000).remainingCents, 10_000);
  assert.equal(savingsBudgetAllocation(synced, 0, 8_500, null).remainingCents, 1_500);
  assert.equal(savingsBudgetAllocation(synced, 0, 24_001, null), null);
});

test('current-month savings are capped by the goal gap before contributions, including a smaller final deposit', () => {
  assert.deepEqual(savingsBudgetAllocation({ ...goal, savedCents: 98_000 }, 0, 3_000), {
    plannedCents: 5_000, creditedCents: 3_000, remainingCents: 2_000,
  });
  assert.deepEqual(savingsBudgetAllocation({ ...goal, savedCents: 101_000 }, 0, 3_000), {
    plannedCents: 2_000, creditedCents: 2_000, remainingCents: 0,
  });
  assert.deepEqual(savingsBudgetAllocation(goal, 0, 15_000), {
    plannedCents: 10_000, creditedCents: 10_000, remainingCents: 0,
  });
  assert.deepEqual(savingsBudgetAllocation({ ...goal, savedCents: goal.targetCents }, 0, 0), {
    plannedCents: 0, creditedCents: 0, remainingCents: 0,
  });
});

test('futures start next month, cap the final plan, and do not apply current or future journal entries', () => {
  const nearlyDone = { ...goal, savedCents: 85_000 };
  assert.equal(savingsBudgetMonthOffset('2028-01-01', today), null);
  assert.equal(savingsBudgetMonthOffset('2028-02-02', today), null);
  assert.equal(savingsBudgetMonthOffset('2029-01-01', today), 11);
  assert.deepEqual([1, 2, 3].map((offset) => savingsBudgetAllocation(nearlyDone, offset, null).remainingCents), [10_000, 5_000, 0]);
  assert.equal(savingsBudgetAllocation(nearlyDone, 1, 0), null);
  assert.equal(savingsBudgetAllocation(nearlyDone, -1, 0), null);
  assert.equal(savingsBudgetAllocation(nearlyDone, 0.5, null), null);
});

test('unverified or out-of-range totals are withheld', () => {
  const allocation = savingsBudgetAllocation(goal, 0, 0);
  assert.equal(savingsBudgetTotals([], 0, 0), null);
  assert.equal(savingsBudgetTotals([allocation], Number.MIN_SAFE_INTEGER, 0), null);
  assert.equal(savingsBudgetTotals([allocation], 0, NaN), null);
  assert.equal(savingsBudgetTotals([{ ...allocation, remainingCents: 6_000 }], 0, 0), null);
});

test('the read-only preview verifies the owner and revision after reading every contribution page', async () => {
  const scope = { userId: 'me', householdId: 'my-household' };
  const selected = { id: 'goal', revision: 4 };
  const contribution = receipt('one', '2028-02-01T12:00:00.000Z');
  const controller = new AbortController();

  function clientFor({ revision, duplicate = false }) {
    let readCount = 0;
    return {
      rpc(name, input) {
        assert.equal(name, 'list_savings_contributions');
        assert.deepEqual(input, { p_household_id: 'my-household', p_goal_id: 'goal', p_after_id: readCount ? 'one' : null, p_limit: 500 });
        const data = !readCount || duplicate ? [contribution] : [];
        readCount += 1;
        return { abortSignal: (signal) => { assert.equal(signal, controller.signal); return { data, error: null }; } };
      },
      from(table) {
        assert.equal(table, 'savings_goals');
        assert.equal(readCount, 2);
        const filters = [];
        return {
          select(columns) { assert.equal(columns, 'revision'); return this; },
          eq(...filter) { filters.push(filter); return this; },
          abortSignal(signal) {
            assert.equal(signal, controller.signal);
            assert.deepEqual(filters, [['id', 'goal'], ['household_id', 'my-household'], ['owner_user_id', 'me']]);
            return { data: revision === null ? [] : [{ revision }], error: null };
          },
        };
      },
    };
  }

  assert.deepEqual(await fetchReviewedSavingsContributions(clientFor({ revision: 4 }), scope, selected, controller.signal), [contribution]);
  for (const revision of [5, null]) {
    await assert.rejects(fetchReviewedSavingsContributions(clientFor({ revision }), scope, selected, controller.signal), /goal changed/);
  }
  await assert.rejects(fetchReviewedSavingsContributions(clientFor({ revision: 4, duplicate: true }), scope, selected, controller.signal),
    /Incomplete contribution history/);
});

test('planned decision checks verify the owner, current revision and original occurrence and reject malformed results', async () => {
  const scope = { userId: 'me', householdId: 'home', id: 'goal', revision: 9 };
  const occurrence = { planId: 'original', amountCents: 500, dueOn: '2026-12-15', record: true };
  const signal = new AbortController().signal;
  const clientFor = (data, write = false) => ({
    rpc(name, args) {
      assert.equal(name, (write ? 'resolve' : 'check') + '_savings_contribution_plan_occurrence');
      assert.deepEqual(args, {
        ...(write ? { p_record: true } : { p_reader_id: 'me' }),
        p_household_id: 'home', p_goal_id: 'goal', p_revision: 9, p_plan_id: 'original', p_due_on: '2026-12-15', p_amount_cents: 500,
      });
      return { async abortSignal(actual) { assert.equal(actual, signal); return { data, error: null }; } };
    },
  });
  const check = (outcome) => checkSavingsContributionOccurrence(clientFor(outcome), scope, occurrence, signal);
  for (const outcome of ['recorded', 'skipped', 'reversed', 'open', 'changed']) assert.equal(await check(outcome), outcome);
  for (const bad of ['done', {}, 1, null, false]) await assert.rejects(check(bad));
  for (const bad of [false, null, 'true']) {
    await assert.rejects(resolveSavingsContributionOccurrence(clientFor(bad, true), scope, occurrence, signal));
  }
});

test('the scheduled repeat check requests only a scoped amount match and distinguishes a changed review from no match', async (t) => {
  t.mock.timers.enable({ apis: ['Date'], now: new Date('2028-02-10T13:20:00Z') });
  const scope = { userId: 'me', householdId: 'my-household', id: 'goal', revision: 4 };
  const signal = new AbortController().signal;
  const entry = { id: 'latest-match', created_at: '2028-02-09T13:20:00Z' };
  let reads = 0;
  function clientFor(result) {
    return {
      rpc(name, args) {
        reads++;
        assert.equal(name, 'find_recent_savings_contribution');
        assert.deepEqual(args, {
          p_reader_id: 'me', p_household_id: 'my-household', p_goal_id: 'goal', p_revision: 4,
          p_amount_cents: 2000, p_cutoff: '2028-02-09T13:20:00.000Z',
        });
        return { abortSignal(actual) {
          assert.equal(actual, signal);
          return { maybeSingle: async () => result };
        } };
      },
    };
  }

  const find = (result) => findRecentSavingsContribution(clientFor(result), scope, 2000, signal);
  assert.deepEqual(await find({ data: entry, error: null }), entry);
  assert.equal(await find({ data: null, error: null }), null);
  await assert.rejects(find({ data: null, error: { code: '40001' } }), SavingsContributionReviewChanged);
  await assert.rejects(find({ data: null, error: { code: '42501', message: 'Workspace access changed.' } }), /Workspace access changed/);
  await assert.rejects(find({ data: { ...entry, created_at: '2028-02-09T13:19:59Z' }, error: null }), /Couldn’t verify/);
  assert.equal(reads, 5);
});

test('contribution activity uses each journal entry’s own recorded timestamp and matches its original due date by ID', async () => {
  const scope = { userId: 'me', householdId: 'my-household' };
  const selected = { id: 'goal', revision: 4 };
  const recurring = receipt('one', '2028-02-09T12:00:00.000Z');
  const manual = receipt('two', '2028-02-01T12:00:00.000Z');
  const reversed = receipt('three', '2028-02-05T12:00:00.000Z');
  const reversedAt = '2028-02-06T12:00:00.000Z';
  const controller = new AbortController();
  const { signal } = controller;
  const historyRows = [
    { ...recurring, reversed_at: null, can_reverse: false },
    { ...reversed, reversed_at: reversedAt, can_reverse: false },
    { ...manual, reversed_at: null, can_reverse: true },
  ];
  const expected = [
    { ...recurring, dueOn: '2028-01-31', reversedAt: null, canReverse: false },
    { ...reversed, dueOn: null, reversedAt, canReverse: false },
    { ...manual, dueOn: null, reversedAt: null, canReverse: true },
  ];

  function clientFor({ decisions, error = null, revision = 4, historyError, laterError, rows = historyRows,
    onSchedule, onGoal, goalError = null, versioned = false }) {
    let datesRead = false;
    const reads = [];
    return {
      rpc(name, input) {
        const { p_after_id: cursor } = input;
        assert.deepEqual(input, { p_household_id: 'my-household', p_goal_id: 'goal', p_after_id: cursor, p_limit: 500 });
        if (name === 'list_savings_contribution_activity_v2' && !versioned) {
          return { abortSignal: () => ({ data: null, error: { code: 'PGRST202' } }) };
        }
        reads.push([name, cursor]);
        return { abortSignal(actual) {
          assert.equal(actual, signal);
          if (name === (versioned ? 'list_savings_contribution_activity_v2' : 'list_savings_contribution_activity')) {
            assert.equal(cursor, [null, 'one', 'two'][reads.length - 1]);
            const failure = cursor === null ? historyError : laterError;
            if (failure) return { data: null, error: failure };
            return { data: cursor === null ? rows.slice(0, 1) : cursor === 'one' ? rows.slice(1) : [], error: null };
          }
          assert.equal(name, 'list_savings_contributions');
          assert.equal(cursor, [null, 'two'][reads.length - 2]);
          return { data: cursor === null ? [recurring, manual] : [], error: null };
        } };
      },
      from(table) {
        const filters = [];
        const activity = table === 'savings_contribution_plan_entries';
        assert.ok(!versioned || !activity, 'The versioned history returns the verified scheduled date with each row.');
        return {
          select(columns) { assert.equal(columns, activity ? 'contribution_id,due_on' : 'revision'); return this; },
          eq(...filter) { filters.push(filter); return this; },
          in(column, ids) {
            assert.deepEqual([column, ids], ['contribution_id', historyError ? ['one', 'two'] : ['one', 'three', 'two']]);
            return this;
          },
          abortSignal(actual) {
            assert.equal(actual, signal);
            if (activity) {
              assert.deepEqual(filters, [['goal_id', 'goal']]);
              assert.equal(reads.length, 3);
              datesRead = true;
              if (onSchedule) return onSchedule();
              return { data: decisions, error };
            }
            assert.equal(table, 'savings_goals');
            assert.deepEqual(filters, [['id', 'goal'], ['household_id', 'my-household'], ['owner_user_id', 'me']]);
            assert.equal(datesRead, !versioned);
            onGoal?.();
            return { data: [{ revision }], error: goalError };
          },
        };
      },
    };
  }

  const decisions = [{ contribution_id: 'one', due_on: '2028-01-31' }];
  const versionedRows = historyRows.map((row) => ({ ...row, due_on: row.id === recurring.id ? '2028-01-31' : null }));
  assert.deepEqual(await fetchReviewedSavingsContributionActivity(clientFor({ versioned: true, rows: versionedRows }), scope, selected, signal), expected);
  const plannedCurrent = versionedRows.map((row) => ({ ...row, can_reverse: row.id === recurring.id }));
  assert.deepEqual(await fetchReviewedSavingsContributionActivity(clientFor({ versioned: true, rows: plannedCurrent }), scope, selected, signal),
    expected.map((row) => ({ ...row, canReverse: row.id === recurring.id })));
  const plannedFirst = historyRows.map((row) => ({ ...row, can_reverse: row.id === recurring.id }));
  assert.deepEqual(await fetchReviewedSavingsContributionActivity(clientFor({ decisions, rows: plannedFirst }), scope, selected, signal),
    expected.map((row) => ({ ...row, canReverse: false, undoUnavailable: true })));
  const readOnly = expected.map((row) => ({ ...row, dueOn: null, canReverse: false, datesUnavailable: true, undoUnavailable: true }));
  for (const rows of [historyRows, plannedFirst]) {
    for (const failure of [
      { error: { code: 'PGRST205' } }, { error: { code: '42501' } }, { error: { code: 'PGRST003' } },
      { onSchedule: async () => { throw new TypeError('Network unavailable'); } },
      { decisions: null }, { decisions: {} }, { decisions: [null] }, { decisions: [{ ...decisions[0], contribution_id: null }] },
      { decisions: [...decisions, ...decisions] }, { decisions: [...decisions, { ...decisions[0], contribution_id: 'unrelated' }] },
      { decisions: [{ ...decisions[0], due_on: '2028-02-31' }] }, { decisions: [{ ...decisions[0], due_on: ['2028-02-29'] }] },
    ]) {
      let checks = 0;
      const client = clientFor({ rows, ...failure, onGoal: () => checks++ });
      assert.deepEqual(await fetchReviewedSavingsContributionActivity(client, scope, selected, signal), readOnly);
      assert.equal(checks, 1);
    }
  }
  for (const historyError of [{ code: 'PGRST202' },
    { code: '42883', message: 'function public.list_savings_contribution_activity(uuid, uuid, integer, uuid) does not exist' }]) {
    assert.deepEqual(await fetchReviewedSavingsContributionActivity(clientFor({ decisions, historyError }), scope, selected, signal),
      [expected[0], expected[2]].map((row) => ({ ...row, canReverse: false, undoUnavailable: true })));
  }
  for (const historyError of [{ code: '42501' }, { code: 'PGRST205' }, { code: '42883', message: 'function other() does not exist' }]) {
    await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ historyError }), scope, selected, signal),
      { code: historyError.code });
  }
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ laterError: { code: 'PGRST202' } }), scope, selected, signal),
    { code: 'PGRST202' });
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ versioned: true, rows: versionedRows,
    laterError: { code: 'PGRST202' } }), scope, selected, signal), { code: 'PGRST202' });
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ versioned: true, rows: versionedRows,
    historyError: { code: '42501' } }), scope, selected, signal), { code: '42501' });
  for (const due_on of [undefined, '2028-02-31', ['2028-01-31']]) {
    const rows = [{ ...versionedRows[0], due_on }, ...versionedRows.slice(1)];
    await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ versioned: true, rows }), scope, selected, signal),
      /Incomplete contribution history/);
  }
  for (const patch of [{ goal_id: 'foreign-goal' }, { reversed_at: 'bad date' }, { reversed_at: reversedAt }, { can_reverse: 1 }]) {
    const rows = [historyRows[0], historyRows[1], { ...historyRows[2], ...patch }];
    await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ rows }), scope, selected, signal), /Incomplete contribution history/);
  }
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ decisions, revision: 5 }), scope, selected, signal),
    /goal changed/);
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ decisions: null, revision: 5 }), scope, selected, signal),
    /goal changed/);
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ decisions: null, goalError: { code: '42501' } }),
    scope, selected, signal), { code: '42501' });
  const aborted = Object.assign(new Error('Stop'), { name: 'AbortError' });
  for (const onSchedule of [() => { throw aborted; }, () => ({ error: aborted, data: null })]) {
    await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ onSchedule }), scope, selected, signal),
      { name: 'AbortError' });
  }
  const cancel = () => { controller.abort(); return { data: decisions, error: null }; };
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ onSchedule: cancel }), scope, selected, signal),
    { name: 'AbortError' });
  await assert.rejects(fetchReviewedSavingsContributionActivity(clientFor({ historyError: { code: 'PGRST202' } }), scope, selected, signal),
    { code: 'PGRST202' });
});

test('a later schedule batch failure preserves all activity and clears planned dates and Undo', async () => {
  const controller = new AbortController();
  const rows = Array.from({ length: 51 }, (_, i) => ({
    ...receipt(String(i).padStart(3, '0'), '2028-02-05T12:00:00Z'),
    reversed_at: i === 0 ? '2028-02-06T12:00:00Z' : null, can_reverse: i === 50,
  }));
  const batches = [];
  let goalChecks = 0;
  let scheduleError;
  const client = {
    rpc(name, input) {
      if (name === 'list_savings_contribution_activity_v2') {
        return { abortSignal: () => ({ data: null, error: { code: 'PGRST202' } }) };
      }
      assert.equal(name, 'list_savings_contribution_activity');
      return { abortSignal: () => ({ data: input.p_after_id === null ? rows : [], error: null }) };
    },
    from(table) {
      return {
        select() { return this; },
        eq() { return this; },
        in(_column, ids) { batches.push(ids); return this; },
        abortSignal(signal) {
          assert.equal(signal, controller.signal);
          if (table === 'savings_goals') {
            goalChecks++;
            return { data: [{ revision: 4 }], error: null };
          }
          if (batches.length === 1) return { data: [{ contribution_id: '050', due_on: '2028-02-01' }], error: null };
          return { data: null, error: { code: scheduleError } };
        },
      };
    },
  };
  const read = () => fetchReviewedSavingsContributionActivity(client, { householdId: 'home', userId: 'me' },
    { id: 'goal', revision: 4 }, controller.signal);
  for (const code of ['42501', 'PGRST205']) {
    scheduleError = code;
    batches.length = 0;
    goalChecks = 0;
    const activity = await read();
    assert.deepEqual(batches, [rows.map((row) => row.id).reverse().slice(0, 50), ['000']]);
    assert.equal(goalChecks, 1);
    assert.deepEqual(activity, rows.toReversed().map(({ reversed_at, can_reverse: _, ...row }) => ({
      ...row, reversedAt: reversed_at, canReverse: false, dueOn: null, datesUnavailable: true, undoUnavailable: true,
    })));
  }
});

test('reverse contribution sends the reviewed amount, revision and ID once with cancellation and preserves RPC errors', async () => {
  const signal = new AbortController().signal;
  const scope = { householdId: 'my-household', id: 'goal', revision: 9 };
  const contribution = { id: 'selected-entry', amount_cents: 1_250 };
  const calls = [];
  function reverse(result) {
    const client = { rpc(name, input) {
      calls.push([name, input]);
      return { abortSignal(actual) { assert.equal(actual, signal); return result; } };
    } };
    return reverseReviewedSavingsContribution(client, scope, contribution, signal);
  }
  assert.equal(await reverse({ data: true, error: null }), true);
  for (const data of [false, null, 'true', [true]]) {
    await assert.rejects(reverse({ data, error: null }), /verify the reversal/);
  }
  for (const code of ['40001', '42501', 'PGRST202']) {
    await assert.rejects(reverse({ data: null, error: { code, message: 'Could not reverse contribution' } }), { code });
  }
  assert.equal(calls.length, 8);
  assert.ok(calls.every(([name]) => name === 'reverse_reviewed_savings_contribution'));
  for (const [, input] of calls) {
    assert.deepEqual(input, { p_household_id: 'my-household', p_goal_id: 'goal', p_revision: 9,
      p_contribution_id: 'selected-entry', p_amount_cents: 1_250 });
  }
});

test('planned Undo sends the verified due date and never retries through the legacy RPC', async () => {
  const signal = new AbortController().signal;
  const scope = { householdId: 'my-household', id: 'goal', revision: 9 };
  const contribution = { id: 'selected-entry', amount_cents: 1_250, dueOn: '2028-01-31' };
  const calls = [];
  const client = { rpc(name, input) {
    calls.push([name, input]);
    return { abortSignal(actual) {
      assert.equal(actual, signal);
      return { data: null, error: { code: 'PGRST202' } };
    } };
  } };
  await assert.rejects(reverseReviewedSavingsContribution(client, scope, contribution, signal), { code: 'PGRST202' });
  await assert.rejects(reverseReviewedSavingsContribution(client, scope, { ...contribution, dueOn: '2028-02-31' }, signal),
    { code: '40001' });
  assert.deepEqual(calls, [['reverse_reviewed_savings_contribution_v2', {
    p_household_id: 'my-household', p_goal_id: 'goal', p_revision: 9, p_contribution_id: 'selected-entry',
    p_amount_cents: 1_250, p_due_on: '2028-01-31',
  }]]);
});

test('synced goals reject a funding snapshot from a different goal revision or household view', async () => {
  const goal = {
    id: 'goal', revision: 2, name: 'Repairs', target_cents: 10_000,
    saved_cents: 1_500, monthly_cents: 2_000, target_date: null,
  };
  const funding = {
    goal_id: 'goal', account_id: 'account', account_name: 'Savings', funding_status: 'available',
    allocated_cents: 3_000, observed_on: '2028-02-01', balance_basis: 'cash-available',
  };
  const controller = new AbortController();
  const scope = 'home';

  function clientFor(verified) {
    const steps = [];
    function page(result) {
      return {
        eq(column, value) {
          assert.deepEqual([column, value], ['household_id', scope]);
          return this;
        },
        order() { return this; },
        range(start, end) {
          assert.deepEqual([start, end], [0, 999]);
          return this;
        },
        abortSignal(signal) {
          assert.equal(signal, controller.signal);
          return { data: result, error: null };
        },
      };
    }
    return {
      from(name) {
        assert.equal(name, 'savings_goals');
        return { select(columns) {
          steps.push(columns);
          if (columns === '*') return page([goal]);
          assert.deepEqual(steps, ['*', 'funding', 'id,revision']);
          return page(verified);
        } };
      },
      rpc(name) {
        assert.equal(name, 'get_savings_goal_funding');
        steps.push('funding');
        return page([funding]);
      },
    };
  }

  const [verified] = await fetchSyncedSavingsGoals(clientFor([{ id: goal.id, revision: goal.revision }]), scope, controller.signal);
  assert.equal(verified.funding.allocatedCents, 3_000);
  assert.equal(verified.savedCents, 1_500);
  for (const latest of [[], [{ id: goal.id, revision: 3 }], [{ id: 'other-goal', revision: 2 }]]) {
    await assert.rejects(fetchSyncedSavingsGoals(clientFor(latest), scope, controller.signal), /Savings goals changed/);
  }
});

test('goal edits pass the abort signal, disable transport retries and bind save results to the reviewed workspace', async () => {
  const signal = new AbortController().signal;
  const scope = { userId: 'owner', householdId: 'home' };
  const goal = { id: 'goal-original-request', name: 'Repairs', targetCents: 10_000, savedCents: 500, monthlyCents: 200, targetDate: null };
  const row = { id: 'saved', owner_user_id: 'owner', household_id: 'home', create_request_id: goal.id,
    name: goal.name, target_cents: 10_000, saved_cents: 500, monthly_cents: 200, target_date: null, revision: 1 };
  const calls = [];
  function client(result, error = null) {
    return { rpc(name, args) {
      calls.push([name, args]);
      return {
        retry(enabled) { assert.equal(enabled, false); return this; },
        abortSignal(actual) {
          assert.equal(actual, signal);
          return name.startsWith('delete_') ? { data: null, error } : this;
        },
        single: async () => ({ data: result, error }),
      };
    } };
  }
  assert.equal((await saveSyncedSavingsGoal(client(row), goal, signal, scope)).id, 'saved');
  await assert.rejects(saveSyncedSavingsGoal(client({ ...row, household_id: 'elsewhere' }), goal, signal, scope),
    /verify the saved goal/);
  await deleteSyncedSavingsGoal(client(null), 'saved', 1, signal, scope);
  const editorArgs = {
    p_reader_id: 'owner', p_household_id: 'home', p_goal_id: null, p_revision: null,
    p_request_id: goal.id, p_name: goal.name, p_target_cents: 10_000, p_saved_cents: 500,
    p_monthly_cents: 200, p_target_date: null,
  };
  assert.deepEqual(calls[0], ['save_scoped_savings_goal', editorArgs]);
  assert.deepEqual(calls.at(-1), ['delete_scoped_savings_goal', {
    p_reader_id: 'owner', p_household_id: 'home', p_goal_id: 'saved', p_revision: 1,
  }]);
  await assert.rejects(saveSyncedSavingsGoal(client(null, { code: 'PGRST202', message: 'Missing scoped save' }), goal, signal, scope),
    { code: 'PGRST202' });
  await assert.rejects(deleteSyncedSavingsGoal(client(null, { code: 'PGRST202', message: 'Missing scoped delete' }), 'saved', 1, signal, scope),
    { code: 'PGRST202' });
  assert.deepEqual(calls.map(([name]) => name), [
    'save_scoped_savings_goal', 'save_scoped_savings_goal', 'delete_scoped_savings_goal',
    'save_scoped_savings_goal', 'delete_scoped_savings_goal',
  ]);
  await saveSyncedSavingsGoal(client(row), goal, signal);
  await deleteSyncedSavingsGoal(client(null), 'saved', 1, signal);
  const { p_reader_id, p_household_id, ...legacyArgs } = editorArgs;
  assert.deepEqual(calls.slice(-2), [
    ['save_savings_goal', legacyArgs], ['delete_savings_goal', { p_goal_id: 'saved', p_revision: 1 }],
  ]);
});

test('checking goal status reads a scoped goal directly and requires a current workspace', async () => {
  const signal = new AbortController().signal;
  const scope = { userId: 'owner', householdId: 'home' };
  const calls = [];
  const client = {
    from(table) {
      const filters = [];
      calls.push([table, filters]);
      return {
        select() { return this; },
        eq(...filter) { filters.push(filter); return this; },
        abortSignal(actual) { assert.equal(actual, signal); return this; },
        maybeSingle: async () => ({ data: table === 'savings_goals' ? null : { household_id: table === 'profiles' ? profileHousehold : 'home' }, error: null }),
      };
    },
  };
  let profileHousehold = 'home';
  await verifySavingsGoalWorkspace(client, scope, signal);
  assert.equal(await checkSyncedSavingsGoal(client, scope, { id: 'original-request', created: true }, signal), null);
  assert.equal(await checkSyncedSavingsGoal(client, scope, { id: 'goal', created: false }, signal), null);
  assert.deepEqual(calls, [
    ['profiles', [['id', 'owner']]],
    ['household_members', [['user_id', 'owner'], ['household_id', 'home']]],
    ['savings_goals', [['household_id', 'home'], ['owner_user_id', 'owner'], ['create_request_id', 'original-request']]],
    ['savings_goals', [['household_id', 'home'], ['owner_user_id', 'owner'], ['id', 'goal']]],
  ]);
  profileHousehold = 'other-home';
  await assert.rejects(verifySavingsGoalWorkspace(client, scope, signal), /Verify your savings workspace/);
});
