import type { FinancialSeriesPoint, PeriodSummary } from '@mintea/core';
import type { NextBill, RecentRow } from '../components/overview/Activity';

/** Fully fictional, fixed calendar. No session, storage, or current-time dependency. */
export const sampleDate = '2026-06-20';
export const sampleStart = '2025-01-01';
export const sampleAccounts = [
  { name: 'Everyday checking', group: 'Cash', cents: 726_521 },
  { name: 'Rainy day savings', group: 'Cash', cents: 1_276_400 },
  { name: 'Retirement', group: 'Investments', cents: 6_654_800 },
  { name: 'Rewards card', group: 'Credit cards', cents: -192_453 },
  { name: 'Auto loan', group: 'Loans', cents: -815_000 },
];
export const sampleLimits = [
  { category: 'Rent', limit: 195_000 },
  { category: 'Groceries', limit: 55_000 },
  { category: 'Dining', limit: 24_000 },
  { category: 'Transit', limit: 32_000 },
  { category: 'Shopping', limit: 22_500 },
  { category: 'Subscriptions', limit: 8_000 },
  { category: 'Utilities', limit: 18_000 },
];

/** The fictional household scheduled these bills before opening the sample. */
export const sampleBills: NextBill[] = [
  { date: '2026-06-22', amountCents: 1_499, bill: { id: 'music', name: 'Radio Wave', currency: 'USD', plan: true } },
  { date: '2026-06-25', amountCents: 6_000, bill: { id: 'wifi', name: 'Beacon Internet', currency: 'USD', plan: true } },
  { date: '2026-07-01', amountCents: 185_000, bill: { id: 'home', name: 'Apartment rent', currency: 'USD', plan: true } },
  { date: '2026-07-06', amountCents: 1_099, bill: { id: 'video', name: 'Clover Cinema', currency: 'USD', plan: true } },
];

const charges: [number, string, number, string, 'card' | 'checking'][] = [
  [20, 'Cove Market', -8_642, 'Uncategorized', 'card'],
  [20, 'Maple Coffee', -625, 'Dining', 'card'],
  [19, 'City Transit', -4_200, 'Transit', 'checking'],
  [18, 'Northstar Studio', 324_800, 'Paycheck', 'checking'],
  [17, 'Cedar Grocer', -14_332, 'Groceries', 'card'],
  [16, 'Sora Kitchen', -6_280, 'Dining', 'card'],
  [15, 'Field Supply', -6_329, 'Shopping', 'card'],
  [14, 'Flour & Salt', -2_840, 'Dining', 'card'],
  [13, 'Cedar Grocer', -10_524, 'Groceries', 'card'],
  [12, 'Bay Electric', -9_250, 'Utilities', 'checking'],
  [10, 'Field Supply', 2_600, 'Shopping', 'card'],
  [9, 'Westside Cycles', -8_250, 'Transit', 'card'],
  [8, 'Field Supply', -7_999, 'Shopping', 'card'],
  [7, 'Juniper Farm', -9_460, 'Groceries', 'card'],
  [6, 'Clover Cinema', -1_099, 'Subscriptions', 'card'],
  [4, 'Northstar Studio', 324_800, 'Paycheck', 'checking'],
  [3, 'Sora Kitchen', -4_080, 'Dining', 'card'],
  [1, 'Apartment rent', -185_000, 'Rent', 'checking'],
];

type SampleRow = RecentRow & { originalCategory: string };

export function sampleRows(assignments: Readonly<Record<string, string>> = {}): SampleRow[] {
  return charges.map(([day, name, amountCents, category, account], index) => {
    const id = String(index + 1);
    return {
      id, name, category: category === 'Paycheck' ? category : assignments[id] ?? category,
      originalCategory: category,
      amountCents, currency: 'USD', account: account === 'card' ? 'Rewards card' : 'Everyday checking',
      date: `2026-06-${String(day).padStart(2, '0')}`,
    };
  });
}

export function sampleSpending(rows: RecentRow[], limits: Readonly<Record<string, number>> = {}) {
  return sampleLimits.map(({ category, limit }) => ({
    category, plannedCents: limits[category] ?? limit,
    spentCents: rows.reduce((sum, entry) => entry.category === category ? sum - entry.amountCents : sum, 0),
  }));
}

export function sampleCashFlow(rows: RecentRow[]): PeriodSummary {
  const incomeCents = rows.reduce((sum, row) => row.category === 'Paycheck' ? sum + row.amountCents : sum, 0);
  const netCents = rows.reduce((sum, row) => sum + row.amountCents, 0);
  return {
    incomeCents, spendingCents: incomeCents - netCents, netCents,
    savingsRate: incomeCents ? netCents / incomeCents : null, countedTransactions: rows.length,
  };
}

const total = (include: (item: typeof sampleAccounts[number]) => boolean) =>
  sampleAccounts.reduce((sum, account) => include(account) ? sum + account.cents : sum, 0);
export const sampleSummary = {
  assetsCents: total((entry) => entry.cents > 0),
  liabilitiesCents: total((entry) => entry.cents < 0),
  netCents: total(() => true),
};

export const sampleGoal = {
  id: 'break', name: 'Summer in Lisbon', targetCents: 400_000, savedCents: 240_000,
  monthlyCents: 40_000, targetDate: null,
};

export const sampleContributions = [20_000, sampleGoal.monthlyCents, 80_000] as const;

export function sampleContribution(value: unknown): number {
  return sampleContributions.find(cents => String(cents) === value) ?? sampleGoal.monthlyCents;
}

/** Compare two estimates from the same saved balance and start month. */
export function samplePace(months: number | null, baseline: number | null, usualAmount: string) {
  if (!months) return '';
  const time = `${months} ${months === 1 ? 'month' : 'months'} at this pace.`;
  if (!baseline || months === baseline) return time;
  const distance = Math.abs(months - baseline);
  const change = months < baseline ? 'sooner' : 'later';
  return `${time} ${distance} ${distance === 1 ? 'month' : 'months'} ${change} than at ${usualAmount} a month.`;
}

/** Starting a preview and resetting it both use a fresh copy. */
export function createSampleEdits(monthly?: unknown): {
  assignments: Record<string, string>;
  limits: Record<string, number>;
  paid: string[];
  monthlyCents: number;
} {
  return { assignments: {}, limits: {}, paid: [], monthlyCents: sampleContribution(monthly) };
}

export type SampleEdits = ReturnType<typeof createSampleEdits>;

export function changeSampleCategory(assignments: SampleEdits['assignments'], row: SampleRow, category: string) {
  if (row.originalCategory === 'Paycheck' || category === 'Paycheck' ||
      category === (assignments[row.id] ?? row.originalCategory)) return assignments;
  const updated = { ...assignments };
  if (category === row.originalCategory) delete updated[row.id];
  else updated[row.id] = category;
  return updated;
}

const storySections = ['budget', 'bills', 'goal', 'accounts', 'activity', 'report'] as const;
export type SampleStory = (typeof storySections)[number];
const isStory = (value: unknown): value is SampleStory => storySections.some(section => section === value);
export const samplePurchase = sampleRows().find((row) => row.category === 'Uncategorized')!;

export function toggleSampleBill(paid: readonly string[], id: string) {
  return paid.includes(id) ? paid.filter((saved) => saved !== id) : [...paid, id];
}

/** The calendar and its day filters show a slice of the same 30-day agenda. */
export function sampleBillSummary(paid: readonly string[]) {
  const upcoming = sampleBills.filter(({ bill }) => !paid.includes(bill.id));
  const dueCents = upcoming.reduce((sum, item) => sum + item.amountCents, 0);
  const totalCents = sampleBills.reduce((sum, item) => sum + item.amountCents, 0);
  return { upcoming, dueCents, paidCents: totalCents - dueCents, paidCount: sampleBills.length - upcoming.length };
}

/** Landing links carry only named fictional choices. No arbitrary amount, ID
 * or category supplied by the address bar becomes part of a sample statement. */
export function sampleStoryLink(section: SampleStory, edits: SampleEdits): `/preview?${string}` {
  let query = `section=${section}`;
  if (edits.assignments[samplePurchase.id] === 'Groceries') query += '&basket=1';
  const paid = sampleBills.filter(({ bill }) => edits.paid.includes(bill.id)).map(({ bill }) => bill.id);
  if (paid.length) query += `&paid=${paid.join(',')}`;
  if (section === 'goal' || edits.monthlyCents !== sampleGoal.monthlyCents) {
    query += `&monthly=${sampleContribution(String(edits.monthlyCents))}`;
  }
  return `/preview?${query}`;
}

export function sampleStoryEdits({ section, monthly, basket, paid }: {
  section?: unknown; monthly?: unknown; basket?: unknown; paid?: unknown;
}): SampleEdits {
  if (!isStory(section)) return createSampleEdits();
  const edits = createSampleEdits(monthly);
  if (basket === '1') edits.assignments[samplePurchase.id] = 'Groceries';
  if (typeof paid === 'string' && paid.length <= 64) {
    const ids = paid.split(',');
    const known = sampleBills.map(({ bill }) => bill.id).filter((id) => ids.includes(id));
    if (known.length === ids.length) edits.paid = known;
  }
  return edits;
}

/** Carry only the demo's recognized edits back from the preview. */
export function landingSample(href?: string) {
  const [path, query] = href?.split('?') ?? [];
  const params = new URLSearchParams(path === '/preview' ? query : '');
  const section = params.get('section');
  return {
    section: isStory(section) ? section : 'budget',
    edits: sampleStoryEdits({ section, basket: params.get('basket'), paid: params.get('paid'), monthly: params.get('monthly') }),
  } as const;
}

/** Three rows that account for every cent of the seven category plans. */
export function sampleBudgetGroups(spending: ReturnType<typeof sampleSpending>) {
  const featured = ['Groceries', 'Dining'];
  const other = spending.filter(({ category }) => !featured.includes(category));
  return [
    ...spending.filter(({ category }) => featured.includes(category)),
    {
      category: `${other.length} other categories`,
      plannedCents: other.reduce((sum, row) => sum + row.plannedCents, 0),
      spentCents: other.reduce((sum, row) => sum + row.spentCents, 0),
    },
  ];
}

/** Walk back from the same balances shown by the sample account list. */
export function sampleHistory(): FinancialSeriesPoint[] {
  const june = sampleRows();
  const history: FinancialSeriesPoint[] = [];
  const last = Date.parse(sampleDate);
  const start = Date.parse(sampleStart);
  let cash = total((entry) => entry.group === 'Cash');
  let debt = sampleSummary.liabilitiesCents;
  let investments = total((entry) => entry.group === 'Investments');
  for (let time = last, day = 0; time >= start; time -= 86_400_000, day++) {
    const date = new Date(time).toISOString().slice(0, 10);
    const rows = june.filter((row) => row.date === date);
    const dateNumber = Number(date.slice(8));
    const priorMonth = date < '2026-06-01';
    const payday = dateNumber === 4 || dateNumber === 18;
    const cashFlowCents = priorMonth
      ? (payday ? 291_500 : dateNumber === 1 ? -185_000 : -Math.round(9_500 + 7_500 * Math.cos(day * 5)))
      : rows.reduce((sum, item) => sum + item.amountCents, 0);
    const assets = cash + investments;
    history.unshift({ date, netCents: assets + debt, cashCents: cash, assetsCents: assets, liabilitiesCents: debt, cashFlowCents });
    // Investing part of a paycheck and paying a card are internal transfers.
    const card = rows.reduce((sum, item) => item.account === 'Rewards card' ? sum + item.amountCents : sum, 0);
    const contribution = payday ? 57_000 : 0;
    const payment = dateNumber === 10 ? 95_000 : 0;
    cash -= cashFlowCents - card - contribution - payment;
    debt -= card + payment;
    if (priorMonth) {
      // Older sample statements are summarized. Keep card utilisation in a realistic range.
      cash -= 3_150;
      debt += 3_150;
    }
    investments -= contribution + Math.round(2_900 * Math.sin(day / 3) + 8_500 * Math.sin(day / 7) + 4_100 * Math.cos(day / 17));
  }
  return history;
}
