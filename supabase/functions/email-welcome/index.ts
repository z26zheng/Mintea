import { requireCaller } from '../_shared/supabase.ts';
import { createWelcomeEmailHandler } from './handler.ts';

Deno.serve(createWelcomeEmailHandler({
  env: (name) => Deno.env.get(name),
  async authenticate(request) {
    const { admin, userId } = await requireCaller(request);
    return {
      userId,
      async loadRecipient() {
        const { data, error } = await admin.auth.admin.getUserById(userId);
        if (error || !data.user) throw new Error('Could not load the account email address');
        return data.user;
      },
      async isSuppressed(email) {
        const { data, error } = await admin.rpc('welcome_email_is_suppressed', { p_user_id: userId, p_email: email });
        if (error) throw new Error('Could not check email eligibility');
        return data !== false;
      },
    };
  },
}));
