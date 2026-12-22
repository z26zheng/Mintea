import { useEffect, useRef, useState } from 'react';
import { AccessibilityInfo, KeyboardAvoidingView, Platform, Pressable, ScrollView, Text, View } from 'react-native';
import {
  HOLDING_ASSET_CLASSES,
  formatBudgetAmount,
  formatHoldingMicros,
  formatHoldingMoney,
  holdingValueCents,
  isValidIsoDate,
  parseBudgetAmount,
  type AccountRow,
  type HoldingAssetClass,
  type HoldingFields,
  type InvestmentHoldingRow,
} from '@mintea/core';

import { SceneModal } from '../SceneModal';
import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { DateInput } from '../DateInput';
import { Button, Field, IconButton } from '../ui';
import { holdingInputMicros } from './holdingInputs';

const tickerPattern = /^[A-Z0-9][A-Z0-9.:/-]{0,15}$/;
const holdingFieldClass = 'min-w-[110px] flex-1';

export function HoldingEditor({
  existing, accounts, startingAccountId, today, visible, busy, saveError, onSave, onRemove, close,
}: {
  existing?: InvestmentHoldingRow;
  accounts: AccountRow[];
  startingAccountId: string;
  today: string;
  visible: boolean;
  busy: boolean;
  saveError: string | null;
  onSave: (accountId: string, currency: string, fields: HoldingFields) => void;
  onRemove: () => void;
  close: () => void;
}) {
  const [accountId, setAccountId] = useState(existing?.account_id ?? startingAccountId);
  const account = accounts.find((row) => row.id === accountId);
  const currency = existing?.currency ?? account?.currency;
  const [draftCurrency, setDraftCurrency] = useState(currency);
  const [currencyNotice, setCurrencyNotice] = useState<string | null>(null);
  const [showAccounts, setShowAccounts] = useState(false);
  const [assetClass, setAssetClass] = useState<HoldingAssetClass>(existing?.asset_class ?? 'stock');
  const [name, setName] = useState(existing?.name ?? '');
  const [ticker, setTicker] = useState(existing?.ticker ?? '');
  const [quantity, setQuantity] = useState(existing ? formatHoldingMicros(existing.quantity_micros) : '');
  const [price, setPrice] = useState(existing ? formatHoldingMicros(existing.unit_price_micros) : '');
  const [asOf, setAsOf] = useState(existing?.price_as_of ?? '');
  const [basis, setBasis] = useState(existing?.cost_basis_cents == null ? '' : formatBudgetAmount(existing.cost_basis_cents));
  const [error, setError] = useState<string | null>(null);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const title = useRef<Text>(null);
  const closeRef = useRef(close);
  closeRef.current = () => { if (!busy) close(); };

  useEffect(() => {
    if (!visible) return;
    const frame = requestAnimationFrame(() => {
      if (!title.current) return;
      if (Platform.OS === 'web') title.current.focus();
      else AccessibilityInfo.sendAccessibilityEvent(title.current, 'focus');
    });
    const dismiss = (event: KeyboardEvent) => { if (event.key === 'Escape') closeRef.current(); };
    if (Platform.OS === 'web') globalThis.addEventListener('keydown', dismiss);
    return () => {
      cancelAnimationFrame(frame);
      if (Platform.OS === 'web') globalThis.removeEventListener('keydown', dismiss);
    };
  }, [visible]);

  const currencyChanged = !!currency && currency !== draftCurrency;
  const amountsEditable = !!account && !currencyChanged && !busy;
  const quantityMicros = holdingInputMicros(quantity);
  const priceMicros = holdingInputMicros(price);
  const basisCents = basis.trim() ? parseBudgetAmount(decimalKeyboardAmount(basis, Platform.OS) ?? '') : null;
  const priceDate = asOf.trim();
  const dateOk = isValidIsoDate(priceDate) && priceDate >= '0001-01-01' && priceDate <= today;
  let estimate: number | null = null;
  if (quantityMicros && priceMicros !== null) {
    try {
      estimate = holdingValueCents(quantityMicros, priceMicros);
    } catch {
      // The editor displays a validation message instead of rounding an unsupported value.
    }
  }

  function chooseAccount(item: AccountRow) {
    if (busy) return;
    setAccountId(item.id);
    setShowAccounts(false);
    setError(null);
    if (item.currency !== draftCurrency) {
      setCurrencyNotice(price || asOf || basis ? `Enter the price, price date, and any cost basis for this ${item.currency} account.` : null);
      setPrice('');
      setAsOf('');
      setBasis('');
      setDraftCurrency(item.currency);
    } else {
      setCurrencyNotice(null);
    }
  }

  function submit() {
    if (busy) return;
    const symbol = ticker.trim().toUpperCase();
    if (!account || !currency) { setError('Choose an investment account you own.'); return; }
    if (currencyChanged) { setError('Confirm the investment account before saving amounts in its new currency.'); return; }
    if (!name.trim()) { setError('Enter a holding name.'); return; }
    if (symbol && !tickerPattern.test(symbol)) { setError('Enter a ticker of up to 16 letters, numbers, or market punctuation.'); return; }
    if (!quantityMicros || priceMicros === null || estimate === null) {
      setError('Enter a positive quantity and price of zero or more, using up to six decimal places.');
      return;
    }
    if (!dateOk) {
      setError('Use YYYY-MM-DD for a price dated today or earlier.');
      return;
    }
    if (basis.trim() && basisCents === null) {
      setError('Enter total cost basis with up to two decimal places.');
      return;
    }

    setError(null);
    onSave(account.id, currency, {
      name: name.trim(),
      ticker: symbol || null,
      asset_class: assetClass,
      quantity_micros: quantityMicros,
      unit_price_micros: priceMicros,
      price_as_of: priceDate,
      cost_basis_cents: basisCents,
    });
  }

  if (!visible) return null;

  return (
    <SceneModal visible transparent animationType="none" onRequestClose={() => { if (!busy) close(); }}>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined} className="flex-1 justify-end bg-black/40 p-2 sm:justify-center sm:p-4">
        <ScrollView
          className="max-h-[91%] w-full max-w-xl self-center rounded-[22px] bg-white dark:bg-ink-900"
          contentContainerClassName="gap-4 p-4 sm:p-6"
          accessibilityViewIsModal
          keyboardShouldPersistTaps="handled"
        >
          <View className="flex-row items-start justify-between gap-3">
            <View className="min-w-0 flex-1">
              <Text ref={title} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">{existing ? 'Edit holding' : 'Add a holding'}</Text>
              <Text className="mt-1 text-sm text-ink-500 dark:text-ink-400">
                {existing ? 'Update your current quantity and cost basis.' : 'Record a position and the price you observed.'}
              </Text>
            </View>
            <IconButton name="close" label="Close holding editor" onPress={close} disabled={busy} />
          </View>

          <Pressable
            accessibilityRole={existing ? undefined : 'button'}
            accessibilityLabel={existing ? undefined : 'Choose investment account'}
            accessibilityState={existing ? undefined : { expanded: showAccounts }}
            aria-expanded={existing ? undefined : showAccounts}
            onPress={existing ? undefined : () => setShowAccounts(!showAccounts)}
            disabled={busy}
            className="flex-row items-center justify-between gap-3 rounded-xl border border-ink-200 px-3 py-2.5 dark:border-ink-700"
          >
            <View className="min-w-0 flex-1">
              <Text className="text-xs text-ink-500 dark:text-ink-400">Investment account</Text>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{account?.name ?? 'Choose an account'}</Text>
            </View>
            {currency ? <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">{currency}</Text> : null}
          </Pressable>
          {showAccounts && !existing ? (
            <View className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-700">
              {accounts.map((item) => (
                <Pressable
                  key={item.id}
                  accessibilityRole="button"
                  accessibilityState={{ selected: item.id === accountId }}
                  aria-pressed={item.id === accountId}
                  onPress={() => chooseAccount(item)}
                  className="min-h-11 flex-row items-center justify-between gap-2 px-3 hover:bg-ink-50 dark:hover:bg-ink-800"
                >
                  <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-50">{item.name}</Text>
                  <Text className="text-sm text-ink-500 dark:text-ink-400">{item.currency}</Text>
                </Pressable>
              ))}
            </View>
          ) : null}
          {!account || currencyChanged || currencyNotice ? (
            <Text accessibilityLiveRegion="polite" aria-live="polite" className="text-sm text-ink-600 dark:text-ink-300">
              {!account ? 'Choose an available investment account.' : currencyChanged ? 'The account currency changed. Choose the account again to enter new amounts.' : currencyNotice}
            </Text>
          ) : null}

          <View className="flex-row flex-wrap gap-3">
            <Field label="Name" accessibilityLabel="Holding name" className="min-w-[144px] flex-[2]" value={name} onChangeText={setName} placeholder="Index fund" maxLength={80} />
            <Field label="Ticker (optional)" accessibilityLabel="Ticker" className={holdingFieldClass} value={ticker} onChangeText={setTicker} autoCapitalize="characters" placeholder="VTI" maxLength={16} autoCorrect={false} />
          </View>

          <View className="gap-1.5">
            <Text accessibilityRole="header" aria-level={3} className="text-sm font-medium text-ink-600 dark:text-ink-300">Asset class</Text>
            <View accessibilityRole="radiogroup" accessibilityLabel="Asset class" className="flex-row flex-wrap gap-2">
              {HOLDING_ASSET_CLASSES.map(({ value, label }) => {
                const active = assetClass === value;
                return (
                  <Pressable
                    key={value}
                    accessibilityRole="radio"
                    accessibilityState={{ checked: active }}
                    aria-checked={active}
                    onPress={() => setAssetClass(value)}
                    className={`min-h-10 justify-center rounded-xl border px-3 ${active ? 'border-mint-300 bg-mint-50 dark:border-mint-800 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}
                  >
                    <Text className={`text-sm font-medium ${active ? 'text-mint-800 dark:text-mint-200' : 'text-ink-700 dark:text-ink-200'}`}>{label}</Text>
                  </Pressable>
                );
              })}
            </View>
          </View>

          <View className="flex-row flex-wrap gap-3">
            <Field label="Quantity" accessibilityLabel="Fractional quantity" className={holdingFieldClass} value={quantity} onChangeText={setQuantity} keyboardType="decimal-pad" placeholder="0.500000" maxLength={22} />
            {!existing ? <Field label={currency ? `Unit price (${currency})` : 'Unit price'} className={holdingFieldClass}
              value={currencyChanged ? '' : price} onChangeText={setPrice} editable={amountsEditable} keyboardType="decimal-pad" placeholder="0.00" maxLength={22} /> : null}
          </View>

          {!existing ? (
            <DateInput label="Price as of" accessibilityLabel="Price as-of date" value={currencyChanged ? '' : asOf}
              today={today} max={today} editable={amountsEditable} onChange={(date) => { setAsOf(date); setError(null); }} />
          ) : null}
          <View className="gap-1">
            <Field label={currency ? `Total cost basis (${currency}, optional)` : 'Total cost basis (optional)'}
              value={currencyChanged ? '' : basis} onChangeText={setBasis} editable={amountsEditable} keyboardType="decimal-pad" placeholder="0.00" maxLength={22} />
            <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">Total purchase cost of the units you still hold.</Text>
          </View>
          {existing ? (
            <Text className="text-sm text-ink-600 dark:text-ink-300">Use Price history on this holding to record or correct a dated price.</Text>
          ) : null}

          {account && currency && !currencyChanged && estimate !== null ? (
            <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">
              Estimated value {formatHoldingMoney(estimate, currency)}
            </Text>
          ) : null}
          {error || saveError ? <Text accessibilityLiveRegion="polite" className="text-sm text-negative dark:text-red-400">{error ?? saveError}</Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label="Save holding" onPress={submit} disabled={!account || currencyChanged} loading={busy} />
            {existing ? <Button label="Remove holding" variant="ghost" disabled={busy} onPress={() => setConfirmRemove(true)} /> : null}
          </View>
          {confirmRemove ? (
            <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
              <Text className="text-sm text-ink-600 dark:text-ink-300">Remove this holding, its recorded prices, and any private open purchase lots?</Text>
              <View className="flex-row flex-wrap gap-2">
                <Button label="Remove" variant="danger" disabled={busy} onPress={onRemove} />
                <Button label="Keep holding" variant="ghost" disabled={busy} onPress={() => setConfirmRemove(false)} />
              </View>
            </View>
          ) : null}
        </ScrollView>
      </KeyboardAvoidingView>
    </SceneModal>
  );
}
