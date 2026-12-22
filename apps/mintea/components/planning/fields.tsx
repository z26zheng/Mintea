import type { Ref } from 'react';
import { Platform, Text, View, type TextInput } from 'react-native';
import { isPlanningAmount, parseBudgetAmount } from '@mintea/core';

import { decimalKeyboardAmount } from '../../lib/formKeyboard';
import { Field, Money } from '../ui';

export function readPlanMoney(value: string, allowSigned = false): number | null {
  const trimmed = value.trim().replace(/^−/, '-');
  const signed = allowSigned && /^[-+]/.test(trimmed);
  const magnitude = signed ? trimmed.slice(1).trim() : trimmed;
  const cents = parseBudgetAmount(decimalKeyboardAmount(magnitude, Platform.OS) ?? '');
  if (cents === null || !isPlanningAmount(cents)) return null;
  return signed && trimmed.startsWith('-') ? -cents : cents;
}

export function MoneyField({
  label, value, onChange, signed = false, error, placeholder = '0.00', accessibilityLabel = label, autoFocus = false, editable = true,
  ref, onSubmitEditing, returnKeyType, stackOnPhone = false,
}: {
  label: string;
  value: string;
  onChange: (value: string) => void;
  signed?: boolean;
  stackOnPhone?: boolean;
  error?: string;
  placeholder?: string;
  accessibilityLabel?: string;
  autoFocus?: boolean;
  editable?: boolean;
  ref?: Ref<TextInput>;
  onSubmitEditing?: () => void;
  returnKeyType?: 'next' | 'done';
}) {
  return (
    <View className={stackOnPhone ? 'min-w-[118px] sm:flex-1' : 'min-w-[118px] flex-1'}>
      <Field
        ref={ref}
        label={label}
        accessibilityLabel={accessibilityLabel}
        value={value}
        onChangeText={onChange}
        keyboardType={signed ? 'numbers-and-punctuation' : 'decimal-pad'}
        error={error}
        placeholder={placeholder}
        maxLength={18}
        autoFocus={autoFocus}
        editable={editable}
        returnKeyType={returnKeyType}
        submitBehavior={onSubmitEditing ? 'submit' : undefined}
        onSubmitEditing={onSubmitEditing}
      />
    </View>
  );
}

export function PlanFigure({
  label, cents, currency = 'USD',
}: {
  label: string;
  cents: number;
  currency?: string;
}) {
  return (
    <View className="min-w-[104px] flex-1 gap-0.5">
      <Text className="text-xs font-medium text-ink-500 dark:text-ink-400">{label}</Text>
      <Money cents={cents} currency={currency} size="lg" />
    </View>
  );
}

export function PlanHeading({ title, detail }: { title: string; detail?: string }) {
  return (
    <View>
      <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">{title}</Text>
      {detail ? <Text className="mt-1 text-sm leading-5 text-ink-500 dark:text-ink-400">{detail}</Text> : null}
    </View>
  );
}
