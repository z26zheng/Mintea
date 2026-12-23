import { Redirect, Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { countUnreadNotifications, notificationsQuery } from '@mintea/core';

import { useAuth, useClient } from '../../lib/auth';
import { palette, useTheme } from '../../lib/theme';
import { useBreakpoint } from '../../lib/breakpoints';
import { useAdoptDeviceTimezone } from '../../lib/useAdoptDeviceTimezone';
import { Loading } from '../../components/ui';
import { MinteaLockup } from '../../components/BrandMark';

type IconName = React.ComponentProps<typeof Ionicons>['name'];

const icon =
  (name: IconName, focusedName: IconName) =>
  ({
    color,
    size,
    focused,
  }: {
    color: ColorValue;
    size: number;
    focused: boolean;
  }) => (
    <Ionicons
      name={focused ? focusedName : name}
      size={size}
      color={color as string}
    />
  );

export default function TabsLayout() {
  const { session, isLoading, signOutStatus } = useAuth();
  const client = useClient();
  const { colors, isDark } = useTheme();
  const { isCompact, width } = useBreakpoint();
  const insets = useSafeAreaInsets();
  const notifications = useQuery({
    ...notificationsQuery(client),
    enabled: Boolean(session),
  });
  const unreadCount = countUnreadNotifications(notifications.data ?? []);

  // Before the gates below: hooks cannot sit after an early return.
  useAdoptDeviceTimezone();

  if (isLoading) return <Loading />;
  if (!session) {
    // One redirect for both local exits and a session ending in another tab.
    return <Redirect href={signOutStatus
      ? { pathname: '/(auth)/sign-in', params: { status: signOutStatus } }
      : '/(auth)/sign-in'} />;
  }

  return (
    <Tabs
      initialRouteName="dashboard"
      screenOptions={{
        headerShown: false,
        // A bottom bar is right on a phone and wrong on a desktop browser,
        // where navigation belongs at the side. React Navigation 7 can place
        // the same tab bar either way, so this is the whole responsive nav.
        tabBarPosition: isCompact ? 'bottom' : 'left',
        tabBarActiveTintColor: isDark ? colors.accent : palette.mint[700],
        tabBarInactiveTintColor: isDark ? colors.textMuted : palette.ink[600],
        // The sidebar's default active pill is iOS system blue. Left alone it
        // is the one un-branded element on the whole page.
        tabBarActiveBackgroundColor: isCompact ? undefined : colors.accentSoft,
        ...(!isCompact
          ? {
              tabBarBackground: () => (
                <View
                  style={[
                    StyleSheet.absoluteFill,
                    { pointerEvents: 'none' },
                  ]}
                  className="bg-white dark:bg-ink-900"
                >
                  <View className="border-b border-ink-200 px-4 pb-4 pt-6 dark:border-ink-800">
                    <MinteaLockup compact />
                  </View>
                </View>
              ),
            }
          : {}),
        tabBarStyle: {
          // The desktop brand lives in `tabBarBackground`; keeping the tab
          // container opaque can cover that layer after a tab transition on
          // React Navigation web.
          backgroundColor: isCompact ? colors.surface : 'transparent',
          borderTopColor: colors.border,
          borderRightColor: colors.border,
          // minWidth as well as width: the sidebar sets its own minWidth from
          // a proportion of the window (25%), which silently beats `width`.
          ...(isCompact
            ? {
                // Custom padding replaces the navigator's safe-area padding.
                // Keep the entire row above Android buttons and the home indicator.
                height: 68 + insets.bottom,
                paddingTop: 6,
                paddingBottom: 6 + insets.bottom,
              }
            : {
                width: 240,
                minWidth: 240,
                maxWidth: 240,
                paddingTop: 104,
                paddingHorizontal: 12,
              }),
        },
        tabBarLabelPosition: isCompact ? 'below-icon' : 'beside-icon',
        tabBarLabelStyle: isCompact
          // Reclaim the tab button’s 5px inset for longer labels on small phones.
          ? { fontSize: 11, fontWeight: '600', marginHorizontal: -5, maxWidth: Math.floor(width / 6) }
          : { fontSize: 15, fontWeight: '600' },
        tabBarItemStyle: isCompact
          ? { paddingTop: 4 }
          : { borderRadius: 12, marginBottom: 4, paddingVertical: 7 },
        tabBarHideOnKeyboard: true,
        sceneStyle: { backgroundColor: colors.background, paddingTop: insets.top },
      }}
    >
      <Tabs.Screen
        name="dashboard"
        options={{
          title: 'Dashboard',
          tabBarLabel: isCompact ? 'Home' : 'Dashboard',
          tabBarIcon: icon('grid-outline', 'grid'),
        }}
      />
      <Tabs.Screen
        name="accounts"
        options={{
          title: 'Accounts',
          tabBarIcon: icon('wallet-outline', 'wallet'),
        }}
      />
      <Tabs.Screen
        name="transactions"
        options={{
          title: 'Transactions',
          tabBarLabel: isCompact ? 'Activity' : 'Transactions',
          tabBarIcon: icon('swap-horizontal-outline', 'swap-horizontal'),
        }}
      />
      <Tabs.Screen
        name="budget"
        options={{
          title: 'Budget',
          tabBarIcon: icon('pie-chart-outline', 'pie-chart'),
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: 'Notifications',
          tabBarLabel: isCompact ? 'Alerts' : 'Notifications',
          tabBarIcon: icon('notifications-outline', 'notifications'),
          tabBarBadge:
            unreadCount > 0 ? (unreadCount > 99 ? '99+' : unreadCount) : undefined,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Settings',
          tabBarIcon: icon('settings-outline', 'settings'),
        }}
      />
    </Tabs>
  );
}
