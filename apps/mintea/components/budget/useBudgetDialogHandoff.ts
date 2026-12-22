import { useLayoutEffect, useRef, useState } from 'react';
import { Platform } from 'react-native';

type DialogSource = 'categories' | 'target' | 'options';

export function useBudgetDialogHandoff() {
  const [dismissing, setDismissing] = useState<DialogSource | null>(null);
  const pending = useRef<{ source: DialogSource; open: () => void } | null>(null);

  function handoff(source: DialogSource, open: () => void) {
    if (Platform.OS !== 'ios') {
      open();
      return;
    }
    if (pending.current) return;
    pending.current = { source, open };
    setDismissing(source);
  }

  function didDismiss(source: DialogSource) {
    if (pending.current?.source !== source) return;
    const { open } = pending.current;
    pending.current = null;
    setDismissing(null);
    open();
  }

  return { handoff, didDismiss, dismissing };
}

export type BudgetDraftChange = (key: string, active: boolean) => void;

export function useReportBudgetDraft(key: string, active: boolean, onChange?: BudgetDraftChange) {
  useLayoutEffect(() => {
    if (!active || !onChange) return;
    onChange(key, true);
    return () => onChange(key, false);
  }, [key, active, onChange]);
}
