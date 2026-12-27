import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import { compareForecastPurchase, forecastDaysBetween, formatBudgetAmount, formatFullDate, formatMoney, formatShortDate,
  type ForecastBillOccurrence, type ForecastDay } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { DateInput } from '../DateInput';
import { Button, DecorativeIcon, ErrorNotice, IconButton, Money } from '../ui';
import { ForecastDayReview, type ForecastEvidenceActions } from './ForecastDayReview';
import { MoneyField, readPlanMoney } from './fields';
import type { BudgetPurchaseTransfer } from './useBudgetPurchase';

type Draft = { scope: string; amount: string; date: string; minimum: string; checked: boolean };
type Comparison = NonNullable<ReturnType<typeof compareForecastPurchase>>;
export type RevealBudgetPurchase = (title: Text, current: () => boolean) => void;
const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

function PurchaseTimeline({ days, comparison, currency, actions }: {
  days: readonly ForecastDay[];
  comparison: Comparison;
  currency: string;
  actions: ForecastEvidenceActions;
}) {
  const { below } = comparison.after;
  const [selected, setSelected] = useState<string | null>(null);
  const focus = useInlineFocus<'review' | 'date'>();
  const index = below.findIndex(({ date }) => date === selected);
  const point = below[index];
  const day = point && days.find(({ date }) => date === point.date);
  const missed = new Set(below.map(({ date }) => date));
  const before = comparison.before.below.length;
  function review(position: number) {
    const next = below[position];
    focus.request(next ? 'date' : 'review');
    setSelected(next?.date ?? null);
  }

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
        <Text className={`text-sm font-semibold ${below.length ? 'text-negative dark:text-red-300' : 'text-mint-700 dark:text-mint-300'}`}>
          {below.length ? `${below.length} of ${days.length} days below minimum` : `All ${days.length} days meet your minimum`}
        </Text>
        {below.length ? <Text className="text-xs text-ink-600 dark:text-ink-300">{before} without purchase</Text> : null}
      </View>
      <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="gap-1">
        <View className="h-5 flex-row items-center">
          {days.map(({ date }) => (
            <View key={date} className="min-w-0 flex-1" style={{ paddingHorizontal: days.length > 60 ? 0 : days.length > 30 ? 0.5 : 1 }}>
              <View className={point?.date === date ? 'h-5 rounded-sm bg-ink-900 dark:bg-white'
                : missed.has(date) ? 'h-4 rounded-sm bg-red-600 dark:bg-red-400' : 'h-2 rounded-sm bg-mint-600 dark:bg-mint-400'} />
            </View>
          ))}
        </View>
        <View className="flex-row justify-between gap-2">
          <Text className="text-xs text-ink-600 dark:text-ink-300">{formatShortDate(days[0]!.date)}</Text>
          <Text className="text-xs text-ink-600 dark:text-ink-300">{formatShortDate(days.at(-1)!.date)}</Text>
        </View>
      </View>
      {below.length ? (
        <View className="gap-2" {...(point ? inlineEscape(() => review(-1)) : {})}>
          <Button ref={focus.target('review')} label={point ? 'Hide shortfall details' : 'Review days below minimum'}
            variant="secondary" className="self-start" onPress={() => review(point ? -1 : 0)} />
          {point && day ? (
            <View className="gap-2 rounded-xl bg-white p-3 dark:bg-ink-900">
              <View className="flex-row flex-wrap items-center justify-between gap-2">
                <View className="min-w-[125px] flex-1">
                  <Text ref={focus.target('date')} tabIndex={-1} accessibilityRole="header" aria-level={4} className={heading}>
                    {formatFullDate(day.date)}
                  </Text>
                  <Text className={detail}>Day {index + 1} of {below.length} below minimum</Text>
                </View>
                {below.length > 1 ? (
                  <View className="flex-row gap-1">
                    <IconButton label="Previous day below minimum" name="chevron-back" disabled={index === 0} onPress={() => review(index - 1)} />
                    <IconButton label="Next day below minimum" name="chevron-forward" disabled={index === below.length - 1} onPress={() => review(index + 1)} />
                  </View>
                ) : null}
              </View>
              <Text className="text-lg font-semibold tabular-nums text-negative dark:text-red-300 web:[overflow-wrap:anywhere]">
                {formatMoney(-point.marginCents, { currency })} below minimum
              </Text>
              <Text className={detail}>{day.date < comparison.purchaseDay.date ? 'This falls before the purchase.'
                : `Closing cash with purchase ${formatMoney(point.balanceCents, { currency })}.`}</Text>
              <Text className={heading}>Original forecast</Text>
              <ForecastDayReview key={day.date} day={day} currency={currency} actions={actions} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}

function FloorSummary({ label, summary, currency }: { label: string; summary: Comparison['before']; currency: string }) {
  const { lowest, firstBelow } = summary;
  return (
    <View className="min-w-0 sm:flex-1 gap-2 rounded-xl bg-white p-3 dark:bg-ink-900">
      <Text accessibilityRole="header" aria-level={4} className={heading}>{label}</Text>
      <View className="gap-0.5">
        <Text className={detail}>Lowest closing cash · {formatFullDate(lowest.date)}</Text>
        <Money cents={lowest.balanceCents} currency={currency} size="lg" />
        <Text className={lowest.marginCents < 0 ? 'text-sm text-negative dark:text-red-300' : 'text-sm text-mint-700 dark:text-mint-300'}>{lowest.marginCents === 0 ? 'At your minimum'
          : `${formatMoney(Math.abs(lowest.marginCents), { currency })} ${lowest.marginCents < 0 ? 'below' : 'above'} your minimum`}</Text>
      </View>
      <View className="gap-0.5 border-t border-ink-100 pt-2 dark:border-ink-800">
        <Text className={detail}>{firstBelow ? `First below minimum · ${formatFullDate(firstBelow.date)}`
          : 'No modeled day below minimum'}</Text>
        {firstBelow ? <Text className={heading}>
          {formatMoney(firstBelow.balanceCents, { currency })} closing cash · {formatMoney(-firstBelow.marginCents, { currency })} short
        </Text> : null}
      </View>
    </View>
  );
}

export function ForecastPurchaseCheck({
  scope, days, today, through, currency, unavailable, assumptions, scheduledOnly = false,
  spendingHistory, actions, onEnterCash, excludedBill, budgetPurchase, onRevealBudgetPurchase,
}: {
  scope: string | undefined;
  days: readonly ForecastDay[] | undefined;
  today: string;
  through: string;
  currency: string;
  unavailable?: string;
  assumptions: string;
  scheduledOnly?: boolean;
  spendingHistory?: { window: string; onUseScheduledCash: () => void };
  actions: ForecastEvidenceActions;
  onEnterCash?: () => void;
  excludedBill?: { name: string; billOccurrence: ForecastBillOccurrence } | undefined;
  budgetPurchase?: BudgetPurchaseTransfer | null;
  onRevealBudgetPurchase?: RevealBudgetPurchase;
}) {
  const { colors } = useTheme();
  const focus = useInlineFocus<'toggle' | 'amount' | 'minimum' | 'date' | 'result' | 'unavailable'>();
  const amountInput = useRef<TextInput>(null);
  const minimumInput = useRef<TextInput>(null);
  const dateInput = useRef<TextInput>(null);
  const [expanded, setExpanded] = useState(false);
  const [draft, setDraft] = useState<Draft | null>(null);
  const [showDay, setShowDay] = useState(false);
  const [scheduledCashFocus, setScheduledCashFocus] = useState<{ origin: Element | null } | null>(null);
  const purchaseRequest = budgetPurchase?.request;
  const openedPurchase = useRef<object>(null);
  const revealedPurchase = useRef<object>(null);
  const purchaseTitle = useRef<Text>(null);
  useLayoutEffect(() => {
    if (!purchaseRequest || openedPurchase.current === purchaseRequest) return;
    openedPurchase.current = purchaseRequest;
    setExpanded(true);
  }, [purchaseRequest]);
  useLayoutEffect(() => {
    if (!expanded || !purchaseRequest || !onRevealBudgetPurchase || revealedPurchase.current === purchaseRequest) return;
    let current = true;
    const frame = requestAnimationFrame(() => {
      const title = purchaseTitle.current;
      if (!title) return;
      revealedPurchase.current = purchaseRequest;
      onRevealBudgetPurchase(title, () => current);
    });
    return () => { current = false; cancelAnimationFrame(frame); };
  }, [expanded, purchaseRequest, onRevealBudgetPurchase]);
  useEffect(() => {
    if (!scope) return;
    setDraft((saved) => saved && saved.scope !== scope ? null : saved);
    setShowDay(false);
  }, [scope]);
  const current = scope && draft?.scope === scope ? draft : null;
  const form = current ?? (scope ? { scope, amount: '', date: today, minimum: '0.00', checked: false } : null);
  const scheduledCashTarget = expanded && form && days ? 'amount' : expanded && unavailable ? 'unavailable' : 'toggle';
  useLayoutEffect(() => {
    if (!scheduledCashFocus || spendingHistory) return;
    focus.request(scheduledCashTarget, scheduledCashFocus.origin);
    setScheduledCashFocus(null);
  }, [focus, scheduledCashFocus, scheduledCashTarget, spendingHistory]);
  const amountCents = form ? readPlanMoney(form.amount) : null;
  const minimumCents = form ? readPlanMoney(form.minimum, true) : null;
  const date = form?.date.trim() ?? '';
  const dateInForecast = days?.some((day) => day.date === date) ?? false;
  const amountValid = amountCents !== null && amountCents > 0;
  const purchase = amountValid && minimumCents !== null && dateInForecast ? { date, amountCents, minimumCents } : null;
  const result = form?.checked && days && purchase ? compareForecastPurchase(days, purchase) : null;
  const firstDate = result?.after.firstBelow?.date;
  const originalFirstDate = result?.before.firstBelow?.date;
  const daysEarlier = firstDate && originalFirstDate ? forecastDaysBetween(firstDate, originalFirstDate) : 0;

  function change(field: 'amount' | 'date' | 'minimum', value: string) {
    if (!form || !days) return;
    setDraft({ ...form, [field]: value, checked: false });
    setShowDay(false);
  }

  function check() {
    if (!form || !days) return;
    if (!amountValid) focus.request('amount');
    else if (minimumCents === null) focus.request('minimum');
    else if (!dateInForecast) focus.request('date');
    else {
      if (Platform.OS !== 'web') Keyboard.dismiss();
      focus.request('result');
    }
    setDraft({ ...form, checked: true });
    setShowDay(false);
  }

  function reset() {
    focus.request(form && days ? 'amount' : 'toggle');
    setDraft(null);
    setShowDay(false);
  }

  function useBudgetAmount() {
    if (!form || !days || budgetPurchase?.status !== 'ready' || budgetPurchase.currency !== currency) return;
    const amount = budgetPurchase.take(currency);
    if (amount === null) return;
    focus.request('amount');
    setDraft({ ...form, amount: formatBudgetAmount(amount), checked: false });
    setShowDay(false);
  }

  function tryAlternative(edit: { amount: string } | { date: string }) {
    if (!form || !result) return;
    focus.request('result');
    setDraft({ ...form, ...edit, checked: true });
    setShowDay(false);
  }

  const room = result?.roomOnDateCents;
  const later = result?.firstLaterDate;
  const paycheckOnPurchaseDay = result?.purchaseDay.events.some((event) => event.kind === 'paycheck');
  const paycheckOnLaterDay = later && days?.some((day) => day.date === later && day.events.some((event) => event.kind === 'paycheck'));
  const shortfall = result?.after.firstBelow;
  const belowWithoutPurchase = result?.before.firstBelow;
  const budgetWaitsForForecast = budgetPurchase?.status === 'ready' && budgetPurchase.currency === currency;
  const unavailableStatus = unavailable ? (
    <Text ref={focus.target('unavailable')} tabIndex={-1} className={detail}
      accessibilityLiveRegion="polite" aria-live="polite">{unavailable}</Text>
  ) : null;

  return (
    <View className="gap-2 rounded-xl border border-ink-200 px-3 py-1 dark:border-ink-800">
      <Pressable ref={focus.target('toggle')} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => setExpanded((open) => !open)}
        className="min-h-11 flex-row items-center justify-between gap-2 rounded-lg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
        <View className="min-w-0 flex-1 flex-row items-center gap-2">
          <DecorativeIcon name="calculator-outline" size={16} color={colors.accent} />
          <Text className={heading}>Test a purchase</Text>
        </View>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} />
      </Pressable>
      {spendingHistory ? (
        <View className="mb-2 items-start gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
          <Text accessibilityLiveRegion="polite" aria-live="polite" className={detail}>
            Everyday spending is excluded because there’s too little recorded activity in the selected cash accounts from {spendingHistory.window}.
          </Text>
          <Button label="Use scheduled cash only" variant="secondary" className="self-start max-w-full" onPress={() => {
            setScheduledCashFocus({ origin: focus.captureOrigin() });
            spendingHistory.onUseScheduledCash();
          }} />
        </View>
      ) : null}
      {expanded ? (
        <View className="gap-3 pb-3" {...inlineEscape(() => { focus.request('toggle'); setExpanded(false); })}>
          {budgetPurchase ? (
            <View className="gap-2 rounded-xl bg-mint-50 p-3 dark:bg-mint-950" accessibilityLiveRegion="polite" aria-live="polite">
              <Text ref={purchaseTitle} accessibilityRole="header" aria-level={3} tabIndex={-1} className={heading}>Budget purchase</Text>
              {budgetPurchase.status === 'unavailable' ? (
                <Text className={detail}>Couldn’t verify the purchase. Open Budget to check it again.</Text>
              ) : budgetPurchase.status === 'checking' ? (
                <Text className={detail}>Checking your Budget purchase…</Text>
              ) : budgetPurchase.currency !== currency ? (
                <Text className={detail}>Choose a {budgetPurchase.currency} cash account or forecast to use the Budget purchase.</Text>
              ) : form && days ? (
                <Button label={`${current?.amount ? 'Replace amount with' : 'Use'} ${formatMoney(budgetPurchase.amountCents, { currency })} from Budget`}
                  variant="secondary" className="self-start max-w-full" onPress={useBudgetAmount} />
              ) : unavailableStatus}
              <Button label="Dismiss Budget purchase" variant="ghost" className="self-start" onPress={budgetPurchase.dismiss} />
            </View>
          ) : null}
          {form && days ? (
            <>
              <Text className={detail}>Try a cost you haven’t already counted in your balance, bills or spending. This preview won’t change your forecast.</Text>
              <View className="gap-3 sm:flex-row">
                <MoneyField stackOnPhone ref={focus.target('amount', amountInput)}
                  label={`Purchase amount (${currency})`} value={form.amount} onChange={(value) => change('amount', value)}
                  returnKeyType="next" onSubmitEditing={() => minimumInput.current?.focus()}
                  error={form.checked && !amountValid ? 'Enter a purchase amount above zero with up to two decimal places.' : undefined} />
                <MoneyField stackOnPhone ref={focus.target('minimum', minimumInput)}
                  label={`Minimum closing cash (${currency})`} value={form.minimum} onChange={(value) => change('minimum', value)} signed
                  returnKeyType="next" onSubmitEditing={() => dateInput.current?.focus()}
                  error={form.checked && minimumCents === null ? 'Enter a minimum balance with up to two decimal places.' : undefined} />
              </View>
              <DateInput ref={focus.target('date', dateInput)} label="Purchase date" value={form.date} today={today} min={today} max={through}
                error={form.checked && !dateInForecast ? `Choose a date from ${formatFullDate(today)} through ${formatFullDate(through)}.` : undefined}
                onChange={(value) => change('date', value)} returnKeyType="done" submitBehavior="submit" onSubmitEditing={check} />
              <View className="flex-row flex-wrap gap-2">
                <Button label="Check purchase" variant="secondary" onPress={check} />
                {current ? <Button label="Reset purchase" variant="ghost" onPress={reset} /> : null}
              </View>
              {form.checked && purchase && !result ? (
                <View ref={focus.target('result')} tabIndex={-1}>
                  <ErrorNotice message="Check the amounts and refresh the forecast to compare these dates." />
                </View>
              ) : null}
            </>
          ) : (
            <>
              {budgetWaitsForForecast ? null : unavailableStatus}
              {onEnterCash ? <Button label="Enter current starting cash" variant="secondary" className="self-start" onPress={onEnterCash} />
                : excludedBill ? <Button label={`Review ${excludedBill.name} in Bills`} variant="secondary" className="self-start"
                  onPress={() => actions.openBill(excludedBill.billOccurrence)} /> : null}
              {current ? <Button label="Reset purchase" variant="ghost" className="self-start" onPress={reset} /> : null}
            </>
          )}
          {result && days && amountCents !== null && minimumCents !== null ? (
            <View className="gap-3 rounded-2xl bg-ink-50 p-3 dark:bg-ink-800">
              <View className="gap-1">
                <Text ref={focus.target('result')} tabIndex={-1} accessibilityRole="header" aria-level={3}
                  className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">
                  {belowWithoutPurchase ? `${scheduledOnly ? 'Scheduled cash' : 'Cash'} already falls below your minimum`
                    : shortfall ? `This purchase takes ${scheduledOnly ? 'scheduled cash' : 'cash'} below your minimum`
                    : `${scheduledOnly ? 'Scheduled cash' : 'Cash'} stays at or above your minimum`}
                </Text>
                <Text className={detail}>{formatMoney(amountCents, { currency })} on {formatFullDate(date)} · {formatMoney(minimumCents, { currency })} minimum</Text>
                {minimumCents < 0 ? <Text className={detail}>This minimum allows a negative closing balance.</Text> : null}
              </View>
              <PurchaseTimeline key={JSON.stringify([scope, through, date, amountCents, minimumCents])}
                days={days} comparison={result} currency={currency} actions={actions} />
              <View className="gap-1">
                <Text className={detail}>Change in lowest cash {formatMoney(result.lowestDifferenceCents, { currency, signDisplay: 'exceptZero' })}.</Text>
                {daysEarlier > 0 ? <Text className={detail}>
                  Cash first falls below the minimum {daysEarlier} {daysEarlier === 1 ? 'day' : 'days'} earlier with the purchase.
                </Text> : null}
                {firstDate && firstDate === originalFirstDate && firstDate < date ? (
                  <Text className={detail}>Both projections first fall below the minimum before the purchase date.</Text>
                ) : null}
                <Text className={detail}>{assumptions}</Text>
                {paycheckOnPurchaseDay ? <Text className={detail}>A paycheck is expected on the purchase date. Check when the deposit will be available.</Text> : null}
              </View>
              <View className="gap-2 sm:flex-row">
                <FloorSummary label="Without purchase" summary={result.before} currency={currency} />
                <FloorSummary label="With purchase" summary={result.after} currency={currency} />
              </View>
              {shortfall && room != null ? (
                <View className="gap-2 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
                  <Text accessibilityRole="header" aria-level={4} className={heading}>What fits through {formatFullDate(through)}?</Text>
                  <Text className={detail}>
                    {room > 0
                      ? `Up to ${formatMoney(room, { currency })} on ${formatFullDate(date)} keeps every closing balance at or above your minimum.`
                      : `There’s no room for an extra payment on ${formatFullDate(date)} at this minimum.`}
                    {' '}{later ? `The full amount first fits on ${formatFullDate(later)}.` : 'The full amount won’t fit on a later date in this forecast.'}
                  </Text>
                  {paycheckOnLaterDay ? <Text className={detail}>A paycheck is expected on that date. Check when the deposit will be available.</Text> : null}
                  {room > 0 || later ? (
                    <View className="flex-row flex-wrap gap-2">
                      {room > 0 ? <Button label={`Try ${formatMoney(room, { currency })}`} variant="secondary"
                        className="max-w-full" onPress={() => tryAlternative({ amount: formatBudgetAmount(room) })} /> : null}
                      {later ? <Button label={`Try ${formatFullDate(later)}`} variant="secondary"
                        className="max-w-full" onPress={() => tryAlternative({ date: later })} /> : null}
                    </View>
                  ) : null}
                </View>
              ) : null}
              <Button label={showDay ? 'Hide purchase day' : 'Review purchase day'} variant="ghost" className="self-start"
                onPress={() => setShowDay((open) => !open)} />
              {showDay ? (
                <View className="gap-2">
                  <Text accessibilityRole="header" aria-level={4} className={heading}>{formatFullDate(result.purchaseDay.date)} · Original forecast</Text>
                  <ForecastDayReview key={date} day={result.purchaseDay} currency={currency} actions={actions} />
                  <Text className={detail}>
                    {formatMoney(result.purchaseDay.balanceCents, { currency })} closing cash, minus {formatMoney(amountCents, { currency })} for the purchase.
                  </Text>
                  <Text className={heading}>Closing cash with purchase {formatMoney(result.closingAfterPurchaseCents, { currency })}</Text>
                </View>
              ) : null}
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
