import { useRef, useState } from 'react';
import { Keyboard, Platform, Text, View, type TextInput } from 'react-native';
import { enteredPaycheckIssue, formatBudgetAmount, formatFullDate, formatMoney, shiftForecastDate,
  type EnteredPaycheck, type EnteredPaycheckScope } from '@mintea/core';

import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { DateInput } from '../DateInput';
import { Button } from '../ui';
import { MoneyField, readPlanMoney } from './fields';

const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function ForecastPaycheckEntry({ value, scope, canEdit, showValue, pausedMessage, accountName, scenarioIncome, onChange }: {
  value: EnteredPaycheck | null;
  scope: EnteredPaycheckScope;
  canEdit: boolean;
  showValue: boolean;
  pausedMessage?: string;
  accountName?: string;
  scenarioIncome: boolean;
  onChange: (value: EnteredPaycheck | null) => void;
}) {
  const [draft, setDraft] = useState<{ amount: string; date: string } | null>(null);
  const [attempted, setAttempted] = useState(false);
  const focus = useInlineFocus<'trigger' | 'amount' | 'date'>();
  const amountInput = useRef<TextInput>(null);
  const dateInput = useRef<TextInput>(null);
  const tomorrow = shiftForecastDate(scope.today, 1);
  const candidate = draft ? { date: draft.date.trim(), amountCents: readPlanMoney(draft.amount) ?? 0 } : null;
  const issue = candidate ? enteredPaycheckIssue(candidate, scope) : null;

  function close() {
    if (canEdit) focus.request('trigger');
    setDraft(null);
  }

  function apply() {
    if (!canEdit || !candidate) return;
    setAttempted(true);
    if (issue) {
      focus.request(issue === 'amount' ? 'amount' : 'date');
      return;
    }
    if (Platform.OS !== 'web') Keyboard.dismiss();
    onChange(candidate);
    close();
  }

  if (!value && !canEdit) return null;
  if (!draft || !canEdit) return (
    <View className="gap-1">
      {value && showValue ? <Text accessibilityLiveRegion="polite" className={DETAIL}>
        Entered paycheck · {formatMoney(value.amountCents, { currency: scope.currency })} on {formatFullDate(value.date)}
      </Text> : null}
      {pausedMessage ? <Text className={DETAIL}>{pausedMessage}</Text> : null}
      <View className="flex-row flex-wrap gap-1">
        {canEdit ? <Button ref={focus.target('trigger')} label={value ? 'Edit paycheck' : 'Enter expected paycheck'} variant="ghost"
          onPress={() => {
            focus.request('amount');
            setAttempted(false);
            setDraft({ amount: value ? formatBudgetAmount(value.amountCents) : '', date: value?.date ?? '' });
          }} /> : null}
        {value ? <Button label="Remove entered paycheck" variant="ghost" onPress={() => { onChange(null); close(); }} /> : null}
      </View>
    </View>
  );

  return (
    <View className="gap-3 rounded-xl border border-ink-200 p-3 dark:border-ink-700" {...inlineEscape(close)}>
      <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Expected paycheck</Text>
      <Text className={DETAIL}>
        Add one future deposit for {accountName ?? `all ${scope.currency} cash accounts`} in this preview. Leave out pay already included in starting cash. This entry clears on the deposit date.
      </Text>
      {scenarioIncome ? <Text className={DETAIL}>Check that the monthly scenario’s income adjustment describes different income.</Text> : null}
      <View className="gap-3 sm:flex-row">
        <MoneyField stackOnPhone ref={focus.target('amount', amountInput)} label={`Paycheck amount (${scope.currency})`} value={draft.amount}
          returnKeyType="next" onSubmitEditing={() => dateInput.current?.focus()}
          onChange={(amount) => setDraft((current) => current && { ...current, amount })}
          error={attempted && issue === 'amount' ? 'Enter a paycheck amount above zero with up to two decimal places.' : undefined} />
        <View className="min-w-[194px] sm:flex-1">
          <DateInput ref={focus.target('date', dateInput)} label="Expected deposit date" value={draft.date} today={scope.today}
            min={tomorrow} max={scope.end} onChange={(date) => setDraft((current) => current && { ...current, date })}
            returnKeyType="done" submitBehavior="submit" onSubmitEditing={apply}
            error={!attempted ? undefined : issue === 'posted' ? 'A similar deposit posted near this date. Check your recent activity.'
              : issue === 'date' ? `Choose a date from ${formatFullDate(tomorrow)} through ${formatFullDate(scope.end)}.` : undefined} />
        </View>
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button label="Use in forecast" onPress={apply} />
        <Button label="Cancel" variant="ghost" onPress={close} />
      </View>
    </View>
  );
}
