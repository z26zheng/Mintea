import { Text, View } from 'react-native';

import { usePushSettings } from '../../lib/nativePush';
import { Button, Card, ErrorNotice } from '../ui';

export function PushNotificationSettings({ disabled }: { disabled: boolean }) {
  const push = usePushSettings();
  if (!push) return null;
  const removing = push.status === 'removing';
  const on = push.status === 'on';
  return (
    <Card>
      <View className="gap-3 p-4">
        <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">
          Phone notifications
        </Text>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          Phone reminders follow the In app switches in Alerts for connections, budgets, family membership, and weekly review.
        </Text>
        {push.message ? <ErrorNotice message={push.message} /> : null}
        {push.status !== 'checking' ? (
          <Button
            label={removing ? 'Retry removal' : on ? 'Turn off on this device' : 'Turn on for this device'}
            variant={on || removing ? 'secondary' : 'primary'}
            className="self-start"
            loading={push.busy}
            disabled={disabled || push.busy || (!on && !removing && !push.canEnable)}
            onPress={on || removing ? push.disable : push.enable}
          />
        ) : null}
      </View>
    </Card>
  );
}
