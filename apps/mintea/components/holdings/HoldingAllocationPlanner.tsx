import { useState, type RefObject } from 'react';
import { Keyboard, Platform, Text, View } from 'react-native';
import {
  compareHoldingAllocation, currentHoldingTargetWeights, formatHoldingMoney,
  HOLDING_ASSET_CLASSES, HOLDING_TARGET_TOTAL, type HoldingAssetClass,
} from '@mintea/core';

import { BudgetDialog } from '../budget/BudgetDialog';
import { DialogFocusReturn } from '../DialogFocusReturn';
import { Button, Field } from '../ui';
import { holdingInputCents } from './holdingInputs';
import type { Exposure } from './HoldingExposure';
import { ratioLabel } from './PortfolioInsights';

const muted = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';
const weightLabel = (basisPoints: number) => String(basisPoints / 100);

type Comparison = NonNullable<ReturnType<typeof compareHoldingAllocation>>;

export function HoldingAllocationPlanner({ exposure, currency, scopeLabel, visible, opener, close }: {
  exposure: Exposure;
  currency: string;
  scopeLabel: string;
  visible: boolean;
  opener: RefObject<unknown>;
  close: () => void;
}) {
  const [targets, setTargets] = useState<Partial<Record<HoldingAssetClass, string>>>({});
  const [deposit, setDeposit] = useState('');
  const [reviewed, setReviewed] = useState<{ snapshot: string; comparison: Comparison }>();
  const snapshot = JSON.stringify([currency, exposure.allocation.map(({ assetClass, cents }) => [assetClass, cents])]);
  const entered = new Map(exposure.allocation.map((row) => [row.assetClass, row]));
  const inputs = HOLDING_ASSET_CLASSES.map(({ value, label }) => {
    const raw = targets[value] ?? '';
    const parsed = raw.trim() ? holdingInputCents(raw) : 0;
    return { value, label, raw, weight: parsed !== null && parsed <= HOLDING_TARGET_TOTAL ? parsed : null };
  });
  const depositCents = deposit.trim() ? holdingInputCents(deposit) : 0;
  const weightsValid = inputs.every(({ weight }) => weight !== null);
  const targetSum = inputs.reduce((sum, { weight }) => sum + (weight ?? 0), 0);
  const comparison = weightsValid && targetSum === HOLDING_TARGET_TOTAL && depositCents !== null
    ? compareHoldingAllocation(exposure.allocation, Object.fromEntries(inputs.map(({ value, weight }) => [value, weight!])), depositCents)
    : null;

  function useEnteredWeights() {
    const weights = currentHoldingTargetWeights(exposure.allocation);
    if (weights) setTargets(Object.fromEntries(HOLDING_ASSET_CLASSES.map(({ value }) => [value, weightLabel(weights[value] ?? 0)])));
  }

  return (
    <>
      <DialogFocusReturn fallback={opener} />
      <BudgetDialog visible={visible} headingLevel={2} title={reviewed ? 'Target comparison' : 'Compare allocation targets'}
        subtitle={`${scopeLabel} · ${currency}`} close={close}>
        {reviewed ? (
          <>
            {reviewed.snapshot === snapshot ? <AllocationComparison comparison={reviewed.comparison} currency={currency} />
              : <Text accessibilityRole="alert" className={muted}>Entered values changed. Compare your targets with the updated values.</Text>}
            <Button label="Edit targets" variant="secondary" className="self-start" onPress={() => setReviewed(undefined)} />
          </>
        ) : (
          <>
            <Text className={muted}>Enter your own target weights for these dated positions. Leave a class empty for 0%.</Text>
            <Button label="Use entered weights" variant="secondary" className="self-start" onPress={useEnteredWeights} />
            <View className="flex-row flex-wrap gap-3">
              {inputs.map(({ value, label, raw, weight }) => (
                <View key={value} className="min-w-[125px] flex-1 basis-[43%]">
                  <Field label={`${label} (%)`} value={raw} onChangeText={(next) => setTargets((current) => ({ ...current, [value]: next }))}
                    inputMode="decimal" maxLength={6} placeholder="0" description={`${ratioLabel(entered.get(value)?.ratio ?? 0)} entered`}
                    error={weight === null ? 'Enter 0–100% with up to two decimal places.' : undefined} />
                </View>
              ))}
            </View>
            <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1 border-t border-ink-100 pt-2 dark:border-ink-800">
              <Text className={heading}>Total target</Text>
              <Text accessibilityLiveRegion="polite" aria-live="polite" className={muted}>
                {weightsValid ? `${weightLabel(targetSum)}% of 100%` : 'Check target percentages'}
              </Text>
            </View>
            <Field label={`Hypothetical cash to add (${currency})`} value={deposit} onChangeText={setDeposit} inputMode="decimal"
              maxLength={24} placeholder="0.00" description="Models extra value in the Cash asset class."
              error={depositCents === null ? 'Enter a nonnegative amount with up to two decimal places.' : undefined} />
            {targetSum === HOLDING_TARGET_TOTAL && weightsValid && depositCents !== null && !comparison ? (
              <Text accessibilityRole="alert" className={muted}>The modeled total exceeds the supported range.</Text>
            ) : null}
            <Button label="Compare targets" disabled={!comparison} onPress={() => {
              if (!comparison) return;
              if (Platform.OS !== 'web') Keyboard.dismiss();
              setReviewed({ snapshot, comparison });
            }} />
          </>
        )}
      </BudgetDialog>
    </>
  );
}

function AllocationComparison({ comparison, currency }: { comparison: Comparison; currency: string }) {
  const { addedCashCents, enteredCents, modeledCents, rows } = comparison;
  const money = (cents: number) => formatHoldingMoney(cents, currency);
  return (
    <>
      <View className="gap-1 rounded-xl bg-ink-50 px-3 py-2.5 dark:bg-ink-950">
        <Text className={heading}>Modeled holdings value · {currency}</Text>
        <Text className="text-xl font-semibold tabular-nums text-ink-900 dark:text-ink-50">{money(modeledCents)}</Text>
        {addedCashCents ? <Text className={muted}>{money(enteredCents)} entered + {money(addedCashCents)} hypothetical cash</Text> : null}
      </View>
      <View className="overflow-hidden rounded-xl border border-ink-200 dark:border-ink-800">
        {rows.filter((row) => row.modeledCents > 0 || row.targetWeight > 0).map((row, index) => (
          <View key={row.assetClass} className={`gap-1 px-3 py-2.5 ${index ? 'border-t border-ink-100 dark:border-ink-800' : ''}`}>
            <View className="flex-row flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
              <Text accessibilityRole="header" aria-level={3} className={heading}>{row.label}</Text>
              <Text className="text-sm font-medium tabular-nums text-ink-900 dark:text-ink-50">
                {row.gapCents === 0 ? 'At target' : `${money(Math.abs(row.gapCents))} ${row.gapCents > 0 ? 'below' : 'above'} target`}
              </Text>
            </View>
            <Text className={muted}>Modeled {ratioLabel(row.modeledRatio)} · {money(row.modeledCents)}</Text>
            <Text className={muted}>Target {weightLabel(row.targetWeight)}% · {money(row.targetCents)}</Text>
          </View>
        ))}
      </View>
      <Text className={muted}>Target amounts add up to the modeled value after rounding to cents. The comparison uses recorded prices and excludes positions you haven’t entered.</Text>
    </>
  );
}
