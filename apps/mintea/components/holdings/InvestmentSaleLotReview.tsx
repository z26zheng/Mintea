import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  formatFullDate, formatHoldingMicros, formatHoldingMoney, investmentDisposalsKey, isInvestmentSaleHolding,
  readInvestmentOpenLots, reconcileInvestmentSaleLots, reviewInvestmentSaleLots,
  type AccountRow, type InvestmentDisposalRow, type InvestmentHoldingRow, type InvestmentOpenLot, type InvestmentSaleLotAllocation,
  type InvestmentSaleLotReceipt, type MinteaClient,
} from '@mintea/core';

import { Button, ErrorNotice, Field, Skeleton } from '../ui';
import { holdingInputCents, holdingInputMicros } from './holdingInputs';

const heading = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const text = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const section = 'gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800';
const pageSize = 8;

type Input = Parameters<typeof reconcileInvestmentSaleLots>[1];
type LotDraft = { units: string; cost: string; fees: string };
type Snapshot = { saleRevision: number; holdingVersion: string; accountVersion: string; journalRevision: number };
type Confirmation = {
  input: Input;
  evidence?: NonNullable<ReturnType<typeof reviewInvestmentSaleLots>>;
};

function allocation(lot: InvestmentOpenLot, draft: LotDraft): InvestmentSaleLotAllocation | null {
  const quantity = holdingInputMicros(draft.units);
  if (!quantity || quantity > lot.quantity_micros) return null;
  const whole = quantity === lot.quantity_micros;
  const cost = whole ? lot.purchase_cost_cents : holdingInputCents(draft.cost);
  const fees = whole ? lot.fees_cents : holdingInputCents(draft.fees);
  return cost === null || fees === null ? null
    : { lot_id: lot.id, quantity_micros: quantity, purchase_cost_cents: cost, fees_cents: fees };
}

function amounts(quantity: bigint | string, basis: bigint | string, currency: string) {
  return `${formatHoldingMicros(Number(quantity))} units · ${formatHoldingMoney(BigInt(basis), currency)} basis`;
}

export function SaleLotReceipt({ receipt }: { receipt: InvestmentSaleLotReceipt }) {
  const { currency } = receipt;
  const [expanded, setExpanded] = useState(false);
  const [limit, setLimit] = useState(pageSize);
  return (
    <View className={section}>
      <Text accessibilityRole="header" aria-level={3} className={heading}>{receipt.status === 'applied' ? 'Lots reconciled'
        : receipt.status === 'undone' ? 'Lot reconciliation undone' : 'Lot link released'}</Text>
      <Text className={text}>{receipt.holding_name}{receipt.holding_ticker ? ` (${receipt.holding_ticker})` : ''} · {currency}</Text>
      <Text className={text}>Allocated {amounts(receipt.quantity_micros, receipt.selected_basis_cents, currency)}</Text>
      <Text className={text}>Open before {amounts(receipt.open_quantity_before_micros, receipt.open_basis_before_cents, currency)}</Text>
      <Text className={text}>Open after {amounts(receipt.open_quantity_after_micros, receipt.open_basis_after_cents, currency)}</Text>
      {receipt.status === 'released' ? <Text className={text}>Releasing the link left the lot journal as it was. Review its current quantities and basis separately.</Text> : null}
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => { setExpanded(!expanded); setLimit(pageSize); }}
        className="min-h-11 justify-center self-start rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600">
        <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{expanded ? 'Hide applied allocations' : 'View applied allocations'}</Text>
      </Pressable>
      {expanded ? <>
        {receipt.allocations.slice(0, limit).map((lot) => (
          <Text key={lot.lot_id} className={text}>
            {formatFullDate(lot.purchased_on)} · {formatHoldingMicros(Number(lot.sold_quantity_micros))} units · {' '}
            {formatHoldingMoney(BigInt(lot.sold_purchase_cost_cents), currency)} purchase cost + {' '}
            {formatHoldingMoney(BigInt(lot.sold_fees_cents), currency)} purchase fees
          </Text>
        ))}
        {receipt.allocations.length > limit ? <Button label="Show more allocations" variant="ghost" onPress={() => setLimit(limit + pageSize)} /> : null}
      </> : null}
    </View>
  );
}

export function InvestmentSaleLotReview({ client, userId, householdId, account, sale, positions, positionsReady, ready, onBack, onBusy, onSaved }: {
  client: MinteaClient;
  userId: string;
  householdId: string;
  account: AccountRow;
  sale: InvestmentDisposalRow;
  positions: InvestmentHoldingRow[];
  positionsReady: boolean;
  ready: boolean;
  onBack: () => void;
  onBusy: (busy: boolean) => void;
  onSaved: (sale: InvestmentDisposalRow) => void;
}) {
  const cache = useQueryClient();
  const [holdingId, setHoldingId] = useState<string>();
  const [drafts, setDrafts] = useState<Partial<Record<string, LotDraft>>>({});
  const [started, setStarted] = useState<Snapshot>();
  const [confirmation, setConfirmation] = useState<Confirmation>();
  const [limit, setLimit] = useState(pageSize);
  const step = useRef<Text>(null);
  const sending = useRef(false);
  const receipt = sale.lot_reconciliation;
  const applied = receipt?.status === 'applied';
  const matching = positions.filter((position) => isInvestmentSaleHolding(sale, position));
  const holding = applied ? positions.find(({ id, account_id }) => id === receipt.holding_id && account_id === sale.account_id)
    : matching.find(({ id }) => id === holdingId);
  const journalKey = ['holdings', 'open-lots', userId, householdId, holding?.id] as const;
  const query = useQuery({
    queryKey: journalKey,
    queryFn: ({ signal }) => readInvestmentOpenLots(client, userId, holding!.id, signal),
    enabled: ready && positionsReady && Boolean(holding), retry: false, gcTime: 0,
    refetchOnMount: 'always', refetchOnReconnect: 'always', refetchOnWindowFocus: 'always',
  });
  const journal = query.data;
  const journalReady = ready && positionsReady && !!holding && query.isSuccess && query.fetchStatus === 'idle' && !!journal;
  const lots = journal?.lots ?? [];
  const eligibleLots = lots.filter(({ purchased_on }) => purchased_on <= sale.trade_date);
  const current = journalReady ? {
    saleRevision: sale.revision, holdingVersion: holding.updated_at, accountVersion: account.updated_at, journalRevision: journal.revision,
  } : null;
  const stale = !!started && (!holding || (current && (
    started.saleRevision !== current.saleRevision || started.holdingVersion !== current.holdingVersion ||
    started.accountVersion !== current.accountVersion || started.journalRevision !== current.journalRevision)));
  const allocations = eligibleLots.flatMap((lot) => {
    const reviewed = drafts[lot.id];
    const amount = reviewed && allocation(lot, reviewed);
    return amount ? [amount] : [];
  });
  const preview = reviewInvestmentSaleLots(sale, lots, allocations);
  const canApply = journalReady && !stale && preview?.matches && allocations.length === Object.keys(drafts).length;
  const canUndo = applied && journalReady && journal.revision === receipt.applied_journal_revision;

  const save = useMutation({
    networkMode: 'always', retry: false, meta: { shareChanges: false },
    mutationFn: (input: Input) => {
      if (!onlineManager.isOnline() || !ready) throw new Error('Reconnect and review the current sale before saving.');
      return reconcileInvestmentSaleLots(client, input);
    },
    onSuccess: async (row) => {
      await cache.invalidateQueries({ queryKey: ['holdings', 'open-lots', userId, householdId] });
      onSaved(row);
    },
    onError: () => {
      // A lost response can leave a saved receipt. Read both current sources.
      void cache.invalidateQueries({ queryKey: investmentDisposalsKey(userId, householdId) });
      if (holding) void query.refetch();
    },
    onSettled: () => { sending.current = false; onBusy(false); },
  });

  useEffect(() => {
    const target = step.current;
    if (!target) return;
    const frame = requestAnimationFrame(() => {
      if (Platform.OS === 'web') {
        const node = target as unknown as HTMLElement;
        node.focus({ preventScroll: true });
        node.scrollIntoView({ block: 'nearest' });
      } else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [confirmation]);

  function choosePosition(id: string | undefined) {
    setHoldingId(id);
    setDrafts({});
    setStarted(undefined);
    setLimit(pageSize);
  }

  function editLot(id: string, next?: LotDraft) {
    if (!current || stale) return;
    setStarted(started ?? current);
    setDrafts((previous) => {
      if (next) return { ...previous, [id]: next };
      const remaining = { ...previous };
      delete remaining[id];
      return remaining;
    });
  }

  function review(action: Input['action']) {
    if (!ready || sending.current || (action === 'apply' && !canApply) || (action === 'undo' && !canUndo)
        || (action === 'release' && !applied)) return;
    if (Platform.OS !== 'web') Keyboard.dismiss();
    save.reset();
    setConfirmation({
      input: { householdId, account: { id: account.id, updated_at: account.updated_at }, saleId: sale.id, saleRevision: sale.revision,
        action, ...(action === 'release' ? {} : { holding, journalRevision: journal?.revision }),
        ...(action === 'apply' ? { allocations } : {}) },
      evidence: action === 'apply' ? preview ?? undefined : undefined,
    });
  }

  const pending = confirmation?.input;
  const pendingChanged = !!pending && (pending.saleRevision !== sale.revision || pending.account.updated_at !== account.updated_at ||
    (pending.action !== 'release' && (!holding || pending.holding?.id !== holding.id || pending.holding.updated_at !== holding.updated_at ||
      (query.isSuccess && pending.journalRevision !== journal?.revision))));
  const submitReady = !!pending && !pendingChanged && ready && (pending.action === 'release' || journalReady);
  const currency = sale.currency;

  if (confirmation && pending) {
    const proof = confirmation.evidence;
    const apply = pending.action === 'apply';
    const undo = pending.action === 'undo';
    return (
      <View className="gap-3">
        <Text ref={step} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>
          {apply ? 'Review lot allocations' : undo ? 'Review undo' : 'Review release'}
        </Text>
        {apply && proof ? <>
          <Text className={text}>{account.name} · {holding?.name} · {currency}</Text>
          <Text className={text}>Statement sale · {formatFullDate(sale.trade_date)} · {formatHoldingMicros(sale.quantity_micros)} units</Text>
          <Text className={text}>Statement basis {sale.cost_basis_cents === null ? 'unknown' : formatHoldingMoney(sale.cost_basis_cents, currency)}</Text>
          <View className={section}>
            <Text className={text}>Allocated {amounts(proof.soldQuantity, proof.soldBasis, currency)}</Text>
            <Text className={text}>Open before {amounts(proof.openQuantity, proof.openBasis, currency)}</Text>
            <Text className={text}>Open after {amounts(proof.remainingQuantity, proof.remainingBasis, currency)}</Text>
          </View>
          {proof.evidence.map(({ lot, allocation: used }) => (
            <Text key={lot.id} className={text}>{formatFullDate(lot.purchased_on)} · Sold {formatHoldingMicros(used.quantity_micros)} units · {' '}
              {formatHoldingMoney(used.purchase_cost_cents, currency)} purchase cost + {formatHoldingMoney(used.fees_cents, currency)} purchase fees
            </Text>
          ))}
          <Text className={text}>This updates your private open purchase lots. Review the recorded position quantity and basis separately.</Text>
        </> : <>
          {receipt ? <View className={section}>
            <Text className={text}>{undo ? 'Restore' : 'Previously allocated'} {amounts(receipt.quantity_micros, receipt.selected_basis_cents, receipt.currency)}</Text>
            {undo ? <Text className={text}>Open after undo {amounts(receipt.open_quantity_before_micros, receipt.open_basis_before_cents, receipt.currency)}</Text> : null}
          </View> : null}
          <Text className={text}>{undo ? 'Restore the selected purchases to the private journal. The recorded sale stays available for correction or review.'
            : 'Keep the current purchase lots and reopen the sale for correction or void. This sale cannot apply another lot change after release. Review the remaining lots separately.'}</Text>
        </>}
        {pendingChanged ? <ErrorNotice message="The reviewed record changed. Go back and review the current evidence." /> : null}
        {save.error ? <ErrorNotice message={save.error.message} /> : null}
        <Button label={apply ? 'Apply to purchase lots' : undo ? 'Undo lot reconciliation' : 'Release link'}
          disabled={!submitReady} loading={save.isPending} onPress={() => {
            if (sending.current || !submitReady) return;
            sending.current = true;
            onBusy(true);
            save.mutate(pending);
          }} />
        <Button label="Back to lot review" variant="ghost" disabled={save.isPending}
          onPress={() => { save.reset(); setConfirmation(undefined); }} />
      </View>
    );
  }

  return (
    <View className="gap-3">
      <Text ref={step} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>
        {applied ? 'Manage purchase lot reconciliation' : 'Select statement purchase lots'}
      </Text>
      <Text className={text}>{sale.security_name} · {account.name} · {currency} · {formatFullDate(sale.trade_date)}</Text>
      {applied ? <>
        <SaleLotReceipt receipt={receipt} />
        <Button label="Review undo" variant="secondary" disabled={!canUndo} onPress={() => review('undo')} />
        {!canUndo && positionsReady && query.fetchStatus === 'idle' ? (
          <Text className={text}>Undo needs the original holding and its unchanged purchase journal.</Text>
        ) : null}
        <Button label="Review release" variant="secondary" disabled={!ready} onPress={() => review('release')} />
      </> : holdingId === undefined ? <>
        <Text className={text}>Choose the statement’s holding in this account. Use the broker’s lot details for the units sold.</Text>
        {!positionsReady ? <Skeleton className="h-16" /> : matching.length ? matching.map((position) => (
          <Button key={position.id} label={`${position.name}${position.ticker ? ` (${position.ticker})` : ''} · ${formatHoldingMicros(position.quantity_micros)} units`}
            variant="secondary" disabled={!ready} onPress={() => choosePosition(position.id)} />
        )) : <Text className={text}>There is no matching holding in this investment account and currency.</Text>}
      </> : <>
        <Button label={holding ? `Change holding · ${holding.name}` : 'Choose another holding'} variant="secondary"
          onPress={() => choosePosition(undefined)} />
        {query.isError ? <ErrorNotice message="Couldn’t verify the open purchase lots." onRetry={() => { void query.refetch(); }} />
          : query.isFetching ? <Skeleton className="h-16" />
            : !eligibleLots.length ? <Text className={text}>There are no open purchases on or before the trade date.</Text> : null}
        {stale ? <ErrorNotice message="The holding, sale, or purchase lots changed. Choose the holding again to start a new review." /> : null}
        {journalReady ? <>
          <View className={section}>
            <Text className={heading}>Assigned {formatHoldingMicros(Number(preview?.soldQuantity ?? 0n))} of {formatHoldingMicros(sale.quantity_micros)} units</Text>
            <Text className={text}>Assigned basis {formatHoldingMoney(preview?.soldBasis ?? 0n, currency)} · Statement {sale.cost_basis_cents === null
              ? 'basis unknown' : formatHoldingMoney(sale.cost_basis_cents, currency)}</Text>
            {preview && !preview.matches ? <Text className={text}>Match the sold quantity and any known statement basis to continue.</Text> : null}
            {!preview ? <Text className={text}>Check that the selected quantities, purchase costs and fees fit within the recorded lots.</Text> : null}
          </View>
          {eligibleLots.length ? <Text className={text}>For a partial lot, enter the sold purchase cost and purchase fees from the statement. Enter zero for a sold amount with no recorded cost or fee.</Text> : null}
          {eligibleLots.slice(0, limit).map((lot) => {
            const draft = drafts[lot.id];
            const whole = draft && holdingInputMicros(draft.units) === lot.quantity_micros;
            const label = formatFullDate(lot.purchased_on);
            return (
              <View key={lot.id} className={section}>
                <Text className={heading}>{label}</Text>
                <Text className={text}>{amounts(BigInt(lot.quantity_micros), BigInt(lot.purchase_cost_cents) + BigInt(lot.fees_cents), currency)}</Text>
                {draft ? <>
                  <Field label="Units sold from this lot" accessibilityLabel={`Units sold from ${label} lot`} value={draft.units}
                    onChangeText={(units) => editLot(lot.id, { ...draft, units })} keyboardType="decimal-pad" maxLength={30} editable={!stale} />
                  {whole ? <Text className={text}>Uses this lot’s full recorded purchase cost and fees.</Text> : <>
                    <Field label={`Sold purchase cost (${currency})`} value={draft.cost}
                      onChangeText={(cost) => editLot(lot.id, { ...draft, cost })} keyboardType="decimal-pad" maxLength={30} editable={!stale} />
                    <Field label={`Sold purchase fees (${currency})`} value={draft.fees}
                      onChangeText={(fees) => editLot(lot.id, { ...draft, fees })} keyboardType="decimal-pad" maxLength={30} editable={!stale} />
                  </>}
                  <Button label="Remove from selection" variant="ghost" disabled={!!stale} onPress={() => editLot(lot.id)} />
                </> : (
                  <View className="flex-row flex-wrap gap-2">
                    <Button label="Use whole lot" variant="secondary" disabled={!!stale}
                      onPress={() => editLot(lot.id, { units: formatHoldingMicros(lot.quantity_micros), cost: '', fees: '' })} />
                    <Button label="Use part of lot" variant="ghost" disabled={!!stale}
                      onPress={() => editLot(lot.id, { units: '', cost: lot.purchase_cost_cents ? '' : '0', fees: lot.fees_cents ? '' : '0' })} />
                  </View>
                )}
              </View>
            );
          })}
          {eligibleLots.length > limit ? <Button label="Show more lots" variant="ghost" onPress={() => setLimit(limit + pageSize)} /> : null}
          <Button label="Review allocations" disabled={!canApply} onPress={() => review('apply')} />
        </> : null}
      </>}
      <Button label="Back to recorded sales" variant="ghost" onPress={onBack} />
    </View>
  );
}
