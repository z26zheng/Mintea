import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import {
  calculateReceiptItemSplit, MAX_RECEIPT_ITEMS, parseReceiptItemAmount,
  type CategoryRow, type SplitPart,
} from '@mintea/core';

import { CategoryPicker } from './CategoryPicker';
import { LedgerActionDialog } from './LedgerActionDialog';
import { ReceiptDialogContent, ReceiptEntryControl } from './ReceiptDialogContent';
import { ReceiptPasteReview, type PastedReceiptItem } from './ReceiptPasteReview';
import { formatTransactionAmount } from './transactionPresentation';
import { Button, Card, ErrorNotice, Field, IconBadge } from './ui';

type Item = { key: number; amount: string; categoryId: string | null; name?: string };
const secondary = 'text-sm text-ink-600 dark:text-ink-300';
const regular = 'text-sm text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600';

export function ReceiptItemCalculator({
  postedCents, currency, revision, categoryById, categoryAllowed, initialCategoryId, initialItems, shared, saving, stale, error,
  onUseLatest, onCancel, onSave,
}: {
  postedCents: number;
  currency: string;
  revision: string;
  categoryById: ReadonlyMap<string, CategoryRow>;
  categoryAllowed: (categoryId: string) => boolean;
  initialCategoryId: string | null;
  initialItems?: PastedReceiptItem[];
  shared: boolean;
  saving: boolean;
  stale: boolean;
  error: string | null;
  onUseLatest?: () => void;
  onCancel: () => void;
  onSave: (parts: SplitPart[]) => void;
}) {
  const [items, setItems] = useState<Item[]>(() => {
    const entries = initialItems?.map(({ name, price }, key) => ({
      key, name, amount: price, categoryId: key === 0 ? initialCategoryId : null,
    })) ?? [];
    const blanks = [
      { key: 0, amount: '', categoryId: initialCategoryId },
      { key: 1, amount: '', categoryId: null },
    ];
    return [...entries, ...blanks.slice(entries.length)];
  });
  const nextKey = useRef(items.length);
  const firstCategory = useRef(initialCategoryId);
  const pasteButton = useRef<View>(null);
  const categoryButtons = useRef(new Map<number, View>());
  const priceInputs = useRef(new Map<number, TextInput>());
  const categoryOpener = useRef<View | null>(null);
  const firstReviewButton = useRef<View>(null);
  const lastReviewButton = useRef<View>(null);
  const reviewOpener = useRef<'first' | 'last'>('first');
  const [focusAfterEdit, setFocusAfterEdit] = useState<'paste' | 'review' | { key: number; field: 'category' | 'price' } | null>(null);
  const [pasteOpen, setPasteOpen] = useState(false);
  const [picking, setPicking] = useState<number | null>(null);
  const [categoryError, setCategoryError] = useState(false);
  const [reviewedRevision, setReviewedRevision] = useState<string | null>(null);
  const [showItemAmounts, setShowItemAmounts] = useState(false);
  const reviewing = reviewedRevision === revision;
  const parsed = items.flatMap(({ amount, categoryId }) => {
    const amountCents = parseReceiptItemAmount(amount);
    return amountCents === null ? [] : [{ amountCents, categoryId }];
  });
  const calculation = parsed.length === items.length ? calculateReceiptItemSplit(postedCents, parsed) : null;
  const invalidCategory = items.some(({ categoryId }) => categoryId !== null && !categoryAllowed(categoryId));
  const ready = calculation !== null && calculation.parts.length >= 2 && !invalidCategory;
  const name = (id: string | null) => id === null ? 'Uncategorized' : categoryById.get(id)?.name ?? 'Category unavailable';
  const money = (cents: number) => formatTransactionAmount(cents, currency, false);
  const draftEntries = items.filter((item) => item.amount.trim() || item.name ||
    item.categoryId !== (item.key === 0 ? firstCategory.current : null));

  useEffect(() => {
    if (!focusAfterEdit || reviewing || pasteOpen) return;
    const frame = requestAnimationFrame(() => {
      const reviewButton = reviewOpener.current === 'first' ? firstReviewButton : lastReviewButton;
      const target = focusAfterEdit === 'paste' ? pasteButton.current
        : focusAfterEdit === 'review' ? reviewButton.current
          : (focusAfterEdit.field === 'price' ? priceInputs : categoryButtons).current.get(focusAfterEdit.key);
      if (target) {
        if (Platform.OS === 'web' || (typeof focusAfterEdit === 'object' && focusAfterEdit.field === 'price')) target.focus();
        else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
      }
      setFocusAfterEdit(null);
    });
    return () => cancelAnimationFrame(frame);
  }, [focusAfterEdit, pasteOpen, reviewing]);

  function closePaste() {
    Keyboard.dismiss();
    setPasteOpen(false);
    setFocusAfterEdit('paste');
  }

  function openReview(from: 'first' | 'last') {
    if (stale || !ready) return;
    reviewOpener.current = from;
    Keyboard.dismiss();
    setShowItemAmounts(false);
    setReviewedRevision(revision);
  }

  function closeReview() {
    if (saving) return;
    setReviewedRevision(null);
    setFocusAfterEdit('review');
  }

  function applyPastedItems(pasted: PastedReceiptItem[]) {
    if (stale || saving || !pasted.length || draftEntries.length + pasted.length > MAX_RECEIPT_ITEMS) return;
    const appended = pasted.map(({ name, price }, index) => ({
      key: nextKey.current++, name, amount: price,
      categoryId: !draftEntries.length && index === 0 ? initialCategoryId : null,
    }));
    const combined: Item[] = [...draftEntries, ...appended];
    if (combined.length === 1) combined.push({ key: nextKey.current++, amount: '', categoryId: null });
    setItems(combined);
    setCategoryError(false);
    setPasteOpen(false);
    setFocusAfterEdit({ key: appended[0]!.key, field: 'category' });
  }

  function edit(key: number, patch: Partial<Item>) {
    setCategoryError(false);
    setItems((current) => current.map((item) => item.key === key ? { ...item, ...patch } : item));
  }

  const summary = calculation ? [
    { label: 'Item subtotal', amount: money(calculation.subtotalCents) },
    ...(calculation.adjustmentCents ? [{
      label: calculation.adjustmentCents < 0 ? 'Discount spread across items' : 'Tax or remainder spread across items',
      amount: formatTransactionAmount(calculation.adjustmentCents, currency),
    }] : []),
    { label: 'Purchase total', amount: money(-postedCents) },
  ] : [];
  const notice = stale && !saving ? (
    <ErrorNotice message={onUseLatest ? 'This purchase changed. Use the latest total and review the split again.'
      : 'This purchase is no longer available for receipt splitting.'} onRetry={onUseLatest} />
  ) : error ? <ErrorNotice message={error} /> : null;

  return (
    <Card className="mb-5 gap-4 p-4">
      <View className="flex-row items-center gap-3">
        <IconBadge name="calculator-outline" size={38} />
        <View className="min-w-0 flex-1">
          <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
            Receipt items
          </Text>
          <Text className={secondary}>Purchase total {money(-postedCents)}</Text>
        </View>
      </View>
      {reviewing ? null : notice}
      {!reviewing && (categoryError || invalidCategory) ? <ErrorNotice message="Choose a current non-transfer category or clear the category." /> : null}
      {reviewing && calculation ? (
        <LedgerActionDialog form title="Review receipt split" onClose={closeReview}>
          <ReceiptDialogContent primaryAction={(
            <Button label="Save split" disabled={stale || !ready} loading={saving}
              onPress={() => { if (!stale && ready) onSave(calculation.parts); }} />
          )}>
            {notice}
            {invalidCategory ? <ErrorNotice message="A category changed. Go back to the items to choose a category again." /> : null}
            <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
              {summary.map(({ label, amount }) => (
                <View key={label} className="flex-row flex-wrap justify-between gap-x-3 gap-y-1">
                  <Text className={secondary}>{label}</Text>
                  <Text className={regular}>{amount}</Text>
                </View>
              ))}
            </View>
            <View className="gap-2 border-t border-ink-200 pt-3 dark:border-ink-800">
              <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Categories to save</Text>
              {calculation.parts.map(({ categoryId, amountCents }) => (
                <View key={categoryId ?? 'uncategorized'} className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
                  <Text className={regular}>{name(categoryId)}</Text>
                  <Text className={regular}>{money(-amountCents)}</Text>
                </View>
              ))}
              {calculation.allocated.some(({ totalCents }) => totalCents === 0) ? (
                <Text className={secondary}>Only categories with a nonzero total are saved.</Text>
              ) : null}
              {shared ? <Text className={secondary}>People with access to this transaction can see the saved categories and amounts.</Text> : null}
            </View>
            <ReceiptEntryControl first={!stale || saving || !onUseLatest}>
              <Pressable accessibilityRole="button" aria-expanded={showItemAmounts} accessibilityState={{ expanded: showItemAmounts }}
                className={`min-h-11 justify-center self-start rounded-lg px-2 ${focus}`} onPress={() => setShowItemAmounts((show) => !show)}>
                <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">
                  {showItemAmounts ? 'Hide item adjustments' : 'Show item adjustments'}
                </Text>
              </Pressable>
            </ReceiptEntryControl>
            {showItemAmounts ? <View className="gap-2">
              {calculation.allocated.map((item, index) => (
                <View key={items[index]!.key} className="flex-row items-center justify-between gap-3">
                  <View className="min-w-0 flex-1">
                    <Text className={regular}>{items[index]?.name || `Item ${index + 1}`} · {name(item.categoryId)}</Text>
                    {item.adjustmentCents ? (
                      <Text className={secondary}>{money(item.amountCents)} {formatTransactionAmount(item.adjustmentCents, currency)}</Text>
                    ) : null}
                  </View>
                  <Text className={regular}>{money(item.totalCents)}</Text>
                </View>
              ))}
            </View> : null}
            <Button label="Back to items" variant="secondary" disabled={saving} onPress={closeReview} />
          </ReceiptDialogContent>
        </LedgerActionDialog>
      ) : pasteOpen ? (
        <ReceiptPasteReview currency={currency} postedCents={postedCents} existingCount={draftEntries.length}
          existingSubtotal={draftEntries.reduce((sum, item) => sum + BigInt(parseReceiptItemAmount(item.amount) ?? 0), 0n)}
          incompleteDraft={draftEntries.some((item) => parseReceiptItemAmount(item.amount) === null)}
          disabled={stale || saving} onCancel={closePaste} onApply={applyPastedItems} />
      ) : (
        <>
          <Text className={secondary}>Enter prices after item discounts. The difference from the purchase total is shared in proportion to each price.</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button ref={firstReviewButton} label="Review allocation" disabled={!ready || stale} onPress={() => openReview('first')} />
            <Button ref={pasteButton} label="Paste receipt text" variant="secondary"
              disabled={stale || saving || draftEntries.length >= MAX_RECEIPT_ITEMS} onPress={() => setPasteOpen(true)} />
          </View>
          {items.map((item, index) => {
            const invalid = item.amount.trim() !== '' && parseReceiptItemAmount(item.amount) === null;
            return (
              <View key={item.key} className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800">
                <View className="flex-row items-center justify-between gap-2">
                  <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">{item.name || `Item ${index + 1}`}</Text>
                  {items.length > 2 ? <Pressable accessibilityRole="button" accessibilityLabel={`Remove item ${index + 1}`}
                    className={`h-11 w-11 items-center justify-center rounded-lg ${focus}`}
                    onPress={() => {
                      const neighbor = items[index + 1] ?? items[index - 1];
                      if (neighbor) setFocusAfterEdit({ key: neighbor.key, field: 'category' });
                      setItems((current) => current.filter((entry) => entry.key !== item.key));
                    }}>
                    <Text className="text-xl text-ink-600 dark:text-ink-300">×</Text>
                  </Pressable> : null}
                </View>
                <View className="flex-row flex-wrap items-end gap-2">
                  <Field ref={(field) => {
                    if (field) priceInputs.current.set(item.key, field);
                    else priceInputs.current.delete(item.key);
                  }} label={`Price (${currency})`} value={item.amount} placeholder="0.00" inputMode="decimal" keyboardType="decimal-pad"
                    accessibilityLabel={`Price for item ${index + 1} in ${currency}`} maxLength={20}
                    error={invalid ? 'Enter a positive amount.' : undefined} className="min-w-[108px] flex-1"
                    returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => {
                      if (parseReceiptItemAmount(item.amount) === null) return;
                      Keyboard.dismiss();
                      if (Platform.OS === 'web') setFocusAfterEdit({ key: item.key, field: 'category' });
                      else setPicking(item.key);
                    }}
                    onChangeText={(amount) => edit(item.key, { amount })} />
                  <Pressable accessibilityRole="button" accessibilityLabel={`Category for item ${index + 1}, ${name(item.categoryId)}`}
                    ref={(button) => {
                      if (button) categoryButtons.current.set(item.key, button);
                      else categoryButtons.current.delete(item.key);
                    }}
                    onPress={() => {
                      categoryOpener.current = categoryButtons.current.get(item.key) ?? null;
                      setPicking(item.key);
                    }}
                    className={`min-h-12 min-w-[108px] flex-1 justify-center rounded-xl border border-ink-300 px-3 dark:border-ink-700 ${focus}`}>
                    <Text className={regular}>{name(item.categoryId)}</Text>
                  </Pressable>
                  {item.categoryId !== null ? <Pressable accessibilityRole="button" accessibilityLabel={`Clear category for item ${index + 1}`}
                    className={`min-h-12 justify-center rounded-xl px-2 ${focus}`}
                    onPress={() => {
                      edit(item.key, { categoryId: null });
                      setFocusAfterEdit({ key: item.key, field: 'category' });
                    }}>
                    <Text className={secondary}>Clear</Text>
                  </Pressable> : null}
                </View>
              </View>
            );
          })}
          <Button label="Add item" variant="ghost" className="self-start" disabled={items.length === MAX_RECEIPT_ITEMS}
            onPress={() => {
              const key = nextKey.current++;
              setFocusAfterEdit({ key, field: 'price' });
              setItems((current) => current.length < MAX_RECEIPT_ITEMS ? [...current, { key, amount: '', categoryId: null }] : current);
            }} />
          {calculation && calculation.parts.length < 2 ? (
            <Text accessibilityLiveRegion="polite" className={secondary}>A split needs two categories with money in each after adjustments. For one category, cancel the split and set it under Details.</Text>
          ) : parsed.length === items.length && calculation === null ? (
            <Text accessibilityLiveRegion="polite" className={secondary}>The entered prices are too large to allocate exactly.</Text>
          ) : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Cancel" variant="secondary" onPress={onCancel} />
            <Button ref={lastReviewButton} label="Review allocation" disabled={!ready || stale} onPress={() => openReview('last')} />
          </View>
          <CategoryPicker excludeTransfers returnFocusRef={categoryOpener} visible={picking !== null} title="Choose an item category" onClose={() => setPicking(null)}
            selectedId={items.find((item) => item.key === picking)?.categoryId}
            onSelect={(category) => {
              if (!categoryAllowed(category.id)) setCategoryError(true);
              else if (picking !== null) edit(picking, { categoryId: category.id });
            }} />
        </>
      )}
    </Card>
  );
}
