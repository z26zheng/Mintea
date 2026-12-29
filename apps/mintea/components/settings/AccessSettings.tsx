import { View } from 'react-native';
import { useIsMutating } from '@tanstack/react-query';

import { Card } from '../ui';
import { SignInEmailSettings } from './SignInEmailSettings';
import type { SetSignInEmailDraft, SignInEmailDraft } from './settingsDrafts';
import { PasswordSettings } from './PasswordSettings';
import { OtherSessionsSettings } from './OtherSessionsSettings';
import { DeclarationSettings } from './DeclarationSettings';
import { SessionSettings } from './SessionSettings';
import { SettingsDisclosure, SettingsHeading, SettingsLinks, type SettingsPanelProps } from './SettingsLinks';
import { DeviceLockSettings } from './DeviceLockSettings';
import { PushNotificationSettings } from './PushNotificationSettings';
import { exitLinks, securityLinks, settingsTopics } from './settingsCatalog';
import { settingsNavigationBlockingMutations } from './settingsMutations';

export function AccessSettings({ topic, onTopic, targetRef, revealSession, hasDrafts, emailDraft, onEmailDraft }: SettingsPanelProps & {
  hasDrafts: boolean;
  emailDraft?: SignInEmailDraft;
  onEmailDraft: SetSignInEmailDraft;
}) {
  const busy = useIsMutating({ mutationKey: ['settings'] }) > 0;
  const exitBusy = useIsMutating(settingsNavigationBlockingMutations) > 0;
  return (
    <View className="gap-4">
      <Card className="overflow-hidden">
        <SettingsDisclosure targetRef={topic === 'session' ? targetRef : undefined} label={settingsTopics.session.label} detail={settingsTopics.session.detail}
          icon={settingsTopics.session.icon} expanded={topic === 'session'} disabled={exitBusy}
          onToggle={() => onTopic(topic === 'session' ? null : 'session')}>
          <SessionSettings hasDrafts={hasDrafts} revealSession={revealSession} />
        </SettingsDisclosure>
      </Card>
      <OtherSessionsSettings topic={topic} onTopic={onTopic} targetRef={targetRef} disabled={busy} />
      <PasswordSettings topic={topic} onTopic={onTopic} targetRef={targetRef} />
      <Card className="overflow-hidden">
        <SettingsDisclosure targetRef={topic === 'email' ? targetRef : undefined} label={settingsTopics.email.label}
          detail={emailDraft ? 'Review your unsaved address.' : settingsTopics.email.detail}
          icon={settingsTopics.email.icon} expanded={topic === 'email'} disabled={busy}
          onToggle={() => onTopic(topic === 'email' ? null : 'email')}>
          <SignInEmailSettings disabled={busy} draft={emailDraft} onDraft={onEmailDraft} />
        </SettingsDisclosure>
      </Card>
      <SettingsLinks items={securityLinks} disabled={busy} />
      <DeviceLockSettings targetRef={targetRef} topic={topic} onTopic={onTopic} />
      <PushNotificationSettings disabled={busy} />
      <View className="gap-2">
        <SettingsHeading>Account data</SettingsHeading>
        <DeclarationSettings topic={topic} onTopic={onTopic} targetRef={targetRef} disabled={busy} />
        <SettingsLinks items={exitLinks} disabled={busy} />
      </View>
    </View>
  );
}
