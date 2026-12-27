import { useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  fetchFamilyTransactionAttribution, setFamilyTransactionAttribution,
  type FamilyTransactionAttribution as Attribution, type MinteaClient,
} from '@mintea/core';

import { LedgerActionChoice, LedgerActionDialog } from '../LedgerActionDialog';
import { Button, ErrorNotice } from '../ui';

export function FamilyTransactionAttribution({ client, transactionId, readerId, direction, disabled }: {
  client: MinteaClient;
  transactionId: string;
  readerId: string;
  direction: 'in' | 'out' | null;
  disabled: boolean;
}) {
  const queryClient = useQueryClient();
  const [review, setReview] = useState<Attribution | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const submitting = useRef(false);
  const context = useQuery({
    queryKey: ['transactions', 'family-attribution', transactionId, readerId],
    queryFn: () => fetchFamilyTransactionAttribution(client, transactionId),
    refetchOnWindowFocus: 'always',
  });
  const save = useMutation({
    mutationFn: ({ reviewed, memberId }: { reviewed: Attribution; memberId: string | null }) =>
      setFamilyTransactionAttribution(client, reviewed, memberId),
    onSuccess: async () => {
      setMessage('Family attribution saved.');
      await queryClient.invalidateQueries({ queryKey: ['transactions'] });
    },
    onError: async (error) => {
      setMessage((error as Error & { code?: string }).code === '40001'
        ? 'Family attribution changed. Review the current choices and try again.'
        : 'Could not confirm the attribution change. Review the current choice.');
      await context.refetch();
    },
    onSettled: () => { submitting.current = false; },
  });

  async function open() {
    const result = await context.refetch();
    if (!result.isError && result.data?.can_edit) {
      setMessage(null);
      setReview(result.data);
    }
  }

  function choose(memberId: string | null) {
    if (!review || submitting.current || disabled) return;
    setReview(null);
    if (memberId === review.member_user_id) return;
    submitting.current = true;
    save.mutate({ reviewed: review, memberId });
  }

  if (context.isError) return <ErrorNotice message="Could not verify Family attribution." onRetry={() => { void context.refetch(); }} />;
  if (!context.data) return null;
  const current = context.data;
  const matchesReview = review && review.roster === current.roster && review.revision === current.revision
    && review.account_updated_at === current.account_updated_at && review.transaction_updated_at === current.transaction_updated_at;
  const labelFor = ({ user_id, label }: Attribution['members'][number]) => user_id === readerId ? 'You' : label;
  const member = current.members.find(({ user_id }) => user_id === current.member_user_id);
  const label = member ? labelFor(member) : 'Unassigned';
  const title = direction === 'out' ? 'Who spent this?' : direction === 'in' ? 'Who received this?' : 'Attribute transaction';

  return (
    <View className="gap-1">
      <Text className="text-sm font-medium text-ink-700 dark:text-ink-300">Family attribution</Text>
      <View className="flex-row flex-wrap items-center justify-between gap-2">
        <Text className="text-sm text-ink-900 dark:text-ink-100">{label}</Text>
        {current.can_edit ? <Button label="Change attribution" variant="ghost"
          disabled={disabled || context.isFetching} loading={save.isPending} onPress={() => { void open(); }} /> : null}
      </View>
      {current.transaction_id !== transactionId ? (
        <Text className="text-xs text-ink-600 dark:text-ink-400">Set on the original transaction.</Text>
      ) : null}
      {message || (review && !matchesReview) ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-ink-700 dark:text-ink-200">
          {message ?? 'Family attribution changed. Review the current choices.'}
        </Text>
      ) : null}
      {review && matchesReview && current.can_edit ? (
        <LedgerActionDialog title={title} onClose={() => setReview(null)}>
          <LedgerActionChoice label="Unassigned" detail={review.member_user_id === null ? 'Current choice' : undefined}
            disabled={disabled} onPress={() => choose(null)} />
          {review.members.map((entry) => {
            const name = labelFor(entry);
            const sharedName = review.members.some((member) => member.user_id !== entry.user_id && labelFor(member) === name);
            const detail = [sharedName ? entry.email : null, review.member_user_id === entry.user_id ? 'Current choice' : null]
              .filter(Boolean).join(' · ');
            return <LedgerActionChoice key={entry.user_id} label={name} detail={detail || undefined}
              disabled={disabled} onPress={() => choose(entry.user_id)} />;
          })}
        </LedgerActionDialog>
      ) : null}
    </View>
  );
}
