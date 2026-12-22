import { useRef } from 'react';
import { Platform, Text, View } from 'react-native';
import { onlineManager, useIsMutating, useMutation } from '@tanstack/react-query';

import { useAuth } from '../../lib/auth';
import { validateAuthEmail } from '../../lib/authFlow';
import { useEmailCooldown } from '../auth/useEmailCooldown';
import { Button, Card, ErrorNotice } from '../ui';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

export function PasswordSettings({ topic, onTopic, targetRef }: SettingsPanelProps) {
  const { session, requestPasswordReset } = useAuth();
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const sending = useRef(false);
  const cooldown = useEmailCooldown();
  const user = session?.user;
  const email = user?.email?.trim() ?? '';
  const metadata = user?.app_metadata;
  const methods = new Set([
    ...(Array.isArray(metadata?.providers) ? metadata.providers : []),
    ...(user?.identities ?? []).map(({ provider }) => provider),
    ...(metadata?.provider ? [metadata.provider] : []),
  ]);
  const google = methods.has('google');
  const apple = methods.has('apple');
  const password = methods.has('email');
  const canReset = (password || methods.size === 0) && !validateAuthEmail(email);
  const reset = useMutation({
    mutationKey: ['settings'],
    networkMode: 'always',
    retry: false,
    gcTime: 0,
    meta: { shareChanges: false },
    mutationFn: async () => {
      if (!canReset || !onlineManager.isOnline()) throw new Error('Unavailable');
      // No user-supplied recipient, query parameter or mutation payload.
      await requestPasswordReset(email);
    },
    onSuccess: cooldown.start,
    onSettled: () => { sending.current = false; },
  });
  function send() {
    if (busy || sending.current || !canReset || !cooldown.canResend()) return;
    sending.current = true;
    reset.mutate();
  }

  const expanded = topic === 'password';
  const detail = [password && 'Email and password', google && 'Google', apple && 'Apple']
    .filter(Boolean).join(' · ') || settingsTopics.password.detail;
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
                Manage your Google password in your Google Account.{canReset ? ' A Mintea password reset won’t change it.' : ''}
              </Text>
            ) : null}
            {apple ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                Manage your Apple password in your Apple Account.{canReset ? ' A Mintea password reset won’t change it.' : ''}
              </Text>
            ) : null}
            {canReset ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                To change your Mintea password, request a reset link. Open the newest link {Platform.OS === 'web' ? 'in this browser' : 'on this device'}.
                {' '}Keep your authenticator handy if you use two-factor sign-in.
              </Text>
            ) : !google && !apple ? (
              <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
                Use your sign-in provider to manage your password. If you use email, choose Forgot your password? on the sign-in screen.
              </Text>
            ) : null}
            {reset.isSuccess ? (
              <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm font-medium leading-5 text-mint-800 dark:text-mint-300">
                Check your inbox and spam folder. Your password stays the same until you save a new one.
              </Text>
            ) : reset.isError ? (
              <ErrorNotice message={onlineManager.isOnline()
                ? 'Couldn’t send a reset link. Wait a minute and try again.'
                : 'Connect to the internet to request a reset link.'} />
            ) : null}
            <View className="flex-row flex-wrap justify-end gap-2">
              <Button label={reset.isSuccess || !canReset ? 'Done' : 'Cancel'} variant="ghost" disabled={busy} onPress={close} />
              {canReset ? (
                <Button label={cooldown.seconds ? `Resend in ${cooldown.seconds}s` : reset.isSuccess ? 'Resend reset link' : 'Send reset link'}
                  disabled={Boolean(cooldown.seconds) || (busy && !reset.isPending)} loading={reset.isPending} onPress={send} />
              ) : null}
            </View>
          </>
        )}
      </SettingsDisclosure>
    </Card>
  );
}
