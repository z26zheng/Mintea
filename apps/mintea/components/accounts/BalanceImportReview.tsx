import { useMemo, type Ref } from 'react';
import { Pressable, Text, View } from 'react-native';
import {
  formatFullDate, type AccountRow, type BalanceHistoryChange, type BalanceSnapshot,
} from '@mintea/core';

import { chooseSnapshotDate, reviewSnapshots } from '../../lib/snapshotReview';
import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { Switch } from '../Switch';
import { Button, Card, ErrorNotice, Money } from '../ui';
import { BalanceSnapshotValue } from './BalanceSnapshotValue';

const pageSize = 12;
const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const title = 'text-base font-semibold text-ink-900 dark:text-ink-50';
const focus = 'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-600';
type Mode = 'all' | 'differences' | 'review';
export type CsvPreview = { file: string; changes: BalanceHistoryChange[] };
export type BalanceReviewControls = { mode: Mode; limit: number; replacements: ReadonlySet<string> };

export function initialBalanceReviewControls(): BalanceReviewControls {
  return { mode: 'all', limit: pageSize, replacements: new Set() };
}

export function BalanceImportReview({
  preview, controls, updateControls, snapshots, account, busy, canEdit, saving, error, save, cancel, reload, heading,
}: {
  preview: CsvPreview;
  controls: BalanceReviewControls;
  updateControls: (update: (previous: BalanceReviewControls) => BalanceReviewControls) => void;
  snapshots: readonly BalanceSnapshot[];
  account: Pick<AccountRow, 'currency' | 'is_asset'>;
  busy: boolean;
  canEdit: boolean;
  saving: boolean;
  error: (Error & { code?: string }) | null;
  save: (changes: BalanceHistoryChange[]) => void;
  cancel: () => void;
  reload: () => void;
  heading: Ref<Text>;
}) {
  const step = useInlineFocus();
  const { changes } = preview;
  const { mode, limit, replacements } = controls;
  const model = useMemo(() => reviewSnapshots(changes, snapshots, replacements), [changes, snapshots, replacements]);
  const direction = account.is_asset ? 1 : -1;
  const blocked = model.stale || error?.code === '40001';
  const reviewing = mode === 'review' && !blocked;
  const different = mode === 'differences' && model.different.length > 0 && !blocked;
  const visible = reviewing ? model.selected : different ? model.different : model.rows;
  const hasChanges = model.changes.length > 0;
  const needsCurrencyReview = model.different.some((row) => row.currencyChange);
  function show(next: Mode) {
    step.request('step');
    updateControls((previous) => ({ ...previous, mode: next, limit: pageSize }));
  }
  const headingTarget = step.target<Text>('step');
  return (
    <Card className="p-4 sm:p-5">
      <View className="gap-3" {...inlineEscape(() => {
        if (busy) return;
        if (reviewing || different) show('all');
        else cancel();
      })}>
        <View className="gap-1">
          <Text ref={(node) => {
            headingTarget(node);
            if (typeof heading === 'function') heading(node);
            else if (heading) heading.current = node;
          }} tabIndex={-1} accessibilityRole="header" aria-level={2} className={title}>
            {reviewing ? 'Confirm balance changes' : different ? 'Different balances' : 'Review snapshots'}
          </Text>
          <Text selectable className="text-sm text-ink-600 dark:text-ink-300 web:[overflow-wrap:anywhere]">{preview.file}</Text>
          {!blocked ? <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>
            {model.added} new · {model.different.length} different · {model.recorded} already recorded
            {model.unsupported ? ' · ' + model.unsupported + ' outside the correction range' : ''}
          </Text> : null}
        </View>
        {blocked ? (
          <ErrorNotice message="A saved balance changed after this file opened. Refresh to compare the file with the latest values and choose replacements again." />
        ) : reviewing ? (
          <Text className={muted}>Check each selected date before importing. The current account balance stays the same.</Text>
        ) : model.different.length ? (
          <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-950">
            <Text className={muted}>{needsCurrencyReview
              ? 'Verify the currency against your statement for each date. Choosing a CSV balance replaces the saved amount and currency without converting it.'
              : 'Your saved balances stay as they are unless you choose the CSV amount below.'}</Text>
            <View className="flex-row flex-wrap items-center justify-between gap-x-2">
              <Pressable accessibilityRole="button" disabled={busy} onPress={() => show(different ? 'all' : 'differences')}
                className={`min-h-11 justify-center rounded-lg px-1.5 ${focus}`}>
                <Text className="text-sm font-semibold text-mint-800 dark:text-mint-200">
                  {different ? 'Show all dates' : `Show differences (${model.different.length})`}
                </Text>
              </Pressable>
              {model.different.length > 1 && !needsCurrencyReview ? (
                <View className="flex-row items-center gap-2">
                  <Text className={muted}>Replace all</Text>
                  <Switch accessibilityLabel="Replace all different balances" value={model.replaced === model.different.length}
                    disabled={busy} onValueChange={(on) => updateControls((previous) => ({
                      ...previous, replacements: new Set(on ? model.different.map(({ change }) => change.date) : []),
                    }))} />
                </View>
              ) : null}
            </View>
          </View>
        ) : null}
        {visible.slice(0, limit).map(({ change, saved, state, currencyChange }) => {
          const date = formatFullDate(change.date);
          const conflict = state === 'keep' || state === 'replace';
          const caption = {
            unsupported: 'Saved amount outside the correction range',
            new: 'New',
            recorded: 'Already recorded',
            stale: 'Changed since preview',
            replace: currencyChange ? 'Replace balance and confirm ' + change.currency : 'Replace saved balance',
            keep: 'Keep saved balance',
          }[state];
          const action = currencyChange ? 'Use CSV balance and confirm ' + change.currency : 'Use CSV balance';
          return (
            <View key={change.date} className="gap-2 border-t border-ink-100 pt-3 dark:border-ink-800">
              <View className="flex-row flex-wrap items-center justify-between gap-x-4 gap-y-1.5">
                <View className="min-w-[140px] basis-full gap-0.5 sm:basis-auto sm:flex-1">
                  <Text ref={step.target(change.date)} tabIndex={-1} className="text-sm font-medium text-ink-900 dark:text-ink-100">{date}</Text>
                  <Text className="text-xs leading-5 text-ink-600 dark:text-ink-300">{caption}</Text>
                </View>
                <View className="w-full flex-row flex-wrap items-start gap-x-5 gap-y-1.5 sm:w-auto sm:max-w-full">
                  {saved && state !== 'recorded' ? (
                    <View className="min-w-[120px] max-w-full gap-0.5">
                      <Text className="text-xs text-ink-600 dark:text-ink-300">Saved</Text>
                      <BalanceSnapshotValue row={saved} isAsset={account.is_asset} />
                    </View>
                  ) : null}
                  <View className="min-w-[100px] max-w-full gap-0.5">
                    <Text className="text-xs text-ink-600 dark:text-ink-300">CSV · {change.currency}</Text>
                    <Money cents={change.balanceCents * direction} currency={account.currency} size="sm" />
                  </View>
                </View>
              </View>
              {conflict && !reviewing && !blocked ? (
                <View className="flex-row items-center justify-between gap-3 rounded-xl bg-ink-50 px-3 dark:bg-ink-950">
                  <Text className={`min-w-0 flex-1 ${muted}`}>{action}</Text>
                  <Switch accessibilityLabel={`${action} for ${date}`} value={state === 'replace'} disabled={busy}
                    onValueChange={(on) => updateControls((previous) => ({
                      ...previous, replacements: chooseSnapshotDate(previous.replacements, change.date, on),
                    }))} />
                </View>
              ) : null}
            </View>
          );
        })}
        {limit < visible.length ? (
          <Button label="Show more CSV rows" variant="secondary" onPress={() => {
            step.request(visible[limit]!.change.date);
            updateControls((previous) => ({ ...previous, limit: previous.limit + pageSize }));
          }} />
        ) : null}
        {blocked ? (
          <Button label="Refresh and review again" variant="secondary" disabled={busy} onPress={reload} />
        ) : (
          <>
            <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>
              {hasChanges ? `${model.added} to add · ${model.replaced} to replace · ${model.different.length - model.replaced + model.recorded + model.unsupported} unchanged`
                : 'No changes selected.'}
            </Text>
            {error ? <ErrorNotice message={error.message} /> : null}
            <Button label={reviewing ? `Import ${model.changes.length} ${model.changes.length === 1 ? 'snapshot' : 'snapshots'}` : 'Review changes'}
              disabled={!canEdit || busy || !hasChanges} loading={saving}
              onPress={() => { if (reviewing) save(model.changes); else show('review'); }} />
          </>
        )}
        {reviewing ? <Button label="Back to preview" variant="ghost" disabled={busy} onPress={() => show('all')} />
          : <Button label="Cancel preview" variant="ghost" disabled={busy} onPress={cancel} />}
      </View>
    </Card>
  );
}
