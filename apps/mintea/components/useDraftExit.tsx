import { useCallback, useEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Platform, Text, type View } from 'react-native';
import { useFocusEffect, useIsFocused, useNavigation } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';

import { editorBrowserEntry, guardEditorHistory } from '../lib/transactionEditorExit';
import { LedgerActionDialog } from './LedgerActionDialog';
import { Button } from './ui';

type Intent = {
  action: () => void;
  attempt: number;
  // In-place actions like reloading a newer version leave the route mounted.
  local: boolean;
  phase: 'review' | 'closing' | 'proceed';
};

type DraftOptions = {
  dirty: boolean;
  busy?: boolean;
  dismiss: () => void;
  message: string;
  onEscape?: () => void;
  onSave?: () => void;
};

/**
 * Keep typed values until a discard decision has been made. Only the focused
 * form can intercept browser history or keyboard events. Never replay a browser
 * traversal while the current entry is still guarded.
 */
export function useDraftExit({ dirty, busy = false, dismiss, message, onEscape, onSave }: DraftOptions) {
  const navigation = useNavigation();
  const focused = useIsFocused();
  const [intent, setIntent] = useState<Intent | null>(null);
  const pending = useRef(false);
  const keepEditing = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== 'web' || intent?.phase !== 'review') return;
    const frame = requestAnimationFrame(() => keepEditing.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [intent?.phase]);
  const guarded = (dirty || busy) && !(intent?.phase === 'proceed' && !intent.local);

  useEffect(() => {
    if (intent?.phase !== 'closing') return;
    // An iOS dismissal interrupted by a suspended scene may never report
    // onDismiss. Use a new modal so a late native event cannot confirm it.
    const recovery = setTimeout(() => {
      setIntent((current) => current === intent
        ? { ...intent, attempt: intent.attempt + 1, phase: 'review' }
        : current);
    }, 1_000);
    return () => clearTimeout(recovery);
  }, [intent]);

  const request = useCallback((action: () => void, local = false) => {
    if (busy || pending.current) return;
    if (!dirty) { action(); return; }
    pending.current = true;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setIntent({ action, attempt: 0, local, phase: 'review' });
  }, [busy, dirty]);

  const close = useCallback(() => request(dismiss), [dismiss, request]);
  const shortcuts = useRef({ close, onEscape, onSave, busy });
  shortcuts.current = { close, onEscape, onSave, busy };
  useFocusEffect(useCallback(() => {
    if (Platform.OS !== 'web') return;
    // RN Web modals and the inline date picker consume Escape on keyup.
    const release = (event: KeyboardEvent) => {
      const current = shortcuts.current;
      if (event.defaultPrevented || event.isComposing || event.key !== 'Escape' || current.busy || pending.current) return;
      event.preventDefault();
      (current.onEscape ?? current.close)();
    };
    const press = (event: KeyboardEvent) => {
      const current = shortcuts.current;
      if (event.defaultPrevented || event.isComposing || event.repeat || current.busy || pending.current ||
          event.key !== 'Enter' || !(event.ctrlKey || event.metaKey) || !current.onSave) return;
      event.preventDefault();
      current.onSave();
    };
    window.addEventListener('keyup', release);
    window.addEventListener('keydown', press);
    return () => {
      window.removeEventListener('keyup', release);
      window.removeEventListener('keydown', press);
    };
  }, []));

  useFocusEffect(useCallback(() => {
    if (!guarded) return;
    if (Platform.OS === 'android') {
      const back = BackHandler.addEventListener('hardwareBackPress', () => {
        if (navigation.canGoBack()) return false;
        close();
        return true;
      });
      return () => back.remove();
    }
    if (Platform.OS !== 'web') return;
    const release = guardEditorHistory(window, editorBrowserEntry, (distance) => {
      request(() => window.history.go(distance));
    });
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); event.returnValue = ''; };
    window.addEventListener('beforeunload', warn);
    return () => {
      window.removeEventListener('beforeunload', warn);
      release?.();
    };
  }, [close, guarded, navigation, request]));

  usePreventRemove(guarded, ({ data }) => request(() => navigation.dispatch(data.action)));

  useEffect(() => {
    if (!focused || busy || intent?.phase !== 'proceed' || !pending.current) return;
    pending.current = false;
    intent.action();
    if (intent.local) setIntent(null);
  }, [busy, focused, intent]);

  function cancel() {
    if (intent?.phase !== 'review') return;
    pending.current = false;
    setIntent(null);
  }

  const confirmation = intent && intent.phase !== 'proceed' ? (
    <LedgerActionDialog key={intent.attempt} title="Discard changes?" visible={intent.phase !== 'closing'} onClose={cancel}
      onDismiss={() => setIntent((current) => current === intent && intent.phase === 'closing'
        ? { ...intent, phase: 'proceed' } : current)}>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{message}</Text>
      <Button ref={keepEditing} label="Keep editing" variant="secondary" onPress={cancel} />
      <Button label="Discard changes" variant="danger" disabled={busy || intent.phase === 'closing'}
        onPress={() => setIntent((current) => current === intent
          ? { ...intent, phase: Platform.OS === 'ios' ? 'closing' : 'proceed' } : current)} />
    </LedgerActionDialog>
  ) : null;
  return { close, confirmation, confirmReset: (action: () => void) => request(action, true) };
}
