import { useId, useRef, useState } from 'react';
import { Platform, Text, TextInput, View } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  budgetMonthCapQuery,
  deleteBudgetMonthCap,
  formatBudgetAmount,
  formatMoney,
  formatMonthLabel,
  parseBudgetAmount,
  queryKeys,
  saveBudgetMonthCap,
  shiftBudgetMonth,
  type BudgetMonthCapRow,
  type MinteaClient,
} from '@mintea/core';

import { decimalFormAmount } from '../../lib/formKeyboard';
import { Button, ErrorNotice, Field } from '../ui';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { BudgetLimitDialog, hasBudgetAmountDraft } from './BudgetLimitDialog';

const CAP_CHANGED = 'This month’s cap changed. Review the latest amount and try again.';

export function BudgetCapEditor({
  client, householdId, month, cap, close, applied,
}: {
  client: MinteaClient;
  householdId: string;
  month: string;
  cap: BudgetMonthCapRow | null;
  close: () => void;
  applied: (message: string) => void;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const [snapshot, setSnapshot] = useState(cap);
  const [draft, setDraft] = useState(cap ? formatBudgetAmount(cap.cap_cents) : '');
  const [showError, setShowError] = useState(false);
  const [reload, setReload] = useState<'loading' | 'failed' | 'reviewed'>();
  const input = useRef<TextInput>(null);
  const inputId = useId();
  const latestCap = useRef<Text>(null);
  const latestCapId = useId();
  const capCents = parseBudgetAmount(decimalFormAmount(draft) ?? '');
  const refresh = () => queryClient.invalidateQueries({ queryKey: queryKeys.budgetMonthCap(householdId, month) });
  const save = useMutation({
    mutationFn: (cents: number) => {
      requireCalendar();
      return saveBudgetMonthCap(client, {
        householdId, month, capCents: cents, lastUpdated: snapshot?.updated_at,
      });
    },
    onSuccess: async () => {
      await refresh();
      applied('Overall cap saved.');
      close();
    },
    onError: () => { void refresh(); },
  });
  const remove = useMutation({
    mutationFn: (lastUpdated: string) => {
      requireCalendar();
      return deleteBudgetMonthCap(client, { householdId, month, lastUpdated });
    },
    onSuccess: async () => {
      await refresh();
      applied('Overall cap removed.');
      close();
    },
    onError: () => { void refresh(); },
  });
  const writeError = save.error ?? remove.error;
  const writing = save.isPending || remove.isPending;
  const busy = writing || reload === 'loading';
  const needsLatest = writeError?.message === CAP_CHANGED;

  async function loadLatestCap() {
    if (busy) return;
    setReload('loading');
    try {
      requireCalendar();
      const current = await queryClient.fetchQuery({
        ...budgetMonthCapQuery(client, householdId, month), staleTime: 0, retry: false, networkMode: 'always',
      });
      requireCalendar();
      setSnapshot(current);
      save.reset();
      remove.reset();
      setReload('reviewed');
    } catch {
      setReload('failed');
    }
  }

  function submit() {
    if (busy || needsLatest) return;
    if (capCents === null) {
      setShowError(true);
      input.current?.focus();
      return;
    }
    remove.reset();
    setReload(undefined);
    save.mutate(capCents);
  }

  function removeCap() {
    if (!snapshot || busy || needsLatest) return;
    save.reset();
    setReload(undefined);
    remove.mutate(snapshot.updated_at);
  }

  return (
    <BudgetLimitDialog title={snapshot ? 'Edit overall spending cap' : 'Set an overall spending cap'} headingLevel={2} subtitle={formatMonthLabel(month)}
      dirty={hasBudgetAmountDraft(draft, capCents, snapshot?.cap_cents)}
      removal={snapshot ? { title: 'Remove monthly cap?', amountCents: snapshot.cap_cents, label: 'Remove cap', confirm: removeCap } : undefined}
      focusTarget={reload === 'reviewed' ? latestCap : input} focusTargetId={reload === 'reviewed' ? latestCapId : inputId} busy={writing} close={close}>
      {(requestRemoval) => <>
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          One shared USD cap for the month. It counts posted spending you can see, including uncategorized activity. Credits free up room. Transfers and excluded categories stay outside the cap.
        </Text>
        {reload === 'reviewed' ? (
          <Text ref={latestCap} nativeID={latestCapId} tabIndex={-1} className="text-sm leading-5 text-ink-600 dark:text-ink-300">
            {snapshot ? `Current shared cap: ${formatMoney(snapshot.cap_cents)}. Review your draft below before saving.`
              : 'This month has no shared cap. Saving your draft will set a new cap.'}
          </Text>
        ) : null}
        <Field
          label="Overall cap (USD)"
          accessibilityLabel="Overall cap in USD"
          value={draft}
          onChangeText={(value) => { setDraft(value); setShowError(false); }}
          error={showError && capCents === null ? 'Enter an amount with up to two decimal places.' : undefined}
          placeholder="0.00"
          editable={!busy}
          ref={input}
          nativeID={inputId}
          keyboardType="decimal-pad"
          {...(Platform.OS === 'web' ? { blurOnSubmit: false } : { submitBehavior: 'submit' as const })}
          onSubmitEditing={submit}
        />
        {!snapshot && draft === '' && !busy && !needsLatest ? (
          <PreviousMonthCap client={client} householdId={householdId} month={month} onChoose={(cents) => {
            setDraft((current) => current === '' ? formatBudgetAmount(cents) : current);
            setShowError(false);
            input.current?.focus();
          }} />
        ) : null}
        {writeError ? (
          <View className="gap-2">
            <ErrorNotice message={writeError.message} />
            {reload === 'failed' ? <ErrorNotice message="Could not load the latest cap. Try again." /> : null}
            <Button label="Load latest cap" variant="ghost" className="self-start" disabled={busy} loading={reload === 'loading'}
              onPress={() => { void loadLatestCap(); }} />
          </View>
        ) : null}
        <View className="flex-row flex-wrap gap-2">
          <Button label="Save cap" loading={save.isPending} disabled={busy || needsLatest} onPress={submit} />
          {snapshot ? (
            <Button
              label="Remove cap" variant="ghost" loading={remove.isPending} disabled={busy || needsLatest}
              onPress={requestRemoval}
            />
          ) : null}
        </View>
      </>}
    </BudgetLimitDialog>
  );
}

function PreviousMonthCap({ client, householdId, month, onChoose }: {
  client: MinteaClient; householdId: string; month: string; onChoose: (cents: number) => void;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const queryClient = useQueryClient();
  const previousMonth = shiftBudgetMonth(month, -1);
  const monthLabel = formatMonthLabel(previousMonth);
  const destinationOptions = budgetMonthCapQuery(client, householdId, month);
  const sourceOptions = budgetMonthCapQuery(client, householdId, previousMonth);
  const destination = useQuery({ ...destinationOptions, refetchOnMount: 'always', retry: false });
  const source = useQuery({ ...sourceOptions, refetchOnMount: 'always', retry: false });
  if (destination.data) return null;
  if (destination.fetchStatus === 'paused' || source.fetchStatus === 'paused') return (
    <Text className="text-sm text-ink-600 dark:text-ink-300">Reconnect to check the cap for {monthLabel}.</Text>
  );
  if (destination.fetchStatus !== 'idle' || source.fetchStatus !== 'idle') return null;
  if (destination.isError || source.isError) return (
    <ErrorNotice message={destination.isError ? 'Couldn’t check this month’s cap.' : `Couldn’t load the cap for ${monthLabel}.`}
      onRetry={() => {
        if (destination.isError) void destination.refetch();
        if (source.isError) void source.refetch();
      }} />
  );
  const cap = source.data;
  if (!destination.isSuccess || destination.data !== null || !source.isSuccess ||
      cap?.household_id !== householdId || cap.month !== previousMonth) return null;

  return (
    <Button label={`Use ${formatMoney(cap.cap_cents)} from ${monthLabel}`} variant="secondary" className="self-start"
      onPress={() => {
        try { requireCalendar(); } catch { return; }
        const current = queryClient.getQueryState(destinationOptions.queryKey);
        const previous = queryClient.getQueryState(sourceOptions.queryKey);
        if (current?.status !== 'success' || current.fetchStatus !== 'idle' || current.data !== null ||
            previous?.status !== 'success' || previous.fetchStatus !== 'idle' || previous.data !== cap) return;
        onChoose(cap.cap_cents);
      }} />
  );
}
