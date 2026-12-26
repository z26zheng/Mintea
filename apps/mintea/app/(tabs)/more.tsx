import { Link, type Href } from 'expo-router';
import { Fragment, useRef, useState } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import { AppearancePicker, ProfileShortcut, useUnreadCount } from '../../components/AppNavigation';
import { Card, DecorativeIcon, Divider, PageHeader, Screen } from '../../components/ui';
import { WorkspaceSearchButton } from '../../components/navigation/WorkspaceSearch';
import { destinationHref, help, inbox, moreGroups, settings, type Destination } from '../../lib/appDestinations';
import { BREAKPOINTS } from '../../lib/breakpoints';
import { useRememberRouteModal } from '../../lib/routeModal';
import { useTheme } from '../../lib/theme';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const groupHeading = 'px-1 text-base font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const hover = 'hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800/70 dark:active:bg-ink-800';
const files = [
  { href: '/import', label: 'Import statements', icon: 'cloud-upload-outline' },
  { href: '/export', label: 'Export data', icon: 'download-outline' },
] as const;

export default function More() {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const [webTextScale, setWebTextScale] = useState(1);
  const [utilitiesWidth, setUtilitiesWidth] = useState(0);
  const textScale = Math.max(1, fontScale, webTextScale);
  const readableWidth = width / textScale;
  const columns = readableWidth >= 840;
  const inlineUtilities = (utilitiesWidth || width - 32) / textScale >= 288;
  const compactHeader = readableWidth < BREAKPOINTS.md;
  const utilityDivider = inlineUtilities ? <View aria-hidden className="w-px bg-ink-100 dark:bg-ink-800" /> : <Divider />;
  const count = useUnreadCount();
  const heading = useRef<Text>(null);
  const remember = useRememberRouteModal();
  const track = (href: Href) => (event: { currentTarget: unknown }) => {
    remember(href, event.currentTarget, () => heading.current);
  };

  function destinationRow(row: Destination & { detail: string }, utility = false) {
    const href = destinationHref(row);
    const layout = utility ? `min-h-[56px] gap-[8px] px-[14px] py-[8px] ${inlineUtilities ? 'flex-1' : ''}`
      : 'min-h-[64px] gap-[14px] px-[16px] py-[12px]';
    return (
      <Link href={href} asChild>
        <Pressable onPress={row.modal ? track(href) : undefined} accessibilityRole="link"
          accessibilityLabel={utility ? row.label : `${row.label}. ${row.detail}`} accessibilityHint={utility ? row.detail : undefined}
          className={`min-w-0 flex-row items-center ${layout} ${hover} ${focus}`}>
          <DecorativeIcon name={row.icon} size={utility ? 19 : 21} color={colors.accent} />
          <View className="min-w-0 flex-1 gap-0.5">
            <Text className="text-base font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{row.label}</Text>
            {!utility ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{row.detail}</Text> : null}
          </View>
          {!utility ? <DecorativeIcon name="chevron-forward" size={16} color={colors.textMuted} /> : null}
        </Pressable>
      </Link>
    );
  }

  return (
    <Screen scroll>
      {Platform.OS === 'web' ? (
        <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      <PageHeader title="More" titleRef={heading} compact={compactHeader} action={
        <View className="max-w-full flex-row flex-wrap items-center gap-2">
          <ProfileShortcut placement="more" current="more" />
          <Link href={destinationHref(inbox)} asChild>
            <Pressable accessibilityRole="link" accessibilityLabel={count ? `Alerts, ${count} unread` : 'Alerts'}
              className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] max-w-full flex-row items-center gap-1.5 rounded-full bg-white px-2.5 py-1.5 dark:bg-ink-900 ${hover} ${focus}`}>
              <DecorativeIcon name={count ? 'notifications' : 'notifications-outline'} size={18} color={colors.accent} />
              <Text className="min-w-0 shrink text-sm font-semibold text-ink-800 dark:text-ink-100">Alerts</Text>
              {count ? <Text className="text-xs font-semibold text-mint-800 dark:text-mint-300">{count > 99 ? '99+' : count}</Text> : null}
            </Pressable>
          </Link>
        </View>
      } />
      <WorkspaceSearchButton placement="more" />
      <View className={`mx-4 mt-1 gap-4 ${columns ? 'flex-row items-start' : ''}`}>
        {moreGroups.map(({ title, rows }) => (
          <View key={title} className={`min-w-0 gap-2 ${columns ? 'flex-1' : ''}`}>
            <Text accessibilityRole="header" aria-level={2} className={groupHeading}>{title}</Text>
            <Card className="overflow-hidden">
              {rows.map((row, index) => (
                <Fragment key={row.route}>
                  {index > 0 ? <View className="ml-8"><Divider /></View> : null}
                  {destinationRow(row)}
                </Fragment>
              ))}
            </Card>
          </View>
        ))}
      </View>
      <View className="mx-4 mt-4" onLayout={({ nativeEvent }) => setUtilitiesWidth(nativeEvent.layout.width)}>
        <Card className={`overflow-hidden ${inlineUtilities ? 'flex-row' : ''}`}>
          {destinationRow(settings, true)}
          {utilityDivider}
          {destinationRow(help, true)}
        </Card>
      </View>
      <View className={`mx-4 mt-4 gap-4 ${columns ? 'flex-row items-start' : ''}`}>
        <View className={`min-w-0 gap-2 ${columns ? 'flex-1' : ''}`}>
          <Text accessibilityRole="header" aria-level={2} className={groupHeading}>Your data</Text>
          <View className={`gap-2 ${readableWidth >= 340 ? 'flex-row flex-wrap' : ''}`}>
            {files.map(({ href, label, icon }) => (
              <Link key={href} href={href} asChild>
                <Pressable onPress={track(href)} accessibilityRole="link" accessibilityLabel={label}
                  className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] min-w-[130px] flex-1 flex-row items-center justify-center gap-2 rounded-2xl border border-ink-200/70 bg-white px-2 py-2 dark:border-ink-800 dark:bg-ink-900 ${hover} ${focus}`}>
                  <DecorativeIcon name={icon} size={18} color={colors.accent} />
                  <Text className="shrink text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
                </Pressable>
              </Link>
            ))}
          </View>
        </View>
        <View className={`min-w-0 gap-2 ${columns ? 'flex-1' : ''}`}>
          <Text accessibilityRole="header" aria-level={2} className={groupHeading}>Appearance</Text>
          <AppearancePicker showLabels />
        </View>
      </View>
    </Screen>
  );
}
