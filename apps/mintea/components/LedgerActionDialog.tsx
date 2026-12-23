import { createContext, useCallback, useContext, useEffect, useState, type ReactNode, type Ref } from 'react';
import { Platform, Pressable, ScrollView, Text, View, type ViewStyle } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../lib/theme';
import { PickerBackdrop, PickerModal } from './PickerModal';

const DialogEntryFocus = createContext<((tag: number) => () => void) | null>(null);

export function useDialogEntryFocus() {
  return useContext(DialogEntryFocus);
}

export function LedgerActionDialog({ title, onClose, children, visible = true, onDismiss, onShow, titleRef,
  contentKey, headingLevel = 2, dismissOnBackdrop = true, form = false }: {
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
  /** The caller supplies a scrollable form body that can fill the visible viewport. */
  form?: boolean;
}) {
  const { colors } = useTheme();
  const androidForm = form && Platform.OS === 'android';
  const [entry, setEntry] = useState<{ tag: number } | null>(null);
  const registerEntry = useCallback((tag: number) => {
    const target = { tag };
    setEntry(target);
    return () => setEntry((current) => current === target ? null : current);
  }, []);
  // Point at the control itself. Entering a scroll container lets Android pick
  // a different child based on its distance from the right-aligned Close.
  const closeFocus = androidForm && visible && entry ? { nextFocusForward: entry.tag } : {};
  const backdrop = `absolute inset-0 ${Platform.OS === 'web' ? 'bg-ink-950/45' : ''}`;
  const frame = (
    <View className={`flex-1 items-center justify-end sm:justify-center ${form ? 'px-2 py-2 sm:px-4' : 'px-4 pb-5'}`}>
      {dismissOnBackdrop ? <PickerBackdrop onPress={onClose} className={backdrop} />
        : <View aria-hidden className={backdrop} />}
      <View accessibilityViewIsModal
        className={`w-full max-w-md overflow-hidden rounded-2xl border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900 ${form ? 'max-h-full min-h-0 shrink' : 'max-h-[80%]'}`}>
        <View className="flex-row items-center justify-between gap-2 border-b border-ink-100 px-4 py-2 dark:border-ink-800">
          <Text ref={titleRef} tabIndex={titleRef ? -1 : undefined} accessibilityRole="header" aria-level={headingLevel} className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
            {title}
          </Text>
          <Pressable {...closeFocus} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose}
            className="h-11 w-11 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
            <Ionicons name="close" size={20} color={colors.textMuted} />
          </Pressable>
        </View>
        {androidForm ? <DialogEntryFocus.Provider value={visible ? registerEntry : null}>{children}</DialogEntryFocus.Provider> : form ? children : (
          <ScrollView key={contentKey} keyboardShouldPersistTaps="handled" contentContainerClassName="gap-2 p-4">
            {children}
          </ScrollView>
        )}
      </View>
    </View>
  );
  return (
    <PickerModal surface="bg-ink-950/45" aria-label={title} transparent animationType="fade"
      visible={visible} onShow={onShow} onRequestClose={onClose} onDismiss={onDismiss}
      avoidAndroidKeyboard={form}>
      {form && Platform.OS === 'web' ? <FormViewport>{frame}</FormViewport> : frame}
    </PickerModal>
  );
}

function FormViewport({ children }: { children: ReactNode }) {
  const [bounds, setBounds] = useState<ViewStyle>();
  useEffect(() => {
    const viewport = window.visualViewport;
    if (!viewport) return;
    // Web modals occupy the layout viewport. Mobile keyboards can resize and
    // pan the visible viewport without resizing that modal.
    const update = () => {
      const { width, height, offsetTop, offsetLeft } = viewport;
      setBounds({ position: 'absolute', top: offsetTop, left: offsetLeft, width, height });
    };
    update();
    viewport.addEventListener('resize', update);
    viewport.addEventListener('scroll', update);
    return () => {
      viewport.removeEventListener('resize', update);
      viewport.removeEventListener('scroll', update);
    };
  }, []);
  return <View className="flex-1" style={bounds}>{children}</View>;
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
