import { useEffect, useRef, useState, type RefObject } from 'react';
import { Pressable, Text, View } from 'react-native';
import { onlineManager, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  allocateSplitCents, canCalculateReceiptItems, categoryTreeQuery, parseSplitHundredths, queryKeys,
  sameSplitRevision, saveTransactionSplitEdit, transactionSplitsQuery, type AccountVisibility, type CategoryRow, type SplitPart, type TransactionRow,
} from '@mintea/core';

import { useClient } from '../lib/auth';
import { decimalFormAmount } from '../lib/formKeyboard';
import { CategoryPicker } from './CategoryPicker';
import { ReceiptItemCalculator } from './ReceiptItemCalculator';
import type { PastedReceiptItem } from './ReceiptPasteReview';
import { formatTransactionAmount, transactionCategoryLabel } from './transactionPresentation';
import { Button, Card, Divider, ErrorNotice, Field, IconBadge, SegmentedControl } from './ui';

type SplitMode = 'amount' | 'percent';
type DraftPart = {
  key: number;
  id?: string;
  amount: string;
  percent: string;
  categoryId: string | null;
  description?: string;
};
const WHOLE_PERCENT = 10_000;
type SplitRevision = { parent: TransactionRow; children: TransactionRow[] };
type SplitSave = SplitRevision & { parts: SplitPart[]; receipt?: boolean };
export type ReceiptSplitSeed = { scope: string; items: PastedReceiptItem[] };
const modes: Array<{ value: SplitMode; label: string }> = [
  { value: 'amount', label: 'Amount' },
  { value: 'percent', label: 'Percentage' },
];

function decimal(value: number): string {
  const magnitude = BigInt(Math.abs(value));
  return `${value < 0 ? '-' : ''}${magnitude / 100n}.${String(magnitude % 100n).padStart(2, '0')}`;
}

function splitValue(text: string) {
  const value = decimalFormAmount(text);
  return value === null ? null : parseSplitHundredths(value);
}

function allocatePercentages(total: number, values: (number | null)[]) {
  const shares = values.filter((value): value is number => value !== null);
  return shares.length === values.length && shares.length >= 2 &&
    shares.every((value) => value > 0 && value <= WHOLE_PERCENT) &&
    shares.reduce((sum, value) => sum + value, 0) === WHOLE_PERCENT
    ? allocateSplitCents(total, shares) : null;
}

export function TransactionSplitEditor({ parent, categoryById, receiptVisibility, receiptScanScope, receiptSeed,
  onReceiptSeedConsumed, onOpenReceipt, disabled = false, onChanged, onActiveChange, headingRef, receiptHeadingRef, onHeadingLayout }: {
  parent: TransactionRow;
  categoryById: ReadonlyMap<string, CategoryRow>;
  receiptVisibility?: AccountVisibility;
  receiptScanScope?: string;
  receiptSeed?: ReceiptSplitSeed;
  onReceiptSeedConsumed?: () => void;
  onOpenReceipt?: () => void;
  disabled?: boolean;
  onChanged?: () => void;
  onActiveChange?: (active: boolean) => void;
  headingRef?: RefObject<Text | null>;
  receiptHeadingRef?: RefObject<Text | null>;
  onHeadingLayout?: () => void;
}) {
  const client = useClient();
  const queryClient = useQueryClient();
  const splits = useQuery({ ...transactionSplitsQuery(client, parent.id), enabled: parent.has_splits,
    staleTime: 0, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const tree = useQuery(categoryTreeQuery(client));
  const [draft, setDraft] = useState<DraftPart[] | null>(null);
  const [receipt, setReceipt] = useState<{
    parent: TransactionRow; visibility: AccountVisibility; seed?: ReceiptSplitSeed;
  } | null>(null);
  const [mode, setMode] = useState<SplitMode>('amount');
  const [modeReview, setModeReview] = useState<'unfinished' | 'inexact' | null>(null);
  const categoryOpener = useRef<unknown>(null);
  const [picking, setPicking] = useState<number | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const nextKey = useRef(0);
  const revision = useRef<SplitRevision | null>(null);
  const saving = useRef(false);
  const existing = parent.has_splits ? splits.data ?? [] : [];
  const splitUnavailable = parent.has_splits && (splits.isPending || splits.isError || splits.isPaused);
  const verifyingSplit = parent.has_splits && splits.isFetching;
  const reviewed = draft || confirmRemove ? revision.current : null;
  const stale = Boolean(reviewed && !sameSplitRevision(reviewed, parent, existing));
  const draftParent = reviewed?.parent ?? parent;
  const direction = draftParent.amount_cents < 0 ? -1 : 1;
  const { currency } = draftParent;
  const isTransfer = Boolean(parent.transfer_pair_id || tree.data?.some((group) =>
    group.type === 'transfer' && group.categories.some((category) => category.id === parent.category_id),
  ));
  const categoryLabel = (id: string | null) => transactionCategoryLabel(id, categoryById.get(id ?? '')?.name, tree.isLoading);
  const parentCategory = categoryById.get(parent.category_id ?? '');
  const parentGroup = tree.data?.find((group) => group.id === parentCategory?.group_id);
  const canCalculate = Boolean(receiptVisibility && tree.isSuccess && (!parent.category_id || parentGroup) &&
    canCalculateReceiptItems(parent, parentGroup?.type ?? null));

  const save = useMutation({
    networkMode: 'always',
    mutationFn: ({ parent, children, parts }: SplitSave) => saveTransactionSplitEdit(client, parent, children, parts),
    onSuccess: async () => {
      await queryClient.invalidateQueries();
      setDraft(null);
      setReceipt(null);
      setConfirmRemove(false);
      onChanged?.();
    },
    onError: async (caught, request) => {
      setError(caught.message);
      if ((caught as Error & { code?: string }).code === '40001') {
        await Promise.all([
          queryClient.invalidateQueries({ queryKey: queryKeys.transaction(request.parent.id) }),
          queryClient.invalidateQueries({ queryKey: queryKeys.transactionSplits(request.parent.id) }),
        ]);
      } else if (request.receipt) {
        await queryClient.invalidateQueries({ queryKey: queryKeys.transaction(request.parent.id) });
      }
    },
    onSettled: () => { saving.current = false; },
  });

  const active = Boolean(draft || confirmRemove || receipt || save.isPending);
  useEffect(() => onActiveChange?.(active), [active, onActiveChange]);

  useEffect(() => {
    if (!receiptSeed) return;
    if (receiptSeed.scope === receiptScanScope && receiptVisibility && canCalculate && !active && !disabled) {
      setReceipt({ parent, visibility: receiptVisibility, seed: receiptSeed });
      setError(null);
    }
    onReceiptSeedConsumed?.();
  }, [active, canCalculate, disabled, onReceiptSeedConsumed, parent, receiptScanScope, receiptSeed, receiptVisibility]);

  const receiptScopeChanged = Boolean(receipt?.seed && receipt.seed.scope !== receiptScanScope);
  useEffect(() => {
    if (!receiptScopeChanged) return;
    setReceipt(null);
    if (!saving.current) setError('The purchase or account changed. Reopen the receipt to review its prices again.');
  }, [receiptScopeChanged]);

  function begin() {
    revision.current = { parent, children: existing };
    const amounts = existing.length >= 2
      ? existing.map((part) => part.amount_cents)
      : allocateSplitCents(parent.amount_cents, [1, 1]);
    setDraft(amounts.map((amount, index) => ({
      key: nextKey.current++,
      id: existing[index]?.id,
      amount: decimal(amount * direction),
      percent: '',
      categoryId: existing[index]?.category_id ?? (existing[index] ? null : parent.category_id),
      description: existing[index]?.description,
    })));
    setMode('amount');
    setModeReview(null);
    setError(null);
  }

  function submitSplit(request: SplitSave) {
    if (saving.current || disabled || splitUnavailable || verifyingSplit || stale) return;
    if (!onlineManager.isOnline()) {
      setError('Reconnect before updating the split.');
      return;
    }
    saving.current = true;
    setError(null);
    save.mutate(request);
  }

  function update(key: number, patch: Partial<DraftPart>) {
    setError(null);
    setDraft((current) => current?.map((part) => part.key === key ? { ...part, ...patch } : part) ?? null);
  }

  function divideEvenly() {
    if (!draft || save.isPending) return;
    const even = allocateSplitCents(mode === 'amount' ? draftParent.amount_cents : WHOLE_PERCENT, draft.map(() => 1));
    setDraft(draft.map((part, index) => mode === 'amount'
      ? { ...part, amount: decimal(even[index]! * direction) }
      : { ...part, percent: decimal(even[index]!) }));
    setModeReview(null);
    setError(null);
  }

  if (receipt && !receiptScopeChanged) {
    const sameScope = parent.id === receipt.parent.id && parent.account_id === receipt.parent.account_id &&
      parent.household_id === receipt.parent.household_id && parent.currency === receipt.parent.currency && receiptVisibility === receipt.visibility;
    const canUseLatest = canCalculate && sameScope && !disabled;
    const stale = !canUseLatest || parent.updated_at !== receipt.parent.updated_at;
    return (
      <ReceiptItemCalculator postedCents={receipt.parent.amount_cents} currency={receipt.parent.currency}
        revision={receipt.parent.updated_at} categoryById={categoryById} initialCategoryId={receipt.parent.category_id}
        initialItems={receipt.seed?.items} headingRef={receiptHeadingRef} onHeadingLayout={onHeadingLayout}
        categoryAllowed={(categoryId) => Boolean(tree.data?.some((group) => group.type !== 'transfer' &&
          group.categories.some((category) => category.id === categoryId)))}
        shared={receipt.visibility === 'family'} saving={save.isPending} stale={stale} error={error}
        onUseLatest={canUseLatest ? () => { setReceipt({ parent, visibility: receipt.visibility }); setError(null); } : undefined}
        onCancel={() => { if (!saving.current) { setReceipt(null); setError(null); } }}
        onSave={(parts) => {
          if (!stale) submitSplit({ parent: receipt.parent, children: [], parts, receipt: true });
        }} />
    );
  }

  if (!draft && !confirmRemove && parent.has_splits && splits.isPending && !splits.isPaused) {
    return <Card className="mb-5 p-4"><Text className="text-ink-600 dark:text-ink-300">Loading split…</Text></Card>;
  }
  if (!draft && !confirmRemove && splitUnavailable) {
    return <ErrorNotice message={splits.isPaused ? 'Reconnect to load this split.' : 'Could not load this split.'}
      onRetry={() => splits.refetch()} />;
  }

  const values = draft?.map((part) => splitValue(part[mode])) ?? [];
  const allocated = mode === 'percent'
    ? allocatePercentages(draftParent.amount_cents, values)
    : values.flatMap((value) => value === null ? [] : [value * direction]);
  const remaining = BigInt(draftParent.amount_cents) - (allocated ?? []).reduce((sum, value) => sum + BigInt(value), 0n);
  const fullyAllocated = allocated !== null && allocated.length >= 2 && allocated.length === values.length &&
    allocated.every((value) => value !== 0) && remaining === 0n;
  const canSave = fullyAllocated && !modeReview;
  const otherMode = mode === 'amount' ? 'Percentage' : 'Amount';
  const notice = error ?? (modeReview && draft ? modeReview === 'unfinished'
    ? `Your ${otherMode} draft is unfinished. Switch back to continue it, or review this allocation.`
    : 'These amounts don’t convert exactly to percentages. Switch back to Amount to keep them, or review the shares here.' : null);
  const remainderText = mode === 'percent'
    ? 'Enter positive shares that total 100%.'
    : remaining !== 0n
      ? `${formatTransactionAmount(remaining, currency, false)} left to assign.`
      : 'Enter a nonzero amount in every part.';

  function changeMode(next: SplitMode) {
    if (!draft || next === mode || saving.current || save.isPending) return;
    setMode(next);
    setError(null);
    if (modeReview) {
      setModeReview(null);
      return;
    }
    if (!fullyAllocated || !allocated) {
      setModeReview('unfinished');
      return;
    }

    const amounts = allocated.map((value) => value * direction);
    if (next === 'amount') {
      setDraft(draft.map((part, index) => ({ ...part, amount: decimal(amounts[index]!) })));
      return;
    }

    const matches = (shares: (number | null)[]) => allocatePercentages(draftParent.amount_cents, shares)
      ?.every((value, index) => value === allocated[index]);
    if (matches(draft.map((part) => splitValue(part.percent)))) return;
    const shares = amounts.every((value) => value > 0) ? allocateSplitCents(WHOLE_PERCENT, amounts) : null;
    if (shares && matches(shares)) {
      setDraft(draft.map((part, index) => ({ ...part, percent: decimal(shares[index]!) })));
    } else {
      setModeReview('inexact');
    }
  }

  return (
    <Card className="mb-5 gap-4 p-4">
      <View className="flex-row items-center gap-3">
        <IconBadge name="git-branch-outline" size={38} />
        <View className="min-w-0 flex-1">
          <Text ref={headingRef} onLayout={onHeadingLayout} tabIndex={headingRef ? -1 : undefined}
            accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
            {draft ? 'Split transaction' : existing.length ? `Split into ${existing.length} parts` : 'Split transaction'}
          </Text>
          <Text className="mt-0.5 text-sm text-ink-600 dark:text-ink-300">
            {isTransfer ? 'Transfers can’t be split.' : draft ? `Transaction total ${formatTransactionAmount(draftParent.amount_cents, currency)}` : 'Assign the transaction to multiple categories.'}
          </Text>
        </View>
      </View>
      {notice ? <ErrorNotice message={notice} /> : null}
      {reviewed && splitUnavailable ? <ErrorNotice message="Could not verify the latest parts. Your draft is still here."
        onRetry={() => splits.refetch()} /> : null}
      {reviewed && !splitUnavailable && (stale || disabled) ? (
        <ErrorNotice message="This transaction or its split changed. Cancel and reopen the split to use the latest details." />
      ) : null}
      {draft ? (
        <>
          {draftParent.amount_cents !== 0 ? (
            <SegmentedControl options={modes} value={mode} onChange={changeMode} />
          ) : null}
          {draft.map((part, index) => {
            const formatted = mode === 'percent' && allocated && allocated[index] !== undefined
              ? formatTransactionAmount(allocated[index], currency) : null;
            return (
              <View key={part.key} className="rounded-xl border border-ink-200 p-3 dark:border-ink-800">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Part {index + 1}</Text>
                  {formatted ? <Text className="text-sm tabular-nums text-ink-600 dark:text-ink-300">{formatted}</Text> : null}
                </View>
                <View className="mt-2 flex-row flex-wrap items-end gap-2">
                  <Field
                    accessibilityLabel={`${mode === 'amount' ? 'Amount' : 'Percentage'} for part ${index + 1}`}
                    label={mode === 'amount' ? 'Amount' : 'Percentage'}
                    value={part[mode]}
                    editable={!save.isPending}
                    keyboardType={mode === 'amount' ? 'numbers-and-punctuation' : 'decimal-pad'}
                    onChangeText={(value) => {
                      if (value !== part[mode]) setModeReview(null);
                      update(part.key, { [mode]: value });
                    }}
                    className="w-[100px]"
                  />
                  <Pressable
                    accessibilityRole="button"
                    accessibilityLabel={`Category for part ${index + 1}: ${categoryLabel(part.categoryId)}`}
                    disabled={save.isPending}
                    onPress={(event) => {
                      categoryOpener.current = event.currentTarget;
                      setPicking(part.key);
                    }}
                    className="min-h-12 min-w-[110px] flex-1 justify-center rounded-xl border border-ink-300 px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:border-ink-700"
                  >
                    <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">
                      {categoryLabel(part.categoryId)}
                    </Text>
                  </Pressable>
                  {draft.length > 2 ? (
                    <Pressable
                      accessibilityRole="button"
                      accessibilityLabel={`Remove part ${index + 1}`}
                      disabled={save.isPending}
                      onPress={() => setDraft(draft.filter((candidate) => candidate.key !== part.key))}
                      className="h-11 w-11 items-center justify-center rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600"
                    >
                      <Text className="text-xl text-ink-600 dark:text-ink-300">×</Text>
                    </Pressable>
                  ) : null}
                </View>
              </View>
            );
          })}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Add part" variant="ghost" disabled={save.isPending} onPress={() => {
              setDraft([...draft, { key: nextKey.current++, amount: '', percent: '', categoryId: null }]);
              setError(null);
            }} />
            <Button label="Divide evenly" variant="ghost" disabled={save.isPending} onPress={divideEvenly} />
          </View>
          <Text aria-live="polite" className="text-sm text-ink-600 dark:text-ink-300">
            {fullyAllocated ? 'Fully allocated.' : allocated && mode === 'percent'
              ? 'A share rounds to zero. Increase it or use fewer parts.' : remainderText}
          </Text>
          {mode === 'amount' ? (
            <Text className="text-xs text-ink-600 dark:text-ink-300">Enter a negative amount for an offset.</Text>
          ) : null}
          {modeReview && fullyAllocated ? (
            <Button label={mode === 'amount' ? 'Use these amounts' : 'Use these percentages'} variant="secondary"
              disabled={save.isPending || disabled || stale || splitUnavailable || verifyingSplit} onPress={() => setModeReview(null)} />
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Cancel" variant="secondary" disabled={save.isPending} onPress={() => {
              setDraft(null);
              setError(null);
            }} className="flex-1" />
            <Button label="Save split" disabled={!canSave || stale || splitUnavailable || verifyingSplit || disabled} loading={save.isPending} onPress={() => {
              if (canSave && allocated && revision.current) {
                submitSplit({ ...revision.current, parts: allocated.map((amountCents, index) => ({
                  id: draft[index]!.id,
                  amountCents,
                  categoryId: draft[index]!.categoryId,
                  description: draft[index]!.description,
                })) });
              }
            }} className="flex-1" />
          </View>
          <CategoryPicker excludeTransfers returnFocusRef={categoryOpener}
            visible={picking !== null}
            onClose={() => setPicking(null)}
            selectedId={draft.find((part) => part.key === picking)?.categoryId ?? null}
            onSelect={(category) => {
              if (tree.data?.find((group) => group.id === category.group_id)?.type === 'transfer') {
                setError('Choose a non-transfer category for this part.');
              } else if (picking !== null) {
                update(picking, { categoryId: category.id });
              }
            }}
          />
        </>
      ) : (
        <>
          {(confirmRemove && reviewed ? reviewed.children : existing).map((part, index) => (
            <View key={part.id}>
              {index > 0 ? <Divider /> : null}
              <View className="flex-row items-center justify-between gap-3 pt-2">
                <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-50">
                  {categoryLabel(part.category_id)}
                </Text>
                <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">
                  {formatTransactionAmount(part.amount_cents, currency)}
                </Text>
              </View>
            </View>
          ))}
          {confirmRemove ? (
            <>
              <Text className="text-sm text-ink-600 dark:text-ink-300">
                Remove all parts and their individual notes and tags? Reports will use the original transaction.
              </Text>
              <View className="flex-row flex-wrap gap-2">
                <Button label="Keep split" variant="secondary" disabled={save.isPending} onPress={() => {
                  setConfirmRemove(false);
                  setError(null);
                }} className="flex-1" />
                <Button label="Remove split" variant="danger" loading={save.isPending} disabled={stale || splitUnavailable || verifyingSplit || disabled} onPress={() => {
                  if (revision.current) submitSplit({ ...revision.current, parts: [] });
                }} className="flex-1" />
              </View>
            </>
          ) : (
            <View className="flex-row flex-wrap gap-2">
              {!isTransfer && Number.isSafeInteger(parent.amount_cents) ? (
                <Button label={parent.has_splits ? 'Edit split' : 'Add split'} disabled={disabled || verifyingSplit} variant="secondary" onPress={begin} className="flex-1" />
              ) : null}
              {canCalculate && receiptVisibility ? (
                <Button label="Calculate from receipt" disabled={disabled} variant="ghost" onPress={() => {
                  onOpenReceipt?.();
                  setReceipt({ parent, visibility: receiptVisibility });
                  setError(null);
                }} />
              ) : null}
              {parent.has_splits ? (
                <Button label="Remove split" variant="ghost" disabled={disabled || verifyingSplit} onPress={() => {
                  revision.current = { parent, children: existing };
                  setConfirmRemove(true);
                }} className="flex-1" />
              ) : null}
            </View>
          )}
        </>
      )}
    </Card>
  );
}
