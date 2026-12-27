import { useId, useRef, useState } from 'react';
import { Keyboard, Platform, Pressable, Text, View, type TextInput } from 'react-native';
import { forecastPaycheckChangeIssue, formatBudgetAmount, formatFullDate, formatMoney, shiftForecastDate,
  type EnteredPaycheckScope, type ForecastEvent, type ForecastPaycheckChange, type PaycheckEstimate,
  type reviewForecastPaychecks } from '@mintea/core';

import { inlineEscape, useInlineFocus } from '../../lib/useInlineFocus';
import { DateInput } from '../DateInput';
import { Button } from '../ui';
import { MoneyField, readPlanMoney } from './fields';

const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const TITLE = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
type Issue = NonNullable<ReturnType<typeof forecastPaycheckChangeIssue>>;
type Draft = { id: string; scopeId: string; amount: string; date: string; estimate?: PaycheckEstimate; opener: string };

function issueMessage(issue: Issue, scope: EnteredPaycheckScope) {
  switch (issue) {
    case 'amount': return 'Enter a paycheck amount above zero with up to two decimal places.';
    case 'date': return `Choose a date from ${formatFullDate(shiftForecastDate(scope.today, 1))} through ${formatFullDate(scope.end)}.`;
    case 'posted': return 'A similar deposit already posted near this date. Check your recent activity.';
    case 'estimate': return 'A similar paycheck is estimated near this date. Review that estimate to replace it.';
    case 'entered': return 'A similar paycheck is already entered near this date. Review that entry.';
    case 'stale': return 'The original estimate changed. Remove this adjustment and review the current estimates.';
  }
}

export function ForecastPaycheckEntry({ changes, inferred, review, scope, scopeId, through, canEdit, accountName, scenarioIncome, onChange }: {
  changes: readonly ForecastPaycheckChange[];
  inferred: readonly ForecastEvent[];
  review: ReturnType<typeof reviewForecastPaychecks>;
  scope: EnteredPaycheckScope;
  scopeId: string;
  through: string;
  canEdit: boolean;
  accountName?: string;
  scenarioIncome: boolean;
  onChange: (change: ForecastPaycheckChange | { id: string; remove: true }) => boolean;
}) {
  const [draft, setDraft] = useState<Draft | null>(null);
  const [attempted, setAttempted] = useState(false);
  const [showEstimates, setShowEstimates] = useState(false);
  const [notice, setNotice] = useState('');
  const [saveError, setSaveError] = useState(false);
  const focus = useInlineFocus();
  const estimatesId = useId();
  const nextId = useRef(0);
  const amountInput = useRef<TextInput>(null);
  const dateInput = useRef<TextInput>(null);
  const tomorrow = shiftForecastDate(scope.today, 1);
  const estimates = inferred.filter(({ date }) => date <= through)
    .sort((left, right) => left.date.localeCompare(right.date));
  const candidate = draft ? { id: draft.id, estimate: draft.estimate,
    deposit: { date: draft.date.trim(), amountCents: readPlanMoney(draft.amount) ?? 0 } } : null;
  const issue = candidate ? forecastPaycheckChangeIssue(candidate, changes, inferred, scope) : null;
  const canApply = canEdit && scopeId === draft?.scopeId;

  function open(change?: ForecastPaycheckChange, estimate?: PaycheckEstimate) {
    const original = change?.estimate ?? estimate;
    const target = original && { id: original.id, date: original.date, name: original.name, amountCents: original.amountCents };
    const value = change?.deposit ?? target;
    const opener = change ? `change:${change.id}` : target ? `estimate:${target.id}` : 'add';
    let id = change?.id ?? String(++nextId.current);
    while (!change && changes.some((item) => item.id === id)) id = String(++nextId.current);
    focus.request('amount');
    setAttempted(false);
    setSaveError(false);
    setNotice('');
    setDraft({
      id, scopeId, estimate: target, opener,
      date: value?.date ?? '', amount: value ? formatBudgetAmount(value.amountCents) : '',
    });
  }

  function close(target: string) {
    if (Platform.OS !== 'web') Keyboard.dismiss();
    if (canEdit) focus.request(target);
    else focus.request('heading');
    setDraft(null);
  }

  function apply(omit = false) {
    if (!canApply || !candidate) return;
    const next = omit && candidate.estimate ? { ...candidate, deposit: null, estimate: candidate.estimate } : candidate;
    const validation = forecastPaycheckChangeIssue(next, changes, inferred, scope);
    setAttempted(true);
    if (validation) {
      focus.request(validation === 'amount' ? 'amount' : 'date');
      return;
    }
    if (!onChange(next)) {
      setSaveError(true);
      return;
    }
    setNotice(omit ? 'Estimate omitted from this forecast.' : next.estimate
      ? 'Paycheck estimate replaced in this forecast.' : 'Paycheck included in this forecast.');
    close(`change:${next.id}`);
  }

  if (!draft && !canEdit && !changes.length) return null;
  return (
    <View className="gap-2.5 rounded-xl border border-ink-200 p-3 dark:border-ink-700">
      <Text ref={focus.target('heading')} tabIndex={-1} accessibilityRole="header" aria-level={3} className={TITLE}>Expected paychecks</Text>
      {draft ? (
        <View className="gap-3" {...inlineEscape(() => close(draft.opener))}>
          <Text className={DETAIL}>{draft.estimate
            ? `Adjust the ${formatMoney(draft.estimate.amountCents, { currency: scope.currency })} estimate for ${draft.estimate.name} on ${formatFullDate(draft.estimate.date)}.`
            : `Enter a future deposit for ${accountName ?? `your ${scope.currency} cash accounts`}.`}</Text>
          <Text className={DETAIL}>Apply to include this change in the forecast for this session. Your transactions and balances stay as recorded.</Text>
          {scenarioIncome ? <Text className={DETAIL}>Check that the monthly scenario’s income adjustment describes different income.</Text> : null}
          {!canApply ? <Text role="status" accessibilityLiveRegion="polite" className={DETAIL}>{canEdit
            ? 'The cash accounts changed. Cancel this draft and start again for the current forecast.'
            : 'Check account activity to apply this draft.'}</Text> : null}
          <View className="gap-3 sm:flex-row sm:flex-wrap">
            <MoneyField stackOnPhone ref={focus.target('amount', amountInput)} label={`Paycheck amount (${scope.currency})`} value={draft.amount}
              editable={canApply} returnKeyType="next" onSubmitEditing={() => dateInput.current?.focus()}
              onChange={(amount) => { setSaveError(false); setDraft((current) => current && { ...current, amount }); }}
              error={attempted && issue === 'amount' ? issueMessage(issue, scope) : undefined} />
            <View className="min-w-0 sm:min-w-[194px] sm:flex-1">
              <DateInput ref={focus.target('date', dateInput)} label="Expected deposit date" value={draft.date} today={scope.today}
                editable={canApply} min={tomorrow} max={scope.end} returnKeyType="done" submitBehavior="submit" onSubmitEditing={() => apply()}
                onChange={(date) => { setSaveError(false); setDraft((current) => current && { ...current, date }); }}
                error={attempted && issue && issue !== 'amount' ? issueMessage(issue, scope) : undefined} />
            </View>
          </View>
          {saveError ? <Text role="alert" className={DETAIL}>Couldn’t apply this change. Check the forecast and try again.</Text> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={draft.estimate ? 'Replace estimate' : 'Use in forecast'} disabled={!canApply} onPress={() => apply()} />
            {draft.estimate ? <Button label="Omit estimate" variant="secondary" disabled={!canApply || issue === 'stale'}
              onPress={() => apply(true)} /> : null}
            <Button label="Cancel draft" variant="ghost" onPress={() => close(draft.opener)} />
          </View>
        </View>
      ) : (
        <>
          {notice ? <Text role="status" accessibilityLiveRegion="polite" className={DETAIL}>{notice}</Text> : null}
          {changes.length ? <Text className={DETAIL}>Forecast only · this session</Text> : null}
          {[...changes].sort((left, right) => (left.deposit?.date ?? left.estimate!.date)
            .localeCompare(right.deposit?.date ?? right.estimate!.date)).map((change) => {
            const { deposit, estimate, id } = change;
            const date = deposit?.date ?? estimate?.date ?? scope.today;
            const amount = deposit ? formatMoney(deposit.amountCents, { currency: scope.currency }) : '';
            const detail = canEdit ? review.issues.get(id) : undefined;
            const omitted = estimate && review.omitted.has(estimate.id);
            const inForecast = review.events.some((event) => event.id === `entered-paycheck:${id}`);
            const status = !canEdit ? 'Waiting for account activity.'
              : detail ? issueMessage(detail, scope)
                : deposit && inForecast && estimate ? `Replaces the estimate on ${formatFullDate(estimate.date)}.`
                  : deposit && inForecast ? 'Included in this forecast.'
                    : omitted && date <= through ? `Estimate omitted for ${formatFullDate(estimate.date)}.`
                      : 'Outside the dates shown.';
            return (
              <View key={id} className="gap-1 border-t border-ink-100 pt-2 dark:border-ink-800">
                <Text className={TITLE}>{deposit ? amount : 'Omitted estimate'} · {formatFullDate(date)}</Text>
                <Text className={DETAIL}>{status}</Text>
                <View className="flex-row flex-wrap gap-1">
                  <Button ref={focus.target(`change:${id}`)} label={estimate ? 'Edit adjustment' : 'Edit'}
                    accessibilityLabel={`Edit ${amount ? amount + ' paycheck' : 'estimated paycheck'} for ${formatFullDate(date)}`}
                    disabled={!canEdit || detail === 'stale'} variant="ghost" onPress={() => open(change)} />
                  <Button label="Remove" accessibilityLabel={`Remove ${amount ? amount + ' paycheck' : 'estimate adjustment'} for ${formatFullDate(date)}`}
                    variant="ghost" onPress={() => {
                      if (!onChange({ id, remove: true })) return;
                      setNotice(estimate ? 'Estimate adjustment removed.' : 'Paycheck removed from this forecast.');
                      focus.request(canEdit ? 'add' : 'heading');
                    }} />
                </View>
              </View>
            );
          })}
          {canEdit ? (
            <View className="flex-row flex-wrap items-center gap-2">
              <Button ref={focus.target('add')} label="Add expected paycheck" variant="secondary" onPress={() => open()} />
              {estimates.length ? (
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: showEstimates }} aria-expanded={showEstimates}
                  aria-controls={showEstimates ? estimatesId : undefined} onPress={() => setShowEstimates(!showEstimates)}
                  className="min-h-11 max-w-full justify-center rounded-lg px-2 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-mint-500">
                  <Text className={TITLE}>{showEstimates ? 'Hide estimates' : 'Review estimates'}</Text>
                </Pressable>
              ) : null}
            </View>
          ) : null}
          {canEdit && showEstimates && estimates.length ? (
            <View nativeID={estimatesId} className="gap-2 rounded-lg bg-ink-50 p-2 dark:bg-ink-800">
              {estimates.map((estimate) => {
                const adjusted = changes.some((change) => change.estimate?.id === estimate.id);
                return (
                  <View key={estimate.id} className="min-w-0 flex-row flex-wrap items-center gap-x-2">
                    <View className="min-w-[135px] flex-1">
                      <Text className={TITLE}>{estimate.name}</Text>
                      <Text className={DETAIL}>{formatMoney(estimate.amountCents, { currency: scope.currency })} · {formatFullDate(estimate.date)}</Text>
                    </View>
                    {adjusted ? <Text className={DETAIL}>Adjustment added</Text>
                      : <Button ref={focus.target(`estimate:${estimate.id}`)} label="Adjust"
                        accessibilityLabel={`Adjust estimate for ${estimate.name} on ${formatFullDate(estimate.date)}`}
                        variant="ghost" onPress={() => open(undefined, estimate)} />}
                  </View>
                );
              })}
            </View>
          ) : null}
        </>
      )}
    </View>
  );
}
