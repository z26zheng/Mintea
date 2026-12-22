import { useRef, useState, type ReactNode } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import {
  isCalendarBillCadence,
  isValidIsoDate,
  parseMoney,
  type AccountRow,
  type BillCadence,
  type BillPlanInput,
} from '@mintea/core';
import { decimalKeyboardAmount } from '../lib/formKeyboard';
import { AccountPicker } from './AccountPicker';
import { BudgetDialog } from './budget/BudgetDialog';
import { BillDateInput } from './BillDateInput';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { Button, ErrorNotice, Field } from './ui';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const BUTTON_SURFACE = 'min-h-11 justify-center rounded-lg border border-ink-300 bg-white px-3 dark:border-ink-700 dark:bg-ink-900';

export function BillDialog({ title, onClose, children, visible = true, busy = false }: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  visible?: boolean;
  busy?: boolean;
}) {
  return <BudgetDialog title={title} close={onClose} visible={visible} busy={busy} headingLevel={2}>{children}</BudgetDialog>;
}

export function BillEditor({
  initial,
  accounts,
  today,
  title,
  saving,
  error,
  visible,
  stale,
  reviewingEstimate = false,
  onReload,
  onClose,
  onSave,
}: {
  initial: BillPlanInput;
  accounts: AccountRow[];
  today: string;
  title: string;
  saving: boolean;
  error: string | null;
  visible: boolean;
  stale: boolean;
  reviewingEstimate?: boolean;
  onReload?: () => void;
  onClose: () => void;
  onSave: (input: BillPlanInput) => void;
}) {
  const [draft, setDraft] = useState(initial);
  const initialAmount = initial.amount_cents ? (initial.amount_cents / 100).toFixed(2) : '';
  const [amount, setAmount] = useState(initialAmount);
  const [attempted, setAttempted] = useState(false);
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const [selectAccount, setSelectAccount] = useState(false);
  const [reloadAsked, setReloadAsked] = useState(false);
  const [discardAsked, setDiscardAsked] = useState(false);
  const accountTrigger = useRef<View>(null);
  const nameInput = useRef<TextInput>(null);
  const amountInput = useRef<TextInput>(null);
  const currencyInput = useRef<TextInput>(null);
  const sourceLocked = Boolean(draft.source_payment_id);
  const subscription = draft.classification === 'subscription';
  const nameLabel = subscription ? 'Subscription name' : 'Bill name';
  const record = reviewingEstimate ? 'estimate' : 'schedule';
  const name = draft.name.trim().replace(/\s+/g, ' ');
  const currency = draft.currency.trim().toUpperCase();
  const parsedAmount = parseMoney(decimalKeyboardAmount(amount, Platform.OS) ?? '');
  const validAmount = parsedAmount !== null && parsedAmount > 0 && parsedAmount <= 1_000_000_000_000;
  const validCurrency = /^[A-Z]{3}$/.test(currency);
  const validDate = isValidIsoDate(draft.anchor_date) && draft.anchor_date >= '1900-01-01';
  const account = accounts.find(({ id }) => id === draft.account_id);
  const savedMonthDay = initial.month_anchor_day;
  const monthChoices = [{ value: null, label: 'Same day as first payment' }, { value: 31, label: 'Last day of the month' }];
  if (savedMonthDay && savedMonthDay !== 31) monthChoices.splice(1, 0, { value: savedMonthDay, label: `Day ${savedMonthDay}` });
  const dirty = draft.name !== initial.name || amount !== initialAmount || draft.currency !== initial.currency ||
    draft.anchor_date !== initial.anchor_date || draft.cadence !== initial.cadence || draft.account_id !== initial.account_id ||
    (draft.month_anchor_day ?? null) !== (initial.month_anchor_day ?? null) ||
    (draft.classification ?? 'bill') !== (initial.classification ?? 'bill');

  function submit() {
    if (saving || stale || !visible) return;
    setAttempted(true);
    if (!name) { nameInput.current?.focus(); return; }
    if (!validAmount) { amountInput.current?.focus(); return; }
    if (!validCurrency) { currencyInput.current?.focus(); return; }
    if (!validDate) return;
    onSave({ ...draft, name, currency, amount_cents: parsedAmount,
      month_anchor_day: isCalendarBillCadence(draft.cadence) ? draft.month_anchor_day ?? null : null });
  }

  if (discardAsked) return (
    <BillDialog title="Discard this draft?" onClose={() => setDiscardAsked(false)} visible={visible}>
      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">Your changes to this schedule will be lost.</Text>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Keep editing" onPress={() => setDiscardAsked(false)} />
        <Button label="Discard changes" variant="danger" onPress={onClose} />
      </View>
    </BillDialog>
  );

  return (
    <BillDialog title={title} onClose={() => { if (dirty) setDiscardAsked(true); else onClose(); }} visible={visible} busy={saving}>
      {stale ? (
        <View className="gap-2">
          <ErrorNotice message={onReload ? `This ${record} changed. Your draft is still here.`
            : reviewingEstimate ? 'This estimate could not be verified. Close the draft and refresh Bills to review current payments.'
              : 'This schedule is no longer available.'} />
          {reloadAsked && onReload ? (
            <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
              <Text className="text-sm text-ink-700 dark:text-ink-200">Loading the latest {record} replaces this draft.</Text>
              <View className="flex-row flex-wrap gap-2">
                <Button label="Replace draft" onPress={onReload} />
                <Button label="Keep draft" variant="ghost" onPress={() => setReloadAsked(false)} />
              </View>
            </View>
          ) : onReload ? <Button label={`Load latest ${record}`} variant="secondary" className="self-start" onPress={() => setReloadAsked(true)} /> : null}
        </View>
      ) : null}
      <Field
        ref={nameInput}
        label={nameLabel}
        accessibilityLabel={nameLabel}
        value={draft.name}
        onChangeText={(name) => setDraft((state) => ({ ...state, name }))}
        maxLength={120}
        editable={!saving}
        returnKeyType="next"
        submitBehavior="submit"
        onSubmitEditing={() => amountInput.current?.focus()}
        placeholder="Rent, insurance, or a subscription"
        error={attempted && !name ? subscription ? 'Enter a subscription name.' : 'Enter a bill name.' : undefined}
      />

      <View className="flex-row flex-wrap gap-3">
        <Field
          ref={amountInput}
          label="Expected amount"
          accessibilityLabel={subscription ? 'Expected subscription amount' : 'Expected bill amount'}
          value={amount}
          onChangeText={setAmount}
          inputMode="decimal"
          keyboardType="decimal-pad"
          placeholder="0.00"
          maxLength={14}
          className="min-w-[144px] flex-1"
          editable={!saving}
          error={attempted && !validAmount ? 'Enter a positive amount with up to two decimals.' : undefined}
        />
        <Field
          ref={currencyInput}
          label="Currency code"
          accessibilityLabel="Currency code"
          value={draft.currency}
          autoCapitalize="characters"
          autoCorrect={false}
          onChangeText={(currency) => {
            setCurrencyTouched(true);
            setDraft((state) => ({ ...state, currency: currency.toUpperCase() }));
          }}
          maxLength={3}
          className="w-28"
          editable={!saving && !reviewingEstimate}
          error={attempted && !validCurrency ? 'Use a three-letter code.' : undefined}
        />
      </View>

      <BillDateInput
        label={draft.cadence === 'once' ? 'Due date' : 'First due date'}
        value={draft.anchor_date}
        today={today}
        min="1900-01-01"
        editable={!saving}
        onChange={(anchor_date) => setDraft((state) => ({ ...state, anchor_date }))}
        error={attempted && !validDate ? 'Enter a valid due date.' : undefined}
      />

      <View className="gap-2">
        <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Frequency</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Frequency" className="flex-row flex-wrap gap-2">
          {(Object.entries(BILL_CADENCE_LABELS) as [BillCadence, string][]).map(([value, label]) => (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: draft.cadence === value, disabled: saving }}
              disabled={saving}
              aria-checked={draft.cadence === value}
              key={value}
              onPress={() => setDraft((state) => ({
                ...state, cadence: value,
                classification: value === 'once' ? 'bill' : state.classification,
              }))}
              className={`${BUTTON_SURFACE} ${FOCUS} ${draft.cadence === value
                ? 'border-mint-600 bg-mint-50 dark:border-mint-500 dark:bg-mint-950'
                : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
            >
              <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">{label}</Text>
            </Pressable>
          ))}
        </View>
      </View>

      {isCalendarBillCadence(draft.cadence) ? (
        <View className="gap-2">
          <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Repeat on</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Repeat on" className="flex-row flex-wrap gap-2">
            {monthChoices.map(({ value, label }) => {
              const checked = (draft.month_anchor_day ?? null) === value;
              return (
                <Pressable key={label} accessibilityRole="radio" aria-checked={checked} accessibilityState={{ checked, disabled: saving }}
                  disabled={saving} onPress={() => setDraft((state) => ({ ...state, month_anchor_day: value }))}
                  className={`${BUTTON_SURFACE} ${FOCUS} ${checked ? 'border-mint-600 bg-mint-50 dark:border-mint-500 dark:bg-mint-950'
                    : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}>
                  <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">{label}</Text>
                </Pressable>
              );
            })}
          </View>
          {draft.month_anchor_day ? (
            <Text className="text-xs text-ink-600 dark:text-ink-400">This applies after the first due date.</Text>
          ) : null}
        </View>
      ) : null}

      {draft.cadence !== 'once' ? (
        <View className="gap-2">
          <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Payment type</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Payment type" className="flex-row flex-wrap gap-2">
            {(['bill', 'subscription'] as const).map((classification) => {
              const selected = (draft.classification ?? 'bill') === classification;
              return (
                <Pressable key={classification} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: saving }}
                  disabled={saving}
                  aria-checked={selected}
                  className={`${BUTTON_SURFACE} ${FOCUS} ${selected ? 'border-mint-600 bg-mint-50 dark:border-mint-500 dark:bg-mint-950' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
                  onPress={() => setDraft((current) => ({ ...current, classification }))}>
                  <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">
                    {classification === 'bill' ? 'Bill' : 'Subscription'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      <View className="gap-2">
        <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Payment account</Text>
        {sourceLocked ? (
          <Text className="text-sm text-ink-600 dark:text-ink-400">{account?.name ?? 'Linked to posted payments'}
            {reviewingEstimate ? ` · ${draft.currency} · ${draft.evidence_ids.length} posted payments` : ''}
          </Text>
        ) : (
          <>
            <View className="flex-row flex-wrap gap-2">
              <Button
                ref={accountTrigger}
                label={account?.name ?? 'Choose an account'}
                variant="secondary"
                disabled={saving || accounts.length === 0}
                onPress={() => setSelectAccount(true)}
              />
              {draft.account_id ? <Button label="Clear account" variant="ghost" disabled={saving} onPress={() =>
                setDraft((state) => ({ ...state, account_id: null }))} /> : null}
            </View>
            <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">
              {account && account.currency.toUpperCase() !== currency ? 'Posted payments only match when their currency matches this schedule.'
                : 'Choose an account to match posted payments automatically.'}
            </Text>
          </>
        )}
      </View>
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">This schedule is private to you.</Text>
      {error && !stale ? <ErrorNotice message={error} /> : null}
      <Button label={draft.classification === 'subscription' ? 'Save subscription' : 'Save bill'} onPress={submit} loading={saving} disabled={stale} />

      <AccountPicker
        visible={visible && selectAccount}
        accounts={accounts}
        selectedId={draft.account_id}
        returnFocusRef={accountTrigger}
        subtitle="Match posted payments from this account"
        onClose={() => setSelectAccount(false)}
        onSelect={(chosen) => {
          setDraft((state) => ({ ...state, account_id: chosen.id, currency: currencyTouched || amount.trim() ? state.currency : chosen.currency }));
          setSelectAccount(false);
        }}
      />
    </BillDialog>
  );
}
