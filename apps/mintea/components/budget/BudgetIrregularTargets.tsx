import { useLayoutEffect, useId, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, View } from 'react-native';
import Ionicons from '@expo/vector-icons/Ionicons';
import { useQuery } from '@tanstack/react-query';
import {
  describeIrregularBudget, fetchIrregularBudgetFunding, formatFullDate, formatMoney, formatMonthLabel,
  irregularBudgetMonth, irregularBudgetTarget, IRREGULAR_REPEAT_CADENCES, queryKeys,
  type BudgetIrregularTargetRow, type CategoryRow, type IrregularBudgetFundingCheck, type MinteaClient,
} from '@mintea/core';

import { useTheme } from '../../lib/theme';
import { Button, ErrorNotice, IconButton } from '../ui';
import { BudgetFundingHistory, BudgetIrregularDueDate, BudgetIrregularFunding } from './BudgetIrregularFunding';
import { budgetFundingLabel } from './budgetFundingLabel';
import type { BudgetDraftChange } from './useBudgetDialogHandoff';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-600 dark:focus-visible:ring-mint-300';

export function BudgetIrregularTargets({
  client, householdId, userId, accessReady, month, today, targets, categoryById, eligibleIds, selectedTargetId, onEdit, onDraftChange, onTargetFocus,
}: {
  client: MinteaClient;
  householdId: string;
  userId: string;
  accessReady: boolean;
  month: string;
  today: string;
  targets: BudgetIrregularTargetRow[];
  categoryById: ReadonlyMap<string, CategoryRow>;
  eligibleIds: ReadonlySet<string>;
  selectedTargetId?: string;
  onDraftChange?: BudgetDraftChange;
  onTargetFocus?: (node: View, stillSelected: () => boolean) => void;
  onEdit: (target: BudgetIrregularTargetRow) => void;
}) {
  const [showRemoved, setShowRemoved] = useState(false);
  const journal = useQuery({
    queryKey: queryKeys.budgetIrregularFunding(userId, householdId),
    queryFn: ({ signal }) => fetchIrregularBudgetFunding(client, { householdId, userId }, signal),
    enabled: accessReady,
    gcTime: 0,
    refetchOnMount: 'always', refetchOnWindowFocus: 'always', refetchOnReconnect: 'always',
  });
  const records = accessReady && journal.isSuccess && !journal.isPaused ? journal.data : undefined;
  const history = useMemo(() => {
    const byTarget = new Map<string, IrregularBudgetFundingCheck[]>();
    for (const row of records ?? []) {
      const group = byTarget.get(row.target_id) ?? [];
      group.push(row);
      byTarget.set(row.target_id, group);
    }
    for (const group of byTarget.values()) group.sort((a, b) => b.position - a.position);
    return byTarget;
  }, [records]);
  const thisMonth = targets.filter((target) => target.start_month <= month && target.due_month >= month)
    .sort((a, b) => a.due_month.localeCompare(b.due_month) || (a.due_date ?? '9999-12-31').localeCompare(b.due_date ?? '9999-12-31'));
  const activeTargets = new Set(targets.map(({ id }) => id));
  const removed = [...history].filter(([id]) => !activeTargets.has(id));

  const targetRow = (target: BudgetIrregularTargetRow) => (
    <IrregularTarget key={target.id} target={target} month={month} today={today} accessReady={accessReady}
      client={client} userId={userId} history={records ? history.get(target.id) ?? [] : undefined} checking={journal.isFetching}
      category={categoryById.get(target.category_id)} active={eligibleIds.has(target.category_id)}
      selected={target.id === selectedTargetId} onEdit={onEdit} onDraftChange={onDraftChange} onTargetFocus={onTargetFocus} />
  );

  return (
    <View className="gap-3">
      {!thisMonth.length ? (
        <Text className={muted}>No targets scheduled for {formatMonthLabel(month)}.</Text>
      ) : null}
      {accessReady && journal.isError ? (
        <ErrorNotice message="Could not verify your private funding history." onRetry={() => { void journal.refetch(); }} />
      ) : null}
      {thisMonth.map(targetRow)}
      {removed.length ? (
        <View className="gap-2 border-t border-ink-100 pt-2 dark:border-ink-800">
          <Button label={showRemoved ? 'Hide removed targets’ funding history' : 'Funding history for removed targets'}
            variant="ghost" className="self-start" onPress={() => setShowRemoved((shown) => !shown)} />
          {showRemoved ? removed.map(([id, entries]) => (
            <View key={id} className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800/50">
              <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">{entries[0]!.target_label}</Text>
              <Text className={muted}>Target was {formatMoney(entries[0]!.target_cents)} by {formatFullDate(entries[0]!.target_due_on)}.</Text>
              <BudgetFundingHistory records={entries} />
            </View>
          )) : null}
        </View>
      ) : null}
    </View>
  );
}

function IrregularTarget({ target, category, active, month, today, accessReady, client, userId, history, checking, selected, onEdit, onDraftChange, onTargetFocus }: {
  target: BudgetIrregularTargetRow;
  category?: CategoryRow;
  active: boolean;
  month: string;
  today: string;
  accessReady: boolean;
  client: MinteaClient;
  userId: string;
  history?: readonly IrregularBudgetFundingCheck[];
  checking: boolean;
  selected: boolean;
  onDraftChange?: BudgetDraftChange;
  onTargetFocus?: (node: View, stillSelected: () => boolean) => void;
  onEdit: (target: BudgetIrregularTargetRow) => void;
}) {
  const [expanded, setExpanded] = useState(selected);
  const trigger = useRef<View>(null);
  const focusedSelection = useRef(false);
  useLayoutEffect(() => {
    if (!selected || !accessReady || focusedSelection.current) return;
    let active = true;
    const frame = requestAnimationFrame(() => {
      const node = trigger.current;
      if (!node) return;
      focusedSelection.current = true;
      if (Platform.OS === 'web') node.focus();
      else if (onTargetFocus) onTargetFocus(node, () => active && trigger.current === node);
      else AccessibilityInfo.sendAccessibilityEvent(node, 'focus');
    });
    return () => {
      active = false;
      cancelAnimationFrame(frame);
    };
  }, [accessReady, selected, onTargetFocus]);
  const detailId = useId();
  const { colors } = useTheme();
  const name = category?.name ?? 'Budget category';
  const schedule = irregularBudgetTarget(target);
  const period = active ? irregularBudgetMonth(schedule, month) : null;
  const due = `${formatMoney(target.target_cents)} ${target.due_date ? `due ${formatFullDate(target.due_date)}` : `due in ${formatMonthLabel(target.due_month)}`}`;
  const summary = !active ? 'Category excluded from budget' : !period ? `Starts ${formatMonthLabel(target.start_month)}`
    : period.due ? `${formatMoney(period.setAsideCents)} final planned set-aside`
    : `${formatMoney(period.setAsideCents)} scheduled for ${formatMonthLabel(month)}`;
  const repeat = target.repeat_cadence ? `${IRREGULAR_REPEAT_CADENCES[target.repeat_cadence].label} · Cycle ${target.cycle_number}` : undefined;
  const caption = (
    <View className="min-w-0 flex-1">
      <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">{name}</Text>
      <Text className={muted}>{due}</Text>
      <Text className={muted}>{summary}</Text>
      {repeat ? <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{repeat}</Text> : null}
    </View>
  );

  return (
    <View className="gap-2 border-t border-ink-100 pt-2 dark:border-ink-800">
      <View className="flex-row items-start gap-2">
        {active ? (
          <Pressable ref={trigger} accessibilityRole="button" accessibilityState={{ expanded }} aria-expanded={expanded} aria-controls={detailId}
            accessibilityLabel={[name, due, summary, repeat].filter(Boolean).join(', ')} accessibilityHint="Funding details"
            onPress={() => setExpanded((open) => !open)}
            className={`min-h-11 min-w-0 flex-1 flex-row items-center gap-2 rounded-lg px-1.5 py-1 hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
            {caption}
            <Ionicons name={expanded ? 'chevron-up' : 'chevron-down'} size={16} color={colors.textMuted} accessible={false} aria-hidden />
          </Pressable>
        ) : caption}
        {category ? <IconButton name="pencil-outline" label={`Edit ${name} target`} onPress={() => onEdit(target)} /> : null}
      </View>
      {active ? (
        <View nativeID={detailId} className={expanded ? undefined : 'hidden'}>
          {expanded ? <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800/50">
            <Text accessibilityRole="header" aria-level={3} className="text-sm font-semibold text-ink-900 dark:text-ink-50">Scheduled set-asides</Text>
            <Text className={muted}>
              {schedule.openingCents === schedule.targetCents ? 'No additional set-asides are scheduled.'
                : budgetFundingLabel(describeIrregularBudget(schedule), formatMoney)}
              {` ${formatMonthLabel(schedule.startMonth)} through ${formatMonthLabel(schedule.dueMonth)}.`}
            </Text>
            {schedule.openingCents > 0 ? <Text className={muted}>
              {formatMoney(schedule.openingCents)} entered as the starting amount.
            </Text> : null}
            {period ? <Text className={muted}>
              {formatMoney(period.plannedToDateCents)} planned by the end of {formatMonthLabel(month)}.
            </Text> : null}
            <BudgetIrregularDueDate client={client} target={target} today={today} canSave={accessReady} onDraftChange={onDraftChange} />
            <BudgetIrregularFunding client={client} target={target} today={today} userId={userId}
              history={history} canSave={!!history && !checking} onDraftChange={onDraftChange} />
            {!history && accessReady && checking ? <Text accessibilityLiveRegion="polite" className={muted}>Checking your private funding history…</Text> : null}
          </View> : null}
        </View>
      ) : null}
    </View>
  );
}
