import { useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { onlineManager, useIsMutating, useMutation } from '@tanstack/react-query';

import { AuthActionError, EMAIL_REQUEST_THROTTLED, useAuth } from '../../lib/auth';
import { validateAuthEmail } from '../../lib/authFlow';
import { useEmailCooldown } from '../auth/useEmailCooldown';
import { Button, Card, ErrorNotice } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';
import { settingsAuthMailKey } from './settingsMutations';

// Only a successful request can restore the inbox prompt for this sign-in address.
type ResetReceipt = { address: string; deadline?: number };
const sentReceipts = new WeakMap<object, ResetReceipt>();

export function PasswordSettings(props: SettingsPanelProps) {
  const { session, sessionScope } = useAuth();
  const email = session?.user.email?.trim() ?? '';
  const address = email.toLowerCase();
  const [panel, setPanel] = useState(() => ({ scope: sessionScope, address, revision: 0 }));
  if (panel.scope !== sessionScope || panel.address !== address) {
    setPanel({ scope: sessionScope, address, revision: panel.revision + 1 });
    return null;
  }
  return <PasswordSettingsPanel key={panel.revision} {...props} email={email} />;
}

function PasswordSettingsPanel({ topic, onTopic, targetRef, email }: SettingsPanelProps & { email: string }) {
  const { session, sessionScope, requestPasswordReset } = useAuth();
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const sending = useRef(false);
  const [receipt] = useState(() => {
    const address = email.toLowerCase();
    const saved = sentReceipts.get(sessionScope);
    if (saved?.address === address) return saved;
    const next: ResetReceipt = { address };
    sentReceipts.set(sessionScope, next);
    return next;
  });
  const lastDeadline = receipt.deadline;
  const cooldown = useEmailCooldown(lastDeadline, 'password-reset');
  const user = session?.user;
  const metadata = user?.app_metadata;
  const methods = new Set([
    ...(Array.isArray(metadata?.providers) ? metadata.providers : []),
    ...(user?.identities ?? []).map(({ provider }) => provider),
    ...(metadata?.provider ? [metadata.provider] : []),
  ]);
  const google = methods.has('google');
  const apple = methods.has('apple');
  const password = methods.has('email');
  // Setting a password on a verified Google login does not add an 'email'
  // identity in GoTrue. Never infer that a password has already been set.
  const googleEmail = google && !apple && !password && Boolean(user?.email_confirmed_at) && !user?.new_email;
  const canReset = (password || googleEmail || methods.size === 0) && !validateAuthEmail(email);
  const reset = useMutation({
    mutationKey: settingsAuthMailKey,
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    meta: { shareChanges: false },
    mutationFn: async () => {
      if (!onlineManager.isOnline()) throw new AuthActionError('Connect to the internet to request a reset link.');
      // No user-supplied recipient, query parameter or mutation payload.
      await requestPasswordReset(email);
    },
    onSuccess: () => { receipt.deadline = cooldown.start(); },
    onError: (error) => {
      delete receipt.deadline;
      cooldown.applyThrottle(error);
    },
    onSettled: () => { sending.current = false; },
  });
  function send() {
    if (busy || sending.current || !canReset || !cooldown.canResend()) return;
    sending.current = true;
    reset.mutate();
  }

  const expanded = topic === 'password';
  const detail = canReset ? (googleEmail ? 'Set or reset a Mintea password.' : 'Change your Mintea password by email.')
    : [google && 'Google', apple && 'Apple'].filter(Boolean).join(' · ') || 'Review your sign-in method.';
  const sent = canReset && lastDeadline !== undefined;
  return (
    <Card className="overflow-hidden">
      <SettingsDisclosure targetRef={expanded ? targetRef : undefined} label={settingsTopics.password.label}
        detail={detail} icon={settingsTopics.password.icon} expanded={expanded} disabled={busy}
        onToggle={() => onTopic(expanded ? null : 'password')}>
        {(close) => (
          <>
            {email ? <Text selectable className="text-base font-medium text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{email}</Text> : null}
            {google ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                Manage your Google password in your Google Account.
              </Text>
            ) : null}
            {apple ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                Manage your Apple password in your Apple Account.
              </Text>
            ) : null}
            {canReset ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                {googleEmail
                  ? 'Use the same account on a phone that only offers email sign-in. The link lets you set or reset a separate Mintea password.'
                  : 'We’ll email a link to change your Mintea password.'}
                {' '}Stay signed in and open the newest link {Platform.OS === 'web'
                  ? 'in this browser' : 'in Mintea on this device'}.
                {' '}Have your authenticator ready if you use two-factor sign-in.
              </Text>
            ) : !google && !apple ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                Use your sign-in provider to manage your password. If you use email, choose Forgot your password? on the sign-in screen.
              </Text>
            ) : null}
            {reset.isError ? (
              <ErrorNotice message={reset.error instanceof AuthActionError ? reset.error.message
                : 'Couldn’t send a reset link. Check for a new message in your inbox or spam before trying again.'} />
            ) : canReset && cooldown.throttled ? (
              <ErrorNotice message={EMAIL_REQUEST_THROTTLED} />
            ) : sent && !reset.isPending ? (
              <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-medium leading-5 text-mint-800 dark:text-mint-300">
                Reset link requested. Check your inbox and spam folder.
              </Text>
            ) : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              <Button label={sent || !canReset ? 'Done' : 'Cancel'} variant="ghost" disabled={busy} onPress={close} />
              {canReset ? (
                <Button label={cooldown.seconds ? `Resend in ${cooldown.seconds}s` : sent ? 'Resend reset link' : 'Email me a reset link'}
                  accessibilityLabel={cooldown.seconds ? `Resend reset link in ${cooldown.seconds} seconds` : undefined}
                  disabled={Boolean(cooldown.seconds) || (busy && !reset.isPending)} loading={reset.isPending} onPress={send} />
              ) : null}
            </View>
          </>
        )}
      </SettingsDisclosure>
    </Card>
  );
}
