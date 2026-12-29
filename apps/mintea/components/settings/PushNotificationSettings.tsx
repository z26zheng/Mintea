import { Text, View } from 'react-native';

import { usePushSettings } from '../../lib/nativePush';
import { Button, Card, ErrorNotice } from '../ui';

export function PushNotificationSettings({ disabled }: { disabled: boolean }) {
  const push = usePushSettings();
  if (!push) return null;
  const removing = push.status === 'removing';
  const on = push.status === 'on';
  const blocked = Boolean(push.openDeviceSettings);
  const unavailable = push.status === 'permission-unavailable';
  const unsupported = push.status === 'unsupported';
  const action = on || removing ? push.disable : push.enable;
  return (
    <Card>
      <View className="gap-3 p-4">
        <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
          Phone notifications
        </Text>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {push.held ? 'Phone notifications are paused. You can still check Alerts in Mintea.'
            : unsupported ? 'Phone notifications aren’t available in this build. You can still check Alerts in Mintea.'
            : 'Phone reminders follow the In app switches in Alerts for connections, budgets, family membership, and weekly review.'}
        </Text>
        {push.message ? <ErrorNotice message={push.message} /> : null}
        {blocked ? <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {removing ? 'Allow Mintea notifications in device settings. Finish removing the previous registration before turning them on again.'
            : on ? 'This device is registered, but notifications are blocked. Allow Mintea notifications in device settings or turn off reminders here.'
              : 'Allow Mintea notifications in device settings, then return and choose Turn on for this device.'}
        </Text> : null}
        {unavailable || push.retryPermission ? (
          <ErrorNotice message="Could not check notification access." onRetry={disabled || push.busy ? undefined : push.retryPermission} />
        ) : null}
        {push.openDeviceSettings ? (
          <Button label="Open device settings" variant="secondary" className="self-start"
            disabled={disabled} onPress={push.openDeviceSettings} />
        ) : null}
        {(!blocked || removing || on) && !unavailable && push.status !== 'checking' && !unsupported ? (
          <Button
            label={removing ? 'Retry removal' : on ? 'Turn off on this device' : 'Turn on for this device'}
            variant={on || removing ? 'secondary' : 'primary'}
            className="self-start"
            loading={push.busy}
            disabled={disabled || push.busy || (!on && !removing && !push.canEnable)}
            onPress={action}
          />
        ) : null}
      </View>
    </Card>
  );
}
