import { useCallback, useLayoutEffect, useRef, type RefObject } from 'react';
import { KeyboardAvoidingView, Platform, Pressable, View, type ModalProps } from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';

import { SceneModal } from './SceneModal';
import { focusReturnedControl, type FocusTargets } from '../lib/modalRouteFocus';

/**
 * Web's focus trap remains active throughout the exit animation. Remember
 * which opener was in use when the picker opened (e.g. the destination of a
 * transfer), then restore it only after the trap is gone and focus is idle.
 */
export function usePickerReturnFocus(visible: boolean, explicit?: RefObject<unknown>, fallback?: RefObject<unknown>) {
  const previous = useRef<HTMLElement | null>(null);
  const opening = useRef<FocusTargets | null>(null);

  useLayoutEffect(() => {
    if (Platform.OS !== 'web') return;
    if (visible) {
      const opener = previous.current;
      opening.current = { opener: explicit?.current ?? opener, fallback: () => explicit?.current ?? fallback?.current ?? opener };
      return;
    }
    // Capture before a TextInput's autoFocus can move focus into the portal.
    return () => {
      const active = document.activeElement;
      previous.current = active instanceof HTMLElement && active !== document.body ? active : null;
    };
  }, [explicit, fallback, visible]);

  return useCallback(() => {
    const target = opening.current;
    opening.current = null;
    if (Platform.OS === 'web' && target) focusReturnedControl(target);
  }, []);
}

export function PickerBackdrop({ onPress, className = 'absolute inset-0' }: {
  onPress: () => void;
  className?: string;
}) {
  // A web Pressable remains programmatically focusable at tabIndex -1.
  // The modal's focus trap should start on an actual dialog control.
  if (Platform.OS === 'web') {
    const pointerProps = { onClick: onPress };
    return <View aria-hidden className={className} {...pointerProps} />;
  }
  return <Pressable accessible={false} focusable={false} tabIndex={-1} accessibilityElementsHidden
    importantForAccessibility="no-hide-descendants" onPress={onPress} className={className} />;
}

/** Native modals use a separate window with its own safe area and keyboard. */
export function PickerModal({ children, surface, avoidAndroidKeyboard = false, ...props }: ModalProps & {
  surface: string;
  avoidAndroidKeyboard?: boolean;
}) {
  const avoidKeyboard = Platform.OS === 'ios' || (Platform.OS === 'android' && avoidAndroidKeyboard);
  return (
    <SceneModal {...props}>
      {Platform.OS === 'web' ? children : (
        <SafeAreaProvider>
          <SafeAreaView className={`flex-1 ${surface}`}>
            <KeyboardAvoidingView behavior={avoidKeyboard ? 'padding' : undefined} className="flex-1">
              {children}
            </KeyboardAvoidingView>
          </SafeAreaView>
        </SafeAreaProvider>
      )}
    </SceneModal>
  );
}
