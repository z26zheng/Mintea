import { handler, HttpError, json } from '../_shared/http.ts';
import { sendEmail } from '../_shared/email.ts';
import { welcomeEmail } from '../_shared/emailTemplates.ts';
import { requireCaller } from '../_shared/supabase.ts';

/**
 * Sends the signed-in user Mintea's welcome message.
 *
 * The recipient is always loaded from Supabase Auth rather than accepted from
 * the request, so this endpoint cannot become a general-purpose email relay.
 */
Deno.serve(
  handler(async (req) => {
    if (req.method !== 'POST') throw new HttpError(405, 'Use POST to request a welcome email');
    const caller = await requireCaller(req);
    const { data, error } = await caller.admin.auth.admin.getUserById(
      caller.userId,
    );

    if (error || !data.user?.email) {
      throw new Error('Could not load the account email address');
    }

    const email = data.user.email.trim().toLowerCase();
    const suppression = await caller.admin.rpc('welcome_email_is_suppressed', { p_user_id: caller.userId, p_email: email });
    if (suppression.error) throw new Error('Could not check email eligibility');
    if (suppression.data !== false) return json({ delivered: false, status: 'suppressed' });

    const content = welcomeEmail(Deno.env.get('MINTEA_APP_URL'));
    const delivery = await sendEmail({
      to: email,
      subject: 'Welcome to Mintea',
      html: content.html,
      text: content.text,
      idempotencyKey: `welcome/${caller.userId}/v1`,
    });

    const simulated = delivery.id === 'log-only';
    return json({ delivered: !simulated, status: simulated ? 'log-only' : 'accepted' });
  }),
);
