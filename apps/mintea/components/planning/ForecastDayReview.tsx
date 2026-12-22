import { useRef, useState } from 'react';
import { Keyboard, Platform, Text, View, type TextInput } from 'react-native';
import { formatBudgetAmount, formatFullDate, formatMoney, formatShortDate, parseBudgetAmount,
  summarizeForecastShortfall, type ForecastCushion, type ForecastDay } from '@mintea/core';

import { decimalFormAmount } from '../../lib/formKeyboard';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { Button, ErrorNotice, Field, Money } from '../ui';

const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const TITLE = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

export type ForecastEvidenceActions = {
  openBill: (date: string) => void;
  openPaycheck: (id: string) => void;
  openScenario: () => void;
  openDebt: () => void;
};

function CashLine({ label, cents, currency }: { label: string; cents: number; currency: string }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
      <Text className={`min-w-[108px] flex-1 ${DETAIL}`}>{label}</Text>
      <Money cents={cents} currency={currency} size="sm" />
    </View>
  );
}

export function ForecastDayReview({ day, currency, baseline, comparison, actions, initialPaycheckId }: {
  day: ForecastDay; currency: string; baseline?: ForecastDay; comparison?: string; actions: ForecastEvidenceActions;
  initialPaycheckId?: string;
}) {
  const [paycheck, setPaycheck] = useState<string | null>(initialPaycheckId ?? null);
  return (
    <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
      <CashLine label="Opening cash" cents={day.openingCents} currency={currency} />
      {day.events.map((event) => (
        <View key={event.id} className="gap-1">
          <CashLine label={`${event.name} · ${{
            paycheck: event.paycheckSource === 'entered' ? 'entered for this forecast' : 'estimated paycheck',
            'tracked-bill': 'tracked bill', 'estimated-bill': 'estimated bill',
            'debt-extra': 'planned extra payment', 'cash-cushion': 'one-time preview',
          }[event.kind]}`} cents={event.amountCents} currency={currency} />
          {event.kind === 'tracked-bill' || event.kind === 'estimated-bill' ? (
            <Button label={`Review ${event.name} in Bills`} variant="ghost" className="self-start"
              onPress={() => actions.openBill(event.date)} />
          ) : event.kind === 'debt-extra' ? (
            <Button label="Review debt plan" variant="ghost" className="self-start" onPress={actions.openDebt} />
          ) : event.paycheckEvidence?.length ? (
            <>
              <Button label={paycheck === event.id ? 'Hide observed deposits' : 'Show observed deposits'} variant="ghost"
                className="self-start" onPress={() => setPaycheck(paycheck === event.id ? null : event.id)} />
              {paycheck === event.id ? event.paycheckEvidence.map((deposit) => (
                <Button key={deposit.id}
                  label={`${formatFullDate(deposit.date)} · ${formatMoney(deposit.amountCents, { currency })}`}
                  variant="secondary" className="self-start" onPress={() => actions.openPaycheck(deposit.id)} />
              )) : null}
            </>
          ) : null}
        </View>
      ))}
      {day.everydayCents > 0 ? <CashLine label="Estimated everyday spending" cents={-day.everydayCents} currency={currency} /> : null}
      {day.scenarioCents !== 0 ? (
        <>
          <CashLine label="Monthly scenario adjustment" cents={day.scenarioCents} currency={currency} />
          <Button label="Review monthly scenario" variant="ghost" className="self-start" onPress={actions.openScenario} />
        </>
      ) : null}
      <View className="border-t border-ink-200 pt-2 dark:border-ink-700">
        <CashLine label="Closing cash" cents={day.balanceCents} currency={currency} />
      </View>
      {baseline && comparison ? <CashLine label={`Without ${comparison}`} cents={baseline.balanceCents} currency={currency} /> : null}
    </View>
  );
}

type Forecast = Parameters<typeof summarizeForecastShortfall>[0];
const cushionRangeError = 'This amount exceeds the supported forecast balance. Enter a smaller amount.';

export function ForecastShortfallReview({ result, beforeCushion, cushion, cushionApplied, onCushion, currency, limitations = [], scheduledOnly = false, actions }: {
  result: Forecast | null | undefined;
  beforeCushion: Forecast | null | undefined;
  cushion: ForecastCushion | null;
  cushionApplied: boolean;
  onCushion: (value: ForecastCushion | null) => boolean;
  currency: string;
  limitations?: readonly string[];
  scheduledOnly?: boolean;
  actions: ForecastEvidenceActions;
}) {
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<{ date: string; amount: string; error?: string } | null>(null);
  const focus = useInlineFocus<'amount' | 'cushion' | 'details'>();
  const amountInput = useRef<TextInput>(null);
  if (!result || !beforeCushion) return null;
  const partial = limitations.length > 0;
  const gap = summarizeForecastShortfall(result);
  const originalGap = summarizeForecastShortfall(beforeCushion);
  const suggested = originalGap ? { date: originalGap.date, amountCents: originalGap.cushionCents } : null;
  const activeCushion = cushionApplied ? cushion : null;
  const cushionDay = activeCushion ? result.days.find(({ date }) => date === activeCushion.date) : undefined;
  const focusDay = result.firstShortfall ?? cushionDay ?? result.lowest;
  const originalDay = activeCushion ? beforeCushion.days.find(({ date }) => date === focusDay.date) : undefined;

  function edit(value: ForecastCushion, error?: string) {
    focus.request('amount');
    setDraft({ date: value.date, amount: formatBudgetAmount(value.amountCents), error });
  }

  function finish(value: ForecastCushion | null) {
    if (Platform.OS !== 'web') Keyboard.dismiss();
    focus.request(value || suggested ? 'cushion' : 'details');
    setDraft(null);
  }

  function apply() {
    if (!draft) return;
    const amount = draft.amount.trim();
    const cents = /^[\d,.]+$/.test(amount) ? parseBudgetAmount(decimalFormAmount(amount) ?? '') : null;
    const value = cents && { date: draft.date, amountCents: cents };
    const error = !value ? 'Enter an amount above zero with up to two decimal places.'
      : onCushion(value) ? undefined : cushionRangeError;
    if (error || !value) {
      focus.request('amount');
      setDraft({ ...draft, error });
    } else finish(value);
  }

  return (
    <View className={`gap-2 rounded-2xl p-3.5 ${gap ? 'bg-red-50 dark:bg-red-950/40' : partial ? 'bg-amber-50 dark:bg-amber-950/40' : 'bg-ink-50 dark:bg-ink-800'}`}>
      <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1">
        <Text accessibilityRole="header" aria-level={3} className={TITLE}>
          {gap ? `Possible ${scheduledOnly ? 'scheduled cash ' : ''}shortfall of ${formatMoney(gap.firstGapCents, { currency })} on ${formatShortDate(gap.date)}`
            : partial ? 'Partial cash forecast'
              : scheduledOnly ? 'Scheduled balances'
                : activeCushion && originalGap ? 'The cushion covers the projected shortfalls'
                  : 'Projected closing cash stays at or above zero'}
        </Text>
        {gap ? (
          <Text className={DETAIL}>{gap.recoveryDate
            ? `Cash first returns to zero or above on ${formatShortDate(gap.recoveryDate)}.`
            : 'Cash stays below zero through the end of this forecast.'}</Text>
        ) : null}
        {result.openingOverdraftCents > 0 ? <Text className={DETAIL}>
          Starting cash is {formatMoney(result.openingOverdraftCents, { currency })} below zero before today’s expected activity.
        </Text> : null}
        <View className="flex-row flex-wrap items-baseline justify-between gap-x-2 gap-y-1">
          <Text className={DETAIL}>{scheduledOnly ? 'Lowest scheduled balance' : 'Lowest balance'} · {formatShortDate(result.lowest.date)}</Text>
          <Money cents={result.lowest.balanceCents} currency={currency} size="lg"
            colorize={result.lowest.balanceCents < 0 ? 'both' : undefined} />
        </View>
        {partial ? <Text className={DETAIL}>{gap ? 'Partial forecast. ' : ''}{limitations[0]}</Text> : null}
        {expanded ? limitations.slice(1).map((reason) => <Text key={reason} className={DETAIL}>{reason}</Text>) : null}
        {activeCushion ? (
          <>
            <Text className={DETAIL}>
              Previewing {formatMoney(activeCushion.amountCents, { currency })} added on {formatFullDate(activeCushion.date)}.
              {originalGap ? ` First possible shortfall without it was ${formatMoney(originalGap.firstGapCents, { currency })} on ${formatShortDate(originalGap.date)}.` : ''}
            </Text>
            <CashLine label={`Lowest without cushion · ${formatShortDate(beforeCushion.lowest.date)}`}
              cents={beforeCushion.lowest.balanceCents} currency={currency} />
          </>
        ) : null}
        {cushion && !activeCushion ? <ErrorNotice message="The cash cushion exceeds the supported forecast balance. Edit its amount to preview it again." /> : null}
      </View>
      <View className="flex-row flex-wrap gap-2">
        <Button ref={focus.target('details')} label={expanded ? 'Hide balance details' : limitations.length > 1 ? `Review balance and ${limitations.length} issues`
          : `Review ${formatShortDate(focusDay.date)} balance`} variant="secondary"
          onPress={() => setExpanded((open) => !open)} />
        {!draft && cushion ? (
          <>
            <Button ref={focus.target('cushion')} label="Edit cash cushion" variant="ghost" onPress={() => edit(cushion)} />
            <Button label="Remove cash cushion" variant="ghost" onPress={() => { onCushion(null); finish(null); }} />
          </>
        ) : !draft && suggested ? (
          <>
            <Button label={`Try ${formatMoney(suggested.amountCents, { currency })} cash cushion`} variant="ghost"
              onPress={() => {
                if (onCushion(suggested)) focus.request('cushion');
                else edit(suggested, cushionRangeError);
              }} />
            <Button ref={focus.target('cushion')} label="Enter custom cushion" variant="ghost" onPress={() => edit(suggested)} />
          </>
        ) : null}
      </View>
      {draft ? (
        <View className="gap-2 rounded-xl border border-ink-200 p-3 dark:border-ink-700" {...inlineEscape(() => finish(cushion))}>
          <Text className={DETAIL}>Preview a one-time deposit on {formatFullDate(draft.date)}. It stays in this session.</Text>
          <Field ref={focus.target('amount', amountInput)} label={`Cash cushion amount (${currency})`} value={draft.amount}
            onChangeText={(amount) => setDraft({ ...draft, amount, error: undefined })} error={draft.error}
            keyboardType="decimal-pad" maxLength={22} returnKeyType="done" submitBehavior="submit" onSubmitEditing={apply} />
          <View className="flex-row flex-wrap gap-2">
            <Button label="Apply cushion" onPress={apply} />
            <Button label="Cancel" variant="ghost" onPress={() => finish(cushion)} />
          </View>
        </View>
      ) : null}
      {expanded ? <ForecastDayReview key={focusDay.date} day={focusDay} currency={currency}
        baseline={originalDay} comparison="cash cushion" actions={actions} /> : null}
    </View>
  );
}
