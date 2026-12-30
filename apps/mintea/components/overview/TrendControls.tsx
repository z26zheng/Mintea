import { useEffect, useId, useRef, useState, type ComponentProps, type ReactNode } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { FINANCIAL_METRIC_DEFINITIONS, FINANCIAL_METRICS, type FinancialMetric } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { movePickerFocus } from '../../lib/choiceKeyboard';
import type { FinancialChartType } from '../FinancialChart';

const chartTypes = [
  { key: 'line', icon: 'trending-up-outline', label: 'Line chart' },
  { key: 'bar', icon: 'bar-chart-outline', label: 'Bar chart' },
] as const;
const descriptions: Record<FinancialMetric, [icon: ComponentProps<typeof Ionicons>['name'], description: string]> = {
  netWorth: ['wallet-outline', 'Assets less what you owe'],
  cash: ['cash-outline', 'Balances in cash accounts'],
  assets: ['layers-outline', 'Value of the assets you track'],
  liabilities: ['card-outline', 'Outstanding debt and credits'],
  cashFlow: ['swap-horizontal-outline', 'Posted income less spending'],
};
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';
const web = Platform.OS === 'web';

type Panel = 'metric' | 'currency';
export type TrendDisplay = { metric: FinancialMetric; chart: FinancialChartType };

export function CombinedBalanceLink({ onPress }: { onPress: () => void }) {
  const { colors } = useTheme();
  return (
    <Pressable accessibilityRole="button" accessibilityLabel="All currencies in Accounts" onPress={onPress}
      className={`min-h-11 max-w-full flex-row items-center gap-2 rounded-xl px-3 py-2 hover:bg-mint-50 dark:hover:bg-mint-950 ${focus}`}>
      <Ionicons name="globe-outline" color={colors.accent} size={18} accessible={false} aria-hidden />
      <Text className="min-w-0 shrink text-sm font-semibold text-mint-800 dark:text-mint-200">All currencies in Accounts</Text>
      <Ionicons name="arrow-forward" color={colors.accent} size={16} accessible={false} aria-hidden />
    </Pressable>
  );
}

export function TrendControls({
  display, onDisplay, currency, currencies, onCurrency, onCombined, onWidth, ranges, balanceAction,
}: {
  display: TrendDisplay;
  onDisplay: (next: TrendDisplay, opener?: View | null) => void;
  currency: string;
  currencies: string[];
  onCurrency: (code: string) => void;
  onCombined?: () => void;
  onWidth: (width: number) => void;
  ranges?: ReactNode;
  balanceAction?: ReactNode;
}) {
  const { colors } = useTheme();
  const { metric, chart } = display;
  const id = useId();
  const [panel, setPanel] = useState<Panel | null>(null);
  const metricTrigger = useRef<View>(null);
  const currencyTrigger = useRef<View>(null);
  const selected = useRef<View>(null);
  const restoreNativeOptionsFocus = useRef(false);
  const definition = FINANCIAL_METRIC_DEFINITIONS[metric];
  const multiple = currencies.length > 1;
  const toggle = (name: Panel) => setPanel((previous) => previous === name ? null : name);
  function close() {
    if (web) (panel === 'currency' && multiple ? currencyTrigger : metricTrigger).current?.focus();
    setPanel(null);
  }
  function chooseDisplay(next: TrendDisplay) {
    restoreNativeOptionsFocus.current = !web;
    close();
    if (next.metric !== metric || next.chart !== chart) onDisplay(next, metricTrigger.current);
  }
  useEffect(() => {
    if (!panel) {
      if (restoreNativeOptionsFocus.current && metricTrigger.current) {
        AccessibilityInfo.sendAccessibilityEvent(metricTrigger.current, 'focus');
      }
      restoreNativeOptionsFocus.current = false;
      return;
    }
    if (panel === 'currency' && !multiple) {
      setPanel(null);
      if (web) metricTrigger.current?.focus();
    } else if (web) selected.current?.focus();
  }, [multiple, panel]);

  const metricButton = (
    <Pressable ref={metricTrigger} accessibilityRole="button" accessibilityLabel={`Chart options, ${definition.label}`}
      accessibilityState={{ expanded: panel === 'metric' }} aria-expanded={panel === 'metric'}
      aria-controls={panel === 'metric' ? id : undefined} onPress={() => toggle('metric')}
      className={`min-h-[44px] android:min-h-[48px] min-w-0 max-w-full flex-row items-center gap-1.5 rounded-xl px-1 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
      <Text className="min-w-0 shrink text-lg font-semibold tracking-tight text-ink-900 dark:text-ink-50">{definition.label}</Text>
      <Ionicons name={panel === 'metric' ? 'chevron-up' : 'chevron-down'} color={colors.textMuted} size={16} accessible={false} aria-hidden />
    </Pressable>
  );

  return (
    <View {...(web && panel ? {
      onKeyDown: (event: { key: string; preventDefault(): void; stopPropagation(): void }) => {
        if (event.key !== 'Escape') return;
        event.preventDefault();
        event.stopPropagation();
        close();
      },
      onBlur: (event: { currentTarget: unknown }) => {
        if ('relatedTarget' in event && event.relatedTarget instanceof Node &&
            event.currentTarget instanceof HTMLElement && !event.currentTarget.contains(event.relatedTarget)) setPanel(null);
      },
    } : {})}>
      <View className={`flex-row flex-wrap items-center gap-1 px-3 sm:px-4 ${ranges ? 'mb-3' : 'justify-between sm:mb-1'}`}
        onLayout={(event) => onWidth(event.nativeEvent.layout.width)}>
        {web ? (
          <View accessibilityRole="header" aria-level={2} accessibilityLabel={definition.label} className="min-w-0 max-w-full">
            {metricButton}
          </View>
        ) : metricButton}
        {multiple ? (
          <Pressable ref={currencyTrigger} accessibilityRole="button" accessibilityLabel={`Overview currency, ${currency}`}
            aria-controls={panel === 'currency' ? id : undefined}
            accessibilityState={{ expanded: panel === 'currency' }} aria-expanded={panel === 'currency'}
            onPress={() => toggle('currency')} className={`min-h-[44px] android:min-h-[48px] max-w-full items-center justify-center rounded-full ${focus}`}>
            <View className={`flex-row items-center gap-1 rounded-full px-2.5 py-2 ${panel === 'currency' ? 'bg-mint-100 dark:bg-mint-900' : 'bg-ink-50 hover:bg-ink-100 dark:bg-ink-800 dark:hover:bg-ink-700'}`}>
              <Text className="text-xs font-semibold text-ink-700 dark:text-ink-100">{currency}</Text>
              <Ionicons name={panel === 'currency' ? 'chevron-up' : 'chevron-down'} size={13} color={colors.textMuted} accessible={false} aria-hidden />
            </View>
          </Pressable>
        ) : currency !== 'USD' ? (
          <Text className="text-sm font-semibold text-ink-600 dark:text-ink-300">{currency}</Text>
        ) : null}
        {balanceAction}
        {ranges ? <View className="ml-auto max-w-full">{ranges}</View> : null}
      </View>
      {panel === 'metric' ? (
        <View key="metric" nativeID={id} role="group" accessibilityLabel="Chart options"
          {...(web ? { onKeyDown: movePickerFocus } : {})}
          className="mx-3 mb-3 gap-1 rounded-2xl bg-ink-50 p-1.5 dark:bg-ink-950">
          <View role="group" accessibilityLabel="Chart style"
            {...(web ? { onKeyDown: movePickerFocus } : {})}
            className="mb-1 flex-row flex-wrap items-center gap-1 border-b border-ink-200 pb-2 dark:border-ink-800">
            {chartTypes.map(({ key, icon, label }) => (
              <Pressable key={key} accessibilityRole="button" accessibilityLabel={label}
                ref={key === chart ? selected : undefined}
                aria-pressed={chart === key} accessibilityState={{ selected: chart === key }}
                onPress={() => chooseDisplay({ metric, chart: key })}
                className={`min-h-11 max-w-full flex-row items-center gap-2 rounded-lg border px-3 py-2 ${focus} ${chart === key
                  ? 'border-mint-200 bg-white dark:border-mint-800 dark:bg-ink-800' : 'border-transparent hover:bg-ink-100 dark:hover:bg-ink-900'}`}>
                <Ionicons name={icon} color={chart === key ? colors.accent : colors.textMuted} size={17} accessible={false} aria-hidden />
                <Text className="min-w-0 shrink text-sm font-semibold text-ink-800 dark:text-ink-100 web:[overflow-wrap:anywhere]">{label}</Text>
              </Pressable>
            ))}
          </View>
          {FINANCIAL_METRICS.map((option) => (
            <Pressable key={option} accessibilityRole="button"
              accessibilityLabel={`${FINANCIAL_METRIC_DEFINITIONS[option].label}. ${descriptions[option][1]}`}
              aria-pressed={option === metric} accessibilityState={{ selected: option === metric }}
              onPress={() => chooseDisplay({ metric: option, chart })}
              className={`min-h-11 flex-row items-center gap-3 rounded-xl px-3 py-2 ${focus} ${option === metric ? 'bg-white shadow-sm dark:bg-ink-800' : 'hover:bg-ink-100 dark:hover:bg-ink-900'}`}>
              <Ionicons name={descriptions[option][0]} color={option === metric ? colors.accent : colors.textMuted} size={18} accessible={false} aria-hidden />
              <View className="min-w-0 flex-1 flex-row flex-wrap items-baseline gap-x-3 gap-y-0.5">
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{FINANCIAL_METRIC_DEFINITIONS[option].label}</Text>
                <Text className="min-w-0 shrink text-xs leading-4 text-ink-600 dark:text-ink-300">{descriptions[option][1]}</Text>
              </View>
              {option === metric ? <Ionicons name="checkmark" color={colors.accent} size={18} accessible={false} aria-hidden /> : null}
            </Pressable>
          ))}
        </View>
      ) : panel === 'currency' && multiple ? (
        <View key="currency" nativeID={id} className="mx-3 mb-3 gap-1.5 rounded-2xl bg-ink-50 p-2 dark:bg-ink-950">
          <Text className="px-2 pt-1 text-xs leading-5 text-ink-600 dark:text-ink-300">
            Choose a currency for balances, trends and monthly totals. Activity and bills show all currencies.
          </Text>
          <View role="group" accessibilityLabel="Choose a currency" className="flex-row flex-wrap gap-1"
            {...(web ? { onKeyDown: movePickerFocus } : {})}>
            {currencies.map((code) => (
              <Pressable key={code} accessibilityRole="button" accessibilityLabel={code} aria-pressed={code === currency}
                ref={code === currency ? selected : undefined}
                accessibilityState={{ selected: code === currency }}
                onPress={() => { onCurrency(code); close(); }}
                className={`min-h-11 min-w-11 flex-row items-center justify-center gap-1.5 rounded-xl px-3 ${focus} ${code === currency ? 'bg-white shadow-sm dark:bg-ink-800' : 'hover:bg-ink-100 dark:hover:bg-ink-900'}`}>
                <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{code}</Text>
                {code === currency ? <Ionicons name="checkmark" color={colors.accent} size={16} accessible={false} aria-hidden /> : null}
              </Pressable>
            ))}
          </View>
          {onCombined ? (
            <View className="items-start border-t border-ink-200 pt-1 dark:border-ink-800">
              <CombinedBalanceLink onPress={() => { close(); onCombined(); }} />
            </View>
          ) : null}
        </View>
      ) : null}
    </View>
  );
}
