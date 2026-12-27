import { useRef, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery } from '@tanstack/react-query';
import { useRouter } from 'expo-router';
import {
  formatMoney,
  listSavingsFundingAccounts,
  setSavingsGoalFunding,
  type SyncedSavingsGoal,
} from '@mintea/core';

import { useAuth } from '../../lib/auth';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, ErrorNotice, Skeleton } from '../ui';

export function SavingsFundingEditor({
  goal, scope, visible, close, refresh,
}: {
  goal: SyncedSavingsGoal;
  scope: string | null;
  visible: boolean;
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const { client, mfaStatus } = useAuth();
  const router = useRouter();
  const saving = useRef(false);
  const [accountId, setAccountId] = useState<string | null>(goal.funding?.accountId ?? null);
  const [unlinking, setUnlinking] = useState(false);
  const [expectedRevision, setExpectedRevision] = useState(goal.revision);
  const changed = goal.revision !== expectedRevision;
  const requireCalendar = useRequireHouseholdCalendar();
  const choices = useQuery({
    queryKey: ['accounts', 'savings-funding-choices', scope, goal.id, goal.revision],
    queryFn: () => listSavingsFundingAccounts(client),
    enabled: visible && !!scope && mfaStatus === 'ready',
    refetchOnMount: 'always',
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
    gcTime: 0,
  });
  const save = useMutation({
    networkMode: 'always',
    retry: false,
    mutationFn: (selected: string | null) => {
      requireCalendar();
      if (!onlineManager.isOnline() || !visible || !scope || mfaStatus !== 'ready' || changed) {
        throw new Error('Verify the current goal before changing its account link.');
      }
      return setSavingsGoalFunding(client, { id: goal.id, revision: expectedRevision }, selected);
    },
    onSuccess: async () => {
      await refresh();
      close();
    },
    onError: async () => { await refresh(); },
  });
  const chosen = choices.data?.find((account) => account.id === accountId);
  const canAssign = !changed && !choices.isError && !choices.isFetching && !choices.isPaused && chosen &&
    (!chosen.assignedGoalId || chosen.assignedGoalId === goal.id) && accountId !== goal.funding?.accountId;

  async function confirm(selected: string | null) {
    if (saving.current || changed) return;
    saving.current = true;
    try {
      await save.mutateAsync(selected);
    } catch {
      // A failed write keeps the chosen account and reports the error in the dialog.
    } finally {
      saving.current = false;
    }
  }

  return (
    <>
      <DialogFocusReturn />
      <BudgetDialog headingLevel={2} title={goal.funding ? 'Goal funding account' : 'Link a savings account'} subtitle={goal.name}
        visible={visible} busy={save.isPending} close={() => { if (!saving.current) close(); }}>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          One account can fund one of your synced goals. Mintea counts up to your goal amount using the lower of the recorded and available balances when both exist. This link tracks savings without moving money.
        </Text>
        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
          Your saved manual record of {formatMoney(goal.savedCents)} stays separate and returns if you switch to manual tracking.
        </Text>
        {choices.isFetching ? <Skeleton className="h-20" /> : null}
        {choices.isError ? <ErrorNotice message="Could not load eligible savings accounts." onRetry={() => { void choices.refetch(); }} /> : null}
        {choices.isPaused ? <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Connect to check eligible savings accounts.</Text> : null}
        {!choices.isError && !choices.isFetching && !choices.isPaused && choices.data?.length ? (
          <View accessibilityRole="radiogroup" accessibilityLabel="Savings account" className="gap-2">
            {choices.data.map((account) => {
              const selected = account.id === accountId;
              const assigned = account.assignedGoalId !== null && account.assignedGoalId !== goal.id;
              const disabled = assigned || save.isPending;
              return (
                <Pressable key={account.id} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled }}
                aria-checked={selected}
                  disabled={disabled} onPress={() => { setAccountId(account.id); setUnlinking(false); }}
                  className={`min-h-12 justify-center rounded-xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected ? 'border-mint-400 bg-mint-50 dark:border-mint-700 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}
                >
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{account.name}</Text>
                  {assigned || account.shared ? (
                    <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                      {assigned ? 'Linked to another of your goals' : 'Family account · this goal stays private'}
                    </Text>
                  ) : null}
                </Pressable>
              );
            })}
          </View>
        ) : choices.data?.length === 0 && !choices.isFetching && !choices.isError && !choices.isPaused ? (
          <View className="items-start gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">No eligible accounts. Add a USD savings, money-market, or manual cash account to link it to a goal.</Text>
            <Button label="Review accounts" variant="secondary" onPress={() => {
              close();
              router.push('/(tabs)/accounts');
            }} />
          </View>
        ) : null}
        {save.error ? <ErrorNotice message={save.error.message} /> : null}
        {changed && !save.isPending ? (
          <View className="gap-1">
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">This goal changed. Load its latest funding choice to continue.</Text>
            <Button label="Load latest funding" variant="ghost" className="self-start" onPress={() => {
              setExpectedRevision(goal.revision);
              setAccountId(goal.funding?.accountId ?? null);
              setUnlinking(false);
              save.reset();
              void choices.refetch();
            }} />
          </View>
        ) : null}
        {unlinking ? (
          <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              Resume manual tracking from {formatMoney(goal.savedCents)}?
            </Text>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Resume manual tracking" disabled={changed} loading={save.isPending} onPress={() => { void confirm(null); }} />
              <Button label="Keep account link" variant="ghost" disabled={save.isPending} onPress={() => setUnlinking(false)} />
            </View>
          </View>
        ) : (
          <View className="flex-row flex-wrap gap-2">
            <Button label={goal.funding ? 'Change account' : 'Link account'} disabled={!canAssign} loading={save.isPending}
              onPress={() => { if (chosen && canAssign) void confirm(chosen.id); }} />
            {goal.funding ? (
              <Button label="Switch to manual" variant="ghost" disabled={changed || save.isPending} onPress={() => setUnlinking(true)} />
            ) : null}
          </View>
        )}
      </BudgetDialog>
    </>
  );
}
