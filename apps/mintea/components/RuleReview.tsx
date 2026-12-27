import { useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import { useMutation, useQuery } from '@tanstack/react-query';
import {
  applyTransactionRuleHistory,
  createTransactionRuleFromSource,
  fetchTransactionRuleHistoryPreview,
  formatFullDate,
  isValidIsoDate,
  manualAccountAmountInput,
  parseManualAccountAmount,
  profileQuery,
  updateTransactionRuleSettings,
  updateTransactionRuleTag,
  type TagRow,
  type TransactionRuleTagSource,
  type TransactionRuleRow,
} from '@mintea/core';

import { useClient } from '../lib/auth';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { decimalFormAmount } from '../lib/formKeyboard';
import { useTheme } from '../lib/theme';
import { useReportingDate } from '../lib/useReportingDate';
import { BillDateInput } from './BillDateInput';
import { Switch } from './Switch';
import { Button, Field, Money, SegmentedControl } from './ui';

const DIRECTIONS: { value: TransactionRuleRow['match_direction']; label: string }[] = [
  { value: 'any', label: 'Either' }, { value: 'outflow', label: 'Money out' }, { value: 'inflow', label: 'Money in' },
];
const panelClass = 'gap-3';
const bodyClass = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function RuleSettingsPanel({ rule, currency, disabled, onBusyChange, onClose, onSaved }: {
  rule: TransactionRuleRow; currency?: string; disabled: boolean;
  onBusyChange: (busy: boolean) => void; onClose: () => void; onSaved: () => void;
}) {
  const client = useClient();
  const { colors } = useTheme();
  const saving = useRef(false);
  const [direction, setDirection] = useState(rule.match_direction);
  const [minimum, setMinimum] = useState(rule.match_min_cents === null ? '' : manualAccountAmountInput(rule.match_min_cents, true));
  const [maximum, setMaximum] = useState(rule.match_max_cents === null ? '' : manualAccountAmountInput(rule.match_max_cents, true));
  const [currencyInput, setCurrencyInput] = useState(rule.match_currency ?? '');
  const [flagForReview, setFlagForReview] = useState(Boolean(rule.flag_for_review));
  const lowInput = decimalFormAmount(minimum);
  const highInput = decimalFormAmount(maximum);
  const low = lowInput === null ? null : parseManualAccountAmount(lowInput);
  const high = highInput === null ? null : parseManualAccountAmount(highInput);
  const wantsRange = Boolean(minimum.trim() || maximum.trim());
  const lowInvalid = Boolean(minimum.trim()) && (low === null || low < 0);
  const highInvalid = Boolean(maximum.trim()) && (high === null || high < 0);
  const reversed = low !== null && high !== null && low > high;
  const suppliedCurrency = currencyInput.trim().toUpperCase();
  // Manual entries and reviewed statement rows always use the account currency.
  const unit = rule.manual_account_only ? currency : suppliedCurrency || (wantsRange ? currency : undefined);
  const invalidCurrency = rule.manual_account_only
    ? !unit || !/^[A-Z]{3}$/.test(unit)
    : Boolean(suppliedCurrency) && !/^[A-Z]{3}$/.test(suppliedCurrency);
  const hasAction = flagForReview || rule.merchant_id || rule.category_id || rule.tag_id;
  const changed = direction !== rule.match_direction || low !== rule.match_min_cents ||
    high !== rule.match_max_cents || (unit ?? null) !== rule.match_currency || flagForReview !== Boolean(rule.flag_for_review);
  const valid = !lowInvalid && !highInvalid && !reversed && !invalidCurrency && (!wantsRange || Boolean(unit)) && Boolean(hasAction);
  const save = useMutation({
    networkMode: 'always',
    mutationFn: (settings: Parameters<typeof updateTransactionRuleSettings>[2]) =>
      updateTransactionRuleSettings(client, rule, settings),
    onSuccess: onSaved,
    onSettled: () => { saving.current = false; onBusyChange(false); },
  });
  const locked = disabled || save.isPending;

  function submit() {
    if (saving.current || locked || !valid || !changed) return;
    saving.current = true;
    onBusyChange(true);
    save.mutate({ direction, minimum: low, maximum: high, currency: unit ?? null, flagForReview });
  }

  return (
    <View className={panelClass}>
      <Text className={bodyClass}>{rule.manual_account_only
        ? 'Narrow the exact description match for future manual entries and file imports on this private account.'
        : 'Narrow the exact bank-description match. These settings apply to future transactions.'}</Text>
      <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Direction</Text>
      <SegmentedControl options={DIRECTIONS} value={direction} disabled={locked} onChange={setDirection} />
      {rule.manual_account_only ? (
        <Text className={bodyClass} accessibilityRole={invalidCurrency ? 'alert' : undefined}>
          {invalidCurrency ? 'Refresh this account to verify its currency before saving.'
            : rule.match_currency && unit !== rule.match_currency
              ? `This account uses ${unit}. Review the amounts before saving. They won’t be converted from ${rule.match_currency}.`
              : `This account uses ${unit}.`}
        </Text>
      ) : (
        <Field label="Currency code (optional)" value={currencyInput} onChangeText={(value) => setCurrencyInput(value.toUpperCase())}
          autoCapitalize="characters" autoCorrect={false} maxLength={3} editable={!locked}
          placeholder={(wantsRange && currency) || 'Any currency'} error={invalidCurrency ? 'Enter a three-letter currency code.' : undefined} />
      )}
      <View className="flex-row flex-wrap gap-3">
        <Field label={unit ? 'Minimum (' + unit + ')' : 'Minimum amount'} value={minimum} onChangeText={setMinimum}
          className="min-w-[110px] flex-1" maxLength={24} inputMode="decimal" editable={!locked} placeholder="Any"
          error={lowInvalid ? 'Enter a positive amount or zero.' : undefined} />
        <Field label={unit ? 'Maximum (' + unit + ')' : 'Maximum amount'} value={maximum} onChangeText={setMaximum}
          className="min-w-[110px] flex-1" maxLength={24} inputMode="decimal" editable={!locked} placeholder="Any"
          error={highInvalid ? 'Enter a positive amount or zero.' : reversed ? 'Use an amount at least as large as the minimum.' : undefined} />
      </View>
      <Text className={bodyClass}>Use positive amounts for money in and money out. Limits include both endpoints.</Text>
      <View className="flex-row items-center justify-between gap-3">
        <Text className="min-w-0 flex-1 text-sm font-medium text-ink-800 dark:text-ink-200">Flag matches for review</Text>
        <Switch accessibilityLabel="Flag matches for review" value={flagForReview} onValueChange={setFlagForReview}
          disabled={locked} trackColor={{ true: colors.accent }} />
      </View>
      {!hasAction ? <Text className={bodyClass}>Keep at least one rule action or delete this rule.</Text> : null}
      {save.error ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{save.error.message}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Cancel" variant="secondary" disabled={save.isPending} onPress={onClose} />
        <Button label="Save settings" loading={save.isPending} disabled={disabled || !valid || !changed} onPress={submit} />
      </View>
    </View>
  );
}

export type RuleTagTarget =
  | { rule: TransactionRuleRow }
  | { transactionId: string; source: TransactionRuleTagSource };

export function RuleTagPanel({ target, tags, disabled, onBusyChange, onClose, onSaved, onOpenSettings }: {
  target: RuleTagTarget;
  tags: TagRow[];
  disabled: boolean;
  onBusyChange: (busy: boolean) => void;
  onClose: () => void;
  onSaved: () => void;
  onOpenSettings?: () => void;
}) {
  const client = useClient();
  const { colors } = useTheme();
  const originalRule = 'rule' in target ? target.rule : null;
  const saving = useRef(false);
  const [selected, setSelected] = useState<string | null>(originalRule?.tag_id ?? null);
  const [flagForReview, setFlagForReview] = useState(false);
  const [search, setSearch] = useState('');
  const allowClear = Boolean(originalRule?.merchant_id || originalRule?.category_id || originalRule?.flag_for_review);
  const choices = tags.filter((tag) => tag.name.toLowerCase().includes(search.trim().toLowerCase()));
  const save = useMutation({
    networkMode: 'always',
    mutationFn: async (settings: { tagId: string | null; flagForReview: boolean }) => {
      if ('rule' in target) return updateTransactionRuleTag(client, target.rule, settings.tagId);
      return createTransactionRuleFromSource(client, target.transactionId, target.source.source_revision, settings.tagId, settings.flagForReview);
    },
    onSuccess: onSaved,
    onSettled: () => { saving.current = false; onBusyChange(false); },
  });
  const locked = disabled || save.isPending;
  const valid = !(originalRule && selected === originalRule.tag_id) &&
    (selected === null ? allowClear || flagForReview : tags.some(({ id }) => id === selected));
  const options = [...(allowClear || !originalRule ? [{ id: null, name: 'No tag' }] : []), ...choices];
  const tabStop = options.some(({ id }) => id === selected) ? selected : options[0]?.id;

  function submit() {
    if (saving.current || locked || !valid) return;
    saving.current = true;
    onBusyChange(true);
    save.mutate({ tagId: selected, flagForReview });
  }

  return (
    <View className={panelClass}>
      {'source' in target ? (
        <View className="gap-1">
          <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">{target.source.bank_description}</Text>
          <Text className={bodyClass}>{target.source.account_name}</Text>
        </View>
      ) : null}
      <Text className={bodyClass}>{originalRule?.manual_account_only ? 'Add one existing tag to future matching manual entries and file imports on this account.'
        : originalRule ? 'Add one existing tag to matching posted activity on this account.'
        : 'Add a tag or flag matching posted transactions for review on this account.'}</Text>
      {tags.length > 8 ? <Field label="Find a tag" value={search} onChangeText={setSearch} editable={!locked} /> : null}
      <View accessibilityRole="radiogroup" accessibilityLabel="Rule tag"
        {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})} className="flex-row flex-wrap gap-2">
        {options.map((choice) => (
          <Pressable key={choice.id ?? 'none'} accessibilityRole="radio" accessibilityState={{ checked: selected === choice.id }} aria-checked={selected === choice.id}
            tabIndex={Platform.OS === 'web' ? (!locked && tabStop === choice.id ? 0 : -1) : undefined}
            disabled={locked} onPress={() => setSelected(choice.id)}
            className={`min-h-11 justify-center rounded-xl border px-3 py-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${selected === choice.id
              ? 'border-mint-600 bg-mint-50 dark:bg-mint-950'
              : 'border-ink-300 bg-white dark:border-ink-700 dark:bg-ink-900'}`}>
            <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">{choice.name}</Text>
          </Pressable>
        ))}
      </View>
      {!choices.length ? <Text className={bodyClass}>{tags.length ? 'No tags match your search.' : 'Create a tag in Tags first.'}</Text> : null}
      {!originalRule ? (
        <View className="flex-row items-center justify-between gap-3">
          <Text className="min-w-0 flex-1 text-sm font-medium text-ink-800 dark:text-ink-200">Flag matches for review</Text>
          <Switch accessibilityLabel="Flag matches for review" value={flagForReview} onValueChange={setFlagForReview}
            disabled={locked} trackColor={{ true: colors.accent }} />
        </View>
      ) : null}
      {save.error ? <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">{save.error.message}</Text> : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Cancel" variant="secondary" disabled={save.isPending} onPress={onClose} />
        {onOpenSettings ? <Button label="Edit rule settings" variant="secondary" disabled={locked} onPress={onOpenSettings} /> : null}
        <Button label={originalRule ? 'Save tag action' : 'Create rule'} loading={save.isPending}
          disabled={disabled || !valid} onPress={submit} />
      </View>
    </View>
  );
}

export function RuleHistoryPanel({ rule, disabled, onBusyChange, onClose, onApplied, onRefreshRule }: {
  rule: TransactionRuleRow; disabled: boolean; onBusyChange: (busy: boolean) => void;
  onClose: () => void; onApplied: (count: number) => void; onRefreshRule: () => void;
}) {
  const client = useClient();
  const profile = useQuery(profileQuery(client));
  const reportingDate = useReportingDate(profile.data?.timezone ?? 'UTC');
  const today = profile.data ? reportingDate : undefined;
  const [from, setFrom] = useState('');
  const [through, setThrough] = useState('');
  const [attempted, setAttempted] = useState(false);
  const reviewing = useRef(false);
  function finishRequest() {
    reviewing.current = false;
    onBusyChange(false);
  }
  const preview = useMutation({
    networkMode: 'always',
    meta: { shareChanges: false },
    mutationFn: (range: { from: string; through: string }) =>
      fetchTransactionRuleHistoryPreview(client, rule, { from: range.from || undefined, through: range.through || undefined }),
    onError: onRefreshRule,
    onSettled: finishRequest,
  });
  const apply = useMutation({
    networkMode: 'always',
    mutationFn: (reviewId: string) => applyTransactionRuleHistory(client, rule.id, reviewId),
    onSuccess: onApplied,
    onError: () => preview.reset(),
    onSettled: finishRequest,
  });
  const busy = preview.isPending || apply.isPending;
  const locked = busy || disabled;
  const fromInvalid = Boolean(from) && !isValidIsoDate(from);
  const throughInvalid = Boolean(through) && (!isValidIsoDate(through) || (Boolean(from) && through < from));
  const result = !disabled && preview.variables?.from === from && preview.variables.through === through ? preview.data : undefined;

  function changeDate(value: string, setDate: (date: string) => void) {
    if (locked || reviewing.current) return;
    setDate(value);
    preview.reset();
    apply.reset();
  }

  return (
    <View className={panelClass}>
      <View className="gap-3">
        <BillDateInput label="From (optional)" value={from} today={today} max={through} optional editable={!locked}
          onChange={(value) => changeDate(value, setFrom)} error={attempted && fromInvalid ? 'Enter a valid start date.' : undefined} />
        <BillDateInput label="Through (optional)" value={through} today={today} min={from} optional editable={!locked}
          onChange={(value) => changeDate(value, setThrough)} error={attempted && throughInvalid ? 'Enter a valid date on or after the start.' : undefined} />
      </View>
      {result ? (
        <>
          <Text accessibilityLiveRegion="polite" className="text-sm font-medium text-ink-900 dark:text-ink-100">
            {result.over_limit ? result.matched_transaction_count + ' transactions match. Shorten the date range to 250 or fewer.'
              : result.matched_transaction_count === 0 ? 'No transactions would change on ' + result.account_name + '.'
              : result.matched_transaction_count + (result.matched_transaction_count === 1 ? ' transaction on ' : ' transactions on ') + result.account_name}
          </Text>
          {result.samples.length ? <Text className={bodyClass}>Changes to the most recent matches</Text> : null}
          {result.samples.map((sample) => (
            <View key={sample.id} className="gap-1 rounded-xl border border-ink-200 bg-white p-3 dark:border-ink-700 dark:bg-ink-900">
              <View className="flex-row items-start justify-between gap-2">
                <Text className="min-w-0 flex-1 text-sm font-medium text-ink-900 dark:text-ink-100">{sample.description}</Text>
                <Money cents={sample.amount_cents} currency={sample.currency} size="sm" />
              </View>
              <Text className="text-xs leading-4 text-ink-600 dark:text-ink-400">
                {[formatFullDate(sample.date), sample.merchant_name, sample.category_name].filter(Boolean).join(' · ')}
              </Text>
              {sample.merchant_to_set ? <Text className={bodyClass}>Set merchant to {sample.merchant_to_set}</Text> : null}
              {sample.category_to_set ? <Text className={bodyClass}>Set category to {sample.category_to_set}</Text> : null}
              {sample.tag_to_add ? <Text className={bodyClass}>Add tag {sample.tag_to_add}</Text> : null}
              {sample.flag_for_review ? <Text className={bodyClass}>Flag for review</Text> : null}
            </View>
          ))}
        </>
      ) : null}
      {preview.error || apply.error ? (
        <Text accessibilityRole="alert" className="text-sm text-red-700 dark:text-red-300">
          {(preview.error ?? apply.error)?.message}
        </Text>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Close review" variant="secondary" disabled={busy} onPress={onClose} />
        <Button label={result ? 'Refresh preview' : 'Preview matches'} variant={result?.review_id ? 'secondary' : 'primary'}
          disabled={disabled || apply.isPending} loading={preview.isPending} onPress={() => {
            setAttempted(true);
            if (fromInvalid || throughInvalid || locked || reviewing.current) return;
            reviewing.current = true;
            onBusyChange(true);
            apply.reset();
            preview.mutate({ from, through });
          }} />
        {result?.review_id ? <Button label={'Apply to ' + result.matched_transaction_count + ' past ' +
          (result.matched_transaction_count === 1 ? 'transaction' : 'transactions')}
          disabled={disabled || preview.isPending} loading={apply.isPending} onPress={() => {
            if (locked || reviewing.current || !result.review_id) return;
            reviewing.current = true;
            onBusyChange(true);
            apply.mutate(result.review_id);
          }} /> : null}
      </View>
    </View>
  );
}
