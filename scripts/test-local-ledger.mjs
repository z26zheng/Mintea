import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { existsSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';

const core = new URL('../packages/core/src/', import.meta.url);
const stale = { code: '40001' };
const sharingChanged = { code: 'MT409' };

// Hold the reviewed visibility write after it updates the account and before
// it commits, so competing ledger writes must wait for the real lock.
const fixtureSql = `
  create table public.qa_capture_visibility_gate (paused boolean not null);
  insert into public.qa_capture_visibility_gate values (false);
  revoke all on public.qa_capture_visibility_gate from public, anon, authenticated;

  create function public.qa_pause_capture_visibility_change()
  returns trigger language plpgsql security definer set search_path = '' as $$
  begin
    if (select paused from public.qa_capture_visibility_gate) then
      perform pg_advisory_xact_lock(98211);
      while (select paused from public.qa_capture_visibility_gate) loop
        perform pg_sleep(0.025);
      end loop;
      if tg_table_name = 'manual_transaction_requests' then
        -- Let the reviewed move start while the authorization is valid,
        -- then expire it immediately before we release the capture lock.
        new.pending_move_expires_at := clock_timestamp();
      end if;
    end if;
    return new;
  end;
  $$;
  create trigger qa_pause_capture_visibility_change after update of visibility on public.accounts
    for each row when (old.visibility is distinct from new.visibility)
    execute function public.qa_pause_capture_visibility_change();

  create trigger qa_expire_held_move before update of pending_move_expires_at on public.manual_transaction_requests
    for each row when (old.pending_move_review is not null and new.pending_move_review = old.pending_move_review)
    execute function public.qa_pause_capture_visibility_change();
  create trigger qa_pause_move after update of account_id on public.transactions
    for each row when (old.account_id is distinct from new.account_id)
    execute function public.qa_pause_capture_visibility_change();

  create function public.qa_capture_visibility_lock_state() returns jsonb language sql as $$
    select coalesce((select jsonb_build_object('held', true, 'blocked', exists (
      select 1 from pg_stat_activity as activity where holder.pid = any(pg_blocking_pids(activity.pid))
    )) from pg_locks as holder where locktype = 'advisory' and classid = 0 and objid = 98211 and granted),
      jsonb_build_object('held', false, 'blocked', false))
  $$;
  revoke all on function public.qa_pause_capture_visibility_change(), public.qa_capture_visibility_lock_state()
    from public, anon, authenticated;
  grant execute on function public.qa_capture_visibility_lock_state() to service_role;
`;

function resultData(result) {
  assert.ifError(result.error);
  return result.data;
}

function loseReply(rpc) {
  let committed = false;
  return {
    get committed() { return committed; },
    adapt: (transport) => async (input, options) => {
      const response = await transport(input, options);
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
      if (!committed && url.pathname === `/rest/v1/rpc/${rpc}` && response.ok) {
        await response.arrayBuffer();
        committed = true;
        throw new TypeError('Simulated lost reply after the ledger write committed.');
      }
      return response;
    },
  };
}

async function checkContributionReceipts({ client, readers, householdId, signal }) {
  const { saveSyncedSavingsGoal, recordReviewedSavingsContribution, listUnreadSavingsContributions,
    acknowledgeSavingsContribution, checkSavingsContribution, fetchSavingsContributions, fetchSyncedSavingsGoals,
    fetchReviewedSavingsContributionActivity, reverseReviewedSavingsContribution } = await import(new URL('db/savingsGoals.ts', core));
  const freshReader = () => client(readers.owner);
  const receipts = (reader = freshReader()) => listUnreadSavingsContributions(reader, householdId, signal);
  const goal = await saveSyncedSavingsGoal(freshReader(), {
    id: randomUUID(), name: 'Fictional weekend', targetCents: 70_000, savedCents: 1_000, monthlyCents: 0, targetDate: null,
  });
  const goalScope = ({ id, revision }) => ({ id, revision, householdId });
  const first = goalScope(goal);
  const request = randomUUID();
  const find = (reader = freshReader(), key = request, cents = 1_275) =>
    checkSavingsContribution(reader, first, cents, key, signal);
  assert.equal(await find(), null);
  const lost = loseReply('record_reviewed_savings_contribution');
  await assert.rejects(recordReviewedSavingsContribution(client(readers.owner, lost.adapt), first, 1_275, request));
  assert.equal(lost.committed, true);
  const [receipt] = await receipts();
  assert.equal(receipt.goal_id, first.id);
  assert.equal(receipt.amount_cents, 1_275);
  assert.equal(await find(), receipt.id);
  assert.equal(await find(freshReader(), randomUUID()), null);
  assert.equal(await find(freshReader(), request, 1_276), null);
  assert.equal(await find(client(readers.member)), null);
  await assert.rejects(find(client(readers.outsider)), { code: '42501' });
  await assert.rejects(find(client(null)));
  assert.deepEqual(Object.keys(receipt).sort(), ['amount_cents', 'created_at', 'goal_id', 'id']);
  assert.deepEqual(await receipts(client(readers.member)), []);
  await assert.rejects(receipts(client(readers.outsider)), { code: '42501' });
  await assert.rejects(receipts(client(null)));
  await assert.rejects(acknowledgeSavingsContribution(client(readers.member), householdId, first.id, receipt.id), stale);
  assert.deepEqual(await receipts(), [receipt]);

  const saved = await recordReviewedSavingsContribution(freshReader(), first, 1_275, request);
  assert.equal(saved.savedCents, 2_275);
  assert.equal(saved.revision, first.revision + 1);
  await assert.rejects(recordReviewedSavingsContribution(freshReader(), first, 1_276, request), { code: '23505' });
  const next = goalScope(saved);
  await assert.rejects(recordReviewedSavingsContribution(freshReader(), next, 10, randomUUID()), { code: '55000' });
  const lostAck = loseReply('acknowledge_savings_contribution');
  await assert.rejects(acknowledgeSavingsContribution(client(readers.owner, lostAck.adapt), householdId, first.id, receipt.id));
  assert.equal(lostAck.committed, true);
  assert.deepEqual(await receipts(), []);
  assert.equal(await find(), receipt.id);
  await assert.rejects(recordReviewedSavingsContribution(freshReader(), first, 1_275, randomUUID()), stale);

  // Two different devices submit from the same reviewed balance. Exactly
  // one can change it, even before either receives an acknowledgement.
  const added = 11;
  const requests = [randomUUID(), randomUUID()];
  const attempts = await Promise.allSettled(requests.map((id) =>
    recordReviewedSavingsContribution(freshReader(), next, added, id)));
  assert.equal(attempts.filter(({ status }) => status === 'fulfilled').length, 1);
  const rejected = attempts.find((item) => item.status === 'rejected');
  assert.equal(rejected.reason.code, stale.code);
  assert.equal(await acknowledgeSavingsContribution(freshReader(), householdId, first.id, receipt.id), true);
  const remaining = await receipts();
  assert.equal(remaining.length, 1);
  assert.notEqual(remaining[0].id, receipt.id);
  assert.equal(remaining[0].amount_cents, added);
  for (const [index, result] of attempts.entries()) {
    assert.equal(await find(freshReader(), requests[index], added), result.status === 'fulfilled' ? remaining[0].id : null);
  }
  const history = await fetchSavingsContributions(freshReader(), householdId, first.id, signal);
  assert.equal(history.length, 2);
  assert.equal(history.reduce((sum, item) => sum + item.amount_cents, 0), 1_275 + added);
  console.log('Passed private contribution recovery, acknowledgement loss, exact retries and competing device submissions.');

  const owner = { userId: readers.owner.id, householdId };
  const latest = async () => (await fetchSyncedSavingsGoals(freshReader(), householdId, signal))
    .find(({ id }) => id === first.id);
  const reviewed = goalScope(await latest());
  const activity = (scope) => fetchReviewedSavingsContributionActivity(freshReader(), owner, scope, signal);
  const [entry] = (await activity(reviewed)).filter(({ canReverse }) => canReverse);
  assert.equal(entry.id, remaining[0].id);
  assert.equal(entry.reversedAt, null);
  const undo = (reader, target = entry) => reverseReviewedSavingsContribution(reader, reviewed, target, signal);
  // The same-household reader cannot distinguish someone else's goal from
  // one which disappeared. A reader outside the household fails the profile check.
  await assert.rejects(undo(client(readers.member)), stale);
  await assert.rejects(undo(client(readers.outsider)), { code: '42501' });
  await assert.rejects(undo(client(null)));
  await assert.rejects(undo(freshReader(), receipt), stale);
  await assert.rejects(undo(freshReader(), { ...entry, amount_cents: added + 1 }), stale);
  assert.deepEqual(await receipts(), remaining);

  // A different tab may send the same reviewed Undo while the first reply is
  // lost. No retry of that Undo or of the original deposit can change it again.
  const interrupted = loseReply('reverse_reviewed_savings_contribution');
  await Promise.all([
    assert.rejects(undo(client(readers.owner, interrupted.adapt))),
    undo(freshReader()).then((ok) => assert.equal(ok, true)),
  ]);
  assert.equal(interrupted.committed, true);
  assert.deepEqual(await receipts(), []);
  const corrected = await latest();
  assert.equal(corrected.revision, reviewed.revision + 1);
  assert.equal(corrected.savedCents, saved.savedCents);
  const journal = await activity(corrected);
  assert.equal(journal.length, 2);
  assert.equal(journal.some(({ canReverse }) => canReverse), false);
  assert.ok(Date.parse(journal.find(({ id }) => id === entry.id).reversedAt));
  assert.deepEqual(await fetchSavingsContributions(freshReader(), householdId, first.id, signal), [receipt]);
  const reversedRequest = requests[attempts.findIndex(({ status }) => status === 'fulfilled')];
  await assert.rejects(find(freshReader(), reversedRequest, added), { code: 'MT410' });
  await assert.rejects(recordReviewedSavingsContribution(freshReader(), next, added, reversedRequest), { code: 'MT410' });
  const newEntry = await recordReviewedSavingsContribution(freshReader(), goalScope(corrected), added, randomUUID());
  assert.equal(await undo(freshReader()), true);
  assert.equal((await latest()).revision, newEntry.revision);
  assert.equal((await latest()).savedCents, saved.savedCents + added);
  assert.equal(await acknowledgeSavingsContribution(freshReader(), householdId, first.id, entry.id), false);
  const [currentReceipt] = await receipts();
  assert.equal(currentReceipt.amount_cents, added);
  assert.notEqual(currentReceipt.id, entry.id);
  console.log('Passed private contribution Undo after lost replies, concurrent Undo, journal retention and same-amount replacement.');
}

async function checkReviewedBillPayments({ client, readers, householdId, account, expense, shareAccount, signal }) {
  const { fetchBillTracking, fetchReviewedBillPaymentCandidates, fetchReviewedBillPaymentMatches,
    saveBillPlan, saveReviewedBillPaymentMatch } = await import(new URL('db/recurring.ts', core));
  const { applyReversibleLedgerBulkAction, fetchTransaction } = await import(new URL('db/transactions.ts', core));
  const owner = client(readers.owner);
  const member = client(readers.member);
  const scope = { householdId, userId: readers.owner.id };
  const memberScope = { householdId, userId: readers.member.id };
  const funding = await account(owner, householdId, 'Private bill fixture checking', 'private');
  const date = new Date(Date.now() - 86_400_000).toISOString().slice(0, 10);
  const debitIds = [];
  for (const description of ['Fixture posted debit A', 'Fixture posted debit B']) {
    const { transaction_id } = await expense(owner, funding, description, undefined, date);
    debitIds.push(transaction_id);
  }
  const ledger = () => Promise.all(debitIds.map((id) => fetchTransaction(owner, id, signal)));
  const before = await ledger();
  const billId = randomUUID();
  await saveBillPlan(owner, scope, {
    name: 'Fixture reviewed bill', amount_cents: -before[0].amount_cents, currency: 'USD', cadence: 'once',
    anchor_date: date, state: 'tracked', account_id: funding.id, source_payment_id: null, evidence_ids: [],
  }, undefined, undefined, billId, signal);
  const candidates = (reader = owner, planScope = scope) =>
    fetchReviewedBillPaymentCandidates(reader, planScope, billId, date, signal);
  const matches = (reader = owner, planScope = scope) => fetchReviewedBillPaymentMatches(reader, planScope, signal);
  const save = (reader, planScope, review, remove = false) =>
    saveReviewedBillPaymentMatch(reader, planScope, review, randomUUID(), remove, signal);

  const reviews = await candidates();
  assert.deepEqual(reviews.map(({ payment_id }) => payment_id).sort(), debitIds.toSorted());
  assert.deepEqual(await matches(), []);
  assert.deepEqual(await candidates(member, memberScope), []);
  await assert.rejects(save(member, memberScope, reviews[0]), stale);

  // Competing tabs each choose a different debit for the same due date. Drop
  // whichever reply succeeds, then check the effect from a fresh reader.
  const lostReplies = reviews.map(() => loseReply('save_reviewed_bill_payment_match'));
  const attempts = await Promise.allSettled(reviews.map((review, index) =>
    save(client(readers.owner, lostReplies[index].adapt), scope, review)));
  const winner = lostReplies.findIndex(({ committed }) => committed);
  assert.equal(lostReplies.filter(({ committed }) => committed).length, 1);
  for (const [index, attempt] of attempts.entries()) {
    assert.equal(attempt.status, 'rejected');
    if (index === winner) assert.match(attempt.reason.message, /Simulated lost reply/);
    else assert.equal(attempt.reason.code, stale.code);
  }
  const fresh = client(readers.owner);
  const tracking = await fetchBillTracking(fresh, scope, signal);
  assert.equal(tracking.reviewedPaymentMatches?.length, 1);
  const [verified] = tracking.reviewedPaymentMatches;
  assert.equal(verified.bill_id, billId);
  assert.equal(verified.nominal_date, date);
  assert.equal(verified.payment_id, reviews[winner].payment_id);
  assert.notEqual(verified.plan_revision, reviews[winner].plan_revision);
  assert.deepEqual(tracking.overrides, []);
  assert.deepEqual(await matches(member, memberScope), []);
  await assert.rejects(save(member, memberScope, verified, true), stale);
  assert.deepEqual(await matches(), [verified]);

  await save(fresh, scope, verified, true);
  const reopened = await fetchBillTracking(client(readers.owner), scope, signal);
  assert.deepEqual(reopened.reviewedPaymentMatches, []);
  assert.deepEqual(reopened.overrides.map(({ bill_id, nominal_date, status, ignored_payment_ids }) =>
    ({ bill_id, nominal_date, status, ignored_payment_ids })), [
    { bill_id: billId, nominal_date: date, status: 'expected', ignored_payment_ids: [verified.payment_id] },
  ]);
  const remaining = await candidates();
  assert.deepEqual(remaining.map(({ payment_id }) => payment_id), debitIds.filter((id) => id !== verified.payment_id));
  assert.deepEqual(await ledger(), before);

  await shareAccount(funding.id);
  await assert.rejects(save(owner, scope, remaining[0]), stale);
  assert.deepEqual(await candidates(), []);
  const shared = await fetchBillTracking(fresh, scope, signal);
  assert.deepEqual(shared.reviewedPaymentMatches, []);
  assert.deepEqual(shared.overrides, reopened.overrides);
  console.log('Passed competing private bill payment choices, read-only verification after a lost reply, unmatching, and Family visibility checks.');

  const subscriptionAccount = await account(owner, householdId, 'Private subscription fixture checking', 'private');
  const today = new Date();
  const monthDate = (offset, day) => new Date(Date.UTC(today.getUTCFullYear(), today.getUTCMonth() + offset, day))
    .toISOString().slice(0, 10);
  const anchor = monthDate(-2, 1);
  const due = monthDate(-1, 1);
  const payee = 'Fixture Flicker Cinema';
  const post = (postedDate) => expense(owner, subscriptionAccount, payee, undefined, postedDate);
  const { transaction_id: source } = await post(anchor);
  const { transaction_id: renewal } = await post(due);
  const subscriptionId = randomUUID();
  await saveBillPlan(owner, scope, {
    name: payee, amount_cents: -(await fetchTransaction(owner, source, signal)).amount_cents, currency: 'USD',
    cadence: 'monthly', anchor_date: anchor, state: 'tracked', classification: 'subscription',
    account_id: subscriptionAccount.id, source_payment_id: source, evidence_ids: [source],
  }, undefined, undefined, subscriptionId, signal);
  const renewalCandidates = (reader = owner, planScope = scope) =>
    fetchReviewedBillPaymentCandidates(reader, planScope, subscriptionId, due, signal);
  const paymentIds = (proofs) => proofs.map(({ payment_id }) => payment_id);
  const preview = await renewalCandidates();
  assert.deepEqual(paymentIds(preview), [renewal]);
  assert.deepEqual(await renewalCandidates(member, memberScope), []);
  await assert.rejects(save(member, memberScope, preview[0]), stale);

  const { transaction_id: competing } = await post(monthDate(-1, 2));
  const snapshot = async () => ({
    ledger: await Promise.all([source, renewal, competing].map((id) => fetchTransaction(owner, id, signal))),
    balance: resultData(await owner.from('accounts').select('current_balance_cents')
      .eq('id', subscriptionAccount.id).abortSignal(signal).single()).current_balance_cents,
  });
  const ambiguous = await renewalCandidates();
  assert.deepEqual(paymentIds(ambiguous), [renewal, competing]);
  const posted = await snapshot();
  await assert.rejects(save(owner, scope, preview[0]), stale);
  // A new capture can also change the account revision. A fresh proof must still fail while both debits qualify.
  await assert.rejects(save(owner, scope, ambiguous[0]), stale);
  assert.deepEqual(await matches(), []);
  assert.deepEqual(await snapshot(), posted);

  await applyReversibleLedgerBulkAction(owner, {
    action: 'hide', expectedHidden: false, referenceId: null,
    rows: [{ id: competing, updated_at: posted.ledger[2].updated_at }],
  });
  const eligible = await renewalCandidates();
  assert.deepEqual(paymentIds(eligible), [renewal]);
  const beforeMatch = await snapshot();
  assert.equal(beforeMatch.ledger[2].is_hidden, true);
  const requestId = randomUUID();
  const confirm = (reader) => saveReviewedBillPaymentMatch(reader, scope, eligible[0], requestId, false, signal);
  const confirmed = await confirm(owner);
  assert.deepEqual(await matches(fresh), [confirmed]);
  assert.deepEqual(await confirm(fresh), confirmed);
  assert.deepEqual(await matches(), [confirmed]);
  assert.deepEqual(await matches(member, memberScope), []);
  assert.deepEqual(await snapshot(), beforeMatch);
  console.log('Passed detected subscription renewal ambiguity, private confirmation, and exact replay without ledger or balance changes.');
}

async function checkActivityPaging({ client, owner, member, outsider, service, account, category, householdId, otherHousehold, signal }) {
  const { fetchTransaction, fetchTransactionsPage } = await import(new URL('db/transactions.ts', core));
  const { fetchActivitySavedSearches, saveActivitySavedSearch } = await import(new URL('db/activitySavedSearch.ts', core));
  const shared = await account(owner, householdId, 'Family Activity paging fixture', 'family');
  const reserve = await account(owner, householdId, 'Private Activity paging fixture', 'private');
  const startDate = '2026-01-01';
  const middleDate = '2026-01-02';
  const endDate = '2026-01-03';
  const search = 'Fictional paging order';
  const transaction = (suffix, date, fraction, { account = shared, ...overrides } = {}) => ({
    id: `00000000-0000-4000-8000-${String(suffix).padStart(12, '0')}`,
    date, created_at: `2026-01-04T12:00:00.${fraction}+00:00`,
    account_id: account.id, household_id: account.household_id, amount_cents: -1_234,
    currency: 'USD', description: search + ' · Coffee Shop #123', notes: 'Seattle, Café · 東京', ...overrides,
  });
  // The first boundary distinguishes timestamps one microsecond apart. The
  // second must seek within an exact timestamp tie using the UUID.
  const sharedRows = [
    transaction(2, endDate, '100001'),
    transaction(1, middleDate, '123456'),
    transaction(8, middleDate, '123455'),
    transaction(7, middleDate, '123455'),
    transaction(6, middleDate, '123455'),
    transaction(9, startDate, '999999'),
  ];
  const privateRow = transaction(10, startDate, '123456', { account: reserve });
  const otherRow = transaction(11, startDate, '123456', { account: otherHousehold });
  const hiddenRow = transaction(12, middleDate, '123456', { is_hidden: true });
  const cadRow = transaction(14, middleDate, '123456', { currency: 'CAD', amount_cents: -9_999 });
  const seeded = resultData(await service.from('transactions').insert([
    ...sharedRows.toReversed(), privateRow, otherRow, hiddenRow,
    transaction(13, middleDate, '123456', { deleted_at: '2026-01-05T00:00:00+00:00' }),
    cadRow,
    transaction(15, middleDate, '123456', { description: 'Fictional different merchant', notes: 'Unrelated', amount_cents: -9_999 }),
  ], { defaultToNull: false }).select('id,date,created_at').abortSignal(signal));
  const cursorFor = new Map(seeded.map((cursor) => [cursor.id, cursor]));
  assert.match(cursorFor.get(sharedRows[1].id).created_at, /\.123456(?:[+-]|Z)/);
  assert.match(cursorFor.get(sharedRows[2].id).created_at, /\.123455(?:[+-]|Z)/);

  const request = (reader, filters) => (options = {}) =>
    fetchTransactionsPage(reader, { ...options, filters: { includeRowReferences: true, ...filters }, signal });
  const checkPages = async (readPage, expected, label) => {
    const pageSize = 2;
    let after;
    for (let offset = 0; offset <= expected.length; offset += pageSize) {
      const page = offset / pageSize;
      const cursors = expected.slice(offset, offset + pageSize).map(({ id }) => cursorFor.get(id));
      const result = await readPage({ page, pageSize, after });
      const actual = result.transactions.map(({ id, date, created_at }) => ({ id, date, created_at }));
      assert.deepEqual(actual, cursors, `${label}, page ${page + 1}`);
      const full = cursors.length === pageSize;
      const final = cursors.at(-1);
      assert.deepEqual(result.nextCursor, full ? {
        id: final.id, date: final.date, activity_recorded_at: final.created_at, activity_purchase_id: final.id,
      } : null, `${label}, cursor after page ${page + 1}`);
      assert.equal(result.nextPage, full ? page + 1 : null, `${label}, continuation after page ${page + 1}`);
      if (!full) break;
      after = result.nextCursor;
    }
  };
  const dates = { startDate, endDate };
  const accountIds = [shared.id, reserve.id, otherHousehold.id];
  const direct = { ...dates, accountIds, minCents: 1_000, maxCents: 2_000 };
  const filtered = { ...dates, accountIds, currency: 'USD', search };
  await checkPages(request(owner, direct), [...sharedRows, privateRow], 'Direct Activity for the owner');
  await checkPages(request(member, direct), sharedRows, 'Direct Activity for a Family member');
  await checkPages(request(owner, filtered), [...sharedRows, privateRow], 'Filtered Activity for the owner');
  await checkPages(request(member, filtered), sharedRows, 'Filtered Activity for a Family member');
  await checkPages(request(outsider, filtered), [otherRow], 'Filtered Activity for an unrelated household');
  await checkPages(request(member, { ...filtered, search: 'coffee seattle' }), sharedRows,
    'Multiple words across fields use the same authorized row and cursor');
  await checkPages(request(member, { ...filtered, search: '東京 CAFÉ' }), sharedRows,
    'Reordered words with composed and decomposed Unicode');
  await checkPages(request(member, { ...filtered, search: 'Coffee #123' }), [],
    'A reference with a number and punctuation stays literal');
  await checkPages(request(member, { ...filtered, search: 'Coffee unrelated' }), [],
    'A missing search term cannot be borrowed from a different entry');
  const offsetPage = await request(owner, { ...filtered, accountIds: [shared.id] })({ page: 1, pageSize: 2 });
  assert.deepEqual(offsetPage.transactions.map(({ id }) => id), sharedRows.slice(2, 4).map(({ id }) => id));
  const hidden = await request(member, { ...filtered, hiddenOnly: true })();
  assert.deepEqual(hidden.transactions.map(({ id }) => id), [hiddenRow.id]);

  const name = 'Fictional chronological search';
  const settings = {
    ...dates, query: 'seattle coffee', scope: 'activity', direction: 'expense', period: 'all', attributedToMe: false,
    accountIds: [], categoryIds: [], merchantIds: [], tagIds: [], minCents: null, maxCents: null, currency: 'USD',
  };
  const revision = await saveActivitySavedSearch(owner, householdId, name, settings);
  const [saved] = await fetchActivitySavedSearches(owner, householdId, signal);
  assert.equal(saved.revision, revision);
  const savedArgs = { p_household_id: householdId, p_id: saved.id, p_revision: revision };
  const savedFilter = { savedActivitySearch: { householdId, id: saved.id, revision } };
  const open = request(owner, savedFilter);
  await checkPages(open, [...sharedRows, privateRow], 'Currency-filtered saved Activity search');
  await assert.rejects(request(member, savedFilter)(), stale);
  await assert.rejects(request(outsider, savedFilter)(), { code: '42501' });

  const filterArgs = { p_search: search, p_start_date: startDate, p_end_date: endDate, p_account_ids: [shared.id] };
  const incompleteCursor = { p_before_date: sharedRows[1].date,
    p_before_created_at: cursorFor.get(sharedRows[1].id).created_at, p_before_id: sharedRows[1].id };
  const rpc = (reader, name, args) => reader.rpc(name, { p_limit: 2, ...args }).select('id,date').abortSignal(signal);
  for (const [endpoint, args] of [
    ['read_ledger_transaction_page_v3', { ...filterArgs, p_currency: 'USD' }],
    ['read_saved_activity_transaction_page_v2', savedArgs],
  ]) {
    assert.deepEqual(resultData(await rpc(owner, endpoint, { ...args, ...incompleteCursor })), [], `${endpoint} returns no rows for partial cursors`);
    assert.equal((await rpc(client(null), endpoint, args)).error?.code, '42501');
    assert.equal((await rpc(service, endpoint, args)).error?.code, '42501');
  }

  // Old clients still seek by posted date and UUID across the same day.
  const legacyRows = [sharedRows[0], ...sharedRows.slice(2, 5), sharedRows[1], sharedRows[5]];
  for (const [endpoint, args, expected] of [
    ['read_ledger_transaction_page', filterArgs, [legacyRows[0], cadRow, ...legacyRows.slice(1)]],
    ['read_ledger_transaction_page_v2', { ...filterArgs, p_currency: 'USD' }, legacyRows],
    ['read_saved_activity_transaction_page', savedArgs, [...legacyRows.slice(0, -1), privateRow, legacyRows.at(-1)]],
  ]) {
    let before = {};
    for (let offset = 0; offset <= expected.length; offset += 2) {
      const rows = resultData(await rpc(owner, endpoint, { ...args, ...before }));
      assert.deepEqual(rows, expected.slice(offset, offset + 2).map(({ id, date }) => ({ id, date })), `${endpoint}, offset ${offset}`);
      if (rows.length < 2) break;
      before = { p_before_date: rows.at(-1).date, p_before_id: rows.at(-1).id };
    }
  }
  const { nextCursor } = await open({ pageSize: 2 });
  const revised = await saveActivitySavedSearch(owner, householdId, name, { ...settings, scope: 'hidden' }, saved);
  await assert.rejects(open({ pageSize: 2, after: nextCursor }), stale);
  await checkPages(request(owner, { savedActivitySearch: { ...savedFilter.savedActivitySearch, revision: revised } }),
    [hiddenRow], 'Hidden saved Activity search after a revision change');
  console.log('Passed chronological Activity paging, multiword and saved-search reads, including visibility, Unicode, literal references and legacy cursors.');

  const splitDate = '2025-12-31';
  const splitScope = { accountIds: [shared.id], startDate: splitDate, endDate: splitDate };
  const splitCategory = (await category('Fictional Activity split category')).id;
  // UUIDs issued to new split parts sort above these fixtures. Without a
  // purchase ID in the seek, both allocations would land before the cursor.
  const parentId = '00000000-0000-0000-0000-000000000040';
  const boundaryId = '00000000-0000-0000-0000-000000000050';
  const olderId = '00000000-0000-0000-0000-000000000030';
  const tiedPurchases = [
    [parentId, 'Fictional purchase to split'], [boundaryId, 'Fictional page boundary'], [olderId, 'Fictional following purchase'],
  ];
  resultData(await service.from('transactions').insert(tiedPurchases.map(([id, description]) =>
    transaction(0, splitDate, '123456', { id, description, category_id: splitCategory }))).select('id').abortSignal(signal));
  const parent = await fetchTransaction(member, parentId, signal);
  const splitFilters = { ...splitScope, categoryIds: [splitCategory] };
  const splitName = 'Fictional split paging search';
  const splitRevision = await saveActivitySavedSearch(owner, householdId, splitName, {
    ...settings, ...splitFilters, query: '',
  });
  const searches = await fetchActivitySavedSearches(owner, householdId, signal);
  const splitSearch = searches.find(({ revision }) => revision === splitRevision);
  assert.ok(splitSearch);
  const splitPages = [request(owner, splitFilters), request(owner, {
    savedActivitySearch: { householdId, id: splitSearch.id, revision: splitRevision },
  })];
  const starts = await Promise.all(splitPages.map((readPage) => readPage({ pageSize: 1 })));
  for (const start of starts) {
    assert.deepEqual(start.transactions.map(({ id }) => id), [boundaryId]);
    assert.deepEqual(start.nextCursor, {
      id: boundaryId, date: splitDate, activity_recorded_at: parent.created_at, activity_purchase_id: boundaryId,
    });
  }
  const parts = resultData(await member.rpc('save_transaction_split_edit', {
    p_transaction_id: parent.id, p_expected_updated_at: parent.updated_at, p_expected_children: [],
    p_parts: [
      { amount_cents: -600, category_id: splitCategory, description: 'Fictional first allocation' },
      { amount_cents: -634, category_id: splitCategory, description: 'Fictional second allocation' },
    ],
  }).abortSignal(signal)).toSorted((left, right) => right.id.localeCompare(left.id));
  assert.equal(parts.length, 2);
  assert.ok(parts.every(({ id }) => id > boundaryId));
  const unfiltered = await request(owner, splitScope)();
  assert.deepEqual(unfiltered.transactions.map(({ id }) => id), [boundaryId, parentId, olderId]);
  for (const [index, readPage] of splitPages.entries()) {
    let after = starts[index].nextCursor;
    for (const part of parts) {
      const next = await readPage({ pageSize: 1, after });
      assert.deepEqual(next.transactions.map(({ id, created_at }) => ({ id, created_at })),
        [{ id: part.id, created_at: part.created_at }]);
      assert.notEqual(part.created_at, parent.created_at);
      assert.deepEqual(next.nextCursor, {
        id: part.id, date: splitDate, activity_recorded_at: parent.created_at, activity_purchase_id: parentId,
      });
      after = next.nextCursor;
    }
    const next = await readPage({ pageSize: 1, after });
    assert.deepEqual(next.transactions.map(({ id }) => id), [olderId]);
    assert.deepEqual((await readPage({ pageSize: 1, after: next.nextCursor })).transactions, []);
  }
  console.log('Passed filtered and saved Activity continuations when a Family member splits a purchase tied with the page boundary.');
}

async function checkSimplefinDestinationMatches({ client, readers, service, householdId, outsiderHome, signal }) {
  const { fetchSimplefinDestinationMatches } = await import(new URL('db/import.ts', core));
  const signedIn = (reader) => {
    const connection = client(reader);
    // The ledger fixture supplies real PostgREST claims without a GoTrue server.
    connection.auth = { getUser: async () => ({ data: { user: { id: reader.id } }, error: null }) };
    return connection;
  };
  const owner = signedIn(readers.owner);
  const member = signedIn(readers.member);
  const outsider = signedIn(readers.outsider);
  const bankItem = resultData(await service.from('plaid_items').insert({
    household_id: householdId, owner_user_id: readers.owner.id,
    plaid_item_id: 'fictional-simplefin-overlap-item', plaid_environment: 'sandbox', institution_name: 'Fictional fixture bank',
  }).select('id').single().abortSignal(signal));
  const manualBank = (name, reader = readers.owner, home = householdId) => ({
    id: randomUUID(), household_id: home, owner_user_id: reader.id, name, visibility: 'family',
    currency: 'USD', type: 'depository', is_asset: true, is_manual: true, plaid_item_id: null, plaid_account_id: null,
  });
  const destination = manualBank('SimpleFIN destination fixture');
  const reserve = { ...manualBank('SimpleFIN private reserve fixture'), visibility: 'private' };
  const card = {
    ...manualBank('SimpleFIN linked card fixture'), type: 'credit', is_asset: false, is_manual: false,
    plaid_item_id: bankItem.id, plaid_account_id: 'fictional-simplefin-overlap-account',
  };
  const memberBank = manualBank('SimpleFIN Family member fixture', readers.member);
  const unrelatedBank = manualBank('SimpleFIN unrelated household fixture', readers.outsider, outsiderHome);
  resultData(await service.from('accounts').insert([destination, reserve, card, memberBank, unrelatedBank]).abortSignal(signal));

  const date = '2026-03-15';
  const description = 'Fictional SimpleFIN Market #18';
  const amountCents = -4_317;
  const posting = (account, overrides = {}) => ({
    id: randomUUID(), household_id: account.household_id, account_id: account.id,
    currency: 'USD', date, description, amount_cents: amountCents, ...overrides,
  });
  resultData(await service.from('transactions').insert([
    posting(destination),
    posting(reserve),
    posting(card, { description: 'Edited display name', original_description: ' FICTIONAL  SimpleFIN Market #18 ' }),
    posting(card),
    posting(card, { is_pending: true }),
    posting(card, { deleted_at: '2026-03-16T00:00:00Z' }),
    posting(card, { amount_cents: -amountCents }),
    posting(memberBank),
    posting(unrelatedBank),
  ], { defaultToNull: false }).abortSignal(signal));

  const statement = {
    accountId: destination.id, currency: 'USD', rows: [12, 2, 7].map((line) => ({ line, date, description, amountCents })),
    bankStatement: { format: 'simplefin', readerId: readers.owner.id, requestId: randomUUID(), destination },
  };
  const visiblePostings = (who, account) => who.from('transactions').select('id').eq('account_id', account.id)
    .is('deleted_at', null).abortSignal(signal).then(resultData);
  assert.equal((await visiblePostings(owner, memberBank)).length, 1, 'The owner can read another member’s Family posting.');
  assert.equal((await visiblePostings(member, destination)).length, 1, 'The member can read the owner’s Family destination.');
  assert.deepEqual(await visiblePostings(owner, unrelatedBank), [], 'The unrelated household remains outside the owner’s ledger.');
  assert.deepEqual(await fetchSimplefinDestinationMatches(owner, statement, signal), [
    { accountId: card.id, lines: [2, 7] }, { accountId: reserve.id, lines: [2] },
  ].sort((a, b) => a.accountId.localeCompare(b.accountId)));
  const unavailable = /Could not check for matching transactions in other accounts/;
  await assert.rejects(fetchSimplefinDestinationMatches(member, statement, signal), unavailable);
  await assert.rejects(fetchSimplefinDestinationMatches(outsider, statement, signal), unavailable);
  await assert.rejects(fetchSimplefinDestinationMatches(member, {
    ...statement, bankStatement: {
      ...statement.bankStatement, readerId: readers.member.id,
      destination: { ...destination, owner_user_id: readers.member.id },
    },
  }, signal), unavailable);
  await assert.rejects(fetchSimplefinDestinationMatches(owner, {
    ...statement, accountId: unrelatedBank.id, bankStatement: {
      ...statement.bankStatement, destination: { ...unrelatedBank, owner_user_id: readers.owner.id },
    },
  }, signal), unavailable);
  console.log('Passed SimpleFIN cross-account matching, per-account occurrences and reader isolation through PostgREST.');
}

async function checkLedger({ client, readers, memberAgain, service }, signal) {
  const source = (path) => import(new URL(`db/${path}.ts`, core));
  const { unwrap } = await source('client');
  const { createManualAccount, fetchAccounts } = await source('accounts');
  const { captureManualTransaction } = await source('manualCapture');
  const { createCategory, fetchCategoryGroups } = await source('categories');
  const { createFamilyInvitation, previewFamilyInvitation, acceptReviewedFamilyInvitation, previewFamilyVisibility, applyFamilyVisibility } = await source('family');
  const { fetchFamilyReportRecipients } = await source('familyReports');
  const { fetchTransaction, applyReversibleLedgerBulkAction, checkLedgerCategoryUpdate, undoLedgerBulkChange } = await source('transactions');
  const { fetchManualDescriptionReview, replaceManualDescription } = await source('transactionEditor');

  const [owner, member, newcomer, outsider] = ['owner', 'member', 'newcomer', 'outsider'].map((name) => client(readers[name]));
  const home = async (who, id) => {
    const result = await who.from('profiles').select('household_id').eq('id', id).single();
    assert.ifError(result.error);
    return result.data.household_id;
  };
  const householdId = await home(owner, readers.owner.id);
  assert.equal(await home(member, readers.member.id), householdId);
  const outsiderHome = await home(outsider, readers.outsider.id);
  assert.notEqual(outsiderHome, householdId);
  const account = async (who, homeId, name, visibility) => {
    const expectedReaders = (await fetchFamilyReportRecipients(who, homeId))
      .map(({ membership_token }) => membership_token).sort();
    return createManualAccount(who, { name, householdId: homeId, requestId: randomUUID(), type: 'depository', currency: 'USD',
      expectedDefaultCurrency: 'USD', expectedReaders, visibility, balanceCents: 170_000 });
  };
  const shared = await account(owner, householdId, 'Shared fixture checking', 'family');
  const reserve = await account(owner, householdId, 'Private fixture savings', 'private');
  const otherHousehold = await account(outsider, outsiderHome, 'Unrelated fixture checking', 'family');
  const expectAccounts = async (who, label, rows) => {
    // Query the table directly so an RPC's authorization cannot mask broken RLS.
    const result = await who.from('accounts').select('id,household_id').order('id');
    assert.ifError(result.error);
    const expected = rows.map(({ id, household_id }) => ({ id, household_id })).sort((a, b) => a.id.localeCompare(b.id));
    assert.deepEqual(result.data, expected, `${label} can read only permitted accounts in the current household`);
  };
  await expectAccounts(owner, 'Owner', [shared, reserve]);
  await expectAccounts(member, 'Family member', [shared]);
  await expectAccounts(outsider, 'Unrelated household', [otherHousehold]);
  await expectAccounts(newcomer, 'Invited reader before joining', []);
  const group = (await fetchCategoryGroups(owner)).find(({ household_id, type }) => household_id === householdId && type === 'expense');
  assert.ok(group);
  const category = (name) => createCategory(owner, { householdId, groupId: group.id, name });
  const before = await category('Fixture original category');
  const after = await category('Fixture changed category');
  const choice = { id: after.id, name: after.name, system_key: after.system_key, exclude_from_budget: after.exclude_from_budget,
    group_id: group.id, group_name: group.name, group_type: group.type };
  const date = new Date().toISOString().slice(0, 10);
  const expense = (who, account, description, categoryId, postedDate = date) => captureManualTransaction(who, {
    householdId, requestId: randomUUID(), accountId: account.id, accountVisibility: account.visibility, kind: 'expense', currency: 'USD', date: postedDate,
    amountCents: 1234, description, categoryId,
  });
  const { transaction_id: first } = await expense(member, shared, 'Fixture original description', before.id);
  const { transaction_id: second } = await expense(owner, shared, 'Fixture comparison expense');
  const { transaction_id: hidden } = await expense(owner, reserve, 'Fixture private expense');
  const ids = [first, second];
  const read = (entries = ids) => Promise.all(entries.map((id) => fetchTransaction(owner, id)));
  const reviewedRead = (who, id) => who.rpc('read_reviewed_transaction_edit_snapshot', { p_transaction_id: id }).abortSignal(signal);
  const readEditor = (who, id) => reviewedRead(who, id).single().then(resultData);
  const saveEditor = (who, { transaction, context }, patch, undo = false) => who.rpc('save_reviewed_transaction_edit', {
    p_transaction_id: transaction.id, p_expected_updated_at: transaction.updated_at, p_expected_audience_stamp: context.audience_stamp,
    p_expected_tag_ids: context.tag_ids, p_expected_counterpart_updated_at: context.counterpart_updated_at,
    p_patch: patch, p_allow_unlink: false, p_is_undo: undo,
  }).abortSignal(signal).single().then(unwrap);
  const reviews = (who, entry) => fetchManualDescriptionReview(who, entry, signal);
  const change = (id, review, description) => ({ id, review, description, requestId: randomUUID() });
  const operation = async (entries = ids) => ({ action: 'categorize', expectedHidden: false, referenceId: after.id,
    rows: (await read(entries)).map(({ id, updated_at }) => ({ id, updated_at })),
    categoryReview: { requestId: randomUUID(), skipped: 0, choice } });

  const original = await read();
  const beforeJoin = await readEditor(owner, first);
  const previousReview = await reviews(owner, original[0]);
  assert.equal(previousReview.scope, 'transaction');
  for (const other of [member, outsider]) {
    assert.equal(await reviews(other, original[0]), null);
    await assert.rejects(replaceManualDescription(other, change(first, previousReview, 'Not authorized')), stale);
  }
  await assert.rejects(reviews(client(null), original[0]));
  const invitation = await createFamilyInvitation(owner, readers.newcomer.email);
  const invitationReview = await previewFamilyInvitation(newcomer, invitation.token);
  await acceptReviewedFamilyInvitation(newcomer, invitation.token, invitationReview.revision);
  assert.equal(await home(newcomer, readers.newcomer.id), householdId);
  await expectAccounts(newcomer, 'New Family member', [shared]);
  console.log('Passed direct account reads for owners, Family members and unrelated households, before and after joining.');
  const afterJoin = await readEditor(owner, first);
  assert.equal(afterJoin.transaction.updated_at, beforeJoin.transaction.updated_at);
  assert.notEqual(afterJoin.context.audience_stamp, beforeJoin.context.audience_stamp);
  await assert.rejects(saveEditor(owner, beforeJoin, { notes: 'Fixture note from the previous membership' }), stale);
  assert.deepEqual(await readEditor(owner, first), afterJoin);
  await assert.rejects(replaceManualDescription(owner, change(first, previousReview, 'Stale Family audience')), stale);
  const privateBatch = await operation([first, hidden]);
  await assert.rejects(applyReversibleLedgerBulkAction(member, privateBatch), stale);
  assert.deepEqual(await read(), original);

  const categoryReply = loseReply('apply_reviewed_ledger_categories');
  const attempted = await operation();
  const requestId = attempted.categoryReview.requestId;
  await assert.rejects(applyReversibleLedgerBulkAction(client(readers.member, categoryReply.adapt), attempted));
  assert.equal(categoryReply.committed, true);
  assert.notEqual(readers.member.session, memberAgain.session);
  const recoveredEditor = client(memberAgain);
  const committed = await read();
  assert.ok(committed.every(({ category_id }) => category_id === after.id));
  const receipt = await checkLedgerCategoryUpdate(recoveredEditor, requestId);
  assert.equal(receipt.changed.length, 2);
  assert.ok(receipt.undo_id);
  assert.deepEqual(await read(), committed);
  for (const other of [owner, newcomer, outsider]) {
    await assert.rejects(checkLedgerCategoryUpdate(other, requestId), stale);
    await assert.rejects(undoLedgerBulkChange(other, receipt.undo_id), stale);
  }
  const undone = await undoLedgerBulkChange(recoveredEditor, receipt.undo_id);
  assert.deepEqual(await undoLedgerBulkChange(recoveredEditor, receipt.undo_id), undone);
  const withoutRevision = ({ updated_at, ...entry }) => entry;
  assert.deepEqual((await read()).map(withoutRevision), original.map(withoutRevision));
  console.log('Passed read-only recovery and exact Undo after a lost batch reply, including Family and household isolation.');

  const again = await operation();
  const currentReceipt = await applyReversibleLedgerBulkAction(member, again);
  const classified = await read();
  const replacement = change(first, await reviews(owner, classified[0]), 'Fixture replacement description');
  const descriptionReply = loseReply('replace_reviewed_manual_description');
  await assert.rejects(replaceManualDescription(client(readers.owner, descriptionReply.adapt), replacement));
  assert.equal(descriptionReply.committed, true);
  const written = await read();
  assert.notEqual(written[0].updated_at, classified[0].updated_at);
  assert.deepEqual(written.map(withoutRevision), [{ ...withoutRevision(classified[0]), description: replacement.description,
    original_description: replacement.description }, withoutRevision(classified[1])]);
  await replaceManualDescription(owner, replacement);
  assert.deepEqual(await read(), written);
  await assert.rejects(replaceManualDescription(owner, { ...replacement, description: 'Different retry text' }), stale);
  await assert.rejects(checkLedgerCategoryUpdate(member, again.categoryReview.requestId), stale);
  await assert.rejects(undoLedgerBulkChange(member, currentReceipt.undo_id), stale);
  assert.deepEqual(await read(), written);
  console.log('Passed description replacement after a Family review, exact retry after a lost reply, and invalidation of the earlier category Undo.');

  const transfer = { householdId, requestId: randomUUID(), accountId: shared.id, destinationAccountId: reserve.id,
    accountVisibility: shared.visibility, destinationVisibility: reserve.visibility,
    kind: 'transfer', currency: 'USD', date, amountCents: 4567, description: 'Fixture original transfer' };
  const captured = await captureManualTransaction(owner, transfer);
  const pairIds = [captured.transaction_id, captured.counterpart_id];
  assert.ok(pairIds[1]);
  const pair = await read(pairIds);
  const pairReview = await reviews(owner, pair[1]);
  assert.equal(pairReview.scope, 'transfer');
  assert.equal(pairReview.current_visibility, 'private');
  assert.equal(pairReview.counterpart_visibility, 'shared');
  assert.equal(await reviews(member, pair[0]), null);
  const changedPair = change(pairIds[1], pairReview, 'Fixture relabeled transfer');
  const balance = async () => (await fetchAccounts(owner)).filter(({ id }) => [shared.id, reserve.id].includes(id))
    .map(({ id, current_balance_cents }) => [id, current_balance_cents]);
  const opening = await balance();
  await replaceManualDescription(owner, changedPair);
  assert.deepEqual((await read(pairIds)).map(withoutRevision), pair.map((entry) => ({ ...withoutRevision(entry),
    description: changedPair.description, original_description: changedPair.description })));
  assert.deepEqual(await balance(), opening);
  assert.deepEqual(await captureManualTransaction(owner, transfer), captured);
  console.log('Passed paired transfer description replacement with the original amounts, balances and capture IDs.');

  async function waitForVisibilityLock(field, message) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (resultData(await service.rpc('qa_capture_visibility_lock_state'))[field]) return;
      await sleep(25, undefined, { signal });
    }
    assert.fail(message);
  }
  async function setVisibilityGate(paused) {
    const rows = resultData(await service.from('qa_capture_visibility_gate').update({ paused }).eq('paused', !paused).select('paused'));
    assert.deepEqual(rows, [{ paused }]);
  }
  async function writeWhileChangingSharing(accountId, visibility, write) {
    const review = await previewFamilyVisibility(owner, householdId, [{ accountId, visibility }]);
    await setVisibilityGate(true);
    const changing = applyFamilyVisibility(owner, review).then((rows) => ({ rows }), (error) => ({ error }));
    let writing;
    try {
      await waitForVisibilityLock('held', 'The reviewed sharing change did not hold the account row');
      writing = write().then((value) => ({ value }), (error) => ({ error }));
      await waitForVisibilityLock('blocked', 'The ledger write did not wait for the reviewed sharing change');
    } finally {
      if (!signal.aborted) await setVisibilityGate(false);
    }
    const change = await changing;
    assert.ifError(change.error);
    assert.deepEqual(change.rows.map(({ account_id, visibility }) => [account_id, visibility]), [[accountId, visibility]]);
    return writing;
  }
  const rowsNamed = (description) => owner.from('transactions').select('id,account_id,amount_cents').eq('description', description).then(resultData);
  // Keep these purchases separate from the bulk-edit and transfer fixtures.
  const { fetchManualTransactionMoveTargets, prepareManualTransactionMove, moveManualTransaction,
    checkManualTransactionMove } = await source('transactionEditor');
  const pocket = await account(owner, householdId, 'Private pocket', 'private');
  const wallet = await account(owner, householdId, 'Private wallet', 'private');
  async function preparePurchase(name) {
    const { transaction_id: id } = await expense(owner, pocket, name);
    const entry = await fetchTransaction(owner, id, signal);
    const choices = await fetchManualTransactionMoveTargets(owner, entry, signal);
    const target = choices.find((choice) => choice.destination_id === wallet.id);
    assert.ok(target);
    return { id, revision: entry.updated_at, target };
  }
  const selection = await preparePurchase('Fictional move with a lost reply');
  const oldReview = await prepareManualTransactionMove(owner, selection, signal);
  const secondSession = client(readers.owner);
  async function reviewAgain(reader, original) {
    const choices = await fetchManualTransactionMoveTargets(reader, { id: original.id, updated_at: original.revision }, signal);
    const target = choices.find((choice) => choice.destination_id === original.target.destination_id);
    assert.ok(target);
    assert.equal(target.review_generation, original.target.review_generation + 1);
    return { ...original, target };
  }
  const newSelection = await reviewAgain(secondSession, selection);
  const competingChoices = await Promise.allSettled([owner, secondSession].map((reader) =>
    prepareManualTransactionMove(reader, newSelection, signal)));
  const issued = competingChoices.filter(({ status }) => status === 'fulfilled');
  const conflicts = competingChoices.filter(({ status }) => status === 'rejected');
  assert.equal(issued.length, 1);
  assert.deepEqual(conflicts.map(({ reason }) => reason.code), [stale.code]);
  const freshReview = issued[0].value;
  await assert.rejects(prepareManualTransactionMove(owner, selection, signal), stale);
  await assert.rejects(prepareManualTransactionMove(owner, newSelection, signal), stale);
  assert.equal(await checkManualTransactionMove(secondSession, freshReview, signal), 'unconfirmed');
  assert.notEqual(oldReview.requestId, freshReview.requestId);
  console.log('Passed concurrent choices from one move preview and rejection of delayed prepare requests.');
  for (const retired of [oldReview, { ...freshReview, requestId: randomUUID() }]) {
    assert.equal(await checkManualTransactionMove(owner, retired, signal), 'retired');
    await assert.rejects(moveManualTransaction(owner, retired, signal), stale);
  }
  assert.equal(await checkManualTransactionMove(owner, freshReview, signal), 'unconfirmed');
  assert.equal((await fetchTransaction(owner, selection.id, signal)).account_id, pocket.id);
  const legacyMove = (requestId) => owner.rpc('move_manual_transaction', {
    p_id: freshReview.id, p_revision: freshReview.revision, p_request_id: requestId,
    p_source_id: freshReview.target.source_id, p_source_revision: freshReview.target.source_revision,
    p_destination_id: freshReview.target.destination_id, p_destination_revision: freshReview.target.destination_revision,
  });
  for (const id of [randomUUID(), freshReview.requestId]) {
    const legacy = await legacyMove(id);
    assert.equal(legacy.error?.code, '22023');
    assert.match(legacy.error.message, /Update Mintea or reload this page/);
  }
  assert.equal(await checkManualTransactionMove(owner, freshReview, signal), 'unconfirmed');
  assert.equal((await fetchTransaction(owner, selection.id, signal)).account_id, pocket.id);
  const lostMove = loseReply('move_manual_transaction_v2');
  await setVisibilityGate(true);
  const moving = moveManualTransaction(client(readers.owner, lostMove.adapt), freshReview, signal)
    .then(() => ({ ok: true }), (error) => ({ error }));
  let checking;
  try {
    await waitForVisibilityLock('held', 'The reviewed move did not hold the transaction row');
    checking = checkManualTransactionMove(secondSession, freshReview, signal)
      .then((value) => ({ value }), (error) => ({ error }));
    await waitForVisibilityLock('blocked', 'The outcome check did not wait for the in-flight move');
  } finally {
    if (!signal.aborted) await setVisibilityGate(false);
  }
  assert.ok((await moving).error);
  assert.equal(lostMove.committed, true);
  assert.deepEqual(await checking, { value: 'moved' });
  const moved = await fetchTransaction(owner, selection.id, signal);
  assert.equal(moved.account_id, wallet.id);
  assert.equal(await moveManualTransaction(owner, freshReview, signal), selection.id);
  assert.equal(resultData(await legacyMove(freshReview.requestId)), selection.id);
  assert.equal((await legacyMove(randomUUID())).error?.code, '22023');
  console.log('Passed update-required legacy moves, intact server authorization and exact receipt replay.');
  assert.deepEqual(await fetchTransaction(owner, selection.id, signal), moved);
  assert.equal(await checkManualTransactionMove(member, freshReview, signal), 'retired');
  assert.deepEqual(resultData(await member.from('transactions').select('id').eq('id', selection.id)), []);
  console.log('Passed superseded move rejection, concurrent receipt check, lost reply, exact replay and private reader isolation.');

  const expiringSelection = await preparePurchase('Fictional purchase held until review expires');
  const expiring = await prepareManualTransactionMove(owner, expiringSelection, signal);
  await setVisibilityGate(true);
  const expiringReceipt = service.from('manual_transaction_requests')
    .update({ pending_move_expires_at: new Date(Date.now() + 600_000).toISOString() })
    .eq('transaction_id', expiring.id).select('transaction_id').then((result) => result);
  let queuedMove;
  try {
    await waitForVisibilityLock('held', 'The fixture did not hold the move authorization');
    queuedMove = moveManualTransaction(secondSession, expiring, signal)
      .then(() => ({ ok: true }), (error) => ({ error }));
    await waitForVisibilityLock('blocked', 'The move did not wait for its authorization');
  } finally {
    if (!signal.aborted) await setVisibilityGate(false);
  }
  assert.deepEqual(resultData(await expiringReceipt), [{ transaction_id: expiring.id }]);
  assert.equal((await queuedMove).error?.code, stale.code);
  assert.equal(await checkManualTransactionMove(owner, expiring, signal), 'retired');
  assert.equal((await fetchTransaction(owner, expiring.id, signal)).account_id, pocket.id);
  const afterExpiry = await prepareManualTransactionMove(owner, await reviewAgain(owner, expiringSelection), signal);
  assert.notEqual(afterExpiry.requestId, expiring.requestId);
  await assert.rejects(moveManualTransaction(secondSession, expiring, signal), stale);
  assert.equal(await checkManualTransactionMove(owner, afterExpiry, signal), 'unconfirmed');
  console.log('Passed expiration while waiting for the capture lock and rejection after a new review.');

  const heldSelection = await preparePurchase('Fictional private move during a sharing change');
  const held = await prepareManualTransactionMove(owner, heldSelection, signal);
  const moveRace = await writeWhileChangingSharing(wallet.id, 'family',
    () => moveManualTransaction(secondSession, held, signal));
  assert.equal(moveRace.error?.code, stale.code);
  assert.equal(await checkManualTransactionMove(owner, held, signal), 'retired');
  assert.equal((await fetchTransaction(owner, held.id, signal)).account_id, pocket.id);
  assert.deepEqual(resultData(await member.from('transactions').select('id').eq('id', held.id)), []);
  console.log('Passed rejection of a private purchase move after waiting for a concurrent Family sharing change.');

  const { prepareCsvImport } = await source('import');
  const bankDestination = await account(owner, householdId, 'Private statement fixture account', 'private');
  const statementDescription = 'Fictional purchase reviewed for a private account';
  const statement = {
    accountId: bankDestination.id, currency: 'USD', rows: [{ line: 2, date, description: statementDescription, amountCents: -500 }],
    bankStatement: { format: 'simplefin', readerId: readers.owner.id, requestId: randomUUID(), destination: bankDestination },
  };
  const statementPreview = await prepareCsvImport(owner, statement, undefined, signal);
  assert.deepEqual(statementPreview.plan.toImport.map(({ line }) => line), [2]);
  const statementRace = await writeWhileChangingSharing(bankDestination.id, 'family', () => prepareCsvImport(owner, statement, {
    approved: [2], reviewedPossible: [], reviewedPending: [], overrides: [],
  }, signal));
  assert.match(statementRace.error?.message ?? '', /destination account changed/);
  assert.deepEqual(await rowsNamed(statementDescription), []);
  assert.deepEqual(resultData(await member.from('transactions').select('id').eq('description', statementDescription)), []);
  console.log('Passed the concurrent Family visibility change during a reviewed SimpleFIN import.');

  // Parse a bank export locally. Only the reviewed ledger fields may leave
  // the device, including when the first successful POST loses its reply.
  const { parseCamtStatement } = await import(new URL('domain/camtStatement.ts', core));
  const { buildImportRows, detectColumns } = await import(new URL('domain/csvImport.ts', core));
  const camtAccount = await account(owner, householdId, 'Private XML statement fixture', 'private');
  const payee = 'Willow flower market';
  const xml = `<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.08"><BkToCstmrStmt>
    <Stmt><Id>fixture-statement-number</Id><Acct><Id><Othr><Id>fixture-bank-identifier</Id></Othr></Id><Ccy>USD</Ccy></Acct>
    <Ntry><NtryRef>fixture-entry-reference</NtryRef><Amt Ccy="USD">12.75</Amt><CdtDbtInd>DBIT</CdtDbtInd>
      <Sts><Cd>BOOK</Cd></Sts><BookgDt><Dt>${date}</Dt></BookgDt><AddtlNtryInf>${payee}</AddtlNtryInf>
    </Ntry></Stmt></BkToCstmrStmt></Document>`;
  const { grid, currency, lines } = parseCamtStatement(xml, 100);
  const { rows, problems } = buildImportRows(grid, detectColumns(grid[0]), {
    lines, currency, dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
  });
  assert.deepEqual(problems, []);
  assert.equal(rows.length, 1);
  const camt = {
    accountId: camtAccount.id, currency, rows,
    bankStatement: { format: 'camt', readerId: readers.owner.id, requestId: randomUUID(), destination: camtAccount },
  };
  assert.doesNotMatch(JSON.stringify(camt), /fixture-(?:statement|bank|entry)-|<Document/);
  const review = { approved: [rows[0].line], reviewedPossible: [], reviewedPending: [], overrides: [] };
  const initial = await prepareCsvImport(owner, camt, undefined, signal);
  assert.equal(initial.statementSaved, false);
  assert.deepEqual(initial.plan.toImport.map(({ line }) => line), review.approved);
  assert.deepEqual(await rowsNamed(payee), []);
  const lost = loseReply('import_reviewed_bank_statement');
  await assert.rejects(prepareCsvImport(client(readers.owner, lost.adapt), camt, review, signal));
  assert.equal(lost.committed, true);
  const receiptCheck = await prepareCsvImport(client(readers.owner), camt, undefined, signal);
  assert.equal(receiptCheck.statementSaved, true);
  assert.equal(receiptCheck.imported, 0);
  assert.deepEqual(receiptCheck.plan.duplicates.map(({ line }) => line), review.approved);
  const retry = await prepareCsvImport(owner, camt, review, signal);
  assert.equal(retry.statementSaved, true);
  assert.equal(retry.imported, 1);
  assert.equal(retry.changed, false);
  await assert.rejects(prepareCsvImport(owner, {
    ...camt, bankStatement: { ...camt.bankStatement, format: 'ofx' },
  }, review, signal), /request has already been used/i);
  for (const [reader, user] of [[member, readers.member], [outsider, readers.outsider]]) {
    await assert.rejects(prepareCsvImport(reader, {
      ...camt, bankStatement: { ...camt.bankStatement, readerId: user.id },
    }, undefined, signal));
    assert.deepEqual(resultData(await reader.from('transactions').select('id').eq('account_id', camtAccount.id)), []);
  }
  const purchases = await rowsNamed(payee);
  assert.equal(purchases.length, 1);
  assert.equal(purchases[0].account_id, camtAccount.id);
  assert.equal(purchases[0].amount_cents, -1275);
  console.log('Passed private CAMT parsing, receipt recovery after a lost reply, replay and reader isolation.');

  async function assertNoCapture(input, openingBalance) {
    assert.deepEqual(await rowsNamed(input.description), []);
    assert.deepEqual(await balance(), openingBalance);
    const requests = await service.from('manual_transaction_requests').select('request_id').eq('request_id', input.requestId);
    assert.deepEqual(resultData(requests), [], 'A rejected capture must not reserve its request ID');
  }
  async function verifyPair(input, receipt) {
    assert.ok(receipt.counterpart_id);
    const entries = await rowsNamed(input.description);
    assert.equal(entries.length, 2);
    assert.deepEqual(entries.find(({ id }) => id === receipt.transaction_id),
      { id: receipt.transaction_id, account_id: input.accountId, amount_cents: -input.amountCents });
    assert.deepEqual(entries.find(({ id }) => id === receipt.counterpart_id),
      { id: receipt.counterpart_id, account_id: input.destinationAccountId, amount_cents: input.amountCents });
  }

  // A legacy client omits the expected visibility fields altogether.
  const legacy = (input) => owner.rpc('capture_manual_transaction', {
    p_household_id: input.householdId, p_request_id: input.requestId, p_kind: input.kind, p_account_id: input.accountId,
    p_transfer_account_id: input.destinationAccountId, p_currency: input.currency, p_date: input.date,
    p_amount_cents: input.amountCents, p_description: input.description,
  }).single().then(unwrap);
  const legacyPrivate = { householdId, requestId: randomUUID(), accountId: reserve.id,
    kind: 'expense', currency: 'USD', date, amountCents: 123, description: 'Legacy private fixture expense' };
  const legacyReceipt = await legacy(legacyPrivate);
  assert.equal(legacyReceipt.counterpart_id, null);

  let expected = { accountVisibility: shared.visibility, destinationVisibility: reserve.visibility };
  for (const [endpoint, accountId, visibility, field] of [
    ['destination', reserve.id, 'family', 'destinationVisibility'],
    ['source', shared.id, 'private', 'accountVisibility'],
  ]) {
    const input = { ...transfer, ...expected, requestId: randomUUID(), description: `Fixture transfer after ${endpoint} sharing change` };
    const before = await balance();
    const result = await writeWhileChangingSharing(accountId, visibility, () => captureManualTransaction(owner, input));
    assert.equal(result.error?.code, sharingChanged.code, 'A stale recording must wait and then reject the new visibility');
    await assertNoCapture(input, before);
    expected = { ...expected, [field]: visibility };
    const confirmed = { ...input, ...expected };
    await verifyPair(confirmed, await captureManualTransaction(owner, confirmed));
  }
  const afterChanges = await balance();
  assert.deepEqual(await captureManualTransaction(owner, transfer), captured);
  assert.deepEqual(await legacy(legacyPrivate), legacyReceipt);
  assert.deepEqual(await balance(), afterChanges);
  assert.equal((await rowsNamed(legacyPrivate.description)).length, 1);
  assert.equal((await rowsNamed(changedPair.description)).length, 2);
  console.log('Passed both concurrent transfer endpoint sharing changes, clean same-request recovery and exact retries after sharing changes.');

  const staleExpense = { ...legacyPrivate, accountId: shared.id, accountVisibility: 'family',
    requestId: randomUUID(), description: 'Fixture expense after account sharing change' };
  await assert.rejects(captureManualTransaction(owner, staleExpense), sharingChanged);
  await assertNoCapture(staleExpense, afterChanges);
  const expenseReceipt = await captureManualTransaction(owner, { ...staleExpense, accountVisibility: 'private' });
  assert.equal(expenseReceipt.counterpart_id, null);
  assert.equal((await rowsNamed(staleExpense.description)).length, 1);
  for (const input of [
    { ...legacyPrivate, requestId: randomUUID(), description: 'Legacy expense on a newly shared account' },
    { ...transfer, requestId: randomUUID(), description: 'Legacy transfer to a newly shared account' },
  ]) {
    const before = await balance();
    await assert.rejects(legacy(input), { code: '22023', message: /Update Mintea/ });
    await assertNoCapture(input, before);
  }
  console.log('Passed single-account visibility conflicts and private-only legacy captures.');

  // The owner still has access after a sharing change. A batch receipt must
  // also match the visibility that was in effect when the change was made.
  for (const [prior, next] of [['private', 'family'], ['family', 'private']]) {
    const changing = await account(owner, householdId, 'Visibility fixture ' + prior, prior);
    const first = await expense(owner, changing, 'Owner category receipt A', before.id);
    const second = await expense(owner, changing, 'Owner category receipt B', before.id);
    const entries = [first.transaction_id, second.transaction_id];
    const batch = await operation(entries);
    const applied = await applyReversibleLedgerBulkAction(owner, batch);
    assert.ok(applied.undo_id);
    assert.equal((await checkLedgerCategoryUpdate(owner, batch.categoryReview.requestId)).undo_id, applied.undo_id);
    const originalRows = await read(entries);
    const review = await previewFamilyVisibility(owner, householdId, [{ accountId: changing.id, visibility: next }]);
    const changed = await applyFamilyVisibility(owner, review);
    assert.equal(changed[0].visibility, next);
    await assert.rejects(checkLedgerCategoryUpdate(owner, batch.categoryReview.requestId), stale);
    await assert.rejects(undoLedgerBulkChange(owner, applied.undo_id), stale);
    assert.deepEqual(await read(entries), originalRows);
  }
  console.log('Passed owner category Check and Undo rejection after both directions of account sharing change.');

  const editable = await account(owner, householdId, 'Reviewed edit fixture', 'private');
  const { transaction_id: editedId } = await expense(owner, editable, 'Fixture original public description');
  const privateText = { description: 'Fixture former private description', notes: 'Fixture former private memo' };
  const privateVersion = await saveEditor(owner, await readEditor(owner, editedId), privateText);
  assert.equal(privateVersion.transaction.description, privateText.description);
  assert.equal(privateVersion.transaction.notes, privateText.notes);
  const cleared = await saveEditor(owner, privateVersion, { description: 'Fixture reviewed shared description', notes: null });
  assert.match(cleared.context.audience_stamp, /^[a-f0-9]{64}$/);
  for (const other of [member, newcomer, outsider]) {
    assert.deepEqual(resultData(await reviewedRead(other, editedId)), []);
    await assert.rejects(saveEditor(other, cleared, privateText, true), stale);
  }
  for (const other of [client(null), service]) {
    const hidden = await reviewedRead(other, editedId);
    assert.ok(hidden.error);
    assert.equal(hidden.data, null);
    await assert.rejects(saveEditor(other, cleared, privateText, true));
  }

  const blocked = await writeWhileChangingSharing(editable.id, 'family', () => saveEditor(owner, cleared, privateText, true));
  assert.equal(blocked.error?.code, stale.code, 'A stale inverse must wait for sharing and then refuse the private values');
  const sharedOwner = await readEditor(owner, editedId);
  const sharedMember = await readEditor(member, editedId);
  assert.deepEqual(sharedOwner.transaction, cleared.transaction);
  assert.deepEqual(sharedMember.transaction, cleared.transaction);
  assert.notEqual(sharedOwner.context.audience_stamp, cleared.context.audience_stamp);
  assert.notEqual(sharedMember.context.audience_stamp, sharedOwner.context.audience_stamp);
  await assert.rejects(saveEditor(owner, cleared, { notes: privateText.notes }), stale);
  await assert.rejects(saveEditor(member, sharedOwner, { notes: 'Fixture wrong reader' }), stale);
  const legacySnapshot = resultData(await member.rpc('read_transaction_edit_snapshot', { p_transaction_id: editedId }).single());
  const { audience_stamp: stamp, ...legacyContext } = sharedMember.context;
  assert.match(stamp, /^[a-f0-9]{64}$/);
  assert.deepEqual({ transaction: sharedMember.transaction, context: legacyContext }, legacySnapshot);
  const familyRows = resultData(await member.from('transactions').select('description,original_description,notes').eq('id', editedId));
  assert.deepEqual(familyRows, [{ description: 'Fixture reviewed shared description',
    original_description: 'Fixture original public description', notes: null }]);
  console.log('Passed reviewed editor isolation and the concurrent Private-to-Family Undo rejection without restoring private text.');

  const edit = { description: 'Fixture ordinary Family edit', notes: 'Fixture ordinary Family memo', category_id: after.id };
  const lostEdit = loseReply('save_reviewed_transaction_edit');
  await assert.rejects(saveEditor(client(readers.member, lostEdit.adapt), sharedMember, edit));
  assert.equal(lostEdit.committed, true);
  const confirmed = await readEditor(member, editedId);
  for (const [key, value] of Object.entries(edit)) assert.equal(confirmed.transaction[key], value);
  await assert.rejects(saveEditor(member, sharedMember, edit), stale);
  for (const patch of [{ is_hidden: true }, { tag_ids: [] }, { merchant_name: 'Fixture unsupported Undo merchant' }]) {
    await assert.rejects(saveEditor(member, confirmed, patch, true), { code: '22023' });
  }
  assert.deepEqual(await readEditor(member, editedId), confirmed);
  const { description, notes, category_id, category_overridden } = sharedMember.transaction;
  const inverse = { description, notes, category_id, category_overridden };
  const reversed = await saveEditor(member, confirmed, inverse, true);
  assert.deepEqual(withoutRevision(reversed.transaction), withoutRevision(sharedMember.transaction));
  assert.deepEqual(reversed, await readEditor(member, editedId));
  await assert.rejects(saveEditor(member, confirmed, inverse, true), stale);

  const oldAccess = await previewFamilyVisibility(owner, householdId, [{ accountId: editable.id, visibility: 'private' }]);
  await applyFamilyVisibility(owner, oldAccess);
  assert.deepEqual(resultData(await reviewedRead(member, editedId)), []);
  assert.deepEqual(resultData(await member.from('transactions').select('id').eq('id', editedId)), []);
  await assert.rejects(saveEditor(member, reversed, { notes: 'Fixture stale member update' }), stale);
  assert.deepEqual((await readEditor(owner, editedId)).transaction, reversed.transaction);
  console.log('Passed reviewed editor audience changes on join, ordinary Save and Undo, lost replies, stale retries and Family access loss.');
  await checkContributionReceipts({ client, readers, householdId, signal });
  const shareAccount = async (accountId) => {
    const review = await previewFamilyVisibility(owner, householdId, [{ accountId, visibility: 'family' }]);
    const changed = await applyFamilyVisibility(owner, review);
    assert.deepEqual(changed.map(({ account_id, visibility }) => [account_id, visibility]), [[accountId, 'family']]);
  };
  await checkReviewedBillPayments({ client, readers, householdId, account, expense, shareAccount, signal });
  await checkActivityPaging({ client, owner, member, outsider, service, account, category, householdId, otherHousehold, signal });
  await checkSimplefinDestinationMatches({ client, readers, service, householdId, outsiderHome, signal });
}

if (process.env.MINTEA_LOCAL_LEDGER_QA !== '1') {
  console.error('Set MINTEA_LOCAL_LEDGER_QA=1 to run the disposable ledger integration check. See CONTRIBUTING.md.');
  process.exitCode = 1;
} else {
  const stop = new AbortController();
  const interrupt = () => stop.abort();
  process.on('SIGINT', interrupt);
  process.on('SIGTERM', interrupt);
  // The app uses Metro for extensionless TypeScript imports.
  const hooks = registerHooks({ resolve(specifier, context, nextResolve) {
    if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.ts')) {
      const source = new URL(`${specifier}.ts`, context.parentURL);
      return nextResolve(existsSync(source) ? source.href : new URL(`${specifier}/index.ts`, context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  } });
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    await withLedgerFixture((fixture) => checkLedger(fixture, stop.signal), stop.signal, { fixtureSql, serviceAccess: true });
  } catch (error) {
    console.error(stop.signal.aborted ? 'Local ledger integration check interrupted.' : `Local ledger integration check failed. ${error.message}`);
    process.exitCode = 1;
  } finally {
    hooks.deregister();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
