import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const core = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const local = context.parentURL?.startsWith(core) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts');
  return nextResolve(local ? `${specifier}.ts` : specifier, context);
} });
const { fetchBillPaymentChoices, fetchBillTracking, fetchReviewedBillPaymentCandidates,
  fetchReviewedBillPaymentMatches, saveReviewedBillPaymentMatch } =
  await import(new URL('db/recurring.ts', core));
hooks.deregister();

const scope = { userId: 'reader', householdId: 'home' };
const signal = new AbortController().signal;
const revision = '2026-12-21T12:00:00Z';
const match = { bill_id: 'bill', nominal_date: '2026-12-23', payment_id: 'entry', payment_date: '2026-12-21', amount_cents: 1500,
  plan_revision: revision, occurrence_revision: null, payment_revision: revision, review_token: 'opaque-proof', payment_description: 'Payment' };

test('the candidate read is occurrence-scoped and keeps its cancellation signal', async () => {
  const clientFor = (rows) => ({ rpc(name, input) {
    assert.equal(name, 'list_reviewed_bill_payment_candidates');
    assert.deepEqual(input, { p_household_id: 'home', p_bill_id: 'bill', p_nominal_date: match.nominal_date, p_limit: 25 });
    return { abortSignal(actual) { assert.equal(actual, signal); return { data: rows, error: null }; } };
  } });
  const fetch = (rows) => fetchReviewedBillPaymentCandidates(clientFor(rows), scope, match.bill_id, match.nominal_date, signal);
  assert.deepEqual(await fetch([match]), [match]);
  for (const rows of [[{ ...match, bill_id: 'another' }], [{ ...match, amount_cents: -1500 }], [match, match]]) {
    await assert.rejects(fetch(rows), /verify/);
  }
});

const choicePlan = { id: match.bill_id, user_id: scope.userId, household_id: scope.householdId, account_id: 'private-checking' };
const payment = (id, overrides = {}) => ({ ...match, payment_id: id, ...overrides });
const detailsFor = (candidate, notes = null, original_description = null) =>
  ({ id: candidate.payment_id, updated_at: candidate.payment_revision, notes, original_description });

function paymentChoiceClient(candidates, { details = [], detailError = null, expectedSignal = signal,
  onCandidates = () => {}, onDetails = () => {} } = {}) {
  const filters = [];
  const reads = [];
  const client = {
    rpc(name, args) {
      reads.push(name);
      assert.equal(name, 'list_reviewed_bill_payment_candidates');
      assert.deepEqual(args, { p_household_id: scope.householdId, p_bill_id: choicePlan.id, p_nominal_date: match.nominal_date, p_limit: 25 });
      return { abortSignal(actual) {
        assert.equal(actual, expectedSignal);
        onCandidates();
        return { data: candidates, error: null };
      } };
    },
    from(table) {
      reads.push(table);
      assert.equal(table, 'transactions');
      return {
        select(fields) { filters.push(['select', fields]); return this; },
        in(column, values) { filters.push(['in', column, values]); return this; },
        eq(column, value) { filters.push(['eq', column, value]); return this; },
        is(column, value) { filters.push(['is', column, value]); return this; },
        lt(column, value) { filters.push(['lt', column, value]); return this; },
        abortSignal(actual) {
          assert.equal(actual, expectedSignal);
          onDetails();
          return { data: details, error: detailError };
        },
      };
    },
  };
  return { client, filters, reads };
}

test('only ambiguous bill payment choices read notes, and uniquely identifying labels preserve reviewed proofs', async () => {
  const first = payment('first');
  const second = payment('second', { payment_description: '  payment\t ' });
  const dated = payment('other-date', { payment_date: '2026-12-20' });
  const otherAmount = payment('other-amount', { amount_cents: 1600 });
  const original = payment('third');
  const fixture = paymentChoiceClient([first, dated, otherAmount, second, original], { details: [
    detailsFor(first, '  Winter   invoice  ', 'Original charge'),
    detailsFor(second, 'Shared note', 'Building maintenance'),
    detailsFor(original, 'Annual renewal', 'Shared NOTE'),
  ] });
  assert.deepEqual(await fetchBillPaymentChoices(fixture.client, scope, choicePlan, match.nominal_date, signal), [
    { ...first, distinction: 'Winter invoice' }, dated, otherAmount,
    { ...second, distinction: 'Building maintenance' }, { ...original, distinction: 'Annual renewal' },
  ]);
  assert.deepEqual(fixture.reads, ['list_reviewed_bill_payment_candidates', 'transactions']);
  assert.deepEqual(fixture.filters, [
    ['select', 'id,updated_at,notes,original_description,funding:accounts!transactions_account_id_fkey!inner()'],
    ['in', 'id', ['first', 'second', 'third']],
    ['eq', 'household_id', scope.householdId], ['eq', 'account_id', choicePlan.account_id],
    ['eq', 'funding.household_id', scope.householdId], ['eq', 'funding.owner_user_id', scope.userId],
    ['eq', 'funding.visibility', 'private'], ['eq', 'funding.is_hidden', false],
    ['is', 'funding.deleted_at', null], ['is', 'funding.merged_into_account_id', null],
    ['is', 'deleted_at', null], ['eq', 'is_hidden', false], ['eq', 'is_pending', false],
    ['is', 'parent_id', null], ['is', 'transfer_pair_id', null], ['lt', 'amount_cents', 0],
  ]);
});

test('identical verified details stay indistinguishable, and distinct choices need no extra read', async () => {
  const first = payment('first');
  const second = payment('second');
  const other = payment('other', { payment_description: 'Someone else' });
  const fixture = paymentChoiceClient([second, first, other], { details: [
    detailsFor(first, 'Same memo', 'PAYMENT'), detailsFor(second, 'same\n memo', '   Payment '),
  ] });
  assert.deepEqual(await fetchBillPaymentChoices(fixture.client, scope, choicePlan, match.nominal_date, signal), [
    { ...second, indistinguishable: true }, { ...first, indistinguishable: true }, other,
  ]);

  const distinct = paymentChoiceClient([first, other]);
  const choices = await fetchBillPaymentChoices(distinct.client, scope, choicePlan, match.nominal_date, signal);
  assert.deepEqual(choices, [first, other]);
  assert.deepEqual(distinct.reads, ['list_reviewed_bill_payment_candidates']);
  for (const changed of [{ user_id: 'other-user' }, { household_id: 'other-home' }, { account_id: null }]) {
    const outOfScope = paymentChoiceClient([first, other]);
    assert.deepEqual(await fetchBillPaymentChoices(outOfScope.client, scope, { ...choicePlan, ...changed }, match.nominal_date, signal), []);
    assert.deepEqual(outOfScope.reads, []);
  }
});

test('stale, missing, or inaccessible duplicate proof rejects the entire choice read', async () => {
  const first = payment('first', { payment_revision: '2026-12-21T12:00:00.000001Z' });
  const second = payment('second');
  const current = detailsFor(first, 'Private note');
  for (const details of [
    [current],
    [current, current],
    [{ ...current, updated_at: '2026-12-21T12:00:00.000002Z' }, detailsFor(second)],
    [current, { ...detailsFor(second), id: 'unrelated' }],
  ]) {
    const fixture = paymentChoiceClient([first, second], { details });
    await assert.rejects(fetchBillPaymentChoices(fixture.client, scope, choicePlan, match.nominal_date, signal), /verify these payment choices/);
  }
  const denied = paymentChoiceClient([first, second], { detailError: { code: '42501', message: 'Private note' } });
  await assert.rejects(fetchBillPaymentChoices(denied.client, scope, choicePlan, match.nominal_date, signal), {
    message: 'Could not verify these payment choices. Refresh Bills and try again.',
  });
});

test('a canceled bill payment choice read discards candidate and detail responses', async () => {
  const first = payment('first');
  const second = payment('second');
  for (const when of ['before', 'onCandidates', 'onDetails']) {
    const controller = new AbortController();
    const fixture = paymentChoiceClient([first, second], {
      expectedSignal: controller.signal, [when]: () => controller.abort(), details: [detailsFor(first), detailsFor(second)],
    });
    if (when === 'before') controller.abort();
    await assert.rejects(fetchBillPaymentChoices(fixture.client, scope, choicePlan, match.nominal_date, controller.signal), { name: 'AbortError' });
    assert.deepEqual(fixture.reads, when === 'before' ? [] : when === 'onCandidates'
      ? ['list_reviewed_bill_payment_candidates'] : ['list_reviewed_bill_payment_candidates', 'transactions']);
  }
});

test('the match read resumes across dates for one bill and falls back only on an absent RPC', async () => {
  const later = { ...match, nominal_date: '2027-01-23', payment_id: 'next-entry' };
  function clientFor(pages, filters) {
    return { rpc(name, input) {
      assert.equal(name, 'read_reviewed_bill_payment_matches');
      assert.deepEqual(input, { p_household_id: 'home' });
      return {
        order(column) { assert.ok(['bill_id', 'nominal_date'].includes(column)); return this; },
        limit(size) { assert.equal(size, 1_000); return this; },
        or(filter) { filters?.push(filter); return this; },
        abortSignal(actual) { assert.equal(actual, signal); return pages.shift(); },
      };
    } };
  }
  const filters = [];
  const pages = [[match], [later], []].map((data) => ({ data, error: null }));
  assert.deepEqual(await fetchReviewedBillPaymentMatches(clientFor(pages, filters), scope, signal), [match, later]);
  assert.deepEqual(filters, [match, later].map(({ bill_id, nominal_date }) =>
    `bill_id.gt.${bill_id},and(bill_id.eq.${bill_id},nominal_date.gt.${nominal_date})`));
  const missing = { data: null, error: { code: 'PGRST202', message: 'Unavailable' } };
  assert.equal(await fetchReviewedBillPaymentMatches(clientFor([missing]), scope, signal), undefined);
  await assert.rejects(fetchReviewedBillPaymentMatches(clientFor([{ data: [match], error: null }, missing]), scope, signal), { code: 'PGRST202' });
  const denied = { data: null, error: { code: '42501', message: 'Denied' } };
  await assert.rejects(fetchReviewedBillPaymentMatches(clientFor([denied]), scope, signal), { code: '42501' });
  await assert.rejects(fetchReviewedBillPaymentMatches(clientFor([{ data: [match, { ...later, payment_id: match.payment_id }], error: null }]),
    scope, signal), /complete set/);
});

test('match and removal send the exact reviewed proof and check the receipt without fallback', async () => {
  for (const remove of [false, true]) {
    const result = { ...match, occurrence_revision: remove ? revision : null };
    function clientFor(payload) {
      return { rpc(name, input) {
        assert.equal(name, 'save_reviewed_bill_payment_match');
        assert.deepEqual(input, { p_household_id: 'home', p_bill_id: match.bill_id, p_nominal_date: match.nominal_date,
          p_plan_revision: revision, p_occurrence_revision: null, p_payment_id: match.payment_id, p_payment_revision: revision,
          p_review_token: match.review_token, p_remove: remove, p_request_id: 'user-intent' });
        return {
          abortSignal(actual) { assert.equal(actual, signal); return this; },
          single() { return payload; },
        };
      } };
    }
    const save = (data, error = null) => saveReviewedBillPaymentMatch(clientFor({ data, error }), scope, match, 'user-intent', remove, signal);
    assert.deepEqual(await save(result), result);
    await assert.rejects(save({ ...result, payment_id: 'unrelated-entry' }), /verify.*saved/);
    for (const code of ['PGRST202', '40001']) {
      await assert.rejects(save(null, { code, message: 'Not saved' }), { code });
    }
  }
});

test('tracking withholds a match read from a different schedule revision', async () => {
  const plan = { id: 'bill', name: 'Bill', state: 'tracked', account_id: 'cash', updated_at: revision };
  function clientFor(planRevision) {
    return {
      from(table) {
        let hasCursor = false;
        return {
          select() { return this; }, eq() { return this; }, order() { return this; }, limit() { return this; }, in() { return this; },
          gt() { hasCursor = true; return this; },
          abortSignal(actual) {
            assert.equal(actual, signal);
            assert.ok(['recurring_bill_plans', 'recurring_bill_occurrences'].includes(table));
            return { data: table === 'recurring_bill_plans' && !hasCursor ? [plan] : [], error: null };
          },
        };
      },
      rpc(name) {
        assert.equal(name, 'read_reviewed_bill_payment_matches');
        let hasCursor = false;
        return {
          order() { return this; }, limit() { return this; }, or() { hasCursor = true; return this; },
          abortSignal(actual) {
            assert.equal(actual, signal);
            return { data: hasCursor ? [] : [{ ...match, plan_revision: planRevision }], error: null };
          },
        };
      },
    };
  }
  assert.deepEqual((await fetchBillTracking(clientFor(revision), scope, signal)).reviewedPaymentMatches, [match]);
  await assert.rejects(fetchBillTracking(clientFor('2026-12-21T13:00:00Z'), scope, signal), /schedules changed/);
});
