import type { CategoryRow, CategoryType } from '@mintea/core';

type Entry = { amount_cents: number; currency?: string };

export function categoryImpactContext(rows: readonly Entry[], budgetCurrency: string) {
  let moneyIn = false;
  let moneyOut = false;
  let hasBudgetCredit = false;
  for (const { amount_cents, currency } of rows) {
    moneyIn ||= amount_cents > 0;
    moneyOut ||= amount_cents < 0;
    if (amount_cents > 0) {
      const code = currency?.trim().toUpperCase();
      hasBudgetCredit ||= !code || code === budgetCurrency;
    }
  }
  return { moneyIn, moneyOut, budgetCurrency, hasBudgetCredit };
}

export type CategoryImpactContext = ReturnType<typeof categoryImpactContext>;

/** Explain exceptional category effects on posted activity without changing its sign or category. */
export function categoryImpact(
  category: Pick<CategoryRow, 'system_key' | 'exclude_from_budget'>,
  type: CategoryType,
  context: CategoryImpactContext,
): string | null {
  if (type === 'transfer') return 'Excluded from Reports and Budget. Choosing this category does not link two transactions.';
  if (category.system_key === 'uncategorized') return null;
  if (type === 'income' && context.moneyOut) {
    return 'Money out reduces income in Reports once it’s posted and visible. Income categories are excluded from Budget.';
  }
  if (type !== 'expense') return null;
  const credit = 'Money in reduces spending in Reports once it’s posted and visible.';
  if (category.exclude_from_budget) return context.moneyIn
    ? `${credit} This category is excluded from Budget.` : 'This category is excluded from Budget.';
  if (!context.moneyIn) return null;
  return context.hasBudgetCredit
    ? `${credit} ${context.budgetCurrency} credits also reduce spending in Budget.`
    : `${credit} Budget only counts ${context.budgetCurrency} activity.`;
}
