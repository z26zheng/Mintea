import { Tabs } from 'expo-router';
import { Ionicons } from '@expo/vector-icons';
import { StyleSheet, Text, useWindowDimensions, View, type ColorValue } from 'react-native';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { useQuery } from '@tanstack/react-query';
import { countUnreadNotifications, notificationsQuery } from '@mintea/core';

import { useAuth, useClient } from '../../lib/auth';
import { palette, useTheme } from '../../lib/theme';
import { useBreakpoint } from '../../lib/breakpoints';
import { useAdoptDeviceTimezone } from '../../lib/useAdoptDeviceTimezone';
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
  const { session } = useAuth();
  const client = useClient();
  const { colors, isDark } = useTheme();
  const { isCompact, width } = useBreakpoint();
  const insets = useSafeAreaInsets();
  const { height, fontScale } = useWindowDimensions();
  // A six-item rail cannot scroll. In landscape or a short browser window
  // keep every destination, including Profile, in the visible bottom row.
  const compactTabs = isCompact || height - insets.top - insets.bottom < 520 * Math.max(1, fontScale);
  const notifications = useQuery({
    ...notificationsQuery(client),
    enabled: Boolean(session),
  });
  const unreadCount = countUnreadNotifications(notifications.data ?? []);

  const alertsLabel = compactTabs ? 'Alerts' : 'Notifications';

  useAdoptDeviceTimezone();

  return (
    <Tabs
      initialRouteName="dashboard"
      screenOptions={{
        headerShown: false,
        tabBarPosition: compactTabs ? 'bottom' : 'left',
        tabBarActiveTintColor: isDark ? colors.accent : palette.mint[700],
        tabBarInactiveTintColor: isDark ? colors.textMuted : palette.ink[600],
        // The sidebar's default active pill is iOS system blue. Left alone it
        // is the one un-branded element on the whole page.
        tabBarActiveBackgroundColor: compactTabs ? undefined : colors.accentSoft,
        ...(!compactTabs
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
          backgroundColor: compactTabs ? colors.surface : 'transparent',
          borderTopColor: colors.border,
          borderRightColor: colors.border,
          // minWidth as well as width: the sidebar sets its own minWidth from
          // a proportion of the window (25%), which silently beats `width`.
          ...(compactTabs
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
        tabBarLabelPosition: compactTabs ? 'below-icon' : 'beside-icon',
        tabBarLabelStyle: compactTabs
          // Reclaim the tab button’s 5px inset for longer labels on small phones.
          ? { fontSize: 11, fontWeight: '600', marginHorizontal: -5, maxWidth: Math.floor(width / 6) }
          : { fontSize: 15, fontWeight: '600' },
        tabBarItemStyle: compactTabs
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
          tabBarAccessibilityLabel: compactTabs ? 'Home' : 'Dashboard',
          tabBarLabel: compactTabs ? 'Home' : 'Dashboard',
          tabBarIcon: icon('grid-outline', 'grid'),
        }}
      />
      <Tabs.Screen
        name="accounts"
        options={{
          title: 'Accounts',
          tabBarAccessibilityLabel: 'Accounts',
          tabBarIcon: icon('wallet-outline', 'wallet'),
        }}
      />
      <Tabs.Screen
        name="transactions"
        options={{
          title: 'Transactions',
          tabBarAccessibilityLabel: compactTabs ? 'Activity' : 'Transactions',
          tabBarLabel: compactTabs ? 'Activity' : 'Transactions',
          tabBarIcon: icon('swap-horizontal-outline', 'swap-horizontal'),
        }}
      />
      <Tabs.Screen
        name="budget"
        options={{
          title: 'Budget',
          tabBarAccessibilityLabel: 'Budget',
          tabBarIcon: icon('pie-chart-outline', 'pie-chart'),
        }}
      />
      <Tabs.Screen
        name="notifications"
        options={{
          title: 'Notifications',
          tabBarLabel: alertsLabel,
          tabBarAccessibilityLabel: unreadCount > 0 ? `${alertsLabel}, ${unreadCount} unread` : alertsLabel,
          tabBarIcon: icon('notifications-outline', 'notifications'),
          tabBarBadge:
            unreadCount > 0 ? (unreadCount > 99 ? '99+' : unreadCount) : undefined,
        }}
      />
      <Tabs.Screen
        name="settings"
        options={{
          title: 'Profile & settings',
          tabBarAccessibilityLabel: 'Profile and settings. Switch account or sign out.',
          tabBarLabel: compactTabs ? 'Profile' : ({ color }) => (
            <View style={{ flexShrink: 1, marginStart: 10, gap: 2 }}>
              <Text style={{ color, fontSize: 15, fontWeight: '600' }}>Profile &amp; settings</Text>
              <Text style={{ color, fontSize: 12 }}>Switch account or sign out</Text>
            </View>
          ),
          tabBarIcon: icon('settings-outline', 'settings'),
        }}
      />
    </Tabs>
  );
}
