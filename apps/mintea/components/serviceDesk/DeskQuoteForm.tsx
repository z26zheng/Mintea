import { useState } from 'react';
import { Platform, Pressable, Text, View, useWindowDimensions } from 'react-native';
import { addBillDays, isValidIsoDate, type AssistedBillQuote } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { AssistedBillOffer } from '../AssistedBillHistory';
import { BillDateInput } from '../BillDateInput';
import { Button, DecorativeIcon, ErrorNotice, Field } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500';

export function DeskCheck({ label, checked, onChange, disabled }: {
  label: string; checked: boolean; onChange: (checked: boolean) => void; disabled?: boolean;
}) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityRole="checkbox" aria-checked={checked} accessibilityState={{ checked, disabled: Boolean(disabled) }}
      disabled={disabled} className={`min-h-11 flex-row items-center gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-800 ${focus}`}
      onPress={() => onChange(!checked)}>
      <DecorativeIcon name={checked ? 'checkbox' : 'square-outline'} size={20} color={colors.accent} />
      <Text className="min-w-0 flex-1 text-sm text-ink-900 dark:text-ink-100">{label}</Text>
    </Pressable>
  );
}

export function DeskChoice<Value extends string>({ label, value, options, onChange, disabled }: {
  label: string;
  value: Value | '';
  options: readonly { value: Value; label: string }[];
  onChange: (value: Value) => void;
  disabled?: boolean;
}) {
  return (
    <View className="gap-1.5">
      <Text className={detail}>{label}</Text>
      <View className="flex-row flex-wrap gap-2" accessibilityRole="radiogroup" accessibilityLabel={label}
        {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
        {options.map((option, index) => {
          const checked = value === option.value;
          return (
            <Pressable key={option.value} accessibilityRole="radio" aria-checked={checked} disabled={disabled}
              tabIndex={Platform.OS === 'web' ? (!disabled && (checked || (!value && index === 0)) ? 0 : -1) : undefined}
              accessibilityState={{ checked, disabled: Boolean(disabled) }} onPress={() => onChange(option.value)}
              className={`min-h-11 max-w-full justify-center rounded-xl border px-3 py-2 ${focus} ${checked
                ? 'border-mint-500 bg-mint-50 dark:border-mint-600 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-800'}`}>
              <Text className="min-w-0 text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]">{option.label}</Text>
            </Pressable>
          );
        })}
      </View>
    </View>
  );
}

type QuoteInput = {
  monthly: string; intro: string; introMonths: string; setup: string; exit: string; commitment: string; expiry: string;
  renewal: AssistedBillQuote['renewal'] | ''; service: AssistedBillQuote['service'] | '';
};

const blank: QuoteInput = { monthly: '', intro: '', introMonths: '', setup: '', exit: '', commitment: '', expiry: '', renewal: '', service: '' };

function readCents(text: string) {
  const input = text.trim().replace(',', '.');
  if (!/^\d{1,7}(\.\d{1,2})?$/.test(input)) return null;
  const [units, cents = ''] = input.split('.');
  return Number(units) * 100 + Number(cents.padEnd(2, '0'));
}

function readMonths(value: string) {
  return /^\d{1,2}$/.test(value.trim()) && Number(value) <= 36 ? Number(value) : null;
}

export function readDeskQuote(draft: QuoteInput, today: string): Omit<AssistedBillQuote, 'type'> | null {
  const monthly = readCents(draft.monthly);
  const setup = readCents(draft.setup);
  const exit = readCents(draft.exit);
  const commitment = readMonths(draft.commitment);
  const introMonths = draft.introMonths.trim() ? readMonths(draft.introMonths) : 0;
  const intro = draft.intro.trim() ? readCents(draft.intro) : null;
  if (monthly === null || setup === null || exit === null || commitment === null || introMonths === null ||
      !isValidIsoDate(draft.expiry) || draft.expiry < today || draft.expiry > addBillDays(today, 90) ||
      !draft.renewal || !draft.service) return null;
  if ((introMonths === 0 && draft.intro.trim()) || (introMonths > 0 && (intro === null || intro >= monthly)) ||
      (commitment === 0 && exit !== 0) ||
      (draft.renewal === 'ends' && (commitment === 0 || introMonths > commitment))) return null;
  return {
    monthly_cents: monthly, intro_cents: intro, intro_months: introMonths, setup_cents: setup, exit_cents: exit,
    commitment_months: commitment, expires_on: draft.expiry, renewal: draft.renewal, service: draft.service, verified_terms: true,
  };
}

export function DeskQuoteForm({ currency, today, busy, publish, onReview }: {
  currency: string; today: string; busy: boolean; publish: (quote: Omit<AssistedBillQuote, 'type'>) => void; onReview: (reviewing: boolean) => void;
}) {
  const [draft, setDraft] = useState(blank);
  const [review, setReview] = useState<Omit<AssistedBillQuote, 'type'> | null>(null);
  const [checked, setChecked] = useState(false);
  const [attempted, setAttempted] = useState(false);
  const { width, fontScale } = useWindowDimensions();
  const pairedFields = width >= 640 && fontScale <= 1.2;
  const quote = readDeskQuote(draft, today);
  const put = <Key extends keyof QuoteInput>(key: Key, value: QuoteInput[Key]) => setDraft((current) => ({ ...current, [key]: value }));

  if (review) return (
    <>
      <AssistedBillOffer quote={{ type: 'quote', ...review }} currency={currency} baseline={null} today={today} />
      <DeskCheck checked={checked} disabled={busy} onChange={setChecked}
        label="I verified the written provider terms, including all required fees and taxes. These fields cover all material conditions of this offer." />
      <View className="flex-row flex-wrap gap-2">
        <Button label="Edit terms" variant="secondary" disabled={busy} onPress={() => { setReview(null); setChecked(false); onReview(false); }} />
        <Button label="Publish verified offer" loading={busy} disabled={!checked || !quote} onPress={() => { if (checked && quote) publish(review); }} />
      </View>
    </>
  );

  return (
    <>
      <Text className={detail}>Enter a verified fixed monthly price in {currency}. Include taxes and required fees. Enter 0 for charges and commitments that do not apply.</Text>
      <Field label="Ongoing monthly charge" inputMode="decimal" value={draft.monthly} onChangeText={(value) => put('monthly', value)} maxLength={16} />
      <View className={`gap-2 ${pairedFields ? 'flex-row' : ''}`}>
        <Field className={pairedFields ? 'min-w-0 flex-1' : ''} label="Introductory monthly charge" inputMode="decimal" value={draft.intro} maxLength={16}
          onChangeText={(value) => put('intro', value)} />
        <Field className={pairedFields ? 'min-w-0 flex-1' : ''} label="Introductory months" inputMode="numeric" value={draft.introMonths} maxLength={4}
          onChangeText={(value) => put('introMonths', value)} />
      </View>
      <Text className={detail}>Leave the introductory fields blank for a standard rate.</Text>
      <View className={`gap-2 ${pairedFields ? 'flex-row' : ''}`}>
        <Field className={pairedFields ? 'min-w-0 flex-1' : ''} label="Combined one-time charges" inputMode="decimal" value={draft.setup} maxLength={16}
          onChangeText={(value) => put('setup', value)} />
        <Field className={pairedFields ? 'min-w-0 flex-1' : ''} label="Maximum early exit fee" inputMode="decimal" value={draft.exit} maxLength={16}
          onChangeText={(value) => put('exit', value)} />
      </View>
      <Field label="Commitment in months" inputMode="numeric" value={draft.commitment} maxLength={4}
        onChangeText={(value) => put('commitment', value)} />
      <BillDateInput label="Offer deadline (UTC)" today={today} min={today} max={addBillDays(today, 90)} value={draft.expiry}
        onChange={(value) => put('expiry', value)} editable />
      <DeskChoice label="At the end of the term" value={draft.renewal} onChange={(value) => put('renewal', value)}
        options={[{ value: 'month_to_month', label: 'Renews monthly' }, { value: 'ends', label: 'Service ends' }]} />
      <DeskChoice label="Change in service" value={draft.service} onChange={(value) => put('service', value)}
        options={[{ value: 'same', label: 'Same service' }, { value: 'reduced', label: 'Reduced service' }, { value: 'bundle', label: 'Bundled service' }]} />
      {attempted && !quote ? <ErrorNotice message="Enter complete provider-confirmed amounts and dates. Introductory pricing must be lower than the ongoing price. Use an exit fee only for a commitment." /> : null}
      <Button label="Review offer" className="self-start" onPress={() => {
        setAttempted(true);
        if (quote) { setReview(quote); onReview(true); }
      }} />
    </>
  );
}
