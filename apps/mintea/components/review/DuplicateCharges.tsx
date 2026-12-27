import { useLayoutEffect, useRef } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import { formatFullDate, formatMoney } from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { Button, Card, DecorativeIcon, Money } from '../ui';
import type { DuplicateCharge } from './reviewData';

const PAGE_SIZE = 3;
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

export function DuplicateCharges({ charges, currency, limit, setLimit, idFor, registerEvidence, openTransaction }: {
  charges: DuplicateCharge[];
  currency: string;
  limit: number;
  setLimit: (limit: number) => void;
  idFor: (key: string) => string;
  registerEvidence: (key: string, control: View | null) => void;
  openTransaction: (id: string, key: string, fallbackKey: string) => void;
}) {
  const { colors } = useTheme();
  const more = useRef<View>(null);
  const requested = useRef<DuplicateCharge | null>(null);
  const firstNew = useRef<View>(null);
  useLayoutEffect(() => {
    if (!requested.current) return;
    const target = requested.current === charges[limit - PAGE_SIZE] ? firstNew.current : null;
    requested.current = null;
    if (!target) return;
    if (Platform.OS !== 'web') AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
    else if (document.activeElement === document.body || document.activeElement === (more.current as unknown as HTMLElement)) target.focus();
  }, [charges, limit]);

  if (!charges.length) return null;
  const expanded = limit > 0;

  return (
    <Card className="overflow-hidden rounded-[22px]">
      <Pressable ref={(control) => { registerEvidence('duplicates', control); }}
        nativeID={idFor('duplicates')} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        onPress={() => setLimit(expanded ? 0 : PAGE_SIZE)}
        className={`min-h-14 flex-row items-center gap-3 px-4 py-3 hover:bg-ink-50 dark:hover:bg-ink-800 sm:px-5 ${focus}`}>
        <Text className="min-w-0 flex-1 text-sm font-semibold text-ink-900 dark:text-ink-50">Possible duplicate charges</Text>
        <Text className="text-xs text-ink-600 dark:text-ink-300">{charges.length} {charges.length === 1 ? 'pair' : 'pairs'}</Text>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} color={colors.textMuted} size={16} />
      </Pressable>
      {expanded ? (
        <View className="gap-3 border-t border-ink-100 px-3 pb-3 pt-3 dark:border-ink-800 sm:px-4">
          {charges.slice(0, limit).map((pair) => {
            const { match, entries: [earlier, later] } = pair;
            return (
              <View key={JSON.stringify([earlier.id, later.id])} className="overflow-hidden rounded-xl bg-ink-50 dark:bg-ink-950">
                <View className="gap-1 px-3 pb-2 pt-3">
                  <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{earlier.account?.name} · {currency}</Text>
                  <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                    {`Two posted charges with the same ${match} and amount ${earlier.date === later.date ? 'on the same day' : 'on consecutive days'}.`}
                  </Text>
                </View>
                {[earlier, later].map((entry, index) => {
                  const name = entry.merchant?.name ?? entry.description;
                  const posted = formatFullDate(entry.date);
                  const key = `duplicate:${earlier.id}:${later.id}:${index}`;
                  return (
                    <Pressable key={entry.id} ref={(control) => {
                      registerEvidence(key, control);
                      if (requested.current === pair && index === 0) firstNew.current = control;
                    }} nativeID={idFor(key)} accessibilityRole="button"
                      accessibilityLabel={`Open entry ${index + 1} of 2, ${name}, ${posted}, ${formatMoney(entry.amount_cents, { currency })} ${currency}`}
                      onPress={() => openTransaction(entry.id, key, 'duplicates')}
                      className={`min-h-12 flex-row flex-wrap items-center gap-2 border-t border-ink-200/70 px-3 py-2 hover:bg-ink-100 dark:border-ink-800 dark:hover:bg-ink-800 ${focus}`}>
                      <View className="min-w-[108px] flex-1">
                        <Text className="text-sm font-medium text-ink-900 dark:text-ink-100">{name}</Text>
                        <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{posted}</Text>
                      </View>
                      <Money cents={entry.amount_cents} currency={currency} size="sm" />
                      <DecorativeIcon name="chevron-forward" color={colors.textMuted} size={15} />
                    </Pressable>
                  );
              })}
            </View>
            );
          })}
          {limit < charges.length ? <Button ref={more} label="Show more pairs" variant="ghost" onPress={() => {
            requested.current = charges[limit] ?? null;
            setLimit(limit + PAGE_SIZE);
          }} /> : null}
        </View>
      ) : null}
    </Card>
  );
}
