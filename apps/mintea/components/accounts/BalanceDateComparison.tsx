import { useLayoutEffect, useMemo, useRef, useState } from 'react';
import { AccessibilityInfo, Platform, Pressable, Text, type TextInput, View } from 'react-native';
import {
  compareRecordedBalances, formatFullDate, formatMoney, isHistoricalBalanceDate,
  resolveRange, type AccountRow, type BalanceSnapshot, type DateRange, type ReadingComparison,
} from '@mintea/core';

import { inlineEscape } from '../../lib/useInlineFocus';
import { useTheme } from '../../lib/theme';
import { validChooserDate, shiftChooserDate } from '../dateChooser';
import { DateInput } from '../DateInput';
import { Button, Card, DecorativeIcon } from '../ui';
import { BalanceSnapshotValue } from './BalanceSnapshotValue';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const action = 'text-sm font-semibold text-mint-800 dark:text-mint-200';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-mint-500';

type Props = {
  account: Pick<AccountRow, 'is_asset' | 'currency'>;
  snapshots: readonly BalanceSnapshot[];
  today: string;
  from: unknown;
  to: unknown;
  canEdit: boolean;
  busy: boolean;
  checking: boolean;
  correct: (row: BalanceSnapshot, opener: unknown) => void;
};

function ChangeSummary({ change, account, currency }: {
  change: ReadingComparison['change']; account: Props['account']; currency: string;
}) {
  if (change.kind === 'missing') return <Text className={muted}>A comparison needs a recorded balance on or before each date.</Text>;
  if (change.kind === 'carried') return <Text className={muted}>Both dates use the same reading. There’s no later balance to compare.</Text>;
  if (change.kind === 'unverifiedCurrency') return <Text className={muted}>A comparison needs a verified currency for both readings.</Text>;
  if (change.kind === 'differentCurrency') return <Text className={muted}>These readings use different currencies.</Text>;
  if (change.kind !== 'recorded') return <Text className={muted}>These amounts are too large to compare accurately.</Text>;

  const label = account.is_asset ? 'Balance' : 'Amount owed';
  const { cents } = change;
  if (!cents) return <Text className={muted}>{label} unchanged across two recordings</Text>;
  const tone = (account.is_asset ? cents > 0 : cents < 0)
    ? 'text-positive dark:text-mint-300' : 'text-negative dark:text-red-300';
  return (
    <Text className={`text-lg font-semibold tabular-nums web:[overflow-wrap:anywhere] ${tone}`}>
      {label} {cents > 0 ? 'rose' : 'fell'} {formatMoney(Math.abs(cents), { currency })}
    </Text>
  );
}

export function BalanceDateComparison({ account, snapshots, today, from, to, canEdit, busy, checking, correct }: Props) {
  const { colors } = useTheme();
  const startInput = useRef<TextInput>(null);
  const endInput = useRef<TextInput>(null);
  const toggle = useRef<View>(null);
  const heading = useRef<Text>(null);
  const pendingFocus = useRef<'start' | 'result' | 'toggle' | null>(null);
  const chartRange = typeof from === 'string' && typeof to === 'string' && validChooserDate(from) &&
    validChooserDate(to) && from < to && to <= today ? { start: from, end: to } : null;
  const [selected, setSelected] = useState<DateRange | null | undefined>();
  const [draft, setDraft] = useState<DateRange | null>(null);
  const [attempted, setAttempted] = useState(false);
  const range = selected === undefined ? chartRange : selected;
  const result = useMemo(() => compareRecordedBalances(snapshots, range?.start, range?.end, today, account.is_asset, true),
    [account.is_asset, snapshots, range?.start, range?.end, today]);
  const startOk = draft && validChooserDate(draft.start) && draft.start < today;
  const endOk = draft && validChooserDate(draft.end) && draft.end <= today && (!startOk || draft.end > draft.start);

  useLayoutEffect(() => {
    const pending = pendingFocus.current;
    if (!pending) return;
    pendingFocus.current = null;
    if (pending === 'start') { startInput.current?.focus(); return; }
    const target = pending === 'result' ? heading.current : toggle.current;
    if (!target) return;
    if (Platform.OS === 'web') target.focus();
    else AccessibilityInfo.sendAccessibilityEvent(target, 'focus');
  }, [draft, selected]);

  function editDates() {
    const recent = resolveRange('1M', { todayIso: today });
    const first = snapshots[snapshots.length - 1]?.date;
    if (first && first > recent.start && first < today) recent.start = first;
    pendingFocus.current = 'start';
    setAttempted(false);
    setDraft(range ?? recent);
  }
  function apply() {
    if (!draft) return;
    setAttempted(true);
    if (!startOk || !endOk) {
      (startOk ? endInput : startInput).current?.focus();
      return;
    }
    pendingFocus.current = 'result';
    setSelected(draft);
    setDraft(null);
  }
  function close() {
    pendingFocus.current = draft && range ? 'result' : 'toggle';
    if (!draft) setSelected(null);
    setDraft(null);
  }

  if (!result && !draft) return (
    <Pressable ref={toggle} accessibilityRole="button" onPress={editDates} disabled={busy || !today}
      className={`min-h-11 flex-row items-center justify-center gap-2 rounded-xl border border-ink-200 bg-white px-3 hover:bg-ink-50 dark:border-ink-700 dark:bg-ink-900 dark:hover:bg-ink-800 ${focus}`}>
      <DecorativeIcon name="calendar-outline" color={colors.accent} size={17} />
      <Text className={action}>Compare dates</Text>
    </Pressable>
  );
  return (
    <Card className="p-4">
      <View {...inlineEscape(close)} className="gap-3">
        <View className="flex-row flex-wrap items-center justify-between gap-x-3">
          <Text ref={heading} tabIndex={-1} accessibilityRole="header" aria-level={2} className="text-base font-semibold text-ink-900 dark:text-ink-50">
            {draft ? 'Compare dates' : selected === undefined ? 'Selected dates' : 'Balance comparison'}
          </Text>
          {!draft ? (
            <View className="flex-row flex-wrap gap-1">
              <Pressable accessibilityRole="button" disabled={busy} onPress={editDates}
                className={`min-h-11 justify-center rounded-lg px-2 ${focus}`}>
                <Text className={action}>Change dates</Text>
              </Pressable>
              <Pressable accessibilityRole="button" accessibilityLabel="Close balance comparison" onPress={close}
                className={`h-11 w-11 items-center justify-center rounded-full hover:bg-ink-50 dark:hover:bg-ink-800 ${focus}`}>
                <DecorativeIcon name="close" color={colors.textMuted} size={19} />
              </Pressable>
            </View>
          ) : null}
        </View>
        {draft ? (
          <>
            <Text className={muted}>Use the latest recorded balance on or before each date.</Text>
            <View className="flex-row flex-wrap items-start gap-3">
              <View className="min-w-[204px] flex-1">
                <DateInput ref={startInput} label="Start date" today={today} value={draft.start} max={shiftChooserDate(today, { days: -1 })}
                  onChange={(start) => setDraft({ ...draft, start })}
                  returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => {
                    if (startOk) endInput.current?.focus();
                    else { setAttempted(true); startInput.current?.focus(); }
                  }}
                  error={attempted && !startOk ? 'Choose a date before today.' : undefined} />
              </View>
              <View className="min-w-[204px] flex-1">
                <DateInput ref={endInput} label="End date" today={today} value={draft.end} max={today}
                  min={startOk ? shiftChooserDate(draft.start, { days: 1 }) : undefined}
                  onChange={(end) => setDraft({ ...draft, end })}
                  returnKeyType="done" submitBehavior="submit" onSubmitEditing={apply}
                  error={attempted && !endOk ? 'Choose a later date up to today.' : undefined} />
              </View>
            </View>
            <View className="flex-row flex-wrap gap-2">
              <Button label="Compare" onPress={apply} />
              <Button label="Cancel" variant="ghost" onPress={close} />
            </View>
          </>
        ) : checking ? <Text accessibilityLiveRegion="polite" className={muted}>Checking dates…</Text> : result ? (
          <>
            <View accessibilityLiveRegion="polite"><ChangeSummary change={result.change} account={account}
              currency={result.readings[0]?.source?.currency ?? account.currency} /></View>
            <View className="flex-row flex-wrap gap-3">
              {result.readings.map(({ asOf, source }) => (
                <View key={asOf} className="min-w-[175px] flex-1 gap-1 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
                  <Text className="text-xs font-medium text-ink-600 dark:text-ink-300">{formatFullDate(asOf)}</Text>
                  {source ? (
                    <>
                      <BalanceSnapshotValue row={source} isAsset={account.is_asset} large />
                      <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">
                        {source.date === asOf ? 'Recorded on this date' : `Carried from ${formatFullDate(source.date)}`}
                      </Text>
                      {canEdit && isHistoricalBalanceDate(source.date, today) && Number.isSafeInteger(source.balanceCents) ? (
                        <Pressable accessibilityRole="button" disabled={busy}
                          accessibilityLabel={`Correct the ${formatFullDate(source.date)} balance used on ${formatFullDate(asOf)}`}
                          onPress={(event) => correct(source, event.currentTarget)}
                          className={`min-h-11 justify-center self-start rounded-lg px-1 ${focus}`}>
                          <Text className={action}>Correct balance</Text>
                        </Pressable>
                      ) : null}
                    </>
                  ) : <Text className={muted}>No balance on file yet</Text>}
                </View>
              ))}
            </View>
            {!account.is_asset ? <Text className={muted}>A negative amount owed means you have a credit.</Text> : null}
          </>
        ) : null}
      </View>
    </Card>
  );
}
