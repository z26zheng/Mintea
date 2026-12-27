import { useLayoutEffect, useRef, useState, type ComponentProps } from 'react';
import { useIsFocused, usePathname } from 'expo-router';
import { Platform, Text, View } from 'react-native';
import { formatMoney } from '@mintea/core';

import { useHouseholdCalendarReady } from '../../lib/householdCalendar';
import { editorBrowserEntry, guardEditorHistory } from '../../lib/transactionEditorExit';
import { useWebDraftReloadGuard } from '../../lib/useWebDraftReloadGuard';
import { Button } from '../ui';
import { BudgetDialog } from './BudgetDialog';

type Exit = { kind: 'close'; action?: () => void } | { kind: 'remove' } | { kind: 'history'; distance: number };

type Removal = { title: string; amountCents: number; label: string; confirm: () => void };

export function hasBudgetAmountDraft(draft: string, amount: number | null, saved: number | null | undefined) {
  return saved == null ? draft.trim() !== '' : amount !== saved;
}

/** The editor owns its values while the dialog asks what to do with them. */
export function DraftReviewDialog({ dirty, busy = false, close, removal, removalOnly = false, children, focusTarget, focusTargetId, title,
  visible: requestedVisible = true, dismissOnBackdrop = true, discardMessage = 'Your unsaved budget changes will be cleared.', ...dialog }:
  Pick<ComponentProps<typeof BudgetDialog>, 'title' | 'subtitle' | 'headingLevel' | 'close' | 'busy' | 'focusTarget' |
    'focusTargetId' | 'visible' | 'onDismiss' | 'dismissOnBackdrop' | 'refocusOnTitleChange'> & {
    dirty: boolean;
    discardMessage?: string;
    removal?: Removal | undefined;
    removalOnly?: boolean;
    children?: (requestRemoval: () => void, requestClose: () => void,
      requestDiscard: (action: () => void) => void) => ComponentProps<typeof BudgetDialog>['children'];
  }) {
  const focused = useIsFocused();
  const calendarReady = useHouseholdCalendarReady();
  const pathname = usePathname();
  const [review, setReview] = useState<Exit | null>(null);
  const releaseHistory = useRef<(() => void) | null>(null);
  const keepEditing = useRef<View>(null);
  const writing = useRef(busy);
  const visible = requestedVisible && focused && calendarReady;
  const removalReview = removal && (removalOnly || review?.kind === 'remove') ? removal : undefined;
  const reviewing = Boolean(review || removalReview);
  const cancelRemoval = useRef<(() => void) | null>(null);
  cancelRemoval.current = visible && removalReview ? (removalOnly ? close : () => setReview(null)) : null;
  writing.current = busy;
  const guarded = visible && (dirty || busy || Boolean(removalReview));
  useWebDraftReloadGuard(visible && (dirty || busy));

  useLayoutEffect(() => {
    if (!visible) setReview(null);
  }, [visible]);

  useLayoutEffect(() => {
    if (Platform.OS !== 'web' || typeof window === 'undefined' || !guarded) return;
    const release = guardEditorHistory(window, editorBrowserEntry, (distance) => {
      if (writing.current) return;
      if (cancelRemoval.current) dismissRemoval();
      else setReview((current) => current ?? { kind: 'history', distance });
    }, () => window.location.pathname === pathname);
    releaseHistory.current = release;
    return () => {
      if (releaseHistory.current !== release) return;
      releaseHistory.current = null;
      release();
    };
  }, [guarded, pathname]);

  function dismissRemoval() {
    const cancel = cancelRemoval.current;
    cancelRemoval.current = null;
    cancel?.();
  }

  function requestDiscard(action: () => void) {
    if (writing.current || !visible || reviewing) return;
    if (dirty) setReview({ kind: 'close', action });
    else action();
  }

  function requestClose() {
    if (writing.current || !visible) return;
    if (removalReview) dismissRemoval();
    else if (review) setReview(null);
    else if (dirty) setReview({ kind: 'close' });
    else close();
  }

  function requestRemoval() {
    if (writing.current || !visible || review || !removal) return;
    setReview({ kind: 'remove' });
  }

  function confirm() {
    if (busy || !visible || !review) return;
    setReview(null);
    if (review.kind === 'history') {
      releaseHistory.current?.();
      releaseHistory.current = null;
      close();
      window.history.go(review.distance);
    } else if (review.kind === 'close') (review.action ?? close)();
  }

  function confirmRemoval() {
    if (writing.current || !removalReview || !cancelRemoval.current) return;
    cancelRemoval.current = null;
    writing.current = true;
    setReview(null);
    removalReview.confirm();
  }

  return (
    <BudgetDialog {...dialog} title={removalReview?.title ?? (review ? 'Discard changes?' : title)}
      close={requestClose} busy={busy} visible={visible} dismissOnBackdrop={dismissOnBackdrop}
      focusTarget={reviewing ? keepEditing : focusTarget} focusTargetId={reviewing ? undefined : focusTargetId}>
      {reviewing ? (
        <>
          <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {removalReview ? `The saved ${formatMoney(removalReview.amountCents)} amount will be removed from the shared budget.` : discardMessage}
          </Text>
          {removalReview && dirty ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            Removing the saved amount also discards the changes you entered.
          </Text> : null}
          <View className="flex-row flex-wrap justify-end gap-2">
            <Button ref={keepEditing} label={removalReview && !dirty ? 'Cancel' : 'Keep editing'} variant="secondary" disabled={busy} onPress={requestClose} />
            <Button label={removalReview ? (dirty ? 'Discard changes and remove' : removalReview.label) : 'Discard changes'}
              variant="danger" disabled={busy} onPress={removalReview ? confirmRemoval : confirm} />
          </View>
        </>
      ) : children?.(requestRemoval, requestClose, requestDiscard)}
    </BudgetDialog>
  );
}

export { DraftReviewDialog as BudgetLimitDialog };
