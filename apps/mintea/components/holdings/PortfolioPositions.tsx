import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import {
  formatFullDate, formatHoldingMicros, formatHoldingMoney, HOLDING_ASSET_CLASSES,
  STALE_HOLDING_PRICE_DAYS, type InvestmentHoldingRow, type ValuedHolding,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { Button, Card, IconButton } from '../ui';
import { ratioLabel, type Portfolio } from './PortfolioInsights';

const muted = 'text-xs leading-5 text-ink-600 dark:text-ink-400';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const POSITION_BATCH = 12;

function Position({ row, totalCents, initiallyOpen, onEdit, onHistory, onLots }: {
  row: ValuedHolding; totalCents: number; initiallyOpen: boolean; onEdit?: () => void; onHistory: () => void; onLots?: () => void;
}) {
  const { colors } = useTheme();
  const [open, setOpen] = useState(initiallyOpen);
  const asset = HOLDING_ASSET_CLASSES.find((item) => item.value === row.asset_class);
  const age = row.priceAgeDays;
  const gainTone = (row.gainCents ?? 0) < 0 ? 'text-negative dark:text-red-400' : 'text-mint-700 dark:text-mint-300';

  return (
    <View className="border-t border-ink-100 dark:border-ink-800">
      <View className="flex-row items-center gap-1 px-3 sm:gap-2 sm:px-5">
        <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
          onPress={() => setOpen(!open)}
          className={`min-h-16 min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-1 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 sm:gap-3 ${focus}`}>
          <View aria-hidden className="hidden h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-ink-50 dark:bg-ink-800 sm:flex">
            <Text numberOfLines={1} adjustsFontSizeToFit className="px-1 text-xs font-semibold text-ink-700 dark:text-ink-200">
              {row.ticker?.slice(0, 5) || row.name.slice(0, 2).toUpperCase()}
            </Text>
          </View>
          <View className="min-w-0 flex-1">
            <Text numberOfLines={2} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{row.name}</Text>
            <Text className={muted}>{[row.ticker, asset?.label].filter(Boolean).join(' · ')}</Text>
            {age === null || age > STALE_HOLDING_PRICE_DAYS ? <Text className="text-xs text-amber-800 dark:text-amber-300">
              {age === null ? 'Price date excluded from valuation' : `Price is ${age.toLocaleString()} days old`}
            </Text> : null}
          </View>
          <View className="max-w-[46%] items-end">
            <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{age === null ? 'Value unavailable' : formatHoldingMoney(row.valueCents, row.currency)}</Text>
            {age !== null && totalCents > 0 ? <Text className={muted}>{ratioLabel(row.valueCents / totalCents)} of entered value</Text> : null}
          </View>
          <Ionicons aria-hidden accessible={false} name={open ? 'chevron-up' : 'chevron-down'} size={15} color={colors.textMuted} />
        </Pressable>
        {onEdit ? <IconButton name="pencil-outline" label={`Edit ${row.name}`} onPress={onEdit} /> : null}
      </View>
      {open ? (
        <View className="gap-3 bg-ink-50 px-4 py-3 dark:bg-ink-950 sm:px-6">
          <View className="flex-row flex-wrap gap-x-5 gap-y-3">
            <View className="min-w-[110px]">
              <Text className={muted}>Quantity</Text>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{formatHoldingMicros(row.quantity_micros)} units</Text>
            </View>
            <View className="min-w-[135px]">
              <Text className={muted}>Manual price per unit</Text>
              <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{row.currency} {formatHoldingMicros(row.unit_price_micros)}</Text>
              <Text className={muted}>As of {age === null ? row.price_as_of : formatFullDate(row.price_as_of)}</Text>
            </View>
            <View className="min-w-[110px]">
              <Text className={muted}>Entered cost basis</Text>
              {row.cost_basis_cents === null ? <Text className={muted}>Unavailable</Text> : <Text className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50">{formatHoldingMoney(row.cost_basis_cents, row.currency)}</Text>}
            </View>
            {row.gainCents !== null ? (
              <View className="min-w-[110px]">
                <Text className={muted}>Unrealized gain / loss</Text>
                <Text className={`text-sm font-semibold tabular-nums ${gainTone}`}>
                  {formatHoldingMoney(row.gainCents, row.currency, true)}
                </Text>
              </View>
            ) : null}
          </View>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Price history" variant="secondary" onPress={onHistory} />
            {onLots ? <Button label="Open purchase lots" variant="secondary" onPress={onLots} /> : null}
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function PortfolioAccount({
  item, accountLabel, positions, currency, totalCents, own, filtered, expandedPosition, onAdd, onEdit, onHistory, onLots, onScope,
}: {
  item: Portfolio['coverage'][number];
  accountLabel: string;
  positions: ValuedHolding[];
  currency: string;
  totalCents: number;
  own: boolean;
  filtered: boolean;
  expandedPosition?: string;
  onAdd: () => void;
  onEdit: (row: InvestmentHoldingRow) => void;
  onHistory: (row: InvestmentHoldingRow) => void;
  onLots?: (row: InvestmentHoldingRow) => void;
  onScope?: () => void;
}) {
  const { colors } = useTheme();
  const [visibleCount, setVisibleCount] = useState(POSITION_BATCH);
  const gap = item.balanceGapCents;
  const recorded = formatHoldingMoney(item.recordedCents, currency);
  const matchingPriced = filtered ? positions.filter(({ priceAgeDays }) => priceAgeDays !== null) : [];
  const matchingValue = matchingPriced.length > 0 ? matchingPriced.reduce((sum, position) => sum + position.valueCents, 0) : null;
  let coverageDetail = `Recorded value is in ${currency}. Account balance is in ${item.account.currency}.`;
  if (item.positions.length === 0) {
    coverageDetail = item.balanceCents !== null && Number.isSafeInteger(item.balanceCents)
      ? `${formatHoldingMoney(item.balanceCents, currency)} account balance` : 'Account balance unavailable';
  } else if (item.balanceCents !== null) {
    const balance = formatHoldingMoney(item.balanceCents, currency);
    if (item.pricedPositionCount === 0 && item.positions.length > 0) coverageDetail = `No usable prices · ${balance} account balance`;
    else if (gap === null) coverageDetail = `${recorded} entered · ${balance} account balance`;
    else if (gap < 0) coverageDetail = `${recorded} entered · ${formatHoldingMoney(-gap, currency)} above the ${balance} account balance`;
    else coverageDetail = `${recorded} entered of ${balance} account balance · ${ratioLabel(item.coverageRatio!)}`;
  }

  const accountName = (
    <Text accessibilityRole="header" aria-level={3} className="text-lg font-semibold text-ink-900 dark:text-ink-50">{accountLabel}</Text>
  );

  return (
    <Card className="overflow-hidden">
      <View className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-2 px-4 py-3 sm:px-5">
        <View className="min-w-[170px] flex-1">
          {onScope ? (
            <Pressable accessibilityRole="button" accessibilityLabel={`View holdings in ${accountLabel}`} onPress={onScope}
              className={`min-h-10 flex-row items-center gap-2 self-start rounded-lg pr-2 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
              {accountName}
              <Ionicons name="chevron-forward" size={15} color={colors.textMuted} accessible={false} aria-hidden />
            </Pressable>
          ) : accountName}
          {matchingValue !== null ? <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">
            {formatHoldingMoney(matchingValue, currency)} across {matchingPriced.length} matching {matchingPriced.length === 1 ? 'priced position' : 'priced positions'}
          </Text> : null}
          <Text className={muted}>{coverageDetail}</Text>
          {!own ? <Text className="text-xs font-medium text-ink-600 dark:text-ink-400">Shared · View only</Text> : null}
          {item.account.include_in_net_worth === false ? <Text className={muted}>Excluded from net worth</Text> : null}
        </View>
        {own && item.account.currency === currency ? <Button label="Add holding" variant="secondary" onPress={onAdd} /> : null}
      </View>
      {positions.length ? positions.slice(0, visibleCount).map((row) => (
        <Position key={`${row.id}:${row.id === expandedPosition}`} row={row} totalCents={totalCents}
          initiallyOpen={row.id === expandedPosition} onHistory={() => onHistory(row)}
          onEdit={own ? () => onEdit(row) : undefined} onLots={own && onLots ? () => onLots(row) : undefined} />
      )) : (
        <Text className={`border-t border-ink-100 px-4 py-3 dark:border-ink-800 sm:px-5 ${muted}`}>
          {own ? `No entered positions in ${currency} for this account.` : `The owner hasn’t entered positions in ${currency}.`}
        </Text>
      )}
      {positions.length > visibleCount ? (
        <View className="flex-row flex-wrap items-center justify-between gap-2 border-t border-ink-100 px-4 py-2 dark:border-ink-800 sm:px-5">
          <Text className={muted} accessibilityLiveRegion="polite">{visibleCount.toLocaleString()} of {positions.length.toLocaleString()} positions shown</Text>
          <Button label="Show more positions" variant="ghost" onPress={() => setVisibleCount((count) => count + POSITION_BATCH)} />
        </View>
      ) : null}
    </Card>
  );
}
