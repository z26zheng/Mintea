import { useState, type ReactNode, type Ref } from 'react';
import { Pressable, Text, useWindowDimensions, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { addBillDays, formatFullDate, formatMoney, formatShortDate, formatTransactionDate, recurringTotals } from '@mintea/core';
import { ActivityGlyph } from '../ActivityGlyph';
import { Card, Money } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const rowAction = `hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 dark:active:bg-ink-700 web:motion-safe:transition-colors web:motion-safe:duration-150 ${focus}`;
const titleText = 'text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]';
const smallText = 'text-xs leading-4 web:[overflow-wrap:anywhere]';
const detailText = `${smallText} text-ink-600 dark:text-ink-300`;

export function SectionTop({ title, action, onPress, heading, onLayout }: {
  title: string; action: string; onPress?: (event: GestureResponderEvent) => void;
  heading?: Ref<Text>; onLayout?: (event: LayoutChangeEvent) => void;
}) {
  return (
    <View onLayout={onLayout} className="flex-row flex-wrap items-center justify-between gap-1 px-5 pb-1 pt-3 sm:px-6">
      <Text ref={heading} tabIndex={heading ? -1 : undefined} accessibilityRole="header" aria-level={2} className="min-w-[120px] flex-1 text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">{title}</Text>
      {onPress ? <Pressable onPress={onPress} accessibilityLabel={`${action}, ${title}`} accessibilityRole="button"
        className={`min-h-11 min-w-11 items-center justify-center rounded-lg px-1 ${focus}`}>
        <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">{action}</Text>
      </Pressable> : null}
    </View>
  );
}

export type RecentRow = {
  id: string; name: string; category: string; amountCents: number;
  date: string; currency: string; pending?: boolean; account?: string; accountId?: string; transferPairId?: string | null;
};

type RecentTransfer = [from: RecentRow, to: RecentRow];
type ActivityItem = { entry: RecentRow; transfer?: RecentTransfer };
type OpenActivityRow = (id: string, opener: unknown) => void;

function recentActivityItems(rows: RecentRow[]) {
  const byId = new Map(rows.map((row) => [row.id, row]));
  const grouped = new Set<string>();
  const items: ActivityItem[] = [];
  for (const entry of rows) {
    if (grouped.has(entry.id)) continue;
    const paired = entry.transferPairId ? byId.get(entry.transferPairId) : undefined;
    // Both entries must come from the verified page and have visible account
    // labels. Keep differing dates or descriptions visible on their own rows.
    if (paired?.transferPairId === entry.id && entry.account && paired.account && entry.accountId && paired.accountId &&
      entry.accountId !== paired.accountId && entry.name === paired.name && entry.date === paired.date &&
      entry.currency === paired.currency && Number.isSafeInteger(entry.amountCents) &&
      entry.amountCents !== 0 && entry.amountCents === -paired.amountCents) {
      grouped.add(paired.id);
      items.push({ entry, transfer: entry.amountCents < 0 ? [entry, paired] : [paired, entry] });
    } else {
      items.push({ entry });
    }
    if (items.length === 6) break;
  }
  return items;
}

function rowLabel(entry: RecentRow, category: string, account?: string) {
  const { name, amountCents, currency, pending, date } = entry;
  const amount = Number.isSafeInteger(amountCents) ? `${formatMoney(amountCents, { currency })} ${currency}` : 'Amount out of range';
  return [name, category, account, amount, pending ? 'Pending' : null, formatFullDate(date)].filter(Boolean).join(', ');
}

function ActivityRow({ entry, compact, today, onRow }: {
  entry: RecentRow; compact: boolean; today: string; onRow: OpenActivityRow;
}) {
  const category = entry.transferPairId && Number.isSafeInteger(entry.amountCents) && entry.amountCents !== 0
    ? entry.amountCents < 0 ? 'Transfer out' : 'Transfer in' : entry.category;
  return (
    <Pressable onPress={(event) => onRow(entry.id, event.currentTarget)} accessibilityRole="button"
      accessibilityLabel={rowLabel(entry, category, entry.account)}
      className={`flex-row items-start gap-x-3 px-4 py-2.5 sm:px-6 ${rowAction}`}>
      {!compact ? <ActivityGlyph name={entry.name} category={entry.category} compact /> : null}
      <View className={`min-w-0 flex-1 gap-x-3 gap-y-1 ${compact ? '' : 'flex-row items-start'}`}>
        <View className={`min-w-0 gap-0.5 ${compact ? '' : 'flex-1'}`}>
          <Text className={titleText}>{entry.name}</Text>
          {entry.account ? <Text className={detailText}>{entry.account}</Text> : null}
          {!compact ? <Text className={detailText}>{category}</Text> : null}
        </View>
        <View className={compact ? 'min-w-0 flex-row flex-wrap items-baseline gap-x-2 gap-y-0.5' : 'min-w-0 max-w-[40%] shrink items-end gap-1'}>
          <Money cents={entry.amountCents} size="sm" currency={entry.currency} colorize="income-only" />
          <Text className={`${detailText} ${compact ? 'max-w-full' : 'text-right'}`}>
            {entry.pending ? 'Pending · ' : ''}{formatTransactionDate(entry.date, today)}
            {compact ? ` · ${category}` : ''}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

function ActivityTransfer({ transfer: [from, to], compact, today, onRow }: {
  transfer: RecentTransfer; compact: boolean; today: string; onRow: OpenActivityRow;
}) {
  return (
    <View className="px-4 py-2.5 sm:px-6">
      <View className="flex-row items-start gap-3">
        {!compact ? <ActivityGlyph name={from.name} category="Transfer" compact /> : null}
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className={titleText}>{from.name}</Text>
          <Text className={detailText}>Transfer · {formatTransactionDate(from.date, today)}</Text>
        </View>
      </View>
      <View className={`mt-1 gap-0.5 ${compact ? '' : 'pl-12'}`}>
        {([['From', from], ['To', to]] as const).map(([direction, entry]) => (
          <Pressable key={entry.id} onPress={(event) => onRow(entry.id, event.currentTarget)} accessibilityRole="button"
            accessibilityLabel={rowLabel(entry, `Transfer ${direction.toLowerCase()}`, entry.account)}
            className={`min-h-11 justify-center rounded-lg px-2 py-1.5 ${rowAction}`}>
            <View className={`min-w-0 gap-x-3 gap-y-0.5 ${compact ? 'flex-row flex-wrap items-baseline' : 'flex-row items-start justify-between'}`}>
              <View className={`min-w-0 max-w-full ${compact ? 'w-full' : 'flex-1'}`}>
                <Text className={`${smallText} font-medium text-mint-700 dark:text-mint-300`}>
                  {direction} · <Text className="underline">{entry.account}</Text>
                </Text>
                {entry.pending ? <Text className={detailText}>Pending</Text> : null}
              </View>
              <View className={compact ? 'max-w-full' : 'min-w-0 max-w-[42%] shrink'}>
                <Money cents={entry.amountCents} currency={entry.currency} size="sm" />
              </View>
            </View>
          </Pressable>
        ))}
      </View>
    </View>
  );
}

export function Activity({ rows, today, onAll, onRow, children, fallback, heading }: {
  rows: RecentRow[]; today: string; onAll?: (event: GestureResponderEvent) => void; onRow: OpenActivityRow;
  heading?: Ref<Text>;
  children?: ReactNode; fallback?: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const [cardWidth, setCardWidth] = useState(0);
  const compact = (cardWidth || width) / Math.max(1, fontScale) < 370;
  return (
    <Card className="overflow-hidden pb-2">
      <SectionTop title="Recent activity" action="See all" onPress={onAll} heading={heading}
        onLayout={(event) => setCardWidth(event.nativeEvent.layout.width)} />
      {children}
      {fallback ?? recentActivityItems(rows).map(({ entry, transfer }, index) => (
        <View key={entry.id} className={index ? 'border-t border-ink-100 dark:border-ink-800' : undefined}>
          {transfer ? <ActivityTransfer transfer={transfer} compact={compact} today={today} onRow={onRow} />
            : <ActivityRow entry={entry} compact={compact} today={today} onRow={onRow} />}
        </View>
      ))}
    </Card>
  );
}

export type NextBill = {
  date: string;
  nominalDate?: string;
  amountCents: number;
  hasPossibleScheduleOverlap?: boolean;
  bill: { id: string; name: string; currency: string; plan?: unknown };
};

/** Count the whole window even though the preview shows only the next three.
 * Keep estimates visible as such, especially if all preview rows are tracked. */
function NextMonthBills({ entries, today }: { entries: NextBill[]; today: string }) {
  const totals = recurringTotals(entries);
  const tracked = entries.filter(({ bill }) => bill.plan).length;
  const estimated = entries.length - tracked;
  const counts = [tracked ? `${tracked} tracked` : '', estimated ? `${estimated} estimated` : ''].filter(Boolean).join(' · ');
  return (
    <View className="gap-1 px-5 pb-3 sm:px-6">
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        Next 30 days · {formatShortDate(today)} – {formatShortDate(addBillDays(today, 29))}
      </Text>
      <View className="flex-row flex-wrap items-baseline gap-x-4 gap-y-1">
        {totals.map(({ currency, amountCents }) => (
          <Text key={currency} className="max-w-full text-2xl font-semibold leading-8 tracking-tight tabular-nums text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]">
            {Number.isSafeInteger(amountCents) ? formatMoney(amountCents, { currency }) : 'Out of range'}
            {totals.length > 1 ? <Text className="text-sm font-medium text-ink-600 dark:text-ink-300"> {currency}</Text> : null}
          </Text>
        ))}
        <Text className="max-w-full text-sm leading-5 text-ink-600 dark:text-ink-300">{counts}</Text>
      </View>
      <View className="mt-2 border-t border-ink-100 dark:border-ink-800" />
    </View>
  );
}

export function ComingUp({ entries, today, onPress, onDay, onAdd, fallback }: {
  entries: NextBill[];
  today: string;
  onPress: (event: GestureResponderEvent) => void;
  onDay?: (day: string) => void;
  onAdd?: () => void;
  fallback?: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const compact = width / Math.max(1, fontScale) < 390;
  return (
    <Card className="overflow-hidden pb-3">
      <SectionTop title="Upcoming bills" action="See all" onPress={onPress} />
      {fallback ?? (entries.length ? (
        <>
          <NextMonthBills entries={entries} today={today} />
          {entries.slice(0, 3).map(({ bill, date, nominalDate, amountCents, hasPossibleScheduleOverlap }) => (
            <Pressable onPress={onDay ? () => onDay(date) : onPress} key={bill.id + (nominalDate ?? date)} accessibilityRole="button"
              accessibilityLabel={`${bill.name}, ${Number.isSafeInteger(amountCents) ? formatMoney(amountCents, { currency: bill.currency }) : 'Amount out of range'}, ${bill.plan ? 'scheduled' : 'estimated'} ${formatFullDate(date)}${hasPossibleScheduleOverlap ? ', possible schedule overlap' : ''}${onDay ? '. View this date in Bills' : ''}`}
              className={`min-h-16 flex-row flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 sm:px-6 ${focus}`}>
              <View className={`${compact ? 'min-w-full' : 'min-w-[130px]'} flex-1 gap-0.5`}>
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{bill.name}</Text>
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                  {formatShortDate(date)} · {bill.plan ? 'Scheduled' : hasPossibleScheduleOverlap ? 'Estimate · Possible overlap' : 'Estimate'}
                </Text>
              </View>
              <View className={compact ? 'max-w-full' : 'max-w-[42%]'}>
                <Money cents={amountCents} currency={bill.currency} size="sm" />
              </View>
            </Pressable>
          ))}
        </>
      ) : (
        <View className="gap-2 px-5 pb-1 sm:px-6">
          <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">
            No bills expected in the next 30 days. Regular charges will appear as your history grows.
          </Text>
          {onAdd ? (
            <Pressable onPress={onAdd} accessibilityRole="button" className={`min-h-11 justify-center self-start rounded-lg ${focus}`}>
              <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">+ Track a bill</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </Card>
  );
}
