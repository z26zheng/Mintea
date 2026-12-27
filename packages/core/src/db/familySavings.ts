import type { QueryFunctionContext } from '@tanstack/react-query';
import { readExportPages } from '../domain/exportPages';
import type { FamilySavingsActivityRow, FamilySavingsGoalSummary } from '../types/database';
import { unwrap, type MinteaClient } from './client';
import type { FamilyReportRecipient } from './familyReports';

export type { FamilySavingsActivityRow, FamilySavingsGoalSummary } from '../types/database';

type Signal = QueryFunctionContext['signal'];
type ReviewedGoal = Pick<FamilySavingsGoalSummary, 'id' | 'revision'>;
type GoalDetails = { name: string; targetCents: number };
type Recipient = Pick<FamilyReportRecipient, 'user_id' | 'membership_token'>;

export const FAMILY_SAVINGS_ACTIVITY_PAGE_SIZE = 25;

export async function fetchFamilySavingsGoals(client: MinteaClient, householdId: string, signal: Signal) {
  const goals = await readExportPages(async (cursor, size) => {
    let request = client.rpc('list_family_savings_goals', { p_household_id: householdId }).order('id').limit(size);
    if (cursor) request = request.gt('id', cursor);
    return unwrap(await request.abortSignal(signal));
  });
  return goals.sort((a, b) => a.name.localeCompare(b.name) || a.id.localeCompare(b.id));
}

export async function fetchFamilySavingsActivity(
  client: MinteaClient, householdId: string, goal: ReviewedGoal, beforeId: string | null, signal: Signal,
): Promise<FamilySavingsActivityRow[]> {
  return unwrap(await client.rpc('list_family_savings_activity', {
    p_household_id: householdId, p_goal_id: goal.id, p_revision: goal.revision, p_before_id: beforeId,
  }).abortSignal(signal));
}

export async function createFamilySavingsGoal(
  client: MinteaClient, householdId: string, requestId: string, details: GoalDetails, recipients: readonly Recipient[],
) {
  return unwrap(await client.rpc('create_family_savings_goal', {
    p_household_id: householdId, p_request_id: requestId, p_name: details.name, p_target_cents: details.targetCents,
    p_recipients: recipients.map(({ user_id, membership_token }) => ({ user_id, membership_token })),
  }));
}

export async function updateFamilySavingsGoal(
  client: MinteaClient, householdId: string, goal: ReviewedGoal, details: GoalDetails | null,
) {
  return unwrap(await client.rpc('update_family_savings_goal', {
    p_household_id: householdId, p_goal_id: goal.id, p_revision: goal.revision,
    p_name: details?.name ?? null, p_target_cents: details?.targetCents ?? null, p_stop_sharing: details === null,
  }));
}

export async function leaveFamilySavingsGoal(client: MinteaClient, householdId: string, goal: ReviewedGoal) {
  return unwrap(await client.rpc('leave_family_savings_goal', {
    p_household_id: householdId, p_goal_id: goal.id, p_revision: goal.revision,
  }));
}

export async function recordFamilySavingsContribution(
  client: MinteaClient, householdId: string, goal: ReviewedGoal, requestId: string, amountCents: number,
) {
  return unwrap(await client.rpc('record_family_savings_contribution', {
    p_household_id: householdId, p_goal_id: goal.id, p_revision: goal.revision,
    p_request_id: requestId, p_amount_cents: amountCents,
  }));
}

export async function removeFamilySavingsContribution(
  client: MinteaClient, householdId: string, goal: ReviewedGoal, entryId: string,
) {
  return unwrap(await client.rpc('remove_family_savings_contribution', {
    p_household_id: householdId, p_goal_id: goal.id, p_revision: goal.revision, p_entry_id: entryId,
  }));
}
