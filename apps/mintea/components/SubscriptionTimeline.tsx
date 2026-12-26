import { useState, type Ref } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import {
  formatFullDate, formatMoney, formatMonthLabel, formatShortDate,
  type BillEvent, type VisibleBill, type subscriptionCalendarMonths,
} from '@mintea/core';
import { moveInlineRadio } from '../lib/choiceKeyboard';
import { DecorativeIcon } from './ui';

type Series = ReturnType<typeof subscriptionCalendarMonths>;
type Month = Series[number]['months'][number];

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-200';
const radioKeys = Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {};

function monthTitle({ month, start, end, partial }: Month) {
  if (!partial) return formatMonthLabel(month);
  const days = start === end ? '' : `–${Number(end.slice(-2))}`;
  return `${formatShortDate(start)}${days}, ${month.slice(0, 4)}`;
}

function countLabel({ charges, possible }: Month) {
  const count = charges.length;
  const note = possible ? ` · ${possible} possible ${possible === 1 ? 'match' : 'matches'}` : '';
  return `${count.toLocaleString()} ${count === 1 ? 'charge' : 'charges'}${note}`;
}

export function SubscriptionTimeline({ series, onOpen, initialCharge, chargeTrigger }: {
  series: Series; onOpen: (bill: VisibleBill, date: string, nominalDate: string) => void;
  initialCharge?: BillEvent; chargeTrigger?: Ref<View>;
}) {
  const restore = initialCharge && series.some(({ currency }) => currency === initialCharge.bill.currency) ? initialCharge : undefined;
  const [currencyChoice, setCurrency] = useState(restore?.bill.currency);
  const [monthChoice, setMonth] = useState(restore ? restore.date.slice(0, 7) + '-01' : undefined);
  const [expanded, setExpanded] = useState(Boolean(restore));
  const current = series.find((row) => row.currency === currencyChoice) ?? series[0];
  if (!current) return null;
  const { currency, months } = current;
  const selected = months.find(({ month }) => month === monthChoice) ?? months.find(({ charges }) => charges.length);
  if (!selected) return null;
  const index = months.indexOf(selected);
  const peak = Math.max(...months.map(({ cents }) => cents));
  const money = (cents: number) => formatMoney(cents, { currency });
  const choose = (value: string) => {
    setMonth(value);
    setExpanded(false);
  };
  const arrow = (step: -1 | 1) => {
    const nearest = months[index + step];
    return <Pressable accessibilityRole="button" disabled={!nearest} accessibilityState={{ disabled: !nearest }}
      accessibilityLabel={step < 0 ? 'Previous charge month' : 'Next charge month'}
      onPress={() => { if (nearest) choose(nearest.month); }}
      className={`h-11 w-11 items-center justify-center rounded-full bg-white/10 hover:bg-white/20 disabled:opacity-40 ${focus}`}>
      <DecorativeIcon name={step < 0 ? 'chevron-back' : 'chevron-forward'} size={17} color="#D8F6E5" />
    </Pressable>;
  };
  return (
    <View className="min-w-0 max-w-full grow basis-[400px] gap-2">
      {series.length > 1 ? (
        <View {...radioKeys} accessibilityRole="radiogroup" accessibilityLabel="Monthly charges currency" className="flex-row flex-wrap gap-1">
          {series.map((row) => {
            const checked = row.currency === currency;
            return <Pressable key={row.currency} accessibilityRole="radio" accessibilityLabel={row.currency} accessibilityState={{ checked }} aria-checked={checked}
              tabIndex={checked ? 0 : -1} onPress={() => { setCurrency(row.currency); setExpanded(false); }}
              className={`min-h-11 justify-center rounded-xl px-3 ${focus} ${checked ? 'bg-white/20' : 'hover:bg-white/10'}`}>
              <Text className="text-sm font-semibold text-white">{row.currency}</Text>
            </Pressable>;
          })}
        </View>
      ) : null}
      <View className="flex-row items-center gap-2">
        <View className="min-w-0 flex-1" accessibilityLiveRegion="polite" aria-live="polite">
          <Text className="text-sm font-medium text-mint-100">{monthTitle(selected)} · {currency}</Text>
          <Text className="text-xl font-semibold tabular-nums tracking-tight text-white sm:text-2xl web:[overflow-wrap:anywhere]">
            {money(selected.cents)}
          </Text>
        </View>
        {arrow(-1)}
        {arrow(1)}
      </View>
      <View className="gap-1">
        <View accessibilityRole="radiogroup" accessibilityLabel={`Scheduled monthly charges in ${currency}`} {...radioKeys}
          className="h-[78px] flex-row items-end border-b border-white/20">
          {months.map((row) => {
            const checked = row === selected;
            return (
              <Pressable key={row.month} accessibilityRole="radio" accessibilityState={{ checked }} aria-checked={checked}
                accessibilityLabel={`${monthTitle(row)}, ${money(row.cents)}, ${countLabel(row)}`} tabIndex={checked ? 0 : -1}
                onPress={() => choose(row.month)} className={`h-full min-w-0 flex-1 justify-end rounded-t-lg px-0.5 hover:bg-white/10 sm:px-1 ${focus}`}>
                <View aria-hidden className={`w-full rounded-t-md ${checked ? 'bg-[#C1FBD6]' : 'bg-[#55B994]'}`}
                  style={{ height: row.cents ? Math.max(3, Math.round(70 * row.cents / peak)) : checked ? 2 : 0 }} />
              </Pressable>
            );
          })}
        </View>
        <View aria-hidden className="flex-row flex-wrap justify-between gap-x-1">
          {[months[0]!, months[Math.floor(months.length / 2)]!, months.at(-1)!].map(({ month }) => (
            <Text key={month} className="text-xs text-mint-100">{formatMonthLabel(month)}</Text>
          ))}
        </View>
      </View>
      {selected.charges.length ? (
        <Pressable accessibilityRole="button" accessibilityLabel={`${countLabel(selected)} in ${monthTitle(selected)}`}
          accessibilityState={{ expanded }} aria-expanded={expanded} onPress={() => setExpanded(!expanded)}
          className={`min-h-11 flex-row items-center justify-between gap-2 rounded-xl bg-white/10 px-3 hover:bg-white/20 ${focus}`}>
          <Text className="min-w-0 flex-1 py-1.5 text-sm font-semibold text-mint-50">{expanded ? 'Hide' : 'View'} {countLabel(selected)}</Text>
          <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={15} color="#D8F6E5" />
        </Pressable>
      ) : <Text className="py-3 text-sm text-mint-100">No charges scheduled for these dates.</Text>}
      {expanded ? selected.charges.map(({ bill, date, amountCents, nominalDate, hasPossibleMatch, hasPossibleUnusualCharge }) => {
        const detail = [date !== nominalDate ? `Moved from ${formatFullDate(nominalDate)}` : null,
          hasPossibleUnusualCharge ? 'Check an unusually high charge' : hasPossibleMatch ? 'Possible payment match' : null].filter(Boolean).join(' · ');
        return (
          <Pressable key={`${bill.id}.${nominalDate}`} accessibilityRole="button"
            ref={bill.id === restore?.bill.id && nominalDate === restore.nominalDate ? chargeTrigger : undefined}
            accessibilityLabel={[`Open ${bill.name} on the calendar`, formatFullDate(date), money(amountCents), bill.accountName, detail].filter(Boolean).join(', ')}
            onPress={() => onOpen(bill, date, nominalDate)}
            className={`min-h-12 flex-row flex-wrap items-center gap-x-2 rounded-xl px-2 py-2 hover:bg-white/10 ${focus}`}>
            <View className="min-w-[112px] max-w-full flex-1">
              <Text className="text-sm font-semibold text-white web:[overflow-wrap:anywhere]">{bill.name}</Text>
              <Text className="text-xs leading-4 text-mint-100">{[formatShortDate(date), bill.accountName, detail].filter(Boolean).join(' · ')}</Text>
            </View>
            <Text className="max-w-full text-sm font-semibold tabular-nums text-white web:[overflow-wrap:anywhere]">{money(amountCents)}</Text>
            <DecorativeIcon name="calendar-outline" size={16} color="#D8F6E5" />
          </Pressable>
        );
      }) : null}
    </View>
  );
}
