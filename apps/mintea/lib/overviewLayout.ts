// Only presentation preferences are persisted. An account, balance, name,
// currency, or transaction never belongs in this device setting.
export const OVERVIEW_CARDS = ['trend', 'budget', 'cash', 'activity', 'bills', 'goal', 'spending', 'balances'] as const;
export type OverviewCard = typeof OVERVIEW_CARDS[number];
export type OverviewLayout = { order: OverviewCard[]; hidden: OverviewCard[] };

export const DEFAULT_OVERVIEW: OverviewLayout = { order: [...OVERVIEW_CARDS], hidden: ['balances'] };
const isCard = (value: unknown): value is OverviewCard =>
  typeof value === 'string' && OVERVIEW_CARDS.some((id) => id === value);

export const overviewStorageKey = (user: string) => `mintea.overview.v1.${user}`;

export function parseOverviewLayout(stored: string | null): OverviewLayout {
  if (!stored) return DEFAULT_OVERVIEW;
  try {
    const data: unknown = JSON.parse(stored);
    if (!data || typeof data !== 'object' || !('order' in data) || !Array.isArray(data.order) ||
        !('hidden' in data) || !Array.isArray(data.hidden)) return DEFAULT_OVERVIEW;
    const existing = data.order.filter(isCard);
    if (existing.length === 0) return DEFAULT_OVERVIEW;
    // Keep future panels optional for people who already customized things.
    const newCards = OVERVIEW_CARDS.filter((id) => !existing.includes(id));
    const order = [...new Set([...existing, ...newCards])];
    const hidden = [...new Set([...data.hidden.filter(isCard), ...newCards])];
    return order.every((id) => hidden.includes(id)) ? DEFAULT_OVERVIEW : { order, hidden };
  } catch {
    return DEFAULT_OVERVIEW;
  }
}

export function visibleOverviewCards(layout: OverviewLayout, budgetAvailable = true): OverviewCard[] {
  return layout.order.filter((id) => !layout.hidden.includes(id) && (id !== 'budget' || budgetAvailable));
}

export const usesMonthlyActivity = (card: OverviewCard) =>
  card === 'budget' || card === 'cash' || card === 'spending';

/** Render one retry in the first affected slot. Leave all unrelated cards available. */
export function overviewCardsForActivity(cards: OverviewCard[], unavailable: boolean): OverviewCard[] {
  if (!unavailable) return cards;
  const firstAffected = cards.find(usesMonthlyActivity);
  return cards.filter((card) => card === firstAffected || !usesMonthlyActivity(card));
}

export function toggleOverviewCard(layout: OverviewLayout, id: OverviewCard): OverviewLayout {
  const hidden = layout.hidden.includes(id)
    ? layout.hidden.filter((other) => other !== id)
    : [...layout.hidden, id];
  return hidden.length < layout.order.length ? { order: layout.order, hidden } : layout;
}

export function moveOverviewCard(layout: OverviewLayout, id: OverviewCard, direction: -1 | 1): OverviewLayout {
  const visible = visibleOverviewCards(layout);
  const index = visible.indexOf(id);
  const other = visible[index + direction];
  if (index === -1 || !other) return layout;
  return { ...layout, order: layout.order.map((key) => key === id ? other : key === other ? id : key) };
}

export type OverviewRow = { first: OverviewCard[]; second: OverviewCard[]; weight: 'first' | 'second' | 'equal' };

/** Preserve the reader's order on every viewport. A large chart or
 * transaction list can sit alongside two short summaries on wide screens. */
export function overviewRows(cards: OverviewCard[], columns: boolean, compact: OverviewCard[] = []): OverviewRow[] {
  const wide = (id: OverviewCard | undefined) => id !== undefined && !compact.includes(id) &&
    (id === 'trend' || id === 'activity' || id === 'spending' || id === 'balances');
  const rest = [...cards];
  const rows: OverviewRow[] = [];
  while (rest.length) {
    const first = [rest.shift()!];
    const second: OverviewCard[] = [];
    if (columns && rest.length) {
      if (!wide(first[0]) && !wide(rest[0]) && wide(rest[1])) first.push(rest.shift()!);
      second.push(rest.shift()!);
      if (wide(first[0]) && !wide(second[0]) && rest.length && !wide(rest[0])) second.push(rest.shift()!);
    }
    const weight = !second.length || wide(first[0]) === wide(second[0]) ? 'equal' : wide(first[0]) ? 'first' : 'second';
    rows.push({ first, second, weight });
  }
  return rows;
}

/** Width is measured inside the workspace, after the navigation rail and margins. */
export function overviewRowLayout(row: OverviewRow, width: number) {
  const chartColumn = row.first.includes('trend') ? 'first' : row.second.includes('trend') ? 'second' : null;
  const neighbors = chartColumn === 'first' ? row.second : row.first;
  const monthlyStack = chartColumn !== null && neighbors.length === 2 &&
    neighbors.every((card) => card === 'budget' || card === 'cash');
  const equalPair = row.weight === 'equal' && row.second.length > 0;
  const horizontal = row.second.length > 0 && (chartColumn
    ? width >= 880 && (monthlyStack || equalPair)
    : width >= 880 || (width >= 660 && equalPair));
  return { horizontal, pairSummaries: !horizontal && width >= 660, monthlyStack: horizontal && monthlyStack };
}
