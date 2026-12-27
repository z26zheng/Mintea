import { useEffect, useRef, useState } from 'react';
import { View } from 'react-native';
import type { CashDebtForecastPlan, SavedCashFlowScenario } from '@mintea/core';

import { SegmentedControl } from '../ui';
import { CashFlowPlan } from './CashFlowPlan';
import { DailyCashForecast } from './DailyCashForecast';
import type { RevealBudgetPurchase } from './ForecastPurchaseCheck';
import { useBudgetPurchase } from './useBudgetPurchase';

type Mode = 'daily' | 'monthly';
const MODES: { value: Mode; label: string }[] = [
  { value: 'daily', label: 'Daily forecast' },
  { value: 'monthly', label: 'Monthly scenarios' },
];

export function CashFlowWorkspace({
  today, scenarios, saving, onSave, onRemove, active, remembered, canKeep, debtPlan, onClearDebtPlan, onEditDebtPlan, onRevealBudgetPurchase,
  returnFromOverdueBill = false,
}: {
  today: string;
  scenarios: readonly SavedCashFlowScenario[];
  saving: boolean;
  onSave: (scenario: SavedCashFlowScenario, replacing: boolean) => Promise<unknown>;
  onRemove: (id: string) => Promise<unknown>;
  active: boolean;
  remembered: boolean;
  canKeep: boolean;
  debtPlan: CashDebtForecastPlan | null;
  onClearDebtPlan: () => void;
  onEditDebtPlan: () => void;
  onRevealBudgetPurchase?: RevealBudgetPurchase;
  returnFromOverdueBill?: boolean;
}) {
  const [mode, setMode] = useState<Mode>('daily');
  const [monthlyVisited, setMonthlyVisited] = useState(false);
  const [scenarioToReview, setScenarioToReview] = useState<{ id: string }>();
  const budgetPurchase = useBudgetPurchase(active, today);
  const purchaseRequest = budgetPurchase?.request;
  const openedPurchase = useRef<object>(null);
  const daily = mode === 'daily' || returnFromOverdueBill;
  useEffect(() => { if (debtPlan?.id) setMode('daily'); }, [debtPlan?.id]);
  useEffect(() => { if (returnFromOverdueBill) setMode('daily'); }, [returnFromOverdueBill]);
  useEffect(() => {
    if (!purchaseRequest || openedPurchase.current === purchaseRequest) return;
    openedPurchase.current = purchaseRequest;
    setMode('daily');
  }, [purchaseRequest]);

  return (
    <View className="gap-4">
      <SegmentedControl
        options={MODES}
        value={daily ? 'daily' : 'monthly'}
        onChange={(next) => {
          if (next === 'monthly') setMonthlyVisited(true);
          setMode(next);
        }}
        className="w-full sm:max-w-[350px]"
      />
      <View className={daily ? '' : 'hidden'} accessibilityElementsHidden={!daily} importantForAccessibility={daily ? 'auto' : 'no-hide-descendants'}>
        <DailyCashForecast today={today} scenarios={scenarios} active={active && daily}
          budgetPurchase={budgetPurchase} onRevealBudgetPurchase={onRevealBudgetPurchase}
          debtPlan={debtPlan} onClearDebtPlan={onClearDebtPlan} onEditDebtPlan={onEditDebtPlan}
          onReviewScenario={(id) => { if (id) setScenarioToReview({ id }); setMonthlyVisited(true); setMode('monthly'); }} />
      </View>
      {monthlyVisited ? (
        <View className={daily ? 'hidden' : ''} accessibilityElementsHidden={daily} importantForAccessibility={daily ? 'no-hide-descendants' : 'auto'}>
          <CashFlowPlan today={today} scenarios={scenarios} saving={saving} onSave={onSave} onRemove={onRemove}
            active={active && !daily} remembered={remembered} canKeep={canKeep} scenarioToReview={scenarioToReview} />
        </View>
      ) : null}
    </View>
  );
}
