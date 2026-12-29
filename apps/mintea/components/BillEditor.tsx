import { useRef, useState, type ReactNode, type RefObject } from 'react';
import { Platform, Pressable, Text, TextInput, View } from 'react-native';
import {
  SUBSCRIPTION_REVIEW_DAYS,
  formatCompactDate,
  formatFullDate,
  formatMoney,
  formatMonthLabel,
  isCalendarBillCadence,
  isValidIsoDate,
  parseMoney,
  previewBillSchedule,
  type AccountRow,
  type BillCadence,
  type BillPlanInput,
  type BillPlanRow,
} from '@mintea/core';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { decimalFormAmount } from '../lib/formKeyboard';
import { useWebDraftReloadGuard } from '../lib/useWebDraftReloadGuard';
import { AccountPicker } from './AccountPicker';
import { BudgetDialog } from './budget/BudgetDialog';
import { BillDateInput } from './BillDateInput';
import { BILL_CADENCE_LABELS, useCompactBillRows } from './RecurringBills';
import { Switch } from './Switch';
import { Button, ErrorNotice, Field } from './ui';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const BUTTON_SURFACE = 'min-h-11 justify-center rounded-lg border border-ink-300 bg-white px-3 dark:border-ink-700 dark:bg-ink-900';

export function BillDialog({
  title, onClose, children, visible = true, busy = false, focusKey, focusTarget, footer, avoidAndroidKeyboard,
}: {
  title: string;
  onClose: () => void;
  children: ReactNode;
  visible?: boolean;
  busy?: boolean;
  focusKey?: string | undefined;
  focusTarget?: RefObject<View | null> | undefined;
  footer?: ReactNode;
  avoidAndroidKeyboard?: boolean | undefined;
}) {
  return <BudgetDialog title={title} close={onClose} visible={visible} busy={busy} focusKey={focusKey}
    focusTarget={focusTarget} footer={footer} headingLevel={2} avoidAndroidKeyboard={avoidAndroidKeyboard}>{children}</BudgetDialog>;
}

export type BillCreationCheck =
  | { status: 'unconfirmed'; error?: boolean | 'final-charge' }
  | { status: 'checking' | 'missing' | 'deleted' }
  | { status: 'found'; plan: BillPlanRow };

export function BillEditor({
  initial,
  accounts,
  today,
  title,
  saving,
  error,
  visible,
  stale,
  saveBlocked = false,
  creating = false,
  reviewingEstimate = false,
  reviewingAcceptedOffer = false,
  finalChargeOnOrAfter,
  backLabel,
  creationCheck,
  creationRecoveryTemporary = false,
  onCheckCreation,
  onReviewCreated,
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
  saveBlocked?: boolean;
  creating?: boolean;
  reviewingEstimate?: boolean;
  reviewingAcceptedOffer?: boolean;
  finalChargeOnOrAfter?: string | undefined;
  backLabel?: string | undefined;
  creationCheck?: BillCreationCheck;
  creationRecoveryTemporary?: boolean | undefined;
  onCheckCreation?: () => void;
  onReviewCreated?: () => void;
  onReload?: () => void;
  onClose: () => void;
  onSave: (input: BillPlanInput) => void;
}) {
  const startingDraft: BillPlanInput = finalChargeOnOrAfter
    ? { ...initial, cadence: 'once', classification: 'bill', month_anchor_day: null }
    : initial;
  const [draft, setDraft] = useState(startingDraft);
  const initialAmount = initial.amount_cents ? (initial.amount_cents / 100).toFixed(2) : '';
  const [amount, setAmount] = useState(initialAmount);
  const [attempted, setAttempted] = useState(false);
  const [currencyTouched, setCurrencyTouched] = useState(false);
  const [flagRenewals, setFlagRenewals] = useState(false);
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
  const parsedAmount = parseMoney(decimalFormAmount(amount) ?? '');
  const validAmount = parsedAmount !== null && parsedAmount > 0 && parsedAmount <= 1_000_000_000_000;
  const validCurrency = /^[A-Z]{3}$/.test(currency);
  const earliestDate = finalChargeOnOrAfter ?? '1900-01-01';
  const validDate = isValidIsoDate(draft.anchor_date) && draft.anchor_date >= earliestDate;
  const preview = creating && !stale && validDate && validCurrency && validAmount
    ? previewBillSchedule({ ...draft, amount_cents: parsedAmount }, today) : null;
  const optIn = creating && subscription && draft.cadence !== 'once' && flagRenewals;
  const account = accounts.find(({ id }) => id === draft.account_id);
  const savedMonthDay = initial.month_anchor_day;
  const monthChoices = [{ value: null, label: 'Same day as first payment' }, { value: 31, label: 'Last day of the month' }];
  if (savedMonthDay && savedMonthDay !== 31) monthChoices.splice(1, 0, { value: savedMonthDay, label: `Day ${savedMonthDay}` });
  const dirty = optIn || draft.name !== startingDraft.name || amount !== initialAmount || draft.currency !== startingDraft.currency ||
    draft.anchor_date !== startingDraft.anchor_date || draft.cadence !== startingDraft.cadence || draft.account_id !== startingDraft.account_id ||
    (draft.month_anchor_day ?? null) !== (startingDraft.month_anchor_day ?? null) ||
    (draft.classification ?? 'bill') !== (startingDraft.classification ?? 'bill');
  const checkingCreation = creationCheck?.status === 'checking';
  const mustCheckCreation = creationCheck?.status === 'unconfirmed' || checkingCreation;
  const savedPlan = creationCheck?.status === 'found' ? creationCheck.plan : undefined;
  const canSubmit = !stale && !saveBlocked && !mustCheckCreation && !savedPlan;
  const saveLabel = draft.classification === 'subscription' ? 'Save subscription' : 'Save bill';
  useWebDraftReloadGuard(visible && (dirty || mustCheckCreation));

  function close() {
    if (dirty) setDiscardAsked(true);
    else onClose();
  }

  function submit() {
    if (saving || !canSubmit || !visible) return;
    setAttempted(true);
    if (!name) { nameInput.current?.focus(); return; }
    if (!validAmount) { amountInput.current?.focus(); return; }
    if (!validCurrency) { currencyInput.current?.focus(); return; }
    if (!validDate) return;
    onSave({ ...draft, name, currency, amount_cents: parsedAmount, ...(optIn ? { review_renewal: true } : {}),
      month_anchor_day: isCalendarBillCadence(draft.cadence) ? draft.month_anchor_day ?? null : null });
  }

  if (creationCheck?.status === 'deleted') return (
    <BillDialog title="Final charge deleted" onClose={onClose} visible={visible} focusKey="deleted">
      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
        This charge was saved and later deleted. Review the cancellation again before adding another charge.
      </Text>
      <Button label={backLabel ?? 'Close'} onPress={onClose} />
    </BillDialog>
  );

  if (discardAsked) return (
    <BillDialog title="Discard this draft?" onClose={() => setDiscardAsked(false)} visible={visible}>
      <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">Your draft changes will be lost.</Text>
      {creationCheck && !savedPlan ? <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
        Open Add bill or Add subscription to check this save again.
      </Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Keep editing" onPress={() => setDiscardAsked(false)} />
        <Button label="Discard changes" variant="danger" onPress={onClose} />
      </View>
    </BillDialog>
  );

  return (
    <BillDialog title={title} onClose={close} visible={visible} busy={saving || checkingCreation} avoidAndroidKeyboard
      focusKey={creationCheck?.status}>
      {finalChargeOnOrAfter ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          {initial.cadence !== 'once' || initial.classification === 'subscription'
            ? 'Review the confirmed amount and due date. Saving this final charge restores it to a one-time bill.'
            : 'Enter the confirmed amount and due date for this one-time bill.'}
        </Text>
      ) : null}
      {reviewingAcceptedOffer ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          These fields start with your current Mintea schedule. Verify the first charge date, amount per charge and frequency before saving.
        </Text>
      ) : null}
      {mustCheckCreation ? (
        <View className="gap-2">
          <ErrorNotice message={creationCheck.status === 'unconfirmed' && creationCheck.error === 'final-charge'
            ? 'Could not verify the final charge. Check your account access and refresh Bills before checking again.'
            : creationCheck.status === 'unconfirmed' && creationCheck.error
              ? 'Could not check the latest schedule. Try again.'
              : 'The save could not be confirmed. Check whether the schedule was created before saving again.'} />
          {creationRecoveryTemporary ? <Text className="text-sm leading-5 text-ink-700 dark:text-ink-200">
            Recovery may be lost if you reload or restart. Check the schedule here first.
          </Text> : null}
          <Button label="Check latest" variant="secondary" loading={checkingCreation} onPress={() => onCheckCreation?.()} />
        </View>
      ) : savedPlan ? (
        <View className="gap-2" accessibilityLiveRegion="polite">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-100">Schedule already saved</Text>
          <Text className="text-sm text-ink-700 dark:text-ink-200">{savedPlan.name} · {formatMoney(savedPlan.amount_cents, { currency: savedPlan.currency })} · {BILL_CADENCE_LABELS[savedPlan.cadence]}</Text>
          <Text className="text-sm text-ink-700 dark:text-ink-200">{savedPlan.cadence === 'once' ? 'Due date' : 'First due date'} {formatFullDate(savedPlan.anchor_date)}</Text>
          {onReviewCreated ? <>
            <Text className="text-sm text-ink-700 dark:text-ink-200">Opening the saved schedule replaces this draft. You can make changes after reviewing the saved details.</Text>
            <Button label="Open saved schedule" variant="secondary" onPress={onReviewCreated} />
          </> : null}
        </View>
      ) : creationCheck?.status === 'missing' ? (
        <Text accessibilityLiveRegion="polite" className="text-sm text-ink-700 dark:text-ink-200">
          {saveBlocked ? 'Could not find a saved schedule from this attempt. Refresh Bills before saving again.'
            : 'Could not find a saved schedule from this attempt. Review the details before saving again.'}
        </Text>
      ) : null}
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
        placeholder={subscription ? 'Music or streaming' : 'Rent or insurance'}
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

      {creating && subscription && !reviewingEstimate ? (
        <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
          On a free trial? Use the regular price and the first date you’ll be charged.
        </Text>
      ) : null}
      <BillDateInput
        label={draft.cadence === 'once' ? 'Due date' : 'First due date'}
        value={draft.anchor_date}
        today={today}
        min={earliestDate}
        editable={!saving}
        onChange={(anchor_date) => setDraft((state) => ({ ...state, anchor_date }))}
        error={attempted && !validDate ? finalChargeOnOrAfter
          ? `Enter the confirmed due date on or after ${formatFullDate(finalChargeOnOrAfter)}.` : 'Enter a valid due date.' : undefined}
      />

      {!finalChargeOnOrAfter ? <View className="gap-2">
        <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Frequency</Text>
        <View accessibilityRole="radiogroup" accessibilityLabel="Frequency" className="flex-row flex-wrap gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
          {(Object.entries(BILL_CADENCE_LABELS) as [BillCadence, string][]).map(([value, label]) => (
            <Pressable
              accessibilityRole="radio"
              accessibilityState={{ checked: draft.cadence === value, disabled: saving }}
              disabled={saving}
              aria-checked={draft.cadence === value}
              tabIndex={Platform.OS === 'web' ? (draft.cadence === value && !saving ? 0 : -1) : undefined}
              key={value}
              onPress={() => {
                if (value === 'once') setFlagRenewals(false);
                setDraft((state) => ({
                  ...state, cadence: value,
                  classification: value === 'once' ? 'bill' : state.classification,
                }));
              }}
              className={`${BUTTON_SURFACE} ${FOCUS} ${draft.cadence === value
                ? 'border-mint-600 bg-mint-50 dark:border-mint-500 dark:bg-mint-950'
                : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
            >
              <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">{label}</Text>
            </Pressable>
          ))}
        </View>
      </View> : null}

      {isCalendarBillCadence(draft.cadence) ? (
        <View className="gap-2">
          <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Repeat on</Text>
          <View accessibilityRole="radiogroup" accessibilityLabel="Repeat on" className="flex-row flex-wrap gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            {monthChoices.map(({ value, label }) => {
              const checked = (draft.month_anchor_day ?? null) === value;
              return (
                <Pressable key={label} accessibilityRole="radio" aria-checked={checked} accessibilityState={{ checked, disabled: saving }}
                  tabIndex={Platform.OS === 'web' ? (checked && !saving ? 0 : -1) : undefined}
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
          <View accessibilityRole="radiogroup" accessibilityLabel="Payment type" className="flex-row flex-wrap gap-2"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            {(['bill', 'subscription'] as const).map((classification) => {
              const selected = (draft.classification ?? 'bill') === classification;
              return (
                <Pressable key={classification} accessibilityRole="radio" accessibilityState={{ checked: selected, disabled: saving }}
                  disabled={saving}
                  aria-checked={selected}
                  tabIndex={Platform.OS === 'web' ? (selected && !saving ? 0 : -1) : undefined}
                  className={`${BUTTON_SURFACE} ${FOCUS} ${selected ? 'border-mint-600 bg-mint-50 dark:border-mint-500 dark:bg-mint-950' : 'hover:bg-ink-100 dark:hover:bg-ink-800'}`}
                  onPress={() => {
                    if (classification === 'bill') setFlagRenewals(false);
                    setDraft((current) => ({ ...current, classification }));
                  }}>
                  <Text className="text-sm font-medium text-ink-800 dark:text-ink-100">
                    {classification === 'bill' ? 'Bill' : 'Subscription'}
                  </Text>
                </Pressable>
              );
            })}
          </View>
        </View>
      ) : null}

      {preview ? (
        <SchedulePreview preview={preview} currency={currency} startsInFuture={preview.start > today} />
      ) : null}
      {creating && subscription ? (
        <View className="flex-row items-center gap-3">
          <View className="min-w-0 flex-1 gap-1">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-100">Flag upcoming renewals</Text>
            <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">
              Bills flags your next unpaid charge for review when it’s due within {SUBSCRIPTION_REVIEW_DAYS} days.
              Check the provider’s cancellation deadline.
            </Text>
          </View>
          <Switch accessibilityLabel="Flag upcoming renewals in Bills"
            value={flagRenewals} disabled={saving || stale} onValueChange={setFlagRenewals} />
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
      {error && !stale && !mustCheckCreation && !savedPlan ? <ErrorNotice message={error} /> : null}
      {!mustCheckCreation && !savedPlan ? <Button label={creationCheck?.status === 'missing' ? `${saveLabel} again` : saveLabel}
        onPress={submit} loading={saving} disabled={!canSubmit} /> : null}
      {backLabel ? <Button label={backLabel} variant="secondary" disabled={saving || checkingCreation} onPress={close} /> : null}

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

function SchedulePreview({ preview, currency, startsInFuture }: {
  preview: NonNullable<ReturnType<typeof previewBillSchedule>>;
  currency: string;
  startsInFuture: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const rangeDate = useCompactBillRows() ? formatCompactDate : formatFullDate;
  const { dates, amountCents, rateCents, start, end } = preview;
  const count = dates.length;
  const months = new Map<string, number[]>();
  if (expanded) {
    for (const date of dates) {
      const month = date.slice(0, 7);
      const days = months.get(month) ?? [];
      days.push(Number(date.slice(8)));
      months.set(month, days);
    }
  }
  return (
    <View className="gap-1 rounded-2xl bg-mint-50 px-4 py-3 dark:bg-mint-950">
      <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">
        {startsInFuture ? '12 months from the first scheduled charge' : 'Next 12 months'}
      </Text>
      <Text className="text-2xl font-semibold tabular-nums tracking-tight text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]"
        aria-live="polite" accessibilityLiveRegion="polite">
        {formatMoney(amountCents, { currency })}
      </Text>
      <Text className="text-sm leading-5 text-ink-800 dark:text-ink-200">
        {count} scheduled {count === 1 ? 'charge' : 'charges'} at {formatMoney(rateCents, { currency })}
      </Text>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">{rangeDate(start)} – {rangeDate(end)}</Text>
      <Text className="text-sm leading-5 text-ink-600 dark:text-ink-300">Includes all scheduled charges, even if you’ve already paid.</Text>
      {count ? (
        <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
          onPress={() => setExpanded((current) => !current)}
          className={`min-h-11 self-start justify-center rounded-lg px-1 ${FOCUS}`}>
          <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">
            {expanded ? 'Hide charge dates' : 'Show charge dates'}
          </Text>
        </Pressable>
      ) : null}
      {[...months].map(([month, days]) => (
        <View key={month} className="flex-row flex-wrap justify-between gap-x-3 border-t border-mint-200 py-2 dark:border-mint-800">
          <Text className="text-sm text-ink-800 dark:text-ink-200">{formatMonthLabel(month)}</Text>
          <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-100">{days.join(', ')}</Text>
        </View>
      ))}
    </View>
  );
}
