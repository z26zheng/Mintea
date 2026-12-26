import { useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import {
  compareHoldingMovers, fetchHoldingMoverPrices, formatFullDate, formatHoldingMicros, formatHoldingMoney,
  indexHoldingMoverHistory, type AccountRow, type HoldingMover, type HoldingMoverHistory, type HoldingMoverObservation,
  type InvestmentHoldingRow, type MinteaClient,
} from '@mintea/core';

import { movePickerFocus } from '../../lib/choiceKeyboard';
import { useTheme } from '../../lib/theme';
import { Button, Card, Skeleton } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const DATE_PAGE = 8;
const MOVER_PAGE = 5;
type OpenHolding = (holding: InvestmentHoldingRow) => void;
export type HoldingMoverPeriod = { start: string; end: string };

function RecordedDates({ history, period, onPick }: {
  history: HoldingMoverHistory; period: HoldingMoverPeriod; onPick: (period: HoldingMoverPeriod) => void;
}) {
  const [editing, setEditing] = useState<keyof HoldingMoverPeriod | null>(null);
  const [visible, setVisible] = useState(DATE_PAGE);
  const start = useRef<View>(null);
  const end = useRef<View>(null);
  const { colors } = useTheme();
  const candidates = editing === 'start' ? history.dates.filter(({ date }) => date < period.end)
    : editing === 'end' ? history.dates.filter(({ date }) => date > period.start) : [];

  function close(selection: keyof HoldingMoverPeriod) {
    setEditing(null);
    requestAnimationFrame(() => {
      const control = selection === 'start' ? start.current : end.current;
      if (!control) return;
      if (Platform.OS === 'web') control.focus();
      else AccessibilityInfo.sendAccessibilityEvent(control, 'focus');
    });
  }

  return (
    <View className="gap-2">
      <View className="flex-row flex-wrap gap-2">
        {(['start', 'end'] as const).map((part) => {
          const label = part === 'start' ? 'Opening date' : 'Closing date';
          return (
            <Pressable key={part} ref={part === 'start' ? start : end} accessibilityRole="button"
              accessibilityLabel={`${label}, ${formatFullDate(period[part])}`} accessibilityState={{ expanded: editing === part }}
              aria-expanded={editing === part} onPress={() => {
                if (editing === part) setEditing(null);
                else { setEditing(part); setVisible(DATE_PAGE); }
              }} className={`min-h-11 min-w-[128px] flex-1 flex-row items-center justify-between gap-2 rounded-xl border border-ink-200 px-3 py-2 dark:border-ink-700 ${focus}`}>
              <View className="min-w-0 shrink">
                <Text className={detail}>{label}</Text>
                <Text className={title}>{formatFullDate(period[part])}</Text>
              </View>
              <Ionicons name={editing === part ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} aria-hidden accessible={false} />
            </Pressable>
          );
        })}
      </View>
      {editing ? (
        <View role="group" accessibilityLabel="Recorded dates" className="gap-1 rounded-xl bg-ink-50 p-2 dark:bg-ink-800"
          {...(Platform.OS === 'web' ? { onKeyDown: (event: Parameters<typeof movePickerFocus>[0]) => {
            if (event.key === 'Escape') { event.preventDefault(); close(editing); }
            else movePickerFocus(event);
          } } : {})}>
          {candidates.slice(0, visible).map(({ date, valued }) => (
            <Pressable key={date} accessibilityRole="button" accessibilityState={{ selected: date === period[editing] }}
              aria-current={date === period[editing] ? 'date' : undefined}
              accessibilityLabel={`${formatFullDate(date)}, ${valued} ${valued === 1 ? 'position' : 'positions'} with recorded values`}
              onPress={() => { onPick({ ...period, [editing]: date }); close(editing); }}
              className={`min-h-11 flex-row flex-wrap items-center justify-between gap-x-3 rounded-lg px-2 py-1.5 ${focus} ${date === period[editing] ? 'bg-mint-50 dark:bg-mint-950' : ''}`}>
              <Text className={title}>{formatFullDate(date)}</Text>
              <Text className={detail}>{valued === 0 ? 'No usable position values' : `${valued} ${valued === 1 ? 'recorded value' : 'recorded values'}`}</Text>
            </Pressable>
          ))}
          {visible < candidates.length ? <Button label="Show older dates" variant="ghost" className="self-start"
            onPress={() => setVisible((count) => count + DATE_PAGE)} /> : null}
        </View>
      ) : null}
    </View>
  );
}

function Figure({ label, amount, currency }: { label: string; amount: bigint; currency: string }) {
  return (
    <View className="flex-row flex-wrap items-baseline justify-between gap-x-2">
      <Text className={detail}>{label}</Text>
      <Text className={`${title} max-w-full shrink tabular-nums web:[overflow-wrap:anywhere]`}>{formatHoldingMoney(amount, currency, true)}</Text>
    </View>
  );
}

function Observation({ label, quote, currency }: { label: string; quote: HoldingMoverObservation | null; currency: string }) {
  return (
    <View className="min-w-[145px] flex-1 gap-0.5">
      <Text className={title}>{label}</Text>
      {quote ? <>
        <Text className={detail}>{formatFullDate(quote.price_as_of)}</Text>
        {quote.currency !== currency ? <Text className={detail}>Recorded in {quote.currency}. No comparable value.</Text> : <>
          <Text className={detail}>{quote.currency} {formatHoldingMicros(quote.unit_price_micros)} per unit</Text>
          <Text className={detail}>{quote.quantity_micros === null ? 'Quantity missing' : `${formatHoldingMicros(quote.quantity_micros)} units`}</Text>
          {quote.valueCents !== null ? <Text className={title}>{formatHoldingMoney(quote.valueCents, quote.currency)}</Text> : null}
        </>}
      </> : <Text className={detail}>No observation on this date</Text>}
    </View>
  );
}

function MoverList({ label, rows, currency, names, onPosition, onHistory }: {
  label: string; rows: HoldingMover[]; currency: string; names: ReadonlyMap<string, string>;
  onPosition: OpenHolding; onHistory: OpenHolding;
}) {
  const [visible, setVisible] = useState(MOVER_PAGE);
  const [opened, setOpened] = useState<string | null>(null);
  const { colors } = useTheme();
  if (!rows.length) return null;
  return (
    <View className="gap-1">
      <Text accessibilityRole="header" aria-level={3} className={`${title} px-1`}>{label} · {rows.length}</Text>
      {rows.slice(0, visible).map((row) => {
        const { holding, opening, closing } = row;
        const amount = row.kind === 'comparable' ? formatHoldingMoney(row.changeCents, currency, true)
          : row.kind === 'coverage' ? formatHoldingMoney(row.closingValueCents, currency) : 'Unavailable';
        const account = names.get(holding.account_id);
        const expanded = holding.id === opened;
        return (
          <View key={holding.id} className="border-t border-ink-200 dark:border-ink-800">
            <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
              accessibilityLabel={[holding.name, holding.ticker, account, amount].filter(Boolean).join(', ')}
              onPress={() => setOpened(expanded ? null : holding.id)}
              className={`min-h-11 flex-row flex-wrap items-center justify-between gap-x-3 rounded-lg px-2 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
              <View className="min-w-[125px] flex-1">
                <Text className={title}>{holding.name}</Text>
                <Text className={detail}>{[holding.ticker, account].filter(Boolean).join(' · ')}</Text>
              </View>
              <View className="max-w-full flex-row items-center gap-2">
                <Text className={`${title} shrink tabular-nums web:[overflow-wrap:anywhere]`}>{amount}</Text>
                <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} aria-hidden accessible={false} />
              </View>
            </Pressable>
            {expanded ? (
              <View className="gap-3 bg-ink-50 p-3 dark:bg-ink-800">
                <View className="flex-row flex-wrap gap-3">
                  <Observation label="Opening observation" quote={opening} currency={currency} />
                  <Observation label="Closing observation" quote={closing} currency={currency} />
                </View>
                {row.kind === 'comparable' ? <View className="gap-1 border-t border-ink-200 pt-2 dark:border-ink-700">
                  <Figure label="Quantity change" amount={row.quantityCents} currency={currency} />
                  <Figure label="Unit price change" amount={row.priceCents} currency={currency} />
                  {row.roundingCents !== 0n ? <Figure label="Rounding" amount={row.roundingCents} currency={currency} /> : null}
                </View> : null}
                <View className="flex-row flex-wrap gap-2">
                  <Button label="View position" variant="secondary" onPress={() => onPosition(holding)} />
                  <Button label="Price history" variant="ghost" onPress={() => onHistory(holding)} />
                </View>
              </View>
            ) : null}
          </View>
        );
      })}
      {visible < rows.length ? <Button label={`Show more ${label.toLowerCase()}`} variant="ghost" className="self-start"
        onPress={() => setVisible((count) => count + MOVER_PAGE)} /> : null}
    </View>
  );
}

export function HoldingMovers({ client, accounts, currency, holdings, today, cacheKey, ready, selected, select, onPosition, onHistory, refresh }: {
  client: MinteaClient; accounts: AccountRow[]; currency: string; holdings: InvestmentHoldingRow[]; today: string;
  cacheKey: readonly string[]; ready: boolean; onPosition: OpenHolding; onHistory: OpenHolding; refresh: () => void;
  selected?: HoldingMoverPeriod; select: (period: HoldingMoverPeriod) => void;
}) {
  const revisions = holdings.map(({ id, updated_at }) => `${id}:${updated_at}`).sort();
  const accountsInScope = accounts.map(({ id }) => id).sort();
  const query = useQuery({
    queryKey: [...cacheKey, 'movers', currency, accountsInScope, revisions],
    queryFn: ({ signal }) => fetchHoldingMoverPrices(client, accountsInScope, currency, holdings, signal),
    enabled: ready && holdings.length > 0,
    gcTime: 0, retry: false, refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const history = useMemo(() => {
    if (!query.data) return null;
    try { return indexHoldingMoverHistory(holdings, query.data, today); }
    catch { return null; }
  }, [holdings, query.data, today]);
  const chosen = history && selected ? compareHoldingMovers(history, selected.start, selected.end) : null;
  const period = chosen ? selected : history?.suggested ?? null;
  const result = chosen ?? (history && period ? compareHoldingMovers(history, period.start, period.end) : null);
  const names = new Map(accounts.map(({ id, name }) => [id, name]));

  return (
    <Card className="gap-4 p-4 sm:p-5">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className="text-xl font-semibold tracking-tight text-ink-900 dark:text-ink-50">Position movers</Text>
        <Text className={detail}>Compare recorded values in {currency}. Each date needs a recorded price and quantity.</Text>
      </View>
      {!ready || query.isPaused ? <Text accessibilityLiveRegion="polite" className={detail}>Reconnect and verify holdings to compare recorded dates.</Text>
        : holdings.length === 0 ? <Text className={detail}>Add a position in this currency to begin recording observations.</Text>
        : query.isFetching || query.isPending ? <Skeleton className="h-28" rounded="xl" />
        : query.isError || !history ? (
          <View className="gap-2"><Text accessibilityRole="alert" className={detail}>
            {query.error?.message ?? 'Could not verify the recorded observations.'}
          </Text><Button label="Refresh holdings" variant="secondary" className="self-start" onPress={refresh} /></View>
        ) : period && result ? (
          <>
            <RecordedDates history={history} period={period} onPick={select} />
            <View accessibilityLiveRegion="polite" className="gap-1.5 rounded-xl bg-mint-50 p-3 dark:bg-mint-950/70">
              {result.movers.length ? <>
                <Text className={title}>Change across {result.movers.length} comparable {result.movers.length === 1 ? 'position' : 'positions'}</Text>
                <Text className="text-xl font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                  {formatHoldingMoney(result.changeCents, currency, true)}
                </Text>
                <Text className={detail}>{formatHoldingMoney(result.openingCents, currency)} at opening · {formatHoldingMoney(result.closingCents, currency)} at closing</Text>
                <Figure label="Quantity change" amount={result.quantityCents} currency={currency} />
                <Figure label="Unit price change" amount={result.priceCents} currency={currency} />
                {result.roundingCents !== 0n ? <Figure label="Rounding" amount={result.roundingCents} currency={currency} /> : null}
              </> : <Text className={title}>No positions have a value on both dates.</Text>}
              {result.coverage.length ? <Text className={detail}>{formatHoldingMoney(result.newCoverageCents, currency)} in newly recorded coverage.</Text> : null}
              {result.unknown.length ? <Text className={detail}>{result.unknown.length} {result.unknown.length === 1 ? 'position needs' : 'positions need'} more evidence.</Text> : null}
            </View>
            <Text className={detail}>Unit changes use the opening price. Price changes use the closing quantity. Values stay in their original currency.</Text>
            <View key={`${period.start}:${period.end}`} className="gap-4">
              <MoverList label="Comparable positions" rows={result.movers} currency={currency} names={names} onPosition={onPosition} onHistory={onHistory} />
              <MoverList label="Newly recorded coverage" rows={result.coverage} currency={currency} names={names} onPosition={onPosition} onHistory={onHistory} />
              <MoverList label="Missing evidence" rows={result.unknown} currency={currency} names={names} onPosition={onPosition} onHistory={onHistory} />
            </View>
          </>
        ) : <Text className={detail}>Record a price and the quantity held on at least two dates in a position’s Price history.</Text>}
    </Card>
  );
}
