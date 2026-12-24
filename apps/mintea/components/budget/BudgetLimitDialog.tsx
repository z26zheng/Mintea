import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { useIsFocused, usePathname } from 'expo-router';
import { Platform, Text, View } from 'react-native';

import { useHouseholdCalendarReady } from '../../lib/householdCalendar';
import { editorBrowserEntry, guardEditorHistory } from '../../lib/transactionEditorExit';
import { useWebDraftReloadGuard } from '../../lib/useWebDraftReloadGuard';
import { Button } from '../ui';
import { BudgetDialog } from './BudgetDialog';

type Exit = { kind: 'close' } | { kind: 'remove' } | { kind: 'history'; distance: number };

export function hasBudgetAmountDraft(draft: string, amount: number | null, saved: number | null | undefined) {
  return saved == null ? draft.trim() !== '' : amount !== saved;
}

/** The editor owns its values while the dialog asks what to do with them. */
export function DraftReviewDialog({ dirty, busy = false, close, remove, children, focusTarget, focusTargetId, title,
  visible: requestedVisible = true, dismissOnBackdrop = true, discardMessage = 'Your unsaved budget changes will be cleared.', ...dialog }:
  Pick<ComponentProps<typeof BudgetDialog>, 'title' | 'subtitle' | 'headingLevel' | 'close' | 'busy' | 'focusTarget' | 'focusTargetId' | 'visible' | 'dismissOnBackdrop'> & {
    dirty: boolean;
    discardMessage?: string;
    remove?: () => void;
    children: (requestRemoval: () => void, requestClose: () => void) => ComponentProps<typeof BudgetDialog>['children'];
  }) {
  const focused = useIsFocused();
  const calendarReady = useHouseholdCalendarReady();
  const pathname = usePathname();
  const [review, setReview] = useState<Exit | null>(null);
  const releaseHistory = useRef<(() => void) | null>(null);
  const keepEditing = useRef<View>(null);
  const writing = useRef(busy);
  writing.current = busy;
  const visible = requestedVisible && focused && calendarReady;
  const guarded = visible && (dirty || busy);
  useWebDraftReloadGuard(guarded);

  useLayoutEffect(() => {
    if (!visible) setReview(null);
  }, [visible]);

  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !guarded) return;
    const release = guardEditorHistory(window, editorBrowserEntry, (distance) => {
      if (!writing.current) setReview((current) => current ?? { kind: 'history', distance });
    }, () => window.location.pathname === pathname);
    releaseHistory.current = release;
    return () => {
      if (releaseHistory.current !== release) return;
      releaseHistory.current = null;
      release();
    };
  }, [guarded, pathname]);

  function requestClose() {
    if (busy || !visible) return;
    if (review) setReview(null);
    else if (dirty) setReview({ kind: 'close' });
    else close();
  }

  function requestRemoval() {
    if (busy || !visible || review || !remove) return;
    if (dirty) setReview({ kind: 'remove' });
    else remove();
  }

  function confirm() {
    if (busy || !visible || !review) return;
    setReview(null);
    if (review.kind === 'remove') {
      remove?.();
      return;
    }
    if (review.kind === 'history') {
      releaseHistory.current?.();
      releaseHistory.current = null;
      close();
      window.history.go(review.distance);
    } else close();
  }

  return (
    <BudgetDialog {...dialog} title={review ? 'Discard changes?' : title}
      close={requestClose} busy={busy} visible={visible} dismissOnBackdrop={dismissOnBackdrop}
      focusTarget={review ? keepEditing : focusTarget} focusTargetId={review ? undefined : focusTargetId}>
      {review ? (
        <>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {review.kind === 'remove' ? 'Removing the saved amount also discards the changes you entered.' : discardMessage}
          </Text>
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button ref={keepEditing} label="Keep editing" variant="secondary" onPress={() => setReview(null)} />
            <Button label={review.kind === 'remove' ? 'Discard changes and remove' : 'Discard changes'} variant="danger" onPress={confirm} />
          </View>
        </>
      ) : children(requestRemoval, requestClose)}
    </BudgetDialog>
  );
}

export { DraftReviewDialog as BudgetLimitDialog };
