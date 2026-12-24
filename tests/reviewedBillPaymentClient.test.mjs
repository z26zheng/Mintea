import assert from 'node:assert/strict';
import { registerHooks } from 'node:module';
import test from 'node:test';

const core = new URL('../packages/core/src/', import.meta.url).href;
const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
  const local = context.parentURL?.startsWith(core) && specifier.startsWith('.') && !specifier.endsWith('.ts');
  return nextResolve(local ? `${specifier}.ts` : specifier, context);
} });
const { fetchBillTracking, fetchReviewedBillPaymentCandidates, fetchReviewedBillPaymentMatches, saveReviewedBillPaymentMatch } =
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
