import { useEffect, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { AccessibilityInfo, Keyboard, Platform, Text, View, type TextInput } from 'react-native';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatFullDate, formatHoldingMicros, formatHoldingMoney, isValidIsoDate, MAX_INVESTMENT_OPEN_LOTS,
  readInvestmentOpenLots, saveInvestmentOpenLots, summarizeInvestmentOpenLots,
  type InvestmentHoldingRow, type InvestmentOpenLot, type MinteaClient,
} from '@mintea/core';

import { DateInput } from '../DateInput';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { LedgerActionDialog } from '../LedgerActionDialog';
import { Button, ErrorNotice, Field, IconButton, Skeleton } from '../ui';
import { holdingInputCents, holdingInputMicros } from './holdingInputs';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const pageSize = 8;
type Snapshot = { revision: number; holdingVersion: string };
type Draft = Snapshot & { id: string; existing: boolean; date: string; quantity: string; cost: string; fees: string };
type Review = Snapshot & { lots: InvestmentOpenLot[]; action: 'save' | 'remove' | 'clear' | 'compare' };
const actions = { save: 'Save purchase lot', remove: 'Remove purchase lot', clear: 'Clear all purchase lots', compare: 'Confirm position review' };

function centsInput(cents: number) {
  return `${BigInt(cents) / 100n}.${String(cents % 100).padStart(2, '0')}`;
}

function Coverage({ holding, coverage }: {
  holding: InvestmentHoldingRow;
  coverage: NonNullable<ReturnType<typeof summarizeInvestmentOpenLots>>;
}) {
  const { currency, quantity_micros, cost_basis_cents } = holding;
  const quantityDifference = coverage.quantityDifferenceMicros;
  const costDifference = coverage.costDifferenceCents;
  return <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
    <Text accessibilityRole="header" aria-level={2} className={heading}>Compared with the holding</Text>
    <Text className={muted}>
      {formatHoldingMicros(coverage.quantityMicros)} of {formatHoldingMicros(quantity_micros)} recorded units.
      {quantityDifference === 0 ? ' Quantity matches.' : ` ${formatHoldingMicros(Math.abs(quantityDifference))} units ${quantityDifference < 0 ? 'still uncovered' : 'above the recorded quantity'}.`}
    </Text>
    <Text className={muted}>
      {formatHoldingMoney(coverage.costCents, currency)} in purchase cost including {formatHoldingMoney(coverage.feesCents, currency)} in fees.
      {cost_basis_cents === null || costDifference === null ? ' The holding has no entered basis.' :
        ` Entered basis ${formatHoldingMoney(cost_basis_cents, currency)}.${costDifference === 0 ? ' Cost matches.' :
          ` Lot cost is ${formatHoldingMoney(Math.abs(costDifference), currency)} ${costDifference < 0 ? 'below' : 'above'} the entered basis.`}`}
    </Text>
  </View>;
}

export function HoldingOpenLots({ client, householdId, ownerId, holding, today, visible, close, refresh }: {
  client: MinteaClient;
  householdId: string;
  ownerId: string;
  holding: InvestmentHoldingRow;
  today: string;
  visible: boolean;
  close: () => void;
  refresh: () => Promise<unknown>;
}) {
  const cache = useQueryClient();
  const key = ['holdings', 'open-lots', ownerId, householdId, holding.id] as const;
  const query = useQuery({
    queryKey: key, queryFn: ({ signal }) => readInvestmentOpenLots(client, ownerId, holding.id, signal),
    enabled: visible, refetchOnMount: 'always', refetchOnWindowFocus: 'always',
  });
  const [draft, setDraft] = useState<Draft | null>(null);
  const [review, setReview] = useState<Review | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [notice, setNotice] = useState('');
  const [limit, setLimit] = useState(pageSize);
  const saving = useRef(false);
  const dateInput = useRef<TextInput>(null);
  const quantityInput = useRef<TextInput>(null);
  const costInput = useRef<TextInput>(null);
  const feesInput = useRef<TextInput>(null);
  const stepHeading = useRef<Text>(null);
  const journal = query.data;
  const lots = journal?.lots ?? [];
  const snapshot = { revision: journal?.revision ?? 0, holdingVersion: holding.updated_at };
  const savedCoverage = summarizeInvestmentOpenLots(holding, lots, journal?.reviewed_position ?? undefined);
  const reviewedCoverage = review ? summarizeInvestmentOpenLots(holding, review.lots) : null;
  const unavailable = query.isError || query.isPaused || !savedCoverage;
  const started = review ?? draft;
  const stale = Boolean(started && (started.holdingVersion !== snapshot.holdingVersion || started.revision !== snapshot.revision));
  const step = review ? 'review' : draft ? 'edit' : 'list';
  useEffect(() => {
    const target = stepHeading.current;
    if (!visible || !target) return;
    if (Platform.OS === 'web') (target as unknown as HTMLElement).focus({ preventScroll: true });
    else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [step, visible]);

  const save = useMutation({
    mutationFn: (pending: Review) => saveInvestmentOpenLots(client, {
      householdId, holding: { id: holding.id, updated_at: pending.holdingVersion }, revision: pending.revision, lots: pending.lots,
    }),
    onSuccess: (updated, pending) => {
      cache.setQueryData(key, updated);
      setNotice(pending.action === 'clear' ? 'Purchase lots cleared.' : pending.action === 'remove' ? 'Purchase lot removed.' : 'Purchase lot review saved.');
      setDraft(null);
      setReview(null);
    },
    onError: (error: Error & { code?: string }) => {
      if (error.code === '40001' || error.code === '42501') void Promise.all([query.refetch(), refresh()]);
    },
    onSettled: () => { saving.current = false; },
  });

  function begin(lot?: InvestmentOpenLot) {
    setNotice('');
    setAttempted(false);
    setDraft({ ...snapshot, id: lot?.id ?? randomUUID(), existing: Boolean(lot), date: lot?.purchased_on ?? today,
      cost: lot ? centsInput(lot.purchase_cost_cents) : '', fees: lot?.fees_cents ? centsInput(lot.fees_cents) : '',
      quantity: lot ? formatHoldingMicros(lot.quantity_micros) : '' });
  }

  const dateOk = !!draft && draft.date >= '0001-01-01' && draft.date <= today && isValidIsoDate(draft.date);
  const quantity = draft ? holdingInputMicros(draft.quantity) : null;
  const cost = draft ? holdingInputCents(draft.cost) : null;
  const fees = draft?.fees.trim() ? holdingInputCents(draft.fees) : 0;

  function stage(action: Review['action'], next: InvestmentOpenLot[]) {
    if (stale || unavailable || query.isFetching || !visible) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    save.reset();
    setNotice('');
    setReview({ ...snapshot, action, lots: next });
  }

  function reviewDraft() {
    if (!draft) return;
    setAttempted(true);
    if (!dateOk) { dateInput.current?.focus(); return; }
    if (!quantity) { quantityInput.current?.focus(); return; }
    if (cost === null) { costInput.current?.focus(); return; }
    if (fees === null) { feesInput.current?.focus(); return; }
    stage('save', [...lots.filter((lot) => lot.id !== draft.id), {
      id: draft.id, purchased_on: draft.date, quantity_micros: quantity, purchase_cost_cents: cost, fees_cents: fees,
    }]);
  }

  function closeDialog() { if (!saving.current) close(); }

  return <>
    <DialogFocusReturn />
    <LedgerActionDialog visible={visible} title="Open purchase lots" onClose={closeDialog}>
      <Text className={heading}>{holding.name} · {holding.currency}</Text>
      {query.isPending || (query.isFetching && !draft && !review) ? <Skeleton className="h-28" /> : unavailable ? (
        <ErrorNotice message={query.isPaused ? 'Reconnect to verify your purchase lots.' : 'Could not read your purchase lots.'}
          onRetry={() => { void query.refetch(); }} />
      ) : <>
        {notice ? <Text aria-live="polite" accessibilityLiveRegion="polite" className={muted}>{notice}</Text> : null}
        {stale ? <ErrorNotice message="The holding or the journal changed. Return to the latest lots before saving." /> : null}
        {save.error ? <ErrorNotice message={save.error.message} /> : null}
        {review ? <>
          <Text ref={stepHeading} tabIndex={-1} accessibilityRole="header" aria-level={2} className={heading}>{actions[review.action]}</Text>
          {review.action === 'remove' || review.action === 'clear' ? <Text className={muted}>
            {review.action === 'clear' ? 'This removes all purchases from this journal.' : 'This removes the purchase from this journal.'}
          </Text> : null}
          {reviewedCoverage ? <Coverage holding={holding} coverage={reviewedCoverage} /> : <ErrorNotice message="The combined quantity or cost exceeds the supported range." />}
          <View className="flex-row flex-wrap gap-2">
            <Button label={actions[review.action]} variant={review.action === 'remove' || review.action === 'clear' ? 'danger' : 'primary'}
              loading={save.isPending} disabled={!reviewedCoverage || stale || query.isFetching} onPress={() => {
                if (saving.current || !visible || !reviewedCoverage || stale || query.isFetching || unavailable) return;
                saving.current = true;
                save.mutate(review);
              }} />
            <Button label="Back" variant="ghost" disabled={save.isPending} onPress={() => { save.reset(); setReview(null); }} />
          </View>
        </> : draft ? <>
          <Text ref={stepHeading} tabIndex={-1} accessibilityRole="header" aria-level={2} className={heading}>{draft.existing ? 'Edit purchase lot' : 'Add purchase lot'}</Text>
          <DateInput ref={dateInput} label="Purchase date" today={today} max={today} value={draft.date}
            onChange={(date) => setDraft({ ...draft, date })} error={attempted && !dateOk ? 'Choose today or an earlier date.' : undefined}
            returnKeyType="next" onSubmitEditing={() => quantityInput.current?.focus()} />
          <Field ref={quantityInput} label="Units still held" value={draft.quantity} keyboardType="decimal-pad" maxLength={23}
            onChangeText={(value) => setDraft({ ...draft, quantity: value })} returnKeyType="next" onSubmitEditing={() => costInput.current?.focus()}
            error={attempted && !quantity ? 'Enter a positive quantity with up to six decimals.' : undefined} />
          <Field ref={costInput} label={`Purchase cost (${holding.currency})`} description="Enter the cost for these units before fees."
            value={draft.cost} keyboardType="decimal-pad" maxLength={23} onChangeText={(value) => setDraft({ ...draft, cost: value })}
            returnKeyType="next" onSubmitEditing={() => feesInput.current?.focus()}
            error={attempted && cost === null ? 'Enter a cost with up to two decimals.' : undefined} />
          <Field ref={feesInput} label={`Fees (${holding.currency}, optional)`} value={draft.fees} keyboardType="decimal-pad" maxLength={23}
            onChangeText={(value) => setDraft({ ...draft, fees: value })} returnKeyType="done" onSubmitEditing={reviewDraft}
            error={attempted && fees === null ? 'Enter fees with up to two decimals.' : undefined} />
          <View className="flex-row flex-wrap gap-2">
            <Button label="Review lot" disabled={stale} onPress={reviewDraft} />
            {draft.existing ? <Button label="Remove lot" variant="ghost" disabled={stale}
              onPress={() => stage('remove', lots.filter((lot) => lot.id !== draft.id))} /> : null}
            <Button label="Cancel" variant="ghost" onPress={() => setDraft(null)} />
          </View>
        </> : <>
          <Text className={muted}>Private to you. Use dated purchases to reconcile the quantity and cost of units you still hold.</Text>
          {lots.length && savedCoverage ? <Coverage holding={holding} coverage={savedCoverage} /> :
            <Text className={muted}>No open purchase lots recorded.</Text>}
          {lots.length && savedCoverage?.holdingChanged ? <>
            <Text className={muted}>The holding details changed since you last reviewed these lots.</Text>
            <Button label="Review current holding" variant="secondary" className="self-start" onPress={() => stage('compare', lots)} />
          </> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Add purchase lot" disabled={lots.length >= MAX_INVESTMENT_OPEN_LOTS} onPress={() => begin()} />
            {lots.length > 1 ? <Button label="Clear lots" variant="ghost" onPress={() => stage('clear', [])} /> : null}
          </View>
          {lots.slice(0, limit).map((lot) => (
            <View key={lot.id} className="flex-row items-center justify-between gap-2 border-t border-ink-100 pt-2 dark:border-ink-800">
              <View className="min-w-0 flex-1">
                <Text className={heading}>{formatFullDate(lot.purchased_on)}</Text>
                <Text className={muted}>{formatHoldingMicros(lot.quantity_micros)} units · {formatHoldingMoney(lot.purchase_cost_cents + lot.fees_cents, holding.currency)} including fees</Text>
              </View>
              <IconButton name="pencil-outline" label={`Edit purchase on ${formatFullDate(lot.purchased_on)} for ${formatHoldingMicros(lot.quantity_micros)} units`} onPress={() => begin(lot)} />
            </View>
          ))}
          {lots.length > limit ? <Button label="Show more lots" variant="ghost" onPress={() => setLimit(limit + pageSize)} /> : null}
        </>}
      </>}
    </LedgerActionDialog>
  </>;
}
