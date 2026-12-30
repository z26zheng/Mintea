import {
  useEffect,
  useState,
  useId,
  type Ref,
  type ComponentProps,
  type ReactNode,
} from 'react';
import {
  ActivityIndicator,
  Animated,
  Easing,
  I18nManager,
  Platform,
  Pressable,
  ScrollView,
  Text,
  TextInput,
  View,
  useWindowDimensions,
  type GestureResponderEvent,
  type TextInputProps,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatMoney, type Cents } from '@mintea/core';
import { cssInterop } from 'nativewind';

import { useTheme } from '../lib/theme';
import { segmentLabel, segmentSurface } from '../lib/segmentStyles';
import { useMotionAllowed } from '../lib/useMotionAllowed';
import { formKeyboardDismissMode, formSubmitProps } from '../lib/formKeyboard';

type IconName = ComponentProps<typeof Ionicons>['name'];
const AnimatedView = cssInterop(Animated.View, { className: 'style' });

/**
 * Shared primitives. Everything here is built from React Native components, so
 * the same file renders on web, iOS and Android — that constraint is what keeps
 * the port to native a no-op rather than a rewrite.
 */

export function Screen({
  children,
  header,
  standalone = false,
  scroll = false,
  nativeFormScroll,
  className = '',
  maxWidth = '3xl',
}: {
  children: ReactNode;
  header?: ReactNode;
  /** Full-screen routes without the tab bar or workspace sidebar own all native insets. */
  standalone?: boolean;
  scroll?: boolean | 'form';
  nativeFormScroll?: Pick<ComponentProps<typeof ScrollView>, 'innerViewRef' | 'onTouchStart' | 'onFocus' |
    'onScroll' | 'scrollEventThrottle' | 'onScrollBeginDrag' | 'onScrollToTop'> & { ref: Ref<ScrollView> };
  className?: string;
  maxWidth?: '3xl' | '5xl' | '6xl' | 'workspace';
}) {
  const maxWidthClass = {
    '3xl': 'max-w-3xl',
    '5xl': 'max-w-5xl',
    '6xl': 'max-w-6xl',
    workspace: 'max-w-[1272px]',
  }[maxWidth];

  const body = scroll ? (
    <ScrollView
      className="flex-1"
      contentContainerClassName="pb-16"
      showsVerticalScrollIndicator={false}
      {...(scroll === 'form' && Platform.OS !== 'web' ? nativeFormScroll : undefined)}
      {...(scroll === 'form' ? {
        keyboardShouldPersistTaps: 'handled',
        keyboardDismissMode: formKeyboardDismissMode(Platform.OS),
        automaticallyAdjustKeyboardInsets: Platform.OS === 'ios',
      } : {})}
    >
      {children}
    </ScrollView>
  ) : (
    <View className="flex-1">{children}</View>
  );

  // The workspace already reserves the navigation insets for its children.
  return (
    <SafeAreaView
      edges={Platform.OS === 'web' ? ['top'] : standalone ? ['top', 'right', 'bottom', 'left'] : ['top', 'right']}
      className={`flex-1 bg-ink-50 dark:bg-ink-950 ${className}`}
    >
      {/* Wide screens get a centred column; phones fill the width. */}
      <View className={`flex-1 w-full ${maxWidthClass} self-center`}>
        {header}
        {body}
      </View>
    </SafeAreaView>
  );
}

export function Card({
  children,
  className = '',
  testID,
}: {
  children: ReactNode;
  className?: string;
  testID?: string;
}) {
  return (
    <View
      testID={testID}
      className={`bg-white dark:bg-ink-900 rounded-[24px] border border-ink-200/80 dark:border-ink-800 shadow-sm shadow-ink-950/[0.04] ${className}`}
    >
      {children}
    </View>
  );
}

export function SectionHeading({ children }: { children: ReactNode }) {
  return (
    <Text className="text-base font-display web:font-bold tracking-tight text-ink-900 dark:text-ink-50 px-4 pt-6 pb-2">
      {children}
    </Text>
  );
}

// Phone tabs use the same title metrics whether the row also contains
// search, a date, a month picker or the transaction toolbar.
export const compactPageTitle = 'min-w-0 max-w-full font-display web:font-bold text-3xl leading-9 tracking-[-1.2px] text-ink-900 dark:text-ink-50 web:!text-[1.6875rem] web:!leading-[2.125rem] web:[overflow-wrap:anywhere]';
export const compactPageRow = 'flex-row flex-wrap items-center justify-between gap-2';

export function Title({ children, ref, compact = false }: { children: ReactNode; ref?: Ref<Text> | undefined; compact?: boolean }) {
  return (
    <Text
      ref={ref}
      tabIndex={ref ? -1 : undefined}
      accessibilityRole="header" aria-level={1}
      className={compact ? compactPageTitle : 'text-3xl sm:text-[34px] sm:leading-10 font-display web:font-bold tracking-[-1.3px] text-ink-900 dark:text-ink-50'}
    >
      {children}
    </Text>
  );
}

export function PageHeader({
  title,
  titleRef,
  eyebrow,
  subtitle,
  action,
  compact = false,
  className = '',
}: {
  title: string;
  titleRef?: Ref<Text>;
  eyebrow?: string;
  subtitle?: string;
  action?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  return (
    <View
      className={`px-4 ${compact ? `${compactPageRow} pt-4 pb-2` : 'flex-row flex-wrap items-center justify-between gap-3 pt-6 sm:pt-9 pb-5'} ${className}`}
    >
      <View className={compact ? 'min-w-0 max-w-full grow' : 'min-w-[150px] flex-1'}>
        {eyebrow ? (
          <Text className="mb-1 text-xs font-semibold uppercase tracking-[1.5px] text-mint-700 dark:text-mint-300">
            {eyebrow}
          </Text>
        ) : null}
        <Title ref={titleRef} compact={compact}>{title}</Title>
        {subtitle ? (
          <Text className="mt-1.5 max-w-2xl text-sm leading-5 text-ink-500 dark:text-ink-400">
            {subtitle}
          </Text>
        ) : null}
      </View>
      {action ? <View className={compact ? 'max-w-full shrink-0' : 'shrink-0 pt-0.5'}>{action}</View> : null}
    </View>
  );
}

/** Use for glyphs whose meaning is already conveyed by text or control state. */
export function DecorativeIcon(props: ComponentProps<typeof Ionicons>) {
  return <Ionicons {...props} aria-hidden accessible={false}
    accessibilityElementsHidden importantForAccessibility="no-hide-descendants" />;
}

export function IconBadge({
  name,
  size = 40,
  tone = 'accent',
}: {
  name: IconName;
  size?: number;
  tone?: 'accent' | 'neutral' | 'warning' | 'danger';
}) {
  const { colors } = useTheme();
  const background = {
    accent: 'bg-mint-50 dark:bg-mint-950',
    neutral: 'bg-ink-100 dark:bg-ink-800',
    warning: 'bg-amber-50 dark:bg-amber-950',
    danger: 'bg-red-50 dark:bg-red-950',
  }[tone];
  const color = {
    accent: colors.accent,
    neutral: colors.textMuted,
    warning: '#D97706',
    danger: colors.negative,
  }[tone];

  return (
    <View
      className={`shrink-0 items-center justify-center rounded-full ${background}`}
      style={{ width: size, height: size }}
    >
      <DecorativeIcon name={name} size={Math.round(size * 0.48)} color={color} />
    </View>
  );
}

export function IconButton({
  ref,
  nativeID,
  name,
  label,
  onPress,
  tone = 'neutral',
  disabled = false,
  className = '',
}: {
  ref?: Ref<View>;
  nativeID?: string;
  name: IconName;
  label: string;
  onPress: () => void;
  tone?: 'neutral' | 'accent' | 'danger';
  disabled?: boolean;
  className?: string;
}) {
  const { colors } = useTheme();
  const surface = {
    neutral:
      'border-ink-200 bg-white hover:bg-ink-50 active:bg-ink-100 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800',
    accent:
      'border-mint-200 bg-mint-50 hover:bg-mint-100 active:bg-mint-200 dark:border-mint-900 dark:bg-mint-950 dark:hover:bg-mint-900',
    danger:
      'border-red-200 bg-red-50 hover:bg-red-100 active:bg-red-200 dark:border-red-900 dark:bg-red-950/40 dark:hover:bg-red-950/70',
  }[tone];
  const color = {
    neutral: colors.textMuted,
    accent: colors.accent,
    danger: colors.negative,
  }[tone];

  return (
    <Pressable
      ref={ref}
      nativeID={nativeID}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`h-11 w-11 ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] shrink-0 items-center justify-center rounded-xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 focus-visible:ring-offset-2 dark:focus-visible:ring-offset-ink-950 ${surface} ${
        disabled ? 'opacity-40' : ''
      } ${className}`}
    >
      <DecorativeIcon name={name} size={18} color={color} />
    </Pressable>
  );
}

export function Skeleton({
  className = '',
  rounded = 'xl',
}: {
  className?: string;
  rounded?: 'full' | 'xl' | '2xl';
}) {
  const motion = useMotionAllowed();
  const [pulse] = useState(() => new Animated.Value(0.62));
  useEffect(() => {
    if (!motion) {
      pulse.setValue(0.62);
      return;
    }
    const timing = (toValue: number) => Animated.timing(pulse, {
      toValue, duration: 800, easing: Easing.inOut(Easing.cubic),
      useNativeDriver: Platform.OS !== 'web', isInteraction: false,
    });
    const animation = Animated.loop(Animated.sequence([timing(0.84), timing(0.42)]));
    animation.start();
    return () => animation.stop();
  }, [motion, pulse]);

  const radius = {
    full: 'rounded-full',
    xl: 'rounded-xl',
    '2xl': 'rounded-2xl',
  }[rounded];

  return (
    <AnimatedView
      aria-hidden
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      className={`bg-ink-200 dark:bg-ink-800 ${radius} ${className}`}
      style={{ opacity: pulse }}
    />
  );
}

export function Body({
  children,
  muted = false,
  className = '',
}: {
  children: ReactNode;
  muted?: boolean;
  className?: string;
}) {
  const tone = muted
    ? 'text-ink-500 dark:text-ink-400'
    : 'text-ink-900 dark:text-ink-100';

  return <Text className={`text-base ${tone} ${className}`}>{children}</Text>;
}

/**
 * Money is tabular so columns of figures line up.
 *
 * Colour defaults to off. It means "this is money coming in", which is true of
 * a transaction amount but not of a balance — colourising by default turned
 * every asset balance and the liabilities total green.
 */
export function Money({
  cents,
  currency = 'USD',
  size = 'base',
  colorize = 'none',
  hideCents = false,
  className = '',
}: {
  cents: Cents | null;
  currency?: string;
  size?: 'sm' | 'base' | 'lg' | 'xl';
  colorize?: 'none' | 'income-only' | 'both';
  hideCents?: boolean;
  className?: string;
}) {
  const sizes = {
    sm: 'text-sm',
    base: 'text-base',
    lg: 'text-xl',
    xl: 'text-4xl',
  } as const;

  if (cents === null || !Number.isSafeInteger(cents)) {
    return <Text className="min-w-0 max-w-full shrink text-sm text-ink-600 dark:text-ink-300" accessibilityLabel="Amount outside the supported range">Out of range</Text>;
  }

  let tone = 'text-ink-900 dark:text-ink-50';

  if (colorize === 'income-only' && cents > 0) {
    tone = 'text-positive dark:text-emerald-400';
  } else if (colorize === 'both') {
    tone =
      cents >= 0
        ? 'text-positive dark:text-emerald-400'
        : 'text-negative dark:text-red-400';
  }

  const amount = formatMoney(cents, { currency });
  return (
    <Text
      accessibilityLabel={amount}
      className={`min-w-0 max-w-full shrink font-semibold tabular-nums web:[overflow-wrap:anywhere] ${sizes[size]} ${tone} ${className}`}
    >
      {hideCents ? formatMoney(cents, { currency, hideCents }) : amount}
    </Text>
  );
}

// Header actions and forms have different layouts but share one primary treatment.
export const primarySurface = 'bg-mint-800 hover:bg-mint-700 active:bg-mint-950 dark:bg-mint-200 dark:hover:bg-mint-100 dark:active:bg-mint-300';
export const primaryText = 'text-white dark:text-mint-950';
export const primaryInsetFocus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200 dark:focus-visible:ring-mint-950';

export function Button({
  label,
  accessibilityLabel = label,
  accessibilityHint,
  describedBy,
  onPress,
  variant = 'primary',
  compact = false,
  disabled = false,
  loading = false,
  expanded,
  className = '',
  ref,
}: {
  label: string;
  accessibilityHint?: string;
  describedBy?: string;
  accessibilityLabel?: string;
  onPress: (event: GestureResponderEvent) => void;
  ref?: Ref<View>;
  variant?: 'primary' | 'secondary' | 'danger' | 'ghost';
  /** Use a shorter label line and narrower padding in toolbars. Keep the full touch target. */
  compact?: boolean;
  disabled?: boolean;
  loading?: boolean;
  expanded?: boolean;
  className?: string;
}) {
  const { colors } = useTheme();
  const progressColor = {
    primary: colors.onPrimary, secondary: colors.text, danger: '#fff', ghost: colors.accent,
  }[variant];
  const surface = {
    primary: `${primarySurface} shadow-sm shadow-mint-950/10`,
    secondary:
      'bg-white dark:bg-ink-800 border border-ink-300 dark:border-ink-700 hover:bg-ink-50 dark:hover:bg-ink-700 active:bg-ink-100 dark:active:bg-ink-600',
    danger: 'bg-negative hover:opacity-90 active:opacity-80',
    ghost:
      'hover:bg-ink-100 active:bg-ink-200 dark:hover:bg-ink-800 dark:active:bg-ink-700',
  }[variant];

  const labelStyle = {
    primary: primaryText,
    secondary: 'text-ink-900 dark:text-ink-50',
    danger: 'text-white',
    ghost: 'text-mint-600 dark:text-mint-400',
  }[variant];

  const isInactive = disabled || loading;

  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityHint={accessibilityHint}
      {...(Platform.OS === 'web' && describedBy ? { 'aria-describedby': describedBy } : {})}
      accessibilityLabel={accessibilityLabel}
      accessibilityState={{ disabled: isInactive, busy: loading, ...(expanded == null ? {} : { expanded }) }}
      aria-expanded={expanded}
      aria-busy={loading}
      disabled={isInactive}
      onPress={onPress}
      className={`min-h-12 min-w-11 ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] max-w-full rounded-full items-center justify-center flex-row ${compact ? 'px-2' : 'px-5'} py-2.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 focus-visible:ring-offset-2 dark:focus-visible:ring-mint-300 dark:focus-visible:ring-offset-ink-950 ${surface} ${
        disabled && !loading ? 'opacity-50' : ''
      } ${className}`}
    >
      {/* Keep the label in layout so adjacent actions stay put during a request. */}
      <Text className={`min-w-0 shrink text-center ${compact ? 'text-sm' : 'text-base'} font-display web:font-bold web:[overflow-wrap:anywhere] ${labelStyle} ${loading ? 'opacity-0' : ''}`}>
        {label}
      </Text>
      {loading ? (
        <View pointerEvents="none" aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
          className="absolute inset-0 items-center justify-center">
          <ProgressIndicator color={progressColor} />
        </View>
      ) : null}
    </Pressable>
  );
}

export function Field({
  label,
  error,
  description,
  accessory,
  submitBehavior,
  compact = false,
  className = '',
  ...props
}: TextInputProps & {
  ref?: Ref<TextInput> | undefined;
  label?: string;
  error?: string;
  description?: string;
  accessory?: ReactNode;
  compact?: boolean;
  className?: string;
}) {
  const messageId = useId();
  const message = error || description;
  const { colors } = useTheme();
  const surface = props.readOnly || props.editable === false ? 'bg-ink-100 dark:bg-ink-800' : 'bg-white dark:bg-ink-900';
  const border = error ? 'border-negative dark:border-red-300' : 'border-field-outline focus:border-mint-600 dark:focus:border-mint-300';
  const spacing = compact ? 'min-h-[44px] w-full min-w-0 px-[10px] py-[8px]'
    : 'min-h-12 px-4 py-2.5';
  const input = (
    <TextInput
      accessibilityLabel={label || props.placeholder}
      accessibilityHint={message}
      placeholderTextColor={colors.textMuted}
      {...(Platform.OS === 'web' && message ? { 'aria-describedby': messageId } : {})}
      {...(Platform.OS === 'web' && error ? { 'aria-invalid': true } : {})}
      className={`${spacing} ios:min-h-[48px] android:min-h-[48px] rounded-2xl border ios:focus:border-2 android:focus:border-2 text-base text-ink-900 dark:text-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 focus-visible:ring-offset-2 focus-visible:ring-offset-white dark:focus-visible:ring-mint-300 dark:focus-visible:ring-offset-ink-900 ${surface} ${border}`}
      {...props}
      {...formSubmitProps(Platform.OS, submitBehavior)}
    />
  );
  return (
    <View className={className}>
      {label ? (
        <Text className={`text-sm font-medium text-ink-600 dark:text-ink-300 ${compact ? 'mb-[6px]' : 'mb-1.5'}`}>
          {label}
        </Text>
      ) : null}

      {/* A search field must keep the same native input and caret when its
          clear button appears on the first keystroke or disappears at zero. */}
      {props.role === 'searchbox' || accessory ? (
        <View className={`flex-row items-center ${compact ? 'gap-[8px]' : 'gap-2'}`}>
          <View className="min-w-0 flex-1">{input}</View>
          {accessory}
        </View>
      ) : input}

      {message ? (
        <Text nativeID={messageId} {...(error ? { accessibilityRole: 'alert', accessibilityLiveRegion: 'polite' } as const : {})}
          className={`mt-1.5 text-sm leading-5 ${error ? 'text-negative dark:text-red-300' : 'text-ink-600 dark:text-ink-300'}`}>
          {message}
        </Text>
      ) : null}
    </View>
  );
}

export function EmptyState({
  icon,
  title,
  message,
  action,
}: {
  icon: IconName;
  title: string;
  message: string;
  action?: ReactNode;
}) {
  const { colors } = useTheme();
  return (
    <View className="w-full max-w-[500px] items-center justify-center self-center px-5 py-9 sm:px-8 sm:py-12">
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
        className="mb-4 h-14 w-14 items-center justify-center rounded-full bg-mint-50 dark:bg-mint-950">
        <Ionicons name={icon} size={26} color={colors.accent} />
      </View>
      <Text accessibilityRole="header" aria-level={2} className="text-center text-xl font-display web:font-bold leading-7 tracking-tight text-ink-900 dark:text-ink-50">
        {title}
      </Text>
      <Text className="mt-2 max-w-sm text-center text-sm leading-5 text-ink-600 dark:text-ink-300">
        {message}
      </Text>
      {action ? <View className="mt-5 max-w-full">{action}</View> : null}
    </View>
  );
}

function ProgressIndicator({ color, label }: { color: string; label?: string }) {
  const motion = useMotionAllowed(Platform.OS === 'web');
  return <ActivityIndicator color={color} accessibilityLabel={label}
    animating={Platform.OS !== 'web' || motion} hidesWhenStopped={false} />;
}

export function Loading({ label }: { label?: string }) {
  const { colors } = useTheme();
  return (
    <View className="flex-1 items-center justify-center py-16">
      <ProgressIndicator color={colors.accent} label={label ?? 'Loading'} />
      {label ? (
        <Text className="text-sm text-ink-500 dark:text-ink-400 mt-3">
          {label}
        </Text>
      ) : null}
    </View>
  );
}

export function ErrorNotice({
  message,
  messageRef,
  liveRegion = 'polite',
  onRetry,
  retryRef,
}: {
  message: string;
  messageRef?: Ref<Text>;
  liveRegion?: 'none' | 'polite';
  onRetry?: () => void;
  retryRef?: Ref<View>;
}) {
  return (
    <View className="m-4 p-4 rounded-xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900">
      <Text ref={messageRef} accessibilityRole="alert" accessibilityLiveRegion={liveRegion}
        className="text-sm text-red-700 dark:text-red-300">{message}</Text>
      {onRetry ? (
        <Pressable ref={retryRef} accessibilityRole="button" onPress={onRetry} className="mt-1 min-h-11 ios:min-h-[44px] android:min-h-[48px] justify-center self-start rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-red-700 dark:focus-visible:ring-red-300">
          <Text className="text-sm font-semibold text-red-700 dark:text-red-300">
            Try again
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

export function Row({
  children,
  ref,
  onPress,
  className = '',
}: {
  children: ReactNode;
  ref?: Ref<View>;
  onPress?: (event: GestureResponderEvent) => void;
  className?: string;
}) {
  const content = (
    <View
      ref={onPress ? undefined : ref}
      className={`flex-row items-center px-4 py-3 gap-3 ${className}`}
    >
      {children}
    </View>
  );

  if (!onPress) return content;

  return (
    <Pressable
      ref={ref}
      onPress={onPress}
      accessibilityRole="button"
      className="hover:bg-ink-50 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 dark:hover:bg-ink-800/70 dark:active:bg-ink-800"
    >
      {content}
    </Pressable>
  );
}

export function Divider() {
  return <View className="h-px bg-ink-200 dark:bg-ink-800 ml-4" />;
}

/** Keep the close control and title together when the action needs a second row. */
export function ModalHeader({
  title,
  titleRef,
  headingLevel = 1,
  subtitle,
  onClose,
  backLabel,
  closeDisabled,
  action,
}: {
  title: string;
  titleRef?: Ref<Text>;
  headingLevel?: 1 | 2 | 3;
  subtitle?: string;
  onClose: () => void;
  backLabel?: string;
  closeDisabled?: boolean | undefined;
  action?: { label: string; onPress: () => void; disabled?: boolean };
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const [headerWidth, setHeaderWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const compact = (headerWidth || width) / Math.max(1, fontScale, webTextScale) < 320;
  const stacked = compact && Boolean(action);
  const backIcon = I18nManager?.isRTL ? 'arrow-forward' : 'arrow-back';

  return (
    <View onLayout={({ nativeEvent }) => setHeaderWidth(nativeEvent.layout.width)}
      className={`shrink-0 border-b border-ink-200/90 bg-white/95 dark:border-ink-800 dark:bg-ink-900/95
        ${compact ? 'gap-[8px] px-[12px] py-[6px]' : 'min-h-[64px] gap-[12px] px-[16px] py-[10px]'}
        ${stacked ? '' : 'flex-row items-center'}`}>
      {Platform.OS === 'web' ? (
        <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      <View className={`min-w-0 flex-row items-center ${compact ? 'gap-[8px]' : 'gap-[12px]'} ${stacked ? 'w-full' : 'flex-1'}`}>
        <Pressable
          onPress={onClose}
          disabled={closeDisabled}
          accessibilityState={{ disabled: closeDisabled }}
          accessibilityRole="button"
          accessibilityLabel={backLabel ?? `Close ${title}`}
          className={`h-[44px] w-[44px] ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-ink-50 hover:bg-ink-100 active:bg-ink-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-800 dark:hover:bg-ink-700 ${closeDisabled ? 'opacity-50' : ''}`}
        >
          <DecorativeIcon name={backLabel ? backIcon : 'close'} size={21} color={colors.textMuted} />
        </Pressable>
        <View className="min-w-0 flex-1">
          <Text
            ref={titleRef}
            tabIndex={titleRef ? -1 : undefined}
            accessibilityRole="header"
            aria-level={headingLevel}
            className="text-base font-semibold text-ink-900 dark:text-ink-50 web:!leading-[1.25] web:[overflow-wrap:anywhere]"
          >
            {title}
          </Text>
          {subtitle ? <Text className="mt-[2px] text-xs text-ink-600 dark:text-ink-400 web:!leading-[1.25] web:[overflow-wrap:anywhere]">
            {subtitle}
          </Text> : null}
        </View>
      </View>
      {action ? (
        <Pressable
          onPress={action.onPress}
          disabled={action.disabled}
          accessibilityRole="button"
          accessibilityLabel={action.label}
          accessibilityState={{ disabled: action.disabled }}
          className={`min-h-[44px] min-w-[44px] android:min-h-[48px] android:min-w-[48px] shrink-0 items-center justify-center rounded-full px-[12px] py-[6px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500
            ${stacked ? 'max-w-full self-end' : 'max-w-[40%]'} ${
            action.disabled
              ? 'bg-ink-100 dark:bg-ink-800'
              : `${primarySurface} shadow-sm shadow-mint-950/10`
          }`}
        >
          <Text
            className={`min-w-0 max-w-full shrink text-center text-sm font-display web:font-bold web:!leading-[1.25] web:[overflow-wrap:anywhere] ${
              action.disabled
                ? 'text-ink-500 dark:text-ink-400'
                : primaryText
            }`}
          >
            {action.label}
          </Text>
        </Pressable>
      ) : null}
    </View>
  );
}

/** Horizontal single-choice control, used for type pickers and date ranges. */
export function SegmentedControl<T extends string>({
  selectedRef,
  options,
  columns,
  value,
  onChange,
  disabled = false,
  compact = false,
  className = '',
}: {
  selectedRef?: Ref<View>;
  options: Array<{ value: T; label: string }>;
  /** Force balanced rows for large text or a narrow container. */
  columns?: 1 | 2;
  disabled?: boolean;
  compact?: boolean;
  value: T;
  onChange: (value: T) => void;
  className?: string;
}) {
  const spacing = compact ? 'min-h-[44px] min-w-[44px] px-[6px] py-[6px]'
    : `min-h-11 min-w-11 ${!columns && options.length >= 4 ? 'px-0.5 sm:px-1.5' : 'px-1.5'} py-2`;
  return (
    <View
      className={`flex-row flex-wrap bg-ink-100 dark:bg-ink-800 rounded-xl ${compact ? 'p-[4px]' : 'p-1'} ${className}`}
    >
      {options.map((option) => {
        const selected = option.value === value;

        return (
          <Pressable
            key={option.value}
            ref={selected ? selectedRef : undefined}
            onPress={() => onChange(option.value)}
            disabled={disabled}
            accessibilityRole="button"
            accessibilityLabel={option.label}
            accessibilityState={{ selected, disabled }}
            aria-pressed={selected}
            className={`${columns === 1 ? 'w-full' : columns === 2 ? 'w-1/2' : 'flex-1'} justify-center rounded-lg items-center ${spacing} ${segmentSurface(selected)}`}
          >
            <Text
              className={`min-w-0 max-w-full text-center text-sm font-medium web:[overflow-wrap:anywhere] ${segmentLabel(selected)}`}
            >
              {option.label}
            </Text>
          </Pressable>
        );
      })}
    </View>
  );
}

export function SettingRow({
  label,
  description,
  leading,
  right,
  onPress,
}: {
  label: string;
  description?: string;
  leading?: ReactNode;
  right?: ReactNode;
  onPress?: () => void;
}) {
  return (
    <Row onPress={onPress}>
      {leading}
      <View className="flex-1">
        <Text className="text-base text-ink-900 dark:text-ink-50">{label}</Text>
        {description ? (
          <Text className="text-sm text-ink-500 dark:text-ink-400 mt-0.5">
            {description}
          </Text>
        ) : null}
      </View>
      {right}
    </Row>
  );
}

export function Badge({
  label,
  tone = 'neutral',
}: {
  label: string;
  tone?: 'neutral' | 'warning' | 'accent' | 'danger';
}) {
  const styles = {
    neutral: 'bg-ink-100 dark:bg-ink-800 text-ink-600 dark:text-ink-300',
    warning: 'bg-amber-100 dark:bg-amber-950 text-amber-700 dark:text-amber-300',
    accent: 'bg-mint-100 dark:bg-mint-900 text-mint-700 dark:text-mint-200',
    danger: 'bg-red-100 dark:bg-red-950 text-red-700 dark:text-red-300',
  }[tone];

  return (
    <Text
      numberOfLines={1}
      // shrink-0: in a flex row a Text will happily compress to one word per
      // line, which turned "Reconnect" into a two-line blob on a phone.
      className={`shrink-0 text-xs font-semibold px-2 py-0.5 rounded-full overflow-hidden ${styles}`}
    >
      {label}
    </Text>
  );
}
