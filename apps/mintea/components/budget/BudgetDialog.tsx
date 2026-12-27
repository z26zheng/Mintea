import { formKeyboardDismissMode } from '../../lib/formKeyboard';
import { useCallback, useEffect, useId, useRef, useState, type ReactNode, type RefObject } from 'react';
import { AccessibilityInfo, Platform, ScrollView, Text, TextInput, useWindowDimensions, View } from 'react-native';

import { PickerBackdrop, PickerModal } from '../PickerModal';
import { IconButton } from '../ui';
import { useHouseholdCalendarReady } from '../../lib/householdCalendar';
import { budgetFieldHasFocus, focusBudgetDialogTarget } from './budgetDialogFocus';

export function BudgetDialog({
  title, subtitle, close, busy = false, dismissOnBackdrop = false, children, footer, focusTarget, focusTargetId, focusKey,
  visible: requestedVisible = true, onDismiss, headingLevel = 2, refocusOnTitleChange = true, avoidAndroidKeyboard = false,
}: {
  title: string;
  subtitle?: string;
  close: () => void;
  busy?: boolean;
  dismissOnBackdrop?: boolean;
  children: ReactNode;
  footer?: ReactNode;
  focusTarget?: RefObject<TextInput | Text | View | null> | undefined;
  focusTargetId?: string | undefined;
  focusKey?: string | undefined;
  visible?: boolean | undefined;
  onDismiss?: (() => void) | undefined;
  headingLevel?: 2 | 3;
  refocusOnTitleChange?: boolean;
  avoidAndroidKeyboard?: boolean;
}) {
  const calendarReady = useHouseholdCalendarReady();
  const { height, fontScale } = useWindowDimensions();
  const compactFooter = Boolean(footer) && height / Math.max(1, fontScale) < 320;
  const keyboardDismissMode = Platform.OS === 'android' && avoidAndroidKeyboard
    ? 'none' : formKeyboardDismissMode(Platform.OS);
  // Native presents a separate window, outside the Activity's hidden host view.
  const visible = requestedVisible && calendarReady;
  const heading = useRef<Text>(null);
  const panelId = useId();
  const headingId = useId();
  const scroll = useRef<ScrollView>(null);
  const [presentation, setPresentation] = useState(0);
  const didShow = useCallback(() => setPresentation((count) => count + 1), []);
  const focusTitle = refocusOnTitleChange ? title : undefined;

  useEffect(() => {
    if (!visible || !presentation) return;
    if (Platform.OS !== 'web') {
      const frame = requestAnimationFrame(() => {
        const target = focusTarget?.current ?? heading.current;
        if (!target) return;
        if (target === heading.current) scroll.current?.scrollTo({ y: 0, animated: false });
        AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      });
      return () => cancelAnimationFrame(frame);
    }

    function focusStep(allowFallback: boolean) {
      const panel = document.getElementById(panelId);
      if (!panel) return false;
      if ((focusTargetId || focusTarget) && focusBudgetDialogTarget(panel, focusTarget?.current, focusTargetId)) return true;
      if ((focusTargetId || focusTarget) && !allowFallback) return false;
      // A reader can reach a field before the portal's scheduled heading
      // focus. Leave their selection and any input in progress alone.
      if (budgetFieldHasFocus(panel)) return true;
      if (!focusBudgetDialogTarget(panel, heading.current, headingId)) return false;
      scroll.current?.scrollTo({ y: 0, animated: false });
      return true;
    }

    let retry: number | undefined;
    const frame = requestAnimationFrame(() => {
      const focused = focusStep(false);
      // A portal or focus trap may finish committing after the first frame.
      // Retry only if focus is still missing from this step or returned to body.
      retry = requestAnimationFrame(() => {
        if (!focused || document.activeElement === document.body) focusStep(true);
      });
    });
    return () => {
      cancelAnimationFrame(frame);
      if (retry !== undefined) cancelAnimationFrame(retry);
    };
  }, [compactFooter, focusKey, focusTarget, focusTargetId, focusTitle, headingId, panelId, presentation, visible]);

  const headingText = <Text ref={heading} nativeID={headingId} tabIndex={-1} accessibilityRole="header" aria-level={headingLevel}
    className="max-w-full text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">{title}</Text>;
  const subtitleText = subtitle ? <Text className="max-w-full text-sm text-ink-600 dark:text-ink-400">{subtitle}</Text> : null;
  const closeButton = <IconButton name="close" label={`Close ${title.toLowerCase()}`} onPress={close} disabled={busy} />;

  return (
    <PickerModal visible={visible} transparent surface="bg-black/40" accessibilityLabel={title}
      avoidAndroidKeyboard={avoidAndroidKeyboard}
      animationType={Platform.OS === 'web' || !calendarReady ? 'none' : 'fade'} onShow={didShow} onDismiss={onDismiss}
      onRequestClose={() => { if (visible && !busy) close(); }}>
      <View className={`min-h-0 flex-1 justify-end p-2 sm:justify-center ${compactFooter ? '' : 'sm:p-4'} ${Platform.OS === 'web' ? 'bg-black/40' : ''}`}>
        {dismissOnBackdrop && visible && !busy ? <PickerBackdrop onPress={close} /> : null}
        <View nativeID={panelId} accessibilityViewIsModal
          className="min-h-0 max-h-full w-full max-w-xl self-center overflow-hidden rounded-[22px] bg-white shadow-xl dark:bg-ink-900">
          {!compactFooter ? (
            <View className="shrink-0 flex-row items-center justify-between gap-3 border-b border-ink-100 px-4 py-3 dark:border-ink-800 sm:px-6">
              <View className="min-w-0 flex-1">{subtitleText}{headingText}</View>
              {closeButton}
            </View>
          ) : null}
          <ScrollView ref={scroll} style={{ flexGrow: 0, flexShrink: 1 }}
            keyboardShouldPersistTaps="handled"
            keyboardDismissMode={keyboardDismissMode}
            contentContainerClassName={compactFooter ? 'gap-2 px-4 py-2' : 'gap-4 p-4 sm:p-6'}>
            {compactFooter ? <View className="flex-row flex-wrap items-baseline gap-x-3 gap-y-1">{headingText}{subtitleText}</View> : null}
            {children}
          </ScrollView>
          {footer ? (
            <View className={`shrink-0 border-t border-ink-100 bg-white px-4 dark:border-ink-800 dark:bg-ink-900 ${
              compactFooter ? 'flex-row items-center gap-2 py-1.5' : 'py-2 sm:px-6'
            }`}>
              {compactFooter ? <><View className="min-w-0 flex-1">{footer}</View>{closeButton}</> : footer}
            </View>
          ) : null}
        </View>
      </View>
    </PickerModal>
  );
}
