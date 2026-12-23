import { cloneElement, useCallback, useState, type ReactElement, type ReactNode, type Ref } from 'react';
import { findNodeHandle, Platform, ScrollView, View, type TextInput } from 'react-native';
import { formKeyboardDismissMode } from '../lib/formKeyboard';
import { useDialogEntryFocus } from './LedgerActionDialog';

type EntryControl = View | TextInput;

/** Marks the first body control for hardware Tab without adding a focus stop. */
export function ReceiptEntryControl({ children, first = true }: {
  children: ReactElement<{ ref?: Ref<EntryControl>; disabled?: boolean; loading?: boolean; editable?: boolean }>;
  first?: boolean;
}) {
  const registerEntry = useDialogEntryFocus();
  const attach = useCallback((control: EntryControl | null) => {
    const tag = control && findNodeHandle(control);
    if (typeof tag === 'number') return registerEntry?.(tag);
  }, [registerEntry]);
  const { disabled, loading, editable } = children.props;
  return registerEntry && first && !disabled && !loading && editable !== false
    ? cloneElement(children, { ref: attach }) : children;
}

export function ReceiptDialogContent({ children, primaryAction }: { children: ReactNode; primaryAction?: ReactNode }) {
  const android = Platform.OS === 'android';
  const [height, setHeight] = useState(0);
  const [actionHeight, setActionHeight] = useState(0);
  // Leave enough space to see and use a control in the scrolling content.
  // The action scrolls with the form when the viewport becomes too short.
  // On Android it follows the body so hardware Tab reaches the form first.
  const pinAction = actionHeight > 0 && height - actionHeight >= 88;
  const action = primaryAction ? (
    <View onLayout={(event) => setActionHeight(event.nativeEvent.layout.height)}
      className={`border-t px-4 py-2 ${pinAction ? 'border-ink-100 dark:border-ink-800' : 'border-transparent'}`}>
      {primaryAction}
    </View>
  ) : null;

  return (
    <View className="min-h-0 shrink" onLayout={(event) => setHeight(event.nativeEvent.layout.height)}>
      <ScrollView className="min-h-0 shrink" keyboardShouldPersistTaps="handled"
        keyboardDismissMode={formKeyboardDismissMode(Platform.OS)}>
        {!android && !pinAction ? action : null}
        <View className="gap-3 p-4">{children}</View>
        {android && !pinAction ? action : null}
      </ScrollView>
      {pinAction ? action : null}
    </View>
  );
}
