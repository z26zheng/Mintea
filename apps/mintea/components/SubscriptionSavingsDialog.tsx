import { useEffect, useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import { addBillDays, formatExactMoney, formatFullDate, formatShortDate } from '@mintea/core';

import { useTheme } from '../lib/theme';
import { BillDialog } from './BillEditor';
import { BILL_CADENCE_LABELS } from './RecurringBills';
import { selectedSubscriptionSavings, type SubscriptionSavingsOption } from './subscriptionSavingsComparison';
import { Button, DecorativeIcon } from './ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

export function SubscriptionSavingsDialog({ options, today, through, ready, close }: {
  options: readonly SubscriptionSavingsOption[]; today: string; through: string; ready: boolean; close: () => void;
}) {
  const { colors } = useTheme();
  const [selections, setSelections] = useState<ReadonlyMap<string, string>>(() => new Map());
  const [changed, setChanged] = useState(false);
  const summary = ready ? selectedSubscriptionSavings(options, selections) : null;
  useEffect(() => {
    if (!ready || !summary?.changedCount) return;
    const current = new Map(options.map(({ id, fingerprint }) => [id, fingerprint]));
    setSelections((previous) => new Map([...previous].filter(([id, key]) => current.get(id) === key)));
    setChanged(true);
  }, [options, ready, summary?.changedCount]);

  function toggle(option: SubscriptionSavingsOption) {
    if (!ready) return;
    setSelections((previous) => {
      const next = new Map(previous);
      if (next.get(option.id) === option.fingerprint) next.delete(option.id);
      else next.set(option.id, option.fingerprint);
      return next;
    });
  }

  return (
    <BillDialog title="Compare subscription savings" onClose={close}>
      <Text className={detail}>Estimate the charges you could avoid if selected subscriptions stop before their next charge. This comparison stays here and leaves your schedules as they are.</Text>
      <Text className={detail}>{formatFullDate(today)} through {formatFullDate(addBillDays(through, -1))}</Text>
      {!summary ? <Text accessibilityLiveRegion="polite" className={detail}>Current schedules and complete payment history are needed to compare savings.</Text> : (
        <>
          <View accessibilityLiveRegion="polite" aria-live="polite" className="gap-1.5 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
            <Text accessibilityRole="header" aria-level={3} className={strong}>Potential savings</Text>
            {summary.selectedCount ? (
              <>
                <Text className={detail}>{summary.selectedCount.toLocaleString()} {summary.selectedCount === 1 ? 'subscription' : 'subscriptions'} · {summary.chargeCount.toLocaleString()} scheduled {summary.chargeCount === 1 ? 'charge' : 'charges'}</Text>
                {summary.totals.map(([currency, amount]) => <Text key={currency}
                  className="text-lg font-semibold tabular-nums text-mint-900 dark:text-mint-100 web:[overflow-wrap:anywhere]">{currency} · {formatExactMoney(amount, currency)}</Text>)}
              </>
            ) : <Text className={detail}>Select subscriptions to see the combined amount.</Text>}
          </View>
          {changed || summary.changedCount ? <Text accessibilityLiveRegion="polite" className={detail}>Some selected schedules changed or became unavailable. Review the current list and select them again.</Text> : null}
          {options.length ? (
            <View className="gap-2">
              {options.map((option) => {
                const checked = selections.get(option.id) === option.fingerprint;
                const amount = formatExactMoney(option.cents, option.currency);
                const charges = `${option.chargeCount.toLocaleString()} ${option.chargeCount === 1 ? 'charge' : 'charges'}`;
                const dateDetail = `${charges} from ${formatShortDate(option.firstDate)}`;
                const matchNote = option.possibleMatches ? `${option.possibleMatches} possible ${option.possibleMatches === 1 ? 'match' : 'matches'} excluded` : '';
                return (
                  <Pressable key={option.id} accessibilityRole="checkbox" aria-checked={checked} accessibilityState={{ checked }}
                    accessibilityLabel={[option.name, option.accountName, option.currency, amount, dateDetail, matchNote].filter(Boolean).join(', ')}
                    onPress={() => toggle(option)} className={`min-h-14 flex-row items-center gap-3 rounded-xl border p-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500 ${checked
                      ? 'border-mint-500 bg-mint-50 dark:border-mint-600 dark:bg-mint-950' : 'border-ink-200 hover:bg-ink-50 dark:border-ink-800 dark:hover:bg-ink-800'}`}>
                    <DecorativeIcon name={checked ? 'checkbox' : 'square-outline'} color={checked ? colors.accent : colors.textMuted} size={20} />
                    <View className="min-w-0 flex-1 gap-0.5">
                      <Text className={`${strong} web:[overflow-wrap:anywhere]`}>{option.name}</Text>
                      <Text className={detail}>{BILL_CADENCE_LABELS[option.cadence]}{option.accountName ? ` · ${option.accountName}` : ''}</Text>
                      <Text className={detail}>{option.currency} · {amount} · {dateDetail}{matchNote ? ` · ${matchNote}` : ''}</Text>
                    </View>
                  </Pressable>
                );
              })}
            </View>
          ) : <Text className={detail}>There are no eligible upcoming subscription charges in this window.</Text>}
          <Text className={detail}>Uses scheduled amounts and effective due dates. Overlaps, possible payment matches and subscriptions already marked to end are excluded. Provider fees, refunds and replacements are outside this estimate.</Text>
        </>
      )}
      <View className="flex-row flex-wrap gap-2">
        <Button label="Done" onPress={close} />
        {summary?.selectedCount ? <Button label="Clear selection" variant="ghost" onPress={() => { setSelections(new Map()); setChanged(false); }} /> : null}
      </View>
    </BillDialog>
  );
}
