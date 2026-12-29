import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { useCallback, useRef, type ReactNode, type Ref, type RefObject } from 'react';
import Ionicons from '@expo/vector-icons/Ionicons';
import { Link, useFocusEffect } from 'expo-router';
import {
  AccessibilityInfo, ActivityIndicator, Keyboard, KeyboardAvoidingView, Platform, Pressable, ScrollView,
  Text, useWindowDimensions, View,
} from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';
import Svg, { Circle, Defs, Ellipse, LinearGradient, Path, Rect, Stop } from 'react-native-svg';

import { MinteaLockup, MinteaMark } from '../BrandMark';
import { DecorativeIcon } from '../ui';
import { useTheme } from '../../lib/theme';
import { authKeyboardSubmission } from '../../lib/authFlow';
import { useMotionAllowed } from '../../lib/useMotionAllowed';
import { useUnobscuredWindowHeight } from '../../lib/useUnobscuredWindowHeight';

type Icon = React.ComponentProps<typeof Ionicons>['name'];
export type NativeAuthHome = { disabled: boolean; onPress?: (() => void) | undefined };

export const authKeyboardSubmit = authKeyboardSubmission(Platform.OS);
// The shared Field keeps its scalable font. Limit fixed layout geometry to narrow web forms.
export const narrowAuthField = 'web:[&_input]:!min-h-[48px] web:[&_input]:!px-[12px] web:[&_input]:!py-[4px]';

export function dismissNativeAuthKeyboard() {
  if (Platform.OS !== 'web') Keyboard.dismiss();
}

export function AuthFrame({ title, headingNotice, description, announceDescription, glyph, nativeHome, compact = false, narrowWebForm = false,
  layoutHeight, webFocus, children }: {
  title: string;
  headingNotice?: string | null;
  description?: string | undefined;
  announceDescription?: boolean;
  glyph?: Icon;
  nativeHome?: NativeAuthHome | undefined;
  compact?: boolean;
  narrowWebForm?: boolean;
  layoutHeight?: number;
  webFocus?: RefObject<View | null> | undefined;
  children?: ReactNode;
}) {
  const { width, height } = useWindowDimensions();
  const measuredHeight = useUnobscuredWindowHeight(width, height, layoutHeight === undefined);
  const frameHeight = layoutHeight ?? measuredHeight;
  const heading = useRef<Text>(null);
  const form = useRef<View>(null);
  useFocusEffect(useCallback(() => {
    const frame = requestAnimationFrame(() => {
      if (!heading.current) return;
      if (Platform.OS === 'web') {
        const active = document.activeElement;
        // The first frame may run after a reader has already focused a field,
        // button or link. Moving focus then would send Enter to the heading.
        if (form.current instanceof HTMLElement && active instanceof HTMLElement &&
            form.current.contains(active) && (active.tabIndex >= 0 || active.matches('input, textarea'))) return;
        (webFocus?.current ?? heading.current).focus();
      } else AccessibilityInfo.sendAccessibilityEvent(heading.current, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [title, webFocus]));
  const isDesktop = Platform.OS === 'web' && width >= 940 && frameHeight >= 570;
  const isShort = frameHeight < 720;
  const isNative = Platform.OS !== 'web';
  const homeDisabled = isNative && nativeHome?.disabled === true;

  return (
    <SafeAreaView
      edges={['top', 'bottom', 'left', 'right']}
      className="flex-1 bg-ink-50 dark:bg-ink-950"
    >
      <View className="flex-1 flex-row">
        <KeyboardAvoidingView
          behavior={Platform.OS === 'ios' ? 'padding' : undefined}
          className="min-w-0 flex-1"
        >
          <ScrollView
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}
            contentContainerClassName="grow"
          >
            <View className={`grow ${narrowWebForm ? 'px-[16px] py-[12px]' : isDesktop ? 'px-10 py-7'
              : `px-4 sm:px-6 ${compact ? 'py-3' : 'py-4'}`}`}>
              <View className={`flex-row flex-wrap items-center justify-between ${narrowWebForm ? 'gap-[8px]' : 'gap-3'}`}>
                {narrowWebForm ? (
                  <View className="max-w-full flex-row items-center gap-[8px]">
                    <View aria-hidden className="shrink-0"><MinteaMark size={32} /></View>
                    <Text className="min-w-0 shrink text-[1.125rem] font-bold leading-[1.15] tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">Mintea</Text>
                  </View>
                ) : <MinteaLockup compact />}
                {!isNative || nativeHome ? (
                  <Link href="/" dismissTo asChild>
                    <Pressable
                      {...(isNative && nativeHome?.onPress ? { onPress: nativeHome.onPress } : {})}
                      accessibilityRole="link"
                      accessibilityLabel="Home"
                      disabled={homeDisabled}
                      accessibilityState={{ disabled: homeDisabled }}
                      className={`ios:min-h-[44px] android:min-h-[48px] flex-row items-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${
                        narrowWebForm ? 'min-h-[44px] min-w-[44px] max-w-full gap-[6px] px-[8px]' : 'min-h-11 gap-1.5 px-2'
                      } ${homeDisabled ? 'opacity-60' : ''}`}
                    >
                      <DecorativeIcon name="arrow-back" size={15} color="#138661" />
                      <Text className={`text-sm font-semibold text-ink-600 dark:text-ink-300 ${narrowWebForm ? 'min-w-0 shrink leading-[1.2] web:[overflow-wrap:anywhere]' : ''}`}>
                        Home
                      </Text>
                    </Pressable>
                  </Link>
                ) : null}
              </View>
              <View ref={form} role={isNative ? undefined : 'main'}
                className={`w-full max-w-[410px] grow self-center ${narrowWebForm ? 'pt-[12px] pb-[16px]'
                  : compact ? 'pt-3 pb-4' : isShort ? 'pt-5 pb-4' : 'justify-center py-8'}`}>
                <View className={`gap-3 ${isShort ? 'flex-row items-center' : ''}`}>
                  {glyph ? <AuthGlyph name={glyph} compact={isShort} /> : null}
                  <Text ref={heading} accessibilityRole="header" aria-level={1} tabIndex={-1}
                    accessibilityLabel={Platform.OS === 'ios' && headingNotice ? `${title}. ${headingNotice}` : undefined}
                    className={`min-w-0 shrink font-semibold tracking-tight text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere] web:focus-visible:outline-none ${
                      narrowWebForm ? 'text-[calc(16px_+_0.75rem)] leading-[1.1]' : compact ? 'text-[28px] leading-8'
                        : isDesktop && !isShort ? 'text-5xl leading-[1.08]' : 'text-[32px] leading-[37px]'
                    }`}>
                    {title}
                  </Text>
                </View>
                {description ? (
                  <Text {...(announceDescription ? { accessibilityRole: 'alert' as const, accessibilityLabel: `${title}. ${description}` } : {})}
                    className="mt-2 text-base leading-6 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">
                    {description}
                  </Text>
                ) : null}
                <View className={narrowWebForm ? 'mt-[12px] gap-[10px]' : compact ? 'mt-3 gap-2.5' : isShort ? 'mt-4 gap-3' : 'mt-6 gap-4'}>{children}</View>
              </View>
            </View>
          </ScrollView>
        </KeyboardAvoidingView>
        {isDesktop ? <BrandPanel /> : null}
      </View>
    </SafeAreaView>
  );
}

function AuthGlyph({ name, compact }: { name: Icon; compact: boolean }) {
  const { colors } = useTheme();
  return (
    <View className={`shrink-0 items-center justify-center rounded-xl bg-mint-100 dark:bg-mint-900 ${compact ? 'h-10 w-10' : 'h-12 w-12'}`}>
      <DecorativeIcon name={name} size={compact ? 20 : 23} color={colors.accent} />
    </View>
  );
}

function BrandPanel() {
  return (
    <View
      accessibilityElementsHidden
      importantForAccessibility="no-hide-descendants"
      aria-hidden
      className="my-4 mr-4 w-[51%] overflow-hidden rounded-[36px] border border-mint-900 bg-mint-950"
    >
      <View className="flex-1 items-center justify-center px-8 py-7">
        <View className="w-full max-w-[580px] flex-1">
          <Svg width="100%" height="100%" viewBox="0 0 560 460">
            <Defs>
              <LinearGradient id="authLeaf" x1="12%" y1="90%" x2="88%" y2="8%">
                <Stop stopColor="#087258" />
                <Stop offset=".56" stopColor="#38B78E" />
                <Stop offset="1" stopColor="#B4F4D8" />
              </LinearGradient>
              <LinearGradient id="authFold" x1="0%" y1="100%" x2="100%" y2="0%">
                <Stop stopColor="#37CFA2" stopOpacity=".92" />
                <Stop offset="1" stopColor="#106047" stopOpacity=".78" />
              </LinearGradient>
              <LinearGradient id="authCircuit" x1="0%" y1="100%" x2="100%" y2="0%">
                <Stop stopColor="#56A990" stopOpacity=".18" />
                <Stop offset=".6" stopColor="#8AE8C8" stopOpacity=".78" />
                <Stop offset="1" stopColor="#C2F5DD" stopOpacity=".25" />
              </LinearGradient>
              <LinearGradient id="authMoon" x1="0%" y1="85%" x2="100%" y2="0%">
                <Stop stopColor="#9D744C" />
                <Stop offset="1" stopColor="#E5BA8C" />
              </LinearGradient>
            </Defs>
            <Ellipse cx="281" cy="230" rx="236" ry="178" stroke="#285A4A" fill="none" />
            <Ellipse cx="281" cy="230" rx="198" ry="145" stroke="#235142" fill="none" />
            <Ellipse cx="281" cy="230" rx="158" ry="115" stroke="#214C3F" fill="none" />
            <Path d="M85 230H475 M281 52V408" stroke="#2B574B" strokeOpacity=".55" strokeDasharray="3 7" />
            <Circle cx="389" cy="124" r="42" fill="url(#authMoon)" />
            <Circle cx="389" cy="124" r="51" stroke="#B6A080" strokeOpacity=".47" fill="none" />
            <Path
              d="M139 338C145 254 180 184 248 136C299 100 363 86 425 88C416 168 391 249 327 302C276 344 214 361 139 338Z"
              fill="url(#authLeaf)"
            />
            <Path
              d="M139 338C233 300 297 250 346 185L425 88C418 174 388 250 327 302C270 349 209 358 139 338Z"
              fill="url(#authFold)"
            />
            <Path
              d="M105 369C187 339 239 312 302 253C349 209 387 147 425 88M218 318C237 267 243 221 238 177M279 274C307 273 334 266 361 254M324 227C332 202 333 172 328 143"
              stroke="#D1FFE7" strokeOpacity=".78" strokeWidth="1.9" fill="none" strokeLinecap="round"
            />
            <Path
              d="M60 342H100Q108 342 114 334L150 289Q157 280 166 280H197M330 351H380Q389 351 395 343L425 307Q431 299 440 299H502M62 154H116Q124 154 129 161L157 193"
              stroke="url(#authCircuit)" strokeWidth="1.7" fill="none" strokeLinecap="round"
            />
            <Circle cx="60" cy="342" r="4" fill="#80D8B7" />
            <Circle cx="330" cy="351" r="4" fill="#80D8B7" />
            <Circle cx="502" cy="299" r="4" fill="#80D8B7" />
            <Circle cx="62" cy="154" r="3" fill="#80D8B7" />
            <Rect x="433" y="229" width="6" height="6" rx="1" transform="rotate(45 436 232)" fill="#C1F9E0" />
            <Rect x="126" y="227" width="6" height="6" rx="1" transform="rotate(45 129 230)" fill="#C1F9E0" />
          </Svg>
        </View>
        <View className="w-full max-w-[510px] pb-8 pt-2">
          <Text className="text-[46px] font-semibold leading-[1.05] tracking-tight text-mint-50">
            Your money,{'\n'}in focus.
          </Text>
          <Text className="mt-4 max-w-[340px] text-base leading-6 text-mint-200">
            Accounts, spending, and net worth in one place.
          </Text>
        </View>
      </View>
    </View>
  );
}

export function AuthButton({ label, onPress, icon, secondary = false, loading = false, disabled = false, narrowWebForm = false, ref }: {
  ref?: Ref<View> | undefined;
  label: string;
  onPress: () => void;
  icon?: Icon;
  secondary?: boolean;
  loading?: boolean;
  disabled?: boolean;
  narrowWebForm?: boolean;
}) {
  const { colors } = useTheme();
  const motion = useMotionAllowed(loading);
  return (
    <Pressable
      ref={ref}
      accessibilityRole="button"
      accessibilityLabel={label}
      accessibilityState={{ busy: loading, disabled: disabled || loading }}
      aria-busy={loading}
      disabled={disabled || loading}
      onPress={onPress}
      className={`min-h-[54px] flex-row items-center justify-center rounded-2xl border focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 focus-visible:ring-offset-2 dark:focus-visible:ring-mint-300 dark:focus-visible:ring-offset-ink-950 ${
        narrowWebForm ? 'gap-[8px] px-[14px] py-[8px]' : 'gap-2 px-4 py-3'
      } ${
        secondary
          ? 'border-ink-300 bg-white hover:bg-ink-50 active:bg-ink-100 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800'
          : 'border-mint-700 bg-mint-700 hover:bg-mint-800 active:bg-mint-900 dark:border-mint-300 dark:bg-mint-300 dark:hover:bg-mint-200 dark:active:bg-mint-100'
      } ${disabled || loading ? 'opacity-60' : ''}`}
    >
      {loading ? <ActivityIndicator size="small" color={secondary ? colors.accent : colors.surface}
        animating={motion} hidesWhenStopped={false} aria-hidden accessibilityElementsHidden
        importantForAccessibility="no-hide-descendants" /> : null}
      {icon && !loading ? (
        <Ionicons
          name={icon}
          size={19}
          color={secondary ? colors.text : colors.surface}
          accessible={false}
        />
      ) : null}
      <Text className={`min-w-0 shrink text-center text-base font-semibold web:[overflow-wrap:anywhere] ${narrowWebForm ? 'leading-[1.2]' : ''} ${
        secondary ? 'text-ink-950 dark:text-ink-50' : 'text-white dark:text-mint-950'
      }`}>
        {label}
      </Text>
    </Pressable>
  );
}

export function AuthTextButton({ label, onPress, disabled = false, className = '' }: {
  label: string;
  onPress: () => void;
  disabled?: boolean;
  className?: string | undefined;
}) {
  return (
    <Pressable
      accessibilityRole="button"
      accessibilityState={{ disabled }}
      disabled={disabled}
      onPress={onPress}
      className={`min-h-11 max-w-full ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] justify-center rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300 ${className}`}
    >
      <Text className={`text-center text-sm font-semibold web:[overflow-wrap:anywhere] ${
        disabled ? 'text-ink-600 dark:text-ink-300' : 'text-mint-800 dark:text-mint-300'
      }`}>
        {label}
      </Text>
    </Pressable>
  );
}

export function AuthResourceLinks({ disabled = false, helpHref = '/help' }: {
  disabled?: boolean;
  helpHref?: AuthResourceHref;
}) {
  return (
    <View className="flex-row flex-wrap justify-center gap-x-3">
      <AuthResourceLink href={helpHref} label="Help" disabled={disabled} />
      <AuthResourceLink href="/privacy" label="Privacy policy" disabled={disabled} />
      {Platform.OS !== 'web' ? <AuthResourceLink href="/terms" label="Connect terms" disabled={disabled} /> : null}
      <AuthResourceLink href="/delete-account" label="Delete account" disabled={disabled} />
    </View>
  );
}

type AuthResourceHref = '/help' | '/privacy' | '/terms' | '/delete-account' | {
  pathname: '/help';
  params: { topic: 'authenticator' | 'restore-sign-in' | 'sign-in'; from?: 'verification'; task?: string };
};

export function AuthResourceLink({ href, label, disabled = false }: { href: AuthResourceHref; label: string; disabled?: boolean }) {
  const control = (
    <Pressable accessibilityRole="link" accessibilityLabel={label} accessibilityState={{ disabled }} disabled={disabled}
      onPress={dismissNativeAuthKeyboard}
      className="min-h-11 min-w-11 ios:min-h-[44px] android:min-h-[48px] ios:min-w-[44px] android:min-w-[48px] max-w-full justify-center rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300">
      <Text className={`text-center text-sm font-semibold ${disabled ? 'text-ink-600 dark:text-ink-300' : 'text-mint-800 dark:text-mint-300'}`}>
        {label}
      </Text>
    </Pressable>
  );
  return disabled ? control : <Link href={href} push asChild>{control}</Link>;
}

export function AuthNotice({ children, error = false, readWithHeading = false }: {
  children: ReactNode;
  error?: boolean;
  readWithHeading?: boolean;
}) {
  const { colors } = useTheme();
  // Keep the live text mounted before a keyboard submission completes.
  // An empty announcement takes no layout space and has no visible frame.
  const waiting = Platform.OS === 'web' && !error && children === '';
  return (
    <View accessibilityElementsHidden={Platform.OS === 'ios' && readWithHeading}
      className={waiting ? 'absolute h-px w-px overflow-hidden' : `flex-row items-start gap-2.5 rounded-xl border p-3 ${
        error
          ? 'border-red-200 bg-red-50 dark:border-red-900 dark:bg-red-950/40'
          : 'border-mint-200 bg-mint-50 dark:border-mint-900 dark:bg-mint-950'
      }`}>
      {waiting ? null : <DecorativeIcon
        name={error ? 'alert-circle-outline' : 'information-circle-outline'}
        size={18}
        color={error ? colors.negative : colors.accent}
      />}
      <Text
        accessibilityRole={error ? 'alert' : undefined}
        accessibilityLiveRegion={error ? 'assertive' : 'polite'}
        aria-live={error ? undefined : 'polite'}
        className={`min-w-0 flex-1 text-sm leading-5 ${
          error ? 'text-red-800 dark:text-red-200' : 'text-mint-900 dark:text-mint-200'
        }`}
      >
        {children}
      </Text>
    </View>
  );
}

export function AuthDivider({ label = 'or' }: { label?: string }) {
  return (
    <View className="flex-row items-center gap-3 px-1">
      <View className="h-px flex-1 bg-ink-200 dark:bg-ink-800" />
      <Text className="min-w-0 shrink text-center text-sm text-ink-600 dark:text-ink-300">{label}</Text>
      <View className="h-px flex-1 bg-ink-200 dark:bg-ink-800" />
    </View>
  );
}
