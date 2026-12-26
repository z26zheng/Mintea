import {
  buildCategoryTree, fetchBudgetMonthCap, fetchBudgetPlans, fetchBudgetSpending, fetchCategories,
  fetchCategoryGroups, fetchIrregularBudgetTargets, fetchWeeklyBudgetReviewRevision, isBudgetCategory, monthlyBudget,
  reviewWeeklyBudgetTarget, saveReviewedWeeklyBudgetCap, weeklyReviewBasis, type MinteaClient, type WeeklyBudgetReview,
} from '@mintea/core';

type Scope = { householdId: string; viewerId: string };
export type ReviewedWeeklyTarget = { preview: WeeklyBudgetReview; revision: string };

export async function fetchReviewedWeeklyTarget(
  client: MinteaClient, { householdId, viewerId }: Scope, month: string, weekStart: string, weeklyCents: number,
): Promise<ReviewedWeeklyTarget> {
  const readRevision = async () => {
    const input = await fetchWeeklyBudgetReviewRevision(client, householdId, month);
    if (input.viewerId !== viewerId) throw new Error('Your household access changed. Reopen the weekly target.');
    return input;
  };

  for (let attempt = 0; attempt < 2; attempt++) {
    const { revision, reportingDay: today } = await readRevision();
    const [groups, categories, cap, plans, targets, activity] = await Promise.all([
      fetchCategoryGroups(client), fetchCategories(client), fetchBudgetMonthCap(client, householdId, month),
      fetchBudgetPlans(client, month, householdId), fetchIrregularBudgetTargets(client, householdId),
      fetchBudgetSpending(client, month, today, 'personal', householdId),
    ]);
    if (revision !== (await readRevision()).revision) continue;
    if (activity.truncated) throw new Error('Posted totals are incomplete. The cap was not saved.');
    const eligible = new Set(buildCategoryTree(groups, categories).flatMap((group) => group.household_id === householdId
      ? group.categories.filter((category) => isBudgetCategory(category, group.type)).map(({ id }) => id) : []));
    const summary = monthlyBudget({ month, eligible, capCents: cap?.cap_cents ?? null, plans, targets, activity: activity.rows });
    const preview = summary?.room ? reviewWeeklyBudgetTarget(weeklyReviewBasis({ month, today, cap, summary, activity: activity.rows }), weekStart, weeklyCents) : null;
    if (!preview) throw new Error('The latest plan can’t support this target. Review the amount again.');
    return { preview, revision };
  }
  throw new Error('The budget changed while preparing the review. Try again.');
}

export async function applyReviewedWeeklyTarget(
  client: MinteaClient, scope: Scope, approved: ReviewedWeeklyTarget,
) {
  const { preview, revision } = approved;
  try {
    await saveReviewedWeeklyBudgetCap(client, {
      householdId: scope.householdId, month: preview.month, capCents: preview.proposal.capCents, revision,
      expectedCapCents: preview.capCents, expectedCapRevision: preview.capRevision,
    });
    return null;
  } catch (error) {
    if (!(error instanceof Error) || !('code' in error) || error.code !== '40001') throw error;
    try {
      return await fetchReviewedWeeklyTarget(client, scope, preview.month, preview.week.start, preview.weeklyCents);
    } catch (cause) {
      throw Object.assign(new Error('The plan changed. Review the latest amounts before saving.', { cause }), { code: '40001' });
    }
  }
}

const dayLabel = new Intl.DateTimeFormat(undefined, { month: 'short', day: 'numeric', timeZone: 'UTC' });
export function budgetWeekLabel(start: string, end: string): string {
  const first = dayLabel.format(new Date(`${start}T00:00:00Z`));
  if (start === end) return first;
  return `${first} – ${dayLabel.format(new Date(`${end}T00:00:00Z`))}`;
}
