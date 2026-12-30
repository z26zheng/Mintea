import { budgetProgress, budgetTotal, formatMoney } from '@mintea/core';
import type { sampleSpending } from './sample';

export function sampleUnplannedNotice(purchase: { name: string; amountCents: number }) {
  return `Your plan excludes the ${formatMoney(Math.abs(purchase.amountCents))} at ${purchase.name} until you choose a category.`;
}

export function sampleSpentAgainstLimit(spentCents: number, plannedCents: number) {
  return spentCents < 0
    ? `${formatMoney(-spentCents)} net credit · ${formatMoney(plannedCents)} limit`
    : `${formatMoney(spentCents)} of ${formatMoney(plannedCents)}`;
}

export function sampleLimitProjection(spentCents: number, plannedCents: number) {
  const { remainingCents } = budgetProgress(plannedCents, spentCents);
  return `${formatMoney(Math.abs(remainingCents))} ${remainingCents < 0 ? 'over the new limit' : 'left with the new limit'}`;
}

export function sampleCategoryNotice(name: string, category: string, plans: ReturnType<typeof sampleSpending>, restored = false) {
  const plan = plans.find((plan) => plan.category === category);
  const { remainingCents } = budgetTotal(plans);
  const balance = remainingCents < 0 ? `${formatMoney(-remainingCents)} over planned limits`
    : `${formatMoney(remainingCents)} left in planned categories`;
  const change = restored ? `${name} restored to its original category, ${category}.` : `${name} categorized as ${category}.`;
  const categoryBalance = plan ? ` ${sampleSpentAgainstLimit(plan.spentCents, plan.plannedCents)} in ${category}.` : '';
  return `${change}${categoryBalance} ${balance}.`;
}
