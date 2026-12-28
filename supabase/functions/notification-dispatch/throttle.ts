import { EMAIL_RETRY_FALLBACK_SECONDS, EMAIL_RETRY_MAX_SECONDS, EmailDeliveryError } from '../_shared/email.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';
import { requestWithin } from './deadline.ts';

export function claimRetryAfterSeconds(error: { code?: string; hint?: unknown } | null | undefined): number | undefined {
  if (error?.code !== 'PT429') return undefined;
  const hint = error.hint;
  if (typeof hint !== 'string' || !/^[1-9]/.test(hint) || /\D/.test(hint)) return EMAIL_RETRY_FALLBACK_SECONDS;
  return Math.min(Number(hint), EMAIL_RETRY_MAX_SECONDS);
}

export function providerRetryAfterSeconds(error: unknown): number | undefined {
  if (!(error instanceof EmailDeliveryError) || error.status !== 429) return undefined;
  return error.retryAfterSeconds ?? EMAIL_RETRY_FALLBACK_SECONDS;
}

export async function pauseProvider(admin: SupabaseClient, seconds: number, timeoutMs?: number): Promise<boolean> {
  const result = await requestWithin(() => admin.rpc('pause_notification_email_provider', {
    p_seconds: seconds,
  }), timeoutMs);
  return !result?.error && result?.data === true;
}
