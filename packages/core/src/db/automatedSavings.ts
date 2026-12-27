import type {
  AutomatedSavingsAction, AutomatedSavingsOccurrence, AutomatedSavingsReview,
  AutomatedSavingsRule, AutomatedSavingsSchedule,
} from '../types/database';
import { unwrap, type MinteaClient } from './client';

type GoalScope = { householdId: string; goalId: string };
type ScheduleDraft = Pick<AutomatedSavingsSchedule, 'cadence' | 'amountCents' | 'reserveCents' | 'capCents' | 'startOn' | 'endOn'>
  & { sourceId: string; goalRevision: number };
type HistoryCursor = Pick<AutomatedSavingsOccurrence, 'date' | 'id'>;
type RequestSignal = Parameters<ReturnType<MinteaClient['rpc']>['abortSignal']>[0];

export const AUTOMATED_SAVINGS_HISTORY_PAGE = 20;

export async function readAutomatedSavings(client: MinteaClient, scope: GoalScope, cursor?: HistoryCursor, signal?: RequestSignal) {
  const query = client.rpc('read_automated_savings', {
    p_household_id: scope.householdId, p_goal_id: scope.goalId,
    ...(cursor ? { p_before_on: cursor.date, p_before_id: cursor.id } : {}),
  });
  return unwrap(await (signal ? query.abortSignal(signal) : query));
}

export async function previewAutomatedSavings(client: MinteaClient, scope: GoalScope, schedule: ScheduleDraft, signal?: RequestSignal) {
  const query = client.rpc('preview_automated_savings', {
    p_household_id: scope.householdId, p_goal_id: scope.goalId,
    p_goal_revision: schedule.goalRevision, p_source_id: schedule.sourceId,
    p_amount_cents: schedule.amountCents, p_reserve_cents: schedule.reserveCents, p_cap_cents: schedule.capCents,
    p_cadence: schedule.cadence, p_start_on: schedule.startOn, p_end_on: schedule.endOn,
  });
  return unwrap(await (signal ? query.abortSignal(signal) : query));
}

export async function activateAutomatedSavings(
  client: MinteaClient, scope: GoalScope, review: AutomatedSavingsReview, consent: boolean, signal?: RequestSignal,
) {
  const query = client.rpc('activate_automated_savings', {
    p_household_id: scope.householdId, p_goal_id: scope.goalId,
    p_preview_id: review.id, p_terms_version: review.termsVersion, p_consent: consent,
  });
  return unwrap(await (signal ? query.abortSignal(signal) : query));
}

export async function changeAutomatedSavings(
  client: MinteaClient, scope: GoalScope, rule: AutomatedSavingsRule, action: AutomatedSavingsAction, signal?: RequestSignal,
) {
  const query = client.rpc('change_automated_savings', {
    p_household_id: scope.householdId, p_goal_id: scope.goalId,
    p_rule_id: rule.id, p_revision: rule.revision, p_action: action,
  });
  return unwrap(await (signal ? query.abortSignal(signal) : query));
}
