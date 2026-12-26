import { useEffect, useRef, useState, type ReactNode } from 'react';
import { AccessibilityInfo, Keyboard, Platform, Pressable, Text, View } from 'react-native';
import {
  MAX_RECEIPT_ITEMS, MAX_RECEIPT_PASTE_CHARS, MAX_RECEIPT_PASTE_LINES,
  parseReceiptItemAmount, readReceiptPaste, type ReceiptPasteCandidate, type ReceiptPasteExclusion, type ReceiptPasteResult,
} from '@mintea/core';

import Ionicons from '@expo/vector-icons/Ionicons';
import type { ReceiptScanPicture } from '../lib/receiptScanData';
import { useTheme } from '../lib/theme';
import { ReceiptEntryControl } from './ReceiptDialogContent';
import { ReceiptReviewPicture } from './ReceiptReviewPicture';
import { formatTransactionAmount } from './transactionPresentation';
import { Button, ErrorNotice, Field } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600';
const PAGE_SIZE = 8;

const EXCLUSION: Record<ReceiptPasteExclusion, string> = {
  total: 'Receipt total or subtotal',
  tax: 'Tax',
  discount: 'Discount or coupon',
  payment: 'Payment or receipt details',
  adjustment: 'Fee, tip, or rounding',
  currency: 'Different or conflicting currency',
  unclear: 'Unclear item or price',
};

type Candidate = ReceiptPasteCandidate & { included: boolean };
export type PastedReceiptItem = Pick<ReceiptPasteCandidate, 'name' | 'price'>;

function inlineLayout(body: ReactNode, primaryAction: ReactNode, phase: 'text' | 'prices') {
  return (
    <View className="gap-3">
      {primaryAction}
      {body}
      {phase === 'prices' ? primaryAction : null}
    </View>
  );
}

export function ReceiptPasteReview({ currency, postedCents, existingCount, existingSubtotal, incompleteDraft, disabled, onCancel, onApply,
  initialScannedText, sourcePicture, attachmentAction, layout = inlineLayout,
}: {
  currency: string;
  postedCents: number;
  existingCount: number;
  existingSubtotal: bigint;
  incompleteDraft: boolean;
  disabled: boolean;
  onCancel: () => void;
  onApply: (items: PastedReceiptItem[]) => void;
  initialScannedText?: string;
  sourcePicture?: ReceiptScanPicture;
  attachmentAction?: ReactNode;
  layout?: (body: ReactNode, primaryAction: ReactNode, phase: 'text' | 'prices') => ReactNode;
}) {
  const { colors } = useTheme();
  const [raw, setRaw] = useState(initialScannedText ?? '');
  const [parsed, setParsed] = useState<{ raw: string; result: ReceiptPasteResult } | null>(() => {
    if (!initialScannedText) return null;
    const result = readReceiptPaste(initialScannedText, currency);
    return result.overflow ? null : { raw: initialScannedText, result };
  });
  const [items, setItems] = useState<Candidate[]>(() => parsed?.result.items.map((item) => ({ ...item, included: true })) ?? []);
  const [reviewing, setReviewing] = useState(parsed !== null);
  const [symbolConfirmed, setSymbolConfirmed] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [itemLimit, setItemLimit] = useState(PAGE_SIZE);
  const [excludedLimit, setExcludedLimit] = useState(PAGE_SIZE);
  const [showExcluded, setShowExcluded] = useState(parsed?.result.items.length === 0);
  const [editingLine, setEditingLine] = useState<number | null>(null);
  const reviewHeading = useRef<Text>(null);

  useEffect(() => {
    if (!reviewing) return;
    const frame = requestAnimationFrame(() => {
      const target = reviewHeading.current;
      if (!target) return;
      if (Platform.OS === 'web') target.focus();
      else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    });
    return () => cancelAnimationFrame(frame);
  }, [reviewing]);

  function reviewText() {
    if (disabled || !raw.trim()) return;
    if (parsed?.raw !== raw) {
      const result = readReceiptPaste(raw, currency);
      if (result.overflow) {
        setError(`Paste up to ${MAX_RECEIPT_PASTE_LINES} lines and ${MAX_RECEIPT_PASTE_CHARS.toLocaleString()} characters at a time.`);
        return;
      }
      setParsed({ raw, result });
      setItems(result.items.map((item) => ({ ...item, included: true })));
      setShowExcluded(result.items.length === 0);
      setSymbolConfirmed(false);
      setItemLimit(PAGE_SIZE);
      setExcludedLimit(PAGE_SIZE);
      setEditingLine(null);
    }
    setError(null);
    Keyboard.dismiss();
    setReviewing(true);
  }

  function edit(line: number, patch: Partial<Pick<Candidate, 'name' | 'price' | 'included'>>) {
    setItems((prior) => prior.map((item) => item.line === line ? { ...item, ...patch } : item));
  }

  if (!reviewing || !parsed) {
    return layout(
      <View className="gap-3">
        {sourcePicture ? <ReceiptReviewPicture picture={sourcePicture} /> : null}
        <ReceiptEntryControl first={!sourcePicture}>
          <Field label="Receipt text" value={raw} onChangeText={(text) => { setRaw(text); setError(null); }}
            autoFocus multiline autoComplete="off" autoCorrect={false} spellCheck={false} autoCapitalize="none"
            textAlignVertical="top" numberOfLines={5} maxLength={MAX_RECEIPT_PASTE_CHARS + 1} error={error ?? undefined}
            editable={!disabled} placeholder={`Coffee 4.50\nSandwich 8.25 ${currency}`}
            description={initialScannedText ? 'Enter one item and its final price per line. The text stays on this device.'
              : 'Paste one item and its final price per line. The text stays in this calculator.'} />
        </ReceiptEntryControl>
        {parsed && parsed.raw !== raw ? <Text className={detail}>Reviewing new text replaces the candidate list.</Text> : null}
        <ReceiptEntryControl first={!sourcePicture && disabled}>
          <Button label={initialScannedText ? 'Back to receipt' : 'Back to items'} className="self-start" variant="ghost" onPress={onCancel} />
        </ReceiptEntryControl>
        {attachmentAction}
      </View>,
      <Button label={initialScannedText ? 'Review receipt lines' : 'Review pasted lines'} disabled={disabled || !raw.trim()} onPress={reviewText} />,
      'text',
    );
  }

  const { excluded, printedTotal } = parsed.result;
  const hasSymbols = items.some(({ confirmSymbol }) => confirmSymbol) || Boolean(printedTotal?.confirmSymbol);
  const selected = items.filter(({ included, confirmSymbol }) => included && (!confirmSymbol || symbolConfirmed));
  const hiddenSelected = items.slice(itemLimit)
    .filter(({ included, confirmSymbol }) => included && (!confirmSymbol || symbolConfirmed)).length;
  const prices = selected.map(({ price }) => parseReceiptItemAmount(price));
  const invalid = prices.some((price) => price === null) || selected.some(({ name }) => !name.trim());
  const subtotal = prices.reduce<bigint>((total, price) => total + BigInt(price ?? 0), 0n);
  const draftSubtotal = existingSubtotal + subtotal;
  const difference = BigInt(-postedCents) - draftSubtotal;
  const available = MAX_RECEIPT_ITEMS - existingCount;
  const overLimit = selected.length > available;
  const tooLarge = draftSubtotal > BigInt(Number.MAX_SAFE_INTEGER);
  const usableTotal = printedTotal && (!printedTotal.confirmSymbol || symbolConfirmed) ? printedTotal.cents : null;
  const money = (amount: number | bigint, signed = false) => formatTransactionAmount(amount, currency, signed);
  const canApply = !disabled && selected.length > 0 && hiddenSelected === 0 && !invalid && !tooLarge && !overLimit;

  return layout(
    <View className="gap-3">
      <Text ref={reviewHeading} accessibilityRole="header" aria-level={3} tabIndex={-1} className={heading}>{initialScannedText ? 'Review scanned prices' : 'Review pasted prices'}</Text>
      {initialScannedText ? <Text className={detail}>Check the names and prices against your receipt. You can edit or deselect any item.</Text> : null}
      {sourcePicture ? <ReceiptReviewPicture picture={sourcePicture} /> : null}
      <View className="flex-row flex-wrap gap-2">
        <ReceiptEntryControl first={!sourcePicture}>
          <Button label={initialScannedText ? 'Back to receipt' : 'Back to items'} variant="ghost" onPress={onCancel} />
        </ReceiptEntryControl>
        <Button label={initialScannedText ? 'Edit scanned text' : 'Edit pasted text'} variant="secondary"
          onPress={() => setReviewing(false)} disabled={disabled} />
      </View>
      {attachmentAction}
      {hasSymbols ? (
        <Pressable accessibilityRole="checkbox" aria-checked={symbolConfirmed} accessibilityState={{ checked: symbolConfirmed, disabled }} disabled={disabled}
          className={`min-h-12 flex-row items-center gap-2 rounded-lg border border-ink-300 px-3 py-2 dark:border-ink-700 ${focus}`}
          onPress={() => {
            if (symbolConfirmed && items.some((item) => item.line === editingLine && item.confirmSymbol)) setEditingLine(null);
            setSymbolConfirmed((previous) => !previous);
          }}>
          <Ionicons name={symbolConfirmed ? 'checkbox' : 'square-outline'} size={21}
            color={symbolConfirmed ? colors.accent : colors.textMuted} aria-hidden accessible={false} />
          <Text className={`min-w-0 flex-1 ${heading}`}>Prices with a currency symbol are in {currency}</Text>
        </Pressable>
      ) : null}
      <View className="gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
        <Text role="status" accessibilityLiveRegion="polite" className={heading}>{selected.length} of {items.length} prices selected</Text>
        {hiddenSelected ? (
          <Text accessibilityLiveRegion="polite" className={detail}>Choose Show more prices below to review {hiddenSelected === 1 ? 'the remaining selected price' : `the remaining ${hiddenSelected} selected prices`} before adding items.</Text>
        ) : null}
        {existingCount ? <Text className={detail}>{existingCount} existing {existingCount === 1 ? 'item stays' : 'items stay'} in your draft.</Text> : null}
        {!items.length ? <Text className={detail}>Enter one final price per item or return to manual entry.</Text>
          : invalid ? <Text className={detail}>Review each selected item’s name and positive price.</Text> : (
          <>
            <Text className={detail}>Selected prices {money(subtotal)}</Text>
            <Text className={detail}>Difference from purchase {money(difference, true)}{existingCount ? ' after existing prices' : ''}</Text>
          </>
        )}
        {incompleteDraft ? <Text className={detail}>Some existing prices are incomplete. The difference uses valid prices.</Text> : null}
        {usableTotal !== null && usableTotal !== -postedCents ? (
          <Text className={detail}>Receipt total {money(usableTotal)} differs from the posted purchase {money(-postedCents)}.</Text>
        ) : null}
      </View>
      {excluded.length ? (
        <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
          <Pressable accessibilityRole="button" aria-expanded={showExcluded} accessibilityState={{ expanded: showExcluded }}
            className={`min-h-11 justify-center rounded-lg ${focus}`} onPress={() => setShowExcluded((show) => !show)}>
            <Text className={heading}>{showExcluded ? 'Hide' : 'Review'} {excluded.length} excluded {excluded.length === 1 ? 'line' : 'lines'}</Text>
          </Pressable>
          <Text className={detail}>Adjust an item’s price for its own discount. The allocation shares the remaining difference across items.</Text>
          {showExcluded ? excluded.slice(0, excludedLimit).map(({ line, text, reason }) => (
            <View key={line} className="gap-0.5 border-t border-ink-200 pt-2 dark:border-ink-700">
              <Text className={heading}>Line {line} · {EXCLUSION[reason]}</Text>
              <Text numberOfLines={4} className={detail}>{text}</Text>
            </View>
          )) : null}
          {showExcluded && excludedLimit < excluded.length ? (
            <Button label="Show more excluded lines" variant="ghost" className="self-start" onPress={() => setExcludedLimit((limit) => limit + PAGE_SIZE)} />
          ) : null}
        </View>
      ) : null}
      {selected.length > 1 ? <Button label="Clear price selection" variant="ghost" className="self-start"
        disabled={disabled} onPress={() => {
          setItems((prior) => prior.map((item) => ({ ...item, included: false })));
          setEditingLine(null);
        }} /> : null}
      {items.slice(0, itemLimit).map((item) => {
        const needsCurrency = item.confirmSymbol && !symbolConfirmed;
        const included = item.included && !needsCurrency;
        const editable = !disabled && included;
        const editing = editable && editingLine === item.line;
        const price = parseReceiptItemAmount(item.price);
        const label = item.name.trim() || 'Unnamed item';
        const priceLabel = price === null ? 'Price needed' : money(price);
        return (
          <View key={item.line} className={`gap-2 rounded-xl border p-2 sm:px-3 ${included
            ? 'border-mint-300 bg-mint-50 dark:border-mint-700 dark:bg-mint-950'
            : 'border-ink-200 dark:border-ink-700'}`}>
            <View className="flex-row items-start gap-2">
              <Pressable accessibilityRole="checkbox" accessibilityLabel={`Include line ${item.line}, ${label}, ${priceLabel}`}
                aria-checked={included} accessibilityState={{ checked: included, disabled: disabled || needsCurrency }}
                disabled={disabled || needsCurrency}
                className={`min-h-11 min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-1 py-1 ${focus}`}
                onPress={() => {
                  if (editingLine === item.line) setEditingLine(null);
                  edit(item.line, { included: !item.included });
                }}>
                <Ionicons name={included ? 'checkbox' : 'square-outline'} size={21}
                  color={included ? colors.accent : colors.textMuted} aria-hidden accessible={false} />
                <View className="min-w-0 flex-1">
                  <Text className={heading}>{label}</Text>
                  <Text className={detail}>{needsCurrency ? 'Confirm currency · ' : ''}{priceLabel}</Text>
                </View>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel={`${editing ? 'Finish editing' : 'Edit'} line ${item.line}`}
                aria-expanded={editing} accessibilityState={{ expanded: editing, disabled: !editable }} disabled={!editable}
                onPress={() => setEditingLine(editing ? null : item.line)}
                className={`min-h-11 min-w-11 items-center justify-center rounded-lg px-2 disabled:opacity-50 ${focus}`}>
                <Text className={heading}>{editing ? 'Done' : 'Edit'}</Text>
              </Pressable>
            </View>
            {editing ? (
              <View className="gap-2 px-1 pb-1 sm:flex-row sm:items-start">
                <Field label="Item name" accessibilityLabel={`Item name on line ${item.line}`}
                  className="min-w-0 flex-1" value={item.name} maxLength={160}
                  autoComplete="off" autoCorrect={false} spellCheck={false}
                  onChangeText={(name) => edit(item.line, { name })} />
                <Field label={`Price (${currency})`} accessibilityLabel={`Price on line ${item.line} in ${currency}`}
                  className="min-w-0 flex-1" inputMode="decimal" keyboardType="decimal-pad"
                  value={item.price} maxLength={20} error={price === null ? 'Enter a positive price.' : undefined}
                  onChangeText={(price) => edit(item.line, { price })} />
              </View>
            ) : null}
          </View>
        );
      })}
      {itemLimit < items.length ? <Button label="Show more prices" variant="ghost" className="self-start"
        onPress={() => setItemLimit((limit) => limit + PAGE_SIZE)} /> : null}
      {overLimit ? <ErrorNotice message={`Choose up to ${available} prices to stay within the ${MAX_RECEIPT_ITEMS}-item limit.`} /> : null}
      {tooLarge ? <ErrorNotice message="The draft subtotal is too large to allocate exactly." /> : null}
    </View>,
    <Button label={selected.length ? `Add ${selected.length} ${selected.length === 1 ? 'item' : 'items'} to draft` : 'Add selected items'}
      disabled={!canApply}
      onPress={() => {
        if (!canApply) return;
        Keyboard.dismiss();
        onApply(selected.map(({ name, price }) => ({ name: name.trim(), price })));
      }} />,
    'prices',
  );
}
