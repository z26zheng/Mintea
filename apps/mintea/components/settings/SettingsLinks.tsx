import { Fragment, useCallback, useId, useImperativeHandle, useRef, type ComponentProps, type ReactNode, type Ref } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { Link, useIsFocused } from 'expo-router';
import { useQuery } from '@tanstack/react-query';

import { useAuth } from '../../lib/auth';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';
import { useEvidenceFocus } from '../../lib/useEvidenceFocus';
import { Card, DecorativeIcon, Divider } from '../ui';
import { dataLinks, organizeLinks, type SettingsDestination, type SettingsTopic } from './settingsCatalog';

export type SettingsPanelProps = {
  topic: SettingsTopic | null;
  targetRef?: Ref<View>;
  revealSession?: (node: View) => void;
  onTopic: (topic: SettingsTopic | null) => void;
};

type RowContent = {
  label: string;
  detail: string;
  icon: ComponentProps<typeof DecorativeIcon>['name'];
};

export function SettingsRow({ label, detail, icon, disabled, expanded, disclosureId, kind, highlighted, ...props }: RowContent & ComponentProps<typeof Pressable> & {
  expanded?: boolean;
  disclosureId?: string;
  kind?: 'link' | 'button';
  highlighted?: boolean;
}) {
  const { colors } = useTheme();
  const emphasized = highlighted || expanded;
  return (
    <Pressable {...props} accessibilityRole={kind ?? 'button'} accessibilityLabel={label} accessibilityHint={detail}
      {...(highlighted === undefined ? {} : { role: 'option', 'aria-selected': highlighted, tabIndex: -1 } as const)}
      accessibilityState={{ expanded, disabled: Boolean(disabled) }} aria-expanded={expanded} aria-controls={disclosureId} disabled={disabled}
      className={`min-h-[60px] flex-row items-center gap-3 px-3.5 py-2.5 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 dark:active:bg-ink-700 web:motion-safe:transition-colors web:motion-safe:duration-150 sm:px-4 ${
        emphasized ? 'bg-mint-50 dark:bg-mint-950' : 'hover:bg-ink-50 dark:hover:bg-ink-800'
      }`}>
      <View className={`h-9 w-9 shrink-0 items-center justify-center rounded-xl ${emphasized ? 'bg-mint-100 dark:bg-mint-900' : 'bg-ink-100 dark:bg-ink-800'}`}>
        <DecorativeIcon name={icon} size={17} color={emphasized ? colors.accent : colors.textMuted} />
      </View>
      <View className="min-w-0 flex-1 gap-0.5">
        <Text className="text-base font-medium tracking-tight text-ink-900 dark:text-ink-50">{label}</Text>
        {detail ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-400">{detail}</Text> : null}
      </View>
      <DecorativeIcon name={expanded ? 'chevron-down' : 'chevron-forward'} size={16} color={emphasized ? colors.accent : colors.textMuted} />
    </Pressable>
  );
}

export function SettingsLinks({ items, disabled }: { items: readonly SettingsDestination[]; disabled?: boolean }) {
  const remember = useRememberRouteModal();
  return (
    <Card className="overflow-hidden">
      {items.map(({ id, label, detail, path, icon }, index) => (
        <Fragment key={id}>
          {index ? <Divider /> : null}
          {disabled ? <SettingsRow kind="link" label={label} detail={detail} icon={icon} disabled /> : (
            <Link href={path} push asChild>
              <SettingsRow kind="link" label={label} detail={detail} icon={icon} testID={`settings-link-${id}`}
                onPress={(event) => {
                  if (typeof path === 'string' && path.startsWith('/(tabs)/')) return;
                  remember(path, event.currentTarget, () => document.getElementById('settings-search-input'));
                }} />
            </Link>
          )}
        </Fragment>
      ))}
    </Card>
  );
}

export function SettingsDisclosure({ children, expanded, onToggle, disabled, targetRef, ...row }: RowContent & {
  children: ReactNode | ((close: () => void) => ReactNode);
  expanded: boolean;
  targetRef?: Ref<View>;
  onToggle: () => void;
  disabled?: boolean;
}) {
  const id = useId();
  const container = useRef<View>(null);
  const trigger = useRef<View>(null);
  useImperativeHandle(targetRef, () => (Platform.OS === 'web' ? container.current : trigger.current)!, []);
  const close = () => {
    onToggle();
    requestAnimationFrame(() => {
      if (!trigger.current) return;
      if (Platform.OS === 'web') trigger.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(trigger.current, 'focus');
    });
  };
  return (
    <View ref={container} collapsable={false} tabIndex={-1}>
      <SettingsRow {...row} expanded={expanded} disabled={disabled} onPress={onToggle} ref={trigger}
        disclosureId={expanded ? id : undefined} />
      {expanded ? <View nativeID={id} className="gap-3 border-t border-ink-200/70 bg-ink-50/50 px-4 py-4 dark:border-ink-800 dark:bg-ink-950/30 sm:px-5">
        {typeof children === 'function' ? children(close) : children}
      </View> : null}
    </View>
  );
}

export function SettingsHeading({ children, ref }: { children: string; ref?: Ref<Text> }) {
  return (
    <Text ref={ref} tabIndex={ref ? -1 : undefined} accessibilityRole="header" aria-level={3}
      className="text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50 sm:text-lg">{children}</Text>
  );
}

export function OrganizeSettings() {
  const focused = useIsFocused();
  const { client, queryViewer } = useAuth();
  const rememberRoute = useRememberRouteModal();
  const trigger = useRef<View>(null);
  const toolsHeading = useRef<Text>(null);
  const nativeTarget = useCallback((key: string) => key === 'service-desk' ? trigger.current ?? undefined : undefined, []);
  const staffAccess = useQuery({
    queryKey: ['assisted-bill-staff-access', queryViewer],
    queryFn: async ({ signal }) => {
      const { data, error } = await client.rpc('assisted_bill_staff_access').abortSignal(signal);
      return !error && data === true;
    },
    enabled: Boolean(focused && queryViewer),
    gcTime: 0,
    staleTime: 0,
    retry: false,
  });
  const nativeFocus = useEvidenceFocus(queryViewer ?? '', staffAccess.isFetched, toolsHeading, nativeTarget);
  return (
    <View className="gap-5">
      <View className="gap-2">
        <SettingsHeading>Organize activity</SettingsHeading>
        <SettingsLinks items={organizeLinks} />
      </View>
      <View className="gap-2">
        <SettingsHeading ref={toolsHeading}>Accounts and data</SettingsHeading>
        <SettingsLinks items={dataLinks} />
      </View>
      {staffAccess.data && !staffAccess.isError ? (
        <View className="gap-2">
          <SettingsHeading>Concierge</SettingsHeading>
          <Card className="overflow-hidden">
            <Link href="/service-desk" push asChild>
              <SettingsRow ref={trigger} kind="link" label="Service desk" icon="headset-outline"
                detail="Manage assigned cancellation and negotiation requests." onPress={(event) => {
                  if (Platform.OS === 'web') rememberRoute('/service-desk', event.currentTarget, () => toolsHeading.current);
                  else nativeFocus.remember('service-desk');
                }} />
            </Link>
          </Card>
        </View>
      ) : null}
    </View>
  );
}
