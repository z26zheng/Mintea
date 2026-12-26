import { useRef, useState } from 'react';
import { Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, formatHoldingMoney, STALE_HOLDING_PRICE_DAYS, type HoldingAssetClass } from '@mintea/core';
import type { summarizeHoldingExposure } from '@mintea/core/domain/holdings';

import { useTheme } from '../../lib/theme';
import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { Button, Card } from '../ui';
import { HoldingAllocationPlanner } from './HoldingAllocationPlanner';
import { ratioLabel } from './PortfolioInsights';

export type Exposure = ReturnType<typeof summarizeHoldingExposure>;
type OpenPositions = (key: string, label: string) => void;
type Item = Exposure['securities'][number];

const ASSET_COLORS: Record<HoldingAssetClass, string> = {
  stock: '#128663', fund: '#8173D4', bond: '#387CA5',
  cash: '#78A057', crypto: '#AA701C', other: '#6F7785',
};

const views = ['Investments', 'Asset classes', 'Accounts', 'Overlap'] as const;
type Lens = (typeof views)[number];
const heading = 'text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50';
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

function ExposureRow({ item, currency, detail, color, expanded, open }: {
  item: Item;
  currency: string;
  detail?: string;
  color?: string;
  expanded?: boolean;
  open: OpenPositions;
}) {
  const { colors } = useTheme();
  const hasPositions = item.positionIds.length > 0;
  const content = (
    <>
      <View className="flex-row flex-wrap items-start justify-between gap-x-3 gap-y-1">
        <View className="min-w-[95px] flex-1">
          <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{item.label}</Text>
          {detail ? <Text className="text-xs leading-5 text-ink-600 dark:text-ink-400">{detail}</Text> : null}
        </View>
        <View className="flex-row items-center gap-2 self-start">
          <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{formatHoldingMoney(item.cents, currency)}</Text>
          {item.cents > 0 ? <Text className="min-w-[43px] text-right text-xs tabular-nums text-ink-600 dark:text-ink-400">{ratioLabel(item.ratio)}</Text> : null}
          {hasPositions ? <Ionicons aria-hidden accessible={false} name={expanded ? 'chevron-up' : expanded === false ? 'chevron-down' : 'chevron-forward'}
            size={15} color={colors.textMuted} /> : null}
        </View>
      </View>
      {item.cents > 0 ? (
        <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="h-1 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
          <View className="h-full rounded-full bg-mint-600 dark:bg-mint-400" style={{ width: `${item.ratio * 100}%`, ...(color ? { backgroundColor: color } : {}) }} />
        </View>
      ) : null}
    </>
  );
  return hasPositions ? (
    <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
      accessibilityHint={expanded === undefined ? 'Shows the holdings that contribute to this amount' : 'Shows the value by account'}
      onPress={() => open(item.key, item.label)}
      className={`min-h-12 gap-1.5 rounded-xl px-2 py-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>{content}</Pressable>
  ) : <View className="min-h-12 gap-1.5 px-2 py-2">{content}</View>;
}

function PriceCoverage({ exposure, currency, open }: { exposure: Exposure; currency: string; open: OpenPositions }) {
  const { dates, cash, hasCashEntries, byCurrency, accountsWithoutValue, accountsAboveBalance } = exposure;
  const dateLabel = dates.oldest && dates.newest
    ? dates.oldest === dates.newest ? `Prices dated ${formatFullDate(dates.newest)}`
      : `Prices from ${formatFullDate(dates.oldest)} to ${formatFullDate(dates.newest)}`
    : 'No usable price dates in this view.';
  return (
    <Card className="min-w-0 gap-4 p-4 sm:p-5 lg:flex-[0.73]">
      <View className="gap-1">
        <Text accessibilityRole="header" aria-level={2} className={heading}>Valuation coverage</Text>
        <Text className={muted}>{dateLabel}</Text>
      </View>
      {dates.recentRatio !== null ? (
        <View className="gap-1.5">
          <View className="flex-row flex-wrap items-baseline justify-between gap-x-2">
            <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Value priced within {STALE_HOLDING_PRICE_DAYS} days</Text>
            <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{ratioLabel(dates.recentRatio)}</Text>
          </View>
          <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="h-2 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
            <View className="h-full rounded-full bg-mint-600 dark:bg-mint-400" style={{ width: `${dates.recentRatio * 100}%` }} />
          </View>
        </View>
      ) : null}
      {dates.staleIds.length || dates.zeroPriceIds.length || dates.excludedIds.length ? (
        <View className="flex-row flex-wrap gap-1.5">
          {dates.staleIds.length ? <Button variant="secondary" label={`Older prices (${dates.staleIds.length})`} onPress={() => open('price:older', 'Older prices')} /> : null}
          {dates.zeroPriceIds.length ? <Button variant="secondary" label={`Entered zero prices (${dates.zeroPriceIds.length})`}
            onPress={() => open('price:zero', 'Entered zero prices')} /> : null}
          {dates.excludedIds.length ? <Button variant="secondary" label={`Excluded price records (${dates.excludedIds.length})`}
            onPress={() => open('price:excluded', 'Excluded price records')} /> : null}
        </View>
      ) : null}
      {dates.excludedIds.length ? <Text className={muted}>Exposure excludes dates after today, unusable dates, or amounts that can’t be represented exactly.</Text> : null}

      <View className="gap-1.5 border-t border-ink-100 pt-3 dark:border-ink-800">
        <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Recorded cash</Text>
        {cash ? <ExposureRow item={cash} currency={currency} color={ASSET_COLORS.cash} open={open} /> : (
          <Text className={muted}>{hasCashEntries ? 'Entered cash has no positive value.' : 'No cash positions entered in this currency.'}</Text>
        )}
        <Text className={muted}>Only positions entered as Cash count here. Gaps against account balances can also come from unentered holdings or different dates.</Text>
      </View>

      {accountsWithoutValue > 0 || accountsAboveBalance > 0 ? (
        <View className="gap-1 border-t border-ink-100 pt-3 dark:border-ink-800">
          {accountsWithoutValue > 0 ? <Text className={muted}>{accountsWithoutValue} {accountsWithoutValue === 1 ? 'account has' : 'accounts have'} a positive {currency} balance with no positive entered value.</Text> : null}
          {accountsAboveBalance > 0 ? <Text className={muted}>Entered value exceeds the {currency} balance in {accountsAboveBalance} {accountsAboveBalance === 1 ? 'account' : 'accounts'}.</Text> : null}
        </View>
      ) : null}
      {byCurrency.length ? <Text className={muted}>Shown separately by currency · {byCurrency.map((item) => `${item.currency} (${item.count})`).join(', ')}</Text> : null}
      <Text className={muted}>Each saved position has an entered price. The value of holdings you haven’t entered is unknown.</Text>
    </Card>
  );
}

export function HoldingExposure({ exposure, currency, scopeLabel, ready, onOpen }: {
  exposure: Exposure; currency: string; scopeLabel: string; ready: boolean; onOpen: OpenPositions;
}) {
  const [lens, setLens] = useState<Lens>('Investments');
  const [limit, setLimit] = useState(5);
  const [expanded, setExpanded] = useState<string>();
  const [planning, setPlanning] = useState(false);
  const plannerTrigger = useRef<View>(null);
  const entries: (Item & { color?: string })[] = lens === 'Asset classes'
    ? exposure.allocation.map((item) => ({ ...item, color: ASSET_COLORS[item.assetClass] }))
    : lens === 'Accounts' ? exposure.accountShares.map((item) => {
      const balance = item.balanceCents;
      const comparison = balance !== null && balance > 0
        ? item.cents > balance ? ' · entered value above balance' : ` · ${ratioLabel(item.cents / balance)} entered`
        : '';
      const detail = balance !== null ? `${formatHoldingMoney(balance, currency)} account balance${comparison}`
        : item.balanceCurrency === currency ? 'Account balance unavailable' : `Account balance in ${item.balanceCurrency}`;
      return { ...item, detail };
    })
    : lens === 'Investments' ? exposure.securities : exposure.overlaps;
  const hasMore = entries.length > limit || (lens === 'Overlap' &&
    (exposure.aliases.length > limit || exposure.currencyOverlap.length > limit));
  const detail = lens === 'Investments'
    ? exposure.securities.length >= 3 ? `The three largest investments account for ${ratioLabel(exposure.topThreeRatio)} of entered value, including recorded cash in the total.`
      : 'Investments are ranked by their share of entered value.'
    : lens === 'Asset classes' ? 'Asset classes come from the positions you entered.'
    : lens === 'Accounts' ? 'Each share uses entered value. Account balances are shown in their original currency.'
    : 'Matching names, tickers and asset classes are grouped within a currency. Funds are shown as individual investments.';
  return (
    <View className="gap-4 lg:flex-row lg:items-start">
      <Card className="min-w-0 gap-3 p-4 sm:p-5 lg:flex-1">
        <View className="flex-row flex-wrap items-start justify-between gap-2">
          <View className="min-w-0 gap-1">
            <Text accessibilityRole="header" aria-level={2} className={heading}>Portfolio exposure</Text>
            <Text className={muted}>{formatHoldingMoney(exposure.total, currency)} in dated {currency} positions</Text>
          </View>
          {exposure.total > 0 ? <Button ref={plannerTrigger} label="Compare allocation targets" variant="secondary"
            disabled={!ready} onPress={() => setPlanning(true)} /> : null}
        </View>
        <View accessibilityRole="radiogroup" accessibilityLabel="Exposure view" className="flex-row flex-wrap gap-1 rounded-xl bg-ink-50 p-1 dark:bg-ink-950"
          {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
          {views.map((view) => (
            <Pressable key={view} accessibilityRole="radio" accessibilityState={{ checked: lens === view }} aria-checked={lens === view}
              tabIndex={Platform.OS === 'web' ? (lens === view ? 0 : -1) : undefined}
              onPress={() => { setLens(view); setLimit(5); setExpanded(undefined); }}
              className={`min-h-11 flex-grow basis-[46%] items-center justify-center rounded-lg px-2 sm:basis-auto ${focus} ${lens === view ? 'bg-white dark:bg-ink-800' : ''}`}>
              <Text className={`text-xs font-semibold ${lens === view ? 'text-mint-800 dark:text-mint-200' : 'text-ink-700 dark:text-ink-300'}`}>{view}</Text>
            </Pressable>
          ))}
        </View>
        <Text className={muted}>{detail}</Text>
        {lens === 'Investments' && exposure.overlaps.length ? (
          <Text className={muted}>{ratioLabel(exposure.overlapRatio)} of entered value is in investments held across multiple accounts.</Text>
        ) : null}
        {lens === 'Overlap' && exposure.overlaps.length ? (
          <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1 rounded-xl bg-ink-50 px-3 py-2 dark:bg-ink-950">
            <Text className="text-sm font-medium text-ink-800 dark:text-ink-200">Held across accounts</Text>
            <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">
              {formatHoldingMoney(exposure.overlapCents, currency)} · {ratioLabel(exposure.overlapRatio)} of entered value
            </Text>
          </View>
        ) : null}
        {lens === 'Asset classes' && exposure.allocation.length ? (
          <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants" className="h-4 flex-row overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
            {exposure.allocation.map(({ assetClass, ratio }) => (
              <View key={assetClass} style={{ width: `${ratio * 100}%`, backgroundColor: ASSET_COLORS[assetClass] }} />
            ))}
          </View>
        ) : null}
        {entries.length ? (
          <View>
            {entries.slice(0, limit).map((item) => {
              const subtitle = [item.detail, item.accountCount > 1 ? `${item.accountCount} accounts` : null].filter(Boolean).join(' · ');
              if (lens !== 'Overlap') return <ExposureRow key={item.key} item={item} currency={currency} detail={subtitle}
                color={item.color} open={onOpen} />;
              const open = expanded === item.key;
              return (
                <View key={item.key}>
                  <ExposureRow item={item} currency={currency} detail={subtitle} expanded={open}
                    open={() => setExpanded(open ? undefined : item.key)} />
                  {open ? (
                    <View className="gap-1 rounded-xl bg-ink-50 p-2 dark:bg-ink-950/70">
                      <Text accessibilityRole="header" aria-level={3} className="px-2 text-xs font-semibold text-ink-700 dark:text-ink-300">Entered value by account</Text>
                      {exposure.overlapAccounts.get(item.key)?.map((account) => (
                        <Pressable key={account.key} accessibilityRole="button" accessibilityHint={`Shows ${item.label} positions in this account`}
                          onPress={() => onOpen(account.key, `${item.label} · ${account.label}`)}
                          className={`min-h-11 flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1 rounded-lg px-2 py-1.5 hover:bg-white dark:hover:bg-ink-800 ${focus}`}>
                          <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{account.label}</Text>
                          <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{formatHoldingMoney(account.cents, currency)}</Text>
                        </Pressable>
                      ))}
                      <Button label="View all matching positions" variant="ghost" className="self-start"
                        onPress={() => onOpen(item.key, item.label)} />
                    </View>
                  ) : null}
                </View>
              );
            })}
          </View>
        ) : <Text className={muted}>{lens === 'Overlap' ? 'No matching investments have entered value in multiple accounts in this view.'
          : lens === 'Investments' ? 'No positive non-cash positions to rank.' : 'No positive entered value to show here.'}</Text>}
        {lens === 'Overlap' && exposure.aliases.length ? (
          <View className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Same ticker, separate entries</Text>
            <Text className={muted}>These entries differ by name or asset class, so each is kept separate.</Text>
            {exposure.aliases.slice(0, limit).map((item) => (
              <Button key={item.key} label={`${item.ticker} · ${item.positionIds.length} entries · ${item.accountCount} ${item.accountCount === 1 ? 'account' : 'accounts'}`} variant="secondary" className="self-start"
                onPress={() => onOpen(item.key, `${item.ticker} entries`)} />
            ))}
          </View>
        ) : null}
        {lens === 'Overlap' && exposure.currencyOverlap.length ? (
          <Text className={muted}>Tickers also entered in other currencies · {exposure.currencyOverlap.slice(0, limit).map(({ ticker, currencies }) => `${ticker} (${currencies.join(', ')})`).join(' · ')}</Text>
        ) : null}
        {hasMore ? <Button variant="ghost" label="Show more" className="self-start" onPress={() => setLimit(limit + 5)} /> : null}
      </Card>
      <PriceCoverage exposure={exposure} currency={currency} open={onOpen} />
      {planning && exposure.total > 0 ? (
        <HoldingAllocationPlanner exposure={exposure} currency={currency} scopeLabel={scopeLabel}
          visible={ready} opener={plannerTrigger} close={() => setPlanning(false)} />
      ) : null}
    </View>
  );
}
