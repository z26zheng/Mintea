import { useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { Platform, Pressable, Text, View } from 'react-native';
import {
  debtForecastFundingAccounts, describeDebtForecastPlan, formatFullDate, formatMoney, isCashFlowDate,
  planningMonth, planningMonthEnd, shiftForecastDate, type AccountRow, type DebtForecastPlan,
} from '@mintea/core';

import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { Button, ErrorNotice } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';

export function DebtForecastEditor({ debt, accounts, minimumCents, extraCents, aprBasisPoints, today, close, apply }: {
  debt: AccountRow;
  accounts: AccountRow[];
  minimumCents: number;
  extraCents: number;
  aprBasisPoints: number;
  today: string;
  close: () => void;
  apply: (plan: DebtForecastPlan) => void;
}) {
  const [fundingId, setFundingId] = useState<string | null>(null);
  const [firstDate, setFirstDate] = useState(() => planningMonthEnd(planningMonth(today, 1)));
  const [attempted, setAttempted] = useState(false);
  const [review, setReview] = useState<DebtForecastPlan>();
  const fundingAccounts = debtForecastFundingAccounts(accounts, debt, debt.owner_user_id);
  const funding = fundingAccounts.find(({ id }) => id === fundingId);
  const fundingTabStop = funding ?? fundingAccounts[0];
  const currency = debt.currency.trim().toUpperCase();
  const earliest = shiftForecastDate(today, 1);
  const latest = shiftForecastDate(today, 89);
  const validDate = isCashFlowDate(firstDate) && firstDate >= earliest && firstDate <= latest;
  const candidate: DebtForecastPlan = {
    id: '', debtAccountId: debt.id, fundingAccountId: funding?.id ?? '', userId: debt.owner_user_id,
    householdId: debt.household_id, currency, firstDate, balanceCents: -debt.current_balance_cents,
    minimumCents, extraCents, aprBasisPoints,
  };
  const model = describeDebtForecastPlan(review ?? candidate, today);
  const firstExtra = model?.payments.find(({ extraCents }) => extraCents > 0);

  return (
    <BudgetDialog title={review ? 'Review extra debt payments' : 'Compare extra payments in Cash flow'} subtitle={debt.name} close={close}>
      {review && model && firstExtra && funding ? (
        <>
          <View className="gap-1 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">
              {formatMoney(firstExtra.extraCents, { currency })} extra from {funding.name}
            </Text>
            <Text className={detail}>
              First modeled payment {formatFullDate(firstExtra.date)}. Estimated payoff {formatFullDate(model.payoffDate)} at the reviewed payment.
            </Text>
          </View>
          {minimumCents > 0 ? <Text className={detail}>Track your {formatMoney(minimumCents, { currency })} regular payment in Bills. This comparison adds extra payments only.</Text> : null}
          <Text className={detail}>Payoff assumes each monthly payment is made. Cash Flow checks for overlapping payments and may adjust or pause the extra.</Text>
          <Text className={detail}>Use this preview for this session. Make any actual payments with your lender.</Text>
          <View className="flex-row flex-wrap gap-2">
            <Button label="Open cash forecast" onPress={() => apply(review)} />
            <Button label="Back" variant="ghost" onPress={() => setReview(undefined)} />
          </View>
        </>
      ) : (
        <>
          <Text className={detail}>Choose where the extra payment would come from and when it would start.</Text>
          <DateInput label="First payment date" value={firstDate} onChange={setFirstDate} today={today} min={earliest} max={latest}
            error={attempted && !validDate ? `Choose a date from tomorrow through ${formatFullDate(latest)}.` : undefined} />
          <View className="gap-2" accessibilityRole="radiogroup" accessibilityLabel="Pay from"
            {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
            <Text className="text-sm font-semibold text-ink-900 dark:text-ink-50">Pay from</Text>
            {fundingAccounts.map((account) => (
              <Pressable key={account.id} accessibilityRole="radio" accessibilityState={{ checked: account.id === fundingId }}
                aria-checked={account.id === fundingId} tabIndex={Platform.OS === 'web' ? (account === fundingTabStop ? 0 : -1) : undefined}
                onPress={() => setFundingId(account.id)}
                className={`min-h-11 justify-center rounded-xl border px-3 focus-visible:ring-2 focus-visible:ring-mint-500 ${account.id === fundingId
                  ? 'border-mint-400 bg-mint-50 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                <Text className="text-sm font-medium text-ink-900 dark:text-ink-50">{account.name} · {currency}</Text>
              </Pressable>
            ))}
            {!fundingAccounts.length ? <Text className={detail}>A cash account you own in {currency} is needed for this preview.</Text> : null}
          </View>
          {attempted && (!funding || (validDate && !model)) ? (
            <ErrorNotice message={!funding ? 'Choose a cash account.' : 'Review a feasible schedule with an extra payment.'} />
          ) : null}
          <Button label="Review forecast change" className="self-start" disabled={!fundingAccounts.length}
            onPress={() => {
              setAttempted(true);
              if (funding && validDate && model) setReview({ ...candidate, id: randomUUID() });
            }} />
        </>
      )}
    </BudgetDialog>
  );
}
