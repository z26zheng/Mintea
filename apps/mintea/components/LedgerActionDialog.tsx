import { createContext, useCallback, useContext, useState, type ReactNode, type Ref } from 'react';
import { Platform, Pressable, ScrollView, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';

import { useTheme } from '../lib/theme';
import { useWebVisualViewport } from '../lib/useWebVisualViewport';
import { PickerBackdrop, PickerModal } from './PickerModal';

const DialogEntryFocus = createContext<((tag: number) => () => void) | null>(null);

export function useDialogEntryFocus() {
  return useContext(DialogEntryFocus);
}

// React Native Web mounts the modal in a sibling of the app root. Its focus
// trap handles Tab, but browser search and virtual cursors can still reach
// covered figures. Tie isolation to the actual portal, including suspension.
function concealWebPage(marker: HTMLSpanElement | null) {
  if (!marker) return;
  const page = marker.ownerDocument.getElementById('root');
  if (!page || page.contains(marker)) return;
  const inert = page.inert;
  const hidden = page.getAttribute('aria-hidden');
  if (inert && hidden === 'true') return;
  // Remove focus from the opener before hiding its ancestor. Some virtual
  // cursors still read inert content unless it is also hidden explicitly.
  const active = marker.ownerDocument.activeElement;
  if (active && page.contains(active) && active instanceof HTMLElement) active.blur();
  page.inert = true;
  page.setAttribute('aria-hidden', 'true');
  return () => {
    if (hidden === null) page.removeAttribute('aria-hidden');
    else page.setAttribute('aria-hidden', hidden);
    page.inert = inert;
  };
}

export function LedgerActionDialog({ title, onClose, children, visible = true, onDismiss, onShow, titleRef,
  contentKey, headingLevel = 2, dismissOnBackdrop = true, concealBackground = false, form = false }: {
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
  /** Keep private figures behind a share preview out of screenshots. */
  concealBackground?: boolean;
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
  const surface = concealBackground ? 'bg-ink-100 dark:bg-ink-950' : 'bg-ink-950/45';
  const backdrop = `absolute inset-0 ${Platform.OS === 'web' ? surface : ''}`;
  const position = concealBackground ? 'justify-center' : 'justify-end sm:justify-center';
  const frame = (
    <View className={`flex-1 items-center ${position} ${form ? 'px-2 py-2 sm:px-4' : 'px-4 pb-5 web:!px-[16px] web:!pb-[20px]'}`}>
      {dismissOnBackdrop ? <PickerBackdrop onPress={onClose} className={backdrop} />
        : <View aria-hidden className={backdrop} />}
      <View accessibilityViewIsModal
        {...(Platform.OS === 'web' ? { dataSet: { ledgerDialog: 'surface' } } : {})}
        className={`w-full max-w-md overflow-hidden rounded-2xl border border-ink-200 bg-white dark:border-ink-700 dark:bg-ink-900 ${form ? 'max-h-full min-h-0 shrink' : 'max-h-[80%]'}`}>
        {Platform.OS === 'web' && concealBackground && visible ? <span hidden ref={concealWebPage} /> : null}
        {/* Let the heading scale without also doubling the gutters and
            close icon's hit area at 200% browser text size. */}
        <View className="flex-row items-center justify-between gap-2 border-b border-ink-100 px-4 py-2 dark:border-ink-800 web:!gap-[8px] web:!px-[16px] web:!py-[8px]">
          <Text ref={titleRef} tabIndex={titleRef ? -1 : undefined} accessibilityRole="header" aria-level={headingLevel} className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-50">
            {title}
          </Text>
          <Pressable {...closeFocus} accessibilityRole="button" accessibilityLabel="Close" onPress={onClose}
            className="h-[44px] w-[44px] android:min-h-[48px] android:min-w-[48px] items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
            <Ionicons name="close" size={20} color={colors.textMuted} accessible={false} aria-hidden />
          </Pressable>
        </View>
        {androidForm ? <DialogEntryFocus.Provider value={visible ? registerEntry : null}>{children}</DialogEntryFocus.Provider> : form ? children : (
          <ScrollView key={contentKey} keyboardShouldPersistTaps="handled" contentContainerClassName="gap-2 p-4 web:!p-[16px]">
            {children}
          </ScrollView>
        )}
      </View>
    </View>
  );
  // React Native Web only activates focus containment and Escape after
  // the modal animation finishes. Animate the surface independently.
  return (
    <PickerModal surface={surface} aria-label={title} transparent animationType={Platform.OS === 'web' || concealBackground ? 'none' : 'fade'}
      visible={visible} onShow={onShow} onRequestClose={onClose} onDismiss={onDismiss}
      avoidAndroidKeyboard={form}>
      {form && Platform.OS === 'web' ? <FormViewport>{frame}</FormViewport> : frame}
    </PickerModal>
  );
}

function FormViewport({ children }: { children: ReactNode }) {
  const bounds = useWebVisualViewport(true);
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
      className="min-h-11 ios:min-h-[44px] android:min-h-[48px] justify-center rounded-xl border border-ink-200 px-3 py-2 hover:bg-ink-50 disabled:opacity-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 dark:border-ink-700 dark:hover:bg-ink-800">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{label}</Text>
      {detail ? <Text className="mt-0.5 text-xs text-ink-600 dark:text-ink-400">{detail}</Text> : null}
    </Pressable>
  );
}
