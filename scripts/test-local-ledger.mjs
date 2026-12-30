import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { setTimeout as sleep } from 'node:timers/promises';
import { previewBankFeedFixture } from '../tests/fixtures/bank-feed/runner.ts';
import { categorySuggestionFixtureSql, checkReviewedCategorySuggestions } from './local-ledger-category-suggestions.mjs';
import { checkCsvOverrides, csvOverrideFixtureSql } from './local-ledger-csv-overrides.mjs';
import { checkManualAccountRules } from './local-ledger-manual-rules.mjs';
import { checkPlaidPilotBudget, plaidPilotFixtureSql } from './local-ledger-plaid-pilot.mjs';
import { checkManualPlaidRefresh, plaidRefreshFixtureSql } from './local-ledger-plaid-refresh.mjs';
import { propertyBudgetFixtureSql, checkPropertyBudget } from './local-ledger-property-budget.mjs';
import { checkReceiptBudget, receiptBudgetFixtureSql } from './local-ledger-receipt-budget.mjs';
import { checkRegistrationBudget, registrationBudgetFixtureSql } from './local-ledger-registration-budget.mjs';
import { checkSubscriptionRates, subscriptionRateFixtureSql } from './local-ledger-subscription-rates.mjs';

const core = new URL('../packages/core/src/', import.meta.url);
const bankFeedFixtures = new URL('../tests/fixtures/bank-feed/', import.meta.url);
const stale = { code: '40001' };
const sharingChanged = { code: 'MT409' };

// Hold the reviewed visibility write after it updates the account and before
// it commits, so competing ledger writes must wait for the real lock.
const fixtureSql = `
  select mintea_bridge.set_activity_enabled(true);

  -- This fixture seeds fictional bank rows directly after the real release
  -- permission check. Unlike the bank sync RPC, these inserts maintain the
  -- transaction match index as service_role, including on a fresh connection.
  grant execute on function public.normalize_transaction_match(text) to service_role;
  do $$ begin
    if has_function_privilege('anon', 'public.normalize_transaction_match(text)', 'EXECUTE') then
      raise exception 'The transaction match helper must stay private';
    end if;
  end $$;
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

  -- A simultaneous account rename may hold this lock even if the user
  -- commits the original name. Keep the reviewed destination unchanged.
  create trigger qa_pause_simplefin_destination after update of name on public.accounts
    for each row when (old.name is not distinct from new.name)
    execute function public.qa_pause_capture_visibility_change();

  alter table auth.sessions add column if not exists not_after timestamptz;
  create function public.qa_set_session_expiry(p_session uuid, p_expired boolean) returns boolean
  language sql security definer set search_path = '' as $$
    update auth.sessions set not_after = case when p_expired then clock_timestamp() end
      where id = p_session returning true;
  $$;
  revoke all on function public.qa_set_session_expiry(uuid,boolean) from public, anon, authenticated, service_role;
  grant execute on function public.qa_set_session_expiry(uuid,boolean) to service_role;

  create trigger qa_pause_simplefin_save after insert on mintea_bridge.posting_imports
    for each row execute function public.qa_pause_capture_visibility_change();
  create trigger qa_pause_simplefin_ledger_edit after update of amount_cents, date on public.transactions
    for each row when (old.description = 'Fictional SimpleFIN concurrent ledger row'
      and (old.amount_cents, old.date) is distinct from (new.amount_cents, new.date))
    execute function public.qa_pause_capture_visibility_change();

  create function public.qa_expire_simplefin_refresh(p_connection_id uuid) returns void
  language sql security definer set search_path = '' as $$
    update mintea_bridge.connections set refresh_after = clock_timestamp()
      where connection_id = p_connection_id and envelope is not null;
  $$;
  revoke all on function public.qa_expire_simplefin_refresh(uuid) from public, anon, authenticated, service_role;
  grant execute on function public.qa_expire_simplefin_refresh(uuid) to service_role;

  -- Only the disposable local fixture exposes an operator switch over HTTP.
  create function public.qa_simplefin_activity(p_enabled boolean) returns void
  language sql security definer set search_path = '' as $$
    select mintea_bridge.set_activity_enabled(p_enabled);
  $$;
  revoke all on function public.qa_simplefin_activity(boolean) from public, anon, authenticated, service_role;
  grant execute on function public.qa_simplefin_activity(boolean) to service_role;

  create function public.qa_capture_visibility_lock_state() returns jsonb language sql as $$
    select coalesce((select jsonb_build_object('held', true, 'blocked', exists (
      select 1 from pg_stat_activity as activity where holder.pid = any(pg_blocking_pids(activity.pid))
    ), 'rowBlocked', exists (
      select 1 from pg_locks waiting where waiting.locktype in ('transactionid', 'tuple') and not waiting.granted
        and holder.pid = any(pg_blocking_pids(waiting.pid))
    )) from pg_locks as holder where locktype = 'advisory' and classid = 0 and objid = 98211 and granted),
      jsonb_build_object('held', false, 'blocked', false, 'rowBlocked', false))
  $$;
  revoke all on function public.qa_pause_capture_visibility_change(), public.qa_capture_visibility_lock_state()
    from public, anon, authenticated;
  grant execute on function public.qa_capture_visibility_lock_state() to service_role;

  -- Hold the real production reservation after its counter write and before
  -- commit, reusing the fixture gate that exposes PostgreSQL row lock waits.
  create trigger qa_pause_plaid_balance_reservation after insert or update on mintea_plaid_balance.service_usage
    for each row execute function public.qa_pause_capture_visibility_change();

  create function public.qa_set_plaid_balance_policy(p_enabled boolean, p_household_limit integer, p_service_limit integer)
  returns void language sql security definer set search_path = '' as $$
    update mintea_plaid_balance.policy set enabled = p_enabled,
      household_monthly_limit = p_household_limit, service_monthly_limit = p_service_limit where singleton;
  $$;

  create function public.qa_plaid_balance_usage(p_household_id uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    with current_month as (select date_trunc('month', now() at time zone 'UTC')::date as month_start)
    select jsonb_build_object('month', current_month.month_start, 'service', coalesce(service.requests, 0),
      'household', coalesce(household.requests, 0))
    from current_month
    left join mintea_plaid_balance.service_usage service using (month_start)
    left join mintea_plaid_balance.household_usage household
      on household.month_start = current_month.month_start and household.household_id = p_household_id;
  $$;

  revoke all on function public.qa_set_plaid_balance_policy(boolean,integer,integer), public.qa_plaid_balance_usage(uuid)
    from public, anon, authenticated, service_role;
  grant execute on function public.qa_set_plaid_balance_policy(boolean,integer,integer), public.qa_plaid_balance_usage(uuid)
    to service_role;

  create trigger qa_pause_final_bill_cancellation after update of cancellation_effective_date on public.recurring_bill_plans
    for each row when (old.cancellation_effective_date is distinct from new.cancellation_effective_date)
    execute function public.qa_pause_capture_visibility_change();

  create trigger qa_pause_final_bill_receipt after insert on public.reviewed_final_bill_charge_requests
    for each row execute function public.qa_pause_capture_visibility_change();

  create table public.qa_final_bill_charge_failures (request_id uuid primary key);
  revoke all on public.qa_final_bill_charge_failures from public, anon, authenticated;
  create function public.qa_reject_final_bill_charge_receipt() returns trigger
  language plpgsql set search_path = '' as $$
  begin
    if exists (select from public.qa_final_bill_charge_failures where request_id = new.request_id) then
      raise exception 'Fixture rejected the receipt insert' using errcode = '23514';
    end if;
    return new;
  end;
  $$;
  create trigger qa_reject_final_bill_charge_receipt before insert on public.reviewed_final_bill_charge_requests
    for each row execute function public.qa_reject_final_bill_charge_receipt();

  create function public.qa_final_bill_charge_counts(p_request_id uuid) returns jsonb
  language sql stable security definer set search_path = '' as $$
    select jsonb_build_object(
      'bills', (select count(*) from public.recurring_bill_plans where id = p_request_id),
      'receipts', (select count(*) from public.reviewed_final_bill_charge_requests where request_id = p_request_id))
  $$;
  revoke all on function public.qa_reject_final_bill_charge_receipt(), public.qa_final_bill_charge_counts(uuid)
    from public, anon, authenticated, service_role;
  grant execute on function public.qa_final_bill_charge_counts(uuid) to service_role;

  ${assistedBillConfirmationFixtureSql()}
  ${savingsActivationFixtureSql()}
  ${categorySuggestionFixtureSql}
  ${csvOverrideFixtureSql}
  ${plaidPilotFixtureSql}
  ${plaidRefreshFixtureSql}
  ${propertyBudgetFixtureSql}
  ${receiptBudgetFixtureSql}
  ${registrationBudgetFixtureSql}
  ${subscriptionRateFixtureSql}
  ${readFileSync(new URL('pilot.sql', bankFeedFixtures), 'utf8')}
  ${readFileSync(new URL('postgrest.sql', bankFeedFixtures), 'utf8')}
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
    fetchReviewedSavingsContributionActivity, reverseReviewedSavingsContribution, findRecentSavingsContribution,
    SavingsContributionReviewChanged } = await import(new URL('db/savingsGoals.ts', core));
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
  const recent = (scope, value = added, reader = readers.owner) =>
    findRecentSavingsContribution(client(reader), { ...goalScope(scope), userId: reader.id }, value, signal);
  assert.deepEqual(await recent(reviewed), { id: remaining[0].id, created_at: remaining[0].created_at });
  assert.equal(await recent(reviewed, added + 1), null);
  await assert.rejects(recent(first), SavingsContributionReviewChanged);
  await assert.rejects(recent(reviewed, added, readers.member), SavingsContributionReviewChanged);
  await assert.rejects(recent(reviewed, added, readers.outsider), { code: '42501' });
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
  await assert.rejects(recent(reviewed), SavingsContributionReviewChanged);
  assert.equal(await recent(corrected), null);
  assert.equal((await recent(corrected, receipt.amount_cents)).id, receipt.id);
  console.log('Passed recent deposit matching against the current revision, ownership, exact amount and reversal.');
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

async function checkPlannedContributionUndo({ client, readers, householdId, signal }) {
  const { checkSavingsContributionOccurrence, checkSyncedSavingsGoal, fetchReviewedSavingsContributionActivity, fetchSavingsContributions, findRecentSavingsContribution,
    readSavingsContributionPlan, resolveSavingsContributionOccurrence, reverseReviewedSavingsContribution, saveSavingsContributionPlan,
    saveSyncedSavingsGoal, SavingsContributionReviewChanged } = await import(new URL('db/savingsGoals.ts', core));
  const freshOwner = () => client(readers.owner);
  const ownerScope = { householdId, userId: readers.owner.id };
  const goal = await saveSyncedSavingsGoal(freshOwner(), {
    id: randomUUID(), name: 'Fictional holiday fund', targetCents: 80_000, savedCents: 2_000, monthlyCents: 0, targetDate: null,
  });
  const scope = ({ id, revision }) => ({ householdId, id, revision });
  const latest = () => checkSyncedSavingsGoal(freshOwner(), ownerScope, { id: goal.id, created: false }, signal);
  const readPlan = (review) => readSavingsContributionPlan(freshOwner(), scope(review), signal);
  const resolve = (review, occurrence, reader = freshOwner()) =>
    resolveSavingsContributionOccurrence(reader, scope(review), occurrence, signal);
  const check = (review, occurrence, reader = readers.owner) => checkSavingsContributionOccurrence(
    client(reader), { ...scope(review), userId: reader.id }, occurrence, signal);
  const history = (reader = freshOwner()) => fetchSavingsContributions(reader, householdId, goal.id, signal);
  const activity = (review, reader = readers.owner) =>
    fetchReviewedSavingsContributionActivity(client(reader), { householdId, userId: reader.id }, review, signal);
  const decisions = async (reader = freshOwner()) => resultData(await reader.from('savings_contribution_plan_entries')
    .select('due_on,amount_cents,contribution_id,resolved_at').eq('goal_id', goal.id).order('due_on').abortSignal(signal));

  const { reportingDate } = await readPlan(goal);
  const week = 7 * 86_400_000;
  const reportingMidnight = Date.parse(`${reportingDate}T00:00:00Z`);
  const firstDueOn = new Date(reportingMidnight - week).toISOString().slice(0, 10);
  const nextDueOn = new Date(reportingMidnight + week).toISOString().slice(0, 10);
  const amountCents = 1_500;
  await saveSavingsContributionPlan(freshOwner(), scope(goal), { cadence: 'weekly', amountCents, firstDueOn }, signal);
  const beforeFirst = await latest();
  const { plan } = await readPlan(beforeFirst);
  assert.equal(plan.dueCount, 2);
  const first = { planId: plan.id, dueOn: firstDueOn, amountCents, record: true };
  assert.equal(await resolve(beforeFirst, first), true);
  const [retained] = await history();
  assert.ok(retained);
  const beforeSecond = await latest();
  assert.equal(beforeSecond.savedCents, goal.savedCents + amountCents);
  const second = { ...first, dueOn: reportingDate };
  assert.equal(await check(beforeSecond, second), 'open');

  const lostRecord = loseReply('resolve_savings_contribution_plan_occurrence');
  await assert.rejects(resolve(beforeSecond, second, client(readers.owner, lostRecord.adapt)));
  assert.equal(lostRecord.committed, true);
  const committed = await latest();
  assert.equal(await check(committed, second), 'recorded');
  assert.equal(await check(committed, { ...second, planId: randomUUID() }), 'changed');
  await assert.rejects(check(beforeSecond, second), stale);
  await assert.rejects(check(committed, second, readers.member), stale);
  await assert.rejects(check(committed, second, readers.outsider), { code: '42501' });
  assert.equal(await resolve(beforeSecond, second), true);
  const reviewed = await latest();
  assert.equal(reviewed.revision, beforeSecond.revision + 1);
  assert.equal(reviewed.savedCents, beforeSecond.savedCents + amountCents);
  const advanced = await readPlan(reviewed);
  assert.equal(advanced.lastResolvedOn, second.dueOn);
  assert.equal(advanced.plan.nextDueOn, nextDueOn);
  assert.equal(advanced.plan.recordedCount, 2);

  const journal = await activity(reviewed);
  const eligible = journal.filter(({ canReverse }) => canReverse);
  assert.equal(eligible.length, 1);
  const [entry] = eligible;
  assert.equal(entry.dueOn, second.dueOn);
  assert.equal(entry.reversedAt, null);
  assert.equal(journal.find(({ id }) => id === retained.id).canReverse, false);
  const decisionRows = await decisions();
  assert.deepEqual(decisionRows.map(({ due_on, contribution_id }) => [due_on, contribution_id]),
    [[first.dueOn, retained.id], [second.dueOn, entry.id]]);
  const recent = (review) =>
    findRecentSavingsContribution(freshOwner(), { ...scope(review), userId: readers.owner.id }, amountCents, signal);
  assert.deepEqual(await recent(reviewed), { id: entry.id, created_at: entry.created_at });

  const member = client(readers.member);
  const undo = (reader = freshOwner(), review = reviewed, target = entry) =>
    reverseReviewedSavingsContribution(reader, scope(review), target, signal);
  const legacyActivity = () => freshOwner().rpc('list_savings_contribution_activity', {
    p_household_id: householdId, p_goal_id: goal.id, p_after_id: null, p_limit: 500,
  }).abortSignal(signal).then(resultData);
  const legacyEntry = { id: entry.id, amount_cents: entry.amount_cents };
  assert.equal((await legacyActivity()).find(({ id }) => id === entry.id).can_reverse, false);
  await assert.rejects(undo(freshOwner(), reviewed, legacyEntry), stale);
  await assert.rejects(undo(freshOwner(), reviewed, { ...entry, dueOn: firstDueOn }), stale);
  assert.deepEqual(await decisions(member), []);
  assert.deepEqual(await history(member), []);
  await assert.rejects(activity(reviewed, readers.member), SavingsContributionReviewChanged);
  await assert.rejects(resolve(beforeSecond, second, member), stale);
  await assert.rejects(undo(member), stale);
  await assert.rejects(undo(client(readers.outsider)), { code: '42501' });
  await assert.rejects(undo(freshOwner(), beforeSecond), stale);
  await assert.rejects(undo(freshOwner(), reviewed, retained), stale);

  // Record replay may confirm the original decision before Undo commits or
  // report its reversal afterward, including when the Undo response was lost.
  const lostUndo = loseReply('reverse_reviewed_savings_contribution_v2');
  await Promise.all([
    resolve(beforeSecond, second).then((recorded) => assert.equal(recorded, true),
      (error) => assert.equal(error.code, 'MT410')),
    assert.rejects(undo(client(readers.owner, lostUndo.adapt))),
    undo().then((ok) => assert.equal(ok, true)),
  ]);
  assert.equal(lostUndo.committed, true);
  await assert.rejects(undo(freshOwner(), reviewed, legacyEntry), stale);
  await assert.rejects(resolve(beforeSecond, second), { code: 'MT410' });
  await assert.rejects(resolve(beforeSecond, { ...second, record: false }), stale);

  const corrected = await latest();
  assert.equal(corrected.revision, reviewed.revision + 1);
  assert.equal(corrected.savedCents, beforeSecond.savedCents);
  const after = await readPlan(corrected);
  assert.equal(after.lastResolvedOn, advanced.lastResolvedOn);
  assert.deepEqual(after.plan, { ...advanced.plan, recordedCount: 1 });
  assert.deepEqual(await decisions(), decisionRows);
  assert.deepEqual(await history(), [retained]);
  const reversed = (await activity(corrected)).find(({ id }) => id === entry.id);
  assert.ok(reversed);
  assert.ok(Number.isFinite(Date.parse(reversed.reversedAt)));
  assert.deepEqual(reversed, { ...entry, canReverse: false, reversedAt: reversed.reversedAt });
  assert.deepEqual(await recent(corrected), { id: retained.id, created_at: retained.created_at });
  assert.equal(await check(corrected, second), 'reversed');
  assert.equal(await check(corrected, first), 'recorded');
  assert.deepEqual(await latest(), corrected);
  console.log('Passed private planned contribution Undo, immutable decisions, preserved schedule, and concurrent Record replay.');
}

async function checkFinalBillCharge({ client, readers, memberAgain, service, householdId, outsiderHome, account, setGate, waitForLock, signal }) {
  const { updateAccount } = await import(new URL('db/accounts.ts', core));
  const { checkReviewedFinalBillChargeRequest, fetchBillPlan, saveBillPlan, saveReviewedFinalBillCharge, updateSubscriptionReview } =
    await import(new URL('db/recurring.ts', core));
  const owner = client(readers.owner);
  const freshOwner = client(readers.owner);
  const member = client(memberAgain);
  const outsider = client(readers.outsider);
  const anon = client(null);
  const scope = { householdId, userId: readers.owner.id };
  const subscriptionAccount = await account(owner, householdId, 'Fictional subscription account', 'private');
  const chargeAccount = await account(owner, householdId, 'Fictional final charge account', 'private');
  const billId = randomUUID();
  const input = {
    name: 'Fictional final service charge', amount_cents: 1875, currency: 'USD', cadence: 'once',
    anchor_date: '2026-03-15', state: 'tracked', classification: 'bill', account_id: chargeAccount.id,
    source_payment_id: null, evidence_ids: [],
  };
  const read = (reader, id = billId) => fetchBillPlan(reader, scope, id, signal);
  const counts = (id) => service.rpc('qa_final_bill_charge_counts', { p_request_id: id }).abortSignal(signal).then(resultData);
  const review = (plan) => ({ billId, revision: plan.updated_at, cancellationDate: plan.cancellation_effective_date });
  const setCancellation = async (plan, date) => updateSubscriptionReview(owner, scope, billId, plan.updated_at, {
    cancellation_effective_date: date, cancellation_payee_key: null,
  });
  const rpc = (reader, request, id, changes = {}) => reader.rpc('save_reviewed_final_bill_charge', {
    p_household_id: householdId, p_request_id: id, p_subscription_id: request.billId,
    p_plan_revision: request.revision, p_cancellation_date: request.cancellationDate, p_name: input.name,
    p_amount_cents: input.amount_cents, p_currency: input.currency, p_due_date: input.anchor_date,
    p_account_id: input.account_id, ...changes,
  }).abortSignal(signal);
  const lookup = (reader, request, requestedHousehold = householdId) => reader.rpc('read_reviewed_final_bill_charge', {
    p_household_id: requestedHousehold, p_subscription_id: request.billId,
    p_plan_revision: request.revision, p_cancellation_date: request.cancellationDate,
  }).abortSignal(signal);
  const cancellationDate = '2026-03-10';
  await saveBillPlan(owner, scope, {
    ...input, name: 'Fictional subscription', cadence: 'monthly', classification: 'subscription', anchor_date: '2026-01-15',
    account_id: subscriptionAccount.id,
  }, undefined, undefined, billId, signal);
  await setCancellation(await read(owner), cancellationDate);
  const confirmed = await read(owner);
  const originalReview = review(confirmed);
  assert.equal(resultData(await lookup(freshOwner, originalReview)), null);
  const staleId = randomUUID();

  await setGate(true);
  const clearing = setCancellation(confirmed, null).then(() => null, (error) => error);
  let writing;
  try {
    await waitForLock('held', 'The fixture did not hold the cancellation change');
    writing = rpc(freshOwner, originalReview, staleId).then((result) => result);
    await waitForLock('blocked', 'The final bill save did not wait for the subscription row');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  assert.ifError(await clearing);
  assert.equal((await writing).error?.code, '40001');
  assert.equal(await read(freshOwner, staleId), null);
  assert.deepEqual(await counts(staleId), { bills: 0, receipts: 0 });

  // Restoring the same date does not restore the old reviewed revision.
  const cleared = await read(owner);
  assert.equal(cleared.cancellation_effective_date, null);
  await setCancellation(cleared, cancellationDate);
  const current = await read(owner);
  const freshReview = review(current);
  assert.equal(freshReview.cancellationDate, originalReview.cancellationDate);
  assert.notEqual(freshReview.revision, originalReview.revision);
  assert.equal((await rpc(freshOwner, originalReview, staleId)).error?.code, '40001');
  assert.deepEqual(await counts(staleId), { bills: 0, receipts: 0 });
  assert.equal((await rpc(owner, freshReview, staleId, { p_due_date: '2026-03-09' })).error?.code, '22023');
  assert.equal((await rpc(member, freshReview, staleId)).error?.code, '40001');
  assert.equal((await rpc(outsider, freshReview, staleId)).error?.code, '42501');
  for (const denied of [anon, service]) assert.ok((await rpc(denied, freshReview, staleId)).error);
  assert.deepEqual(await counts(staleId), { bills: 0, receipts: 0 });

  // Force the second insert to fail. The one-time bill must roll back too.
  const id = randomUUID();
  const recover = (reader = freshOwner, requestedScope = scope) =>
    checkReviewedFinalBillChargeRequest(reader, requestedScope, id, signal);
  const failures = () => service.from('qa_final_bill_charge_failures');
  resultData(await failures().insert({ request_id: id }).abortSignal(signal));
  try {
    const rejected = await rpc(owner, freshReview, id);
    assert.equal(rejected.error?.code, '23514');
    assert.match(rejected.error.message, /Fixture rejected the receipt insert/);
    assert.equal(await read(owner, id), null);
    assert.deepEqual(await counts(id), { bills: 0, receipts: 0 });
    assert.equal(resultData(await lookup(freshOwner, freshReview)), null);
    assert.equal(await recover(), 'missing');
  } finally {
    resultData(await failures().delete().eq('request_id', id).abortSignal(signal));
  }

  const lost = loseReply('save_reviewed_final_bill_charge');
  await setGate(true);
  const lostWrite = saveReviewedFinalBillCharge(client(readers.owner, lost.adapt), scope, freshReview, input, id, signal)
    .then(() => null, error => error);
  let checking;
  try {
    await waitForLock('held', 'The fixture did not hold the final charge before commit');
    checking = recover().catch(error => error);
    await waitForLock('blocked', 'The recovery check did not wait for the original charge');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  assert.match((await lostWrite)?.message ?? '', /Could not confirm the final charge/);
  assert.equal(lost.committed, true);
  assert.equal(await checking, 'saved');
  assert.equal(resultData(await lookup(freshOwner, freshReview)), id);
  assert.equal(await recover(), 'saved');
  assert.equal(await recover(member), 'missing');
  for (const reader of [outsider, anon, service]) await assert.rejects(recover(reader), /Could not verify the final charge/);
  await assert.rejects(recover(freshOwner, { ...scope, householdId: outsiderHome }), /Could not verify the final charge/);
  const saved = await read(freshOwner, id);
  assert.deepEqual({
    id: saved.id, name: saved.name, amount: saved.amount_cents, currency: saved.currency,
    cadence: saved.cadence, date: saved.anchor_date, classification: saved.classification, state: saved.state,
  }, { id, name: input.name, amount: 1875, currency: 'USD', cadence: 'once', date: input.anchor_date,
    classification: 'bill', state: 'tracked' });
  assert.deepEqual(await counts(id), { bills: 1, receipts: 1 });
  assert.deepEqual(await read(freshOwner), current);
  assert.equal(saved.final_charge_on_or_after, freshReview.cancellationDate);
  const editFinal = (changes) => freshOwner.from('recurring_bill_plans').update(changes)
    .eq('id', id).select('name,cadence,anchor_date,final_charge_on_or_after').abortSignal(signal).single();
  for (const change of [{ cadence: 'monthly' }, { anchor_date: '2026-03-01' }, { final_charge_on_or_after: null }]) {
    assert.equal((await editFinal(change)).error?.code, '23514');
  }
  assert.deepEqual(await read(freshOwner, id), saved);
  const updated = resultData(await editFinal({ name: 'Final payment confirmed', anchor_date: freshReview.cancellationDate }));
  assert.deepEqual(updated, { name: 'Final payment confirmed', cadence: 'once', anchor_date: freshReview.cancellationDate,
    final_charge_on_or_after: freshReview.cancellationDate });
  assert.equal(resultData(await lookup(freshOwner, freshReview)), id);
  assert.equal(await recover(), 'saved');
  for (const denied of [owner, member, outsider, anon, service]) {
    const receipt = await denied.from('reviewed_final_bill_charge_requests').select('request_id').eq('request_id', id).abortSignal(signal);
    assert.ok(receipt.error, 'Direct receipt access must fail even for the owner and service role.');
    assert.equal(receipt.data, null);
  }
  assert.equal(await read(member, id), null);
  assert.equal(await read(outsider, id), null);
  assert.equal(resultData(await rpc(freshOwner, freshReview, id)), id);
  assert.equal((await rpc(owner, freshReview, id, { p_amount_cents: 1876 })).error?.code, '40001');
  const duplicateId = randomUUID();
  assert.equal((await rpc(owner, freshReview, duplicateId, { p_amount_cents: 1876 })).error?.code, '23505');
  assert.deepEqual(await counts(duplicateId), { bills: 0, receipts: 0 });
  assert.equal(resultData(await lookup(freshOwner, freshReview)), id);

  const staleDate = { ...freshReview, cancellationDate: '2026-03-11' };
  assert.equal((await lookup(freshOwner, originalReview)).error?.code, stale.code);
  assert.equal((await lookup(freshOwner, staleDate)).error?.code, stale.code);
  assert.equal((await lookup(member, freshReview)).error?.code, stale.code);
  assert.equal((await lookup(outsider, freshReview)).error?.code, '42501');
  assert.equal((await lookup(freshOwner, freshReview, outsiderHome)).error?.code, '42501');
  for (const denied of [anon, service]) {
    const result = await lookup(denied, freshReview);
    assert.ok(result.error);
    assert.equal(result.data, null);
  }
  for (const { id: accountId } of [subscriptionAccount, chargeAccount]) {
    await updateAccount(owner, accountId, { is_hidden: true });
    assert.equal((await lookup(freshOwner, freshReview)).error?.code, stale.code);
    if (accountId === chargeAccount.id) await assert.rejects(recover(), /Could not verify the final charge/);
    else assert.equal(await recover(), 'saved');
    await updateAccount(owner, accountId, { is_hidden: false });
    assert.equal(resultData(await lookup(freshOwner, freshReview)), id);
    assert.equal(await recover(), 'saved');
  }
  assert.deepEqual(await counts(id), { bills: 1, receipts: 1 });

  resultData(await owner.from('recurring_bill_plans').delete().eq('id', id).abortSignal(signal));
  assert.equal((await rpc(freshOwner, freshReview, id)).error?.code, '40001');
  assert.equal(resultData(await lookup(freshOwner, freshReview)), null);
  assert.equal(await read(freshOwner, id), null);
  assert.deepEqual(await counts(id), { bills: 0, receipts: 1 });
  assert.equal(await recover(), 'deleted');
  console.log('Passed the final bill charge race, rollback, authorized lookup, request recovery, hidden accounts and deletion replay protection.');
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

async function checkAssistedBillConfirmationDays({ client, readers, service, householdId, signal, setGate, waitForLock }) {
  const { assistedBillRequestDetail, resolveAssistedBill } = await import(new URL('db/assistedBills.ts', core));
  const { saveBillPlan } = await import(new URL('db/recurring.ts', core));
  const owner = client(readers.owner);
  const freshOwner = client(readers.owner);
  const scope = { householdId, userId: readers.owner.id };
  const details = (reader, caseId) => assistedBillRequestDetail(reader, caseId, signal);
  const rpc = (reader, name, args) => reader.rpc(name, args).abortSignal(signal);
  const schedule = async (id) => resultData(await owner.from('recurring_bill_plans').select('*')
    .eq('id', id).single().abortSignal(signal));
  const cases = [
    { name: 'Fixture Pacific offer', zone: 'America/Los_Angeles', publication: '2001-04-05T00:30:00Z',
      expiry: '2001-04-06', date: '2001-04-04', rejected: ['2001-04-03', '2001-04-07'] },
    { name: 'Fixture UTC plus fourteen offer', zone: 'Pacific/Kiritimati', publication: '2001-04-05T23:30:00Z',
      expiry: '2001-04-05', date: '2001-04-06', rejected: ['2001-04-05', '2001-04-07'] },
    { name: 'Fixture legacy cancellation', zone: 'America/Los_Angeles', publication: null,
      expiry: null, date: '2001-04-04', rejected: ['1899-12-31'] },
  ];

  for (const { name, zone, publication, expiry, date, rejected } of cases) {
    const billId = randomUUID();
    const action = publication ? 'confirmed_offer' : 'confirmed_cancelled';
    await saveBillPlan(owner, scope, {
      name, amount_cents: 5000, currency: 'USD', cadence: 'monthly', anchor_date: '2001-04-01',
      state: 'tracked', classification: publication ? 'bill' : 'subscription',
      account_id: null, source_payment_id: null, evidence_ids: [],
    }, undefined, undefined, billId, signal);
    const before = await schedule(billId);
    const caseId = resultData(await rpc(service, 'qa_seed_assisted_confirmation_case', {
      p_bill_id: billId, p_published_at: publication, p_expiration_day: expiry,
    }));
    const pending = await details(owner, caseId);
    assert.equal(pending.bill_id, billId);
    assert.equal(pending.resolution, null);
    const requestId = randomUUID();
    const request = { p_case_id: caseId, p_revision: pending.revision, p_request_id: requestId,
      p_action: action, p_confirmation_date: date };
    const localRequest = { ...request, p_time_zone: zone };
    for (const reader of [readers.member, readers.outsider]) {
      const other = client(reader);
      assert.equal(await details(other, caseId), null);
      assert.equal((await rpc(other, 'assisted_bill_resolve_local', localRequest)).error?.code, '42501');
    }
    for (const invalidDate of rejected) {
      assert.equal((await rpc(owner, 'assisted_bill_resolve_local', {
        ...localRequest, p_confirmation_date: invalidDate,
      })).error?.code, '22023');
    }
    const confirm = (reader) => resolveAssistedBill(reader, pending, requestId, action, date, zone, signal);
    if (publication) {
      assert.equal((await rpc(owner, 'assisted_bill_resolve', request)).error?.code, '22023');
      const lost = loseReply('assisted_bill_resolve_local');
      await assert.rejects(confirm(client(readers.owner, lost.adapt)), /Could not confirm this update/);
      assert.equal(lost.committed, true);
    } else {
      assert.equal(resultData(await rpc(owner, 'assisted_bill_resolve', request)), caseId);
    }
    const closed = await details(freshOwner, caseId);
    assert.deepEqual(closed.resolution, { action, date });
    assert.equal(closed.status, 'closed');
    assert.equal(closed.revision, pending.revision + 1);
    assert.deepEqual(closed.history.map(({ action }) => action), [...pending.history.map(({ action }) => action), action]);
    assert.equal(await confirm(freshOwner), caseId);
    assert.equal(resultData(await rpc(freshOwner, 'assisted_bill_resolve', request)), caseId);
    assert.equal((await rpc(freshOwner, 'assisted_bill_resolve_local', {
      ...localRequest, p_confirmation_date: rejected[0],
    })).error?.code, '22023');
    assert.deepEqual(await details(owner, caseId), closed);
    assert.deepEqual(await schedule(billId), before);
  }
  const billId = randomUUID();
  await saveBillPlan(owner, scope, {
    name: 'Fixture subscription for playbook review', amount_cents: 5000, currency: 'USD', cadence: 'monthly',
    anchor_date: '2001-04-01', state: 'tracked', classification: 'subscription',
    account_id: null, source_payment_id: null, evidence_ids: [],
  }, undefined, undefined, billId, signal);
  const bill = await schedule(billId);
  resultData(await rpc(service, 'qa_approve_assisted_playbook', {
    p_actor: readers.outsider.id, p_session: readers.outsider.session,
  }));
  const [provider] = resultData(await rpc(owner, 'assisted_bill_options', {
    p_bill_id: billId, p_plan_revision: bill.updated_at, p_kind: 'cancel',
  }));
  assert.ok(provider?.scope_version);
  const caseId = randomUUID();
  await setGate(true);
  let revoke, submit;
  try {
    revoke = rpc(service, 'qa_expire_assisted_playbook', {}).then((result) => result);
    await waitForLock('held', 'The fixture did not hold the provider approval row');
    submit = rpc(owner, 'assisted_bill_submit', {
      p_case_id: caseId, p_bill_id: billId, p_plan_revision: bill.updated_at, p_kind: 'cancel',
      p_provider: provider, p_consent_version: 1,
    }).then((result) => result);
    await waitForLock('blocked', 'The intake write did not wait for the provider approval');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  resultData(await revoke);
  assert.equal((await submit).error?.code, '55000');
  assert.equal(await details(owner, caseId), null);
  console.log('Passed concierge playbook expiry while intake was waiting for provider approval.');
  console.log('Passed concierge confirmation dates across both UTC midnight boundaries, private outcomes, legacy and exact retries, and unchanged schedules.');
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
  await checkPages(request(member, { ...filtered, search: 'CAFÉ' }), sharedRows,
    'A single word finds decomposed text within the reader’s own scope');
  await checkPages(request(member, { ...filtered, search: 'Café · 東京' }), sharedRows,
    'An accented reference keeps its punctuation and whitespace');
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

async function checkAppleCardImport({ client, readers, service, householdId, signal, writeWhileChangingSharing }) {
  const { parseAppleCardStatement } = await import(new URL('domain/appleCardStatement.ts', core));
  const { buildGroupTypeByCategoryId, reportableTransactions, summarizePeriod } = await import(new URL('domain/reports.ts', core));
  const { parseTransactionCsvFile, buildImportRows, detectColumns } = await import(new URL('domain/csvImport.ts', core));
  const { prepareCsvImport } = await import(new URL('db/import.ts', core));
  const owner = client(readers.owner);
  const item = resultData(await service.from('plaid_items').insert({
    household_id: householdId, owner_user_id: readers.owner.id, plaid_environment: 'sandbox',
    plaid_item_id: 'fictional-card-statement-item', institution_name: 'Fictional statement bank',
  }).select('id').single().abortSignal(signal));
  const destination = resultData(await service.from('accounts').insert({
    household_id: householdId, owner_user_id: readers.owner.id, name: 'Fictional USD card',
    currency: 'USD', type: 'credit', is_asset: false, is_manual: false, visibility: 'private',
    current_balance_cents: -12000, plaid_item_id: item.id, plaid_account_id: 'fictional-statement-card',
  }).select().single().abortSignal(signal));
  const scope = { household_id: householdId, account_id: destination.id, currency: 'USD' };
  resultData(await service.from('transactions').insert([
    { ...scope, date: '2026-03-06', authorized_date: '2026-03-02',
      description: 'Coffee cart', amount_cents: -1570, plaid_transaction_id: 'fictional-card-purchase' },
    { ...scope, date: '2026-03-04', authorized_date: '2026-03-03',
      description: 'Garden shop', amount_cents: -4025, plaid_transaction_id: 'fictional-card-authorization' },
    { ...scope, date: '2026-03-06', description: 'Friday bookstore', amount_cents: -2020 },
  ]).abortSignal(signal));

  const csv = parseTransactionCsvFile([
    'Transaction Date,Clearing Date,Description,Merchant,Category,Type,Amount (USD),Purchased By',
    '03/03/2026,03/05/2026,Coffee cart,Fictional merchant,Food,Sale,15.70,Fixture purchaser',
    '03/04/2026,03/06/2026,Coffee refund,Fictional merchant,Food,Refund,-1.25,Fixture purchaser',
    '03/06/2026,03/07/2026,PAYMENT,Fictional bank,Transfer,Payment,-25,Fixture purchaser',
    '03/03/2026,03/08/2026,Garden shop,Fictional merchant,Home,Sale,40.25,Fixture purchaser',
    '03/06/2026,03/09/2026,Friday bookstore,Fictional merchant,Books,Sale,20.20,Fixture purchaser',
  ].join('\r\n'));
  const { grid, transactionDates, paymentRows } = parseAppleCardStatement(csv.grid, 100);
  const { rows: entries, problems } = buildImportRows(grid, detectColumns(grid[0]), {
    lines: csv.lines, currency: 'USD', dateOrder: 'iso', amountSign: 'positive-inflow', amountFormat: 'decimal-point',
  });
  assert.deepEqual(problems, []);
  const rows = entries.map((row, index) => ({
    ...row, transactionDate: transactionDates[index], transferCandidate: paymentRows.includes(index + 1),
  }));
  assert.deepEqual(rows.map(row => row.transactionDate), ['2026-03-03', '2026-03-04', '2026-03-06', '2026-03-03', '2026-03-06']);
  assert.doesNotMatch(JSON.stringify(rows), /Fixture purchaser|Fictional merchant|Fictional bank|Food|Transfer|Home|Books/);
  const input = {
    accountId: destination.id, currency: 'USD', rows,
    bankStatement: { format: 'apple-card', readerId: readers.owner.id, requestId: randomUUID(), destination },
  };
  const preview = await prepareCsvImport(owner, input, undefined, signal);
  assert.deepEqual(preview.plan.possibleMatches.map(({ line }) => line), [2, 5, 6]);
  assert.deepEqual(preview.plan.toImport.map(({ line }) => line), [3, 4]);
  const approval = { approved: [3, 4], reviewedPossible: [2, 5, 6], reviewedPending: [], overrides: [] };
  const loss = loseReply('import_reviewed_apple_card');
  await assert.rejects(prepareCsvImport(client(readers.owner, loss.adapt), input, approval, signal));
  assert.equal(loss.committed, true);
  const recovery = await prepareCsvImport(client(readers.owner), input, undefined, signal);
  assert.equal(recovery.statementSaved, true);
  assert.equal(recovery.imported, 0);
  assert.deepEqual(recovery.plan.duplicates.map(({ line }) => line), [3, 4]);
  const replay = await prepareCsvImport(owner, input, approval, signal);
  assert.equal(replay.imported, 2);
  assert.equal(replay.statementSaved, true);
  const savedPayment = resultData(await owner.from('transactions').select('category_id, transfer_pair_id, category_overridden')
    .eq('account_id', destination.id).eq('amount_cents', 2500).single().abortSignal(signal));
  const transfer = resultData(await owner.from('categories').select('id').eq('household_id', householdId)
    .eq('system_key', 'credit_card_payment').single().abortSignal(signal));
  assert.deepEqual(savedPayment, { category_id: transfer.id, transfer_pair_id: null, category_overridden: true });
  const types = buildGroupTypeByCategoryId(
    resultData(await owner.from('categories').select('id, group_id').eq('household_id', householdId).abortSignal(signal)),
    resultData(await owner.from('category_groups').select('id, type').eq('household_id', householdId).abortSignal(signal)));
  const posted = resultData(await owner.from('transactions')
    .select('id, amount_cents, category_id, transfer_pair_id, is_hidden, is_pending, deleted_at, parent_id, has_splits')
    .eq('account_id', destination.id).order('amount_cents').abortSignal(signal));
  assert.deepEqual(reportableTransactions(posted, types).map(row => row.amount_cents), [-4025, -2020, -1570, 125]);
  assert.deepEqual(summarizePeriod(posted, types), {
    incomeCents: 0, spendingCents: 7490, netCents: -7490, savingsRate: null, countedTransactions: 4,
  });
  console.log('Passed Wallet report totals with an unpaired payment, an expense credit and three purchases.');
  await assert.rejects(prepareCsvImport(owner, {
    ...input, rows: rows.map(row => ({ ...row, transferCandidate: false })),
  }, approval, signal));
  await assert.rejects(prepareCsvImport(owner, {
    ...input, rows: rows.map(row => row.line === 6 ? { ...row, transactionDate: '2026-03-05' } : row),
  }, approval, signal));
  const postings = (reader) => reader.from('transactions').select('date, amount_cents').eq('account_id', destination.id)
    .order('amount_cents').abortSignal(signal);
  assert.deepEqual(resultData(await postings(owner)), [
    { date: '2026-03-04', amount_cents: -4025 }, { date: '2026-03-06', amount_cents: -2020 },
    { date: '2026-03-06', amount_cents: -1570 }, { date: '2026-03-06', amount_cents: 125 },
    { date: '2026-03-07', amount_cents: 2500 },
  ]);
  for (const reader of [readers.member, readers.outsider]) {
    assert.deepEqual(resultData(await postings(client(reader))), []);
    await assert.rejects(prepareCsvImport(client(reader), {
      ...input, bankStatement: { ...input.bankStatement, readerId: reader.id },
    }, undefined, signal));
  }
  assert.equal(resultData(await owner.from('accounts').select('current_balance_cents').eq('id', destination.id)
    .single().abortSignal(signal)).current_balance_cents, -12000);
  console.log('Passed Apple Card clearing, authorization and original purchase dates, receipt recovery, replay and reader isolation.');
  await checkLateCardCredits({ client, readers, service, signal, scope, accountId: destination.id, writeWhileChangingSharing });
}

async function checkLateCardCredits({ client, readers, service, signal, scope, accountId, writeWhileChangingSharing }) {
  const { fetchCsvPurchaseOverlaps, hideCsvPurchaseOverlap } = await import(new URL('db/import.ts', core));
  const owner = client(readers.owner);
  const secondSession = client(readers.owner);
  const range = { start: '2026-03-01', end: '2026-03-31' };
  const lookup = (reader) => fetchCsvPurchaseOverlaps(reader, accountId, range, signal);
  const ledger = async () => resultData(await service.from('transactions')
    .select('id, date, amount_cents, description, is_hidden, is_pending, transfer_pair_id')
    .eq('account_id', accountId).order('id').abortSignal(signal));
  assert.deepEqual((await lookup(owner)).pairs, []);
  // These bank entries arrive after the owner has saved the Wallet file.
  // The sync procedure is exercised separately by the migration tests.
  resultData(await service.from('transactions').insert([
    { ...scope, date: '2026-03-09', description: 'Coffee refund', amount_cents: 125,
      plaid_transaction_id: 'fictional-late-refund' },
    { ...scope, date: '2026-03-08', description: 'Card payment', amount_cents: 2500,
      plaid_transaction_id: 'fictional-late-payment',
      plaid_category: { primary: 'LOAN_PAYMENTS', detailed: 'LOAN_PAYMENTS_CREDIT_CARD_PAYMENT', confidence_level: 'HIGH' } },
  ]).abortSignal(signal));
  const before = await ledger();
  assert.equal(before.length, 7);
  const { pairs, limited } = await lookup(owner);
  assert.equal(limited, false);
  assert.deepEqual(pairs.map(pair => pair.evidence).sort(), ['card-payment', 'nearby-bank-posting']);
  assert.ok(pairs.every(pair => pair.accountVisibility === 'private'));
  // An already-installed app must never receive credit or payment rows.
  assert.deepEqual(resultData(await owner.rpc('read_csv_purchase_overlaps', {
    p_account_id: accountId, p_start: range.start, p_end: range.end,
  }).abortSignal(signal)), []);
  for (const reader of [readers.member, readers.outsider]) {
    await assert.rejects(lookup(client(reader)), { code: '42501' });
  }
  assert.deepEqual(await ledger(), before);
  for (const pair of pairs) {
    const bank = pair.entries.find(entry => entry.source === 'bank');
    const imported = pair.entries.find(entry => entry.source === 'other');
    assert.ok(bank && imported && bank.amount_cents > 0);
    const hide = reader => hideCsvPurchaseOverlap(reader, accountId, range, bank, imported, pair.accountVisibility);
    const attempts = await Promise.allSettled([hide(owner), hide(secondSession)]);
    const accepted = attempts.filter(result => result.status === 'fulfilled');
    const rejected = attempts.filter(result => result.status === 'rejected');
    assert.equal(accepted.length, 1);
    assert.equal(rejected.length, 1);
    assert.equal(rejected[0].reason.code, '40001');
    assert.deepEqual(await ledger(), before.map(row => row.id === imported.id ? { ...row, is_hidden: true } : row));
    assert.equal((await lookup(owner)).pairs.length, 1);
    const undo = reader => reader.rpc('undo_ledger_bulk_change', { p_undo_id: accepted[0].value }).abortSignal(signal);
    const restored = resultData(await undo(owner));
    assert.deepEqual(resultData(await undo(secondSession)), restored);
    assert.deepEqual(await ledger(), before);
    assert.equal((await lookup(secondSession)).pairs.length, 2);
  }
  assert.equal(resultData(await owner.from('accounts').select('current_balance_cents').eq('id', accountId)
    .single().abortSignal(signal)).current_balance_cents, -12000);
  const hidePayment = (pair) => hideCsvPurchaseOverlap(secondSession, accountId, range,
    pair.entries.find(entry => entry.source === 'bank'), pair.entries.find(entry => entry.source === 'other'), pair.accountVisibility);
  const payment = async () => (await lookup(owner)).pairs.find(pair => pair.evidence === 'card-payment');
  const privateReview = await payment();
  const racedHide = await writeWhileChangingSharing(accountId, 'family', () => hidePayment(privateReview));
  assert.equal(racedHide.error?.code, stale.code);
  assert.deepEqual(await ledger(), before);
  const sharedReview = await payment();
  assert.equal(sharedReview.accountVisibility, 'family');
  const undoId = await hidePayment(sharedReview);
  const hidden = await ledger();
  assert.equal(hidden.filter(row => row.is_hidden).length, 1);
  const racedUndo = await writeWhileChangingSharing(accountId, 'private', async () => {
    const result = await secondSession.rpc('undo_ledger_bulk_change', { p_undo_id: undoId }).abortSignal(signal);
    if (result.error) throw result.error;
    return result.data;
  });
  assert.equal(racedUndo.error?.code, stale.code);
  assert.deepEqual(await ledger(), hidden);
  assert.deepEqual(resultData(await client(readers.member).from('transactions').select('id').eq('account_id', accountId)), []);
  console.log('Passed late credits, Wallet payments, installed-client reads, competing confirmations, Undo replay and visibility changes under lock.');
}

async function checkLateDepositoryCredit({ client, readers, service, householdId, signal }) {
  const { fetchCsvPurchaseOverlaps, hideCsvPurchaseOverlap, prepareCsvImport } = await import(new URL('db/import.ts', core));
  const owner = client(readers.owner);
  const secondSession = client(readers.owner);
  const item = resultData(await service.from('plaid_items').insert({
    household_id: householdId, owner_user_id: readers.owner.id, plaid_environment: 'sandbox',
    plaid_item_id: 'fictional-deposit-overlap-item', institution_name: 'Fictional statement bank',
  }).select('id').single().abortSignal(signal));
  const destination = resultData(await service.from('accounts').insert({
    household_id: householdId, owner_user_id: readers.owner.id, name: 'Fictional USD checking',
    currency: 'USD', type: 'depository', subtype: 'checking', is_asset: true, is_manual: false, visibility: 'private',
    current_balance_cents: 185000, plaid_item_id: item.id, plaid_account_id: 'fictional-deposit-overlap-account',
  }).select().single().abortSignal(signal));
  const date = '2026-03-20';
  const authorization = '2026-03-14';
  const range = { start: date, end: date };
  const description = 'Fictional Mill Payroll';
  const amountCents = 125000;
  const input = { accountId: destination.id, currency: 'USD', rows: [{ line: 2, date, description, amountCents }],
    bankStatement: { format: 'ofx', readerId: readers.owner.id, requestId: randomUUID(), destination } };
  const preview = await prepareCsvImport(owner, input, undefined, signal);
  assert.deepEqual(preview.plan.toImport.map(({ line }) => line), [2]);
  assert.equal((await prepareCsvImport(owner, input, {
    approved: [2], reviewedPossible: [], reviewedPending: [], overrides: [],
  }, signal)).imported, 1);
  const lookup = reader => fetchCsvPurchaseOverlaps(reader, destination.id, range, signal);
  assert.deepEqual((await lookup(owner)).pairs, []);
  const posting = { household_id: householdId, account_id: destination.id, currency: 'USD',
    date, amount_cents: amountCents, description, original_description: description };
  resultData(await service.from('transactions').insert({ ...posting, authorized_date: authorization,
    plaid_transaction_id: 'fictional-late-paycheck' }).abortSignal(signal));
  const [{ entries, accountVisibility, evidence }] = (await lookup(owner)).pairs;
  assert.equal(evidence, 'same-date');
  const bank = entries.find(entry => entry.source === 'bank');
  const extra = entries.find(entry => entry.source === 'other');
  assert.ok(bank && extra);
  for (const reader of [readers.member, readers.outsider]) await assert.rejects(lookup(client(reader)), { code: '42501' });
  const hide = () => hideCsvPurchaseOverlap(secondSession, destination.id, range, bank, extra, accountVisibility);
  const pending = resultData(await service.from('transactions').insert({
    ...posting, date: '2026-03-21', is_pending: true, plaid_transaction_id: 'fictional-pending-paycheck',
  }).select('id').single().abortSignal(signal));
  assert.deepEqual((await lookup(owner)).pairs, []);
  await assert.rejects(hide(), { code: '40001' });
  const waiting = resultData(await owner.from('transactions').select('is_hidden')
    .eq('account_id', destination.id).abortSignal(signal));
  assert.equal(waiting.length, 3);
  assert.ok(waiting.every(row => !row.is_hidden));
  resultData(await service.from('transactions').delete().eq('id', pending.id).abortSignal(signal));
  assert.equal((await lookup(owner)).pairs.length, 1);
  const receipt = await hide();
  assert.deepEqual((await lookup(owner)).pairs, []);
  resultData(await owner.rpc('undo_ledger_bulk_change', { p_undo_id: receipt }).abortSignal(signal));
  const [restored] = (await lookup(owner)).pairs;
  const restoredBank = restored.entries.find(entry => entry.source === 'bank');
  const restoredExtra = restored.entries.find(entry => entry.source === 'other');
  resultData(await service.from('transactions').insert({ ...posting, date: authorization }).abortSignal(signal));
  assert.deepEqual((await lookup(owner)).pairs, []);
  await assert.rejects(hideCsvPurchaseOverlap(secondSession, destination.id, range, restoredBank, restoredExtra, accountVisibility),
    { code: '40001' });
  const kept = resultData(await owner.from('transactions').select('amount_cents, is_hidden').eq('account_id', destination.id).abortSignal(signal));
  assert.equal(kept.length, 3);
  assert.ok(kept.every(row => row.amount_cents === amountCents && !row.is_hidden));
  const balance = resultData(await owner.from('accounts').select('current_balance_cents').eq('id', destination.id).single().abortSignal(signal));
  assert.equal(balance.current_balance_cents, 185000);
  for (const [i, memo] of ['ONLINE_TRANSFER_SAVINGS_1234', 'PAYMENT_RECEIVED_1234', 'ACH_DEPOSIT_XXXX'].entries()) {
    const row = { ...posting, amount_cents: 4700 + i, description: memo, original_description: memo };
    resultData(await service.from('transactions').insert([
      row, { ...row, plaid_transaction_id: 'fictional-transfer-credit-' + i },
    ], { defaultToNull: false }).abortSignal(signal));
  }
  assert.deepEqual((await lookup(owner)).pairs, []);
  console.log('Passed checking deposit overlap, Hide, Undo, competing pending and authorization-date deposits, and transfer and masked memo exclusions.');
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

async function checkSimplefinPostingReceipts({ client, readers, service, householdId, account, date, signal,
  writeWhileChangingSharing, setGate, waitForLock, readEditor, saveEditor }) {
  const { checkSimplefinImportReceipt, prepareCsvImport } = await import(new URL('db/import.ts', core));
  const { applyReviewedTransactionAction } = await import(new URL('db/transactions.ts', core));
  const owner = client(readers.owner);
  const member = client(readers.member);
  const scope = { p_owner: readers.owner.id, p_household: householdId, p_session: readers.owner.session, p_aal: 'aal1' };
  const connectionAction = (action, connection = null, envelope = null) => service.rpc('simplefin_connection_action', {
    ...scope, p_action: action, p_connection: connection, p_envelope: envelope, p_calendar: null,
  }).abortSignal(signal).then(resultData);
  const { connectionId } = await connectionAction('begin');
  assert.ok(connectionId);
  await connectionAction('finish', connectionId, 'v1:' + 'a'.repeat(16) + ':' + 'b'.repeat(64));

  const digest = (...parts) => createHash('sha256').update(JSON.stringify(['mintea:simplefin:posting:v1', ...parts])).digest('hex');
  const posting = (key, description, amountCents = -850) => ({ key, date, description, amountCents });
  const source = (key, ...postings) => ({ key, postings });
  async function stage(...sources) {
    // Advance only the fixture cooldown. The real service RPC still verifies
    // the session, current connection and calendar for every fictional read.
    resultData(await service.rpc('qa_expire_simplefin_refresh', { p_connection_id: connectionId }).abortSignal(signal));
    const { calendar } = await connectionAction('read', connectionId);
    const accounts = sources.map(({ key, postings }) => {
      const accountDigest = digest('fictional-bridge-connection', key);
      return { currency: 'USD', source_digest: accountDigest,
        postings: postings.map((row) => ({ posting_digest: digest(accountDigest, row.key), date: row.date,
          posted: Date.parse(row.date + 'T12:00:00Z') / 1000,
          amount_cents: row.amountCents, description: row.description })) };
    });
    const { reviewIds } = resultData(await service.rpc('stage_simplefin_posting_reviews', {
      ...scope, p_connection: connectionId, p_calendar: calendar, p_accounts: accounts,
    }).abortSignal(signal));
    assert.equal(reviewIds.length, sources.length);
    assert.ok(reviewIds.every(Boolean));
    return sources.map(({ postings }, index) => ({ reviewId: reviewIds[index],
      rows: postings.map(({ date, description, amountCents }, row) => ({ line: row + 2, date, description, amountCents })) }));
  }

  const statement = (destination, { reviewId, rows }) => ({ accountId: destination.id, currency: 'USD', rows,
    bankStatement: { format: 'simplefin', readerId: readers.owner.id, requestId: randomUUID(), destination, simplefinReviewId: reviewId } });
  const approval = (...lines) => ({ approved: lines, reviewedPossible: [], reviewedPending: [], overrides: [] });
  const check = (input) => prepareCsvImport(owner, input, undefined, signal);
  const checkReceipt = (who, input) => checkSimplefinImportReceipt(who, householdId, input.bankStatement.requestId, signal);
  const entries = (who, accountId) => who.from('transactions').select('id,account_id,date,description,amount_cents,updated_at')
    .eq('account_id', accountId).is('deleted_at', null).order('id').abortSignal(signal).then(resultData);

  const visibilityDestination = await account(owner, householdId, 'Private SimpleFIN visibility fixture', 'private');
  const [visibilityReview] = await stage(source('visibility', posting('purchase', 'Fictional purchase reviewed for a private account')));
  const visibilityInput = statement(visibilityDestination, visibilityReview);
  assert.deepEqual((await check(visibilityInput)).plan.toImport.map(({ line }) => line), [2]);
  const visibilityRace = await writeWhileChangingSharing(visibilityDestination.id, 'family',
    () => prepareCsvImport(owner, visibilityInput, approval(2), signal));
  assert.match(visibilityRace.error?.message ?? '', /destination changed/i);
  assert.deepEqual(await entries(owner, visibilityDestination.id), []);
  assert.deepEqual(await entries(member, visibilityDestination.id), []);
  console.log('Passed the concurrent Family visibility change during a reviewed SimpleFIN import.');

  const firstDestination = await account(owner, householdId, 'Private SimpleFIN receipt fixture', 'private');
  const secondDestination = await account(owner, householdId, 'Alternate SimpleFIN receipt destination', 'private');
  const purchase = posting('first-purchase', 'Fictional SimpleFIN bakery');
  const distinct = posting('second-purchase', purchase.description);
  const independent = posting(purchase.key, 'Fictional SimpleFIN bookshop');
  const [firstReview, otherSource] = await stage(source('checking', purchase), source('credit', independent));
  const selected = statement(firstDestination, firstReview);
  const competing = statement(secondDestination, firstReview);
  for (const input of [selected, competing]) assert.deepEqual((await check(input)).plan.toImport.map(({ line }) => line), [2]);
  const foreignReview = { ...selected, bankStatement: { ...selected.bankStatement, simplefinReviewId: otherSource.reviewId } };
  await assert.rejects(check(foreignReview), /SimpleFIN preview or destination changed/);
  assert.equal(await checkReceipt(owner, selected), null);

  const lost = loseReply('import_reviewed_simplefin_statement');
  await setGate(true);
  const firstSave = prepareCsvImport(client(readers.owner, lost.adapt), selected, approval(2), signal)
    .then((value) => ({ value }), (error) => ({ error }));
  let secondSave;
  try {
    await waitForLock('held', 'The first SimpleFIN import did not hold its posting receipt');
    secondSave = prepareCsvImport(client(readers.owner), competing, approval(2), signal)
      .then((value) => ({ value }), (error) => ({ error }));
    await waitForLock('blocked', 'The second SimpleFIN import did not wait for the first posting receipt');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  assert.ok((await firstSave).error);
  assert.equal(lost.committed, true);
  assert.equal(await checkReceipt(owner, selected), 1);
  assert.equal(await checkReceipt(member, selected), null);
  const concurrent = await secondSave;
  assert.ifError(concurrent.error);
  assert.equal(concurrent.value.changed, true);
  assert.equal(concurrent.value.imported, 0);
  assert.deepEqual(concurrent.value.plan.duplicates.map(({ line }) => line), [2]);
  assert.equal(await checkReceipt(owner, competing), null);
  assert.deepEqual(await entries(owner, secondDestination.id), []);
  const savedRows = await entries(owner, firstDestination.id);
  assert.equal(savedRows.length, 1);
  const [saved] = savedRows;

  // Start with an authenticated reader, wait for the real destination lock,
  // then expire the session before allowing either private response through.
  const expire = async (expired) => assert.equal(resultData(await service.rpc('qa_set_session_expiry', {
    p_session: readers.owner.session, p_expired: expired,
  }).abortSignal(signal)), true);
  async function expireWhileWaiting(destination, request) {
    await setGate(true);
    const holding = service.from('accounts').update({ name: destination.name }).eq('id', destination.id)
      .select('id').single().abortSignal(signal).then((result) => result);
    let waiting;
    let released = false;
    try {
      await waitForLock('held', 'The account write did not hold the SimpleFIN destination');
      waiting = request().then((value) => ({ value }), (error) => ({ error }));
      await waitForLock('blocked', 'The SimpleFIN request did not wait for its destination');
      await expire(true);
      await setGate(false);
      released = true;
      assert.deepEqual(resultData(await holding), { id: destination.id });
      const result = await waiting;
      assert.match(result.error?.message ?? '', /Could not verify this SimpleFIN review/);
      assert.equal(result.value, undefined);
      assert.equal(await checkReceipt(owner, selected), null);
    } finally {
      if (!signal.aborted) {
        if (!released) await setGate(false);
        await expire(false);
      }
    }
  }
  await expireWhileWaiting(firstDestination, () => prepareCsvImport(owner, selected, approval(2), signal));
  await expireWhileWaiting(secondDestination, () => check(competing));
  assert.equal((await prepareCsvImport(owner, selected, approval(2), signal)).imported, 1);
  assert.deepEqual(await entries(owner, firstDestination.id), savedRows);
  assert.deepEqual(await entries(owner, secondDestination.id), []);
  assert.equal(await checkReceipt(owner, selected), 1);
  console.log('Passed SimpleFIN session expiration while the replay and preview wait for their destination lock.');

  async function confirmDuringLedgerEdit(key, before, patch, expireSession = false) {
    const destination = await account(owner, householdId, 'Private SimpleFIN ' + key + ' edit fixture', 'private');
    const description = 'Fictional SimpleFIN concurrent ledger row';
    const amount = -7311;
    const existing = resultData(await service.from('transactions').insert({
      household_id: householdId, account_id: destination.id, currency: 'USD', description,
      date, amount_cents: amount, ...before,
    }).select('id').single().abortSignal(signal));
    const [review] = await stage(source(key, posting('ledger-edit', description, amount)));
    const input = statement(destination, review);
    assert.deepEqual((await check(input)).plan.toImport.map(({ line }) => line), [2]);

    await setGate(true);
    // The direct edit holds the ledger row without updating the account key.
    const editing = service.from('transactions').update(patch).eq('id', existing.id)
      .select('id').single().abortSignal(signal).then((result) => result);
    let released = false;
    try {
      await waitForLock('held', 'The SimpleFIN ledger edit did not hold the transaction row');
      const confirming = prepareCsvImport(owner, input, approval(2), signal).then((value) => ({ value }), (error) => ({ error }));
      // A wait on the receipt test's advisory gate would be too late. The
      // approval must wait on the edit's transaction before matching.
      await waitForLock('rowBlocked', 'The SimpleFIN approval did not wait for the ledger edit before matching');
      if (expireSession) await expire(true);
      await setGate(false);
      released = true;
      assert.deepEqual(resultData(await editing), existing);
      const outcome = await confirming;
      if (expireSession) {
        assert.match(outcome.error?.message ?? '', /Could not verify this SimpleFIN review/);
        assert.equal(outcome.value, undefined);
      } else {
        assert.ifError(outcome.error);
        assert.equal(outcome.value.changed, true);
        assert.equal(outcome.value.imported, 0);
        assert.equal(outcome.value.statementSaved, false);
        assert.deepEqual(outcome.value.plan.possibleMatches.map(({ line }) => line), [2]);
        assert.equal(await checkReceipt(owner, input), null);
      }
    } finally {
      if (!signal.aborted) {
        if (!released) await setGate(false);
        if (expireSession) await expire(false);
      }
    }
    const after = await entries(owner, destination.id);
    assert.deepEqual(after.map(({ id, date, amount_cents }) => ({ id, date, amount_cents })), [{ id: existing.id, date, amount_cents: amount }]);
    assert.equal(await checkReceipt(owner, input), null);
  }
  await confirmDuringLedgerEdit('amount', { amount_cents: -7301 }, { amount_cents: -7311 });
  await confirmDuringLedgerEdit('date', { date: new Date(Date.parse(date) - 10 * 86_400_000).toISOString().slice(0, 10) }, { date });
  await confirmDuringLedgerEdit('expired-session', { amount_cents: -7301 }, { amount_cents: -7311 }, true);
  console.log('Passed SimpleFIN approval and session rechecks after concurrent amount and date edits.');

  const [combinedReview] = await stage(source('checking', purchase, distinct));
  const combined = statement(firstDestination, combinedReview);
  const duplicates = (result) => result.plan.duplicates.map(({ line }) => line);
  const combinedPlan = await check(combined);
  assert.deepEqual(duplicates(combinedPlan), [2]);
  assert.deepEqual(combinedPlan.plan.toImport.map(({ line }) => line), [3]);
  assert.deepEqual(combinedPlan.plan.possibleMatches, []);
  assert.equal((await prepareCsvImport(owner, combined, approval(3), signal)).imported, 1);
  const [removed] = (await entries(owner, firstDestination.id)).filter(({ id }) => id !== saved.id);
  assert.ok(removed);
  const revision = await readEditor(owner, saved.id);
  const edited = await saveEditor(owner, revision, { description: 'Fictional owner edit to SimpleFIN bakery', amount_cents: -875 });
  assert.equal(edited.transaction.amount_cents, -875);
  await applyReviewedTransactionAction(owner, removed.id, { kind: 'remove', rows: [{ id: removed.id, updated_at: removed.updated_at }] });

  const [refreshed, independentReview] = await stage(source('checking', purchase, distinct), source('credit', independent));
  for (const destination of [firstDestination, secondDestination]) {
    const result = await check(statement(destination, refreshed));
    assert.deepEqual(duplicates(result), [2, 3]);
    assert.deepEqual(result.plan.toImport, []);
  }
  const recovered = await prepareCsvImport(client(readers.owner), selected, undefined, signal);
  assert.equal(recovered.statementSaved, true);
  assert.equal(recovered.imported, 0);
  assert.deepEqual(duplicates(recovered), [2]);
  const replay = await prepareCsvImport(owner, selected, approval(2), signal);
  assert.equal(replay.statementSaved, true);
  assert.equal(replay.imported, 1);
  assert.deepEqual((await entries(owner, firstDestination.id)).map(({ id, description, amount_cents }) => ({ id, description, amount_cents })),
    [{ id: saved.id, description: edited.transaction.description, amount_cents: -875 }]);

  // A provider may reuse a posting ID in another account. The independently
  // staged source can post its own purchase despite the matching raw ID.
  const independentInput = statement(secondDestination, independentReview);
  assert.deepEqual((await check(independentInput)).plan.toImport.map(({ line }) => line), [2]);
  assert.equal((await prepareCsvImport(owner, independentInput, approval(2), signal)).imported, 1);
  assert.deepEqual((await entries(owner, secondDestination.id)).map(({ description }) => description), [independent.description]);

  const [changedReview] = await stage(source('checking', { ...purchase, amountCents: -900 }, distinct));
  const changedInput = statement(firstDestination, changedReview);
  const changed = await check(changedInput);
  assert.deepEqual(changed.plan.changedPostings.map(({ line }) => line), [2]);
  assert.deepEqual(duplicates(changed), [3]);
  assert.deepEqual(changed.plan.toImport, []);
  const attempted = await prepareCsvImport(owner, changedInput, approval(2), signal);
  assert.equal(attempted.imported, 0);
  assert.equal(attempted.changed, true);
  assert.deepEqual(await entries(member, firstDestination.id), []);
  assert.deepEqual(await entries(member, secondDestination.id), []);

  const overlapDestination = await account(owner, householdId, 'Private SimpleFIN overlap fixture', 'private');
  const overlapDay = (offset) => new Date(Date.parse(date) + offset * 86_400_000).toISOString().slice(0, 10);
  const earlierDay = overlapDay(-4);
  const ledgerDay = overlapDay(-3);
  const laterDay = overlapDay(-2);
  const coffee = 'Fictional Coffee';
  const renamedCoffee = 'Fictional Cafe Patio';
  const plainId = '0017feed-0000-4000-8000-000000000002';
  const ledgerCoffee = { household_id: householdId, account_id: overlapDestination.id, date: ledgerDay,
    currency: 'USD', amount_cents: -850 };
  resultData(await service.from('transactions').insert([
    { ...ledgerCoffee, id: '0017feed-0000-4000-8000-000000000001', description: renamedCoffee, original_description: coffee },
    { ...ledgerCoffee, id: plainId, description: coffee, original_description: null },
  ]).abortSignal(signal));
  const [priorityReview] = await stage(source('priority',
    { ...posting('new-bakery', 'Fictional Bakery'), date: ledgerDay },
    { ...posting('later-coffee', coffee), date: laterDay },
    { ...posting('later-patio', renamedCoffee), date: laterDay },
  ));
  const priority = statement(overlapDestination, priorityReview);
  const preferred = await check(priority);
  assert.deepEqual(preferred.plan.possibleMatches.map(({ line }) => line), [3, 4]);
  assert.deepEqual(preferred.plan.toImport.map(({ line }) => line), [2]);
  const obsoleteSelection = await prepareCsvImport(owner, priority, { ...approval(4), reviewedPossible: [2, 3] }, signal);
  assert.equal(obsoleteSelection.changed, true);
  assert.equal(obsoleteSelection.imported, 0);
  assert.equal((await entries(owner, overlapDestination.id)).length, 2);
  const [overlapReview] = await stage(source('overlap',
    { ...posting('later-renamed', renamedCoffee), date: laterDay },
    { ...posting('earlier-coffee', coffee), date: earlierDay },
    { ...posting('later-coffee', coffee), date: laterDay },
    { ...posting('earlier-coffee-repeat', coffee), date: earlierDay },
    { ...posting('same-day-coffee', coffee), date: ledgerDay },
  ));
  const overlap = statement(overlapDestination, overlapReview);
  const assertOverlapLines = (result, possible, available) => {
    assert.deepEqual(result.plan.possibleMatches.map(({ line }) => line), possible);
    assert.deepEqual(result.plan.toImport.map(({ line }) => line), available);
  };
  // The earlier Coffee can use the plain row, leaving the renamed row for its later alias.
  assertOverlapLines(await check({ ...overlap, rows: overlap.rows.slice(0, 3) }), [2, 3], [4]);
  // Both earlier occurrences take precedence over a later line that appears first in the preview.
  assertOverlapLines(await check({ ...overlap, rows: overlap.rows.slice(0, 4) }), [3, 5], [2, 4]);
  assertOverlapLines(await check(overlap), [3, 6], [2, 4, 5]);

  resultData(await service.from('transactions').update({ date: laterDay }).eq('id', plainId).abortSignal(signal));
  const beforeOverlapApproval = await entries(owner, overlapDestination.id);
  const staleOverlap = await prepareCsvImport(owner, overlap, { ...approval(2, 4, 5), reviewedPossible: [3, 6] }, signal);
  assert.equal(staleOverlap.changed, true);
  assert.equal(staleOverlap.imported, 0);
  assert.equal(staleOverlap.statementSaved, false);
  assertOverlapLines(staleOverlap, [4, 6], [2, 3, 5]);
  assert.deepEqual(await entries(owner, overlapDestination.id), beforeOverlapApproval);

  await setGate(true);
  const savingOverlap = prepareCsvImport(owner, overlap, { ...approval(2, 3, 5), reviewedPossible: [4, 6] }, signal)
    .then((value) => ({ value }), (error) => ({ error }));
  let checkingOverlap;
  try {
    await waitForLock('held', 'The SimpleFIN import did not hold its overlap receipt');
    checkingOverlap = checkReceipt(client(readers.owner), overlap).then((value) => ({ value }), (error) => ({ error }));
    await waitForLock('blocked', 'The SimpleFIN receipt check did not wait for the in-flight import');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  const overlapOutcome = await savingOverlap;
  assert.ifError(overlapOutcome.error);
  const savedOverlap = overlapOutcome.value;
  assert.equal(savedOverlap.changed, false);
  assert.equal(savedOverlap.statementSaved, true);
  assert.equal(savedOverlap.imported, 3);
  const checkedOverlap = await checkingOverlap;
  assert.ifError(checkedOverlap.error);
  assert.equal(checkedOverlap.value, 3);
  const originalIds = new Set(beforeOverlapApproval.map(({ id }) => id));
  const added = (await entries(owner, overlapDestination.id)).filter(({ id }) => !originalIds.has(id));
  assert.deepEqual(added.map(({ date, description, amount_cents }) => [date, description, amount_cents]).sort(),
    [[earlierDay, coffee, -850], [earlierDay, coffee, -850], [laterDay, renamedCoffee, -850]]);

  // Hold the receipt insert after the service check. A separate operator
  // must wait for that import, then invalidate the other outstanding review.
  const activity = (enabled) => service.rpc('qa_simplefin_activity', { p_enabled: enabled }).abortSignal(signal);
  const stopDestination = await account(owner, householdId, 'SimpleFIN pause fixture', 'private');
  const beforePause = source('before-pause', posting('first', 'Fictional stationer', -8759));
  const afterPause = source('after-pause', posting('second', 'Fictional tailor', -7245));
  const [started, outstanding] = (await stage(beforePause, afterPause)).map((review) => statement(stopDestination, review));
  for (const request of [started, outstanding]) {
    assert.deepEqual((await check(request)).plan.toImport.map(({ line }) => line), [2]);
  }
  await setGate(true);
  const saving = prepareCsvImport(owner, started, approval(2), signal)
    .then((value) => ({ value }), (error) => ({ error }));
  let stopping;
  try {
    await waitForLock('held', 'The SimpleFIN save did not hold its receipt before pause');
    stopping = activity(false).then((result) => result);
    await waitForLock('rowBlocked', 'The SimpleFIN pause did not wait for the in-flight save');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  const committed = await saving;
  assert.ifError(committed.error);
  assert.equal(committed.value.imported, 1);
  resultData(await stopping);
  assert.equal((await connectionAction('status')).eligible, false);
  assert.equal(await checkReceipt(owner, started), 1);
  assert.equal((await prepareCsvImport(owner, started, approval(2), signal)).imported, 1);
  await assert.rejects(prepareCsvImport(owner, outstanding, approval(2), signal), /SimpleFIN imports are paused/);
  assert.equal(await checkReceipt(owner, outstanding), null);
  assert.equal((await entries(owner, stopDestination.id)).length, 1);
  resultData(await activity(true));
  await assert.rejects(prepareCsvImport(owner, outstanding, approval(2), signal), /SimpleFIN preview or destination changed/);
  const [fresh] = await stage(afterPause);
  assert.equal((await prepareCsvImport(owner, statement(stopDestination, fresh), approval(2), signal)).imported, 1);
  assert.deepEqual((await entries(owner, stopDestination.id)).map((row) => row.description).sort(),
    ['Fictional stationer', 'Fictional tailor']);
  console.log('Passed a SimpleFIN pause waiting for a committed import, saved replay, stale review rejection and fresh review.');

  await connectionAction('forget', connectionId);
  assert.equal(await checkReceipt(owner, selected), 1);
  assert.equal(await checkReceipt(owner, overlap), 3);

  console.log('Passed SimpleFIN source isolation, concurrent saves and receipt checks, lost reply recovery, replay, and one-to-one overlaps with stale approval rejection.');
}

async function checkTellerPilot({ client, readers, memberAgain, service, householdId, account, expense, signal, setGate, waitForLock }) {
  const depositor = client(readers.member);
  const destination = await account(depositor, householdId, 'Fictional Teller pilot destination', 'private');
  const otherAccount = await account(depositor, householdId, 'Fictional Teller overlap account', 'private');
  const connection = resultData(await service.rpc('qa_seed_teller_pilot', { p_account: destination.id }).abortSignal(signal));
  assert.ok(connection);

  const scope = { p_owner: readers.member.id, p_household: householdId, p_session: readers.member.session,
    p_aal: 'aal1', p_connection: connection };
  const rpc = (name, params, requestSignal = signal) => service.rpc(name, params).abortSignal(requestSignal);
  const open = (requestSignal) => rpc('read_bank_feed_pilot', scope, requestSignal).then(resultData);
  const check = (reviewId, reader = readers.member) => rpc('check_bank_feed_pilot_receipt', {
    ...scope, p_owner: reader.id, p_session: reader.session, p_review: reviewId,
  }).then(resultData);
  const date = '2025-01-18';
  const posting = (id, amountCents) => ({
    id, date, amountCents, description: 'Fictional Teller purchase', currency: 'USD', posted: true,
  });
  const stage = (checkpoints, postings) => previewBankFeedFixture({
    open,
    async page({ checkpoint, pageCursor }) {
      assert.equal(checkpoint, checkpoints.from);
      assert.equal(pageCursor, null);
      return { externalAccountId: 'fictional-teller-checking', currency: 'USD', pageCursor, complete: true,
        checkpoint: checkpoints.to, startDate: date, throughDate: date, postings };
    },
    stage: ({ source, nextCheckpoint, startDate, throughDate, complete, postings: rows }, requestSignal) =>
      rpc('stage_bank_feed_pilot', { ...scope, p_source: source, p_next_checkpoint: nextCheckpoint,
        p_start_date: startDate, p_through_date: throughDate, p_complete: complete, p_postings: rows }, requestSignal).then(resultData),
  }, { signal });
  const confirm = async (reviewId, withheldReply) => {
    const request = rpc('confirm_bank_feed_pilot', { ...scope, p_review: reviewId });
    // Adapt only this PostgREST builder. The fixture's service JWT and Unix
    // socket transport stay in place for both approvals.
    if (withheldReply) request.fetch = withheldReply.adapt(request.fetch);
    return request;
  };
  const entries = (who) => who.from('transactions').select('id,date,amount_cents,description')
    .eq('account_id', destination.id).is('deleted_at', null).order('id').abortSignal(signal).then(resultData);

  const first = await stage({ from: null, to: 'first-teller-checkpoint' }, [posting('one', -1650), posting('two', -1650)]);
  assert.equal(first.kind, 'preview');
  assert.deepEqual(first.rows.map(({ status }) => status), ['new', 'new']);
  assert.equal(await check(first.reviewId), null);
  const lost = loseReply('confirm_bank_feed_pilot');
  await setGate(true);
  const original = confirm(first.reviewId, lost);
  let competing;
  try {
    await waitForLock('held', 'The first Teller approval did not hold its uncommitted receipt');
    competing = confirm(first.reviewId);
    await waitForLock('blocked', 'The competing Teller approval did not wait for the first write');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  assert.match((await original).error?.message ?? '', /Simulated lost reply/);
  assert.equal(lost.committed, true);
  assert.deepEqual(resultData(await competing), { inserted: 2, replayed: true });
  assert.deepEqual(await check(first.reviewId), { inserted: 2 });
  assert.equal((await open()).checkpoint, 'first-teller-checkpoint');
  const saved = await entries(depositor);
  assert.deepEqual(saved.map(({ amount_cents, description }) => [amount_cents, description]), [
    [-1650, 'Fictional Teller purchase'], [-1650, 'Fictional Teller purchase'],
  ]);

  const existing = await expense(depositor, otherAccount, 'Fictional Teller overlap race ledger row', undefined, date);
  const overlap = await stage({ from: 'first-teller-checkpoint', to: 'overlap-teller-checkpoint' }, [posting('overlap', -7813)]);
  assert.equal(overlap.kind, 'preview');
  assert.deepEqual(overlap.rows.map(({ status }) => status), ['new']);
  await setGate(true);
  const editing = service.from('transactions').update({ amount_cents: -7813 }).eq('id', existing.transaction_id)
    .select('amount_cents').single().abortSignal(signal).then((result) => result);
  let waiting;
  try {
    await waitForLock('held', 'The Teller overlap edit did not hold the ledger write');
    waiting = confirm(overlap.reviewId);
    await waitForLock('blocked', 'The Teller approval did not wait for the overlap edit');
  } finally {
    if (!signal.aborted) await setGate(false);
  }
  assert.deepEqual(resultData(await editing), { amount_cents: -7813 });
  const rejected = await waiting;
  assert.equal(rejected.error?.code, '40001');
  assert.match(rejected.error.message, /may already be in the ledger/);
  assert.deepEqual(await entries(depositor), saved);
  assert.equal(await check(overlap.reviewId), null);
  assert.equal((await open()).checkpoint, 'first-teller-checkpoint');

  assert.equal(resultData(await rpc('revoke_bank_feed_pilot', scope)), true);
  assert.equal((await confirm(first.reviewId)).error?.code, '40001');
  assert.deepEqual(await check(first.reviewId, memberAgain), { inserted: 2 });
  assert.equal(await check(overlap.reviewId, memberAgain), null);
  assert.equal(await check(first.reviewId, readers.owner), null);
  assert.deepEqual(await entries(depositor), saved);
  assert.deepEqual(await entries(client(readers.owner)), []);
  console.log('Passed competing Teller approvals, withheld reply, overlap during a ledger write, and receipt recovery after revocation.');
}

async function checkLedger({ client, readers, memberAgain, service }, signal) {
  const source = (path) => import(new URL(`db/${path}.ts`, core));
  const { unwrap } = await source('client');
  const { createManualAccount, fetchAccounts } = await source('accounts');
  const { captureManualTransaction } = await source('manualCapture');
  const { createCategory, createCategoryGroup, deleteCategoryGroup, fetchCategoryGroups } = await source('categories');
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
  const category = (name, groupId = group.id) => createCategory(owner, { householdId, groupId, name });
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

  await checkSimplefinPostingReceipts({ client, readers, service, householdId, account, date, signal, writeWhileChangingSharing,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock, readEditor, saveEditor });

  // Parse a bank export locally. Only the reviewed ledger fields may leave
  // the device, including when the first successful POST loses its reply.
  const { prepareCsvImport } = await source('import');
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
  await checkCsvOverrides({ client, readers, service, householdId, account, category, group, prepareCsvImport, readEditor, saveEditor,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock, loseReply, signal });
  await checkManualAccountRules({ client, readers, householdId, account, expense, category, group, date, loseReply, signal });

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
  await checkReviewedCategorySuggestions({ client, readers, service, householdId, category, createCategoryGroup, deleteCategoryGroup, readEditor, saveEditor,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock, signal });
  await checkContributionReceipts({ client, readers, householdId, signal });
  await checkPlannedContributionUndo({ client, readers, householdId, signal });
  const shareAccount = async (accountId) => {
    const review = await previewFamilyVisibility(owner, householdId, [{ accountId, visibility: 'family' }]);
    const changed = await applyFamilyVisibility(owner, review);
    assert.deepEqual(changed.map(({ account_id, visibility }) => [account_id, visibility]), [[accountId, 'family']]);
  };
  await checkReviewedBillPayments({ client, readers, householdId, account, expense, shareAccount, signal });
  await checkFinalBillCharge({ client, readers, memberAgain, service, householdId, outsiderHome, account, signal,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock });
  await checkActivityPaging({ client, owner, member, outsider, service, account, category, householdId, otherHousehold, signal });
  await checkSimplefinDestinationMatches({ client, readers, service, householdId, outsiderHome, signal });
  await checkAppleCardImport({ client, readers, service, householdId, signal, writeWhileChangingSharing });
  await checkLateDepositoryCredit({ client, readers, service, householdId, signal });
  await checkAssistedBillConfirmationDays({ client, readers, service, householdId, signal,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock });
  await checkTellerPilot({ client, readers, memberAgain, service, householdId, account, expense, signal,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock });
  await checkSubscriptionRates({ client, readers, service, householdId, account, expense, shareAccount, loseReply,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock, signal });
  await checkPlaidBalanceCosts({ client, readers, service, householdId, outsiderHome,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock, signal });
  await checkManualPlaidRefresh({ service, client, readers, signal });
  await checkPlaidPilotBudget({ client, readers, service, householdId, outsiderHome,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock, loseReply, signal });
  await checkPropertyBudget({ client, readers, service, householdId, outsiderHome, signal, loseReply });
  await checkRegistrationBudget({ client, readers, service, householdId, signal,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock });
  const receiptAccount = await account(owner, householdId, 'Receipt allowance fixture checking', 'private');
  const { transaction_id: galleryTransaction } = await expense(owner, receiptAccount, 'Fixture gallery receipt');
  const { transaction_id: legacyTransaction } = await expense(owner, receiptAccount, 'Fixture legacy receipt');
  await checkReceiptBudget({ service, householdId, userId: readers.owner.id,
    transactionIds: [galleryTransaction, legacyTransaction], signal,
    setGate: setVisibilityGate, waitForLock: waitForVisibilityLock });
}

async function checkPlaidBalanceCosts({ client, readers, service, householdId, outsiderHome, setGate, waitForLock, signal }) {
  const claimRpc = 'claim_plaid_production_balance';
  const rpc = (name, args) => service.rpc(name, args).abortSignal(signal);
  const readUsage = (home) => rpc('qa_plaid_balance_usage', { p_household_id: home }).then(resultData);
  const setPolicy = (enabled, householdLimit, serviceLimit) => rpc('qa_set_plaid_balance_policy', {
    p_enabled: enabled, p_household_limit: householdLimit, p_service_limit: serviceLimit,
  }).then(resultData);
  async function bank(home, reader, identifier) {
    // These disposable Items have no provider credentials. Their stored
    // production label exercises the same claim a worker would have to use.
    const { id } = resultData(await service.from('plaid_items').insert({
      household_id: home, owner_user_id: reader.id, plaid_environment: 'production', plaid_item_id: identifier,
    }).select('id').single().abortSignal(signal));
    const account = resultData(await service.from('accounts').insert({
      household_id: home, owner_user_id: reader.id, plaid_item_id: id, plaid_account_id: identifier,
      name: 'Fictional balance cost account', currency: 'USD', type: 'depository', is_asset: true,
      is_manual: false, visibility: 'private', current_balance_cents: 1000,
    }).select('id').single().abortSignal(signal));
    return { id, home, accountId: account.id, identifier };
  }
  const [first, second, foreign, unused] = await Promise.all([
    bank(householdId, readers.owner, 'fictional-balance-budget-first'),
    bank(householdId, readers.member, 'fictional-balance-budget-second'),
    bank(outsiderHome, readers.outsider, 'fictional-balance-budget-other'),
    bank(outsiderHome, readers.outsider, 'fictional-balance-budget-unused'),
  ]);
  const scope = (item, home = item.home) => ({ p_item_id: item.id, p_household_id: home });
  function reserve(item, { home = item.home, lost } = {}) {
    const request = rpc(claimRpc, scope(item, home)).single();
    if (lost) request.fetch = lost.adapt(request.fetch);
    return request.then((result) => result);
  }
  const cachedOnly = { started_at: null, expires_at: null, cached_only: true };
  const skipped = { ...cachedOnly, cached_only: false };
  const beforeRun = new Date();
  const untilNextMonth = Date.UTC(beforeRun.getUTCFullYear(), beforeRun.getUTCMonth() + 1, 1) - beforeRun.valueOf();
  // Leave room for both races outside the production month-end dispatch fence.
  if (untilNextMonth < 45_000) await sleep(untilNextMonth, undefined, { signal });
  const month = new Date().toISOString().slice(0, 7) + '-01';
  const assertUsage = async (home, serviceCount, householdCount) => {
    assert.deepEqual(await readUsage(home), { month, service: serviceCount, household: householdCount });
  };

  assert.deepEqual(resultData(await reserve(first)), cachedOnly);
  assert.equal(resultData(await rpc('begin_plaid_balance_observation', { ...scope(first), p_realtime: true })), null);
  await assertUsage(householdId, 0, 0);
  await setPolicy(true, 1, 2);

  async function compete(start, contender) {
    await setGate(true);
    const original = start();
    let competing;
    try {
      await waitForLock('held', 'The balance reservation did not hold its uncommitted usage row');
      competing = contender();
      await waitForLock('rowBlocked', 'The competing balance reservation did not wait in another database session');
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    return Promise.all([original, competing]);
  }
  // Two Items in the same household compete for its final slot. A row wait
  // on the advisory lock holder proves the requests use distinct sessions.
  const lost = loseReply(claimRpc);
  const [withheld, sameHousehold] = await compete(() => reserve(first, { lost }), () => reserve(second));
  assert.match(withheld.error?.message ?? '', /Simulated lost reply/);
  assert.equal(lost.committed, true);
  assert.deepEqual(resultData(sameHousehold), cachedOnly);
  assert.deepEqual(resultData(await reserve(first)), cachedOnly);
  await assertUsage(householdId, 1, 1);
  await assertUsage(outsiderHome, 1, 0);

  // Both households now have room, but the existing service count leaves
  // one global slot. Raising the household limit preserves the used slot.
  await setPolicy(true, 2, 2);
  const wrongHousehold = resultData(await reserve(first, { home: outsiderHome }));
  assert.deepEqual(wrongHousehold, skipped);
  assert.deepEqual(resultData(await reserve({ id: randomUUID(), home: outsiderHome })), wrongHousehold);
  const [otherHousehold, serviceLimit] = await compete(() => reserve(foreign), () => reserve(second));
  const granted = resultData(otherHousehold);
  assert.deepEqual(Object.keys(granted).sort(), ['cached_only', 'expires_at', 'started_at']);
  assert.equal(granted.cached_only, false);
  assert.equal(new Date(granted.started_at).toISOString().slice(0, 7) + '-01', month);
  assert.ok(Date.parse(granted.expires_at) > Date.parse(granted.started_at));
  assert.deepEqual(resultData(serviceLimit), cachedOnly);
  assert.deepEqual(resultData(await reserve(unused)), cachedOnly);

  // Leave room in both budgets so only the disabled policy blocks this claim.
  // The cached write must leave the real-time timestamp and usage unchanged.
  await setPolicy(false, 2, 3);
  assert.deepEqual(resultData(await reserve(unused)), cachedOnly);
  const startedAt = resultData(await rpc('begin_plaid_balance_observation', { ...scope(unused), p_realtime: false }));
  assert.ok(startedAt);
  assert.deepEqual(resultData(await rpc('apply_plaid_balance_observation', {
    ...scope(unused), p_realtime: false, p_started_at: startedAt,
    p_accounts: [{ plaid_account_id: unused.identifier, currency: 'USD', current_cents: 1234 }],
  }).single()), { applied: true, accounts_updated: 1 });

  const outsider = client(readers.outsider);
  const owner = client(readers.owner);
  const readBalance = (reader) => reader.from('accounts').select('current_balance_cents').eq('id', unused.accountId)
    .abortSignal(signal).then(resultData);
  assert.deepEqual(await readBalance(outsider), [{ current_balance_cents: 1234 }]);
  assert.deepEqual(await readBalance(owner), []);
  for (const reader of [client(), owner, outsider]) {
    for (const item of [first, foreign]) {
      const denied = await reader.rpc(claimRpc, scope(item)).abortSignal(signal);
      assert.equal(denied.error?.code, '42501');
      assert.equal(denied.data, null);
    }
    const privateUsage = await reader.schema('mintea_plaid_balance').from('household_usage').select('*').abortSignal(signal);
    assert.equal(privateUsage.error?.code, 'PGRST106');
    assert.equal(privateUsage.data, null);
    const fixtureUsage = await reader.rpc('qa_plaid_balance_usage', { p_household_id: householdId }).abortSignal(signal);
    assert.equal(fixtureUsage.error?.code, '42501');
    assert.equal(fixtureUsage.data, null);
  }
  const visible = (reader) => reader.rpc('get_visible_bank_connections').abortSignal(signal).then(resultData);
  const ownerConnections = await visible(owner);
  assert.ok(ownerConnections.some(({ id }) => id === first.id));
  assert.ok(!ownerConnections.some(({ id }) => id === unused.id));
  const cachedConnection = (await visible(outsider)).find(({ id }) => id === unused.id);
  assert.ok(cachedConnection);
  assert.equal(cachedConnection.last_balance_refreshed_at, null);
  await assertUsage(householdId, 2, 1);
  await assertUsage(outsiderHome, 2, 1);
  console.log('Passed competing Plaid balance reservations across two database sessions, both UTC caps, a lost reply, cached observations, and household isolation.');
}

function assistedBillConfirmationFixtureSql() {
  return `
    insert into bill_concierge.providers (id, name, market, url, channel, currencies, cancellation, negotiation)
    values ('local-qa-confirmation', 'Fictional fixture provider', 'Fixture market',
      'https://support.example.test/billing', 'support', '{USD}', true, true);

    create trigger qa_pause_assisted_playbook_expiry after update of playbook_review_through on bill_concierge.providers
      for each row when (old.playbook_review_through is distinct from new.playbook_review_through)
      execute function public.qa_pause_capture_visibility_change();

    create function public.qa_approve_assisted_playbook(p_actor uuid, p_session uuid)
    returns void language plpgsql security definer set search_path = '' as $$
    declare
      provider bill_concierge.providers;
      today date := (clock_timestamp() at time zone 'UTC')::date;
    begin
      insert into auth.sessions(id,user_id,aal) values (p_session,p_actor,'aal2')
        on conflict (id) do update set aal = 'aal2';
      insert into bill_concierge.staff(user_id,enabled,available_until,shift_session_id)
        values(p_actor,true,clock_timestamp() + interval '2 hours',p_session);
      update bill_concierge.settings set enabled = true;
      update bill_concierge.providers set enabled = true where id = 'local-qa-confirmation' returning * into strict provider;
      perform bill_concierge.approve_provider_playbook(provider.id,bill_concierge.provider_scope(provider),today,today);
    end;
    $$;

    create function public.qa_expire_assisted_playbook()
    returns void language sql security definer set search_path = '' as $$
      update bill_concierge.providers set
        playbook_reviewed_on = (clock_timestamp() at time zone 'UTC')::date - 2,
        playbook_review_through = (clock_timestamp() at time zone 'UTC')::date - 1
      where id = 'local-qa-confirmation';
    $$;

    revoke all on function public.qa_approve_assisted_playbook(uuid,uuid), public.qa_expire_assisted_playbook()
      from public, anon, authenticated, service_role;
    grant execute on function public.qa_approve_assisted_playbook(uuid,uuid), public.qa_expire_assisted_playbook() to service_role;

    create function public.qa_seed_assisted_confirmation_case(p_bill_id uuid, p_published_at timestamptz, p_expiration_day date)
    returns uuid language plpgsql security definer set search_path = '' as $$
    declare
      plan public.recurring_bill_plans;
      provider bill_concierge.providers;
      member_token uuid;
      case_id uuid := gen_random_uuid();
      posted_quote boolean := p_published_at is not null;
      created_at timestamptz := coalesce(p_published_at - interval '1 hour', statement_timestamp());
      quote jsonb;
    begin
      select b.* into strict plan from public.recurring_bill_plans b where b.id = p_bill_id;
      select p.* into strict provider from bill_concierge.providers p where p.id = 'local-qa-confirmation';
      select m.membership_token into strict member_token from public.household_members m
        where m.user_id = plan.user_id and m.household_id = plan.household_id;
      if posted_quote then
        quote := jsonb_build_object('monthly_cents',3500,'intro_cents',null,'intro_months',0,
          'setup_cents',0,'exit_cents',0,'commitment_months',12,'expires_on',p_expiration_day,
          'renewal','month_to_month','service','same','verified_terms',true);
      end if;
      -- Fixed historic instants cover both directions of the date boundary
      -- without changing the clock or starting a concierge shift.
      insert into bill_concierge.cases (id,user_id,household_id,bill_id,reviewed_bill_id,bill_revision,
        membership_token,provider_id,provider,kind,currency,baseline_monthly_cents,consent_version,
        created_at,expires_at,status,result,revision)
      values (case_id,plan.user_id,plan.household_id,plan.id,plan.id,plan.updated_at,member_token,
        provider.id,bill_concierge.provider_view(provider),case when posted_quote then 'negotiate' else 'cancel' end,
        plan.currency,case when posted_quote then plan.amount_cents end,1,created_at,created_at + interval '14 days',
        case when posted_quote then 'ready' else 'queued' end,quote || '{"type":"quote"}'::jsonb,
        case when posted_quote then 2 else 1 end);
      insert into bill_concierge.events (case_id,revision,actor_id,request_id,action,occurred_at)
        values (case_id,1,plan.user_id,case_id,'submitted',created_at);
      if posted_quote then
        insert into bill_concierge.events (case_id,revision,request_id,action,details,occurred_at)
          values (case_id,2,gen_random_uuid(),'quote',quote,p_published_at);
      end if;
      return case_id;
    end;
    $$;
    revoke all on function public.qa_seed_assisted_confirmation_case(uuid,timestamptz,date) from public, anon, authenticated;
    grant execute on function public.qa_seed_assisted_confirmation_case(uuid,timestamptz,date) to service_role;
  `;
}

function savingsActivationFixtureSql() {
  return `
    create table public.qa_savings_activation_gate (paused boolean not null);
    insert into public.qa_savings_activation_gate values (false);
    revoke all on public.qa_savings_activation_gate from public, anon, authenticated;

    create function public.qa_seed_savings_activation(p_household_id uuid, p_owner_id uuid)
    returns jsonb language plpgsql security definer set search_path = '' as $$
    declare
      checking_id uuid := gen_random_uuid();
      savings_id uuid := gen_random_uuid();
    begin
      insert into public.accounts (id, household_id, owner_user_id, name, type, subtype,
        is_manual, visibility, currency, is_asset, current_balance_cents)
      values
        (checking_id, p_household_id, p_owner_id, 'Fictional test checking', 'depository', 'checking', true, 'private', 'USD', true, 0),
        (savings_id, p_household_id, p_owner_id, 'Fictional test savings', 'depository', 'savings', true, 'private', 'USD', true, 0);
      insert into public.automated_savings_programs values (p_household_id, 'simulator', true);
      insert into public.automated_savings_worker_health values ('simulator', clock_timestamp());
      insert into public.automated_savings_bindings
        (account_id, household_id, owner_user_id, provider, customer_reference, funding_reference, verified_until)
      select id, p_household_id, p_owner_id, 'simulator', 'fixture-savings-' || p_owner_id::text,
        id::text, clock_timestamp() + interval '1 day' from unnest(array[checking_id, savings_id]) as account(id);
      return jsonb_build_object('source_id', checking_id, 'destination_id', savings_id);
    end;
    $$;

    create function public.qa_hold_savings_activation(p_preview_id uuid, p_expire_binding boolean)
    returns void language plpgsql security definer set search_path = '' as $$
    declare
      review public.automated_savings_previews%rowtype;
    begin
      select * into strict review from public.automated_savings_previews where id = p_preview_id for update;
      perform pg_advisory_xact_lock(98212);
      while (select paused from public.qa_savings_activation_gate) loop
        perform pg_sleep(0.025);
      end loop;
      -- Advance the deadline to the current time after the client starts
      -- waiting, then commit the new deadline with the row lock still held.
      if p_expire_binding then
        update public.automated_savings_bindings set verified_until = clock_timestamp() where account_id = review.source_id;
      else
        update public.automated_savings_previews set expires_at = clock_timestamp() where id = review.id;
      end if;
    end;
    $$;

    create function public.qa_savings_activation_lock_state() returns jsonb
    language sql security definer set search_path = '' as $$
      select coalesce((select jsonb_build_object('held', true, 'blocked', exists (
        select from pg_catalog.pg_stat_activity activity
        where holder.pid = any(pg_blocking_pids(activity.pid)) and activity.query like '%activate_automated_savings%'
      )) from pg_catalog.pg_locks holder where locktype = 'advisory' and classid = 0 and objid = 98212 and granted),
      jsonb_build_object('held', false, 'blocked', false));
    $$;

    create function public.qa_renew_savings_activation_source(p_account_id uuid) returns boolean
    language sql security definer set search_path = '' as $$
      with renewed as (
        update public.automated_savings_bindings set verification_id = gen_random_uuid(),
          verified_until = clock_timestamp() + interval '1 day'
        where account_id = p_account_id and provider = 'simulator' returning account_id
      ) select exists (select from renewed);
    $$;

    revoke all on function public.qa_seed_savings_activation(uuid, uuid), public.qa_hold_savings_activation(uuid, boolean),
      public.qa_savings_activation_lock_state(), public.qa_renew_savings_activation_source(uuid) from public, anon, authenticated;
    grant execute on function public.qa_seed_savings_activation(uuid, uuid), public.qa_hold_savings_activation(uuid, boolean),
      public.qa_savings_activation_lock_state(), public.qa_renew_savings_activation_source(uuid) to service_role;
  `;
}

async function checkSavingsActivation({ client, readers, service }, signal) {
  const { activateAutomatedSavings, previewAutomatedSavings, readAutomatedSavings } = await import(new URL('db/automatedSavings.ts', core));
  const { saveSyncedSavingsGoal, setSavingsGoalFunding } = await import(new URL('db/savingsGoals.ts', core));
  const { addBillDays } = await import(new URL('domain/recurring.ts', core));
  const owner = client(readers.owner);
  const { household_id: householdId } = resultData(await owner.from('profiles')
    .select('household_id').eq('id', readers.owner.id).single().abortSignal(signal));
  const fixture = (name, args) => service.rpc(name, args).abortSignal(signal);
  const { source_id: sourceId, destination_id: destinationId } = resultData(await fixture('qa_seed_savings_activation', {
    p_household_id: householdId, p_owner_id: readers.owner.id,
  }));
  const goal = await saveSyncedSavingsGoal(owner, {
    id: randomUUID(), name: 'Fictional transfer schedule', targetCents: 20_000, savedCents: 0, monthlyCents: 0, targetDate: null,
  }, signal);
  await setSavingsGoalFunding(owner, goal, destinationId);
  const { revision: goalRevision } = resultData(await owner.from('savings_goals')
    .select('revision').eq('id', goal.id).single().abortSignal(signal));
  const scope = { householdId, goalId: goal.id };
  const read = () => readAutomatedSavings(owner, scope, undefined, signal);
  const confirm = (review) => activateAutomatedSavings(client(readers.owner), scope, review, true, signal);
  async function preview() {
    const { setup } = await read();
    assert.equal(setup?.provider, 'simulator');
    return previewAutomatedSavings(owner, scope, { sourceId, goalRevision, amountCents: 1000,
      reserveCents: 2500, capCents: 3000, cadence: 'weekly', startOn: addBillDays(setup.today, 2),
      endOn: addBillDays(setup.today, 16) }, signal);
  }
  async function waitForLock(field, message) {
    const deadline = Date.now() + 2500;
    while (Date.now() < deadline) {
      if (resultData(await fixture('qa_savings_activation_lock_state'))[field]) return;
      await sleep(25, undefined, { signal });
    }
    assert.fail(message);
  }
  async function setGate(paused) {
    const result = await service.from('qa_savings_activation_gate').update({ paused })
      .eq('paused', !paused).select('paused').abortSignal(signal);
    assert.deepEqual(resultData(result), [{ paused }]);
  }

  for (const [expireBinding, message] of [[false, /This review expired/], [true, /Transfer account verification changed/]]) {
    const review = await preview();
    await setGate(true);
    const holding = fixture('qa_hold_savings_activation', { p_preview_id: review.id, p_expire_binding: expireBinding })
      .then((result) => result);
    let queued;
    try {
      await waitForLock('held', 'The fixture did not hold the savings review row');
      queued = confirm(review).then(() => null, (error) => error);
      await waitForLock('blocked', 'Savings activation did not wait for the locked review');
    } finally {
      if (!signal.aborted) await setGate(false);
    }
    resultData(await holding);
    const rejected = await queued;
    assert.equal(rejected?.code, '40001');
    assert.match(rejected.message, message);
    const state = await read();
    assert.equal(state.rule, null);
    assert.deepEqual(state.events, []);
  }

  assert.equal(resultData(await fixture('qa_renew_savings_activation_source', { p_account_id: sourceId })), true);
  const fresh = await preview();
  const active = await confirm(fresh);
  assert.equal(active.id, fresh.id);
  assert.equal(active.status, 'active');
  assert.deepEqual(await confirm(fresh), active);
  const state = await read();
  assert.deepEqual(state.rule, active);
  assert.deepEqual(state.events.map(({ action }) => action), ['activated']);
  assert.deepEqual(state.history, []);
  console.log('Passed savings review and binding expiration during a confirmed row lock, followed by a fresh activation and exact replay.');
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
    if (context.parentURL?.startsWith(core.href) && specifier.startsWith('.') && !specifier.endsWith('.mjs') && !specifier.endsWith('.ts')) {
      const source = new URL(`${specifier}.ts`, context.parentURL);
      return nextResolve(existsSync(source) ? source.href : new URL(`${specifier}/index.ts`, context.parentURL).href, context);
    }
    return nextResolve(specifier, context);
  } });
  try {
    const { withLedgerFixture } = await import('./local-ledger-fixture.mjs');
    await withLedgerFixture(async (fixture) => {
      await checkLedger(fixture, stop.signal);
      await checkSavingsActivation(fixture, stop.signal);
    }, stop.signal, { fixtureSql, serviceAccess: true });
  } catch (error) {
    console.error(stop.signal.aborted ? 'Local ledger integration check interrupted.' : `Local ledger integration check failed. ${error.message}`);
    process.exitCode = 1;
  } finally {
    hooks.deregister();
    process.off('SIGINT', interrupt);
    process.off('SIGTERM', interrupt);
  }
}
