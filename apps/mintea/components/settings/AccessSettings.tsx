import { View } from 'react-native';
import { useIsMutating } from '@tanstack/react-query';

import { Card } from '../ui';
import { PasswordSettings } from './PasswordSettings';
import { SessionSettings } from './SessionSettings';
import { SettingsDisclosure, SettingsHeading, SettingsLinks, type SettingsPanelProps } from './SettingsLinks';
import { DeviceLockSettings } from './DeviceLockSettings';
import { PushNotificationSettings } from './PushNotificationSettings';
import { exitLinks, securityLinks, settingsTopics } from './settingsCatalog';

export function AccessSettings({ topic, onTopic, targetRef, revealSession, hasDrafts }: SettingsPanelProps & { hasDrafts: boolean }) {
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  return (
    <View className="gap-4">
      <Card className="overflow-hidden">
        <SettingsDisclosure targetRef={topic === 'session' ? targetRef : undefined} label={settingsTopics.session.label} detail={settingsTopics.session.detail}
          icon={settingsTopics.session.icon} expanded={topic === 'session'} disabled={busy}
          onToggle={() => onTopic(topic === 'session' ? null : 'session')}>
          <SessionSettings hasDrafts={hasDrafts} revealSession={revealSession} />
        </SettingsDisclosure>
      </Card>
      <PasswordSettings topic={topic} onTopic={onTopic} targetRef={targetRef} />
      <SettingsLinks items={securityLinks} disabled={busy} />
      <DeviceLockSettings targetRef={targetRef} topic={topic} onTopic={onTopic} />
      <PushNotificationSettings disabled={busy} />
      <View className="gap-2">
        <SettingsHeading>Account data</SettingsHeading>
        <SettingsLinks items={exitLinks} disabled={busy} />
      </View>
    </View>
  );
}
