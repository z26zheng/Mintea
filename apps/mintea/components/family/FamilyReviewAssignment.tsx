import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchFamilyTransactionReviewAssignment, setFamilyTransactionReviewAssignment,
  type FamilyTransactionReviewAssignment, type MinteaClient,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { LedgerActionChoice, LedgerActionDialog } from '../LedgerActionDialog';
import { Button, Card, ErrorNotice } from '../ui';

const muted = 'text-xs leading-5 text-ink-600 dark:text-ink-400';

export function FamilyReviewAssignment({ client, transactionId, readerId, disabled, onChanged }: {
  client: MinteaClient;
  transactionId: string;
  readerId: string;
  disabled: boolean;
  onChanged?: () => void;
}) {
  const { colors } = useTheme();
  const queryClient = useQueryClient();
  const [choice, setChoice] = useState<FamilyTransactionReviewAssignment | null>(null);
  const [opening, setOpening] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const submitting = useRef(false);
  const context = useQuery({
    queryKey: ['transactions', 'family-review-assignment', readerId, transactionId],
    queryFn: () => fetchFamilyTransactionReviewAssignment(client, transactionId),
    refetchOnWindowFocus: 'always', refetchOnMount: 'always', gcTime: 0,
  });
  const current = context.isSuccess && !context.isPaused ? context.data : null;
  const review = current?.can_edit && choice?.roster === current.roster && choice.revision === current.revision &&
    choice.transaction_updated_at === current.transaction_updated_at && choice.account_updated_at === current.account_updated_at
    ? choice : null;
  const save = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: ({ reviewed, reviewerId }: { reviewed: FamilyTransactionReviewAssignment; reviewerId: string | null }) =>
      setFamilyTransactionReviewAssignment(client, reviewed, reviewerId),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: ['transactions'] });
      onChanged?.();
    },
    onError: async (caught) => {
      setError((caught as Error & { code?: string }).code === '40001'
        ? 'The review changed. Check the current assignment and try again.'
        : 'Could not update the reviewer. Refresh and try again.');
      if (onlineManager.isOnline()) await context.refetch();
    },
    onSettled: () => { submitting.current = false; },
    gcTime: 0,
  });

  async function open() {
    if (opening || submitting.current || disabled) return;
    if (!onlineManager.isOnline()) {
      setError('Reconnect to check the current review assignment.');
      return;
    }
    setOpening(true);
    setError(null);
    try {
      const fresh = await context.refetch();
      if (onlineManager.isOnline() && fresh.isSuccess && fresh.data?.can_edit) setChoice(fresh.data);
    } finally {
      setOpening(false);
    }
  }

  function choose(reviewerId: string | null) {
    if (!review || disabled || submitting.current) return;
    setChoice(null);
    if (reviewerId === review.reviewer_user_id) return;
    if (!onlineManager.isOnline()) {
      setError('Reconnect and reopen the review assignment before changing the reviewer.');
      return;
    }
    submitting.current = true;
    setError(null);
    save.mutate({ reviewed: review, reviewerId });
  }

  if (context.isError || context.isPaused) {
    return <View className="px-4 pb-3"><ErrorNotice message="Could not check the review assignment."
      onRetry={() => { void context.refetch(); }} /></View>;
  }
  if (!current) return null;
  const label = (member: FamilyTransactionReviewAssignment['members'][number]) => member.user_id === readerId ? 'You' : member.label;
  const assigned = current.members.find(({ user_id }) => user_id === current.reviewer_user_id);
  const buttonLabel = assigned ? 'Change reviewer' : 'Assign reviewer';

  return (
    <Card className="gap-2 px-4 py-2.5">
      <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <View className="min-w-[100px] flex-1">
          <View className="flex-row items-center gap-1.5">
            <Ionicons aria-hidden name="person-circle-outline" size={17} color={colors.accent} accessible={false} />
            <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">Review assignment</Text>
          </View>
          <Text accessibilityLiveRegion="polite" className={muted}>{!assigned ? 'Unassigned'
            : assigned.user_id === readerId ? 'Assigned to you' : `Assigned to ${assigned.label}`}</Text>
        </View>
        {current.can_edit ? <Button label={buttonLabel} variant="ghost" disabled={disabled}
          loading={opening || save.isPending} onPress={() => { void open(); }} /> : null}
      </View>
      {error ? <ErrorNotice message={error} /> : null}
      {review && !disabled ? (
        <LedgerActionDialog title="Assign reviewer" onClose={() => setChoice(null)}>
          <Text className={muted}>Assigned reviews appear under Assigned to me in Transactions.</Text>
          {review.members.map((member, index) => (
            <LedgerActionChoice key={member.user_id} label={label(member)}
              detail={[
                review.members.some((candidate) => candidate.user_id !== member.user_id && label(candidate) === label(member)) ? `Member ${index + 1}` : null,
                review.reviewer_user_id === member.user_id ? 'Current reviewer' : null,
              ].filter(Boolean).join(' · ') || undefined}
              onPress={() => choose(member.user_id)} />
          ))}
          {review.reviewer_user_id ? <LedgerActionChoice label="Clear assignment" onPress={() => choose(null)} /> : null}
        </LedgerActionDialog>
      ) : null}
    </Card>
  );
}
