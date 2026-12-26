import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { BackHandler, Keyboard, Platform, Text, type View } from 'react-native';
import { useFocusEffect, useIsFocused, useNavigation, usePathname, useRoute } from 'expo-router';
import { usePreventRemove } from 'expo-router/react-navigation';

import { isNativeTabRemoval, nativeTabHandoff, type NativeTabRemoval } from '../lib/nativeTabIntent';
import { editorBrowserEntry, guardEditorHistory } from '../lib/transactionEditorExit';
import { guardWebBeforeUnload } from '../lib/webSignInRecovery';
import { LedgerActionDialog } from './LedgerActionDialog';
import { Button } from './ui';

type Intent = {
  action: () => void;
  attempt: number;
  // In-place actions like reloading a newer version leave the route mounted.
  local: boolean;
  nativeRemoval?: NativeTabRemoval;
  phase: 'review' | 'closing' | 'proceed';
};

type DraftOptions = {
  dirty: boolean;
  enabled?: boolean;
  busy?: boolean;
  dismiss: () => void;
  message: string;
  /** When a save may already be committed, leaving only closes the form. */
  pendingSave?: { title: string; leaveLabel: string };
  onEscape?: () => void;
  onSave?: () => void;
};

/**
 * Keep typed values until a discard decision has been made. Only the focused
 * form can intercept browser history or keyboard events. Never replay a browser
 * traversal while the current entry is still guarded.
 */
export function useDraftExit({ dirty, enabled = true, busy = false, dismiss, message, pendingSave, onEscape, onSave }: DraftOptions) {
  const navigation = useNavigation();
  const route = useRoute();
  const pathname = usePathname();
  const focused = useIsFocused();
  const [intent, setIntent] = useState<Intent | null>(null);
  const pending = useRef(false);
  const closing = useRef<Intent | null>(null);
  const deferredRemoval = useRef<NativeTabRemoval | null>(null);
  const keepEditing = useRef<View>(null);
  useEffect(() => {
    if (Platform.OS !== 'web' || intent?.phase !== 'review') return;
    const frame = requestAnimationFrame(() => keepEditing.current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [intent?.phase]);
  const guarded = enabled && (dirty || busy) && !(intent?.phase === 'proceed' && !intent.local && !intent.nativeRemoval);

  useLayoutEffect(() => {
    if (intent?.phase !== 'closing') return;
    closing.current = intent;
    const recover = () => {
      if (closing.current !== intent) return;
      closing.current = null;
      setIntent((current) => current === intent
        ? { ...intent, attempt: intent.attempt + 1, phase: 'review' }
        : current);
    };
    const recovery = setTimeout(recover, 1_000);
    // Activity disconnects layout effects when SceneModal detaches its window.
    // Return to the draft decision before a detached window can confirm it.
    return () => { clearTimeout(recovery); recover(); };
  }, [intent]);

  const request = useCallback((action: () => void, local = false, nativeRemoval?: NativeTabRemoval) => {
    if (busy || pending.current) return;
    if (!dirty) { action(); return; }
    pending.current = true;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    setIntent({ action, attempt: 0, local, nativeRemoval, phase: 'review' });
  }, [busy, dirty]);

  const close = useCallback(() => request(dismiss), [dismiss, request]);
  const shortcuts = useRef({ close, onEscape, onSave, busy });
  shortcuts.current = { close, onEscape, onSave, busy };
  useFocusEffect(useCallback(() => {
    if (!enabled || Platform.OS !== 'web') return;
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
  }, [enabled]));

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
    }, () => window.location.pathname === pathname);
    const releaseUnload = guardWebBeforeUnload(window);
    return () => {
      releaseUnload();
      release?.();
    };
  }, [close, guarded, navigation, pathname, request]));

  usePreventRemove(guarded, ({ data }) => {
    const action = data.action;
    if (!isNativeTabRemoval(action)) {
      request(() => navigation.dispatch(action));
    } else if (nativeTabHandoff.isCurrent(action)) {
      if (pending.current) nativeTabHandoff.resolve(action, false);
      else if (busy) deferredRemoval.current = action;
      else request(() => nativeTabHandoff.resolve(action, true), false, action);
    }
  });

  useEffect(() => {
    if (enabled && Platform.OS !== 'web' && focused) return nativeTabHandoff.connectGuard(route.key);
  }, [enabled, focused, route.key]);

  useEffect(() => {
    const action = deferredRemoval.current;
    if (!focused || busy || !action || pending.current) return;
    deferredRemoval.current = null;
    if (nativeTabHandoff.isCurrent(action)) request(() => nativeTabHandoff.resolve(action, true), false, action);
  }, [busy, focused, intent, request]);

  useEffect(() => {
    if (!focused || busy || intent?.phase !== 'proceed' || !pending.current) return;
    pending.current = false;
    intent.action();
    if (intent.local || intent.nativeRemoval) setIntent(null);
  }, [busy, focused, intent]);

  function cancel() {
    if (intent?.phase !== 'review') return;
    if (intent.nativeRemoval) nativeTabHandoff.resolve(intent.nativeRemoval, false);
    pending.current = false;
    setIntent(null);
  }

  const confirmation = intent && intent.phase !== 'proceed' ? (
    <LedgerActionDialog key={intent.attempt} title={pendingSave?.title ?? 'Discard changes?'} visible={intent.phase !== 'closing'} onClose={cancel}
      onDismiss={() => {
        if (closing.current !== intent) return;
        closing.current = null;
        setIntent((current) => current === intent ? { ...intent, phase: 'proceed' } : current);
      }}>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{message}</Text>
      <Button ref={keepEditing} label={pendingSave ? 'Stay here' : 'Keep editing'} variant="secondary" onPress={cancel} />
      <Button label={pendingSave?.leaveLabel ?? 'Discard changes'} variant={pendingSave ? 'primary' : 'danger'}
        disabled={busy || intent.phase === 'closing'}
        onPress={() => setIntent((current) => current === intent
          ? { ...intent, phase: Platform.OS === 'ios' ? 'closing' : 'proceed' } : current)} />
    </LedgerActionDialog>
  ) : null;
  return {
    close, confirmation, confirmExit: (action: () => void) => request(action),
    confirmReset: (action: () => void) => request(action, true),
  };
}
