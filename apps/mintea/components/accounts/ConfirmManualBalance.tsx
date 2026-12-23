import { useRef } from 'react';
import { Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountBalanceHistoryKey, cardUsageBalancesKey, confirmManualAccountBalance, currentManualBalanceQuery, formatExactMoney,
  formatFullDate, historicalCurrencyBalancesKey, manualAccountAmountInput, profileQuery, syncedSavingsGoalsKey,
  type AccountRow, type MinteaClient,
} from '@mintea/core';
import { useReportingDate } from '../../lib/useReportingDate';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { Button, ErrorNotice } from '../ui';

export function ConfirmManualBalance({ account, client, viewerId, disabled, onBusy, refreshAccount, onDone }: {
  account: AccountRow;
  client: MinteaClient;
  viewerId: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  refreshAccount: () => Promise<unknown>;
  onDone: () => void;
}) {
  const queryClient = useQueryClient();
  const pending = useRef(false);
  const focus = useInlineFocus<'done'>();
  const opener = useRef<Element | null>(null);
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused &&
    profile.data.id === viewerId && profile.data.household_id === account.household_id ? profile.data.timezone : undefined;
  const reportingDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? reportingDay : '';
  const recorded = useQuery(currentManualBalanceQuery(client, viewerId, account, today));
  const save = useMutation({
    networkMode: 'always', gcTime: 0,
    mutationFn: ({ reviewed, date, snapshot }: { reviewed: AccountRow; date: string; snapshot: NonNullable<typeof recorded.data> | null }) =>
      confirmManualAccountBalance(client, reviewed, date, snapshot),
    onSuccess: async () => {
      focus.request('done', opener.current);
      await Promise.all([
        accountBalanceHistoryKey, historicalCurrencyBalancesKey, ['financial-chart'], ['net-worth'],
        syncedSavingsGoalsKey(viewerId, account.household_id),
        ...(account.type === 'credit' ? [[...cardUsageBalancesKey, viewerId, account.household_id]] : []),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
  });
  const snapshot = recorded.data;
  const alreadyConfirmed = snapshot?.balanceCents === account.current_balance_cents && snapshot.currency === account.currency;
  const justConfirmed = save.data?.confirmed_on === today && save.variables?.reviewed.updated_at === account.updated_at &&
    (alreadyConfirmed || !recorded.isSuccess);
  const errorCode = (save.error as (Error & { code?: string }) | null)?.code;
  const conflict = errorCode === '40001';
  const confirmationUnavailable = errorCode === 'PGRST202' || errorCode === '42883' ||
    (account.type === 'credit' && errorCode === '42501' &&
      save.error?.message === 'Only the owner of a manual cash account can confirm its balance.');
  const unavailable = profile.isError || profile.isPaused || recorded.isError || recorded.isPaused;
  const checking = !today || profile.isFetching || recorded.isPending || recorded.isFetching;
  const locked = disabled || save.isPending || pending.current;

  function confirm() {
    if (pending.current || locked || checking || unavailable || conflict || alreadyConfirmed || snapshot === undefined) return;
    opener.current = focus.captureOrigin();
    pending.current = true;
    onBusy(true);
    void save.mutateAsync({ reviewed: account, date: today, snapshot }).catch(() => {}).finally(() => {
      pending.current = false;
      onBusy(false);
    });
  }

  async function reload() {
    if (pending.current || locked) return;
    save.reset();
    await Promise.all([refreshAccount(), profile.refetch(), ...(today ? [recorded.refetch()] : [])]);
  }

  function balanceLabel(cents: number, currency?: string | null) {
    const amount = account.is_asset ? cents : Math.abs(cents);
    const value = currency ? formatExactMoney(amount, currency) : manualAccountAmountInput(amount, true);
    const direction = account.is_asset || cents === 0 ? '' : cents < 0 ? ' owed' : ' in credit';
    return value + direction + (currency ? '' : ' (currency unverified)');
  }

  const previous = snapshot && balanceLabel(snapshot.balanceCents, snapshot.currency);
  const confirmedAmount = balanceLabel(account.current_balance_cents, account.currency);

  return (
    <View className="items-start gap-2">
      {alreadyConfirmed || justConfirmed ? (
        <Text accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          Balance confirmed for {formatFullDate(today)}.
        </Text>
      ) : unavailable || conflict ? (
        <ErrorNotice message={conflict ? save.error!.message : 'Couldn’t check today’s balance history.'}
          onRetry={locked ? undefined : () => { void reload(); }} />
      ) : checking ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking today’s balance history…</Text>
      ) : (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {previous ? `Today’s snapshot is ${previous}. Confirming replaces it with ${confirmedAmount}.`
            : `Record ${confirmedAmount} in Balance history for today.`}
        </Text>
      )}
      {save.error && !conflict && !alreadyConfirmed && !justConfirmed ? (
        <ErrorNotice message={confirmationUnavailable ? 'Balance confirmation isn’t available yet. Try again after Mintea updates.' : save.error.message} />
      ) : null}
      {justConfirmed ? <Button ref={locked ? undefined : focus.target('done')} label="Done" onPress={onDone} disabled={locked} />
        : alreadyConfirmed || unavailable || conflict ? null : (
          <Button label="Confirm today’s balance" variant="secondary" onPress={confirm}
            loading={save.isPending} disabled={locked || checking || snapshot === undefined} />
        )}
    </View>
  );
}
