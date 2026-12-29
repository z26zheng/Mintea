import { useEffect, useRef, useState } from 'react';
import { Platform, Text, View } from 'react-native';
import { formatFullDate, previewManualAccountRemoval, type AccountRow, type ManualAccountRemovalReview } from '@mintea/core';
import { useClient } from '../lib/auth';

import { LedgerActionDialog } from './LedgerActionDialog';
import { Button, ErrorNotice, Loading } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

/** The preview is a fixed decision. A background refresh must not silently replace it. */
export function ManualRemovalDialog({ account, accountLabel, busy, failure, onRemove, onCancel, onExport, onOpenReceipts, onReload }: {
  account: AccountRow;
  accountLabel: string;
  busy: boolean;
  failure: Error | null;
  onRemove: (review: ManualAccountRemovalReview) => void;
  onCancel: () => void;
  onExport: () => void;
  onOpenReceipts: (transactionId: string) => void;
  onReload: () => Promise<void>;
}) {
  const client = useClient();
  const [review, setReview] = useState<ManualAccountRemovalReview | null>(null);
  const [loadError, setLoadError] = useState(false);
  const [attempt, setAttempt] = useState(0);
  const [reloading, setReloading] = useState(false);
  const [receiptLimit, setReceiptLimit] = useState(5);
  const cancelButton = useRef<View>(null);
  const retryButton = useRef<View>(null);

  useEffect(() => {
    let active = true;
    void previewManualAccountRemoval(client, account.id)
      .then((result) => { if (active) setReview(result); })
      .catch(() => { if (active) setLoadError(true); });
    return () => { active = false; };
  }, [account.id, attempt, client]);

  const stale = Boolean(review && review.account_updated_at !== account.updated_at);
  const failed = failure || stale || loadError;
  const receiptCount = (review?.available_receipts ?? 0) + (review?.unfinished_receipts ?? 0);
  const canRemove = !failed && review !== null && !busy && !reloading && receiptCount === 0;
  const explanation = loadError ? 'Couldn’t check this account. Review the latest details before removing it.'
    : stale || (failure as { code?: string } | null)?.code === '40001'
      ? 'The account or its history changed. Check the latest totals before deciding.'
      : 'Removal could not be confirmed. Check the account again before retrying.';

  useEffect(() => {
    if (Platform.OS !== 'web' || busy || reloading) return;
    const frame = requestAnimationFrame(() => (failed ? retryButton : cancelButton).current?.focus());
    return () => cancelAnimationFrame(frame);
  }, [busy, reloading, failed]);

  async function reload() {
    if (busy || reloading) return;
    setReloading(true);
    setReview(null);
    setLoadError(false);
    try {
      await onReload();
      setAttempt((previous) => previous + 1);
    } catch {
      setLoadError(true);
    } finally {
      setReloading(false);
    }
  }

  return (
    <LedgerActionDialog title="Remove account?" onClose={() => { if (!busy) onCancel(); }}>
      <Text className="text-lg font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{accountLabel}</Text>
      <Text className={detail}>
        This account and its history will disappear from lists, reports and future exports{account.visibility === 'family' ? ' for everyone in your Family' : ''}.
      </Text>
      {reloading || (!review && !failed) ? <Loading label="Checking affected records" /> : failed ? (
        <>
          <ErrorNotice message={explanation} />
          <Button ref={retryButton} label="Review latest details" variant="secondary" disabled={busy} onPress={() => void reload()} />
        </>
      ) : review ? (
        <View className="my-1 gap-2 rounded-2xl bg-ink-50 p-3 dark:bg-ink-950">
          <Text className={detail}>{review.recovery_window_days
            ? `You can restore this account privately from Accounts for up to ${review.recovery_window_days} days. Its history and import records can remain in Mintea after that deadline. Previously hidden items stay hidden. Sharing and transfer links stay cleared.`
            : 'You can’t restore this account. Its history and import records can remain in Mintea after removal.'}</Text>
          <Count label="Posted transactions" count={review.posted_count} />
          <Count label="Pending transactions" count={review.pending_count} />
          {review.hidden_count ? <Text className={detail}>Includes {review.hidden_count.toLocaleString()} hidden.</Text> : null}
          <Count label="Balance snapshots" count={review.balance_point_count} />
          {review.holding_count ? <Count label="Holdings" count={review.holding_count} /> : null}
          {review.retained_sales ? <>
            <Count label="Your recorded investment sales" count={review.retained_sales} />
            <Text className={detail}>Your sale records remain in Recorded sales and the portable archive.</Text>
          </> : null}
          {receiptCount ? <>
            <Count label="Available receipt files" count={review.available_receipts} />
            <Count label="Unfinished receipt uploads or removals" count={review.unfinished_receipts} />
            <Text className={detail}>Open each receipt gallery to download the files you want to keep. Remove the attachments and resolve any unfinished uploads before removing this account.</Text>
            {review.receipt_transactions.slice(0, receiptLimit).map((entry) => (
              <Button key={entry.transaction_id} label={`Receipts for ${entry.description} · ${formatFullDate(entry.posted_on)}`}
                variant="secondary" disabled={busy} onPress={() => onOpenReceipts(entry.transaction_id)} />
            ))}
            {review.receipt_transactions.length > receiptLimit ? <Button label="Show more receipt galleries" variant="ghost"
              onPress={() => setReceiptLimit((limit) => limit + 5)} /> : null}
            {review.receipt_transactions.length === 50 ? <Text className={detail}>Reopen this review after resolving these galleries to check for earlier receipts.</Text> : null}
          </> : null}
          {review.affected_transfer_receipts ? <>
            <Count label="Your savings transfer receipts" count={review.affected_transfer_receipts} />
            <Text className={detail}>Your recorded transfer evidence stays in the linked goal’s history. Its source may become unavailable.</Text>
          </> : null}
          {review.linked_transfer_count ? <>
            <Count label="Transfer links" count={review.linked_transfer_count} />
            <Text className={detail}>The other side of each transfer stays in its account and loses its match.</Text>
          </> : null}
          {review.own_goal_count ? <Count label="Your linked goals" count={review.own_goal_count} /> : null}
          {review.own_bill_count ? <Count label="Your linked bills" count={review.own_bill_count} /> : null}
          {review.own_goal_count || review.own_bill_count ? (
            <Text className={detail}>Your plans stay saved. This account will no longer be available to them.</Text>
          ) : null}
        </View>
      ) : null}
      <Button label="Export first" variant="ghost" disabled={busy || reloading} onPress={onExport} />
      <Button ref={cancelButton} label="Cancel" variant="secondary" disabled={busy} onPress={onCancel} />
      <Button label="Remove account" variant="danger" loading={busy} disabled={!canRemove}
        onPress={() => { if (canRemove) onRemove(review); }} />
    </LedgerActionDialog>
  );
}

function Count({ label, count }: { label: string; count: number }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-2">
      <Text className={detail}>{label}</Text>
      <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{count.toLocaleString()}</Text>
    </View>
  );
}
