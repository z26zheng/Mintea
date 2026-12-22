import type { BudgetCategoryPlanRow, BudgetMonthActivity } from '@mintea/core';

export type BudgetCopyBasis = {
  planId: string;
  planUpdatedAt: string;
  sharedSpentCents: number | null;
};

export function budgetCopyBasis(plan: BudgetCategoryPlanRow, spending: ReadonlyMap<string, number> | null): BudgetCopyBasis {
  return {
    planId: plan.id,
    planUpdatedAt: plan.updated_at,
    sharedSpentCents: spending ? (spending.get(plan.category_id) ?? 0) : null,
  };
}

export function sameBudgetCopyBasis(reviewed: BudgetCopyBasis, current: BudgetCopyBasis): boolean {
  return reviewed.planId === current.planId && reviewed.planUpdatedAt === current.planUpdatedAt &&
    reviewed.sharedSpentCents === current.sharedSpentCents;
}

export function sharedBudgetCopySpending(activity: BudgetMonthActivity | null | undefined) {
  return activity && !activity.truncated && activity.familyAccountIds?.length !== 0
    ? new Map(activity.rows.map((row) => [row.id, row.amountCents])) : null;
}
