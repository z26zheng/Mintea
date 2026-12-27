import { useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { Pressable, Text, View } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  fetchFamilyReportRecipients, formatBudgetAmount, formatFullDate, formatMoney, isPlanningAmount,
  type FamilyReportRecipient, type FamilySavingsActivityRow, type FamilySavingsGoalSummary, type MinteaClient,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { BudgetDialog } from '../budget/BudgetDialog';
import { Button, ErrorNotice, Field, Skeleton } from '../ui';
import { MoneyField, readPlanMoney } from './fields';

export type FamilySavingsEditorMode =
  | { kind: 'create' }
  | { kind: 'edit' | 'contribute' | 'stop' | 'leave'; goal: FamilySavingsGoalSummary }
  | { kind: 'remove'; goal: FamilySavingsGoalSummary; entry: FamilySavingsActivityRow };

export type FamilySavingsChange =
  | { kind: 'create'; requestId: string; name: string; targetCents: number; recipients: FamilyReportRecipient[] }
  | { kind: 'edit'; goal: FamilySavingsGoalSummary; name: string; targetCents: number }
  | { kind: 'contribute'; goal: FamilySavingsGoalSummary; requestId: string; amountCents: number }
  | { kind: 'stop'; goal: FamilySavingsGoalSummary }
  | { kind: 'leave'; goal: FamilySavingsGoalSummary }
  | { kind: 'remove'; goal: FamilySavingsGoalSummary; entry: FamilySavingsActivityRow };

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const titles = {
  create: 'New Family goal', edit: 'Edit Family goal', contribute: 'Record a contribution',
  stop: 'Stop sharing this goal?', leave: 'Leave this goal?', remove: 'Remove your contribution?',
};

function recipientName(recipient: FamilyReportRecipient) {
  return recipient.display_name || recipient.email || 'Family member';
}

function writeError(error: Error) {
  if ('code' in error && ['22023', '40001', '42501'].includes(String(error.code))) return error.message;
  return 'Could not confirm the change. Try again when you’re connected.';
}

export function familyGoalRecipientsQuery(client: MinteaClient, householdId: string, userId: string | undefined) {
  return {
    queryKey: ['family', 'goal-recipients', userId, householdId],
    queryFn: ({ signal }: { signal: AbortSignal }) => fetchFamilyReportRecipients(client, householdId, signal),
    gcTime: 0,
    refetchOnMount: 'always' as const,
    refetchOnWindowFocus: 'always' as const,
    refetchOnReconnect: 'always' as const,
  };
}

export function FamilySavingsEditor({
  mode, householdId, latestGoal, visible, close, commit,
}: {
  mode: FamilySavingsEditorMode;
  householdId: string;
  latestGoal?: FamilySavingsGoalSummary;
  visible: boolean;
  close: () => void;
  commit: (change: FamilySavingsChange) => Promise<unknown>;
}) {
  const { client, session } = useAuth();
  const startingGoal = 'goal' in mode ? mode.goal : undefined;
  const [goal, setGoal] = useState(startingGoal);
  const [name, setName] = useState(startingGoal?.name ?? '');
  const [amount, setAmount] = useState(mode.kind === 'edit' ? formatBudgetAmount(mode.goal.target_cents) : '');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [attempted, setAttempted] = useState(false);
  const [review, setReview] = useState<FamilySavingsChange | undefined>(() =>
    mode.kind === 'stop' ? { kind: 'stop', goal: mode.goal }
      : mode.kind === 'leave' ? { kind: 'leave', goal: mode.goal }
        : mode.kind === 'remove' ? { kind: 'remove', goal: mode.goal, entry: mode.entry } : undefined);
  const recipients = useQuery({
    ...familyGoalRecipientsQuery(client, householdId, session?.user.id),
    enabled: visible && mode.kind === 'create',
  });
  const save = useMutation({ mutationFn: commit, onSuccess: close });
  const recipientList = recipients.data ?? [];
  const selected = recipientList.filter((recipient) => selectedIds.includes(recipient.user_id));
  const audienceReady = recipients.isSuccess && !recipients.isFetching && !recipients.isPaused;
  const noRecipients = audienceReady && recipientList.length === 0;
  const changedGoal = !!goal && goal.revision !== latestGoal?.revision;
  // Keep a submitted request frozen, including after a lost response. The
  // server can safely recognize retries even if the first write succeeded.
  const retry = !!save.error && !('code' in save.error && ['22023', '40001', '42501'].includes(String(save.error.code)));
  const cents = readPlanMoney(amount);
  const validAmount = cents !== null && cents > 0;
  const validName = name.trim().length > 0 && !/[\u0000-\u001f\u007f]/.test(name);
  const contributionFits = mode.kind !== 'contribute' || (cents !== null && isPlanningAmount((goal?.saved_cents ?? 0) + cents));

  function makeReview() {
    setAttempted(true);
    if (!validAmount || !contributionFits || ((mode.kind === 'create' || mode.kind === 'edit') && !validName)) return;
    if (mode.kind === 'create' && audienceReady && selected.length > 0 && selected.length === selectedIds.length) {
      setReview({ kind: 'create', requestId: randomUUID(), name: name.trim(), targetCents: cents, recipients: selected });
    } else if (mode.kind === 'edit' && goal && !changedGoal) {
      setReview({ kind: 'edit', goal, name: name.trim(), targetCents: cents });
    } else if (mode.kind === 'contribute' && goal && !changedGoal) {
      setReview({ kind: 'contribute', goal, requestId: randomUUID(), amountCents: cents });
    }
  }

  function loadLatest() {
    if (!latestGoal) return;
    setGoal(latestGoal);
    save.reset();
    if (mode.kind === 'edit') {
      setName(latestGoal.name);
      setAmount(formatBudgetAmount(latestGoal.target_cents));
    }
    setReview(mode.kind === 'stop' ? { kind: 'stop', goal: latestGoal }
      : mode.kind === 'leave' ? { kind: 'leave', goal: latestGoal }
        : mode.kind === 'remove' ? { kind: 'remove', goal: latestGoal, entry: mode.entry } : undefined);
  }

  const eligibilityChanged = review?.kind === 'create' && audienceReady && review.recipients.some((recipient) =>
    !recipientList.some((current) => current.user_id === recipient.user_id && current.membership_token === recipient.membership_token));
  const destructive = review?.kind === 'stop' || review?.kind === 'leave' || review?.kind === 'remove';

  if (!visible) return null;

  return (
    <BudgetDialog title={review && !destructive ? 'Review Family goal change' : titles[mode.kind]}
      subtitle={goal?.name} busy={save.isPending} close={close}>
      {review ? (
        <>
          <ReviewDetails review={review} />
          {eligibilityChanged ? <ErrorNotice message="The Family audience changed. Go back to review the current recipients." /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={review.kind === 'stop' ? 'Stop sharing' : review.kind === 'leave' ? 'Leave goal' : review.kind === 'remove' ? 'Remove contribution'
              : review.kind === 'create' ? 'Share goal' : review.kind === 'edit' ? 'Save goal' : 'Record contribution'}
              variant={destructive ? 'danger' : 'primary'} loading={save.isPending}
              disabled={(changedGoal || (review.kind === 'create' && (!audienceReady || eligibilityChanged))) && !retry}
              onPress={() => save.mutate(review)} />
            <Button label={destructive ? 'Cancel' : 'Back'} variant="ghost" disabled={save.isPending} onPress={() => {
              if (destructive) close();
              else {
                if (eligibilityChanged) setSelectedIds([]);
                save.reset();
                setReview(undefined);
              }
            }} />
          </View>
        </>
      ) : (
        <>
          {mode.kind === 'create' || mode.kind === 'edit' ? (
            <Field label="Goal name" value={name} maxLength={40} onChangeText={setName}
              error={attempted && !validName ? 'Enter a goal name.' : undefined} />
          ) : null}
          <MoneyField label={mode.kind === 'contribute' ? 'Contribution (USD)' : 'Target amount (USD)'} value={amount}
            onChange={setAmount} error={attempted && (!validAmount || !contributionFits)
              ? !contributionFits && validAmount ? 'This amount would exceed the supported total.' : 'Enter a positive amount.' : undefined} />
          {mode.kind === 'create' ? (
            <View className="gap-2">
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Who can see and contribute?</Text>
              {recipients.isPaused ? <Text className={detail}>Connect to check Family recipients.</Text> : recipients.isError ? (
                <ErrorNotice message="Could not load Family recipients." onRetry={() => { void recipients.refetch(); }} />
              ) : recipients.isFetching || recipients.isPending ? <Skeleton className="h-16" /> : recipientList.length ? (
                recipientList.map((recipient) => {
                  const checked = selectedIds.includes(recipient.user_id);
                  return (
                    <Pressable key={recipient.user_id} accessibilityRole="checkbox" accessibilityState={{ checked }} aria-checked={checked}
                      onPress={() => setSelectedIds((ids) => checked ? ids.filter((id) => id !== recipient.user_id) : [...ids, recipient.user_id])}
                      className={`min-h-12 justify-center rounded-xl border px-3 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 ${checked
                        ? 'border-mint-500 bg-mint-50 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                      <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{recipientName(recipient)}</Text>
                      {recipient.display_name && recipient.email ? <Text className="text-xs text-ink-500 dark:text-ink-400">{recipient.email}</Text> : null}
                    </Pressable>
                  );
                })
              ) : <Text className={detail}>No Family recipients are available. Open Family to invite someone.</Text>}
              {attempted && audienceReady && !noRecipients && (!selected.length || selected.length !== selectedIds.length) ? (
                <ErrorNotice message="Choose at least one current Family recipient." />
              ) : null}
            </View>
          ) : null}
          <Button label="Review" className="self-start" onPress={makeReview}
            disabled={changedGoal || (mode.kind === 'create' && (!audienceReady || noRecipients))} />
        </>
      )}
      {changedGoal && latestGoal ? (
        <View className="gap-2">
          <Text className={detail}>This goal changed. Load the latest progress and audience to review again.</Text>
          <Button label="Load latest goal" variant="secondary" className="self-start" disabled={save.isPending} onPress={loadLatest} />
        </View>
      ) : null}
      {save.error ? <ErrorNotice message={writeError(save.error)} /> : null}
    </BudgetDialog>
  );
}

function ReviewDetails({ review }: { review: FamilySavingsChange }) {
  if (review.kind === 'stop') return (
    <Text className={detail}>
      This removes the goal and its recorded activity from everyone’s Family view, including yours.
    </Text>
  );
  if (review.kind === 'leave') return (
    <Text className={detail}>
      You’ll lose access to this goal. Your contributions will be removed from its progress and activity.
    </Text>
  );
  if (review.kind === 'remove') return (
    <Text className={detail}>
      Remove the {formatMoney(review.entry.amount_cents)} you recorded on {formatFullDate(review.entry.recorded_on)}?
    </Text>
  );
  if (review.kind === 'create') return (
    <View className="gap-2">
      <Text className={detail}>{review.name} · {formatMoney(review.targetCents)} USD target · {formatMoney(0)} recorded</Text>
      <Text className={detail}>You and {review.recipients.map(recipientName).join(', ')} can see the goal and record contributions.</Text>
      <Text className={detail}>Contributions track progress. Any transfers happen outside Mintea.</Text>
    </View>
  );
  if (review.kind === 'edit') return (
    <Text className={detail}>
      Save {review.name} with a target of {formatMoney(review.targetCents)} USD. Progress comes from recorded contributions.
    </Text>
  );
  return (
    <View className="gap-2">
      <Text className={detail}>{formatMoney(review.amountCents)} USD contribution · {formatMoney(review.goal.saved_cents + review.amountCents)} total recorded</Text>
      <Text className={detail}>{review.goal.participants.join(', ')} can see the contribution. Any transfers happen outside Mintea.</Text>
    </View>
  );
}
