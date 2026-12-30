import { useId, useRef, useState, useSyncExternalStore, type ReactNode } from 'react';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { AppState, Keyboard, Platform, Pressable, ScrollView, Text, View, useWindowDimensions, type GestureResponderEvent } from 'react-native';
import { Link } from 'expo-router';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import { useSafeAreaInsets } from 'react-native-safe-area-context';
import { countUnreadNotifications, notificationsQuery } from '@mintea/core';

import { daily, destinationHref, help, inbox, more, phone, planning, profileIdentityHref, secondary, tools, type Destination } from '../lib/appDestinations';
import { useRememberRouteModal } from '../lib/routeModal';
import { useAuth } from '../lib/auth';
import { useBreakpoint } from '../lib/breakpoints';
import { palette, useTheme } from '../lib/theme';
import { MinteaLockup, MinteaMark } from './BrandMark';
import { usePageIntent } from './navigation/usePageIntent';
import { WorkspaceSearchButton } from './navigation/WorkspaceSearch';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 focus-visible:ring-inset';
const choices = [
  { mode: 'system', title: 'Use system appearance', icon: 'desktop-outline' },
  { mode: 'light', title: 'Light appearance', icon: 'sunny-outline' },
  { mode: 'dark', title: 'Dark appearance', icon: 'moon-outline' },
] as const;

const keyboardHidden = () => false;
const ignoreKeyboard = () => () => {};

function readKeyboardVisibility() {
  return AppState.currentState === 'active' && Keyboard.isVisible();
}

function subscribeKeyboardVisibility(change: () => void) {
  const show = Keyboard.addListener('keyboardDidShow', change);
  const hide = Keyboard.addListener('keyboardDidHide', change);
  const app = AppState.addEventListener('change', change);
  return () => { show.remove(); hide.remove(); app.remove(); };
}

export function AppearancePicker({ showLabels = false }: { showLabels?: boolean }) {
  const { colors, preference, setPreference } = useTheme();
  const [error, setError] = useState(false);
  const [busy, setBusy] = useState(false);
  return (
    <View>
      <View accessibilityRole="radiogroup" accessibilityLabel="Appearance"
        {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}
        className="flex-row rounded-full bg-ink-100 p-1 dark:bg-ink-800">
        {choices.map(({ mode, title, icon }) => {
          const selected = mode === preference;
          return (
            <Pressable key={mode} accessibilityRole="radio" accessibilityLabel={title} tabIndex={Platform.OS === 'web' ? (selected && !busy ? 0 : -1) : undefined}
              accessibilityState={{ checked: selected, disabled: busy }} aria-checked={selected}
              disabled={busy}
              onPress={async () => {
                setBusy(true);
                setError(false);
                try { await setPreference(mode); }
                catch { setError(true); }
                finally { setBusy(false); }
              }}
              className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] min-w-0 flex-1 items-center justify-center rounded-full ${showLabels ? 'gap-1 px-1 py-2' : ''} ${focus} ${selected
                ? 'bg-white shadow-sm dark:bg-ink-700'
                : 'hover:bg-white/60 dark:hover:bg-ink-700/60'}`}>
              <Ionicons name={icon} size={17} color={selected ? colors.text : colors.textMuted} accessible={false} aria-hidden />
              {showLabels ? (
                <Text className="text-center text-sm font-medium text-ink-800 dark:text-ink-100">
                  {mode === 'system' ? 'System' : mode === 'light' ? 'Light' : 'Dark'}
                </Text>
              ) : null}
            </Pressable>
          );
        })}
      </View>
      {error ? <Text accessibilityRole="alert" className="mt-1 text-xs text-negative dark:text-red-300">Couldn’t save appearance.</Text> : null}
    </View>
  );
}

export function useUnreadCount() {
  const { client, session } = useAuth();
  const notifications = useQuery(notificationsQuery(client));
  const inbox = notifications.data;
  return countUnreadNotifications(inbox && inbox.scope.userId === session?.user.id && !notifications.isError && !notifications.isPaused &&
    !(inbox.incomplete && notifications.isFetching) ? inbox.notices : []);
}

export function ProfileShortcut({ placement, current, compact = false, horizontalRail = false }: {
  placement: 'sidebar' | 'rail' | 'more' | 'overview' | 'header'; current?: string; compact?: boolean; horizontalRail?: boolean;
}) {
  const { session } = useAuth();
  const { colors } = useTheme();
  const preparePage = usePageIntent(current);
  const { isCompact } = useBreakpoint();
  if (!session || (placement === 'header' && !isCompact)) return null;

  const profileLabel = 'Profile. Switch account or sign out.';
  // The small header and the rail have room for a second line within
  // the same tap target. Opening the link never ends a session.
  const compactCopy = (
    <View className={placement === 'rail' ? 'min-w-0 shrink items-center'
      : placement === 'overview' && compact ? 'min-w-0 shrink flex-row flex-wrap items-baseline gap-x-1' : 'min-w-0 shrink'}>
      <Text className={`font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere] ${placement === 'rail'
        ? 'text-xs leading-4' : 'text-sm leading-5'}`}>Profile</Text>
      <Text className="text-xs font-medium leading-4 text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">&amp; sign out</Text>
    </View>
  );
  if (placement === 'overview' || placement === 'header' || placement === 'more') {
    return (
      <Link href={profileIdentityHref} asChild>
        <Pressable {...preparePage('settings')} accessibilityRole="link" accessibilityLabel={profileLabel}
          className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] max-w-full flex-row items-center justify-center gap-1.5 rounded-2xl border border-ink-200 bg-white px-2 py-1 hover:bg-ink-100 active:bg-ink-200 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 dark:active:bg-ink-700 web:motion-safe:transition-colors web:motion-safe:duration-150 ${focus}`}>
          <Ionicons name="person-outline" size={18} color={colors.textMuted} accessible={false} aria-hidden />
          {compactCopy}
        </Pressable>
      </Link>
    );
  }

  const rail = placement === 'rail';
  if (rail && (compact || horizontalRail)) {
    return (
      <View className={`shrink-0 border-t border-ink-200/70 dark:border-ink-800/70 ${horizontalRail ? 'px-[6px] py-[6px]' : 'px-1.5 py-1'}`}>
        <Link href={profileIdentityHref} asChild>
          <Pressable {...preparePage('settings')} accessibilityRole="link" accessibilityLabel={profileLabel}
            className={`min-h-11 android:min-h-[48px] web:!min-h-[44px] justify-center rounded-xl border border-ink-200 bg-ink-50 hover:bg-ink-100 active:bg-ink-200 dark:border-ink-700 dark:bg-ink-800 dark:hover:bg-ink-700 dark:active:bg-ink-700 ${focus} ${
              horizontalRail ? 'gap-[2px] px-[7px] py-[4px]' : 'flex-row items-center gap-1 px-1'}`}>
            {horizontalRail ? (
              <>
                <View className="min-w-0 flex-row items-center gap-[6px]">
                  <Ionicons name="person-outline" size={18} color={colors.accent} accessible={false} aria-hidden />
                  <Text className="min-w-0 shrink text-[0.6875rem] leading-[1.2] font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">Profile</Text>
                </View>
                <Text className="text-[0.625rem] leading-[1.25] text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere]">Switch or sign out</Text>
              </>
            ) : compactCopy}
          </Pressable>
        </Link>
      </View>
    );
  }
  const compactSidebar = compact && placement === 'sidebar';
  return (
    <View className={`shrink-0 border-t border-ink-200/70 dark:border-ink-800/70 ${compactSidebar ? 'px-4 py-1' : rail ? 'px-1.5 py-2' : 'px-4 py-2'}`}>
      <Link href={profileIdentityHref} asChild>
        <Pressable {...preparePage('settings')} accessibilityRole="link" accessibilityLabel={profileLabel}
          className={`min-h-12 ios:min-h-[44px] android:min-h-[48px] rounded-2xl border border-ink-200 bg-ink-50 hover:bg-ink-100 active:bg-ink-200 dark:border-ink-700 dark:bg-ink-800 dark:hover:bg-ink-700 dark:active:bg-ink-700 web:!min-h-[48px] web:motion-safe:transition-colors web:motion-safe:duration-150 ${focus} ${rail ? 'items-center gap-1 px-1.5 py-2'
              : compactSidebar ? 'flex-row items-center gap-2 px-2.5 py-1' : 'flex-row items-center gap-2.5 px-3 py-2.5'}`}>
          <View className={`shrink-0 items-center justify-center rounded-full bg-mint-100 dark:bg-mint-900 ${rail || compactSidebar ? 'h-7 w-7' : 'h-9 w-9'}`}>
            <Ionicons name="person-outline" size={rail || compactSidebar ? 15 : 18} color={colors.accent} accessible={false} aria-hidden />
          </View>
          <View className={`min-w-0 gap-0.5 ${rail ? 'w-full items-center' : 'flex-1'}`}>
            <Text className={`font-semibold text-ink-900 dark:text-ink-50 ${rail ? 'text-center text-xs' : compactSidebar ? 'text-sm' : 'text-base'}`}>Profile</Text>
            <Text className={`text-ink-700 dark:text-ink-200 web:[overflow-wrap:anywhere] text-xs leading-4 ${rail ? 'text-center' : ''}`}>
              {rail ? '& sign out' : compactSidebar ? 'Switch or sign out' : 'Switch account or sign out'}
            </Text>
          </View>
          {!rail ? <Ionicons name="chevron-forward" size={16} color={colors.textMuted} accessible={false} aria-hidden /> : null}
        </Pressable>
      </Link>
    </View>
  );
}

// Compare the content with the space between the pinned controls. Measuring only
// the scroll view would keep the button around after the links fit again.
function SidebarPages({ rail, padding, pageOverlap, alignRows, children }: {
  rail: boolean; padding: string; pageOverlap: number; alignRows?: boolean; children: ReactNode;
}) {
  const { colors } = useTheme();
  const scroll = useRef<ScrollView>(null);
  const listId = useId();
  const web = Platform.OS === 'web';
  const sizes = useRef({ available: 0, visible: 0, content: 0, y: 0 });
  const [edge, setEdge] = useState<'start' | 'middle' | 'end' | null>(null);
  function measure(update: Partial<typeof sizes.current>) {
    const { available, visible, content, y } = Object.assign(sizes.current, update);
    // In exceptionally short windows, leave room to use the scroll view itself.
    if (available < pageOverlap * 2 || content <= available + 1) setEdge(null);
    else setEdge(y <= 1 ? 'start' : y + visible >= content - 1 ? 'end' : 'middle');
  }
  const atEnd = edge === 'end';
  function page(event?: GestureResponderEvent) {
    // Browser keyboard and assistive-technology clicks have no click count.
    const keyboard = web && event?.nativeEvent && 'detail' in event.nativeEvent && event.nativeEvent.detail === 0;
    const viewport: HTMLElement | undefined = web && (keyboard || alignRows) ? scroll.current?.getScrollableNode() : undefined;
    const visible = viewport?.clientHeight ?? sizes.current.visible;
    const content = viewport?.scrollHeight ?? sizes.current.content;
    const y = viewport?.scrollTop ?? sizes.current.y;
    // Leave a row in common so a partially visible destination is never skipped.
    const end = Math.max(0, content - visible);
    let next = atEnd ? 0 : Math.min(end, Math.max(0, y) + Math.max(1, visible - pageOverlap));
    const top = viewport?.getBoundingClientRect().top ?? 0;
    const links = viewport ? Array.from(viewport.querySelectorAll<HTMLElement>('[data-navigation-destination]')) : [];
    if (alignRows && !atEnd && next < end) {
      const nextRow = links.find((element) => element.getBoundingClientRect().top >= top + next - y - 1);
      if (nextRow) next = Math.min(end, y + nextRow.getBoundingClientRect().top - top);
    }
    scroll.current?.scrollTo({ y: Math.max(0, next), animated: false });
    if (!viewport || !keyboard) return;

    const bottom = top + viewport.clientHeight;
    const previousBottom = bottom - (viewport.scrollTop - y);
    const visibleLinks = links.map((element) => ({ element, bounds: element.getBoundingClientRect() }))
      .filter(({ bounds }) => bounds.top >= top - 1 && bounds.bottom <= bottom + 1);
    const target = atEnd ? visibleLinks[0]
      : visibleLinks.find(({ bounds }) => bounds.bottom > previousBottom + 1) ?? visibleLinks.at(-1);
    target?.element.focus({ preventScroll: true });
  }
  return (
    <View className="min-h-0 flex-1" onLayout={e => measure({ available: e.nativeEvent.layout.height })}>
      <ScrollView ref={scroll} className="min-h-0 flex-1" contentContainerStyle={{ flexGrow: 1 }}
        contentContainerClassName={padding} scrollEventThrottle={32}
        {...(web ? { nativeID: listId, dataSet: edge ? { navigationEdge: edge } : undefined } : {})}
        onLayout={e => measure({ visible: e.nativeEvent.layout.height })}
        onContentSizeChange={(_, height) => measure({ content: height })}
        onScroll={e => measure({ y: e.nativeEvent.contentOffset.y })}>
        {children}
      </ScrollView>
      {edge ? (
        <Pressable accessibilityRole="button" accessibilityLabel={atEnd ? 'Back to top of navigation'
          : rail && !alignRows ? 'Scroll down in navigation' : 'Show more navigation links'}
          aria-controls={web ? listId : undefined}
          onPress={page} className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] web:!min-h-[44px] shrink-0 flex-row items-center justify-center gap-1 rounded-xl hover:bg-mint-50 active:bg-mint-100 dark:hover:bg-mint-950 dark:active:bg-mint-900 ${alignRows ? 'mx-[6px] gap-[4px]' : rail ? 'mx-1.5' : 'mx-4'} ${focus}`}>
          <Ionicons name={atEnd ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} accessible={false} aria-hidden />
          <Text maxFontSizeMultiplier={1.6} className={`min-w-0 shrink text-center font-semibold text-mint-800 dark:text-mint-200 ${alignRows ? 'text-[0.625rem] leading-[1.25]' : 'text-xs'}`}>
            {atEnd ? 'Back to top' : rail && !alignRows ? 'Scroll down' : 'More links'}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function AppNavigation({ current }: { current?: string }) {
  const { colors, isDark } = useTheme();
  const { width, isCompact } = useBreakpoint();
  const { height, fontScale } = useWindowDimensions();
  const [webTextScale, setWebTextScale] = useState(1);
  const web = Platform.OS === 'web';
  const insets = useSafeAreaInsets();
  const remember = useRememberRouteModal();
  const count = useUnreadCount();
  const preparePage = usePageIntent(current);
  const trackKeyboard = !web && isCompact;
  // The tab scene can miss events while suspended. React Native keeps the
  // keyboard snapshot current, so read it again when the scene reconnects.
  const keyboardVisible = useSyncExternalStore(
    trackKeyboard ? subscribeKeyboardVisibility : ignoreKeyboard,
    trackKeyboard ? readKeyboardVisibility : keyboardHidden,
    keyboardHidden,
  );

  const rail = width < 1060;
  const usableHeight = height - insets.top - insets.bottom;
  const textScale = Math.max(1, fontScale, webTextScale);
  const narrowPhone = width < 360;
  const readableWidth = (width - insets.left - insets.right) / (web ? textScale : Math.min(2, textScale));
  // Keep all five links in order and reflow as a group when a word no longer
  // fits its share of the bar. Use the same links and DOM order at every size.
  const tabWidth = narrowPhone ? 51 : 57;
  const wrapTabs = readableWidth < tabWidth * phone.length;
  const threeColumns = readableWidth >= tabWidth * 3;
  // At the enlarged layout boundary, allow room for both the fixed icon and the label.
  const horizontalRail = web && !isCompact && rail && textScale >= 1.5;
  const sideWidth = rail ? horizontalRail ? 136 : 100 : 236;
  const navigationWidth = web ? Math.max(sideWidth, Math.ceil((rail ? 74 : 164) * textScale)) : sideWidth;
  // Allow for every destination plus the footer before introducing more
  // spacing. A taller window must not push Settings or Help back out of view.
  const readableHeight = usableHeight / textScale;
  const compactHeight = readableHeight < (rail ? 1090 : 1020);
  const short = readableHeight < (rail ? 936 : 900);
  // On short tablets Home already opens Overview. Give the duplicate logo
  // space to the navigation links and keep the Profile button pinned.
  const compactRail = web && rail && readableHeight < 820;
  const fixedSidebar = web && !rail && readableHeight >= 480;
  // Keep the same Search launcher mounted above the tablet links as the text size changes.
  const fixedHeader = fixedSidebar || (web && rail);
  const rowGap = short ? 'gap-0' : compactHeight ? 'gap-0.5' : 'gap-1';
  const compactTarget = rail ? short : compactHeight;
  const sideTarget = compactTarget ? 'min-h-11 web:!min-h-[44px]' : 'min-h-12 web:!min-h-[48px]';
  const sideItem = rail ? horizontalRail ? `${sideTarget} flex-row gap-[6px] px-[7px] py-[4px]`
    : `${sideTarget} justify-center ${compactRail ? 'gap-0.5 py-0.5' : short ? 'gap-0.5 py-1' : compactHeight ? 'gap-1 py-1' : 'gap-1 py-2'}`
    : `${sideTarget} flex-row gap-3 px-3.5 web:!gap-[12px] web:!px-[14px] ${compactHeight ? 'py-2' : 'py-3'}`;
  function item(dest: Destination) {
    const href = destinationHref(dest);
    const footerHelp = fixedSidebar && dest === help;
    const isCurrentPage = current === dest.route;
    const isCurrentSection = isCompact && dest === more && secondary.some((s) => s.route === current);
    const active = isCurrentPage || isCurrentSection;
    const badge = count > 0 && (dest === inbox || (isCompact && dest === more));
    const label = rail ? dest.short ?? dest.label : dest.label;
    const color = active ? (isDark ? palette.mint[200] : palette.mint[700]) : colors.textMuted;
    const webLabelSize = isCompact && !narrowPhone ? 'text-xs' : isCompact || rail ? 'text-[0.6875rem]'
      : footerHelp ? 'text-[0.8125rem]' : 'text-[0.9375rem]';
    const nativeLabelSize = isCompact ? (narrowPhone ? 11 : 12) : rail ? 11 : footerHelp ? 13 : 15;
    const tabBasis = wrapTabs ? (threeColumns && phone.indexOf(dest) < 3 ? 'basis-[33%]' : 'basis-1/2')
      : narrowPhone ? 'basis-[3.1875rem]' : 'basis-[3.5625rem]';
    const tabFlex = web ? `grow shrink-0 gap-[2px] px-[2px] py-[4px] ${tabBasis}`
      : wrapTabs ? `grow shrink-0 gap-0.5 px-0.5 py-1 ${tabBasis}` : 'flex-1 gap-0.5 px-0.5 py-1';
    const surface = active
      ? 'bg-mint-100 dark:bg-mint-900'
      : 'hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-700';
    const glyph = (
      <View className="relative shrink-0">
        <Ionicons name={active ? dest.selectedIcon : dest.icon}
          size={isCompact ? 21 : 19} color={color} accessible={false} aria-hidden />
        {web && dest === daily[0] ? (
          // Browser text zoom changes rem units without changing RN's fontScale.
          <View testID="navigation-text-scale" aria-hidden pointerEvents="none" className="absolute left-0 top-0 h-px w-4 opacity-0"
            onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
        ) : null}
        {badge && (isCompact || rail) ? (
          <View aria-hidden className={`absolute rounded-full border border-white bg-mint-500 dark:border-ink-900 ${web
            ? '-right-[4px] -top-[2px] h-[10px] w-[10px]' : '-right-1 -top-0.5 h-2.5 w-2.5'}`} />
        ) : null}
      </View>
    );
    // Android can draw square corners when an existing transparent view
    // receives a fill. Mount the indicator with its radius and fill together
    // while keeping the link, glyph and accessibility focus in place.
    const icon = isCompact ? (
      <View className="relative h-[28px] w-[44px] max-w-full items-center justify-center">
        {active ? <View aria-hidden pointerEvents="none" className={`absolute inset-0 rounded-[14px] ${surface}`} /> : null}
        {glyph}
      </View>
    ) : glyph;
    return (
      <Link key={dest.route} href={href} asChild>
        <Pressable
          {...preparePage(dest.route)}
          onPress={dest.modal ? (event) => remember(href, event.currentTarget, () => document.getElementById('workspace-search-launcher')) : undefined}
          accessibilityRole="link"
          accessibilityLabel={badge ? `${label}, ${count} unread ${count === 1 ? 'notification' : 'notifications'}` : label}
          {...(web && !isCompact ? { dataSet: { navigationDestination: dest.route } } : {})}
          accessibilityState={{ selected: web ? isCurrentPage : active }}
          aria-current={isCurrentPage ? 'page' : web && isCurrentSection ? 'location' : undefined}
          className={`items-center rounded-full ${focus} ${isCompact
            ? `min-h-[54px] min-w-0 justify-center active:bg-ink-100 dark:active:bg-ink-800 ${tabFlex}`
            : `${surface} ${footerHelp ? 'min-h-11 min-w-11 web:!min-h-[44px] flex-row justify-center gap-1 px-1' : sideItem} ios:min-h-[44px] android:min-h-[48px]`}`}
        >
          {icon}
          <Text numberOfLines={web ? undefined : 2} maxFontSizeMultiplier={web ? undefined : 2}
            style={web ? { color } : { color, fontSize: nativeLabelSize }}
            className={`min-w-0 ${web ? `${webLabelSize} leading-[1.2] [overflow-wrap:normal]` : ''}
              ${active ? 'font-semibold' : 'font-medium'} ${isCompact || (rail && !horizontalRail) ? 'max-w-full text-center' : footerHelp ? 'shrink' : 'flex-1'}`}>
            {label}
          </Text>
          {badge && !rail ? (
            <Text className="rounded-full bg-mint-100 px-2 py-0.5 text-xs font-semibold text-mint-800 dark:bg-mint-950 dark:text-mint-300">{count > 99 ? '99+' : count}</Text>
          ) : null}
        </Pressable>
      </Link>
    );
  }

  if (isCompact) return keyboardVisible ? null : (
    <View role="navigation" accessibilityLabel="Main"
      className={`flex-row border-t border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900 ${web ? 'flex-wrap pt-[4px]' : wrapTabs ? 'flex-wrap pt-1' : 'pt-1'}`}
      style={{ paddingBottom: Math.max(6, insets.bottom), paddingLeft: insets.left, paddingRight: insets.right }}>
      {phone.map(item)}
    </View>
  );

  const brand = (
    <Link href="/(tabs)/dashboard" asChild>
      <Pressable accessibilityRole="link" accessibilityLabel="Mintea overview"
        className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] justify-center rounded-xl ${focus} ${rail
          ? short ? 'mb-1 items-center' : 'mb-3 items-center py-1'
          : short ? 'w-11 shrink-0 items-center' : compactHeight ? 'my-3 pl-3' : 'mb-6 mt-7 pl-3'}`}>
        {rail || short ? <MinteaMark size={34} /> : <MinteaLockup compact />}
      </Pressable>
    </Link>
  );
  const search = <WorkspaceSearchButton placement={rail ? 'rail' : 'sidebar'} short={short} horizontalRail={horizontalRail} />;
  const header = short && !rail ? <View className="mb-1 flex-row items-center gap-2">{brand}{search}</View>
    : <>{compactRail ? null : brand}{search}</>;
  const headerPadding = horizontalRail ? 'px-[6px] pb-[4px] pt-[4px]'
    : rail ? compactRail ? 'px-1.5 pt-1' : short ? 'px-1.5 pt-2' : 'px-1.5 pt-4'
      : `px-4 ${short ? 'pt-1' : ''}`;
  const scrollPadding = horizontalRail ? 'px-[6px] pb-[4px]'
    : rail ? compactRail ? 'px-1.5 pb-2' : `px-1.5 ${fixedHeader ? '' : short ? 'pt-2' : 'pt-4'} ${short ? 'pb-2' : 'pb-4'}`
      : short ? `px-4 pb-2 ${fixedSidebar ? '' : 'pt-1'}` : 'px-4 pb-5';
  const appearance = !rail ? (
    <View className={fixedSidebar ? 'min-w-[140px] flex-1' : short ? 'mt-1 px-2' : 'mt-4 px-2'}><AppearancePicker /></View>
  ) : null;
  const profile = <ProfileShortcut placement={rail ? 'rail' : 'sidebar'} current={current}
    compact={compactRail || (!rail && short && (fixedSidebar || webTextScale > 1))} horizontalRail={horizontalRail} />;
  // More can stay open through a resize or arrive through a deep link.
  const dailyLinks = current === more.route ? [...daily, more] : daily;

  return (
    <View role="navigation" accessibilityLabel="Main"
      className="border-r border-ink-200/70 bg-white dark:border-ink-800/70 dark:bg-ink-900"
      style={{ width: navigationWidth + insets.left, paddingLeft: insets.left, paddingTop: insets.top, paddingBottom: insets.bottom }}>
      {fixedHeader ? <View className={`shrink-0 ${headerPadding}`}>{header}</View> : null}
      <SidebarPages rail={rail} alignRows={horizontalRail} pageOverlap={horizontalRail ? Math.max(44, Math.ceil(32 * textScale)) : Math.ceil(56 * webTextScale)}
        padding={scrollPadding}>
        {fixedHeader ? null : header}
        <View className={rowGap}>{dailyLinks.map(item)}</View>
        {compactRail ? null : <View className={`mx-3 h-px bg-ink-100 dark:bg-ink-800 ${short ? 'my-1' : compactHeight ? 'my-2' : 'my-5'}`} />}
        <View className={rowGap}>{planning.map(item)}</View>
        <View className={short ? 'min-h-1 flex-1' : 'min-h-4 flex-1'} />
        <View className={`mx-3 h-px bg-ink-100 dark:bg-ink-800 ${short ? 'mb-1' : 'mb-2'}`} />
        <View className={rowGap}>{(fixedSidebar ? tools.filter((dest) => dest !== help) : tools).map(item)}</View>
        {!fixedSidebar ? appearance : null}
      </SidebarPages>
      {fixedSidebar ? (
        <View className="shrink-0">
          <View className="flex-row flex-wrap items-center gap-1 px-3 pb-1">{appearance}{item(help)}</View>
          {profile}
        </View>
      ) : profile}
    </View>
  );
}
