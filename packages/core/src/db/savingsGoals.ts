import { isCashFlowDate, RECENT_SAVINGS_CONTRIBUTION_MS, type SavingsGoal } from '../domain/planning';
import type { SavingsAccountFunding, SavingsFundingChoice } from '../domain/savingsFunding';
import type { SavingsContributionActivityRow, SavingsContributionCadence, SavingsContributionRow, SavingsGoalRow, SavingsTransferCandidateRow } from '../types/database';
import type { MinteaClient } from './client';
import { unwrap } from './client';

export type SyncedSavingsGoal = SavingsGoal & { revision: number; funding?: SavingsAccountFunding };
export type EditableSavingsGoal = SavingsGoal & { revision?: number; funding?: SavingsAccountFunding };

const PAGE_SIZE = 1000;
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];
type GoalEditorScope = { userId: string; householdId: string };

/** Account updates also invalidate live funding on synced goals. */
export const syncedSavingsGoalsKey = (userId?: string, householdId?: string) =>
  ['accounts', 'synced-savings-goals', userId, householdId] as const;

export function isSavingsSyncUnavailable(error: unknown): boolean {
  if (!error || typeof error !== 'object' || !('code' in error)) return false;
  return ['PGRST202', 'PGRST205', '42883', '42P01'].includes(String(error.code));
}

function syncedGoal(row: SavingsGoalRow): SyncedSavingsGoal {
  return {
    id: row.id,
    name: row.name,
    targetCents: row.target_cents,
    savedCents: row.saved_cents,
    monthlyCents: row.monthly_cents,
    targetDate: row.target_date,
    revision: row.revision,
  };
}

export async function fetchSyncedSavingsGoals(
  client: MinteaClient,
  householdId: string,
  signal?: RequestSignal,
): Promise<SyncedSavingsGoal[]> {
  const goals: SyncedSavingsGoal[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = client.from('savings_goals').select('*').eq('household_id', householdId)
      .order('created_at').order('id').range(offset, offset + PAGE_SIZE - 1);
    const page = unwrap(await (signal ? query.abortSignal(signal) : query));
    goals.push(...page.map(syncedGoal));
    if (page.length < PAGE_SIZE) break;
  }
  if (!goals.length) return goals;
  const funding = await fetchSavingsGoalFunding(client, signal);

  // The funding RPC uses the goal's current target and account link. Reject a
  // split snapshot after an edit, link change, removal, or workspace change.
  const outstanding = new Map(goals.map(({ id, revision }) => [id, revision]));
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = client.from('savings_goals').select('id,revision').eq('household_id', householdId)
      .order('created_at').order('id').range(offset, offset + PAGE_SIZE - 1);
    const page = unwrap(await (signal ? query.abortSignal(signal) : query));
    for (const { id, revision } of page) {
      if (outstanding.get(id) !== revision) throw new Error('Savings goals changed while checking their balances.');
      outstanding.delete(id);
    }
    if (page.length < PAGE_SIZE) break;
  }
  if (outstanding.size) throw new Error('Savings goals changed while checking their balances.');

  return goals.map((goal) => {
    const link = funding.get(goal.id);
    return link ? { ...goal, funding: link } : goal;
  });
}

export async function fetchSavingsGoalFunding(client: MinteaClient, signal?: RequestSignal): Promise<Map<string, SavingsAccountFunding>> {
  const funding = new Map<string, SavingsAccountFunding>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const query = client.rpc('get_savings_goal_funding', {}).order('goal_id').range(offset, offset + PAGE_SIZE - 1);
    const page = unwrap(await (signal ? query.abortSignal(signal) : query));
    for (const row of page) {
      funding.set(row.goal_id, {
        accountId: row.account_id,
        accountName: row.account_name,
        status: row.funding_status,
        allocatedCents: row.allocated_cents,
        observedOn: row.observed_on,
        basis: row.balance_basis,
      });
    }
    if (page.length < PAGE_SIZE) return funding;
  }
}

export async function listSavingsFundingAccounts(client: MinteaClient): Promise<SavingsFundingChoice[]> {
  const accounts: SavingsFundingChoice[] = [];
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = unwrap(await client.rpc('list_savings_funding_accounts', {})
      .order('account_id').range(offset, offset + PAGE_SIZE - 1));
    accounts.push(...page.map((row) => ({
      id: row.account_id, name: row.account_name, shared: row.is_shared, assignedGoalId: row.assigned_goal_id,
    })));
    if (page.length < PAGE_SIZE) return accounts.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
  }
}

export async function setSavingsGoalFunding(
  client: MinteaClient,
  goal: Pick<SyncedSavingsGoal, 'id' | 'revision'>,
  accountId: string | null,
): Promise<void> {
  const { error } = await client.rpc('set_savings_goal_funding', {
    p_goal_id: goal.id, p_revision: goal.revision, p_account_id: accountId,
  });
  if (error) unwrap({ data: null, error });
}

export async function saveSyncedSavingsGoal(
  client: MinteaClient,
  goal: EditableSavingsGoal,
  signal?: RequestSignal,
  scope?: GoalEditorScope,
): Promise<SyncedSavingsGoal> {
  const args = {
    p_goal_id: goal.revision === undefined ? null : goal.id,
    p_revision: goal.revision ?? null,
    p_request_id: goal.id,
    p_name: goal.name,
    p_target_cents: goal.targetCents,
    p_saved_cents: goal.savedCents,
    p_monthly_cents: goal.monthlyCents,
    p_target_date: goal.targetDate,
  };
  const write = (scope ? client.rpc('save_scoped_savings_goal', {
    ...args, p_reader_id: scope.userId, p_household_id: scope.householdId,
  }) : client.rpc('save_savings_goal', args)).retry(false);
  const row = unwrap(await (signal ? write.abortSignal(signal) : write).single());
  if (scope && (row.owner_user_id !== scope.userId || row.household_id !== scope.householdId ||
      typeof row.id !== 'string' || !row.id || !Number.isSafeInteger(row.revision) || row.revision < 1 ||
      (goal.revision === undefined ? row.create_request_id !== goal.id : row.id !== goal.id || row.revision <= goal.revision) ||
      row.name !== goal.name.trim() || row.target_cents !== goal.targetCents || row.saved_cents !== goal.savedCents ||
      row.monthly_cents !== goal.monthlyCents || row.target_date !== goal.targetDate)) {
    throw new Error('Couldn’t verify the saved goal.');
  }
  return syncedGoal(row);
}

/** Verify workspace access before interpreting an empty goal read as a result. */
export async function verifySavingsGoalWorkspace(client: MinteaClient, scope: GoalEditorScope, signal: RequestSignal) {
  const [profile, member] = await Promise.all([
    client.from('profiles').select('household_id').eq('id', scope.userId).abortSignal(signal).maybeSingle(),
    client.from('household_members').select('household_id').eq('user_id', scope.userId)
      .eq('household_id', scope.householdId).abortSignal(signal).maybeSingle(),
  ]);
  if (profile.error || member.error || profile.data?.household_id !== scope.householdId || !member.data) {
    throw new Error('Verify your savings workspace before continuing.');
  }
}

export async function checkSyncedSavingsGoal(
  client: MinteaClient,
  scope: GoalEditorScope,
  identity: { id: string; created: boolean },
  signal: RequestSignal,
): Promise<SyncedSavingsGoal | null> {
  const column = identity.created ? 'create_request_id' : 'id';
  const result = await client.from('savings_goals').select('*').eq('household_id', scope.householdId)
    .eq('owner_user_id', scope.userId).eq(column, identity.id).abortSignal(signal).maybeSingle();
  if (!result.error && result.data === null) return null;
  const row = unwrap(result);
  if (row[column] !== identity.id || row.household_id !== scope.householdId || row.owner_user_id !== scope.userId ||
      !Number.isSafeInteger(row.revision) || row.revision < 1) throw new Error('Couldn’t verify the current goal.');
  return syncedGoal(row);
}

export async function recordReviewedSavingsContribution(
  client: MinteaClient,
  scope: { householdId: string; id: string; revision: number },
  amountCents: number,
  requestId: string,
  signal?: RequestSignal,
): Promise<SyncedSavingsGoal> {
  const write = client.rpc('record_reviewed_savings_contribution', {
    ...savingsPlanScope(scope),
    p_amount_cents: amountCents,
    p_request_id: requestId,
  });
  const row = unwrap(await (signal ? write.abortSignal(signal) : write).single());
  if (!row || row.id !== scope.id || row.household_id !== scope.householdId ||
      !Number.isSafeInteger(row.saved_cents) || row.saved_cents < 0 ||
      !Number.isSafeInteger(row.revision) || row.revision <= 0) {
    throw new Error('Couldn’t verify the updated goal. Check contribution status.');
  }
  return syncedGoal(row);
}

export async function reverseReviewedSavingsContribution(
  client: MinteaClient,
  scope: SavingsPlanScope,
  contribution: Pick<SavingsContributionRow, 'id' | 'amount_cents'> & { dueOn?: string | null },
  signal: RequestSignal,
): Promise<boolean> {
  const args = {
    ...savingsPlanScope(scope),
    p_contribution_id: contribution.id,
    p_amount_cents: contribution.amount_cents,
  };
  if (contribution.dueOn != null && !isCashFlowDate(contribution.dueOn)) {
    throw Object.assign(new Error('Review the scheduled date before undoing this contribution.'), { code: '40001' });
  }
  const write = contribution.dueOn == null ? client.rpc('reverse_reviewed_savings_contribution', args)
    : client.rpc('reverse_reviewed_savings_contribution_v2', { ...args, p_due_on: contribution.dueOn });
  const result = await write.abortSignal(signal);
  if (result.error) unwrap(result);
  if (result.data !== true) throw new Error('Couldn’t verify the reversal. Check contribution activity.');
  return true;
}

export async function checkSavingsContribution(
  client: MinteaClient,
  scope: { householdId: string; id: string },
  amountCents: number,
  requestId: string,
  signal: RequestSignal,
): Promise<string | null> {
  const result = await client.rpc('check_savings_contribution', {
    p_household_id: scope.householdId,
    p_goal_id: scope.id,
    p_request_id: requestId,
    p_amount_cents: amountCents,
  }).abortSignal(signal);
  if (!result.error && result.data === null) return null;
  const id = unwrap(result);
  if (typeof id !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
    throw new Error('Could not verify the contribution status.');
  }
  return id;
}

export async function listUnreadSavingsContributions(
  client: MinteaClient, householdId: string, signal: RequestSignal,
): Promise<SavingsContributionRow[]> {
  const receipts = new Map<string, SavingsContributionRow>();
  const ids = new Set<string>();
  for (let offset = 0; ; offset += PAGE_SIZE) {
    const page = unwrap(await client.rpc('list_unread_savings_contributions', { p_household_id: householdId })
      .order('goal_id').range(offset, offset + PAGE_SIZE - 1).abortSignal(signal));
    for (const receipt of page) {
      if (!receipt || typeof receipt.id !== 'string' || !receipt.id.trim() ||
          typeof receipt.goal_id !== 'string' || !receipt.goal_id.trim() ||
          !Number.isSafeInteger(receipt.amount_cents) || receipt.amount_cents <= 0 ||
          typeof receipt.created_at !== 'string' || !Number.isFinite(Date.parse(receipt.created_at))) {
        throw new Error('Incomplete contribution receipt. Check contribution status.');
      }
      if (ids.has(receipt.id) || receipts.has(receipt.goal_id)) {
        throw new Error('Contribution receipts changed while checking your goals.');
      }
      ids.add(receipt.id);
      receipts.set(receipt.goal_id, receipt);
    }
    if (page.length < PAGE_SIZE) return [...receipts.values()];
  }
}

export async function acknowledgeSavingsContribution(
  client: MinteaClient, householdId: string, goalId: string, contributionId: string, signal?: RequestSignal,
): Promise<boolean> {
  const request = client.rpc('acknowledge_savings_contribution', {
    p_household_id: householdId, p_goal_id: goalId, p_contribution_id: contributionId,
  });
  return unwrap(await (signal ? request.abortSignal(signal) : request)) === true;
}

export async function deleteSyncedSavingsGoal(
  client: MinteaClient,
  goalId: string,
  revision: number,
  signal?: RequestSignal,
  scope?: GoalEditorScope,
): Promise<void> {
  const args = {
    p_goal_id: goalId,
    p_revision: revision,
  };
  const write = (scope ? client.rpc('delete_scoped_savings_goal', {
    ...args, p_reader_id: scope.userId, p_household_id: scope.householdId,
  }) : client.rpc('delete_savings_goal', args)).retry(false);
  const { error } = await (signal ? write.abortSignal(signal) : write);
  if (error) unwrap({ data: null, error });
}

/** Initial balances and manual corrections are separate from these journaled additions. */
export async function fetchSavingsContributions(
  client: MinteaClient, householdId: string, goalId: string, signal: RequestSignal,
): Promise<SavingsContributionRow[]> {
  const rows: SavingsContributionRow[] = [];
  let after: string | null = null;
  for (;;) {
    const page: SavingsContributionRow[] = unwrap(await client.rpc('list_savings_contributions', {
      p_household_id: householdId, p_goal_id: goalId, p_after_id: after, p_limit: 500,
    }).abortSignal(signal));
    if (!page.length) break;
    for (const row of page) {
      if (row.goal_id !== goalId || (after && row.id <= after) ||
        !Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 || !Number.isFinite(Date.parse(row.created_at))) {
        throw new Error('Incomplete contribution history.');
      }
      rows.push(row);
      after = row.id;
    }
  }
  return rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id));
}

export class SavingsContributionReviewChanged extends Error {}

/** Read one active amount match and the reviewed goal revision in one database snapshot. */
export async function findRecentSavingsContribution(
  client: MinteaClient,
  scope: GoalEditorScope & Pick<SyncedSavingsGoal, 'id' | 'revision'>,
  amountCents: number,
  signal: RequestSignal,
): Promise<Pick<SavingsContributionRow, 'id' | 'created_at'> | null> {
  const cutoff = Date.now() - RECENT_SAVINGS_CONTRIBUTION_MS;
  const result = await client.rpc('find_recent_savings_contribution', {
    p_reader_id: scope.userId, p_household_id: scope.householdId, p_goal_id: scope.id, p_revision: scope.revision,
    p_amount_cents: amountCents, p_cutoff: new Date(cutoff).toISOString(),
  }).abortSignal(signal).maybeSingle();
  if (result.error?.code === '40001') {
    throw new SavingsContributionReviewChanged('The goal changed while checking its recent contribution. Review the latest goal.');
  }
  if (!result.error && result.data === null) return null;
  const entry = unwrap(result);
  const createdAt = Date.parse(entry.created_at);
  if (typeof entry.id !== 'string' || !entry.id.trim() || !Number.isFinite(createdAt) || createdAt < cutoff) {
    throw new Error('Couldn’t verify the recent contribution.');
  }
  return entry;
}

/** The goal and its independently paged journal must describe the same revision. */
export async function fetchReviewedSavingsContributions(
  client: MinteaClient,
  scope: { userId: string; householdId: string },
  goal: Pick<SyncedSavingsGoal, 'id' | 'revision'>,
  signal: RequestSignal,
): Promise<SavingsContributionRow[]> {
  const rows = await fetchSavingsContributions(client, scope.householdId, goal.id, signal);
  await verifyContributionGoal(client, scope, goal, signal);
  return rows;
}

async function verifyContributionGoal(
  client: MinteaClient,
  scope: { userId: string; householdId: string },
  goal: Pick<SyncedSavingsGoal, 'id' | 'revision'>,
  signal: RequestSignal,
) {
  const current = unwrap(await client.from('savings_goals').select('revision').eq('id', goal.id)
    .eq('household_id', scope.householdId).eq('owner_user_id', scope.userId).abortSignal(signal));
  if (current.length !== 1 || current[0]?.revision !== goal.revision) {
    throw new SavingsContributionReviewChanged('The goal changed while loading its contributions. Review the latest goal.');
  }
}

type ContributionActivity = SavingsContributionRow & {
  reversedAt: string | null; canReverse: boolean; dueOn: string | null; datesUnavailable?: true; undoUnavailable?: true;
};

async function fetchSavingsContributionActivity(
  client: MinteaClient, householdId: string, goalId: string, signal: RequestSignal,
  rpc: 'list_savings_contribution_activity' | 'list_savings_contribution_activity_v2',
): Promise<ContributionActivity[] | null> {
  const rows: ContributionActivity[] = [];
  let after: string | null = null;
  for (;;) {
    const result = await client.rpc(rpc, {
      p_household_id: householdId, p_goal_id: goalId, p_after_id: after, p_limit: 500,
    }).abortSignal(signal);
    const { error } = result;
    // Only an unavailable history RPC can fall back, before any page has loaded.
    if (after === null && !signal.aborted && (error?.code === 'PGRST202' || error?.code === '42883' &&
        new RegExp(`^function (?:public\\.)?${rpc}\\(`).test(error.message))) return null;
    const page: (SavingsContributionActivityRow & { due_on?: string | null })[] = unwrap(result);
    if (!Array.isArray(page)) throw new Error('Incomplete contribution history.');
    if (!page.length) break;
    for (const row of page) {
      const dueOn = rpc === 'list_savings_contribution_activity_v2' ? row?.due_on : null;
      if (!row || row.goal_id !== goalId || typeof row.id !== 'string' || !row.id.trim() || (after && row.id <= after) ||
          !Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 ||
          typeof row.created_at !== 'string' || !Number.isFinite(Date.parse(row.created_at)) || typeof row.can_reverse !== 'boolean' ||
          (dueOn !== null && (typeof dueOn !== 'string' || !isCashFlowDate(dueOn))) ||
          (row.reversed_at !== null && (typeof row.reversed_at !== 'string' || !Number.isFinite(Date.parse(row.reversed_at)) || row.can_reverse))) {
        throw new Error('Incomplete contribution history.');
      }
      const { id, goal_id, amount_cents, created_at, reversed_at: reversedAt, can_reverse: canReverse } = row;
      rows.push({ id, goal_id, amount_cents, created_at, reversedAt, canReverse, dueOn });
      after = row.id;
    }
  }
  return rows.sort((a, b) => Date.parse(b.created_at) - Date.parse(a.created_at) || b.id.localeCompare(a.id));
}

function checkActivitySignal(signal: RequestSignal) {
  if (signal.aborted) throw Object.assign(new Error('Contribution read canceled.'), { name: 'AbortError' });
}

// Dates are optional context. Never mix verified dates from one batch with
// unverified entries from another, which could make a planned deposit look manual.
async function contributionDates(
  client: MinteaClient, rows: ContributionActivity[], goalId: string, signal: RequestSignal,
): Promise<Map<string, string> | null> {
  const dates = new Map<string, string>();
  for (let start = 0; start < rows.length; start += 50) {
    checkActivitySignal(signal);
    const ids = rows.slice(start, start + 50).map(({ id }) => id);
    try {
      const { data, error } = await client.from('savings_contribution_plan_entries').select('contribution_id,due_on')
        .eq('goal_id', goalId).in('contribution_id', ids).abortSignal(signal);
      if (error) throw error;
      if (!Array.isArray(data)) return null;
      for (const entry of data) {
        const id = entry?.contribution_id;
        const date = entry?.due_on;
        if (!id || !ids.includes(id) || dates.has(id) || typeof date !== 'string' || !isCashFlowDate(date)) return null;
        dates.set(id, date);
      }
    } catch (error) {
      if (error && typeof error === 'object' && 'name' in error && error.name === 'AbortError') throw error;
      checkActivitySignal(signal);
      return null;
    }
  }
  return dates;
}

/** Read the scheduled date and Undo eligibility together for the reviewed goal. */
export async function fetchReviewedSavingsContributionActivity(
  client: MinteaClient,
  scope: { userId: string; householdId: string },
  goal: Pick<SyncedSavingsGoal, 'id' | 'revision'>,
  signal: RequestSignal,
): Promise<ContributionActivity[]> {
  const read = (rpc: 'list_savings_contribution_activity' | 'list_savings_contribution_activity_v2') =>
    fetchSavingsContributionActivity(client, scope.householdId, goal.id, signal, rpc);
  const current = await read('list_savings_contribution_activity_v2');
  checkActivitySignal(signal);
  if (current) {
    await verifyContributionGoal(client, scope, goal, signal);
    checkActivitySignal(signal);
    return current;
  }
  const rows = await read('list_savings_contribution_activity') ??
    (await fetchSavingsContributions(client, scope.householdId, goal.id, signal))
      .map((row) => ({ ...row, reversedAt: null, canReverse: false, dueOn: null }));
  const dates = await contributionDates(client, rows, goal.id, signal);
  checkActivitySignal(signal);
  await verifyContributionGoal(client, scope, goal, signal);
  checkActivitySignal(signal);
  return rows.map((row) => ({
    ...row, canReverse: false, dueOn: dates?.get(row.id) ?? null, undoUnavailable: true,
    ...(dates === null ? { datesUnavailable: true } : {}),
  }));
}

type SavingsPlanScope = { householdId: string; id: string; revision: number };
export type SavingsContributionPlanInput = {
  cadence: SavingsContributionCadence;
  amountCents: number;
  firstDueOn: string;
};

export type SavingsContributionOccurrence = {
  planId: string;
  dueOn: string;
  amountCents: number;
  record: boolean;
};

function savingsPlanScope({ householdId, id, revision }: SavingsPlanScope) {
  return { p_household_id: householdId, p_goal_id: id, p_revision: revision };
}

export async function readSavingsContributionPlan(client: MinteaClient, scope: SavingsPlanScope, signal: RequestSignal) {
  const row = unwrap(await client.rpc('read_savings_contribution_plan', savingsPlanScope(scope)).abortSignal(signal).single());
  const plan = row.id && row.cadence && row.amount_cents !== null && row.first_due_on ? {
    id: row.id, cadence: row.cadence, amountCents: row.amount_cents, firstDueOn: row.first_due_on,
    nextDueOn: row.next_due_on, dueCount: row.due_count, recordedCount: row.recorded_count,
  } : null;
  return { plan, reportingDate: row.reporting_date, lastResolvedOn: row.last_resolved_on, linked: row.linked };
}

export async function saveSavingsContributionPlan(
  client: MinteaClient, scope: SavingsPlanScope, plan: SavingsContributionPlanInput | null, signal?: RequestSignal,
) {
  const query = client.rpc('save_savings_contribution_plan', {
    ...savingsPlanScope(scope), p_cadence: plan?.cadence ?? null, p_amount_cents: plan?.amountCents ?? null,
    p_first_due_on: plan?.firstDueOn ?? null,
  });
  const { error } = await (signal ? query.abortSignal(signal) : query);
  if (error) unwrap({ data: null, error });
}

export async function resolveSavingsContributionOccurrence(
  client: MinteaClient, scope: SavingsPlanScope, occurrence: SavingsContributionOccurrence, signal?: RequestSignal,
) {
  const query = client.rpc('resolve_savings_contribution_plan_occurrence', {
    ...savingsPlanScope(scope), p_plan_id: occurrence.planId, p_due_on: occurrence.dueOn,
    p_amount_cents: occurrence.amountCents, p_record: occurrence.record,
  });
  const recorded = unwrap(await (signal ? query.abortSignal(signal) : query));
  if (recorded !== occurrence.record) throw new Error('Check the contribution outcome before trying again.');
  return recorded;
}

/** Check the original due date without resending the decision or changing the plan. */
export async function checkSavingsContributionOccurrence(
  client: MinteaClient, scope: SavingsPlanScope & { userId: string },
  occurrence: Omit<SavingsContributionOccurrence, 'record'>, signal: RequestSignal,
) {
  const outcome = unwrap(await client.rpc('check_savings_contribution_plan_occurrence', {
    p_reader_id: scope.userId, ...savingsPlanScope(scope), p_plan_id: occurrence.planId,
    p_due_on: occurrence.dueOn, p_amount_cents: occurrence.amountCents,
  }).abortSignal(signal));
  if (outcome === 'recorded' || outcome === 'skipped' || outcome === 'reversed' ||
      outcome === 'open' || outcome === 'changed') return outcome;
  throw new Error('Couldn’t verify this planned contribution.');
}

export const savingsTransferEvidenceKey = (userId?: string, householdId?: string, goalId?: string) =>
  ['transactions', 'savings-transfer-evidence', userId, householdId, goalId] as const;

type SavingsTransferScope = { householdId: string; id: string; revision: number };
type SavingsTransferCursor = { date: string; id: string };
export const SAVINGS_TRANSFER_PAGE_SIZE = 12;

function transferScope({ householdId, id, revision }: SavingsTransferScope) {
  return { p_household_id: householdId, p_goal_id: id, p_revision: revision };
}

export async function fetchSavingsTransferCandidates(
  client: MinteaClient, scope: SavingsTransferScope, before: SavingsTransferCursor | null, signal: RequestSignal,
) {
  return unwrap(await client.rpc('list_savings_transfer_candidates', {
    ...transferScope(scope), p_before_date: before?.date ?? null, p_before_id: before?.id ?? null,
    p_limit: SAVINGS_TRANSFER_PAGE_SIZE,
  }).abortSignal(signal));
}

export async function fetchSavingsTransferReceipts(
  client: MinteaClient, scope: SavingsTransferScope, before: SavingsTransferCursor | null, signal: RequestSignal,
) {
  return unwrap(await client.rpc('list_savings_transfer_receipts', {
    ...transferScope(scope), p_before_date: before?.date ?? null, p_before_id: before?.id ?? null,
    p_limit: SAVINGS_TRANSFER_PAGE_SIZE,
  }).abortSignal(signal));
}

export async function recordSavingsTransferReceipt(
  client: MinteaClient, scope: SavingsTransferScope, candidate: SavingsTransferCandidateRow, signal?: RequestSignal,
) {
  const request = client.rpc('record_savings_transfer_receipt', {
    ...transferScope(scope), p_incoming_id: candidate.incoming_id, p_outgoing_id: candidate.outgoing_id,
    p_incoming_updated_at: candidate.incoming_updated_at, p_outgoing_updated_at: candidate.outgoing_updated_at,
    p_posted_on: candidate.posted_on, p_amount_cents: candidate.amount_cents,
  });
  return unwrap(await (signal ? request.abortSignal(signal) : request));
}

export async function removeSavingsTransferReceipt(
  client: MinteaClient, scope: SavingsTransferScope, receiptId: string, signal?: RequestSignal,
) {
  const request = client.rpc('remove_savings_transfer_receipt', { ...transferScope(scope), p_receipt_id: receiptId });
  const { error } = await (signal ? request.abortSignal(signal) : request);
  if (error) unwrap({ data: null, error });
}

export async function fetchVerifiedSavingsTransferTotal(
  client: MinteaClient, scope: SavingsTransferScope, start: string, end: string, signal: RequestSignal,
) {
  const limit = 100;
  const rows = unwrap(await client.rpc('list_savings_transfer_receipts', {
    ...transferScope(scope), p_start: start, p_end: end, p_before_date: null, p_before_id: null, p_limit: limit,
  }).abortSignal(signal));
  // Avoid showing a subtotal when this single verified snapshot reached its limit.
  if (rows.length >= limit) throw new Error('Too many receipts to verify this month’s transfer total.');
  let total = 0;
  for (const row of rows) {
    if (row.status !== 'verified') continue;
    if (!Number.isSafeInteger(row.amount_cents) || row.amount_cents <= 0 || !Number.isSafeInteger(total + row.amount_cents)) {
      throw new Error('Could not verify this month’s transfer total.');
    }
    total += row.amount_cents;
  }
  return total;
}
