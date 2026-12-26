import { useCallback, useRef, useState, type Ref } from 'react';
import { useFocusEffect } from 'expo-router';
import { Platform, Pressable, Text, useWindowDimensions, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTheme } from '../lib/theme';
import { Button } from './ui';

export function TransactionFormHeader({ title, subtitle, label, disabled, busy, locked, onClose, onSave, saveRef, shortcutEnabled = true }: {
  title: string; subtitle?: string; label: string; disabled?: boolean; busy?: boolean; locked?: boolean;
  onClose: () => void; onSave: () => void; saveRef?: Ref<View>; shortcutEnabled?: boolean;
}) {
  const { colors } = useTheme();
  const { width, fontScale } = useWindowDimensions();
  const [headerWidth, setHeaderWidth] = useState(0);
  const [webTextScale, setWebTextScale] = useState(1);
  const stacked = (headerWidth || width) / Math.max(1, fontScale, webTextScale) < 320;
  const current = useRef({ disabled, busy, locked, onClose, onSave });
  current.current = { disabled, busy, locked, onClose, onSave };
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web' || !shortcutEnabled) return;
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return;
      if (event.key === 'Enter' && (event.metaKey || event.ctrlKey) &&
        !current.current.disabled && !current.current.busy && !current.current.locked) {
        event.preventDefault();
        current.current.onSave();
      }
    };
    // React Native Web closes nested modals on keyup.
    const onRelease = (event: KeyboardEvent) => {
      if (!event.defaultPrevented && !event.isComposing && event.key === 'Escape' &&
        !current.current.busy && !current.current.locked) current.current.onClose();
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('keyup', onRelease);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('keyup', onRelease);
    };
  }, [shortcutEnabled]));
  return (
    <View onLayout={({ nativeEvent }) => setHeaderWidth(nativeEvent.layout.width)}
      className={`shrink-0 flex-row flex-wrap items-center border-b border-ink-200/90 dark:border-ink-800 ${stacked
        ? 'gap-[8px] px-[12px] py-[6px]' : 'min-h-16 gap-3 px-4 py-3 sm:px-6'}`}>
      {Platform.OS === 'web' ? (
        <View pointerEvents="none" aria-hidden className="absolute h-px w-4 opacity-0"
          onLayout={({ nativeEvent }) => setWebTextScale(nativeEvent.layout.width / 16)} />
      ) : null}
      <Pressable accessibilityRole="button" accessibilityLabel={`Close ${title}`} disabled={busy || locked} accessibilityState={{ disabled: busy || locked }} onPress={onClose}
        className="h-[44px] w-[44px] android:h-[48px] android:w-[48px] shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-white hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800">
        <Ionicons name="close" size={20} color={colors.textMuted} accessible={false} aria-hidden />
      </Pressable>
      <View className="min-w-0 flex-1">
        <Text accessibilityRole="header" aria-level={1}
          className="text-[20px] font-semibold leading-6 tracking-tight text-ink-900 dark:text-ink-50 sm:text-[26px] sm:leading-8 web:!text-[1.25rem] sm:web:!text-[1.625rem] web:!leading-[1.2] web:[overflow-wrap:anywhere]">
          {title}
        </Text>
        {subtitle ? <Text className="text-xs text-ink-600 dark:text-ink-400 sm:text-sm">{subtitle}</Text> : null}
      </View>
      <View className={stacked ? 'w-full items-end' : 'max-w-[45%] shrink-0'}>
        <Button ref={saveRef} label={label} disabled={disabled || busy || locked} loading={busy} onPress={onSave}
          className={stacked ? '!px-[12px] !py-[6px] web:!min-h-[44px]' : undefined} />
      </View>
    </View>
  );
}
