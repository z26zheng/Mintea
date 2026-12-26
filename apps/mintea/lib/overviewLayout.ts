import type { ScrollView, View } from 'react-native';

// Only presentation preferences are persisted. An account, balance, name,
// currency, or transaction never belongs in this device setting.
export const OVERVIEW_CARDS = ['trend', 'activity', 'budget', 'cash', 'bills', 'goal', 'spending', 'balances'] as const;
export type OverviewCard = typeof OVERVIEW_CARDS[number];
export type OverviewLayout = { order: OverviewCard[]; hidden: OverviewCard[] };

export const DEFAULT_OVERVIEW: OverviewLayout = { order: [...OVERVIEW_CARDS], hidden: ['balances'] };
const dashboardCards = visibleOverviewCards(DEFAULT_OVERVIEW);
const wideWorkspace = 880;
// The web grid reserves 352px for each card plus a 20px gap. It still
// fits when the navigation rail expands into the full sidebar.
const gridWidth = 352 * 2 + 20;

export function isShortOverviewPhone(width: number, height: number, textScale: number) {
  return width <= 340 && height >= width && height <= 620 && textScale <= 1.25;
}

export function isShortOverviewLandscape(width: number, height: number, textScale: number) {
  return height < width && height / Math.max(1, textScale) <= 420;
}

/** Reveal the expanded plot without scrolling past its keyboard control.
 * The ScrollView excludes the tab bar and safe areas on both web and native. */
export function revealOverviewChart(
  toggle: View, plot: View, panel: ScrollView, content: View, current: () => boolean,
) {
  const viewport = panel.getNativeScrollRef();
  if (!viewport || !current()) return;
  toggle.measureLayout(content, (_x, top, _width, controlHeight) => {
    if (!current() || !(controlHeight > 0)) return;
    plot.measureLayout(content, (_x, y, _width, height) => {
      if (!current() || !(height > 0)) return;
      viewport.measureInWindow((_x, viewportTop, _width, available) => {
        if (!current() || !(available > 0)) return;
        content.measureInWindow((_x, contentTop) => {
          if (!current() || panel.getNativeScrollRef() !== viewport) return;
          const offset = viewportTop - contentTop;
          if (top >= offset + available || top + controlHeight <= offset) return;
          const target = Math.min(top - 8, y + height + 8 - available);
          if (target > offset + 1 && target > 0) panel.scrollTo({ y: target, animated: false });
        });
      });
    });
  });
}

/** The two-column grid uses the default reading order. Customized and
 * partial workspaces keep the reader's row layout at every width. */
export function fitsDefaultOverviewGrid(cards: readonly OverviewCard[], width: number): boolean {
  return width >= gridWidth && cards.length === dashboardCards.length &&
    cards.every((card, index) => card === dashboardCards[index]);
}
/** Keep the DOM in reading order while the two web columns grow independently.
 * Without measurement the CSS grid uses ordinary content-sized rows. */
export function fitOverviewCards(grid: HTMLElement) {
  if (typeof ResizeObserver === 'undefined' || !grid.querySelectorAll) return;
  const cards = Array.from(grid.querySelectorAll<HTMLElement>('[data-overview-card]'));
  if (!cards.length) return;
  function reserve(card: HTMLElement, height: number) {
    // One two-pixel track per step, including the card's trailing padding.
    card.style.setProperty('--overview-rows', String(Math.max(1, Math.ceil(height / 2))));
  }
  const heights = cards.map((card) => card.getBoundingClientRect().height);
  let frame: number | undefined;
  const pending = new Map<HTMLElement, number>();
  const observer = new ResizeObserver((entries) => {
    for (const entry of entries) {
      const card = entry.target as HTMLElement;
      pending.set(card, entry.borderBoxSize?.[0]?.blockSize ?? card.getBoundingClientRect().height);
    }
    // Changing a span can resize the enclosing scroll view. Wait until
    // the browser has finished delivering every size in this batch.
    frame ??= requestAnimationFrame(() => {
      frame = undefined;
      pending.forEach((height, card) => reserve(card, height));
      pending.clear();
    });
  });
  cards.forEach((card, index) => {
    reserve(card, heights[index]);
    observer.observe(card, { box: 'border-box' });
  });
  grid.dataset.overviewFit = 'true';
  return () => {
    observer.disconnect();
    if (frame !== undefined) cancelAnimationFrame(frame);
    pending.clear();
    delete grid.dataset.overviewFit;
    for (const card of cards) card.style.removeProperty('--overview-rows');
  };
}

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

export function isDefaultOverviewLayout({ order, hidden }: OverviewLayout) {
  return hidden.length === DEFAULT_OVERVIEW.hidden.length && hidden.every((card) => DEFAULT_OVERVIEW.hidden.includes(card)) &&
    order.length === DEFAULT_OVERVIEW.order.length && order.every((card, index) => card === DEFAULT_OVERVIEW.order[index]);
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

/** Preserve the reader's order as data loads and the viewport changes. */
export function overviewRows(cards: OverviewCard[], columns: boolean): OverviewRow[] {
  const width = (id: OverviewCard | undefined) => id === 'trend' ? 2
    : id === 'activity' || id === 'spending' || id === 'balances' ? 1 : 0;
  const rest = [...cards];
  const rows: OverviewRow[] = [];
  while (rest.length) {
    const first = [rest.shift()!];
    const second: OverviewCard[] = [];
    if (columns && rest.length) {
      const cashAndBills = first[0] === 'cash' && rest[0] === 'bills';
      if (!cashAndBills && !width(first[0]) && !width(rest[0]) && width(rest[1]) === 1) first.push(rest.shift()!);
      second.push(rest.shift()!);
      // Match adjacent summaries without moving a card out of saved order.
      const monthlyPair = first[0] === 'trend' && (
        (second[0] === 'budget' && rest[0] === 'cash') || (second[0] === 'cash' && rest[0] === 'budget')
      );
      const overviewPair = (first[0] === 'trend' && second[0] === 'activity' && (rest[0] === 'budget' || rest[0] === 'cash')) ||
        (cashAndBills && rest[0] === 'goal');
      if (monthlyPair || overviewPair || (width(first[0]) === 1 && !width(second[0]) && rest.length && !width(rest[0]))) {
        second.push(rest.shift()!);
      }
    }
    const firstWidth = width(first[0]);
    const secondWidth = width(second[0]);
    const weight = first[0] === 'cash' && second[0] === 'bills' ? 'first'
      : !second.length || firstWidth === secondWidth ? 'equal' : firstWidth > secondWidth ? 'first' : 'second';
    rows.push({ first, second, weight });
  }
  return rows;
}

/** Width is measured inside the workspace, after the navigation rail and margins. */
export function overviewRowLayout(row: OverviewRow, width: number) {
  const hasTrend = row.first.includes('trend') || row.second.includes('trend');
  const horizontal = row.second.length > 0 && (width >= wideWorkspace || (!hasTrend && width >= 660 && row.weight === 'equal'));
  const activityStack = row.second.length > 1 && row.second.includes('activity');
  const pairSummaries = !horizontal && width >= 660 && (row.first.length > 1 || (row.second.length > 1 && !activityStack));
  return { horizontal, pairSummaries };
}

export function overviewBalanceFooter(width: number, fontScale: number, longestAmount: number, actionsWidth: number) {
  const available = Math.max(0, width - 8) / Math.max(1, fontScale);
  const preferredSize = available >= 440 ? 20 : 14;
  // Give long values the full row. At accessibility sizes, allow a break
  // between thousands groups instead of scaling text back down.
  const amountWidth = Math.max(1, longestAmount) * 0.72;
  const totalsWidth = 2 * Math.max(104, Math.ceil(amountWidth * preferredSize)) + 8;
  return {
    columns: available >= totalsWidth,
    inlineActions: actionsWidth > 0 && available >= totalsWidth + actionsWidth,
    fontSize: preferredSize,
  };
}
