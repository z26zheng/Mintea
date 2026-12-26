import type { QueryFunctionContext } from '@tanstack/react-query';
import type { BudgetTagPlanRow } from '../types/database';
import type { DateRange } from '../domain/dates';
import { BUDGET_CURRENCY, budgetMonth, shiftBudgetMonth } from '../domain/budget';
import { budgetTagWindows, collectBudgetTagSpending } from '../domain/budgetTagPlans';
import { readExportPages } from '../domain/exportPages';
import { inPersonalReportScope } from '../domain/reports';
import { fetchAccounts } from './accounts';
import { unwrap, type MinteaClient } from './client';
import { fetchReportPeriod } from './reports';

type Scope = { userId: string; householdId: string };
type Signal = QueryFunctionContext['signal'];

export function fetchBudgetTagPlans(client: MinteaClient, scope: Scope, month: string, signal?: Signal) {
  const months = [month, ...(month > '0001-01-01' ? [shiftBudgetMonth(month, -1)] : [])];
  return readExportPages(async (cursor, size) => {
    let query = client.from('budget_tag_plans').select('*').eq('household_id', scope.householdId)
      .eq('owner_user_id', scope.userId).in('month', months).order('id').limit(size);
    if (cursor) query = query.gt('id', cursor);
    if (signal) query = query.abortSignal(signal);
    return unwrap(await query);
  });
}

export async function fetchBudgetTagActivity(client: MinteaClient, scope: Scope, month: string, today: string, signal?: Signal) {
  const windows = budgetTagWindows(month, today);
  if (!windows.current && !windows.previous) return { current: null, previous: null };
  const accountIds = new Set((await fetchAccounts(client))
    .filter((account) => inPersonalReportScope(account, scope.householdId, scope.userId)).map(({ id }) => id));
  async function read(range: DateRange | null) {
    if (!range) return null;
    const data = await fetchReportPeriod(client, range, true, {
      householdId: scope.householdId, accountIds, exactSubset: true, currency: BUDGET_CURRENCY, signal,
    });
    return { range, byTag: collectBudgetTagSpending(data, range, { householdId: scope.householdId, accountIds }) };
  }
  const [current, previous] = await Promise.all([read(windows.current), read(windows.previous)]);
  return { current, previous };
}

export async function saveBudgetTagPlan(client: MinteaClient, input: {
  householdId: string;
  tagId: string;
  month: string;
  capCents: number;
  expected: Pick<BudgetTagPlanRow, 'id' | 'revision'> | null;
}) {
  if (!Number.isSafeInteger(input.capCents) || input.capCents < 0) throw new Error('Enter a valid cap in USD.');
  return unwrap(await client.rpc('save_budget_tag_plan', {
    p_household_id: input.householdId, p_tag_id: input.tagId, p_month: budgetMonth(input.month),
    p_cap_cents: input.capCents, p_expected_id: input.expected?.id ?? null, p_expected_revision: input.expected?.revision ?? null,
  }));
}

export async function removeBudgetTagPlan(client: MinteaClient, householdId: string, plan: Pick<BudgetTagPlanRow, 'id' | 'revision'>) {
  const { error } = await client.rpc('remove_budget_tag_plan', {
    p_household_id: householdId, p_id: plan.id, p_expected_revision: plan.revision,
  });
  if (error) throw error;
}
