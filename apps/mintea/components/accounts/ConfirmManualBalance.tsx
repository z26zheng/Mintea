import { useRef } from 'react';
import { Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountBalanceHistoryKey, cardUsageBalancesKey, confirmManualAccountBalance, currentManualBalanceQuery, formatExactMoney,
  formatFullDate, historicalCurrencyBalancesKey, manualAccountAmountInput, profileQuery, saveManualAccount, syncedSavingsGoalsKey,
  type AccountRow, type MinteaClient,
} from '@mintea/core';
import { useReportingDate } from '../../lib/useReportingDate';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { Button, ErrorNotice, Field } from '../ui';

type BalanceEdit = {
  value: string;
  changedCents?: number;
  invalid: boolean;
  onChange: (value: string) => void;
  onSaved: () => void;
};

export function ConfirmManualBalance({ account, client, viewerId, disabled, onBusy, refreshAccount, onDone, edit }: {
  account: AccountRow;
  client: MinteaClient;
  viewerId: string;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  refreshAccount: () => Promise<unknown>;
  onDone: () => void;
  edit?: BalanceEdit;
}) {
  const queryClient = useQueryClient();
  const pending = useRef(false);
  const completed = useRef(false);
  const focus = useInlineFocus<'done'>();
  const opener = useRef<Element | null>(null);
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused &&
    profile.data.id === viewerId && profile.data.household_id === account.household_id ? profile.data.timezone : undefined;
  const reportingDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? reportingDay : '';
  const recorded = useQuery(currentManualBalanceQuery(client, viewerId, account, today));
  const save = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: async ({ reviewed, date, snapshot, changedCents }: {
      reviewed: AccountRow; date: string; snapshot: NonNullable<typeof recorded.data> | null; changedCents?: number;
    }) => {
      if (changedCents !== undefined) {
        const updated = await saveManualAccount(client, reviewed, { balanceCents: changedCents });
        return { kind: 'updated' as const, cents: updated.current_balance_cents, currency: updated.currency };
      }
      const confirmed = await confirmManualAccountBalance(client, reviewed, date, snapshot);
      return { kind: 'confirmed' as const, date: confirmed.confirmed_on };
    },
    onSuccess: async (result) => {
      if (edit) {
        completed.current = true;
        edit.onSaved();
      }
      focus.request('done', opener.current);
      if (result.kind === 'updated') {
        await queryClient.invalidateQueries();
        return;
      }
      await Promise.all([
        accountBalanceHistoryKey, historicalCurrencyBalancesKey, ['financial-chart'], ['net-worth'],
        syncedSavingsGoalsKey(viewerId, account.household_id),
        ...(account.type === 'credit' ? [[...cardUsageBalancesKey, viewerId, account.household_id]] : []),
      ].map((queryKey) => queryClient.invalidateQueries({ queryKey })));
    },
  });
  const snapshot = recorded.data;
  const changedCents = edit?.changedCents;
  const edited = edit?.invalid || changedCents !== undefined;
  const alreadyConfirmed = !edited &&
    snapshot?.balanceCents === account.current_balance_cents && snapshot.currency === account.currency;
  const result = edit ? save.data : undefined;
  const justConfirmed = save.data?.kind === 'confirmed' && save.data.date === today &&
    save.variables?.reviewed.updated_at === account.updated_at &&
    (alreadyConfirmed || !recorded.isSuccess);
  const errorCode = (save.error as (Error & { code?: string }) | null)?.code;
  const conflict = errorCode === '40001';
  const confirmationUnavailable = save.variables?.changedCents === undefined &&
    (errorCode === 'PGRST202' || errorCode === '42883' ||
      (account.type === 'credit' && errorCode === '42501' &&
        save.error?.message === 'Only the owner of a manual cash account can confirm its balance.'));
  const unavailable = profile.isError || profile.isPaused || recorded.isError || recorded.isPaused;
  const checking = !today || profile.isFetching || recorded.isPending || recorded.isFetching;
  const locked = disabled || save.isPending || pending.current;

  function confirm() {
    if (pending.current || completed.current || locked || checking || unavailable || conflict || alreadyConfirmed ||
        edit?.invalid || snapshot === undefined) return;
    opener.current = focus.captureOrigin();
    pending.current = true;
    onBusy(true);
    void save.mutateAsync({ reviewed: account, date: today, snapshot, changedCents }).catch(() => {}).finally(() => {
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
  const success = result?.kind === 'updated' ? `Balance updated to ${balanceLabel(result.cents, result.currency)}.`
    : result?.kind === 'confirmed' ? `Balance recorded for ${formatFullDate(result.date)}.` : null;
  const done = result || justConfirmed || (edit && alreadyConfirmed && !checking && !unavailable && !conflict);
  const doneDisabled = result ? save.isPending || pending.current : locked;

  return (
    <View className="items-start gap-2">
      {edit && !result ? (
        <View className="w-full gap-1.5">
          <Field label={account.is_asset ? `Current balance (${account.currency})` : `Amount owed or credit (${account.currency})`}
            value={edit.value} maxLength={26} onChangeText={edit.onChange} editable={!locked}
            keyboardType="numbers-and-punctuation" returnKeyType="done" submitBehavior="submit" onSubmitEditing={confirm}
            error={edit.invalid ? 'Enter a number with up to two decimal places.' : undefined} />
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
            {account.is_asset ? 'Use a minus sign for an overdraft.' : 'Enter a positive amount owed or a negative credit.'}
          </Text>
        </View>
      ) : null}
      {success || alreadyConfirmed || justConfirmed ? (
        <Text role="status" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          {success ?? `Balance confirmed for ${formatFullDate(today)}.`}
        </Text>
      ) : unavailable || conflict ? (
        <ErrorNotice message={conflict ? save.error!.message : 'Couldn’t check today’s balance history.'}
          onRetry={locked ? undefined : () => { void reload(); }} />
      ) : checking ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-ink-600 dark:text-ink-300">Checking today’s balance history…</Text>
      ) : (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {edited ? 'Save the new amount and record it in Balance history for today.'
            : previous ? `Today’s snapshot is ${previous}. Confirming replaces it with ${confirmedAmount}.`
            : `Record ${confirmedAmount} in Balance history for today.`}
        </Text>
      )}
      {save.error && !conflict && !alreadyConfirmed && !justConfirmed && !result ? (
        <ErrorNotice message={confirmationUnavailable ? 'Balance confirmation isn’t available yet. Try again after Mintea updates.' : save.error.message} />
      ) : null}
      {done ? <Button ref={doneDisabled ? undefined : focus.target('done')} label="Done" onPress={onDone} disabled={doneDisabled} />
        : alreadyConfirmed || unavailable || conflict ? null : (
          <Button label={edited ? 'Save balance change' : edit ? 'Record today’s balance' : 'Confirm today’s balance'}
            variant={edit ? 'primary' : 'secondary'} onPress={confirm}
            loading={save.isPending} disabled={locked || checking || edit?.invalid || snapshot === undefined} />
        )}
    </View>
  );
}
