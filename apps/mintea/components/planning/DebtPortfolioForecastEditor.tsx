import { useId, useRef, useState } from 'react';
import { randomUUID } from 'expo-crypto';
import { Platform, Pressable, Text, View } from 'react-native';
import { useQuery } from '@tanstack/react-query';
import {
  billPlansQuery, debtForecastFundingAccounts, describePortfolioDebtForecast, formatFullDate, formatMoney,
  forecastDaysBetween, isCashFlowDate, matchPortfolioRegularBill, PLAN_CURRENCY, planningMonth, planningMonthEnd,
  shiftForecastDate, type AccountRow, type DebtPayoffStrategy, type MinteaClient, type PortfolioDebt, type PortfolioDebtForecastPlan,
} from '@mintea/core';

import { moveInlineRadio } from '../../lib/choiceKeyboard';
import { BudgetDialog } from '../budget/BudgetDialog';
import { DateInput } from '../DateInput';
import { Button, ErrorNotice, Money } from '../ui';

const detail = 'text-sm leading-5 text-ink-600 dark:text-ink-300';
const heading = 'text-sm font-semibold text-ink-900 dark:text-ink-50';

type PortfolioReview = {
  plan: PortfolioDebtForecastPlan;
  model: NonNullable<ReturnType<typeof describePortfolioDebtForecast>>;
  fundingName: string;
  names: Map<string, string>;
  billMatches: Map<string, ReturnType<typeof matchPortfolioRegularBill>>;
  fingerprint: string;
};

export function DebtPortfolioForecastEditor({
  client, debts, accounts, checkingAccounts, strategy, monthlyPaymentCents, today, prior, visible, close, apply,
}: {
  client: MinteaClient;
  debts: (PortfolioDebt & { account: AccountRow })[];
  accounts?: AccountRow[] | undefined;
  checkingAccounts: boolean;
  strategy: DebtPayoffStrategy;
  monthlyPaymentCents: number;
  today: string;
  prior?: PortfolioDebtForecastPlan | null;
  visible: boolean;
  close: () => void;
  apply: (plan: PortfolioDebtForecastPlan) => void;
}) {
  const owner = debts[0]!.account;
  const householdId = owner.household_id;
  const userId = owner.owner_user_id;
  const choiceId = useId();
  const reviewId = useId();
  const choiceHeading = useRef<Text>(null);
  const reviewHeading = useRef<Text>(null);
  const [fundingId, setFundingId] = useState(prior?.fundingAccountId ?? '');
  const [firstDate, setFirstDate] = useState(() => prior && prior.firstDate > today ? prior.firstDate : planningMonthEnd(planningMonth(today, 1)));
  const [checking, setChecking] = useState(false);
  const [reviewed, setReviewed] = useState<PortfolioReview>();
  const [openDate, setOpenDate] = useState<string>();
  const schedules = useQuery({ ...billPlansQuery(client, { householdId, userId }), enabled: visible, refetchOnMount: 'always', refetchOnWindowFocus: 'always' });
  const fundingAccounts = debtForecastFundingAccounts(accounts ?? [], owner, userId);
  const funding = fundingAccounts.find(({ id }) => id === fundingId);
  const fundingTabStop = funding ?? fundingAccounts[0];
  const min = shiftForecastDate(today, 1);
  const max = shiftForecastDate(today, 89);
  const validDate = isCashFlowDate(firstDate) && min <= firstDate && firstDate <= max;
  const bills = schedules.isSuccess && !schedules.isFetching && !schedules.isPaused ? schedules.data.plans : null;
  const billMatches = new Map(debts.map(({ id, account }) => [id, matchPortfolioRegularBill(account, bills ?? [], fundingId)]));
  const names = new Map(debts.map(({ id, account }) => [id, account.name]));
  const plan: PortfolioDebtForecastPlan = {
    id: '', householdId, userId, currency: PLAN_CURRENCY, fundingAccountId: fundingId, firstDate, strategy, monthlyPaymentCents,
    debts: debts.map(({ id, balanceCents, aprBasisPoints, minimumCents }) => {
      const match = billMatches.get(id);
      return { id, balanceCents, aprBasisPoints, minimumCents, ...(match?.kind === 'bill' ? { regularBill: match.regularBill } : {}) };
    }),
  };
  const model = validDate ? describePortfolioDebtForecast(plan, today) : null;
  const installments = reviewed?.model.installments.filter(({ date }) => forecastDaysBetween(today, date) <= 89) ?? [];
  const fingerprint = JSON.stringify([today, plan, funding?.name, [...names], [...billMatches]]);
  const reviewChanged = Boolean(reviewed && bills && fingerprint !== reviewed.fingerprint);
  const canApply = Boolean(funding && bills && !reviewChanged);
  const styleLabel = strategy === 'avalanche' ? 'Avalanche' : 'Snowball';

  function review() {
    setChecking(true);
    if (funding && validDate && model && bills) {
      setOpenDate(model.installments[0]?.date);
      setReviewed({ plan: { ...plan, id: randomUUID() }, model, names, billMatches, fundingName: funding.name, fingerprint });
    }
  }

  return (
    <BudgetDialog title={reviewed ? 'Review portfolio payments' : 'Preview portfolio payments'} subtitle={`${styleLabel} · USD`}
      visible={visible} close={close} focusTarget={reviewed ? reviewHeading : choiceHeading} focusTargetId={reviewed ? reviewId : choiceId}>
      {!accounts ? (
        <Text accessibilityLiveRegion="polite" className={detail}>{checkingAccounts ? 'Checking linked debt balances…'
          : 'Linked debt balances could not be verified. Close this review and check the accounts and balances in Debt payoff.'}</Text>
      ) : reviewed ? (
        <>
          <View className="gap-2 rounded-xl bg-mint-50 p-3 dark:bg-mint-950">
            <Text ref={reviewHeading} nativeID={reviewId} tabIndex={-1} accessibilityRole="header" aria-level={3} className={heading}>
              {formatMoney(reviewed.plan.monthlyPaymentCents)} per month from {reviewed.fundingName}
            </Text>
            <Text className={detail}>First payment {formatFullDate(reviewed.plan.firstDate)} · Estimated payoff {formatFullDate(reviewed.model.payoffDate)}</Text>
            <Text className={detail}>{styleLabel === 'Avalanche' ? 'Highest APR first.' : 'Smallest remaining balance first.'} All debts use the same monthly payment date.</Text>
          </View>
          <View className="gap-2">
            <Text accessibilityRole="header" aria-level={4} className={heading}>Debts and regular payments</Text>
            {reviewed.plan.debts.map((debt) => {
              const match = reviewed.billMatches.get(debt.id);
              return (
                <View key={debt.id} className="gap-0.5 border-t border-ink-100 pt-2 dark:border-ink-800">
                  <Text className={heading}>{reviewed.names.get(debt.id)}</Text>
                  <Text className={detail}>{formatMoney(debt.balanceCents)} balance · {(debt.aprBasisPoints / 100).toLocaleString()}% APR · {formatMoney(debt.minimumCents)} minimum</Text>
                  <Text className={detail}>{match?.kind === 'statement' ? 'Linked card statements' : match?.kind === 'bill' ? `Tracked bill: ${match.name}`
                    : debt.minimumCents === 0 ? 'No minimum entered' : 'Regular payment needs verification in Bills'}</Text>
                </View>
              );
            })}
          </View>
          <View className="gap-1">
            <Text accessibilityRole="header" aria-level={4} className={heading}>Installments in the 90-day preview</Text>
            {installments.map((installment) => {
              const open = installment.date === openDate;
              return <View key={installment.date} className="rounded-xl border border-ink-200 dark:border-ink-800">
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: open }} aria-expanded={open}
                  className="min-h-11 flex-row flex-wrap items-center justify-between gap-x-2 px-3 py-2 focus-visible:ring-2 focus-visible:ring-mint-500"
                  onPress={() => setOpenDate(open ? undefined : installment.date)}>
                  <Text className={heading}>{formatFullDate(installment.date)}</Text>
                  <Text className={detail}>{formatMoney(installment.extraCents)} extra</Text>
                </Pressable>
                {open ? <View className="gap-1 px-3 pb-3">
                  {installment.debts.filter(({ paymentCents }) => paymentCents > 0).map((debt) => (
                    <View key={debt.id} className="flex-row flex-wrap items-center justify-between gap-x-2">
                      <Text className={`min-w-[100px] flex-1 ${detail}`}>{reviewed.names.get(debt.id)}</Text>
                      <Text className={detail}>{formatMoney(debt.regularCents)} regular · {formatMoney(debt.extraCents)} extra</Text>
                    </View>
                  ))}
                </View> : null}
              </View>;
            })}
          </View>
          <Text className={detail}>Fixed APR and monthly compounding assume no fees or new charges. Cash Flow retains existing Bills and pauses when regular dues, pending payments, or balances need review.</Text>
          {reviewChanged ? <ErrorNotice message="The reviewed inputs changed. Go back to review the current terms." /> : null}
          {schedules.isError || schedules.isPaused ? <ErrorNotice message="Couldn’t verify Bills for this preview." onRetry={() => { void schedules.refetch(); }} /> : null}
          <View className="flex-row flex-wrap gap-2">
            <Button label={schedules.isFetching ? 'Checking Bills…' : 'Open daily forecast'} disabled={!canApply} onPress={() => { if (canApply) apply(reviewed.plan); }} />
            <Button label="Back" variant="ghost" onPress={() => setReviewed(undefined)} />
          </View>
        </>
      ) : (
        <>
          <Text ref={choiceHeading} nativeID={choiceId} tabIndex={-1} className={detail}>Pick one owned USD cash account for the extra payments.</Text>
          {fundingAccounts.length ? (
            <View accessibilityRole="radiogroup" accessibilityLabel="Cash account for extra payments" className="gap-4"
              {...(Platform.OS === 'web' ? { onKeyDown: moveInlineRadio } : {})}>
              {fundingAccounts.map((account) => (
                <Pressable key={account.id} accessibilityRole="radio" accessibilityState={{ checked: account.id === fundingId }}
                  aria-checked={account.id === fundingId} tabIndex={Platform.OS === 'web' ? (account === fundingTabStop ? 0 : -1) : undefined}
                  onPress={() => setFundingId(account.id)}
                  className={`min-h-11 flex-row flex-wrap items-center justify-between gap-2 rounded-xl border px-3 py-2 focus-visible:ring-2 focus-visible:ring-mint-500 ${account.id === fundingId
                    ? 'border-mint-400 bg-mint-50 dark:bg-mint-950' : 'border-ink-200 dark:border-ink-700'}`}>
                  <Text className={heading}>{account.name}</Text><Money cents={account.current_balance_cents} currency="USD" size="sm" />
                </Pressable>
              ))}
            </View>
          ) : null}
          {!fundingAccounts.length ? <Text className={detail}>An owned USD cash account is required.</Text> : null}
          <DateInput label="First payment date" value={firstDate} onChange={setFirstDate} min={min} max={max} today={today}
            error={checking && !validDate ? `Choose a date from tomorrow through ${formatFullDate(max)}.` : undefined} />
          <Text className={detail}>Track each minimum in Bills from this cash account. Use linked card statements or a tracked bill whose name matches the debt account.</Text>
          {schedules.isError || schedules.isPaused ? <ErrorNotice message="Couldn’t verify Bills for this preview." onRetry={() => { void schedules.refetch(); }} /> : null}
          {checking && funding && validDate && !model ? <ErrorNotice message="There are no extra payments in the 90-day preview at these terms. Review the date and monthly budget." /> : null}
          {checking && !funding ? <ErrorNotice message="Choose a cash account." /> : null}
          <Button label={schedules.isFetching ? 'Checking Bills…' : 'Review portfolio payments'} disabled={!fundingAccounts.length || !bills}
            className="self-start" onPress={review} />
        </>
      )}
    </BudgetDialog>
  );
}
