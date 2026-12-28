import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';

const core = new URL('../packages/core/src/', import.meta.url);
const stale = { code: '40001' };

// Pause the actual role change with both memberships and the household locked.
// The gate also exposes the lock to the test client.
export const subscriptionRateFixtureSql = `
  create trigger aaa_qa_pause_subscription_rate_role_change before update of role on public.household_members
    for each row when (old.role is distinct from new.role)
    execute function public.qa_pause_capture_visibility_change();
`;

function data(result) {
  assert.ifError(result.error);
  return result.data;
}

async function checkRateMembershipLock({ owner, member, memberId, service, setGate, waitForLock, create, signal }) {
  const role = (next) => owner.rpc('update_family_member_role', { p_user_id: memberId, p_role: next }).single().abortSignal(signal);
  await setGate(true);
  const promoting = role('owner').then((result) => result);
  try {
    await waitForLock('held', 'The role edit did not hold the membership row');
    for (const [name, reader] of [['member', member], ['owner', owner]]) {
      const deadline = AbortSignal.any([signal, AbortSignal.timeout(2500)]);
      await assert.rejects(create(reader, deadline), { code: '55P03' },
        `Rate creation must fail promptly for the ${name} during a role edit`);
    }
    assert.equal(data(await service.rpc('qa_capture_visibility_lock_state').abortSignal(signal)).held, true,
      'The rate request must return before the role edit is released');
  } finally {
    if (!signal.aborted) {
      await setGate(false);
      const result = await promoting;
      if (!result.error) assert.equal(data(await role('member')).role, 'member');
    }
  }
  assert.equal(data(await promoting).role, 'owner');
}

export async function checkSubscriptionRates({ client, readers, service, householdId, account, expense, shareAccount,
  setGate, waitForLock, loseReply, signal }) {
  const { fetchBillPlan, fetchRecurringHistory, saveBillOccurrence, saveBillPlan } = await import(new URL('db/recurring.ts', core));
  const { changeSubscriptionRateReview, finishSubscriptionRateReviewCreate, listSubscriptionRateReviewPayments,
    readSubscriptionRateReviews } = await import(new URL('db/subscriptionRates.ts', core));
  const { applyReversibleLedgerBulkAction, fetchTransaction, undoLedgerBulkChange } = await import(new URL('db/transactions.ts', core));
  const { addBillDays, buildRecurringWorkspace, subscriptionSpendingHistory } = await import(new URL('domain/recurring.ts', core));
  const owner = client(readers.owner);
  const member = client(readers.member);
  const freshOwner = client(readers.owner);
  const date = addBillDays(new Date().toISOString().slice(0, 10), -1);
  const confirmedCents = 1234;
  const baselineCents = 1734;

  async function trackSubscription(reader, userId, name) {
    const funding = await account(reader, householdId, `${name} private checking`, 'private');
    const scope = { householdId, userId };
    const id = randomUUID();
    await saveBillPlan(reader, scope, { name, account_id: funding.id, amount_cents: baselineCents, currency: 'USD',
      state: 'tracked', classification: 'subscription', anchor_date: date, cadence: 'monthly', source_payment_id: null, evidence_ids: [] },
    undefined, undefined, id, signal);
    const readPlan = () => fetchBillPlan(reader, scope, id, signal);
    return { funding, plan: await readPlan(), readPlan };
  }

  const save = (who, change, request = signal) => changeSubscriptionRateReview(who, householdId, change, request);
  const reviews = (who) => readSubscriptionRateReviews(who, householdId, signal);
  const pending = (plan) => ({ action: 'create', id: randomUUID(), plan, firstChargeOn: date, confirmedCents, comparable: true });
  const membership = await trackSubscription(member, readers.member.id, 'Fixture subscription role lock');
  const heldCreate = pending(membership.plan);
  const name = 'Fixture negotiated cinema';
  const { funding, plan, readPlan } = await trackSubscription(owner, readers.owner.id, name);
  const ownerCreate = pending(plan);
  await checkRateMembershipLock({ owner, member, memberId: readers.member.id, service, setGate, waitForLock, signal,
    create: (who, request) => save(who, who === owner ? ownerCreate : heldCreate, request) });
  assert.deepEqual(await reviews(owner), []);
  assert.deepEqual(await reviews(member), []);
  await finishSubscriptionRateReviewCreate(member, householdId, heldCreate.id, signal);
  await assert.rejects(save(member, heldCreate), { code: '23505' });
  const afterLock = pending(membership.plan);
  await save(member, afterLock);
  const [memberReview] = await reviews(member);
  assert.equal(memberReview.id, afterLock.id);
  await save(member, { action: 'remove', id: memberReview.id, revision: memberReview.revision });
  assert.deepEqual(await reviews(member), []);
  console.log('Passed rate creation NOWAIT for both participants in a real Family role edit, missing-request fencing and a fresh retry.');

  const post = async () => (await expense(owner, funding, name, undefined, date)).transaction_id;
  const debitId = await post();
  const duplicateId = await post();
  const debit = () => fetchTransaction(owner, debitId, signal);
  const hide = async (id) => {
    const { updated_at } = await fetchTransaction(owner, id, signal);
    return applyReversibleLedgerBulkAction(owner, { action: 'hide', expectedHidden: false, referenceId: null,
      rows: [{ id, updated_at }] });
  };
  const create = pending(plan);
  await assert.rejects(save(owner, { ...create, plan: { ...plan, currency: 'CAD' } }), stale);
  await assert.rejects(save(owner, { ...create, plan: { ...plan, updated_at: '2001-01-01T00:00:00Z' } }), stale);
  await assert.rejects(save(member, create), stale);
  await assert.rejects(reviews(client(null)));
  await assert.rejects(reviews(service));

  const lostCreate = loseReply('create_subscription_rate_review');
  await assert.rejects(save(client(readers.owner, lostCreate.adapt), create));
  assert.equal(lostCreate.committed, true);
  await finishSubscriptionRateReviewCreate(freshOwner, householdId, create.id, signal);
  const read = async () => (await reviews(freshOwner)).find(({ id }) => id === create.id);
  const readHistory = () => fetchRecurringHistory(freshOwner, { householdId, today: date }, [funding.id], signal);
  const readPostedHistory = async (history) => {
    const { accounts, payments, paymentRevisions, truncated } = history ?? await readHistory();
    const review = await read();
    return subscriptionSpendingHistory({ plans: [plan], overrides: [], reviewedPaymentMatches: [], rateReviews: [review],
      accounts, ledger: payments, paymentRevisions, truncated, scope: { userId: readers.owner.id, householdId }, today: date });
  };
  const started = await read();
  assert.equal(started.bill_id, plan.id);
  assert.equal(started.baseline_cents, baselineCents);
  assert.equal(started.confirmed_cents, confirmedCents);
  assert.equal(started.first_charge_on, date);
  assert.equal(started.payment_id, null);
  const list = (review, who = freshOwner) => listSubscriptionRateReviewPayments(who, householdId, review, signal);
  const confirm = (review, payment, who = owner) => save(who, { action: 'confirm', id: review.id, revision: review.revision, payment });
  const remove = (review, who = owner) => save(who, { action: 'remove', id: review.id, revision: review.revision });
  assert.deepEqual(await reviews(member), []);
  assert.deepEqual(await list(started, member), []);
  const possible = await list(started);
  assert.deepEqual(possible.map(({ payment_id }) => payment_id).sort(), [debitId, duplicateId].sort());
  await assert.rejects(confirm(started, possible[0], member), stale);
  await assert.rejects(confirm(started, possible[0]), { code: '40001', message: /same date, amount and description/ });
  await hide(duplicateId);
  const [eligible] = await list(started);
  assert.equal(eligible.payment_id, debitId);
  const originalDebit = await debit();
  const lostConfirm = loseReply('confirm_subscription_rate_review_payment');
  await assert.rejects(confirm(started, eligible, client(readers.owner, lostConfirm.adapt)));
  assert.equal(lostConfirm.committed, true);
  const verified = await read();
  assert.equal(verified.payment_id, debitId);
  assert.equal(verified.payment_cents, confirmedCents);
  assert.equal(verified.payment_revision, eligible.payment_revision);
  assert.equal(verified.revision, started.revision + 1);
  await assert.rejects(confirm(started, eligible), stale);
  assert.deepEqual(await debit(), originalDebit);
  assert.deepEqual(await readPlan(), plan);

  data(await service.from('transactions').insert({ household_id: householdId, account_id: funding.id, date, description: name,
    amount_cents: -confirmedCents, plaid_transaction_id: `fictional-rate-transfer-${randomUUID()}`,
    plaid_category: { primary: 'TRANSFER_OUT' } }).abortSignal(signal));
  assert.deepEqual((await list(verified)).map(({ payment_id }) => payment_id), [debitId]);
  assert.deepEqual(await read(), verified);
  const history = await readHistory();
  const workspace = buildRecurringWorkspace({ detected: history.bills, plans: [plan], overrides: [],
    accounts: history.accounts, ledger: history.payments, today: date });
  assert.equal(workspace.tracked[0].possiblePriceChange?.id, debitId);
  const [month] = (await readPostedHistory(history)).months;
  assert.equal(month.month, date.slice(0, 7));
  assert.equal(month.currencies[0].amountCents, BigInt(confirmedCents));
  assert.deepEqual(month.currencies[0].subscriptions[0].payments, [{ id: debitId, date, amountCents: confirmedCents, firstChargeAtConfirmedRate: true }]);

  // A different payee can have an identical display description, day and amount.
  const otherPayee = data(await service.from('transactions').insert({
    household_id: householdId, account_id: funding.id, date, description: name,
    original_description: 'Unrelated fixture bookshop', amount_cents: -confirmedCents,
    plaid_transaction_id: `fictional-unrelated-merchant-${randomUUID()}`,
  }).select('id').single().abortSignal(signal));
  const sameLabel = await readHistory();
  const unrelated = sameLabel.payments.find((payment) => payment.id === otherPayee.id);
  assert.equal(unrelated.description, name);
  assert.equal(unrelated.normalizedName, 'unrelated fixture bookshop');
  assert.deepEqual(await read(), verified);
  assert.deepEqual((await readPostedHistory(sameLabel)).months, [month]);
  const lateDuplicate = await post();
  const ambiguous = await read();
  assert.equal(ambiguous.current, true);
  assert.equal(ambiguous.evidence_needs_review, true);
  assert.equal(ambiguous.payment_id, null);
  assert.equal(ambiguous.payment_date, null);
  assert.equal(ambiguous.payment_cents, null);
  assert.equal(ambiguous.payment_revision, null);
  assert.deepEqual((await readPostedHistory()).months, []);
  assert.deepEqual(await reviews(member), []);
  assert.deepEqual(await list(ambiguous, member), []);
  await hide(lateDuplicate);
  assert.deepEqual(await read(), verified);

  await saveBillOccurrence(owner, { bill_id: plan.id, nominal_date: date, status: 'expected', moved_date: addBillDays(date, 2),
    ignored_payment_ids: [] }, null, plan.updated_at, signal);
  const moved = await read();
  assert.equal(moved.plan_revision, (await readPlan()).updated_at);
  assert.notEqual(moved.plan_revision, plan.updated_at);
  assert.equal(moved.current, true);
  assert.equal(moved.payment_id, debitId);
  const hidden = await hide(debitId);
  const withdrawn = await read();
  assert.equal(withdrawn.evidence_needs_review, true);
  assert.equal(withdrawn.payment_id, null);
  assert.deepEqual(await list(withdrawn), []);
  await assert.rejects(confirm(moved, eligible), stale);

  await undoLedgerBulkChange(owner, hidden.undo_id);
  const [restored] = await list(withdrawn);
  assert.notEqual(restored.payment_revision, eligible.payment_revision);
  await assert.rejects(confirm(withdrawn, eligible), stale);
  await confirm(withdrawn, restored);
  const beforeSharing = await read();
  assert.equal(beforeSharing.payment_id, debitId);
  await shareAccount(funding.id);
  const revoked = await read();
  assert.equal(revoked.current, false);
  assert.equal(revoked.payment_id, null);
  assert.equal(revoked.payment_date, null);
  assert.equal(revoked.payment_cents, null);
  assert.equal(revoked.payment_revision, null);
  assert.deepEqual(data(await member.from('transactions').select('id').eq('id', debitId).abortSignal(signal)), [{ id: debitId }]);
  assert.deepEqual(await reviews(member), []);
  assert.deepEqual(await list(revoked), []);
  await assert.rejects(confirm(revoked, restored), stale);
  await assert.rejects(remove(revoked, member), stale);
  await assert.rejects(remove(beforeSharing), stale);
  await remove(revoked);
  assert.equal(await read(), undefined);
  console.log('Passed rate recovery, private charge review, stale evidence rejection, routine due-date moves and removal after sharing.');
}
