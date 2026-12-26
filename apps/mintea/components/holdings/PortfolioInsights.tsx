import { Pressable, Text, View } from 'react-native';
import {
  formatHoldingMoney, STALE_HOLDING_PRICE_DAYS, type summarizeInvestmentHoldings,
} from '@mintea/core';

import { Card } from '../ui';

export type Portfolio = ReturnType<typeof summarizeInvestmentHoldings>;
export type HoldingFilter =
  | { kind: 'exposure'; key: string; label: string }
  | { kind: 'position'; id: string; label: string }
  | { kind: 'basis'; label: string };

const percent = new Intl.NumberFormat('en-US', { style: 'percent', maximumFractionDigits: 1 });
export const ratioLabel = (ratio: number) => ratio > 0 && ratio < 0.001 ? '<0.1%' : percent.format(ratio);

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const drilldown = 'min-h-11 rounded-xl focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

export function PortfolioInsights({
  portfolio, currency, onFilter,
}: { portfolio: Portfolio; currency: string; onFilter: (filter: HoldingFilter) => void }) {
  const {
    positions, pricedPositionCount, currentValueCents, staleCount, knownBasisCount, knownGainCents, knownBasisCents,
    knownValueCents, knownValueRatio, knownGainRatio, largestGain, largestLoss,
  } = portfolio;
  return (
    <>
      <View className="gap-4 lg:flex-row">
        <Card className="min-w-0 justify-between gap-5 border-mint-950 bg-mint-950 p-5 dark:border-mint-800 dark:bg-mint-950 sm:p-6 lg:flex-[1.08]">
          <View>
            <Text accessibilityRole="header" aria-level={2} className="text-sm font-medium text-mint-200">Estimated holdings value · {currency}</Text>
            <Text className="mt-1 text-4xl font-semibold tracking-[-1.25px] text-white sm:text-[46px] sm:leading-[54px]">
              {pricedPositionCount > 0 ? formatHoldingMoney(currentValueCents, currency) : 'No usable prices'}
            </Text>
            <Text className="mt-1 text-sm text-mint-100">
              {pricedPositionCount === positions.length
                ? `${positions.length.toLocaleString()} ${positions.length === 1 ? 'entered position' : 'entered positions'} · Manually dated prices`
                : `${pricedPositionCount.toLocaleString()} of ${positions.length.toLocaleString()} positions included`}
            </Text>
            {staleCount > 0 ? <Text className="mt-1 text-sm text-amber-200">
              {`Includes ${staleCount.toLocaleString()} ${staleCount === 1 ? 'price' : 'prices'} older than ${STALE_HOLDING_PRICE_DAYS} days.`}
            </Text> : null}
          </View>
        </Card>

        <Card className="min-w-0 gap-3 p-5 sm:p-6 lg:flex-1">
          <Text accessibilityRole="header" aria-level={2} className="text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">Unrealized gain / loss</Text>
          {knownGainCents === null ? (
            <Text className={muted}>{pricedPositionCount > 0 ? 'Add the total purchase cost of the shares or units you still hold to estimate a gain or loss.'
              : 'Review the recorded prices before estimating a gain or loss.'}</Text>
          ) : (
            <>
              <View className="flex-row flex-wrap items-baseline gap-x-3">
                <Text className={`text-xl font-semibold tabular-nums ${knownGainCents < 0 ? 'text-negative dark:text-red-400' : 'text-mint-700 dark:text-mint-300'}`}>
                  {formatHoldingMoney(knownGainCents, currency, true)}
                </Text>
                {knownGainRatio !== null && (knownGainRatio === 0 || Math.abs(knownGainRatio) >= 0.001) ? (
                  <Text className={muted}>{ratioLabel(knownGainRatio)} of entered cost</Text>
                ) : null}
              </View>
              <Text className={muted}>
                {formatHoldingMoney(knownValueCents, currency)} estimated value for positions with known basis minus {formatHoldingMoney(knownBasisCents!, currency)} in entered purchase costs.
              </Text>
              <View className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
                <Text className={muted}>
                  Cost basis for {knownBasisCount.toLocaleString()} of {pricedPositionCount.toLocaleString()} priced positions
                  {knownValueRatio === null ? '' : ` · ${ratioLabel(knownValueRatio)} of entered value`}
                </Text>
                {knownValueRatio !== null ? (
                  <View aria-hidden className="h-1.5 overflow-hidden rounded-full bg-ink-100 dark:bg-ink-800">
                    <View className="h-full rounded-full bg-mint-600" style={{ width: `${knownValueRatio * 100}%` }} />
                  </View>
                ) : null}
                <Pressable accessibilityRole="button" onPress={() => onFilter({ kind: 'basis', label: 'With cost basis' })}
                  className={`${drilldown} justify-center self-start px-2 hover:bg-ink-50 dark:hover:bg-ink-800`}>
                  <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">View positions with cost basis</Text>
                </Pressable>
              </View>
              {largestGain || largestLoss ? (
                <View className="flex-row flex-wrap gap-2">
                  {([['Largest gain', largestGain], ['Largest loss', largestLoss]] as const).map(([label, row]) => row && (
                    <Pressable key={label} accessibilityRole="button" accessibilityHint="Shows this position"
                      onPress={() => onFilter({ kind: 'position', id: row.id, label: row.name })}
                      className={`${drilldown} min-w-[130px] flex-1 gap-0.5 border border-ink-100 px-3 py-2 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800`}>
                      <Text className="text-xs text-ink-600 dark:text-ink-400">{label}</Text>
                      <Text numberOfLines={1} className="text-sm font-medium text-ink-900 dark:text-ink-50">{row.name}</Text>
                      <Text className={`text-sm font-semibold tabular-nums ${label === 'Largest loss' ? 'text-negative dark:text-red-400' : 'text-mint-700 dark:text-mint-300'}`}>
                        {formatHoldingMoney(row.gainCents!, currency, true)}
                      </Text>
                    </Pressable>
                  ))}
                </View>
              ) : null}
            </>
          )}
        </Card>
      </View>

    </>
  );
}
