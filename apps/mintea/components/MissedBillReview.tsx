import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { formatFullDate, formatMoney, type BillEvent, type IsoDate, type MissedPaycheck } from '@mintea/core';

import { useTheme } from '../lib/theme';
import { BillActionButton, BillEvents, type BillActions } from './RecurringBills';
import { Card, Money } from './ui';

const FOCUS = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';
const BORDER = 'border-t border-ink-100 dark:border-ink-800';
const BODY = 'text-sm leading-5 text-ink-600 dark:text-ink-400';
const PREVIEW_COUNT = 3;

export function billReviewKey(event: BillEvent) {
  return `bill:${event.bill.id}:${event.nominalDate}:${event.date}`;
}

function incomeReviewKey(income: MissedPaycheck) {
  return `income:${income.id}`;
}

function PaycheckRow({ income, busy, dismiss, openTransaction }: {
  income: MissedPaycheck;
  busy: boolean;
  dismiss: () => void;
  openTransaction: (id: string) => void;
}) {
  const { colors } = useTheme();
  const [expanded, setExpanded] = useState(false);
  const { name, date, amountCents, currency, evidence } = income;
  return (
    <View className={BORDER}>
      <Pressable accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded}
        accessibilityLabel={`${name}, estimated deposit ${formatFullDate(date)}, ${formatMoney(amountCents, { currency })}`}
        onPress={() => setExpanded(!expanded)}
        className={`min-h-[62px] flex-row items-center gap-2.5 px-3.5 py-2.5 hover:bg-ink-50 dark:hover:bg-ink-800 ${FOCUS}`}>
        <View className="h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-mint-50 dark:bg-mint-950/70">
          <Ionicons name="arrow-down-outline" size={17} color={colors.accent} accessible={false} aria-hidden />
        </View>
        <View className="min-w-0 flex-1">
          <Text numberOfLines={2} className="text-sm font-semibold text-ink-900 dark:text-ink-100">{name}</Text>
          <Text className="mt-0.5 text-xs text-ink-600 dark:text-ink-400">Estimated deposit · {formatFullDate(date)}</Text>
        </View>
        <Money cents={amountCents} currency={currency} size="sm" />
        <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={14} color={colors.textMuted} accessible={false} aria-hidden />
      </Pressable>
      {expanded ? (
        <View className={`gap-3 bg-ink-50/70 px-4 pb-4 pt-3 dark:bg-ink-950/60 ${BORDER}`}>
          <Text className={BODY}>Estimated from these posted paychecks. Check whether the deposit arrived.</Text>
          <View className="overflow-hidden rounded-xl border border-ink-200 bg-white dark:border-ink-800 dark:bg-ink-900">
            {evidence.map((payment, index) => (
              <Pressable key={payment.id} accessibilityRole="button" onPress={() => openTransaction(payment.id)}
                accessibilityLabel={`Open deposit from ${formatFullDate(payment.date)}, ${formatMoney(payment.amountCents, { currency })}`}
                className={`min-h-11 flex-row items-center justify-between gap-2 px-3 hover:bg-ink-50 dark:hover:bg-ink-800 ${FOCUS} ${index ? BORDER : ''}`}>
                <Text className="min-w-0 flex-1 text-sm text-ink-800 dark:text-ink-200">{formatFullDate(payment.date)}</Text>
                <Money cents={payment.amountCents} currency={currency} size="sm" />
                <Ionicons size={15} name="chevron-forward" color={colors.textMuted} accessible={false} aria-hidden />
              </Pressable>
            ))}
          </View>
          <View className="items-start">
            <BillActionButton label="Dismiss for now" disabled={busy} onPress={dismiss} />
          </View>
        </View>
      ) : null}
    </View>
  );
}

export function MissedBillReview({ bills, income, today, dismissed, onDismiss, onRestore, actions }: {
  bills: BillEvent[];
  income: MissedPaycheck[];
  today: IsoDate;
  dismissed: ReadonlySet<string>;
  onDismiss: (id: string) => void;
  onRestore: () => void;
  actions: BillActions;
}) {
  const [showAll, setShowAll] = useState(false);
  const visibleBills = bills.filter((event) => !dismissed.has(billReviewKey(event)));
  const visibleIncome = income.filter((event) => !dismissed.has(incomeReviewKey(event)));
  const visibleCount = visibleBills.length + visibleIncome.length;
  const dismissedCount = bills.length + income.length - visibleCount;
  const remaining = Math.max(0, PREVIEW_COUNT - visibleBills.length);
  if (!visibleCount && !dismissedCount) return null;

  return (
    <Card className="overflow-hidden rounded-[22px]">
      <View className="gap-1 px-4 py-3">
        <Text accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">Review past due</Text>
        {visibleCount ? <Text className={BODY}>Check scheduled payments and estimated deposits that may still be open.</Text> : null}
      </View>
      <BillEvents events={showAll ? visibleBills : visibleBills.slice(0, PREVIEW_COUNT)} today={today} {...actions}
        onDismiss={(event) => onDismiss(billReviewKey(event))} />
      {(showAll ? visibleIncome : visibleIncome.slice(0, remaining)).map((event) => (
        <PaycheckRow key={event.id} income={event} busy={actions.isSaving}
          openTransaction={actions.onOpenTransaction} dismiss={() => onDismiss(incomeReviewKey(event))} />
      ))}
      {visibleCount > PREVIEW_COUNT || dismissedCount ? (
        <View className={`flex-row flex-wrap gap-2 px-4 py-2 ${BORDER}`}>
          {visibleCount > PREVIEW_COUNT ? (
            <BillActionButton label={showAll ? 'Show fewer' : `Show all ${visibleCount}`} onPress={() => setShowAll(!showAll)} />
          ) : null}
          {dismissedCount ? <BillActionButton label={`Restore dismissed (${dismissedCount})`} onPress={onRestore} /> : null}
        </View>
      ) : null}
    </Card>
  );
}
