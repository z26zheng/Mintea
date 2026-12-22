import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const domain = new URL('../packages/core/src/domain/budget.ts', import.meta.url);
const review = new URL('../apps/mintea/components/budget/weeklyBudgetReview.ts', import.meta.url);
const adapter = `
  export * from '${domain.href}';
  export const fetchCategoryGroups = (client) => client.read('groups');
  export const fetchCategories = (client) => client.read('categories');
  export const fetchBudgetMonthCap = (client, ...scope) => client.read('cap', ...scope);
  export const fetchBudgetPlans = (client, ...scope) => client.read('plans', ...scope);
  export const fetchIrregularBudgetTargets = (client, ...scope) => client.read('targets', ...scope);
  export const fetchBudgetSpending = (client, ...scope) => client.read('spending', ...scope);
  export const fetchWeeklyBudgetReviewRevision = (client, ...scope) => client.read('revision', ...scope);
  export const saveReviewedWeeklyBudgetCap = (client, input) => client.save(input);
  export const buildCategoryTree = (groups, categories) => groups.map(group => ({ ...group, categories }));
`;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  if (specifier === '@mintea/core' && context.parentURL === review.href) {
    return { url: `data:text/javascript,${encodeURIComponent(adapter)}`, shortCircuit: true };
  }
  return nextResolve(specifier, context);
} });
const { applyReviewedWeeklyTarget, fetchReviewedWeeklyTarget } = await import(review.href);
hooks.deregister();

const householdId = 'household';
const viewerId = 'viewer';
const scope = { householdId, viewerId };
const month = '2026-12-01';
const today = '2026-12-23';
const week = '2026-12-21';
const cap = { cap_cents: 7_000, updated_at: 'first-cap-revision' };
const plans = [{ month, category_id: 'groceries', planned_cents: 4_025, bucket_type: 'flexible' }];
const activity = [{ id: 'groceries', amountCents: 2_024, transactions: [{ date: '2026-12-21', amount_cents: -2_024 }] }];
const revision = (value, viewer = viewerId) => ({ revision: value, reportingDay: today, viewerId: viewer });

function fixture(overrides = {}) {
  const calls = [];
  const responses = {
    groups: [{ household_id: householdId, type: 'expense' }],
    categories: [{ id: 'groceries', system_key: null, exclude_from_budget: false }], revision: revision('first'),
    cap, plans, targets: [], spending: { rows: activity, truncated: false }, ...overrides,
  };
  return { calls, responses, client: {
    async read(key, ...params) {
      calls.push([key, ...params]);
      const data = responses[key];
      return typeof data === 'function' ? data() : data;
    },
    async save(input) {
      calls.push(['save', input]);
      if (responses.saveError) throw responses.saveError;
    },
  } };
}

test('preview brackets its reads with a matching revision and commits only that review', async () => {
  const { client, calls } = fixture();
  const approved = await fetchReviewedWeeklyTarget(client, scope, month, week, 1_400);
  assert.equal(approved.preview.proposal.capCents, 6_200);
  assert.deepEqual(calls.at(0), ['revision', householdId, month]);
  assert.deepEqual(calls.at(-1), ['revision', householdId, month]);
  assert.deepEqual(calls.find(([key]) => key === 'spending'), ['spending', month, today, 'personal', householdId]);
  assert.equal(await applyReviewedWeeklyTarget(client, scope, approved), null);
  assert.deepEqual(calls.at(-1), ['save', {
    householdId, month, capCents: 6_200, revision: 'first', expectedCapCents: 7_000, expectedCapRevision: 'first-cap-revision',
  }]);
});

test('a plan change during the preview restarts the reads with a fresh revision', async () => {
  let revisionReads = 0;
  const { client, calls } = fixture({ revision: () => revision(++revisionReads === 1 ? 'first' : 'second') });
  const approved = await fetchReviewedWeeklyTarget(client, scope, month, week, 1_400);
  assert.equal(approved.revision, 'second');
  assert.equal(calls.filter(([key]) => key === 'plans').length, 2);
  assert.equal(calls.some(([key]) => key === 'save'), false);
});

test('a weekly review crossing New Year still applies to its opened month and reloads spending at the new reporting cutoff', async () => {
  let revisionReads = 0;
  const { client, calls } = fixture({ revision: () => ++revisionReads === 1
    ? { ...revision('before-midnight'), reportingDay: '2026-12-30' }
    : { ...revision('after-midnight'), reportingDay: '2027-01-01' } });
  const approved = await fetchReviewedWeeklyTarget(client, scope, month, '2026-12-28', 1400);
  assert.equal(approved.preview.month, month);
  assert.equal(approved.preview.week.start, '2026-12-28');
  assert.equal(approved.preview.week.end, '2026-12-31');
  assert.deepEqual(calls.filter(([key]) => key === 'spending'), [
    ['spending', month, '2026-12-30', 'personal', householdId],
    ['spending', month, '2027-01-01', 'personal', householdId],
  ]);
  assert.equal(await applyReviewedWeeklyTarget(client, scope, approved), null);
  assert.equal(calls.at(-1)[1].month, month);
});

test('an atomic save conflict returns an updated review without retrying the write', async () => {
  const { client, calls, responses } = fixture();
  const approved = await fetchReviewedWeeklyTarget(client, scope, month, week, 1_400);
  responses.saveError = Object.assign(new Error('review changed'), { code: '40001' });
  responses.revision = revision('second');
  responses.plans = [{ ...plans[0], bucket_type: 'fixed' }];
  const changed = await applyReviewedWeeklyTarget(client, scope, approved);
  assert.equal(changed.revision, 'second');
  assert.equal(changed.preview.proposal.capCents, 10_225);
  assert.deepEqual(changed.preview.week.start, week);
  assert.equal(calls.filter(([key]) => key === 'save').length, 1);
});

test('partial data or a changed viewer prevents preview and write', async () => {
  for (const overrides of [
    { spending: { rows: activity, truncated: true } },
    { revision: revision('first', 'different-viewer') },
  ]) {
    const { client, calls } = fixture(overrides);
    await assert.rejects(fetchReviewedWeeklyTarget(client, scope, month, week, 1_400));
    assert.equal(calls.some(([key]) => key === 'save'), false);
  }
});
