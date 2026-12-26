import { isValidIsoDate } from './dates';

const scopes = ['activity', 'review', 'assigned', 'hidden'] as const;
const directions = ['all', 'income', 'expense'] as const;
const periods = ['all', '1M', '3M', '6M', 'YTD', '1Y'] as const;
const idPattern = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const controlPattern = /[\u0000-\u001f\u007f-\u009f]/u;

export const ACTIVITY_SAVED_SEARCH_LIMIT = 20;
export const ACTIVITY_SEARCH_FIELDS = ['accountIds', 'categoryIds', 'merchantIds', 'tagIds'] as const;
export type ActivitySearchIdField = typeof ACTIVITY_SEARCH_FIELDS[number];

export type ActivitySearchSettings = Record<ActivitySearchIdField, string[]> & {
  query: string;
  scope: typeof scopes[number];
  direction: typeof directions[number];
  period: typeof periods[number];
  attributedToMe: boolean;
  startDate: string | null;
  endDate: string | null;
  minCents: number | null;
  maxCents: number | null;
  currency?: string;
};

export function validActivitySearchText(value: unknown): value is string {
  return typeof value === 'string' && [...value].length <= 160 && !controlPattern.test(value);
}

export function isValidActivityDate(value: string): boolean {
  // JavaScript's ISO parser accepts a year zero, but PostgreSQL date does not.
  return value >= '0001-01-01' && isValidIsoDate(value);
}

function choice<T extends string>(value: unknown, options: readonly T[]): value is T {
  return typeof value === 'string' && (options as readonly string[]).includes(value);
}

function ids(value: unknown): value is string[] {
  return Array.isArray(value) && value.length <= 50 && value.every((id) => typeof id === 'string' && idPattern.test(id));
}

function cents(value: unknown): value is number | null {
  return value === null || (typeof value === 'number' && Number.isSafeInteger(value) && value >= 0);
}

export function isActivityCurrency(value: unknown): value is string {
  return typeof value === 'string' && /^[A-Z]{3}$/.test(value);
}

/** Only these fields make up a definition. A malformed definition is never applied partially. */
export function readActivitySearchSettings(value: unknown): ActivitySearchSettings | null {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return null;
  const hasCurrency = Object.hasOwn(value, 'currency');
  if (Object.keys(value).length !== (hasCurrency ? 14 : 13)) return null;
  const { query, scope, direction, period, attributedToMe, accountIds, categoryIds, merchantIds, tagIds,
    startDate, endDate, minCents, maxCents, currency } = value as Record<string, unknown>;
  if (!validActivitySearchText(query) || !choice(scope, scopes) || !choice(direction, directions) || !choice(period, periods)
    || typeof attributedToMe !== 'boolean' || (scope === 'hidden' && attributedToMe)
    || !ids(accountIds) || !ids(categoryIds) || !ids(merchantIds) || !ids(tagIds)
    || !cents(minCents) || !cents(maxCents) || (minCents !== null && maxCents !== null && minCents > maxCents)
    || (hasCurrency && currency !== null && !isActivityCurrency(currency))) return null;
  if (startDate !== null || endDate !== null) {
    if (period !== 'all' || typeof startDate !== 'string' || typeof endDate !== 'string'
      || !isValidActivityDate(startDate) || !isValidActivityDate(endDate) || startDate > endDate) return null;
  }
  return {
    query: query.trim(), scope, direction, period, attributedToMe, startDate, endDate, minCents, maxCents,
    ...(isActivityCurrency(currency) ? { currency } : {}),
    accountIds: [...new Set(accountIds)].sort(), categoryIds: [...new Set(categoryIds)].sort(),
    merchantIds: [...new Set(merchantIds)].sort(), tagIds: [...new Set(tagIds)].sort(),
  };
}

export type OpenActivitySearch = { id: string; revision: string };
export type SavedActivitySearch = OpenActivitySearch & { name: string; settings: ActivitySearchSettings | null; queryText: string | null };
