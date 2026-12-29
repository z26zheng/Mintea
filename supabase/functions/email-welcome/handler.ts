import { emailConfigFromEnv, parseEmailDeliveryMode, sendEmail } from '../_shared/email.ts';
import { welcomeEmail } from '../_shared/emailTemplates.ts';
import { handler, HttpError, json } from '../_shared/http.ts';

type WelcomeCaller = {
  userId: string;
  loadRecipient: () => Promise<{ email?: string; email_confirmed_at?: string }>;
  isSuppressed: (email: string) => Promise<boolean>;
};

async function welcomeIdempotencyKey(userId: string, secret: string | undefined): Promise<string> {
  if (!secret || !/^[a-f0-9]{64}$/i.test(secret)) throw new HttpError(503, 'Welcome email is unavailable');
  const bytes = Uint8Array.from({ length: 32 }, (_, index) => parseInt(secret.slice(index * 2, index * 2 + 2), 16));
  const context = new TextEncoder().encode(`mintea:welcome-email:v1:${userId}`);
  try {
    const key = await crypto.subtle.importKey('raw', bytes, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
    const signature = await crypto.subtle.sign('HMAC', key, context);
    const opaqueId = Array.from(new Uint8Array(signature), (byte) => byte.toString(16).padStart(2, '0')).join('');
    return `welcome/v1/${opaqueId}`;
  } finally {
    bytes.fill(0);
  }
}

/** Sends the welcome message only to the authenticated caller's own address. */
export function createWelcomeEmailHandler({ authenticate, env, fetcher, allowFixtureSend = false }: {
  authenticate: (req: Request) => Promise<WelcomeCaller>;
  env: (name: string) => string | undefined;
  fetcher?: typeof fetch;
  allowFixtureSend?: boolean;
}) {
  return handler(async (req) => {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST to request a welcome email');
    const caller = await authenticate(req);
    const mode = parseEmailDeliveryMode(env('EMAIL_DELIVERY_MODE'));
    // Direct onboarding mail has no reviewed opt-in or withdrawal scope.
    // The real entry point cannot send even if a legacy flag survives.
    if (mode === 'send' && (!allowFixtureSend || !fetcher || env('MINTEA_WELCOME_EMAIL_ENABLED') !== 'true')) {
      return json({ delivered: false, status: 'paused' }, 503);
    }
    const delivery = mode === 'send' ? {
      idempotencyKey: await welcomeIdempotencyKey(caller.userId, env('MINTEA_WELCOME_EMAIL_IDEMPOTENCY_SECRET')),
      config: emailConfigFromEnv(env, mode),
      content: welcomeEmail(env('MINTEA_APP_URL')),
    } : null;

    const recipient = await caller.loadRecipient();
    const email = recipient.email?.trim().toLowerCase();
    if (!email || (delivery && !recipient.email_confirmed_at)) {
      return json({ delivered: false, status: 'suppressed' });
    }
    if (await caller.isSuppressed(email)) return json({ delivered: false, status: 'suppressed' });

    if (!delivery) {
      console.info('[email:log-only]');
      return json({ delivered: false, status: 'log-only' });
    }

    try {
      await sendEmail({
        to: email,
        subject: delivery.content.subject,
        html: delivery.content.html,
        text: delivery.content.text,
        idempotencyKey: delivery.idempotencyKey,
      }, { config: delivery.config, fetcher });
    } catch {
      throw new HttpError(502, 'Welcome email handoff could not be confirmed');
    }

    return json({ delivered: true, status: 'accepted' });
  });
}
