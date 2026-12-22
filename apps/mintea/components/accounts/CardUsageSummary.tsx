import { useId, useState } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  cardUsageBalancesQuery, formatCardUsage, formatExactMoney, formatFullDate, hasCardLimit, summarizeCardUsage,
  type AccountRow, type MinteaClient,
} from '@mintea/core';

import { useReportingDate } from '../../lib/useReportingDate';
import { Card, ErrorNotice, Loading, Row } from '../ui';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]';

export function CardUsageSummary({
  client, cards, scope, ready, onRetry, onOpenCard,
}: {
  client: MinteaClient;
  cards: readonly AccountRow[];
  scope: { readerId: string; householdId: string; timezone: string };
  ready: boolean;
  onRetry: () => void;
  onOpenCard: (id: string, event: GestureResponderEvent) => void;
}) {
  const today = useReportingDate(scope.timezone);
  const region = useId();
  const [expanded, setExpanded] = useState(false);
  const withLimits = cards.filter(hasCardLimit);
  const options = cardUsageBalancesQuery(client, scope, withLimits, today);
  const balances = useQuery({ ...options, enabled: expanded && ready && options.enabled });
  const verified = !withLimits.length || (balances.isSuccess && balances.isFetchedAfterMount &&
    !balances.isFetching && !balances.isPaused && !balances.isPlaceholderData);
  const groups = expanded && ready && verified ? summarizeCardUsage({
    accounts: cards, scope, today, now: Date.now(),
    balances: balances.data?.observations ?? [], connections: balances.data?.connections ?? [],
  }) : null;

  return (
    <Card className="overflow-hidden rounded-2xl">
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        aria-controls={expanded ? region : undefined} onPress={() => setExpanded((open) => !open)}
        className="min-h-12 flex-row items-center justify-between gap-3 px-4 py-2 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500 dark:hover:bg-ink-800">
        <Text className={strong}>Card usage</Text>
        <Text className={muted} aria-hidden>{expanded ? 'Hide' : 'Show'}</Text>
      </Pressable>
      {expanded ? (
        <View nativeID={region} className="gap-3 border-t border-ink-100 px-4 py-3 dark:border-ink-800">
          {!ready || balances.isPaused ? <Text accessibilityLiveRegion="polite" className={muted}>Refresh Accounts to verify card balances and limits.</Text>
            : balances.isError ? <ErrorNotice message="Couldn’t verify card balances and limits." onRetry={onRetry} />
              : !groups ? <Loading label="Checking card balances…" />
                : (
                  <>
                    <Text className={muted}>Based on balances and limits recorded in Mintea. Cards may have different balance dates.</Text>
                    {groups.map((group) => {
                      const { currency, oldest, newest, included, missingLimit, cards } = group;
                      const money = (cents: bigint) => formatExactMoney(cents, currency);
                      const unavailable = cards.length - included - missingLimit;
                      return (
                        <View key={currency} className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
                          <Text accessibilityRole="header" aria-level={2} className={strong}>{currency}</Text>
                          {included > 0 ? (
                            <View className="flex-row flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
                              <Text className="max-w-full text-lg font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                                {formatCardUsage(group.owedCents, group.limitCents)} used
                              </Text>
                              <Text className={strong}>{money(group.owedCents)} of {money(group.limitCents)}</Text>
                            </View>
                          ) : <Text className={strong}>No verified usage</Text>}
                          <Text className={muted}>
                            {included} of {cards.length} {cards.length === 1 ? 'card' : 'cards'} included
                            {missingLimit ? ` · ${missingLimit} without a limit` : ''}
                            {unavailable ? ` · ${unavailable} need a balance check` : ''}
                          </Text>
                          {oldest && newest ? (
                            <Text className={muted}>Included balances recorded {oldest === newest ? formatFullDate(oldest)
                              : `${formatFullDate(oldest)} to ${formatFullDate(newest)}`}.</Text>
                          ) : null}
                          {group.overLimit > 0 ? <Text className="text-sm text-negative dark:text-red-300">
                            {group.overLimit} {group.overLimit === 1 ? 'card' : 'cards'} over limit by {money(group.excessCents)} total
                          </Text> : null}
                          {group.creditCents > 0n ? <Text className={muted}>{money(group.creditCents)} in card credits, shown separately from usage.</Text> : null}
                          {missingLimit ? <Text className={muted}>
                            Linked limits appear when the bank supplies them. Manual card limits are unavailable.
                          </Text> : null}
                          {cards.map((card) => (
                            <Row key={card.id} className="min-h-12 px-0"
                              onPress={(event) => onOpenCard(card.id, event)}>
                              <View className="min-w-0 flex-1 gap-0.5">
                                <Text className={strong}>{card.name}</Text>
                                <Text className={muted}>
                                  {card.state === 'missing-limit' ? 'No limit on file'
                                    : card.state === 'unavailable-connection' ? 'Connection unavailable'
                                      : card.state === 'unverified-balance' ? 'Balance date or amount couldn’t be verified'
                                        : card.state === 'stale-balance' ? `Balance too old · ${formatFullDate(card.date)}`
                                          : `${card.creditCents > 0n ? `${money(card.creditCents)} credit` : `${money(card.owedCents)} owed`} · ${money(card.limitCents)} limit${card.excessCents > 0n ? ` · ${money(card.excessCents)} over` : ''}`}
                                </Text>
                                {card.state === 'included' ? <Text className={muted}>
                                  {card.manual ? 'Manual balance dated' : 'Balance recorded'} {formatFullDate(card.date)}
                                </Text> : null}
                              </View>
                              <Text className="text-sm font-medium text-mint-700 dark:text-mint-300">Details</Text>
                            </Row>
                          ))}
                        </View>
                      );
                    })}
                  </>
                )}
        </View>
      ) : null}
    </Card>
  );
}
