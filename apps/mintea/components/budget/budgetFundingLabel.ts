type Funding = { months: number; baseCents: number; extraCentMonths: number };

export function budgetFundingLabel({ months, baseCents, extraCentMonths }: Funding, money: (cents: number) => string): string {
  if (!baseCents && !extraCentMonths) return 'Fully set aside.';
  if (months === 1) return `Set aside ${money(baseCents)}.`;
  if (!extraCentMonths) return `Set aside ${money(baseCents)} each month.`;
  const first = extraCentMonths === 1 ? 'in the first month' : `each month for the first ${extraCentMonths} months`;
  if (!baseCents) return `Set aside ${money(1)} ${first}.`;
  const remaining = months - extraCentMonths === 1 ? 'in the final month' : 'each month after that';
  return `Set aside ${money(baseCents + 1)} ${first}, then ${money(baseCents)} ${remaining}.`;
}
