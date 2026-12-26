import { useRef, useState } from 'react';
import { AccessibilityInfo, Linking, Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  ECB_REFERENCE_RATES_URL, MAX_REFERENCE_AGE_DAYS, NET_WORTH_CURRENCIES,
  estimateNetWorth, formatFullDate, formatMoney, readReferenceRates, worthByCurrency,
  type AccountRow, type NetWorthEstimate, type ProfileRow, type ReferenceRateSet,
} from '@mintea/core';

import { useClient } from '../../lib/auth';
import { useTheme } from '../../lib/theme';
import { useReportingDate } from '../../lib/useReportingDate';
import { Button, Card, DecorativeIcon, Money } from '../ui';
import { CurrencyList } from '../ManualCurrencyPicker';
import { HistoricalNetWorth } from './HistoricalNetWorth';

const hint = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const small = 'text-xs leading-5 text-ink-600 dark:text-ink-400';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

function unavailable(result: NetWorthEstimate) {
  switch (result.kind) {
    case 'unsupported': return `Mintea can’t estimate ${result.currencies.join(', ')} yet. Balances stay in their original currencies.`;
    case 'missing': return `Missing rates for ${result.currencies.join(', ')}. A combined total needs every rate.`;
    case 'stale': return `The last rates are from ${formatFullDate(result.publishedOn)}. Estimates need rates no more than ${MAX_REFERENCE_AGE_DAYS} days old.`;
    case 'limit': return 'One or more amounts exceed the range Mintea can calculate accurately.';
    case 'empty': return 'No accounts are included in net worth. Open an account below to change its settings.';
    case 'unavailable': return 'Mintea couldn’t verify every balance and rate.';
    case 'estimated': return null;
  }
}

function RateDetails({ rates, codes }: { rates: ReferenceRateSet; codes: string[] }) {
  const [expanded, setExpanded] = useState(false);
  const [linkFailed, setLinkFailed] = useState(false);
  const { colors } = useTheme();
  return (
    <View className="gap-1">
      <Pressable accessibilityRole="button" accessibilityLabel={`ECB reference rates, ${formatFullDate(rates.publishedOn)}`}
        accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => setExpanded(!expanded)}
        className={`min-h-11 flex-row items-center justify-between gap-2 rounded-xl ${focus}`}>
        <View className="min-w-0 flex-1 flex-row flex-wrap items-center gap-x-2">
          <Text className="text-sm font-semibold text-mint-700 dark:text-mint-300">ECB reference rates</Text>
          <Text className={small}>{formatFullDate(rates.publishedOn)}</Text>
        </View>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} />
      </Pressable>
      {expanded ? (
        <View className="gap-2 rounded-2xl bg-ink-50 px-4 pt-3 dark:bg-ink-950">
          <Text className={hint}>The European Central Bank publishes units per euro. For each balance, Mintea divides by its currency’s rate and multiplies by the display rate.</Text>
          {codes.filter((code) => code !== 'EUR').map((code) => (
            <Text key={code} className="text-sm font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
              1 EUR = {rates.rates[code]} {code}
            </Text>
          ))}
          <Text className={hint}>Mintea rounds the combined total once. Your accounts, plans and recorded amounts stay the same. Estimates are for information only.</Text>
          <Pressable accessibilityRole="link" className={`min-h-11 flex-row items-center gap-1.5 rounded-lg ${focus}`}
            {...(Platform.OS === 'web'
              ? { href: ECB_REFERENCE_RATES_URL, hrefAttrs: { target: '_blank', rel: 'noopener noreferrer' } }
              : { onPress: () => {
                  setLinkFailed(false);
                  void Linking.openURL(ECB_REFERENCE_RATES_URL).catch(() => setLinkFailed(true));
                } })}>
            <Text className="shrink text-sm font-semibold text-mint-700 dark:text-mint-300">View the ECB source</Text>
            <DecorativeIcon name="open-outline" color={colors.accent} size={16} />
          </Pressable>
          {linkFailed ? <Text accessibilityRole="alert" className={hint}>Couldn’t open the ECB website. Try again later.</Text> : null}
        </View>
      ) : null}
    </View>
  );
}

/** A separate, read-only projection. Currency selection is local to this view.
 * Never send account amounts or identifiers to the rate provider. */
export function CombinedNetWorth({ accounts, profile }: {
  accounts: AccountRow[];
  profile: Pick<ProfileRow, 'id' | 'currency' | 'timezone' | 'household_id'>;
}) {
  const client = useClient();
  const { colors } = useTheme();
  const asOf = useReportingDate(profile.timezone);
  const balance = worthByCurrency(accounts, profile.household_id, profile.id);
  const codes = balance.kind === 'ready' ? balance.totals.map((row) => row.currency) : [];
  const [choice, setChoice] = useState<string | null>(null);
  const display = choice ?? [profile.currency, ...codes].find((code) => NET_WORTH_CURRENCIES.includes(code)) ?? 'USD';
  const supported = codes.length > 0 && codes.every((code) => NET_WORTH_CURRENCIES.includes(code));
  const rates = useQuery({
    queryKey: ['ecb-reference-rates', profile.id, profile.household_id, asOf],
    queryFn: ({ signal }) => readReferenceRates(client, asOf, signal),
    enabled: supported,
    staleTime: 5 * 60_000,
    retry: 1,
  });
  const result = estimateNetWorth(balance, display, asOf, rates.isSuccess && !rates.isPaused ? rates.data : null);
  const [width, setWidth] = useState(0);
  const quote = result.kind === 'estimated' ? result : null;
  const [choosing, setChoosing] = useState(false);
  const [showHistory, setShowHistory] = useState(false);
  const toggle = useRef<View>(null);
  const historyToggle = useRef<View>(null);
  function closeHistory() {
    setShowHistory(false);
    if (!historyToggle.current) return;
    if (Platform.OS === 'web') historyToggle.current.focus();
    else AccessibilityInfo.sendAccessibilityEvent(historyToggle.current, 'focus');
  }
  function close() {
    setChoosing(false);
    if (Platform.OS === 'web') toggle.current?.focus();
  }
  const message = !supported ? unavailable(result)
    : rates.isPaused ? 'Reconnect to check the latest reference rates.'
    : rates.isError ? 'Couldn’t check the latest reference rates.'
    : rates.isPending ? 'Checking reference rates…'
    : !rates.data ? 'No published rates are available here yet.'
    : unavailable(result);
  const retry = supported && (rates.isError || result.kind === 'stale' || result.kind === 'missing' || result.kind === 'unavailable');

  return (
    <Card className="gap-3 p-4 sm:gap-4 sm:p-6">
      <View className="gap-1" {...(choosing && Platform.OS === 'web' ? {
        onKeyDown: (event: { key: string; stopPropagation(): void; preventDefault(): void }) => {
          if (event.key !== 'Escape') return;
          event.preventDefault();
          event.stopPropagation();
          close();
        },
      } : {})}>
        <View className="flex-row flex-wrap items-center justify-between gap-x-2 gap-y-1">
          <Text accessibilityRole="header" aria-level={2} className="max-w-full text-sm font-medium text-ink-600 dark:text-ink-300">
            {quote ? 'Estimated net worth' : 'Net worth by currency'}
          </Text>
          {supported ? (
            <Pressable ref={toggle} accessibilityRole="button" accessibilityLabel={`Choose estimate currency, ${display}`}
              accessibilityState={{ expanded: choosing }} aria-expanded={choosing} onPress={() => setChoosing(!choosing)}
              className={`min-h-11 flex-row items-center gap-1.5 rounded-full bg-mint-50 px-3.5 hover:bg-mint-100 dark:bg-mint-950 dark:hover:bg-mint-900 ${focus}`}>
              <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">{display}</Text>
              <DecorativeIcon name={choosing ? 'chevron-up' : 'chevron-down'} size={15} color={colors.accent} />
            </Pressable>
          ) : null}
        </View>
        {choosing && supported ? (
          <CurrencyList value={display} first={codes} currencies={NET_WORTH_CURRENCIES}
            onSelect={(code) => { setChoice(code); close(); }} />
        ) : null}
        <View accessibilityLiveRegion="polite" className="gap-1.5" onLayout={(event) => setWidth(event.nativeEvent.layout.width)}>
          {quote ? <Money cents={quote.cents} currency={display} size="xl"
            className={width && formatMoney(quote.cents, { currency: display }).length * 20 > width
              ? 'text-[28px] leading-9 tracking-[-0.9px]' : 'tracking-[-1.3px]'} /> : null}
          {message ? <Text className={hint}>{message}</Text> : null}
          {retry && !rates.isPending && !rates.isPaused ? (
            <Button label="Check rates again" variant="secondary" className="self-start" loading={rates.isFetching}
              onPress={() => { void rates.refetch(); }} />
          ) : null}
          {balance.kind === 'ready' ? (
            <Text className={small}>
              {balance.included} {balance.included === 1 ? 'account' : 'accounts'} included
              {balance.hidden ? ` (${balance.hidden} hidden)` : ''}{balance.excluded ? ` · ${balance.excluded} excluded` : ''}
            </Text>
          ) : null}
        </View>
      </View>
      {balance.kind === 'ready' ? (
        <View className="gap-2">
          <View className="h-px bg-ink-200 dark:bg-ink-800" />
          <View className="flex-row flex-wrap justify-between gap-x-2">
            <Text className={small}>Original balances</Text>
            {quote ? <Text className={small}>Value in {display}</Text> : null}
          </View>
          {balance.totals.map((row, index) => (
            <View key={row.currency} accessible accessibilityLabel={quote
              ? `${row.currency} balance ${formatMoney(row.cents, { currency: row.currency })}, worth ${formatMoney(quote.contributions[index]!.convertedCents, { currency: display })} in ${display}`
              : `${row.currency} balance ${formatMoney(row.cents, { currency: row.currency })}`}
              className="flex-row flex-wrap items-center justify-between gap-x-3 gap-y-1">
              <View className="max-w-full flex-row flex-wrap items-center gap-x-2">
                <Text className="w-8 text-sm font-medium text-ink-600 dark:text-ink-300">{row.currency}</Text>
                <Money cents={row.cents} currency={row.currency} size="sm" />
              </View>
              {quote ? <Money cents={quote.contributions[index]!.convertedCents} currency={display} size="sm" /> : null}
            </View>
          ))}
          {quote?.roundingCents ? (
            <View className="flex-row flex-wrap items-center justify-between gap-1">
              <Text className={hint}>Rounding difference</Text>
              <Money cents={quote.roundingCents} currency={display} size="sm" />
            </View>
          ) : null}
        </View>
      ) : null}
      {quote && rates.data ? <RateDetails rates={rates.data} codes={[...new Set([...codes, display])]} /> : null}
      {supported ? (
        <View className="gap-1 border-t border-ink-200 pt-1 dark:border-ink-800">
          <Pressable ref={historyToggle} accessibilityRole="button" accessibilityState={{ expanded: showHistory }} aria-expanded={showHistory}
            onPress={() => setShowHistory(!showHistory)} className={`min-h-11 flex-row items-center justify-between gap-2 rounded-lg ${focus}`}>
            <Text className="min-w-0 shrink text-sm font-semibold text-mint-700 dark:text-mint-300">Compare past dates</Text>
            <DecorativeIcon name={showHistory ? 'chevron-up' : 'chevron-down'} size={16} color={colors.accent} />
          </Pressable>
          {showHistory ? <HistoricalNetWorth key={`${profile.id}:${profile.household_id}`} accounts={accounts} viewerId={profile.id} onClose={closeHistory}
            householdId={profile.household_id} asOf={asOf} display={display} /> : null}
        </View>
      ) : null}
    </Card>
  );
}
