import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Text, View } from 'react-native';
import { useRouter } from 'expo-router';
import { useIsMutating, useMutation, useQueryClient } from '@tanstack/react-query';

import { useAuth } from '../../lib/auth';
import { Button, Card, ErrorNotice } from '../ui';
import { SettingsDisclosure, SettingsHeading, SettingsLinks, type SettingsPanelProps } from './SettingsLinks';
import { DeviceLockSettings } from './DeviceLockSettings';
import { PushNotificationSettings } from './PushNotificationSettings';
import { exitLinks, securityLinks, settingsTopics } from './settingsCatalog';

type SessionAction = 'switch-account' | 'signed-out';

function SessionSettings({ hasDrafts }: { hasDrafts: boolean }) {
  const { session, signOut } = useAuth();
  const router = useRouter();
  const queries = useQueryClient();
  const [action, setAction] = useState<SessionAction | null>(null);
  const signOutButton = useRef<View>(null);
  const switchButton = useRef<View>(null);
  const confirmation = useRef<Text>(null);
  const previous = useRef<SessionAction | null>(null);
  useEffect(() => {
    const last = previous.current;
    previous.current = action;
    if (!action && !last) return;
    const target = action ? confirmation.current : last === 'switch-account' ? switchButton.current : signOutButton.current;
    if (!target) return;
    if (Platform.OS === 'web') target.focus();
    else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [action]);
  const leave = useMutation({
    mutationKey: ['settings'],
    mutationFn: async (status: SessionAction) => {
      await signOut();
      queries.clear();
      router.replace({ pathname: '/(auth)/sign-in', params: { status } });
    },
  });

  function cancel() {
    if (leave.isPending) return;
    leave.reset();
    setAction(null);
  }
  const escape = Platform.OS === 'web' && action ? {
    onKeyDown: (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || event.isComposing || event.defaultPrevented) return;
      event.preventDefault();
      event.stopPropagation();
      cancel();
    },
  } : {};

  return (
    <View className="gap-3" {...escape}>
      {action ? (
        <Text ref={confirmation} tabIndex={-1} accessibilityRole="header" aria-level={3} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
          {action === 'switch-account' ? 'Switch accounts?' : 'Sign out of Mintea?'}
        </Text>
      ) : null}
      <Text selectable className="text-sm leading-5 text-ink-600 dark:text-ink-300">{session?.user.email}</Text>
      {leave.isError ? <ErrorNotice message="Couldn’t sign out. Please try again." /> : null}
      {action ? (
        <>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            Your accounts and bank connections stay in Mintea. Other devices stay signed in.
            {hasDrafts ? ' Unsaved settings drafts and scenarios on this device will close.' : ' Unsaved scenarios on this device will close.'}
          </Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Cancel" variant="secondary" disabled={leave.isPending} onPress={cancel} />
            <Button label={action === 'switch-account' ? 'Switch account' : 'Sign out'} loading={leave.isPending}
              onPress={() => leave.mutate(action)} />
          </View>
        </>
      ) : (
        <View className="flex-row flex-wrap gap-2">
          <Button ref={switchButton} label="Switch account" variant="secondary" onPress={() => setAction('switch-account')} />
          <Button ref={signOutButton} label="Sign out" variant="secondary" onPress={() => setAction('signed-out')} />
        </View>
      )}
    </View>
  );
}

export function AccessSettings({ topic, onTopic, targetRef, hasDrafts }: SettingsPanelProps & { hasDrafts: boolean }) {
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  return (
    <View className="gap-4">
      <SettingsLinks items={securityLinks} disabled={busy} />
      <DeviceLockSettings targetRef={targetRef} topic={topic} onTopic={onTopic} />
      <PushNotificationSettings disabled={busy} />
      <Card className="overflow-hidden">
        <SettingsDisclosure targetRef={topic === 'session' ? targetRef : undefined} label={settingsTopics.session.label} detail={settingsTopics.session.detail}
          icon={settingsTopics.session.icon} expanded={topic === 'session'} disabled={busy}
          onToggle={() => onTopic(topic === 'session' ? null : 'session')}>
          <SessionSettings hasDrafts={hasDrafts} />
        </SettingsDisclosure>
      </Card>
      <View className="gap-2">
        <SettingsHeading>Account data</SettingsHeading>
        <SettingsLinks items={exitLinks} disabled={busy} />
      </View>
    </View>
  );
}
