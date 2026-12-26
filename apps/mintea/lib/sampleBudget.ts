import { budgetProgress, budgetTotal, formatMoney } from '@mintea/core';
import type { sampleSpending } from './sample';

export function sampleSpentAgainstLimit(spentCents: number, plannedCents: number) {
  return spentCents < 0
    ? `${formatMoney(-spentCents)} net credit · ${formatMoney(plannedCents)} limit`
    : `${formatMoney(spentCents)} of ${formatMoney(plannedCents)}`;
}

export function sampleLimitProjection(spentCents: number, plannedCents: number) {
  const { remainingCents } = budgetProgress(plannedCents, spentCents);
  return `${formatMoney(Math.abs(remainingCents))} ${remainingCents < 0 ? 'over the new limit' : 'left with the new limit'}`;
}

export function sampleCategoryNotice(name: string, category: string, plans: ReturnType<typeof sampleSpending>) {
  const { spentCents, plannedCents } = plans.find((plan) => plan.category === category)!;
  const { remainingCents } = budgetTotal(plans);
  const balance = remainingCents < 0 ? `${formatMoney(-remainingCents)} over planned limits`
    : `${formatMoney(remainingCents)} left in planned categories`;
  return `${name} categorized as ${category}. ${sampleSpentAgainstLimit(spentCents, plannedCents)} in ${category}. ${balance}.`;
}
