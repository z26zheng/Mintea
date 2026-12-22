import { useCallback, useRef } from 'react';
import { useFocusEffect } from 'expo-router';
import { Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useTheme } from '../lib/theme';
import { Button } from './ui';

export function TransactionFormHeader({ title, subtitle, label, disabled, busy, locked, onClose, onSave, shortcutEnabled = true }: {
  title: string; subtitle?: string; label: string; disabled?: boolean; busy?: boolean; locked?: boolean;
  onClose: () => void; onSave: () => void; shortcutEnabled?: boolean;
}) {
  const { colors } = useTheme();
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
    <View className="min-h-16 shrink-0 flex-row items-center gap-3 border-b border-ink-200/90 px-4 py-3 dark:border-ink-800 sm:px-6">
      <Pressable accessibilityRole="button" accessibilityLabel={`Close ${title}`} disabled={busy || locked} accessibilityState={{ disabled: busy || locked }} onPress={onClose}
        className="h-11 w-11 shrink-0 items-center justify-center rounded-xl border border-ink-200 bg-white hover:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800">
        <Ionicons name="close" size={20} color={colors.textMuted} accessible={false} />
      </Pressable>
      <View className="min-w-0 flex-1">
        <Text accessibilityRole="header" aria-level={1} className="text-[20px] font-semibold leading-6 tracking-tight text-ink-900 dark:text-ink-50 sm:text-[26px] sm:leading-8">{title}</Text>
        {subtitle ? <Text className="text-xs text-ink-600 dark:text-ink-400 sm:text-sm">{subtitle}</Text> : null}
      </View>
      <Button label={label} disabled={disabled || busy || locked} loading={busy} onPress={onSave} />
    </View>
  );
}
