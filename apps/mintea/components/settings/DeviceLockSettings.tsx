import { Platform, Text } from 'react-native';

import { useDeviceLock } from '../../lib/deviceLock';
import { Button, Card, ErrorNotice } from '../ui';
import { LockMinteaButton } from './LockMinteaButton';
import { SettingsDisclosure, type SettingsPanelProps } from './SettingsLinks';
import { settingsTopics } from './settingsCatalog';

export function DeviceLockSettings({ topic, onTopic, targetRef }: SettingsPanelProps) {
  const lock = useDeviceLock();
  if (!lock) return null;
  const enabled = lock.preference === 'on';
  const busy = Boolean(lock.busy);
  const retryPrivacy = !lock.privacyReady && lock.preference === 'off';

  return (
    <Card className="overflow-hidden">
      <SettingsDisclosure targetRef={topic === 'device' ? targetRef : undefined} label={settingsTopics.device.label} icon={settingsTopics.device.icon}
        detail={lock.preference === 'loading' ? 'Checking this device…' : enabled ? 'On for this device' : 'Off for this device'}
        expanded={topic === 'device'} disabled={busy} onToggle={() => onTopic(topic === 'device' ? null : 'device')}>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          Ask for your device biometrics or passcode when you open Mintea or return after it goes to the background.
          This setting applies to your Mintea account on this device.
        </Text>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {Platform.OS === 'ios' ? 'Mintea hides its app switcher preview even when device lock is off.'
            : Number(Platform.Version) >= 33
              ? 'Mintea hides its preview in Recents. Turning on device lock also blocks screenshots and screen recording.'
              : 'When device lock is on, Android blocks screenshots and screen recording and hides the preview in Recents.'}
        </Text>
        {lock.error ? <ErrorNotice message={lock.error} /> : null}
        {lock.canAuthenticate === false ? (
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            Set up a device passcode or supported biometric in system settings before turning this on.
          </Text>
        ) : null}
        {retryPrivacy || lock.canAuthenticate === false ? (
          <Button label="Check this device again" variant="secondary" disabled={busy}
            className="self-start" onPress={() => { void lock.retry(); }} />
        ) : null}
        <LockMinteaButton className="self-start" />
        <Button label={enabled ? 'Turn off device lock' : 'Turn on device lock'} variant="secondary"
          disabled={lock.preference === 'loading' || lock.canAuthenticate === false || retryPrivacy || lock.appState !== 'active'}
          loading={busy} className="self-start" onPress={() => { void lock.action(enabled ? 'disable' : 'enable'); }} />
      </SettingsDisclosure>
    </Card>
  );
}
