import { useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { Platform, ScrollView, View } from 'react-native';
import { formKeyboardDismissMode } from '../lib/formKeyboard';
import { useDialogScrollFocus } from './LedgerActionDialog';

export function ReceiptDialogContent({ children, primaryAction }: { children: ReactNode; primaryAction?: ReactNode }) {
  const android = Platform.OS === 'android';
  const scroll = useRef<ScrollView>(null);
  const registerScroll = useDialogScrollFocus();
  const [height, setHeight] = useState(0);
  const [actionHeight, setActionHeight] = useState(0);
  // Leave enough space to see and use a control in the scrolling content.
  // The action scrolls with the form when the viewport becomes too short.
  // On Android it follows the body so hardware Tab reaches the form first.
  const pinAction = actionHeight > 0 && height - actionHeight >= 88;
  const hasFooter = pinAction && Boolean(primaryAction);
  useLayoutEffect(() => {
    if (!android || !hasFooter || !registerScroll) return;
    const tag = scroll.current?.getScrollableNode();
    if (typeof tag === 'number') return registerScroll(tag);
  }, [android, hasFooter, registerScroll]);

  const action = primaryAction ? (
    <View onLayout={(event) => setActionHeight(event.nativeEvent.layout.height)}
      className={`border-t px-4 py-2 ${pinAction ? 'border-ink-100 dark:border-ink-800' : 'border-transparent'}`}>
      {primaryAction}
    </View>
  ) : null;

  return (
    <View className="min-h-0 shrink" onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
      <ScrollView ref={android ? scroll : undefined} className="min-h-0 shrink" keyboardShouldPersistTaps="handled"
        keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}>
        {!android && !pinAction ? action : null}
        <View className="gap-3 p-4">{children}</View>
        {android && !pinAction ? action : null}
      </ScrollView>
      {pinAction ? action : null}
    </View>
  );
}
