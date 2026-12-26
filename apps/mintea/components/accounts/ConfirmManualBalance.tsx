import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { Text, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  accountBalanceHistoryKey, canConfirmManualAccountBalance, cardUsageBalancesKey, confirmManualAccountBalance, currentManualBalanceQuery, formatExactMoney,
  formatFullDate, historicalCurrencyBalancesKey, manualAccountAmountInput, manualAccountContribution, profileQuery, readCurrentManualBalance,
  saveManualAccount, syncedSavingsGoalsKey, tryToIsoDateInTimeZone,
  type AccountRow, type MinteaClient,
} from '@mintea/core';
import { useReportingDate } from '../../lib/useReportingDate';
import { useInlineFocus } from '../../lib/useInlineFocus';
import { withRequestDeadline } from '../../lib/requestDeadline';
import { Button, ErrorNotice, Field } from '../ui';

type BalanceEdit = {
  value: string;
  changedCents?: number;
  invalid: boolean;
  onChange: (value: string) => void;
  onSaved: () => void;
};

type BalanceSnapshot = { balanceCents: number; currency?: string | null };
type BalanceAttempt = {
  reviewed: AccountRow;
  date: string;
  timezone: string;
  snapshot: BalanceSnapshot | null;
  changedCents?: number;
  scope: object;
  controller: AbortController;
};
type BalanceResult = { kind: 'updated'; cents: number; currency: string } | { kind: 'confirmed'; date: string };
type BalanceCheck = { attempt: BalanceAttempt; status: 'checking' | 'failed' | 'changed' | 'unchanged' }
  | { attempt: BalanceAttempt; status: 'saved'; result: BalanceResult };
const rejectedBalanceSave = new Set(['40001', '42501', '22023', 'P0002', 'PGRST202', '42883']);

export function ConfirmManualBalance({ account, client, viewerId, reader, disabled, onBusy, refreshAccount, onDone, edit }: {
  account: AccountRow;
  client: MinteaClient;
  viewerId: string;
  reader: object;
  disabled: boolean;
  onBusy: (busy: boolean) => void;
  refreshAccount: () => Promise<{ data?: AccountRow[]; isError?: boolean; isPaused?: boolean; isPlaceholderData?: boolean }>;
  onDone: () => void;
  edit?: BalanceEdit;
}) {
  const queryClient = useQueryClient();
  const scope = useMemo(() => ({}), [account.id, account.household_id, client, reader, viewerId]);
  const activeScope = useRef<object | null>(null);
  const pending = useRef<AbortController | null>(null);
  const unresolved = useRef<BalanceAttempt | null>(null);
  const completed = useRef(false);
  const [check, setCheck] = useState<BalanceCheck | null>(null);
  const focus = useInlineFocus<'done' | 'check' | 'save'>();
  const opener = useRef<Element | null>(null);
  const profile = useQuery({ ...profileQuery(client), refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const timezone = profile.isSuccess && profile.isFetchedAfterMount && !profile.isPaused &&
    profile.data.id === viewerId && profile.data.household_id === account.household_id ? profile.data.timezone : undefined;
  const reportingDay = useReportingDate(timezone ?? 'UTC');
  const today = timezone ? reportingDay : '';
  const recorded = useQuery(currentManualBalanceQuery(client, viewerId, account, today));
  useLayoutEffect(() => {
    activeScope.current = scope;
    unresolved.current = null;
    completed.current = false;
    return () => {
      activeScope.current = null;
      const active = pending.current;
      pending.current = null;
      if (active) {
        active.abort();
        onBusy(false);
      }
    };
  }, [scope, onBusy]);

  function publish(result: BalanceResult) {
    if (edit) {
      completed.current = true;
      edit.onSaved();
    }
    focus.request('done', opener.current);
    if (result.kind === 'updated') {
      void queryClient.invalidateQueries().catch(() => {});
      return;
    }
    for (const queryKey of [
      accountBalanceHistoryKey, historicalCurrencyBalancesKey, ['financial-chart'], ['net-worth'],
      syncedSavingsGoalsKey(viewerId, account.household_id),
      ...(account.type === 'credit' ? [[...cardUsageBalancesKey, viewerId, account.household_id]] : []),
    ]) void queryClient.invalidateQueries({ queryKey }).catch(() => {});
  }

  const save = useMutation({
    networkMode: 'always', retry: false, gcTime: 0,
    mutationFn: ({ controller, reviewed, date, snapshot, changedCents }: BalanceAttempt) =>
      withRequestDeadline(async (): Promise<BalanceResult> => {
        if (changedCents !== undefined) {
          const updated = await saveManualAccount(client, reviewed, { balanceCents: changedCents });
          return { kind: 'updated', cents: updated.current_balance_cents, currency: updated.currency };
        }
        const confirmed = await confirmManualAccountBalance(client, reviewed, date, snapshot);
        return { kind: 'confirmed', date: confirmed.confirmed_on };
      }, 'Could not confirm the balance save.', undefined, controller),
    onSuccess: (result, attempt) => {
      if (pending.current === attempt.controller) publish(result);
    },
  });
  const attempted = save.variables?.scope === scope ? save.variables : undefined;
  const review = check?.attempt === attempted ? check : null;
  const errorCode = (save.error as (Error & { code?: string }) | null)?.code;
  const unconfirmed = Boolean(attempted && save.error && !rejectedBalanceSave.has(errorCode ?? '') &&
    review?.status !== 'saved' && review?.status !== 'unchanged');
  const snapshot = recorded.data;
  const changedCents = edit?.changedCents;
  const edited = edit?.invalid || changedCents !== undefined;
  const alreadyConfirmed = !edited &&
    snapshot?.balanceCents === account.current_balance_cents && snapshot.currency === account.currency;
  const saved = review?.status === 'saved' ? review.result : attempted ? save.data : undefined;
  const result = edit ? saved : undefined;
  const justConfirmed = saved?.kind === 'confirmed' && saved.date === today &&
    attempted?.reviewed.updated_at === account.updated_at &&
    (alreadyConfirmed || recorded.isFetching || !recorded.isSuccess);
  const conflict = Boolean(attempted && errorCode === '40001');
  const confirmationUnavailable = attempted?.changedCents === undefined &&
    (errorCode === 'PGRST202' || errorCode === '42883' ||
      (account.type === 'credit' && errorCode === '42501' &&
        save.error?.message === 'Only the owner of a manual cash account can confirm its balance.'));
  const unavailable = profile.isError || profile.isPaused || recorded.isError || recorded.isPaused;
  const checking = !today || profile.isFetching || recorded.isPending || recorded.isFetching;
  const locked = disabled || save.isPending || Boolean(pending.current);

  function finishWaiting(controller: AbortController) {
    if (pending.current !== controller) return;
    pending.current = null;
    onBusy(false);
  }

  function confirm() {
    if (activeScope.current !== scope || pending.current || unresolved.current || completed.current || locked || checking ||
        unavailable || conflict || alreadyConfirmed || unconfirmed || !timezone || edit?.invalid || snapshot === undefined) return;
    const controller = new AbortController();
    const attempt: BalanceAttempt = { reviewed: account, date: today, timezone, snapshot, changedCents, scope, controller };
    opener.current = focus.captureOrigin();
    pending.current = controller;
    onBusy(true);
    void save.mutateAsync(attempt).catch((error) => {
      if (pending.current !== controller || rejectedBalanceSave.has(error?.code ?? '')) return;
      unresolved.current = attempt;
      focus.request('check', opener.current);
    }).finally(() => finishWaiting(controller));
  }

  async function checkSavedBalance() {
    if (activeScope.current !== scope || !attempted || unresolved.current !== attempted || !unconfirmed || review?.status === 'changed' ||
        save.isPending || pending.current) return;
    const controller = new AbortController();
    pending.current = controller;
    opener.current = focus.captureOrigin();
    setCheck({ attempt: attempted, status: 'checking' });
    onBusy(true);
    try {
      const result = await withRequestDeadline(async (signal): Promise<BalanceCheck> => {
        const { reviewed, date, changedCents: change, snapshot: before } = attempted;
        // The account refresh can update the revision and unmount today's
        // history query. This check belongs to the original save, so bind its
        // observation to the check's lifetime and the reviewed reporting day.
        const [latestProfile, accounts, current] = await Promise.all([
          profile.refetch(), refreshAccount(), readCurrentManualBalance(client, reviewed, date, signal),
        ]);
        if (signal.aborted || latestProfile.isError || latestProfile.isPaused || latestProfile.isPlaceholderData ||
            accounts.isError || accounts.isPaused || accounts.isPlaceholderData ||
            current === undefined || !accounts.data || !latestProfile.data) {
          throw new Error('Could not check the saved balance.');
        }
        const latest = accounts.data.find(({ id }) => id === reviewed.id);
        if (!latest || !canConfirmManualAccountBalance(latest, viewerId) || latest.currency !== reviewed.currency ||
            latest.type !== reviewed.type || latest.is_asset !== reviewed.is_asset ||
            latestProfile.data.id !== viewerId || latestProfile.data.household_id !== reviewed.household_id ||
            latest.household_id !== reviewed.household_id || latestProfile.data.timezone !== attempted.timezone ||
            date !== today || tryToIsoDateInTimeZone(new Date(), attempted.timezone) !== date) {
          return { attempt: attempted, status: 'changed' };
        }
        const expected = change === undefined ? reviewed.current_balance_cents : manualAccountContribution(change, reviewed.is_asset);
        if (latest.current_balance_cents === expected && current?.balanceCents === expected && current.currency === reviewed.currency) {
          return { attempt: attempted, status: 'saved', result: change === undefined
            ? { kind: 'confirmed', date } : { kind: 'updated', cents: expected, currency: reviewed.currency } };
        }
        const unchanged = latest.updated_at === reviewed.updated_at && latest.current_balance_cents === reviewed.current_balance_cents &&
          current?.balanceCents === before?.balanceCents && current?.currency === before?.currency;
        return { attempt: attempted, status: unchanged ? 'unchanged' : 'changed' };
      }, 'Could not check the saved balance.', undefined, controller);
      if (pending.current !== controller) return;
      setCheck(result);
      if (result.status === 'saved' || result.status === 'unchanged') unresolved.current = null;
      if (result.status === 'saved') publish(result.result);
      if (result.status === 'unchanged') focus.request('save', opener.current);
    } catch {
      if (pending.current === controller) setCheck({ attempt: attempted, status: 'failed' });
    } finally {
      finishWaiting(controller);
    }
  }

  async function reload() {
    if (activeScope.current !== scope || pending.current || locked) return;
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
  const done = !unconfirmed && (result || justConfirmed || (edit && alreadyConfirmed && !checking && !unavailable && !conflict));
  const doneDisabled = result ? save.isPending || Boolean(pending.current) : locked;

  return (
    <View className="items-start gap-2">
      {edit && !result ? (
        <View className="w-full gap-1.5">
          <Field label={account.is_asset ? `Current balance (${account.currency})` : `Amount owed or credit (${account.currency})`}
            value={edit.value} maxLength={26} onChangeText={edit.onChange} editable={!locked && !unconfirmed}
            keyboardType="numbers-and-punctuation" returnKeyType="done" submitBehavior="submit" onSubmitEditing={confirm}
            error={edit.invalid ? 'Enter a number with up to two decimal places.' : undefined} />
          <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
            {account.is_asset ? 'Use a minus sign for an overdraft.' : 'Enter a positive amount owed or a negative credit.'}
          </Text>
        </View>
      ) : null}
      {unconfirmed ? (
        <>
          <ErrorNotice message={review?.status === 'changed'
            ? 'The account or reporting date changed. Close this form and check Balance history before trying again.'
            : review?.status === 'failed' ? 'Could not check the saved balance. Try checking again.'
              : 'Could not confirm the balance save. Check the saved balance before trying again.'} />
          {review?.status !== 'changed' ? (
            <Button ref={focus.target('check')} label="Check saved balance" variant="secondary"
              loading={review?.status === 'checking'} onPress={() => { void checkSavedBalance(); }} />
          ) : null}
        </>
      ) : success || alreadyConfirmed || justConfirmed ? (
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
      {attempted && save.error && !review && !unconfirmed && !conflict && !alreadyConfirmed && !justConfirmed && !result ? (
        <ErrorNotice message={confirmationUnavailable ? 'Balance confirmation isn’t available yet. Try again after Mintea updates.' : save.error.message} />
      ) : null}
      {review?.status === 'unchanged' ? (
        <Text role="status" accessibilityLiveRegion="polite" className="text-sm leading-5 text-ink-700 dark:text-ink-200">
          The saved balance and today’s history are unchanged. You can try again.
        </Text>
      ) : null}
      {done ? <Button ref={doneDisabled ? undefined : focus.target('done')} label="Done" onPress={onDone} disabled={doneDisabled} />
        : unconfirmed || alreadyConfirmed || unavailable || conflict ? null : (
          <Button ref={focus.target('save')} label={edited ? 'Save balance change' : edit ? 'Record today’s balance' : 'Confirm today’s balance'}
            variant={edit ? 'primary' : 'secondary'} onPress={confirm}
            loading={save.isPending} disabled={locked || checking || edit?.invalid || snapshot === undefined} />
        )}
    </View>
  );
}
