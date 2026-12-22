import { useLayoutEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

type DialogSource = 'categories' | 'target' | 'options';
type Handoff = { source: DialogSource; open: () => void };

export function useBudgetDialogHandoff() {
  const [attempt, setAttempt] = useState<Handoff | null>(null);
  const pending = useRef<Handoff | null>(null);

  // Activity can detach the native window without delivering onDismiss.
  // Keep the source editor and its draft ready for the next visible render.
  useLayoutEffect(() => () => {
    if (!pending.current) return;
    pending.current = null;
    setAttempt(null);
  }, []);

  function handoff(source: DialogSource, open: () => void) {
    if (Platform.OS !== 'ios') {
      open();
      return;
    }
    if (pending.current) return;
    const next = { source, open };
    pending.current = next;
    setAttempt(next);
  }

  function didDismiss(source: DialogSource) {
    // An old window may finish dismissing during a retry from the same source.
    if (attempt?.source !== source || pending.current !== attempt) return;
    pending.current = null;
    setAttempt(null);
    attempt.open();
  }

  return { handoff, didDismiss, dismissing: attempt?.source ?? null };
}

export type BudgetDraftChange = (key: string, active: boolean) => void;

export function useReportBudgetDraft(key: string, active: boolean, onChange?: BudgetDraftChange) {
  useLayoutEffect(() => {
    if (!active || !onChange) return;
    onChange(key, true);
    return () => onChange(key, false);
  }, [key, active, onChange]);
}
