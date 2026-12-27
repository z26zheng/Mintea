import type { QueryClient } from '@tanstack/react-query';

// A dropped reply can hide a committed entry. Re-read the same figures as
// a successful save without blocking dismissal, retry or receipt attachment.
const affected = [
  ['transactions'], ['budget', 'spending'], ['budget', 'history'], ['reports'],
  ['financial-chart'], ['tags'], ['notifications'], ['family', 'shared-activity'],
  ['transaction-rules', 'preview'],
] as const;

export function refreshRecordedActivity(queries: QueryClient) {
  for (const queryKey of affected) void queries.invalidateQueries({ queryKey });
}
