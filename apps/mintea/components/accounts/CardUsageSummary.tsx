import { useId, useRef, useState } from 'react';
import { Pressable, Text, View, type GestureResponderEvent } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  cardUsageBalancesQuery, formatCardUsage, formatExactMoney, formatFullDate, hasCardLimit, summarizeCardUsage,
  type AccountRow, type MinteaClient,
} from '@mintea/core';

import { useReportingDate } from '../../lib/useReportingDate';
import { accountChoiceLabel, type AccountQualifiers } from '../../lib/accountDisambiguation';
import { useTheme } from '../../lib/theme';
import { Card, DecorativeIcon, ErrorNotice, IconBadge, Loading, Row } from '../ui';

const muted = 'text-sm text-ink-600 dark:text-ink-400 web:[overflow-wrap:anywhere]';
const strong = 'text-sm font-semibold text-ink-900 dark:text-ink-100 web:[overflow-wrap:anywhere]';

type UsageGroup = ReturnType<typeof summarizeCardUsage>[number];
type CardOpener = (id: string, event: GestureResponderEvent, returnTarget: () => View | null) => void;

function UsageMeter({ owed, limit }: { owed: bigint; limit: bigint }) {
  const over = owed > limit;
  // Convert only the bounded share to a number so whole-cent totals stay exact.
  const width = over ? 100 : Number(owed * 10_000n / limit) / 100;
  return (
    <View aria-hidden accessibilityElementsHidden importantForAccessibility="no-hide-descendants"
      className="h-2 overflow-hidden rounded-full bg-ink-200 dark:bg-ink-700">
      <View className={`h-full rounded-full ${over ? 'bg-red-600 dark:bg-red-400' : 'bg-mint-600 dark:bg-mint-400'}`}
        style={{ width: `${width}%` }} />
    </View>
  );
}

function CurrencyUsage({ group, onOpenCard, register, qualifiers }: {
  group: UsageGroup;
  onOpenCard: (id: string, event: GestureResponderEvent) => void;
  register: (id: string, node: View | null) => void;
  qualifiers?: AccountQualifiers;
}) {
  const { colors } = useTheme();
  const { currency, oldest, newest, included, cards } = group;
  const money = (cents: bigint) => formatExactMoney(cents, currency);
  const sharedDate = oldest && oldest === newest ? oldest : null;
  const creditedCards = cards.filter((card) => card.state === 'included' && card.creditCents > 0n).length;

  return (
    <View className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-700">
      <View className="gap-2 bg-ink-50 px-3.5 py-3 dark:bg-ink-950/50 sm:px-4">
        <Text accessibilityRole="header" aria-level={2} className={strong}>{currency}</Text>
        {included > 0 ? (
          <>
            <View className="flex-row flex-wrap items-baseline justify-between gap-x-4 gap-y-0.5">
              <Text className="max-w-full shrink text-2xl font-semibold tabular-nums text-ink-900 dark:text-ink-50 web:[overflow-wrap:anywhere]">
                {formatCardUsage(group.owedCents, group.limitCents)} used
              </Text>
              <Text className={`max-w-full shrink tabular-nums ${strong}`}>
                {money(group.owedCents)} of {money(group.limitCents)}
              </Text>
            </View>
            <UsageMeter owed={group.owedCents} limit={group.limitCents} />
            <Text className={muted}>
              {included < cards.length ? `${included} of ${cards.length} cards included · ` : ''}
              {sharedDate ? `${included === 1 ? 'Balance' : 'Balances'} dated ${formatFullDate(sharedDate)}` : 'Balance dates vary by card'}
            </Text>
            {group.overLimit > 0 ? <Text className="text-sm font-medium text-negative dark:text-red-300 web:[overflow-wrap:anywhere]">
              {group.overLimit === 1 ? '1 card' : `${group.overLimit} cards`} over limit by {money(group.excessCents)}
            </Text> : null}
            {group.creditCents > 0n ? <Text className={muted}>
              {included === 1 || creditedCards > 1
                ? `${money(group.creditCents)} in card credits, excluded from amount owed`
                : 'Card credits are excluded from amount owed'}
            </Text> : null}
          </>
        ) : <Text className={muted}>No verified usage</Text>}
      </View>
      {cards.map((card) => {
        let detail: string | undefined;
        switch (card.state) {
          case 'missing-limit': detail = 'No limit on file'; break;
          case 'unavailable-connection': detail = 'Connection unavailable'; break;
          case 'unverified-balance': detail = 'Balance date or amount couldn’t be verified'; break;
          case 'stale-balance': detail = `Balance out of date · ${formatFullDate(card.date)}`; break;
          case 'included':
            if (included > 1) {
              const balance = card.creditCents > 0n ? `${money(card.creditCents)} credit` : `${money(card.owedCents)} owed`;
              detail = `${balance} · ${money(card.limitCents)} limit`;
              if (card.excessCents > 0n) detail += group.overLimit > 1 ? ` · ${money(card.excessCents)} over limit` : ' · Over limit';
            }
            break;
        }
        return (
          <View key={card.id} className="border-t border-ink-100 dark:border-ink-800">
            <Row ref={(node) => register(card.id, node)} className="min-h-12 px-3.5 py-2.5 sm:px-4"
              onPress={(event) => onOpenCard(card.id, event)}>
              <View className="min-w-0 flex-1 gap-0.5">
                <Text className={strong}>{accountChoiceLabel(card, qualifiers)}</Text>
                {detail ? <Text className={muted}>{detail}</Text> : null}
                {card.state === 'included' && !sharedDate ? <Text className={muted}>
                  {card.manual ? 'Manual balance dated' : 'Balance dated'} {formatFullDate(card.date)}
                </Text> : null}
              </View>
              <DecorativeIcon name="chevron-forward" size={16} color={colors.textMuted} />
            </Row>
          </View>
        );
      })}
    </View>
  );
}

export function CardUsageSummary({
  client, cards, scope, ready, onRetry, onOpenCard, qualifiers,
}: {
  client: MinteaClient;
  cards: readonly AccountRow[];
  scope: { readerId: string; householdId: string; timezone: string };
  ready: boolean;
  onRetry: () => void;
  onOpenCard: CardOpener;
  qualifiers?: AccountQualifiers;
}) {
  const { colors } = useTheme();
  const today = useReportingDate(scope.timezone);
  const region = useId();
  const [expanded, setExpanded] = useState(false);
  // Returning to Accounts rechecks balances and can remount these rows.
  // Keep focus in this disclosure while the list below it changes height.
  const toggle = useRef<View>(null);
  const rows = useRef(new Map<string, View>());
  function register(id: string, node: View | null) {
    if (node) rows.current.set(id, node);
    else rows.current.delete(id);
  }
  function openCard(id: string, event: GestureResponderEvent) {
    onOpenCard(id, event, () => rows.current.get(id) ?? toggle.current);
  }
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
    <Card className="overflow-hidden">
      <Pressable ref={toggle} accessibilityRole="button" accessibilityLabel="Card usage" accessibilityState={{ expanded }} aria-expanded={expanded}
        aria-controls={expanded ? region : undefined} onPress={() => setExpanded((open) => !open)}
        className="min-h-14 flex-row items-center gap-3 px-4 py-2 hover:bg-ink-50 active:bg-ink-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:hover:bg-ink-800 dark:active:bg-ink-800 dark:focus-visible:ring-mint-300">
        <IconBadge name="card-outline" size={36} />
        <Text className="min-w-0 flex-1 text-base font-semibold text-ink-900 dark:text-ink-100">Card usage</Text>
        <DecorativeIcon name={expanded ? 'chevron-up' : 'chevron-down'} size={18} color={colors.textMuted} />
      </Pressable>
      {expanded ? (
        <View nativeID={region} className="gap-3 border-t border-ink-100 px-4 py-3 dark:border-ink-800">
          {!ready || balances.isPaused ? <Text accessibilityLiveRegion="polite" className={muted}>Refresh Accounts to verify card balances and limits.</Text>
            : balances.isError ? <ErrorNotice message="Couldn’t verify card balances and limits." onRetry={onRetry} />
              : !groups ? <Loading label="Checking card balances…" />
                : groups.map((group) => <CurrencyUsage key={group.currency} group={group} onOpenCard={openCard} register={register} qualifiers={qualifiers} />)}
        </View>
      ) : null}
    </Card>
  );
}
