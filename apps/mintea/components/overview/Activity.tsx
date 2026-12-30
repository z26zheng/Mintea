import { useId, useState, type ReactNode, type Ref } from 'react';
import { Platform, Pressable, Text, useWindowDimensions, View, type GestureResponderEvent, type LayoutChangeEvent } from 'react-native';
import { addBillDays, formatFullDate, formatMoney, formatShortDate, formatTransactionDate, recurringTotals } from '@mintea/core';
import { OverviewActivityGlyph } from '../ActivityGlyph';
import { Button, Card, IconBadge, Money } from '../ui';

const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const rowAction = `mx-3 rounded-xl px-2 hover:bg-ink-50 active:bg-mint-50 dark:hover:bg-ink-800/70 dark:active:bg-mint-950 web:motion-safe:transition-colors web:motion-safe:duration-100 sm:mx-4 ${focus}`;
const titleText = 'min-w-0 text-base font-semibold leading-6 text-ink-950 dark:text-ink-50 web:[overflow-wrap:anywhere]';
const detailText = 'min-w-0 text-[13px] leading-[18px] text-ink-600 dark:text-ink-300 web:text-[0.8125rem] web:leading-[1.125rem] web:[overflow-wrap:anywhere]';
const columns = 'flex-row flex-wrap items-start gap-x-3 gap-y-1';

export function SectionTop({ title, action, onPress, heading, onLayout, compactSpacing = false }: {
  title: string; action: string; onPress?: (event: GestureResponderEvent) => void;
  heading?: Ref<Text>; onLayout?: (event: LayoutChangeEvent) => void;
  compactSpacing?: boolean;
}) {
  return (
    <View onLayout={onLayout} className={`flex-row flex-wrap items-center justify-between gap-1 px-5 sm:px-6 ${compactSpacing ? 'pt-1' : 'pb-1 pt-3'}`}>
      <Text ref={heading} tabIndex={heading ? -1 : undefined} accessibilityRole="header" aria-level={2} className="min-w-[120px] flex-1 text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">{title}</Text>
      {onPress ? <Pressable onPress={onPress} accessibilityLabel={`${action}, ${title}`} accessibilityRole="button"
        className={`min-h-11 min-w-11 ios:min-h-[44px] ios:min-w-[44px] android:min-h-[48px] android:min-w-[48px] items-center justify-center rounded-lg px-1 ${focus}`}>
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

function recentActivityItems(rows: RecentRow[], limit: 3 | 6) {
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
    if (items.length === limit) break;
  }
  return items;
}

function rowLabel(entry: RecentRow, category: string, account?: string) {
  const { name, amountCents, currency, pending, date } = entry;
  const amount = Number.isSafeInteger(amountCents) ? formatMoney(amountCents, { currency, signDisplay: 'exceptZero' }) : null;
  const spokenAmount = amount === null ? 'Amount out of range' : amount.includes(currency) ? amount : `${amount} ${currency}`;
  return [name, category, account, spokenAmount, pending ? 'Pending' : null, formatFullDate(date)].filter(Boolean).join(', ');
}

function ActivityAmount({ entry, stacked, transfer = false, children }: {
  entry: RecentRow; stacked: boolean; transfer?: boolean; children?: ReactNode;
}) {
  const { amountCents, currency } = entry;
  const valid = Number.isSafeInteger(amountCents);
  const amount = valid ? formatMoney(amountCents, { currency, signDisplay: 'exceptZero' }) : 'Amount out of range';
  const tone = valid && amountCents > 0 && !transfer
    ? 'text-mint-800 dark:text-mint-300' : 'text-ink-950 dark:text-ink-50';
  return (
    <View className={`min-w-0 max-w-full gap-0.5 ${stacked ? 'items-start' : 'ml-auto items-end'}`}>
      <Text className={`min-w-0 max-w-full text-lg font-semibold leading-6 tracking-tight tabular-nums web:[overflow-wrap:anywhere] ${tone} ${stacked ? '' : 'text-right'}`}>
        {amount}
        {valid && currency !== 'USD' && !amount.includes(currency) ? <Text className={`text-xs font-medium ${tone}`}> {currency}</Text> : null}
      </Text>
      {children}
    </View>
  );
}

function PendingText() {
  return <Text className="font-medium text-amber-800 dark:text-amber-300">Pending</Text>;
}

function ActivityRow({ entry, stacked, narrow, nameWidth, today, onRow, summaryLayout, showGlyph, compactSpacing }: {
  entry: RecentRow; stacked: boolean; nameWidth: number; today: string; onRow: OpenActivityRow;
  summaryLayout: boolean; showGlyph: boolean; compactSpacing: boolean; narrow: boolean;
}) {
  const valid = Number.isSafeInteger(entry.amountCents);
  const transfer = entry.transferPairId && valid && entry.amountCents !== 0
    ? entry.amountCents < 0 ? 'out' : 'in' : undefined;
  const category = transfer ? `Transfer ${transfer}` : entry.category;
  const amount = <ActivityAmount entry={entry} stacked={stacked} transfer={Boolean(entry.transferPairId)} />;
  return (
    <Pressable onPress={(event) => onRow(entry.id, event.currentTarget)} accessibilityRole="button"
      accessibilityLabel={rowLabel(entry, category, entry.account)}
      className={`min-h-[56px] flex-row items-start gap-2.5 ${compactSpacing ? 'py-1.5' : summaryLayout ? 'py-2' : 'py-2.5'} ${rowAction}`}>
      {showGlyph ? <OverviewActivityGlyph category={category} transfer={transfer} hasAccount={Boolean(entry.account)}
        incoming={valid && entry.amountCents > 0} /> : null}
      <View className="min-w-0 flex-1 gap-0.5">
        <View className={stacked ? 'gap-0.5' : columns}>
          <View className={stacked ? 'min-w-0' : 'max-w-full grow basis-0'}
            style={stacked ? undefined : { minWidth: nameWidth }}>
            <Text className={titleText}>{entry.name}</Text>
          </View>
          {!stacked ? amount : null}
        </View>
        {/* Let the account use the width below the amount. A long price should
            not force the last word of a short account onto its own line. */}
        <View className={stacked ? 'gap-0.5' : 'flex-row flex-wrap items-start justify-between gap-x-2 gap-y-0.5'}>
          <Text className={`${detailText} max-w-full web:[text-wrap:pretty]`}>
            <Text className="font-medium text-ink-700 dark:text-ink-200">{category}</Text>
            {entry.account ? ` · ${entry.account}` : ''}
          </Text>
          {stacked ? amount : null}
          <Text className={`${detailText} max-w-full ${stacked || narrow ? '' : 'ml-auto text-right'}`}>
            {entry.pending ? <><PendingText />{' · '}</> : null}{formatTransactionDate(entry.date, today)}
          </Text>
        </View>
      </View>
    </Pressable>
  );
}

function ActivityTransfer({ transfer: [from, to], stacked, nameWidth, today, onRow, showGlyph }: {
  transfer: RecentTransfer; stacked: boolean; nameWidth: number; today: string; onRow: OpenActivityRow; showGlyph: boolean;
}) {
  return (
    <View className="pb-1 pt-3">
      <View className="min-w-0 flex-row items-start gap-2.5 px-5 pb-1 sm:px-6">
        {showGlyph ? <OverviewActivityGlyph category="Transfer" transfer="pair" /> : null}
        <View className="min-w-0 flex-1 gap-0.5">
          <Text className={titleText}>{from.name}</Text>
          <Text className={detailText}>Transfer · {formatTransactionDate(from.date, today)}</Text>
        </View>
      </View>
      {([['From', from], ['To', to]] as const).map(([direction, entry]) => (
        <Pressable key={entry.id} onPress={(event) => onRow(entry.id, event.currentTarget)} accessibilityRole="button"
          accessibilityLabel={rowLabel(entry, `Transfer ${direction.toLowerCase()}`, entry.account)}
          className={`min-h-[44px] py-2 android:min-h-[48px] ${stacked ? 'gap-1' : columns} ${rowAction} ${showGlyph ? 'pl-[50px]' : ''}`}>
          <View className={`max-w-full gap-0.5 ${stacked ? 'min-w-0' : 'grow basis-0'}`}
            style={stacked ? undefined : { minWidth: nameWidth }}>
            <Text className={`${detailText} font-medium`}>{direction} · {entry.account}</Text>
            {entry.pending ? <Text className={detailText}><PendingText /></Text> : null}
          </View>
          <ActivityAmount entry={entry} stacked={stacked} transfer />
        </Pressable>
      ))}
    </View>
  );
}

export function Activity({ rows, today, onAll, onRow, children, footer, fallback, heading, compact = false, compactSpacing = false, summaryLayout = false,
  textScale: measuredTextScale = 1 }: {
  rows: RecentRow[]; today: string; onAll?: (event: GestureResponderEvent) => void; onRow: OpenActivityRow;
  heading?: Ref<Text>;
  compact?: boolean;
  compactSpacing?: boolean;
  summaryLayout?: boolean;
  textScale?: number;
  children?: ReactNode; footer?: ReactNode; fallback?: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const [cardWidth, setCardWidth] = useState(0);
  const textScale = Math.max(1, fontScale, measuredTextScale);
  const readableWidth = (cardWidth || width) / textScale;
  const stacked = readableWidth < 265;
  const showGlyph = cardWidth / textScale >= 350;
  const nameWidth = (showGlyph ? 136 : 96) * textScale;
  return (
    <Card className="overflow-hidden pb-2">
      <SectionTop title="Recent activity" action="See all" onPress={onAll} heading={heading} compactSpacing={compactSpacing}
        onLayout={(event) => setCardWidth(event.nativeEvent.layout.width)} />
      {children}
      {fallback ?? recentActivityItems(rows, (compact || summaryLayout) && onAll ? 3 : 6).map(({ entry, transfer }) => (
        <View key={entry.id}>
          <View aria-hidden className="mx-5 border-t border-ink-100 dark:border-ink-800 sm:mx-6" />
          {transfer ? <ActivityTransfer transfer={transfer} stacked={stacked} nameWidth={nameWidth} today={today} onRow={onRow} showGlyph={showGlyph} />
            : <ActivityRow entry={entry} stacked={stacked} narrow={readableWidth < 400} nameWidth={96 * textScale} today={today} onRow={onRow}
              summaryLayout={summaryLayout} showGlyph={showGlyph} compactSpacing={compactSpacing} />}
        </View>
      ))}
      {footer}
    </Card>
  );
}

export function FirstActivity({ linked, importRef, importDisabled, onImport }: {
  linked: boolean;
  importRef: Ref<View>;
  importDisabled: boolean;
  onImport?: () => void;
}) {
  const helpId = useId();
  const help = linked
    ? onImport ? 'Let any bank sync finish before importing the same dates.' : 'Bank activity appears here after it syncs.'
    : 'Opening balances are tracked separately.';

  return (
    <View className="gap-1 px-5 pb-1 pt-1 sm:px-6">
      <View className="min-w-0 flex-row items-center gap-2">
        <IconBadge name={linked ? 'business-outline' : 'receipt-outline'} size={28} tone="neutral" />
        <Text className="min-w-0 shrink text-sm font-semibold leading-5 text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
          {linked ? 'No bank activity yet' : 'No activity yet'}
        </Text>
      </View>
      <Text nativeID={helpId} className="text-sm leading-5 text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{help}</Text>
      {onImport ? (
        <Button ref={importDisabled ? undefined : importRef} label="Import statement" variant="ghost"
          describedBy={linked ? helpId : undefined} accessibilityHint={linked && Platform.OS !== 'web' ? help : undefined}
          className="-ml-2 self-start !px-2" disabled={importDisabled} onPress={onImport} />
      ) : null}
    </View>
  );
}

export type NextBill = {
  date: string;
  nominalDate?: string;
  amountCents: number;
  hasPossibleScheduleOverlap?: boolean;
  bill: { id: string; name: string; currency: string; plan?: unknown };
};

const BILL_PREVIEW_LIMIT = 3;

function UpcomingBillTotals({ entries, today }: { entries: NextBill[]; today: string }) {
  const totals = recurringTotals(entries);
  const tracked = entries.filter(({ bill }) => bill.plan).length;
  const estimated = entries.length - tracked;
  const counts = [tracked ? `${tracked} tracked` : '', estimated ? `${estimated} estimated` : ''].filter(Boolean).join(' · ');
  return (
    <View className="mx-5 gap-1.5 border-t border-ink-100 pb-1 pt-2.5 dark:border-ink-800 sm:mx-6">
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
        30-day totals · {formatShortDate(today)} – {formatShortDate(addBillDays(today, 29))}
      </Text>
      <View className="gap-1">
        {totals.map(({ currency, amountCents, possibleOverlapCents }) => {
          // The adjacent code supplies the currency. Keep the formatter’s exact cents and grouping.
          const amount = Number.isSafeInteger(amountCents) ? formatMoney(amountCents).replace('$', '') : 'Out of range';
          return [
            <View key={currency} className="min-w-0 flex-row items-baseline justify-between gap-3">
              <Text className="shrink-0 text-xs font-semibold text-ink-700 dark:text-ink-300">{currency}</Text>
              <Text className="min-w-0 shrink text-right text-sm font-medium leading-5 tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                {amount}
              </Text>
            </View>,
            possibleOverlapCents !== undefined ? (
              <Text key={currency + '-overlap'} className="text-xs leading-5 text-amber-800 dark:text-amber-200 web:[overflow-wrap:anywhere]">
                {Number.isSafeInteger(possibleOverlapCents)
                  ? `Includes ${formatMoney(possibleOverlapCents, { currency })} in estimates that may duplicate tracked bills.`
                  : 'Some estimates may duplicate tracked bills.'}
              </Text>
            ) : null,
          ];
        })}
      </View>
      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{counts}</Text>
    </View>
  );
}

export function ComingUp({ entries, today, onPress, onDay, onAdd, hasTrackedBills, fallback }: {
  hasTrackedBills?: boolean;
  entries: NextBill[];
  today: string;
  onPress: (event: GestureResponderEvent) => void;
  onDay?: (day: string) => void;
  onAdd?: () => void;
  fallback?: ReactNode;
}) {
  const { width, fontScale } = useWindowDimensions();
  const [cardWidth, setCardWidth] = useState(0);
  const compact = (cardWidth || width) / Math.max(1, fontScale) < 300;
  return (
    <Card className="overflow-hidden pb-3">
      <SectionTop title="Upcoming bills" action="See all" onPress={onPress}
        onLayout={(event) => setCardWidth(event.nativeEvent.layout.width)} />
      {fallback ?? (entries.length ? (
        <>
          {entries.slice(0, BILL_PREVIEW_LIMIT).map(({ bill, date, nominalDate, amountCents, hasPossibleScheduleOverlap }) => (
            <Pressable onPress={onDay ? () => onDay(date) : onPress} key={bill.id + (nominalDate ?? date)} accessibilityRole="button"
              accessibilityLabel={`${bill.name}, ${Number.isSafeInteger(amountCents) ? formatMoney(amountCents, { currency: bill.currency }) : 'Amount out of range'}, ${bill.plan ? 'scheduled' : 'estimated'} ${formatFullDate(date)}${hasPossibleScheduleOverlap ? ', possible schedule overlap' : ''}${onDay ? '. View this date in Bills' : ''}`}
              className={`min-h-16 flex-row flex-wrap items-center gap-x-3 gap-y-1 px-5 py-2.5 hover:bg-ink-50 active:bg-ink-100 dark:hover:bg-ink-800 sm:px-6 ${focus}`}>
              <View className={`${compact ? 'min-w-full' : 'min-w-[130px]'} flex-1 gap-0.5`}>
                <Text className="min-w-0 text-sm font-semibold text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">{bill.name}</Text>
                <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                  {formatShortDate(date)} · {bill.plan ? 'Scheduled' : hasPossibleScheduleOverlap ? 'Estimate · Possible overlap' : 'Estimate'}
                </Text>
              </View>
              <View className={`min-w-0 max-w-full ${compact ? '' : 'ml-auto'}`}>
                <Money cents={amountCents} currency={bill.currency} size="sm" />
              </View>
            </Pressable>
          ))}
          {entries.length > BILL_PREVIEW_LIMIT ? (
            <Text className="px-5 pb-2 text-xs leading-5 text-ink-600 dark:text-ink-300 sm:px-6">
              Showing {BILL_PREVIEW_LIMIT} of {entries.length}
            </Text>
          ) : null}
          <UpcomingBillTotals entries={entries} today={today} />
        </>
      ) : (
        <View className="gap-2 px-5 pb-1 sm:px-6">
          <Text className="text-sm leading-5 text-ink-500 dark:text-ink-400">
            {hasTrackedBills === false
              ? 'Track a bill to see its next payment here. Mintea can also estimate recurring charges from your transactions.'
              : 'No tracked or estimated payments in the next 30 days.'}
          </Text>
          {onAdd ? (
            <Pressable onPress={onAdd} accessibilityRole="button" className={`min-h-11 ios:min-h-[44px] android:min-h-[48px] justify-center self-start rounded-lg ${focus}`}>
              <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">+ Track a bill</Text>
            </Pressable>
          ) : null}
        </View>
      ))}
    </Card>
  );
}
