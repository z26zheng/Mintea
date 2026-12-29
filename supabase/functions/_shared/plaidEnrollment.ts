import { HttpError, json } from './http.ts';
import type { PlaidEnvironment } from './plaidEnvironment.ts';

const readerId = /^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/;
const pauseCode = 'PLAID_PRODUCTION_ENROLLMENT_PAUSED';
const pauseMessage = 'New live bank connections are paused. Check Bank connections before trying again, or import a statement.';
const repairPauseMessage = 'Reconnecting live banks is paused. You can review or disconnect your bank, or import a statement.';

export function permitsNewPlaidEnrollment(
  environment: PlaidEnvironment,
  ownerId: string,
  readEnv: (name: string) => string | undefined = (name) => Deno.env.get(name),
): boolean {
  if (environment === 'sandbox') return true;
  if (environment !== 'production' || readEnv('MINTEA_PLAID_PRODUCTION_ENROLLMENT') !== 'pilot') return false;
  const approvedReader = readEnv('MINTEA_PLAID_PRODUCTION_PILOT_USER_ID');
  return typeof approvedReader === 'string' && readerId.test(approvedReader) && approvedReader === ownerId;
}

export function permitsPaidPlaidEnrollment(
  environment: PlaidEnvironment,
  readEnv: (name: string) => string | undefined = (name) => Deno.env.get(name),
): boolean {
  return environment === 'production' && readEnv('MINTEA_PLAID_PAID_CONNECT_ENABLED') === 'true';
}

export class PlaidEnrollmentPaused extends HttpError {
  constructor() {
    super(503, pauseMessage);
  }
}

export function plaidEnrollmentPausedResponse(): Response {
  const response = json({ code: pauseCode, error: pauseMessage }, 503);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

export function plaidRepairPausedResponse(): Response {
  const response = json({ code: 'PLAID_PRODUCTION_REPAIR_PAUSED', error: repairPauseMessage }, 503);
  response.headers.set('Cache-Control', 'private, no-store');
  return response;
}

// Anchor the database's allowance to the instant before the claim request.
// Time spent waiting for its reply counts against the dispatch window.
export function plaidDispatchBefore(budgetMs: unknown, claimStartedAt: number): number | undefined {
  if (budgetMs === null) return undefined;
  if (typeof budgetMs !== 'number' || !Number.isSafeInteger(budgetMs) || budgetMs <= 0) return claimStartedAt;
  return claimStartedAt + budgetMs;
}
