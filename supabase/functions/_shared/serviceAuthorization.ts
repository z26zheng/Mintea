import { timingSafeEqual } from 'node:crypto';

const encoder = new TextEncoder();

function matches(provided: string | null, expected: string): boolean {
  if (!provided) return false;
  const actual = encoder.encode(provided);
  const required = encoder.encode(expected);
  return actual.length === required.length && timingSafeEqual(actual, required);
}

/** Scheduled service operations require independent server credentials. */
export function hasSeparateServiceAuthorization(
  headers: Headers, serviceKey: string | undefined, secretHeader: string, secret: string | undefined,
): boolean {
  if (!serviceKey || !secret || serviceKey === secret) return false;
  return matches(headers.get('Authorization'), `Bearer ${serviceKey}`) && matches(headers.get(secretHeader), secret);
}
