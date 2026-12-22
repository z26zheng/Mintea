import { useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { Keyboard, Platform, Text, View, type TextInput } from 'react-native';
import { useRequireHouseholdCalendar } from '../../lib/householdCalendar';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import {
  budgetMonthRange, formatBudgetAmount, formatFullDate, formatMoney, formatMonthLabel, isValidIsoDate,
  irregularBudgetTarget, parseBudgetAmount, queryKeys, recordIrregularBudgetFunding, reviewIrregularBudgetFunding,
  setIrregularBudgetDueDate, type BudgetIrregularFundingKind, type BudgetIrregularTargetRow,
  type IrregularBudgetFundingCheck, type IrregularBudgetFundingWrite, type MinteaClient,
} from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, ErrorNotice, Field } from '../ui';
import { budgetFundingLabel } from './budgetFundingLabel';
import { BudgetRefillCalculator } from './BudgetRefillCalculator';
import { useReportBudgetDraft, type BudgetDraftChange } from './useBudgetDialogHandoff';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const historyPageSize = 8;

export function BudgetIrregularDueDate({ client, target, today, canSave, onDraftChange }: {
  client: MinteaClient; target: BudgetIrregularTargetRow; today: string; canSave: boolean;
  onDraftChange?: BudgetDraftChange;
}) {
  const requireCalendar = useRequireHouseholdCalendar();
  const cache = useQueryClient();
  const [draft, setDraft] = useState<{ date: string; revision: string } | null>(null);
  useReportBudgetDraft(`due-date:${target.id}`, !!draft, onDraftChange);
  const [attempted, setAttempted] = useState(false);
  const step = useInlineFocus<'date' | 'open' | 'keep'>();
  const [discard, setDiscard] = useState(false);
  const dateInput = useRef<TextInput>(null);
  const { start, end } = budgetMonthRange(target.due_month);
  const error = draft?.date && (!isValidIsoDate(draft.date) || draft.date < start || draft.date > end)
    ? `Choose a date in ${formatMonthLabel(start)}.` : undefined;
  const refresh = () => cache.invalidateQueries({ queryKey: queryKeys.budgetIrregularTargets(target.household_id) });
  const save = useMutation({
    mutationFn: ({ date, revision }: NonNullable<typeof draft>) => {
      requireCalendar();
      return setIrregularBudgetDueDate(client, { ...target, updated_at: revision }, date || null);
    },
    onSuccess: async () => {
      await refresh();
      setDraft(null);
    },
    onError: (failure) => {
      if ('code' in failure && failure.code === '40001') void refresh();
    },
  });
  const changed = draft && draft.revision !== target.updated_at;
  const dirty = draft && draft.date !== (target.due_date ?? '');
  function cancel() {
    if (save.isPending) return;
    if (discard) { step.request('date'); setDiscard(false); return; }
    if (dirty && !changed) { step.request('keep'); setDiscard(true); return; }
    finish();
  }
  function finish() {
    step.request('open');
    setDiscard(false);
    setDraft(null);
    save.reset();
  }
  function submit() {
    if (!draft || !dirty || discard || !canSave || save.isPending || changed) return;
    setAttempted(true);
    if (error) { dateInput.current?.focus(); return; }
    if (Platform.OS !== 'web') Keyboard.dismiss();
    step.request('open');
    save.mutate(draft);
  }

  return draft ? (
    <View {...inlineEscape(cancel)} className="gap-2 border-t border-ink-200 pt-3 dark:border-ink-700">
      <DateInput ref={step.target('date', dateInput)} label="Exact due date" today={today} min={start} max={end} optional
        value={draft.date} onChange={(date) => setDraft({ ...draft, date })}
        error={attempted ? error : undefined} editable={canSave && !discard && !save.isPending && !changed}
        returnKeyType="done" submitBehavior="submit" onSubmitEditing={submit} />
      <Text className={muted}>Your household can see this date. Leave it blank to plan through {formatFullDate(end)}.</Text>
      {changed ? <ErrorNotice message="This target changed. Reopen its due date to edit the latest schedule." />
        : save.error ? <ErrorNotice message={save.error.message} /> : null}
      {discard ? <DiscardChanges keep={cancel} discard={finish} button={step.target('keep')} /> : (
        <View className="flex-row flex-wrap gap-2">
          <Button label="Save due date" onPress={submit} loading={save.isPending} disabled={!canSave || !dirty || !!changed} />
          <Button label="Cancel" variant="ghost" disabled={save.isPending} onPress={cancel} />
        </View>
      )}
    </View>
  ) : (
    <Button ref={step.target('open')} label={target.due_date ? 'Edit exact due date' : 'Set an exact due date'} variant="secondary" disabled={!canSave}
      className="self-start" onPress={() => { step.request('date'); setAttempted(false); setDraft({ date: target.due_date ?? '', revision: target.updated_at }); }} />
  );
}

function DiscardChanges({ keep, discard, button }: { keep: () => void; discard: () => void; button: (node: View | null) => void }) {
  return (
    <View className="gap-1">
      <Text accessibilityLiveRegion="polite" className={heading}>Discard this change?</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button ref={button} label="Keep editing" variant="secondary" onPress={keep} />
        <Button label="Discard changes" variant="danger" onPress={discard} />
      </View>
    </View>
  );
}

type FundingEstimate = NonNullable<ReturnType<typeof reviewIrregularBudgetFunding>>;
type FundingReview = { input: IrregularBudgetFundingWrite; estimate: FundingEstimate };

export function BudgetIrregularFunding({ client, target, today, userId, history, canSave, onDraftChange }: {
  client: MinteaClient;
  target: BudgetIrregularTargetRow;
  today: string;
  userId: string;
  history?: readonly IrregularBudgetFundingCheck[];
  canSave: boolean;
  onDraftChange?: BudgetDraftChange;
}) {
  const latest = history?.[0];
  const schedule = irregularBudgetTarget(target);
  const estimate = reviewIrregularBudgetFunding(schedule, { today, setAsideCents: latest?.balance_cents ?? schedule.openingCents });
  const [draft, setDraft] = useState<{
    kind: BudgetIrregularFundingKind;
    previousEntryId: string | null;
    targetRevision: string;
    recordedOn: string;
  } | null>(null);
  useReportBudgetDraft(`funding:${target.id}`, !!draft, onDraftChange);
  const kind = draft?.kind;
  const [amount, setAmount] = useState('');
  const [attempted, setAttempted] = useState(false);
  const [review, setReview] = useState<FundingReview | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const [refillOpen, setRefillOpen] = useState(false);
  const refillTrigger = useRef<View>(null);
  useReportBudgetDraft(`refill:${target.id}`, refillOpen, onDraftChange);
  const step = useInlineFocus<BudgetIrregularFundingKind | 'amount' | 'review' | 'keep'>();
  const [discard, setDiscard] = useState(false);
  const amountInput = useRef<TextInput>(null);
  const requireCalendar = useRequireHouseholdCalendar();
  const cache = useQueryClient();
  const refresh = () => cache.invalidateQueries({ queryKey: queryKeys.budgetIrregularFunding(userId, target.household_id) });
  const save = useMutation({
    mutationFn: ({ input }: FundingReview) => {
      requireCalendar();
      return recordIrregularBudgetFunding(client, input);
    },
    onSuccess: async () => {
      await refresh();
      setReview(null);
      setDraft(null);
    },
    onError: (error) => {
      if ('code' in error && error.code === '40001') void Promise.all([
        refresh(), cache.invalidateQueries({ queryKey: queryKeys.budgetIrregularTargets(target.household_id) }),
      ]);
    },
  });
  const balance = parseBudgetAmount(decimalKeyboardAmount(amount, Platform.OS) ?? '');
  const amountError = balance === null ? 'Enter a USD balance in whole cents. Use 0 if nothing is set aside.'
    : kind === 'correction' && latest?.balance_cents === balance ? 'Enter a different balance to correct this check.' : undefined;
  // Bind the draft when editing starts. A refetch before Review must not silently
  // reapply a correction to a newer entry, target revision or reporting day.
  const stale = draft && (draft.targetRevision !== target.updated_at || draft.recordedOn !== today ||
    draft.previousEntryId !== (latest?.id ?? null));
  function begin(next: BudgetIrregularFundingKind) {
    step.request('amount');
    setDraft({ kind: next, targetRevision: target.updated_at, previousEntryId: latest?.id ?? null, recordedOn: today });
    setAmount(formatBudgetAmount(latest?.balance_cents ?? schedule.openingCents));
    setAttempted(false);
    save.reset();
  }
  function finish() {
    step.request(kind === 'correction' && latest ? 'correction' : 'check');
    setDraft(null);
    setReview(null);
    setDiscard(false);
    save.reset();
  }
  function back() {
    if (save.isPending) return;
    if (stale) { finish(); return; }
    if (review || discard) {
      step.request('amount');
      setDiscard(false);
      setReview(null);
      save.reset();
    } else if (balance !== (latest?.balance_cents ?? schedule.openingCents)) {
      step.request('keep');
      setDiscard(true);
    } else finish();
  }
  function reviewBalance() {
    if (!draft || discard || stale || !canSave || save.isPending) return;
    setAttempted(true);
    if (balance === null || amountError) { amountInput.current?.focus(); return; }
    const reviewed = reviewIrregularBudgetFunding(schedule, { today, setAsideCents: balance });
    if (!reviewed) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    save.reset();
    step.request('review');
    setReview({ estimate: reviewed, input: {
      ...draft, householdId: target.household_id, targetId: target.id, requestId: randomUUID(), balanceCents: balance,
    } });
  }

  // Keep the draft registered while Budget is covered by Alerts. The private
  // fields and history reappear only when the same scoped journal is ready.
  const fundingPanel = history ? (
    <View className="gap-3 border-t border-ink-200 pt-3 dark:border-ink-700">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={4} className={heading}>Private funding · {formatFullDate(today)}</Text>
        <Text className={muted}>Only you can see these balances. Saved checks leave Budget reserves and account balances as they are.</Text>
      </View>
      {review ? (
        <View {...inlineEscape(back)} className="gap-2 rounded-xl border border-mint-200 bg-mint-50 p-3 dark:border-mint-800 dark:bg-mint-950">
          <Text ref={step.target('review')} tabIndex={-1} accessibilityRole="header" aria-level={5} className={heading}>{kind === 'correction' ? 'Review balance correction' : 'Review funding check'}</Text>
          <Text className="text-lg font-semibold tabular-nums text-mint-900 dark:text-mint-100">
            {formatMoney(review.input.balanceCents)} set aside
          </Text>
          <Text className={muted}>
            {formatFullDate(review.input.recordedOn)}{!stale && latest ? ` · Last recorded ${formatMoney(latest.balance_cents)}` : ''}
          </Text>
          {!stale ? <FundingProgress estimate={review.estimate} /> : null}
          {stale ? <ErrorNotice message="The balance, target or reporting date changed. Review the latest amounts first." />
            : save.error ? <ErrorNotice message={save.error.message} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={kind === 'correction' ? 'Save correction' : 'Save funding check'} onPress={() => { step.request(review.input.kind); save.mutate(review); }}
              loading={save.isPending} disabled={!canSave || !!stale || (save.error !== null && 'code' in save.error && save.error.code === '40001')} />
            <Button label={stale ? 'Return to latest balance' : 'Back'} variant="ghost" disabled={save.isPending}
              onPress={back} />
          </View>
        </View>
      ) : kind ? (
        <View {...inlineEscape(back)} className="gap-2">
          <Field ref={step.target('amount', amountInput)} selectTextOnFocus label="Total set aside (USD)" value={amount} maxLength={20} placeholder="0.00"
            description={kind === 'correction' ? 'Enter the corrected total. The earlier check stays in your history.'
              : 'Enter everything currently held for this expense, including any starting amount.'}
            keyboardType="decimal-pad" returnKeyType="done" submitBehavior="submit" onSubmitEditing={reviewBalance}
            onChangeText={setAmount} error={attempted ? amountError : undefined} editable={canSave && !discard && !stale} />
          {stale ? <ErrorNotice message="The balance, target or reporting date changed. Start again with the latest amounts." /> : null}
          {discard && !stale ? <DiscardChanges keep={back} discard={finish} button={step.target('keep')} /> : (
            <View className="flex-row flex-wrap gap-2">
              <Button label="Review balance" onPress={reviewBalance} disabled={!canSave || !!stale} />
              <Button label={stale ? 'Return to latest balance' : 'Cancel'} variant="ghost" onPress={back} />
            </View>
          )}
        </View>
      ) : (
        <View className="gap-2">
          <Text className="text-base font-semibold tabular-nums text-ink-900 dark:text-ink-50">
            {latest ? `${formatMoney(latest.balance_cents)} recorded as set aside` : 'No private funding checks yet'}
          </Text>
          {latest ? <Text className={muted}>Checked {formatFullDate(latest.recorded_on)}.</Text> : <Text className={muted}>Estimate uses the shared starting amount of {formatMoney(schedule.openingCents)}.</Text>}
          {estimate ? <FundingProgress estimate={estimate} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button ref={step.target('check')} label="Record funding check" variant="secondary" onPress={() => begin('check')} disabled={!canSave} />
            {latest ? <Button ref={step.target('correction')} label="Correct last check" variant="ghost" onPress={() => begin('correction')} disabled={!canSave} /> : null}
            {estimate?.plan ? <Button ref={refillTrigger} label="Plan a refill" variant="ghost"
              onPress={() => setRefillOpen(true)} disabled={!canSave} /> : null}
          </View>
        </View>
      )}
      {history.length > 0 ? (
        <View className="gap-2">
          <Button label={showHistory ? 'Hide funding history' : `Funding history (${history.length})`} variant="ghost"
            className="self-start" onPress={() => setShowHistory((showing) => !showing)} />
          {showHistory ? <BudgetFundingHistory records={history} /> : null}
        </View>
      ) : null}
    </View>
  ) : null;

  return (
    <>
      {fundingPanel}
      {refillOpen ? (
        <>
          <DialogFocusReturn fallback={refillTrigger} />
          <BudgetRefillCalculator target={target} today={today} latest={latest} visible={!!history} ready={canSave}
            close={() => setRefillOpen(false)} />
        </>
      ) : null}
    </>
  );
}

export function BudgetFundingHistory({ records }: { records: readonly IrregularBudgetFundingCheck[] }) {
  const [limit, setLimit] = useState(historyPageSize);
  const page = useInlineFocus();
  return (
    <View className="gap-2">
      {records.slice(0, limit).map((entry) => (
        <View key={entry.id} className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-0.5 border-t border-ink-200 pt-2 dark:border-ink-700">
          <Text ref={page.target(entry.id)} tabIndex={-1} className={muted}>{formatFullDate(entry.recorded_on)}{entry.kind === 'correction' ? ' · Correction' : ''}</Text>
          <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{formatMoney(entry.balance_cents)}</Text>
        </View>
      ))}
      {records.length > limit ? (
        <Button label="Show earlier funding checks" variant="ghost" className="self-start" onPress={() => {
          page.request(records[limit]!.id);
          setLimit((count) => count + historyPageSize);
        }} />
      ) : null}
    </View>
  );
}

function FundingProgress({ estimate }: { estimate: FundingEstimate }) {
  const { deadline, plan, remainingCents } = estimate;
  const due = formatFullDate(deadline);
  return (
    <View className="gap-1">
      <Text className={heading}>{remainingCents ? `${formatMoney(remainingCents)} still to set aside` : 'Recorded balance covers the target'}</Text>
      {!plan ? <Text className={muted}>The due date was {due}.{remainingCents ? ' This balance still falls short if the expense is unpaid.' : ''}</Text>
        : remainingCents ? <>
          <Text className={muted}>{plan.months === 1 ? `Set it aside by ${due}.`
            : `${budgetFundingLabel(plan, formatMoney)} Finish by ${due}.`}</Text>
          {plan.months > 1 ? (
            <Text className={muted}>{plan.shortfallCents > 0
              ? `After this month, scheduled amounts fall ${formatMoney(plan.shortfallCents)} short.`
              : 'The scheduled amounts after this month can cover the rest.'}</Text>
          ) : null}
        </> : <Text className={muted}>Due {due}.</Text>}
    </View>
  );
}
