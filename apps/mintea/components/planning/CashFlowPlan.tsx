import { useEffect, useMemo, useRef, useState } from 'react';
import { Text, View, type TextInput } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import { randomUUID } from 'expo-crypto';
import {
  PLAN_CURRENCY, MAX_CASH_FLOW_SCENARIOS, MAX_CASH_FLOW_SCENARIO_NAME,
  anchorScenarioCostMonth,
  buildGroupTypeByCategoryId, cashFlowCostMonth, completedPlanningMonths, fetchReportPeriod,
  formatBudgetAmount, formatMoney, formatMonthLabel, planningMonth, planningMonthEnd,
  projectCashFlow, reportActivityTrend, reviewPlanningBaseline, summarizeUncategorizedInflows,
  type CashFlowAssumptions, type SavedCashFlowScenario,
} from '@mintea/core';

import { usePlanAccounts } from './usePlanAccounts';
import { scopedPlanEntries } from './planDataScope';
import { Button, Card, Field, Money, SegmentedControl } from '../ui';
import { UncategorizedIncomeReview } from '../UncategorizedIncomeReview';
import { SpendingEvidenceAccounts } from '../SpendingTransactions';
import { CashFlowComparison, ScenarioChoices } from './CashFlowComparison';
import { MoneyField, PlanFigure, PlanHeading, readPlanMoney } from './fields';

const HORIZONS = [
  { value: '3', label: '3 months' },
  { value: '6', label: '6 months' },
  { value: '12', label: '12 months' },
] as const;
type Horizon = (typeof HORIZONS)[number]['value'];
const DIRECTIONS = [{ value: 'more', label: 'Increase' }, { value: 'less', label: 'Decrease' }] as const;
type Direction = (typeof DIRECTIONS)[number]['value'];
const DETAIL = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const MONTH = /^(?!0000)\d{4}-(0[1-9]|1[0-2])$/;
const BASELINE_UNAVAILABLE = {
  'missing-activity': 'A recent average needs posted activity in each of the last three completed months.',
  'net-credit': 'Expense credits exceeded spending over the last three completed months.',
  'net-income-reversal': 'Income reversals exceeded income over the last three completed months.',
  'amount-range': 'The recent average is outside the amounts the scenario can use.',
} as const;

type Draft = {
  id: string | null;
  name: string;
  income: string | null;
  spending: string | null;
  incomeChange: string;
  incomeDirection: Direction;
  spendingChange: string;
  spendingDirection: Direction;
  cost: string;
  costMonth: string | null;
  horizon: Horizon;
};

function draftFrom(today: string, scenario?: SavedCashFlowScenario): Draft {
  if (!scenario) return {
    id: null, name: '', income: null, spending: null, incomeChange: '', incomeDirection: 'more',
    spendingChange: '', spendingDirection: 'more', cost: '', costMonth: null, horizon: '6',
  };
  const { assumptions } = scenario;
  return {
    id: scenario.id,
    name: scenario.name,
    income: formatBudgetAmount(assumptions.incomeCents),
    spending: formatBudgetAmount(assumptions.spendingCents),
    incomeChange: formatBudgetAmount(Math.abs(assumptions.incomeChangeCents)),
    incomeDirection: assumptions.incomeChangeCents < 0 ? 'less' : 'more',
    spendingChange: formatBudgetAmount(Math.abs(assumptions.spendingChangeCents)),
    spendingDirection: assumptions.spendingChangeCents < 0 ? 'less' : 'more',
    cost: assumptions.oneTimeCostCents > 0 ? formatBudgetAmount(assumptions.oneTimeCostCents) : '',
    costMonth: cashFlowCostMonth(today, assumptions)?.slice(0, 7) ?? null,
    horizon: assumptions.months === 3 || assumptions.months === 12 ? String(assumptions.months) as Horizon : '6',
  };
}

function ChangeField({ label, value, direction, setValue, setDirection, error, disabled }: {
  label: string; value: string; direction: Direction; setValue: (value: string) => void;
  setDirection: (direction: Direction) => void; error?: string; disabled: boolean;
}) {
  return (
    <View className="min-w-[166px] flex-1 gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
      <Field label={label} value={value} onChangeText={setValue} keyboardType="decimal-pad"
        placeholder="0.00" maxLength={18} error={error} editable={!disabled} />
      <SegmentedControl options={[...DIRECTIONS]} value={direction} onChange={setDirection} disabled={disabled} />
    </View>
  );
}

export function CashFlowPlan({ today, scenarios, saving, onSave, onRemove, active, remembered, canKeep, scenarioToReview }: {
  today: string;
  scenarios: readonly SavedCashFlowScenario[];
  saving: boolean;
  onSave: (scenario: SavedCashFlowScenario, replacing: boolean) => Promise<unknown>;
  onRemove: (id: string) => Promise<unknown>;
  active: boolean;
  remembered: boolean;
  canKeep: boolean;
  scenarioToReview?: { id: string };
}) {
  const access = usePlanAccounts(active);
  const monthKeys = useMemo(() => completedPlanningMonths(today), [today]);
  const start = monthKeys[0] + '-01';
  const end = planningMonthEnd(monthKeys[monthKeys.length - 1] + '-01');
  const accountIds = useMemo(() => new Set(access.accounts?.filter(({ is_hidden }) => !is_hidden).map(({ id }) => id)), [access.accounts]);
  const accountKey = useMemo(() => [...accountIds].sort().join(','), [accountIds]);
  const recent = useQuery({
    queryKey: ['reports', 'monthly-scenario', access.userId, access.householdId, accountKey, start, end],
    queryFn: ({ signal }) => fetchReportPeriod(access.client, { start, end }, false, {
      householdId: access.householdId!, accountIds, exactSubset: true, currency: PLAN_CURRENCY, visibleOnly: true, signal,
    }),
    enabled: active && !!access.householdId && accountIds.size > 0,
    refetchOnWindowFocus: 'always',
    refetchOnReconnect: 'always',
  });
  const recentActivity = useMemo(() => {
    if (!access.householdId || !access.accounts || access.paused || recent.isError || recent.isPaused || !recent.data || recent.data.truncated) return null;
    const { transactions, categories, groups } = recent.data;
    const { points, activity } = reportActivityTrend(
      scopedPlanEntries(transactions, { householdId: access.householdId, currency: PLAN_CURRENCY, accountIds }),
      buildGroupTypeByCategoryId(categories, groups),
      { start, end },
    );
    return {
      baseline: reviewPlanningBaseline(points),
      inflows: summarizeUncategorizedInflows([...activity.values()].flatMap(({ income }) => income)),
    };
  }, [recent.data, recent.isError, recent.isPaused, start, end, access.accounts, access.householdId, access.paused, accountIds]);
  const baselineReview = recentActivity?.baseline;
  const baseline = baselineReview?.kind === 'ready' ? baselineReview.baseline : null;
  const baselineUnavailable = baselineReview && baselineReview.kind !== 'ready' ? BASELINE_UNAVAILABLE[baselineReview.kind]
    : access.error || access.paused || recent.isError || recent.isPaused || recent.data?.truncated
      ? 'A complete recent average is unavailable.' : BASELINE_UNAVAILABLE['missing-activity'];

  const [primaryId, setPrimaryId] = useState<string | null>(null);
  const [alternativeId, setAlternativeId] = useState<string | null | undefined>(undefined);
  const [useRecent, setUseRecent] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(() => draftFrom(today));
  const incomeInput = useRef<TextInput>(null);
  const spendingInput = useRef<TextInput>(null);
  const [showChanges, setShowChanges] = useState(false);
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [showPreviewMonths, setShowPreviewMonths] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const [reviewingFromForecast, setReviewingFromForecast] = useState(false);
  useEffect(() => {
    if (!scenarioToReview) return;
    setPrimaryId(scenarioToReview.id);
    setReviewingFromForecast(true);
  }, [scenarioToReview]);
  const primary = scenarios.find(({ id }) => id === primaryId) ?? scenarios[0];
  const alternatives = scenarios.filter(({ id }) => id !== primary?.id);
  const alternative = alternativeId === null ? null : alternatives.find(({ id }) => id === alternativeId) ?? alternatives[0] ?? null;
  const recentChecking = access.checking || (Boolean(accountKey) && (recent.isPending || recent.isFetching));
  const completeBaseline = !recentChecking ? baseline : null;
  const selectedRecent = useRecent && completeBaseline !== null;
  const incomeReview = active && completeBaseline && recentActivity ? (
    <SpendingEvidenceAccounts accounts={access.accounts} viewerId={access.userId} householdId={access.householdId}>
      <UncategorizedIncomeReview key={JSON.stringify([accountKey, start, end])}
        evidence={recentActivity.inflows} currency={PLAN_CURRENCY} range={{ start, end }} />
    </SpendingEvidenceAccounts>
  ) : null;
  const income = draft.income ?? (baseline ? formatBudgetAmount(baseline.incomeCents) : '');
  const spending = draft.spending ?? (baseline ? formatBudgetAmount(baseline.spendingCents) : '');
  const { name } = draft;
  const trimmedName = name.trim();
  const duplicate = scenarios.some((scenario) => scenario.id !== draft.id && scenario.name.toLowerCase() === trimmedName.toLowerCase());
  const incomeCents = readPlanMoney(income);
  const spendingCents = readPlanMoney(spending);
  const incomeChange = readPlanMoney(draft.incomeChange || '0');
  const spendingChange = readPlanMoney(draft.spendingChange || '0');
  const oneTimeCostCents = readPlanMoney(draft.cost || '0');
  const months = Number(draft.horizon);
  const costMonth = (draft.costMonth ?? planningMonth(today, 1).slice(0, 7)).trim();
  const dateError = Boolean(oneTimeCostCents) && !MONTH.test(costMonth);
  const costDate = oneTimeCostCents && !dateError ? `${costMonth}-01` : undefined;
  const matchingMonth = Array.from({ length: months }, (_, i) => planningMonth(today, i + 1)).indexOf(costDate ?? '');
  const assumptions: CashFlowAssumptions | null = incomeCents !== null && spendingCents !== null && incomeChange !== null &&
    spendingChange !== null && oneTimeCostCents !== null && !dateError ? {
      incomeCents, spendingCents, incomeChangeCents: draft.incomeDirection === 'less' ? -incomeChange : incomeChange,
      spendingChangeCents: draft.spendingDirection === 'less' ? -spendingChange : spendingChange,
      oneTimeCostCents, oneTimeMonth: matchingMonth >= 0 ? matchingMonth + 1 : 1, months,
      ...(costDate ? { oneTimeDate: costDate } : {}),
    } : null;
  const waitingForBaseline = recentChecking && (draft.income === null || draft.spending === null);
  const estimate = assumptions && !waitingForBaseline ? projectCashFlow(today, assumptions) : null;
  // A collapsed editor must still account for every amount in the preview.
  const hasChanges = Boolean(incomeChange || spendingChange || oneTimeCostCents);
  const invalidChanges = incomeChange === null || spendingChange === null || oneTimeCostCents === null || dateError;
  const changesExpanded = showChanges || invalidChanges;
  const canSave = canKeep && !!estimate && !!trimmedName && !duplicate && (!!draft.id || scenarios.length < MAX_CASH_FLOW_SCENARIOS);

  function change<K extends keyof Draft>(key: K, value: Draft[K]) {
    setDraft((previous) => ({ ...previous, [key]: value }));
    setEditing(true);
    setNotice(null);
  }

  function changeCost(cost: string) {
    setDraft((previous) => ({ ...previous, cost, costMonth: anchorScenarioCostMonth(today, previous.costMonth, readPlanMoney(cost)) }));
    setNotice(null);
  }

  function startEditing(scenario?: SavedCashFlowScenario) {
    setDraft(draftFrom(today, scenario));
    const saved = scenario?.assumptions;
    setShowChanges(Boolean(saved && (saved.incomeChangeCents || saved.spendingChangeCents || saved.oneTimeCostCents)));
    setReviewingFromForecast(false);
    setConfirmRemove(false);
    setShowPreviewMonths(false);
    setNotice(null);
    setEditing(true);
  }

  async function saveScenario() {
    if (!canSave || !assumptions || saving) return;
    const id = draft.id ?? randomUUID();
    try {
      await onSave({ id, name: trimmedName, assumptions }, draft.id !== null);
      setPrimaryId(id);
      setNotice(remembered ? 'Scenario saved on this device.' : 'Scenario kept for this session.');
      setEditing(false);
    } catch {
      // The workspace shows the error while retaining the current assumptions.
    }
  }

  async function removeScenario() {
    if (!draft.id || saving) return;
    try {
      await onRemove(draft.id);
      setDraft(draftFrom(today));
      setShowChanges(false);
      setConfirmRemove(false);
      setNotice('Scenario removed.');
      setEditing(false);
    } catch {
      // The workspace shows the error while retaining the current assumptions.
    }
  }

  if (primary && (!editing || reviewingFromForecast)) return (
    <View className="gap-4">
      <Card className="gap-3 rounded-[22px] p-4 sm:p-5">
        <View className="flex-row flex-wrap items-start justify-between gap-2">
          <View className="min-w-[150px] flex-1">
            <PlanHeading title="Saved scenarios" detail={remembered ? 'Kept on this device' : 'Kept for this session'} />
          </View>
          {editing ? <Button label="Resume scenario draft" onPress={() => setReviewingFromForecast(false)} />
            : <Button label="New scenario" onPress={() => startEditing()} disabled={!canKeep || scenarios.length >= MAX_CASH_FLOW_SCENARIOS || saving} />}
        </View>
        <ScenarioChoices label="Scenario A" scenarios={scenarios} selection={primary.id} onChange={(id) => {
          if (id === alternative?.id) setAlternativeId(primary.id);
          setPrimaryId(id);
        }} />
        {alternatives.length ? <ScenarioChoices label="Scenario B" scenarios={alternatives} selection={alternative?.id ?? null}
          onChange={setAlternativeId} emptyLabel="No second scenario" /> : null}
        <View className="flex-row flex-wrap gap-2">
          <Button label={`Edit ${primary.name}`} variant="secondary" onPress={() => startEditing(primary)} disabled={saving || !canKeep} />
          {alternative ? <Button label={`Edit ${alternative.name}`} variant="ghost" onPress={() => startEditing(alternative)} disabled={saving || !canKeep} /> : null}
        </View>
        {scenarios.length >= MAX_CASH_FLOW_SCENARIOS ? <Text className={DETAIL}>Remove an existing scenario to add another.</Text> : null}
        {notice ? <Text accessibilityLiveRegion="polite" className={DETAIL}>{notice}</Text> : null}
      </Card>
      {useRecent && !completeBaseline ? (
        <Card className="items-start gap-2 rounded-[22px] p-4">
          <Text accessibilityLiveRegion="polite" className={DETAIL}>{recentChecking ? 'Checking the recent average…' : baselineUnavailable}</Text>
          <Button label="Use Scenario A baseline" variant="secondary" onPress={() => setUseRecent(false)} />
        </Card>
      ) : <CashFlowComparison today={today} primary={primary} alternative={alternative}
        baseline={selectedRecent ? completeBaseline : primary.assumptions}
        recentDates={completeBaseline ? `${formatMonthLabel(start)} – ${formatMonthLabel(end)}` : null}
        useRecent={selectedRecent} setUseRecent={setUseRecent} recentIncomeReview={incomeReview} />}
    </View>
  );

  return (
    <View className="gap-4 xl:flex-row xl:items-start">
      <Card className="min-w-0 gap-4 rounded-[22px] p-4 sm:p-5 xl:flex-[1.4]">
        <View className="flex-row flex-wrap items-start justify-between gap-2">
          <View className="min-w-[150px] flex-1"><PlanHeading title={draft.id ? 'Edit scenario' : 'New scenario'} detail="USD · Full months starting next month" /></View>
          {primary ? <Button label="Cancel editing" variant="ghost" onPress={() => setEditing(false)} disabled={saving} /> : null}
        </View>
        <Field label="Scenario name" value={name} onChangeText={(value) => change('name', value)}
          returnKeyType="next" submitBehavior="submit" onSubmitEditing={() => incomeInput.current?.focus()}
          placeholder="Example: Fewer work hours" maxLength={MAX_CASH_FLOW_SCENARIO_NAME} editable={!saving}
          error={duplicate ? 'Choose a different name.' : undefined} />
        <View className="gap-2 rounded-xl bg-ink-50 p-3 dark:bg-ink-800">
          <Text className={DETAIL}>
            {recentChecking ? 'Checking the last three completed months for a recent average…'
              : baseline ? `Recent average uses posted USD activity in visible accounts from ${formatMonthLabel(start)} through ${formatMonthLabel(end)}.`
                : `${baselineUnavailable} Enter your usual monthly amounts below.`}
          </Text>
          {incomeReview}
          {completeBaseline && (draft.income !== null || draft.spending !== null) ? (
            <Button label="Use recent average" variant="secondary" className="self-start" disabled={saving} onPress={() => {
              setDraft((previous) => ({ ...previous, income: null, spending: null }));
            }} />
          ) : null}
        </View>
        <View className="flex-row flex-wrap gap-3">
          <MoneyField ref={incomeInput} returnKeyType="next" onSubmitEditing={() => spendingInput.current?.focus()}
            label="Usual monthly income" value={income} onChange={(value) => change('income', value)} editable={!saving}
            error={income && incomeCents === null ? 'Enter a valid amount.' : undefined} />
          <MoneyField ref={spendingInput} returnKeyType="done" label="Usual monthly spending" value={spending} onChange={(value) => change('spending', value)} editable={!saving}
            error={spending && spendingCents === null ? 'Enter a valid amount.' : undefined} />
        </View>
        <View className="gap-2">
          <Button label={changesExpanded ? 'Hide adjustments' : hasChanges ? 'Edit adjustments' : 'Add monthly changes or a one-time cost'}
            variant="secondary" expanded={changesExpanded} disabled={saving || invalidChanges}
            onPress={() => setShowChanges((open) => !open)} />
          {changesExpanded ? (
            <View className="gap-3">
              <View className="flex-row flex-wrap gap-2">
                <ChangeField label="Monthly income change" value={draft.incomeChange} direction={draft.incomeDirection}
                  setValue={(value) => change('incomeChange', value)} setDirection={(value) => change('incomeDirection', value)}
                  disabled={saving} error={incomeChange === null ? 'Enter a valid amount.' : undefined} />
                <ChangeField label="Monthly spending change" value={draft.spendingChange} direction={draft.spendingDirection}
                  setValue={(value) => change('spendingChange', value)} setDirection={(value) => change('spendingDirection', value)}
                  disabled={saving} error={spendingChange === null ? 'Enter a valid amount.' : undefined} />
              </View>
              <View className="flex-row flex-wrap gap-3">
                <MoneyField label="One-time cost" value={draft.cost} onChange={changeCost} editable={!saving}
                  error={oneTimeCostCents === null ? 'Enter a valid amount.' : undefined} />
                {oneTimeCostCents ? (
                  <Field label="Cost month" placeholder="YYYY-MM" value={costMonth} onChangeText={(value) => change('costMonth', value)}
                    maxLength={7} autoCapitalize="none" autoCorrect={false} editable={!saving} className="min-w-[118px] flex-1"
                    error={dateError ? 'Use YYYY-MM.' : undefined} />
                ) : null}
              </View>
            </View>
          ) : hasChanges ? (
            <View className="gap-1">
              {incomeChange ? <Text className={DETAIL}>Income · {formatMoney(draft.incomeDirection === 'less' ? -incomeChange : incomeChange, { signDisplay: 'always' })} monthly</Text> : null}
              {spendingChange ? <Text className={DETAIL}>Spending · {formatMoney(draft.spendingDirection === 'less' ? -spendingChange : spendingChange, { signDisplay: 'always' })} monthly</Text> : null}
              {oneTimeCostCents ? <Text className={DETAIL}>One-time cost · {formatMoney(oneTimeCostCents)}</Text> : null}
            </View>
          ) : null}
        </View>
        {costDate ? <Text className={DETAIL}>{matchingMonth >= 0 ? `The cost stays in ${formatMonthLabel(costDate)}.`
          : `${formatMonthLabel(costDate)} falls outside this projection. The cost is excluded from these totals.`}</Text> : null}
        <View className="gap-1.5 sm:max-w-sm">
          <Text className={DETAIL}>Projection length</Text>
          <SegmentedControl options={[...HORIZONS]} value={draft.horizon} onChange={(value) => change('horizon', value)} disabled={saving} />
        </View>
        {assumptions && !estimate && !waitingForBaseline ? (
          <Text accessibilityLiveRegion="polite" className="text-sm text-negative">Changes must leave monthly income and spending within the supported range, starting at $0.</Text>
        ) : null}
      </Card>
      <View className="min-w-0 gap-3 xl:flex-1">
      {estimate ? (
        <Card className="gap-3 rounded-[22px] border-mint-200 bg-mint-50 p-4 dark:border-mint-900 dark:bg-mint-950 sm:p-5">
          <PlanHeading title="Scenario preview" detail={`${formatMonthLabel(estimate.points[0]!.date)} – ${formatMonthLabel(estimate.points.at(-1)!.date)}`} />
          <View className="flex-row flex-wrap gap-3">
            <PlanFigure label={estimate.scenarioTotalCents >= 0 ? 'Projected surplus' : 'Projected deficit'} cents={estimate.scenarioTotalCents} />
            <PlanFigure label="Usual income and spending" cents={estimate.baselineTotalCents} />
            <PlanFigure label="Change from usual" cents={estimate.changeCents} />
          </View>
          <Button variant="secondary" className="self-start" label={showPreviewMonths ? 'Hide monthly breakdown' : 'Show monthly breakdown'}
            onPress={() => setShowPreviewMonths((previous) => !previous)} />
          {showPreviewMonths ? estimate.points.map(({ date, netCents }) => (
            <View key={date} className="flex-row flex-wrap items-baseline justify-between gap-x-3 border-t border-mint-200 py-1.5 dark:border-mint-800">
              <Text className={DETAIL}>{formatMonthLabel(date)}</Text><Money cents={netCents} size="sm" colorize="both" />
            </View>
          )) : null}
        </Card>
      ) : null}
      <View className="flex-row flex-wrap gap-2">
        <Button label={draft.id ? 'Save changes' : 'Keep scenario'} disabled={!canSave} loading={saving} onPress={() => { void saveScenario(); }} />
        {draft.id && !confirmRemove ? <Button label="Remove scenario" variant="ghost" disabled={saving || !canKeep} onPress={() => setConfirmRemove(true)} /> : null}
      </View>
      {confirmRemove ? <Card className="gap-2 rounded-xl p-3">
        <Text className={DETAIL}>Remove {draft.name} from your saved scenarios?</Text>
        <View className="flex-row flex-wrap gap-2">
          <Button label="Remove" variant="danger" loading={saving} onPress={() => { void removeScenario(); }} />
          <Button label="Keep scenario" variant="secondary" disabled={saving} onPress={() => setConfirmRemove(false)} />
        </View>
      </Card> : null}
      {notice ? <Text accessibilityLiveRegion="polite" className={DETAIL}>{notice}</Text> : null}
      <Text className={DETAIL}>Monthly projections estimate income minus spending. Review account balances and expected payment dates in Daily forecast.</Text>
      </View>
    </View>
  );
}
