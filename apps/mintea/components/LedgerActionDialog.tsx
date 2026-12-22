import type { ReactNode, Ref } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../lib/theme';
import { PickerBackdrop, PickerModal } from './PickerModal';

export function LedgerActionDialog({ title, onClose, children, visible = true, onDismiss, onShow, titleRef,
  contentKey, headingLevel = 2, dismissOnBackdrop = true }: {
  title: string;
  headingLevel?: 2 | 3;
  titleRef?: Ref<Text>;
  contentKey?: string;
  onShow?: () => void;
  onClose: () => void;
  children: ReactNode;
  visible?: boolean;
  onDismiss?: () => void;
  dismissOnBackdrop?: boolean;
}) {
  const { colors } = useTheme();
  const backdrop = `absolute inset-0 ${Platform.OS === 'web' ? 'bg-ink-950/45' : ''}`;
  return (
    <PickerModal surface="bg-ink-950/45" aria-label={title} transparent animationType="fade"
      visible={visible} onShow={onShow} onRequestClose={onClose} onDismiss={onDismiss}>
      <View className="flex-1 items-center justify-end px-4 pb-5 sm:justify-center">
        {dismissOnBackdrop ? <PickerBackdrop onPress={onClose} className={backdrop} />
          : <View aria-hidden className={backdrop} />}
        <View accessibilityViewIsModal
          className="max-h-[80%] w-full max-w-md overflow-hidden rounded-2xl border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900">
          <View className="flex-row items-center justify-between gap-2 border-b border-ink-100 px-4 py-2 dark:border-ink-800">
            <Text ref={titleRef} tabIndex={titleRef ? -1 : undefined} accessibilityRole="header" aria-level={headingLevel} className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
              {title}
            </Text>
            <Pressable accessibilityRole="button" accessibilityLabel="Close" onPress={onClose}
              className="h-11 w-11 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
              <Ionicons name="close" size={20} color={colors.textMuted} />
            </Pressable>
          </View>
          <ScrollView key={contentKey} keyboardShouldPersistTaps="handled" contentContainerClassName="gap-2 p-4">
            {children}
          </ScrollView>
        </View>
      </View>
    </PickerModal>
  );
}

export function LedgerActionChoice({ label, detail, disabled = false, onPress }: {
  label: string;
  detail?: string;
  disabled?: boolean;
  onPress: () => void;
}) {
  return (
    <Pressable accessibilityRole="button" accessibilityState={{ disabled }} disabled={disabled} onPress={onPress}
      className="min-h-11 justify-center rounded-xl border border-ink-200 px-3 py-2 hover:bg-ink-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:hover:bg-ink-800">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
      {detail ? <Text className="mt-0.5 text-xs text-ink-600 dark:text-ink-400">{detail}</Text> : null}
    </Pressable>
  );
}
