import { notificationDeliveryReference, prepareEmail, type EmailConfig } from '../_shared/email.ts';
import { emailOrigin } from '../_shared/emailOrigin.ts';
import { accessNoticeEmail, type AccessNoticeKind } from '../_shared/emailTemplates.ts';
import type { SupabaseClient } from '../_shared/supabase.ts';

const PAGE_SIZE = 5;
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
const isUuid = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

type AccessNotice = {
  id: string;
  recipient_id: string;
  household_id: string;
  kind: AccessNoticeKind;
  attempts: number;
};

function isAccessNotice(row: unknown): row is AccessNotice {
  if (!row || typeof row !== 'object') return false;
  const notice = row as Partial<AccessNotice>;
  return isUuid(notice.id) && isUuid(notice.recipient_id) && isUuid(notice.household_id)
    && (notice.kind === 'role' || notice.kind === 'shared-reader')
    && typeof notice.attempts === 'number' && Number.isInteger(notice.attempts)
    && notice.attempts >= 0 && notice.attempts < 5;
}

async function confirmedEmail(admin: SupabaseClient, recipient: string) {
  const lookup = await admin.auth.admin.getUserById(recipient).catch(() => null);
  const user = lookup?.data?.user;
  if (lookup?.error || user?.id !== recipient || !user.email_confirmed_at || user.is_anonymous
    || user.deleted_at || (user.banned_until && !(Date.parse(user.banned_until) <= Date.now()))) return null;
  const email = user.email?.trim().toLowerCase();
  return email && email.length <= 254 && /^[^@\s]+@[^@\s]+$/.test(email) ? email : null;
}

export async function dispatchAccessNotices(
  admin: SupabaseClient,
  config: EmailConfig,
  { env = (name) => Deno.env.get(name), fetcher }: {
    env?: (name: string) => string | undefined;
    fetcher?: typeof fetch;
  } = {},
) {
  if (config.deliveryMode !== 'send') throw new Error('Access email dispatch is paused');
  const appUrl = emailOrigin(env('MINTEA_APP_URL'));
  const { data: page, error } = await admin.rpc('access_notice_page');
  if (error || !Array.isArray(page) || page.length > PAGE_SIZE || !page.every(isAccessNotice)
    || new Set(page.map(({ id }) => id.toLowerCase())).size !== page.length) {
    throw new Error('Could not load pending access notices');
  }

  const result = { attempted: 0, sent: 0, skipped: 0, held: 0, failed: 0, uncertain: 0 };
  for (const notice of page) {
    const email = await confirmedEmail(admin, notice.recipient_id);
    const prepared = email ? await prepareEmail({
      ...accessNoticeEmail(appUrl, notice.kind),
      to: email,
      idempotencyKey: 'access/' + notice.id,
      deliveryReference: await notificationDeliveryReference(notice.id, 1),
    }, { config, fetcher }) : null;
    const attempt = { p_id: notice.id, p_recipient_id: notice.recipient_id, p_attempt: notice.attempts + 1 };
    const { data: decision, error: claimError } = await admin.rpc('begin_access_notice_handoff', {
      ...attempt,
      p_household_id: notice.household_id,
      p_kind: notice.kind,
      p_email: email,
      p_payload_digest: prepared?.payloadDigest ?? null,
    });
    if (claimError) throw new Error('Could not authorize access notice');
    const status: unknown = decision;
    if (status === 'skipped' || status === 'held' || status === 'failed') {
      result[status]++;
      continue;
    }
    if (status !== 'ready' || !prepared?.payloadDigest) throw new Error('Unrecognized access notice decision');

    result.attempted++;
    let providerId: string | null;
    try {
      const { id } = await prepared.send();
      if (!isUuid(id)) throw new Error('Invalid access notice receipt');
      providerId = id;
    } catch {
      providerId = null;
    }

    // An uncertain receipt write must never trigger a second send or a
    // failure write. A later claim can enforce the original handoff policy.
    try {
      const { data: saved, error: finishError } = await admin.rpc('finish_access_notice_handoff', {
        ...attempt, p_provider_id: providerId,
      });
      if (finishError || saved !== true) {
        result.uncertain++;
      } else if (providerId) {
        result.sent++;
      } else {
        result.failed++;
      }
    } catch {
      result.uncertain++;
    }
  }
  return result;
}
